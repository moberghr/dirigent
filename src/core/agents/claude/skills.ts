import { applyEnvDelta, type EnvDelta } from '../../platform/env-delta.js';
import spawn from '../../platform/spawn.js';
import { setUpAccounts, type ClaudeAccount } from './accounts.js';
import { configView } from '../../platform/config-cache.js';
import type { AgentSkills, UserWideSetup } from '../types.js';
import { OLD_PLUGIN_SPEC, OWN_PLUGIN_SPECS, PLUGIN_SPEC, isObject, readJson, userWideOwnPlugins } from './session-plugin.js';
import { DEFAULT_ACCOUNT } from '../../platform/config.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export { OLD_PLUGIN_SPEC, PLUGIN_SPEC };

/**
 * Claude Code's side of Dirigent's skills and the plugins shipped with it (types.ts `AgentSkills`).
 *
 * Dirigent's own skills are NOT installed: each Claude it starts is given them for that process (`--plugin-dir`,
 * session-plugin.ts). What is installed, into each account, are the other plugins of setting `claudePlugins` (mtk by
 * default), from the moberg-plugins marketplace — and they are left OFF user-wide, so they load only in Dirigent's
 * sessions, whose settings file turns them on (session-settings.ts `enabledPlugins`; reported: "installing work and
 * mtk with it messes up with their root claude skills").
 *
 * Measured on Claude Code 2.1.352, in a throwaway config folder: `plugin install` of a plugin that is installed and
 * disabled turns it ON again; `plugin update` leaves it off; `plugin disable` of one already off succeeds. So one
 * installed before is only ever updated here, never installed again.
 */

export const MARKETPLACE_REPO = 'moberghr/moberg-plugins';
export const MARKETPLACE_NAME = 'moberg-plugins';
/**
 * The other plugins of that marketplace work installs with its own (setting `claudePlugins`): by default the Moberg
 * toolkit, mtk (asked for: "can we make our moberg toolkit be shipped with work?"). Names in moberg-plugins only.
 */
export const DEFAULT_EXTRA_PLUGINS: readonly string[] = ['mtk'];
/** The same rule as settings-schema.ts SETTING_PATTERNS.pluginName (a test keeps them equal). */
export const PLUGIN_NAME_PATTERN = '^[a-z0-9][a-z0-9-]*$';

/** The configured plugins, read without making ~/.work (postinstall runs this, and must write nothing there). */
const configuredSpecs = configView((raw) => pluginSpecs(raw));

/**
 * A plugin whose on/off in an account is Dirigent's to set, never copied between accounts (setup-copy.ts): its own —
 * not installed any more — and the configured ones, which each account's install leaves off.
 */
export const isManagedPlugin = (id: string): boolean => OWN_PLUGIN_SPECS.includes(id) || configuredSpecs().includes(id);

/** The configured plugins, as `name@moberg-plugins` — never Dirigent's own, which is not installed. Pure. */
export function pluginSpecs(config: { claudePlugins?: unknown } | null | undefined): string[] {
  const raw = config?.claudePlugins;
  const names = Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : [...DEFAULT_EXTRA_PLUGINS];
  const ok = new RegExp(PLUGIN_NAME_PATTERN);
  return [
    ...new Set(
      names
        .map((n) => n.trim())
        .filter((n) => ok.test(n))
        .map((n) => `${n}@${MARKETPLACE_NAME}`)
        .filter((spec) => !OWN_PLUGIN_SPECS.includes(spec)),
    ),
  ];
}

/** Runs `claude <args>` (argv only, §1.1), with `env` applied over this process's environment (an account's `CLAUDE_CONFIG_DIR`); injectable for tests. */
export type ClaudeRun = (args: string[], env?: EnvDelta) => { ok: boolean; stdout: string; stderr?: string };

const runClaude: ClaudeRun = (args, env) => {
  const r = spawn.sync('claude', args, {
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
    stdio: 'pipe',
    ...(env ? { env: applyEnvDelta(process.env, env) as NodeJS.ProcessEnv } : {}),
  });
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  return { ok: !r.error && r.status === 0, stdout: text(r.stdout), stderr: r.error ? r.error.message : text(r.stderr) };
};

/** The last line a command printed, for a failure's reason. */
const lastLine = (r: { stdout: string; stderr?: string }) =>
  `${r.stderr ?? ''}\n${r.stdout}`
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .pop() ?? '';

/**
 * The plugins installed user-wide, by `claude plugin list --json` (an array of `{ id: "name@marketplace", scope, … }`;
 * one installed for a project only is not). Null when it can't be read — never "nothing is installed": acting on that
 * would install, and so turn on, what is there.
 */
