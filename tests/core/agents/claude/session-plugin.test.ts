import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configDirOf,
  isSessionPluginPath,
  pluginStamp,
  sessionPluginDir,
  sessionPluginPath,
  syncSessionPlugin,
  userWideInstallActive,
  workPluginSource,
} from '../../../../src/core/agents/claude/session-plugin.js';
import { withSessionPlugin } from '../../../../src/core/agents/claude/session-settings.js';
import { forgetClaudeVersions, warmClaudeVersion } from '../../../../src/core/agents/claude/version.js';
import { claudeSessionSettings } from '../../../../src/core/agents/claude/session-settings.js';
import { mergeSettings } from '../../../../src/core/agents/claude/setup-copy.js';
import type { AiToolSpec } from '../../../../src/core/platform/ai-launcher.js';

/** Dirigent's skills ride with the Claudes it starts (`--plugin-dir`), never a user-wide install. */

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'session-plugin-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  forgetClaudeVersions();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  fs.rmSync(path.join(os.homedir(), '.work', 'claude-plugin'), { recursive: true, force: true });
});

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A plugin folder as the package ships one. */
function plugin(dir: string, skills: Record<string, string>): string {
  write(path.join(dir, '.claude-plugin', 'plugin.json'), '{"name":"dirigent"}');
  for (const [name, text] of Object.entries(skills)) write(path.join(dir, 'skills', name, 'SKILL.md'), text);
  return dir;
}

/** A config folder with Dirigent's plugin recorded as Claude Code records it. */
function account(o: { spec?: string; scope?: string; enabled?: unknown; files?: boolean } = {}): string {
  const spec = o.spec ?? 'work-tree@moberg-plugins';
  const dir = fs.mkdtempSync(path.join(tmp, 'account-'));
  const installPath = path.join(dir, 'plugins', 'cache', 'moberg-plugins', spec.split('@')[0]!, '1.10.0');
  if (o.files !== false) fs.mkdirSync(installPath, { recursive: true });
  write(
    path.join(dir, 'plugins', 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { [spec]: [{ scope: o.scope ?? 'user', installPath }] } }),
  );
  if (o.enabled !== undefined) write(path.join(dir, 'settings.json'), JSON.stringify({ enabledPlugins: { [spec]: o.enabled } }));
  return dir;
}

describe('the copy Dirigent gives its sessions', () => {
  it('is a mirror of the package’s plugin: written when it differs, left alone when not, a file the package dropped goes', () => {
    const src = plugin(path.join(tmp, 'src'), { one: 'first', two: 'second' });
    const dest = path.join(tmp, 'home', 'claude-plugin', 'dirigent');
    syncSessionPlugin(src, dest);
    expect(fs.readFileSync(path.join(dest, 'skills', 'two', 'SKILL.md'), 'utf-8')).toBe('second');
    expect(pluginStamp(dest)).toBe(pluginStamp(src));

    const before = fs.statSync(path.join(dest, 'skills', 'one', 'SKILL.md')).ino;
    syncSessionPlugin(src, dest);
    expect(fs.statSync(path.join(dest, 'skills', 'one', 'SKILL.md')).ino).toBe(before); // not written again

    fs.rmSync(path.join(src, 'skills', 'two'), { recursive: true });
    fs.writeFileSync(path.join(src, 'skills', 'one', 'SKILL.md'), 'changed');
    syncSessionPlugin(src, dest);
    expect(fs.existsSync(path.join(dest, 'skills', 'two'))).toBe(false);
    expect(fs.readFileSync(path.join(dest, 'skills', 'one', 'SKILL.md'), 'utf-8')).toBe('changed');
    expect(fs.readdirSync(path.dirname(dest)).sort()).toEqual(['dirigent', 'dirigent.stamp']); // nothing left beside it
  });

  it('this repo ships the plugin, and a session gets its copy under ~/.work', () => {
    expect(workPluginSource()).toBeTruthy();
    const dir = sessionPluginDir({ env: {} });
    expect(dir).toBe(sessionPluginPath());
    expect(fs.existsSync(path.join(dir!, 'skills', 'dirigent-sessions', 'SKILL.md'))).toBe(true);
  });

  it('the dev server (`write: false`) names the installed Dirigent’s copy and never writes its own', () => {
    expect(sessionPluginDir({ write: false, env: {} })).toBeNull(); // none written yet: no flag
    const dest = plugin(sessionPluginPath(), { only: 'the installed one' });
    expect(sessionPluginDir({ write: false, env: {} })).toBe(dest);
    expect(fs.readdirSync(path.join(dest, 'skills'))).toEqual(['only']);
  });

  // By a failing fs call, not a read-only folder: Windows ignores that mode, and so does root.
  it('a copy that cannot be written keeps the one that is there, and never throws', () => {
    const dest = plugin(sessionPluginPath(), { old: 'kept' });
    fs.writeFileSync(`${dest}.stamp`, 'another version');
    const cp = vi.spyOn(fs, 'cpSync').mockImplementation(() => {
      throw new Error('EACCES');
    });
    expect(sessionPluginDir({ env: {} })).toBe(dest);
    expect(cp).toHaveBeenCalled();
    expect(fs.readdirSync(path.join(dest, 'skills'))).toEqual(['old']);
  });

  it('a new copy that cannot be moved in puts the old one back whole, and is tried again at the next start', () => {
    const src = plugin(path.join(tmp, 'src'), { fresh: 'new' });
    const dest = plugin(path.join(tmp, 'home', 'dirigent'), { old: 'kept' });
    const real = fs.renameSync;
    const mv = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from).includes('.tmp-')) throw new Error('EPERM');
      real(from, to);
    });
    expect(() => syncSessionPlugin(src, dest)).toThrow('EPERM');
    expect(fs.readdirSync(path.join(dest, 'skills'))).toEqual(['old']);
    expect(fs.readdirSync(path.dirname(dest))).toEqual(['dirigent']); // no spare copies, no stamp for what didn't go in
    mv.mockRestore();
    syncSessionPlugin(src, dest);
    expect(fs.readdirSync(path.join(dest, 'skills'))).toEqual(['fresh']);
  });

  it('a Claude Code known to be older than 2.1.76 gets none; an unknown or a current one does', async () => {
    const io = (v: string) => ({ find: () => '/bin/claude', stamp: () => null, version: async () => `${v} (Claude Code)\n` });
    await warmClaudeVersion(io('2.1.75'));
    expect(sessionPluginDir({ env: {} })).toBeNull();
    forgetClaudeVersions();
    await warmClaudeVersion(io('2.1.76'));
    expect(sessionPluginDir({ env: {} })).toBe(sessionPluginPath());
  });
});

