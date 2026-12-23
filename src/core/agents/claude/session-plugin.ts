import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { logSwallowed } from '../../platform/best-effort.js';
import { configDirPath } from '../../platform/config-dir.js';
import { atomicWriteFile } from '../../platform/fs-safe.js';
import { packageRoot } from '../../platform/package-root.js';
import { atLeast, knownClaudeVersion, parseClaudeVersion } from './version.js';

/**
 * Dirigent's skills for the Claudes Dirigent starts, and only those: its plugin (plugins/dirigent in the package) is
 * given to each with `claude --plugin-dir <a copy of it>`, which loads it for that process and writes nothing into the
 * account's folder. Before, it was installed user-wide (`claude plugin install work-tree@moberg-plugins`), so its skills
 * loaded in every Claude on the machine (reported: "installing work … messes up with their root claude skills").
 *
 * The copy is Dirigent's own, at one fixed place (`~/.work/claude-plugin/dirigent`), written like claude-settings.json
 * — when it differs from the package's. One fixed path: a stored spec's flag is recognised by it (`isSessionPluginPath`),
 * the desktop app pruning `~/.work/runtime/<version>` doesn't take it from a running Claude, and the dev server names
 * the installed Dirigent's copy, never its own checkout (`write: false`).
 *
 * Measured on Claude Code 2.1.352: `--settings` and `--plugin-dir` together in a real run; a `--plugin-dir` at a
 * missing folder doesn't stop it; with the user-wide install enabled too, only the `--plugin-dir` copy loads (its
 * changelog: since 2.1.74). From the changelog alone: before 2.1.76 the flag took several paths, so it is never the
 * last argument (session-settings.ts `withSessionPlugin`) and a Claude Code known to be older gets none.
 */

/** Dirigent's own plugin as a user-wide install names it. */
export const PLUGIN_SPEC = 'dirigent@moberg-plugins';
/** Its name before the rename (its skills were work-plan, work-sessions, wd-review): what earlier builds installed. */
export const OLD_PLUGIN_SPEC = 'work-tree@moberg-plugins';
/** Dirigent's own plugin under either name. */
export const OWN_PLUGIN_SPECS: readonly string[] = [PLUGIN_SPEC, OLD_PLUGIN_SPEC];
/** The first Claude Code whose `--plugin-dir` takes exactly one path. */
export const PLUGIN_DIR_MIN_VERSION = '2.1.76';

const COPY_PARENT = 'claude-plugin';
const COPY_NAME = 'dirigent';
/** Its folder before the rename: a stored spec may still name it. */
const OLD_COPY_NAME = 'work-tree';

/** Where the copy lives; `~/.work` is not made by asking. */
export const sessionPluginPath = (): string => path.join(configDirPath(), COPY_PARENT, COPY_NAME);

/** A `--plugin-dir` value is Dirigent's copy — under any home (a restore entry written under another one). */
export function isSessionPluginPath(p: string | undefined): boolean {
  if (!p) return false;
  const parts = p.split(/[\\/]+/).filter(Boolean);
  const name = parts.at(-1);
  return (name === COPY_NAME || name === OLD_COPY_NAME) && parts.at(-2) === COPY_PARENT;
}

const hasManifest = (dir: string): boolean => fs.existsSync(path.join(dir, '.claude-plugin', 'plugin.json'));

/** The plugin as the package ships it (plugins/ beside dist/, or this repo in dev); null: not found. */
export function workPluginSource(): string | null {
  const root = packageRoot();
  const dir = root ? path.join(root, 'plugins', 'dirigent') : null;
  return dir && hasManifest(dir) ? dir : null;
}

/** Every file under `dir`, as paths relative to it with `/`, sorted. */
function filesUnder(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const at = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...filesUnder(dir, at));
    else if (e.isFile()) out.push(at);
  }
  return out.sort();
}