export function installedUserWide(listJson: string): Set<string> | null {
  try {
    const list = JSON.parse(listJson) as unknown;
    if (!Array.isArray(list)) return null;
    return new Set(
      list.flatMap((p) => (isObject(p) && typeof p.id === 'string' && (p.scope === undefined || p.scope === 'user') ? [p.id] : [])),
    );
  } catch {
    return null;
  }
}

/**
 * Whether nothing of the moberg-plugins marketplace is installed in a config folder, for any scope or project (Claude
 * Code's own record, read as unknown; `plugin list` shows only the current project's). Unreadable: false.
 */
export function marketplaceUnused(configDir: string): boolean {
  const data = readJson(path.join(configDir, 'plugins', 'installed_plugins.json'));
  if (!isObject(data) || !isObject(data.plugins)) return false;
  return !Object.entries(data.plugins).some(
    ([id, records]) => id.endsWith(`@${MARKETPLACE_NAME}`) && !(Array.isArray(records) && !records.length),
  );
}

/**
 * Installs the configured plugins for ONE account: `run` carries that account's environment. One not there yet is
 * installed and at once turned off user-wide (Dirigent's sessions turn it on); one installed before is brought to the
 * marketplace's newest (its list refreshed first) and its on/off left as it is — never installed again, which would
 * turn it on. One that can't be turned off is taken out again, so the next run starts over instead of finding it
 * "installed before" and leaving it on. Nothing configured: nothing is run, and the marketplace is not registered.
 */
function installFor(run: (args: string[]) => ReturnType<ClaudeRun>, specs: readonly string[]): { ok: boolean; message: string } {
  if (!specs.length) return { ok: true, message: "no plugins to install (Dirigent's own skills come with each session)" };
  if (!run(['--version']).ok) return { ok: false, message: 'Claude Code (the `claude` CLI) is not installed' };
  const list = run(['plugin', 'marketplace', 'list']);
  if (!(list.ok && list.stdout.includes(MARKETPLACE_NAME))) {
    const add = run(['plugin', 'marketplace', 'add', MARKETPLACE_REPO, '--scope', 'user', '--sparse', '.claude-plugin']);
    if (!add.ok)
      return {
        ok: false,
        message: `could not register the Claude Code plugin marketplace (run \`claude plugin marketplace add ${MARKETPLACE_REPO}\`)`,
      };
  } else run(['plugin', 'marketplace', 'update', MARKETPLACE_NAME]);
  const listed = run(['plugin', 'list', '--json']);
  const have = listed.ok ? installedUserWide(listed.stdout) : null;
  if (!have) return { ok: false, message: `could not read which Claude Code plugins are installed (${lastLine(listed) || 'no answer'})` };
  const said: string[] = [];
  const failed: string[] = [];
  for (const spec of specs) {
    if (have.has(spec)) {
      run(['plugin', 'update', spec]);
      said.push(`the Claude Code plugin ${spec} is installed`);
      continue;
    }
    const install = run(['plugin', 'install', spec, '--scope', 'user']);
    if (!install.ok) {
      const why = lastLine(install);
      failed.push(
        `could not install the Claude Code plugin ${spec}${why ? ` (${why})` : ''}: run \`claude plugin install ${spec} --scope user\``,
      );
      continue;
    }
    // Installed means turned on for every Claude of the account: off again, for Dirigent's sessions alone to turn on.
    const off = run(['plugin', 'disable', spec, '--scope', 'user']);
    if (off.ok) {
      said.push(`installed the Claude Code plugin ${spec} (on in Dirigent's sessions only)`);
      continue;
    }
    const undone = run(['plugin', 'uninstall', spec, '--scope', 'user']).ok;
    failed.push(
      `could not turn the Claude Code plugin ${spec} off for other Claudes (${lastLine(off)}): ` +
        (undone ? 'it was taken out again' : `run \`claude plugin disable ${spec} --scope user\``),
    );
  }
  return failed.length ? { ok: false, message: [...failed, ...said].join('; ') } : { ok: true, message: said.join('; ') };
}

type Folder = Pick<ClaudeAccount, 'name' | 'dir'>;

/** The environment change that makes `claude` act on one config folder (the default account: any inherited folder taken out). */
const folderEnv = (a: Folder): EnvDelta => (a.name === DEFAULT_ACCOUNT ? { CLAUDE_CONFIG_DIR: null } : { CLAUDE_CONFIG_DIR: a.dir });

/** The folder this process's own `CLAUDE_CONFIG_DIR` names, when no account is it: someone who sets it themselves. */
function ownConfigFolder(accounts: Folder[], env: NodeJS.ProcessEnv = process.env): Folder | null {
  const dir = env.CLAUDE_CONFIG_DIR;
  if (!dir || accounts.some((a) => path.resolve(a.dir) === path.resolve(dir))) return null;
  return fs.existsSync(dir) ? { name: dir, dir } : null;
}

