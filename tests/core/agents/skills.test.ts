import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  claudeSkillsWith,
  installedUserWide,
  makeSessionOnlyWith,
  MARKETPLACE_NAME,
  MARKETPLACE_REPO,
  OLD_PLUGIN_SPEC,
  PLUGIN_SPEC,
  pluginSpecs,
  userWideSetups,
  type ClaudeRun,
} from '../../../src/core/agents/claude/skills.js';
import { claudeAgent } from '../../../src/core/agents/claude/adapter.js';
import { agentById } from '../../../src/core/agents/index.js';
import type { AgentAdapter } from '../../../src/core/agents/types.js';
import { installSkills, skillsDir } from '../../../src/core/agents/skills.js';
import { SETTING_PATTERNS, SETTINGS } from '../../../src/core/settings/settings-schema.js';
import { PLUGIN_NAME_PATTERN } from '../../../src/core/agents/claude/skills.js';

const MTK = 'mtk@moberg-plugins';
const ONLY_MTK = () => [MTK];

/** Dirigent's skills and shipped plugins, given to each agent its own way (core/agents/skills.ts, agents/: `skills`). Never runs a real `claude`. */

/** A `claude` CLI that answers from a script, and records what it was asked. */
function fakeClaude(
  answers: {
    version?: boolean;
    list?: string;
    add?: boolean;
    install?: boolean | ((spec: string) => boolean);
    installed?: string;
    installErr?: string;
    disable?: boolean;
  } = {},
): { run: ClaudeRun; calls: string[][]; envs: unknown[] } {
  const calls: string[][] = [];
  const envs: unknown[] = [];
  const run: ClaudeRun = (args, env) => {
    calls.push(args);
    envs.push(env);
    if (args[0] === '--version') return { ok: answers.version ?? true, stdout: '2.1.0' };
    if (args[1] === 'marketplace' && args[2] === 'list') return { ok: true, stdout: answers.list ?? '' };
    if (args[1] === 'marketplace') return { ok: answers.add ?? true, stdout: '' };
    if (args[1] === 'install') {
      const ok = typeof answers.install === 'function' ? answers.install(args[2]!) : (answers.install ?? true);
      return { ok, stdout: '', stderr: ok ? '' : (answers.installErr ?? '') };
    }
    if (args[1] === 'disable') return { ok: answers.disable ?? true, stdout: '' };
    if (args[1] === 'list') return { ok: true, stdout: answers.installed ?? '[]' };
    return { ok: true, stdout: '' };
  };
  return { run, calls, envs };
}

const said = (calls: string[][]) => calls.map((c) => c.join(' '));