/** What identifies a plugin folder's content: every file's path and bytes (npm unpacks with one fixed date, so not mtimes). */
export function pluginStamp(dir: string): string {
  const hash = createHash('sha256');
  for (const rel of filesUnder(dir)) {
    hash.update(rel);
    hash.update('\0');
    hash.update(fs.readFileSync(path.join(dir, rel)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

const stampFile = (dest: string): string => `${dest}.stamp`;

/**
 * Make `dest` a mirror of `src` (a file the package no longer has goes), when it isn't one already. The new copy is
 * built beside it, the old one moved aside and the new one moved in, so nobody sees half a copy and one that can't be
 * swapped (a file held open on Windows) leaves the old one whole. Throws then: the caller keeps the copy that is there.
 */
export function syncSessionPlugin(src: string, dest: string): void {
  const stamp = pluginStamp(src);
  let have: string | null = null;
  try {
    have = fs.readFileSync(stampFile(dest), 'utf-8').trim();
  } catch {
    /* no copy yet */
  }
  if (have === stamp && hasManifest(dest)) return;
  const tmp = `${dest}.tmp-${process.pid}`;
  const old = `${dest}.old-${process.pid}`;
  for (const d of [tmp, old]) fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.cpSync(src, tmp, { recursive: true });
    const had = fs.existsSync(dest);
    if (had) fs.renameSync(dest, old);
    try {
      fs.renameSync(tmp, dest);
    } catch (e) {
      // Another Dirigent may have put its copy there meanwhile: then that one stays.
      if (had && !fs.existsSync(dest)) fs.renameSync(old, dest);
      throw e;
    }
  } finally {
    // What is left is only clutter: a file still open in it must not fail a swap that worked.
    for (const d of [tmp, old]) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch (e) {
        logSwallowed("clear a spare copy of Dirigent's plugin", e);
      }
    }
  }
  atomicWriteFile(stampFile(dest), stamp + '\n');
}

/** The config folder a Claude with this environment uses: its `CLAUDE_CONFIG_DIR`, else `~/.claude`. */
export function configDirOf(env: Record<string, string | undefined> = process.env): string {
  const key = Object.keys(env).find((k) => (process.platform === 'win32' ? k.toUpperCase() : k) === 'CLAUDE_CONFIG_DIR');
  const given = key ? env[key] : undefined;
  return given ? given : path.join(os.homedir(), '.claude');
}

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown;
  } catch {
    return null;
  }
}

/** The user-scope records of one plugin in a config folder's `plugins/installed_plugins.json` (Claude Code's own file: read as unknown). */
function userWideRecords(configDir: string, spec: string): { installPath: string | null }[] {
  const data = readJson(path.join(configDir, 'plugins', 'installed_plugins.json'));
  const plugins = isObject(data) && isObject(data.plugins) ? data.plugins : {};
  const list = plugins[spec];
  if (!Array.isArray(list)) return [];
  return list
    .filter((r): r is Record<string, unknown> => isObject(r) && r.scope === 'user')
    .map((r) => ({ installPath: typeof r.installPath === 'string' ? r.installPath : null }));
}

/** The names Dirigent's own plugin is installed under user-wide in a config folder (none: []). */
export const userWideOwnPlugins = (configDir: string): string[] =>
  OWN_PLUGIN_SPECS.filter((spec) => userWideRecords(configDir, spec).length > 0);

/**
 * The user-wide install, under either name, is there AND on in that folder: a user-scope record whose files exist, enabled in the folder's
 * settings.json. Then that Claude has the skills already and gets no `--plugin-dir` (the user's choice: an install they
 * keep is the one in use). Turned off, another scope, files gone, or anything unreadable: false — the flag is given.
 * A repo's own settings are not read (nothing here knows the folder a Claude runs in): a repo that turns the plugin
 * off gets no skills from an install it turned off, which is what it asked for.
 */
export function userWideInstallActive(configDir: string): boolean {
  const settings = readJson(path.join(configDir, 'settings.json'));
  const enabled = isObject(settings) && isObject(settings.enabledPlugins) ? settings.enabledPlugins : {};
  return OWN_PLUGIN_SPECS.some(
    (spec) => enabled[spec] === true && userWideRecords(configDir, spec).some((r) => r.installPath && fs.existsSync(r.installPath)),
  );
}

/**
 * The folder to give a Claude started with `env` as `--plugin-dir`; null: none (it has the user-wide install on, its
 * Claude Code is known to be too old for the flag, or there is no copy to give). Never throws — a session without the
 * skills still starts, and must keep its hooks (`sessionToolFor` drops everything when this step throws).
 */
export function sessionPluginDir(o: { write?: boolean; env?: Record<string, string | undefined> } = {}): string | null {
  try {
    const version = knownClaudeVersion();
    if (version && !atLeast(version, parseClaudeVersion(PLUGIN_DIR_MIN_VERSION)!)) return null;
    if (userWideInstallActive(configDirOf(o.env))) return null;
    const dest = sessionPluginPath();
    const src = o.write === false ? null : workPluginSource();
    if (src) {
      try {
        syncSessionPlugin(src, dest);
      } catch (e) {
        logSwallowed("copy Dirigent's plugin for its sessions", e);
      }
    }
    return hasManifest(dest) ? dest : null;
  } catch (e) {
    logSwallowed("find Dirigent's plugin for its sessions", e);
    return null;
  }
}