/**
 * What each config folder still has user-wide: Dirigent's own plugin installed (builds before sessions carried it), and
 * the configured plugins turned on in that folder's settings.json. Only folders with something are listed. A repo's own
 * settings are not read: a plugin a project turns on stays on there.
 */
export function userWideSetups(accounts: Folder[] = setUpAccounts(), specs: string[] = configuredSpecs()): UserWideSetup[] {
  const folders: Folder[] = [...accounts];
  const own = ownConfigFolder(accounts);
  if (own) folders.push(own);
  if (!folders.length) folders.push({ name: DEFAULT_ACCOUNT, dir: path.join(os.homedir(), '.claude') });
  const out: UserWideSetup[] = [];
  for (const f of folders) {
    const settings = readJson(path.join(f.dir, 'settings.json'));
    const enabled = isObject(settings) && isObject(settings.enabledPlugins) ? settings.enabledPlugins : {};
    const on = specs.filter((s) => enabled[s] === true);
    const ownPlugins = userWideOwnPlugins(f.dir);
    if (ownPlugins.length || on.length) out.push({ name: f.name, dir: f.dir, ownPlugins, enabled: on });
  }
  return out;
}

/**
 * Make one folder session-only: Dirigent's own plugin uninstalled there, under each name it has (`ownPlugin`), the listed plugins turned off
 * user-wide (kept installed: Dirigent's sessions turn them on). The moberg-plugins marketplace goes only after that
 * uninstall and when no plugin of it is installed any more: removing it uninstalls every plugin of it (measured on
 * 2.1.352), so when that can't be read it stays.
 */
export function makeSessionOnlyWith(run: ClaudeRun, setup: UserWideSetup, o: { ownPlugin: boolean }): { ok: boolean; message: string } {
  // By its folder, whatever account it is: the default one's is `~/.claude` (an inherited folder taken out).
  const isDefault = path.resolve(setup.dir) === path.resolve(path.join(os.homedir(), '.claude'));
  const env: EnvDelta = isDefault ? { CLAUDE_CONFIG_DIR: null } : { CLAUDE_CONFIG_DIR: setup.dir };
  const said: string[] = [];
  const failed: string[] = [];
  if (o.ownPlugin && setup.ownPlugins.length) {
    for (const spec of setup.ownPlugins) {
      const r = run(['plugin', 'uninstall', spec, '--scope', 'user'], env);
      (r.ok ? said : failed).push(r.ok ? `removed ${spec}` : `could not remove ${spec} (${lastLine(r)})`);
    }
    if (!failed.length && marketplaceUnused(setup.dir) && run(['plugin', 'marketplace', 'remove', MARKETPLACE_NAME], env).ok)
      said.push(`removed the ${MARKETPLACE_NAME} marketplace (nothing of it is installed)`);
  }
  for (const spec of setup.enabled) {
    const r = run(['plugin', 'disable', spec, '--scope', 'user'], env);
    (r.ok ? said : failed).push(r.ok ? `${spec} is now on in Dirigent's sessions only` : `could not turn off ${spec} (${lastLine(r)})`);
  }
  return failed.length
    ? { ok: false, message: [...failed, ...said].join('; ') }
    : { ok: true, message: said.join('; ') || 'nothing to change' };
}

/**
 * The plugin lives in each account's config folder (`~/.claude/plugins`, or the account's own): installed once per account,
 * with that account's `CLAUDE_CONFIG_DIR`. With no account configured it is the single plain run it always was.
 */
export function claudeSkillsWith(
  run: ClaudeRun,
  accounts: () => ClaudeAccount[] = setUpAccounts,
  specs: () => string[] = configuredSpecs,
): AgentSkills {
  return {
    async install() {
      const list = accounts();
      const all = specs();
      if (list.length <= 1) return installFor((args) => run(args), all);
      // The default account takes any inherited folder out, so it never lands in another account's.
      const results = list.map((a) => ({ name: a.name, ...installFor((args) => run(args, folderEnv(a)), all) }));
      return { ok: results.every((r) => r.ok), message: results.map((r) => `${r.name}: ${r.message}`).join('; ') };
    },
    userWide: () => userWideSetups(accounts(), specs()),
    makeSessionOnly: (setup, o) => makeSessionOnlyWith(run, setup, o),
  };
}

export const claudeSkills: AgentSkills = claudeSkillsWith(runClaude);

/** The configured plugins into ONE account's folder: a new account (`dirigent account add`), which the install at setup didn't reach. */
export function installClaudeSkillsFor(dir: string, run: ClaudeRun = runClaude): { ok: boolean; message: string } {
  return installFor((args) => run(args, { CLAUDE_CONFIG_DIR: dir }), configuredSpecs());
}