describe('the plugins shipped with Dirigent: installed, on in its sessions only', () => {
  it('mtk by default; the setting names others from moberg-plugins, or none — never Dirigent’s own, which is not installed', () => {
    expect(pluginSpecs(null)).toEqual([MTK]);
    expect(pluginSpecs({})).toEqual([MTK]);
    expect(pluginSpecs({ claudePlugins: [] })).toEqual([]);
    expect(pluginSpecs({ claudePlugins: ['docume', ' mtk ', 'docume'] })).toEqual(['docume@moberg-plugins', MTK]);
    // Dirigent's own, a spec with its marketplace, a path, a flag: none of them is a name in moberg-plugins.
    expect(pluginSpecs({ claudePlugins: ['dirigent', 'work-tree', 'mtk@elsewhere', '../x', '--scope', 7] })).toEqual([]);
    expect(new RegExp(PLUGIN_NAME_PATTERN).source).toBe(new RegExp(SETTING_PATTERNS.pluginName).source);
    expect(SETTINGS.some((x) => x.path === 'claudePlugins')).toBe(true);
  });

  it('a first install registers the marketplace, installs user-wide, then turns the plugin off for other Claudes', async () => {
    const { run, calls } = fakeClaude();
    const r = await claudeSkillsWith(run, undefined, ONLY_MTK).install({ skillsDir: null });
    expect(r.ok).toBe(true);
    expect(r.message).toContain("on in Dirigent's sessions only");
    expect(said(calls)).toEqual([
      '--version',
      'plugin marketplace list',
      `plugin marketplace add ${MARKETPLACE_REPO} --scope user --sparse .claude-plugin`,
      'plugin list --json',
      `plugin install ${MTK} --scope user`,
      `plugin disable ${MTK} --scope user`,
    ]);
  });

  it('one installed before is only updated (the marketplace refreshed first): never installed again, which would turn it on', async () => {
    const installed = JSON.stringify([{ id: MTK, enabled: false }]);
    const { run, calls } = fakeClaude({ list: MARKETPLACE_NAME, installed });
    const r = await claudeSkillsWith(run, undefined, ONLY_MTK).install({ skillsDir: null });
    expect(r).toEqual({ ok: true, message: `the Claude Code plugin ${MTK} is installed` });
    expect(said(calls)).toEqual([
      '--version',
      'plugin marketplace list',
      `plugin marketplace update ${MARKETPLACE_NAME}`,
      'plugin list --json',
      `plugin update ${MTK}`,
    ]);
  });

  it('one that can’t be installed fails the whole, saying which and how by hand; the others still are', async () => {
    const { run } = fakeClaude({ install: (spec) => spec !== 'docume@moberg-plugins', installErr: 'network unreachable' });
    const r = await claudeSkillsWith(run, undefined, () => ['docume@moberg-plugins', MTK]).install({ skillsDir: null });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('could not install the Claude Code plugin docume@moberg-plugins (network unreachable)');
    expect(r.message).toContain('claude plugin install docume@moberg-plugins --scope user');
    expect(r.message).toContain(`installed the Claude Code plugin ${MTK}`);
  });

  it('one that can’t be turned off is taken out again and fails, so the next run starts over instead of leaving it on', async () => {
    const { run, calls } = fakeClaude({ disable: false });
    const r = await claudeSkillsWith(run, undefined, ONLY_MTK).install({ skillsDir: null });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/could not turn .*mtk@moberg-plugins off for other Claudes.*taken out again/);
    expect(said(calls).at(-1)).toBe(`plugin uninstall ${MTK} --scope user`);
  });

  it('a plugin list that can’t be read fails: installing on a guess would turn on, or off, what the user set', async () => {
    for (const installed of ['not json', '{}']) {
      const { run, calls } = fakeClaude({ list: MARKETPLACE_NAME, installed });
      const r = await claudeSkillsWith(run, undefined, ONLY_MTK).install({ skillsDir: null });
      expect(r.ok).toBe(false);
      expect(r.message).toContain('could not read which Claude Code plugins are installed');
      expect(calls.some((c) => c[1] === 'install' || c[1] === 'disable')).toBe(false);
    }
  });

  it('nothing configured: nothing is run, and no marketplace is registered', async () => {
    const { run, calls } = fakeClaude();
    const r = await claudeSkillsWith(run, undefined, () => []).install({ skillsDir: null });
    expect(r.ok).toBe(true);
    expect(calls).toEqual([]);
  });

  it('no `claude` CLI, or a marketplace it can’t add: says so, installs nothing', async () => {
    const none = fakeClaude({ version: false });
    expect(await claudeSkillsWith(none.run, undefined, ONLY_MTK).install({ skillsDir: null })).toEqual({
      ok: false,
      message: 'Claude Code (the `claude` CLI) is not installed',
    });
    expect(none.calls).toEqual([['--version']]);
    const refused = fakeClaude({ add: false });
    const r = await claudeSkillsWith(refused.run, undefined, ONLY_MTK).install({ skillsDir: null });
    expect(r.ok).toBe(false);
    expect(r.message).toContain(`claude plugin marketplace add ${MARKETPLACE_REPO}`);
    expect(refused.calls.some((c) => c[1] === 'install')).toBe(false);
  });

  it('reads `claude plugin list --json`: what is installed user-wide, not for one project; null when it can’t', () => {
    const json = JSON.stringify([{ id: MTK, scope: 'user' }, { id: 'old@shape' }, { id: 'one@project', scope: 'project' }]);
    expect(installedUserWide(json)).toEqual(new Set([MTK, 'old@shape']));
    expect(installedUserWide('[]')).toEqual(new Set());
    expect(installedUserWide('not json')).toBeNull();
    expect(installedUserWide('{}')).toBeNull();
  });
});