describe('a config folder that has the user-wide install on gets no flag', () => {
  it('the folder is the environment’s CLAUDE_CONFIG_DIR, else ~/.claude', () => {
    expect(configDirOf({ CLAUDE_CONFIG_DIR: '/accounts/client' })).toBe('/accounts/client');
    expect(configDirOf({})).toBe(path.join(os.homedir(), '.claude'));
  });

  it('on: a user-scope record whose files exist, enabled in that folder’s settings', () => {
    expect(userWideInstallActive(account({ enabled: true }))).toBe(true); // the name earlier builds installed
    expect(userWideInstallActive(account({ spec: 'dirigent@moberg-plugins', enabled: true }))).toBe(true);
  });

  it('anything else is off: turned off, never enabled, another scope, its files gone, nothing there, unreadable', () => {
    expect(userWideInstallActive(account({ enabled: false }))).toBe(false);
    expect(userWideInstallActive(account({}))).toBe(false);
    expect(userWideInstallActive(account({ enabled: true, scope: 'project' }))).toBe(false);
    expect(userWideInstallActive(account({ enabled: true, files: false }))).toBe(false);
    expect(userWideInstallActive(path.join(tmp, 'nothing'))).toBe(false);
    const broken = account({ enabled: true });
    fs.writeFileSync(path.join(broken, 'plugins', 'installed_plugins.json'), '{not json');
    expect(userWideInstallActive(broken)).toBe(false);
  });

  it('such a session gets no folder; the user’s own CLAUDE_CONFIG_DIR is the one read', () => {
    const dir = account({ enabled: true });
    expect(sessionPluginDir({ env: { CLAUDE_CONFIG_DIR: dir } })).toBeNull();
    expect(sessionPluginDir({ env: {} })).toBe(sessionPluginPath());
  });
});

describe('`--plugin-dir` on the tool', () => {
  const tool = (baseArgs: string[]): AiToolSpec => ({ cmd: 'claude', baseArgs }) as AiToolSpec;

  it('comes first, once, so an option always follows its value', () => {
    expect(withSessionPlugin(tool(['--settings', '/s.json', '--model', 'opus']), '/h/.work/claude-plugin/dirigent').baseArgs).toEqual([
      '--plugin-dir',
      '/h/.work/claude-plugin/dirigent',
      '--settings',
      '/s.json',
      '--model',
      'opus',
    ]);
  });

  it('an older one of Dirigent’s goes (another home too); the user’s own stays; null only takes Dirigent’s out', () => {
    const stored = tool([
      '--plugin-dir',
      '/old/home/.work/claude-plugin/work-tree',
      '--plugin-dir',
      '/mine/plugin',
      '--settings',
      '/s.json',
    ]);
    expect(withSessionPlugin(stored, '/h/.work/claude-plugin/dirigent').baseArgs).toEqual([
      '--plugin-dir',
      '/h/.work/claude-plugin/dirigent',
      '--plugin-dir',
      '/mine/plugin',
      '--settings',
      '/s.json',
    ]);
    expect(withSessionPlugin(stored, null).baseArgs).toEqual(['--plugin-dir', '/mine/plugin', '--settings', '/s.json']);
  });

  it('knows its own folder by its last two names, under either separator', () => {
    expect(isSessionPluginPath('/h/.work/claude-plugin/dirigent')).toBe(true);
    expect(isSessionPluginPath('C:\\Users\\a\\.work\\claude-plugin\\dirigent')).toBe(true);
    expect(isSessionPluginPath('/h/.work/claude-plugin/work-tree')).toBe(true); // before the rename
    expect(isSessionPluginPath('/repo/plugins/dirigent')).toBe(false);
    expect(isSessionPluginPath(undefined)).toBe(false);
  });
});

describe('the plugins shipped with Dirigent, on in its sessions', () => {
  it('Dirigent’s settings file turns on the configured plugins; none configured: no key', () => {
    const on = claudeSessionSettings({ statusLine: false, plugins: ['mtk@moberg-plugins'] });
    expect(on.enabledPlugins).toEqual({ 'mtk@moberg-plugins': true });
    expect('enabledPlugins' in claudeSessionSettings({ statusLine: false, plugins: [] })).toBe(false);
    expect('enabledPlugins' in claudeSessionSettings({ statusLine: false })).toBe(false);
  });

  it('copy-setup never carries the on/off of a plugin Dirigent manages; others still merge', () => {
    const merged = mergeSettings(
      { enabledPlugins: { 'work-tree@moberg-plugins': true, 'mtk@moberg-plugins': false, 'other@elsewhere': true } },
      { enabledPlugins: { 'mtk@moberg-plugins': true } },
      (id) => id.endsWith('@moberg-plugins'),
    );
    expect(merged.enabledPlugins).toEqual({ 'mtk@moberg-plugins': true, 'other@elsewhere': true });
  });
});
