import { afterEach, describe, expect, it, vi } from 'vitest';

const skills = vi.hoisted(() => ({ installSkills: vi.fn() }));
vi.mock('../../src/core/agents/skills.js', () => skills);

import fs from 'node:fs';
import path from 'node:path';
import { installSkillsCommand, runSessionOnly } from '../../src/commands/install-skills.js';
import type { AgentAdapter } from '../../src/core/agents/types.js';

afterEach(() => vi.restoreAllMocks());

describe('dirigent install-skills', () => {
  it('prints each agent’s outcome and never fails', async () => {
    skills.installSkills.mockResolvedValue([
      { agent: 'Claude Code', ok: true, message: 'installed the Claude Code plugin mtk@moberg-plugins' },
      { agent: 'Echo', ok: false, message: 'not installed' },
    ]);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await (installSkillsCommand.handler as (a: unknown) => Promise<void>)({});
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines[0]).toBe('dirigent: Claude Code: installed the Claude Code plugin mtk@moberg-plugins');
    expect(lines[1]).toContain('dirigent: Echo: ');
    expect(lines[1]).toContain('not installed');
    expect(installSkillsCommand.describe).toBeTruthy(); // listed: --session-only is the user's
  });
});

describe('dirigent install-skills --session-only', () => {
  const setup = { name: 'default', dir: '/home/u/.claude', ownPlugins: ['work-tree@moberg-plugins'], enabled: ['mtk@moberg-plugins'] };
  function agent(setups: (typeof setup)[]) {
    const makeSessionOnly = vi.fn(() => ({ ok: true, message: 'done' }));
    const a = { name: 'Claude Code', skills: { install: vi.fn(), userWide: () => setups, makeSessionOnly } } as unknown as AgentAdapter;
    return { a, makeSessionOnly };
  }

  it('says what each folder has and changes nothing without a yes', async () => {
    const { a, makeSessionOnly } = agent([setup]);
    const lines: string[] = [];
    const ok = await runSessionOnly({}, { agents: [a], confirm: async () => false, log: (l) => lines.push(l) });
    expect(ok).toBe(true);
    expect(makeSessionOnly).not.toHaveBeenCalled();
    const text = lines.join('\n');
    expect(text).toContain('/home/u/.claude');
    expect(text).toContain("Dirigent's own plugin is installed for every Claude");
    expect(text).toContain('mtk@moberg-plugins is on for every Claude');
    expect(text).toContain('A plugin a repo turns on in its own settings is not touched');
    expect(text).toContain('Nothing changed.');
  });

  it('after a yes, makes each folder session-only, Dirigent’s own plugin included', async () => {
    const { a, makeSessionOnly } = agent([setup]);
    await runSessionOnly({}, { agents: [a], confirm: async () => true, log: () => {} });
    expect(makeSessionOnly).toHaveBeenCalledWith(setup, { ownPlugin: true });
  });

  it('dirigent web’s own step (configured only, no question) leaves Dirigent’s own plugin for the user to remove', async () => {
    const { a, makeSessionOnly } = agent([setup, { ...setup, name: 'client', enabled: [] }]);
    const confirm = vi.fn(async () => false);
    await runSessionOnly({ configuredOnly: true, yes: true }, { agents: [a], confirm, log: () => {} });
    expect(confirm).not.toHaveBeenCalled();
    // The folder with only Dirigent's own plugin is not touched at all.
    expect(makeSessionOnly.mock.calls).toEqual([[{ ...setup, ownPlugins: [] }, { ownPlugin: false }]]);
  });

  it('nothing user-wide: says so, asks nothing', async () => {
    const { a } = agent([]);
    const confirm = vi.fn(async () => true);
    const lines: string[] = [];
    await runSessionOnly({}, { agents: [a], confirm, log: (l) => lines.push(l) });
    expect(confirm).not.toHaveBeenCalled();
    expect(lines.join(' ')).toContain('Nothing is installed for every Claude');
  });

  it('`--yes` alone never skips the question: only with --configured', async () => {
    const builder = installSkillsCommand.builder as unknown;
    expect(builder).toBeTypeOf('function');
    const src = fs.readFileSync(path.join(process.cwd(), 'src/commands/install-skills.ts'), 'utf8');
    expect(src).toContain('yes: !!argv.yes && !!argv.configured');
  });

  it('is in `dirigent --help`', () => {
    expect(fs.readFileSync(path.join(process.cwd(), 'src/cli.ts'), 'utf8')).toContain('dirigent install-skills [--session-only]');
  });
});