describe('what earlier builds left for every Claude, made session-only', () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'user-wide-'));
  /** A config folder: Dirigent's own plugin recorded at user scope, and plugins on or off in its settings. */
  function folder(o: { own?: string[]; enabled?: Record<string, boolean> }): string {
    const dir = tmp();
    if (o.own) {
      fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'plugins', 'installed_plugins.json'),
        JSON.stringify({ plugins: Object.fromEntries(o.own.map((spec) => [spec, [{ scope: 'user', installPath: dir }]])) }),
      );
    }
    if (o.enabled) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ enabledPlugins: o.enabled }));
    return dir;
  }

  it('lists only the folders that have something: Dirigent’s own plugin installed, a shipped plugin turned on', () => {
    const both = folder({ own: [OLD_PLUGIN_SPEC], enabled: { [MTK]: true } });
    const off = folder({ enabled: { [MTK]: false } });
    const clean = folder({});
    const accounts = [
      { name: 'default', dir: both },
      { name: 'client', dir: off },
      { name: 'other', dir: clean },
    ];
    expect(userWideSetups(accounts, [MTK])).toEqual([{ name: 'default', dir: both, ownPlugins: [OLD_PLUGIN_SPEC], enabled: [MTK] }]);
  });

  /** What `installed_plugins.json` says is left once Dirigent's own is uninstalled. */
  const record = (dir: string, text: string) => fs.writeFileSync(path.join(dir, 'plugins', 'installed_plugins.json'), text);
  const both = (dir: string) => ({ name: 'client', dir, ownPlugins: [OLD_PLUGIN_SPEC], enabled: [MTK] });

  it('uninstalls Dirigent’s own, turns the shipped ones off, in that folder', () => {
    const dir = folder({ own: [OLD_PLUGIN_SPEC], enabled: { [MTK]: true } });
    const { run, calls, envs } = fakeClaude();
    expect(makeSessionOnlyWith(run, both(dir), { ownPlugin: true }).ok).toBe(true);
    expect(said(calls)).toEqual([`plugin uninstall ${OLD_PLUGIN_SPEC} --scope user`, `plugin disable ${MTK} --scope user`]);
    expect(envs.every((e) => (e as { CLAUDE_CONFIG_DIR?: string }).CLAUDE_CONFIG_DIR === dir)).toBe(true);
  });

  it('Dirigent’s own under both names (before and after the rename): each is found and uninstalled', () => {
    const dir = folder({ own: [OLD_PLUGIN_SPEC, PLUGIN_SPEC] });
    const [setup] = userWideSetups([{ name: 'client', dir }], [MTK]);
    expect([...setup!.ownPlugins].sort()).toEqual([PLUGIN_SPEC, OLD_PLUGIN_SPEC]);
    const { run, calls } = fakeClaude();
    expect(makeSessionOnlyWith(run, setup!, { ownPlugin: true }).ok).toBe(true);
    expect(said(calls).sort()).toEqual([
      `plugin uninstall ${PLUGIN_SPEC} --scope user`,
      `plugin uninstall ${OLD_PLUGIN_SPEC} --scope user`,
    ]);
  });

  it('the marketplace goes only when nothing of it is known to be left: removing it uninstalls its plugins', () => {
    const removed = (text: string) => {
      const dir = folder({ own: [OLD_PLUGIN_SPEC] });
      record(dir, text);
      const { run, calls } = fakeClaude();
      makeSessionOnlyWith(run, { ...both(dir), enabled: [] }, { ownPlugin: true });
      return said(calls).includes(`plugin marketplace remove ${MARKETPLACE_NAME}`);
    };
    expect(removed(JSON.stringify({ plugins: {} }))).toBe(true);
    expect(removed(JSON.stringify({ plugins: { 'other@elsewhere': [{ scope: 'user' }] } }))).toBe(true);
    expect(removed(JSON.stringify({ plugins: { [MTK]: [{ scope: 'user' }] } }))).toBe(false);
    // One installed for a project somewhere: `plugin list` would not show it here.
    expect(removed(JSON.stringify({ plugins: { [MTK]: [{ scope: 'project', projectPath: '/elsewhere' }] } }))).toBe(false);
    expect(removed('half a fi')).toBe(false);
  });

  it('`ownPlugin: false` (dirigent web’s own step) only turns the shipped ones off: no uninstall, no marketplace', () => {
    const dir = folder({ own: [OLD_PLUGIN_SPEC] });
    record(dir, JSON.stringify({ plugins: {} }));
    const { run, calls } = fakeClaude();
    makeSessionOnlyWith(run, both(dir), { ownPlugin: false });
    expect(said(calls)).toEqual([`plugin disable ${MTK} --scope user`]);
  });
});

describe('installSkills: every agent that takes them, each its own way', () => {
  it('the shipped skills folder is found, with the three skills', () => {
    const dir = skillsDir();
    expect(dir).not.toBeNull();
    expect(fs.existsSync(path.join(dir!, 'dirigent-sessions', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir!, 'dg-review', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir!, 'dirigent-plan', 'SKILL.md'))).toBe(true);
    expect(claudeAgent.skills).toBeDefined();
  });

  it('the dirigent-plan skill is named, teaches the agent commands, and names only real `dirigent plan` subcommands', () => {
    const text = fs.readFileSync(path.join(skillsDir()!, 'dirigent-plan', 'SKILL.md'), 'utf8');
    expect(text).toMatch(/^---\nname: dirigent-plan\n/);
    for (const c of ['submit', 'schema', 'status', 'reply', 'export']) expect(text).toContain(`dirigent plan ${c}`);
    const real = new Set(['submit', 'status', 'reply', 'schema', 'export', 'mode', 'approve', 'request-changes']);
    const planCommand = fs.readFileSync(path.resolve(__dirname, '../../../src/commands/plan.ts'), 'utf8');
    for (const sub of real) expect(planCommand).toMatch(new RegExp(`command: ['\`"]${sub}[ '\`"<\\[]|act: '${sub}'|actCommand\\('${sub}'`));
    const named = [...text.matchAll(/dirigent plan ([a-z][a-z-]*)/g)];
    expect(named.length).toBeGreaterThan(4);
    for (const m of named) expect(real.has(m[1]!)).toBe(true);
  });

  it('hands each the folder; an agent without skills is skipped; one that throws is reported, the rest still run', async () => {
    const got: Array<string | null> = [];
    const agent = (name: string, skills?: AgentAdapter['skills']): AgentAdapter => ({
      ...agentById(name),
      name,
      ...(skills ? { skills } : {}),
    });
    const out = await installSkills(
      [
        agent('Echo', { install: async ({ skillsDir }) => (got.push(skillsDir), { ok: true, message: 'copied' }) }),
        agent('Plain'),
        agent('Broken', {
          install: async () => {
            throw new Error('disk full');
          },
        }),
        agent('Late', { install: async () => ({ ok: true, message: 'linked' }) }),
      ],
      '/pkg/plugins/dirigent/skills',
    );
    expect(got).toEqual(['/pkg/plugins/dirigent/skills']);
    expect(out).toEqual([
      { agent: 'Echo', ok: true, message: 'copied' },
      { agent: 'Broken', ok: false, message: 'disk full' },
      { agent: 'Late', ok: true, message: 'linked' },
    ]);
    // No folder next to work: each agent judges (Claude's come from its marketplace and don't need it).
    const seen: Array<string | null> = [];
    expect(
      await installSkills(
        [agent('Echo', { install: async ({ skillsDir }) => (seen.push(skillsDir), { ok: true, message: 'from its marketplace' }) })],
        null,
      ),
    ).toEqual([{ agent: 'Echo', ok: true, message: 'from its marketplace' }]);
    expect(seen).toEqual([null]);
  });
});

describe('the skills speak to any agent', () => {
  it('no skill tells the agent it is Claude', () => {
    const dir = skillsDir()!;
    for (const name of ['dirigent-sessions', 'dg-review']) {
      const text = fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8').replace('(Claude Code, or another agent)', '');
      expect(text, name).not.toMatch(/Claude/);
    }
  });
});
