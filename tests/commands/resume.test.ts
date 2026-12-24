import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { saveConfig, type WorkConfig } from '../../src/core/platform/config.js';
import { saveHistory, loadHistory, type WorktreeSession } from '../../src/core/sessions/history.js';

// Mock interactive prompt and AI launcher
vi.mock('@inquirer/prompts', () => ({
  select: vi.fn(),
}));
vi.mock('../../src/core/platform/launch.js', () => ({
  launchAi: vi.fn(),
}));

import { resumeCommand } from '../../src/commands/resume.js';
import { recentCommand } from '../../src/commands/recent.js';
import { select } from '@inquirer/prompts';
import { launchAi } from '../../src/core/platform/launch.js';
import { buildAiLaunchArgs } from '../../src/core/platform/ai-launcher.js';
import yargs, { type Argv } from 'yargs';
import { treeCommand } from '../../src/commands/tree.js';
import { UNSAFE_GONE, warnRetiredUnsafe } from '../../src/commands/shared/retired-unsafe.js';

let tmpDir: string;
let worktreePath: string;

const OLD_TIMESTAMP = '2025-01-01T00:00:00.000Z';

function seedConfig(): void {
  const config: WorkConfig = {
    worktreesRoot: '/tmp/wt',
    repos: { api: '/repos/api' },
    groups: {},
    copyFiles: [],
  };
  saveConfig(config);
}

function seedHistory(sessions: WorktreeSession[]): void {
  saveHistory(sessions);
}

function makeSession(overrides: Partial<WorktreeSession> = {}): WorktreeSession {
  return {
    target: 'api',
    isGroup: false,
    branch: 'feature/test',
    paths: [worktreePath],
    createdAt: OLD_TIMESTAMP,
    lastAccessedAt: OLD_TIMESTAMP,
    ...overrides,
  };
}

/** Write a fake Claude transcript for a cwd under the mocked ~/.claude/projects
 *  so resolveResumeLaunch sees a resumable conversation (resume: true). */
function seedTranscript(cwd: string): void {
  const slug = path.resolve(cwd).replace(/[^A-Za-z0-9]/g, '-');
  const dir = path.join(tmpDir, '.claude', 'projects', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.jsonl'), '{}\n');
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-test-'));
  worktreePath = path.join(tmpDir, 'fake-worktree');
  fs.mkdirSync(worktreePath, { recursive: true });

  vi.spyOn(os, 'homedir').mockReturnValue(tmpDir);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  process.exitCode = undefined;
});

describe('the session’s own agent', () => {
  it('dirigent resume / dirigent recent launch the agent a session was created with; one with no adapter never gets --continue', async () => {
    vi.mocked(launchAi).mockClear();
    // The default is now opencode; this session was created with Claude.
    saveConfig({ worktreesRoot: '/tmp/wt', repos: { api: '/repos/api' }, groups: {}, copyFiles: [], aiCommand: 'opencode' });
    const claudes = makeSession({ agent: 'claude' });
    seedHistory([claudes]);
    seedTranscript(worktreePath);
    vi.mocked(select).mockResolvedValueOnce(claudes);
    await (resumeCommand.handler as (argv: unknown) => unknown)({ _: [] });
    expect(launchAi).toHaveBeenLastCalledWith(worktreePath, expect.objectContaining({ cmd: 'claude' }), { resume: true }, undefined);
    // One from before (nothing recorded) follows the default: opencode, and no --continue (a Claude transcript says nothing about it).
    const old = makeSession();
    seedHistory([old]);
    vi.mocked(select).mockResolvedValueOnce(old);
    await (recentCommand.handler as (argv: unknown) => unknown)({ count: 10, resume: true, _: [] });
    expect(launchAi).toHaveBeenCalledTimes(2);
    expect(launchAi).toHaveBeenLastCalledWith(worktreePath, expect.objectContaining({ cmd: 'opencode' }), { resume: false }, undefined);
  });
});

describe('a session whose conversation was in Chat', () => {
  const A = '0a1b2c3d-1111-4222-8333-444455556666';
  const B = '0a1b2c3d-7777-4888-9999-aaaabbbbcccc';
  const seed = (id: string) => {
    seedTranscript(worktreePath);
    const dir = path.join(tmpDir, '.claude', 'projects', path.resolve(worktreePath).replace(/[^A-Za-z0-9]/g, '-'));
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), '{}\n');
  };
  const lastOpts = () => vi.mocked(launchAi).mock.calls.at(-1)![2];
  /** The agent's command line, as `launchAi` makes it. */
  const lastArgs = () => {
    const [, tool, opts] = vi.mocked(launchAi).mock.calls.at(-1)!;
    return buildAiLaunchArgs(tool, opts).args;
  };

  it('dirigent resume / dirigent recent resume it by its id, the one it is in now though the picker showed an older row', async () => {
    seedConfig();
    seed(A);
    seed(B);
    const listed = makeSession({ conversation: { id: A, chat: true } });
    seedHistory([listed]);
    // Its hook records another while the picker waits on you.
    vi.mocked(select).mockImplementationOnce((async () => {
      seedHistory([{ ...listed, conversation: { id: B, chat: true } }]);
      return listed;
    }) as never);
    await (resumeCommand.handler as (argv: unknown) => unknown)({ _: [] });
    expect(lastOpts()).toEqual({ resume: true, resumeId: B });
    expect(lastArgs().slice(-2)).toEqual(['--resume', B]);
    vi.mocked(select).mockResolvedValueOnce(listed);
    await (recentCommand.handler as (argv: unknown) => unknown)({ count: 10, resume: true, _: [] });
    expect(lastOpts()).toEqual({ resume: true, resumeId: B });
    expect(lastArgs().slice(-2)).toEqual(['--resume', B]);
  });

  it('dirigent tree started in this terminal (--no-host) resumes it by its id; --fresh starts a new one', async () => {
    const repo = path.join(tmpDir, 'repos', 'api');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first']);
    saveConfig({ worktreesRoot: path.join(tmpDir, 'wt'), repos: { api: repo }, groups: {}, copyFiles: [] });
    worktreePath = repo;
    seed(A);
    seedHistory([makeSession({ branch: 'main', paths: [repo], conversation: { id: A, chat: true } })]);
    const tree = (extra: object) =>
      (treeCommand.handler as (argv: unknown) => Promise<void>)({ target: 'api', host: false, ...extra, _: [] });
    await tree({});
    expect(lastOpts()).toEqual({ resume: true, resumeId: A });
    expect(lastArgs().slice(-2)).toEqual(['--resume', A]);
    await tree({ fresh: true });
    expect(lastOpts()).toEqual({ resume: false });
    expect(lastArgs()).not.toContain('--resume');
  });
});

describe("the session's Claude account", () => {
  it('dirigent resume / dirigent recent start Claude on the session’s account and look for its conversation in that account’s folder', async () => {
    vi.mocked(launchAi).mockClear();
    const dir = path.join(tmpDir, '.claude-work');
    saveConfig({ worktreesRoot: '/tmp/wt', repos: { api: '/repos/api' }, groups: {}, copyFiles: [], claudeAccounts: { work: dir } });
    const onWork = makeSession({ account: 'work' });
    seedHistory([onWork]);
    // A conversation only in the default account's folder: not this session's.
    seedTranscript(worktreePath);
    vi.mocked(select).mockResolvedValueOnce(onWork);
    await (resumeCommand.handler as (argv: unknown) => unknown)({ _: [] });
    expect(launchAi).toHaveBeenLastCalledWith(worktreePath, expect.anything(), { resume: false }, undefined, {
      CLAUDE_CONFIG_DIR: dir,
    });
    // One in the account's own folder is continued.
    const slug = path.resolve(worktreePath).replace(/[^A-Za-z0-9]/g, '-');
    fs.mkdirSync(path.join(dir, 'projects', slug), { recursive: true });
    fs.writeFileSync(path.join(dir, 'projects', slug, 's.jsonl'), '{}\n');
    vi.mocked(select).mockResolvedValueOnce(onWork);
    await (recentCommand.handler as (argv: unknown) => unknown)({ count: 10, resume: true, _: [] });
    expect(launchAi).toHaveBeenLastCalledWith(worktreePath, expect.anything(), { resume: true }, undefined, {
      CLAUDE_CONFIG_DIR: dir,
    });
  });
});

describe('resume updates lastAccessedAt', () => {
  it('updates lastAccessedAt when resuming', async () => {
    seedConfig();
    const session = makeSession();
    seedHistory([session]);
    seedTranscript(worktreePath); // existing conversation → resume: true

    vi.mocked(select).mockResolvedValueOnce(session);

    await (resumeCommand.handler as (argv: unknown) => unknown)({ _: [] });

    const history = loadHistory();
    expect(history).toHaveLength(1);
    expect(history[0].lastAccessedAt).not.toBe(OLD_TIMESTAMP);
    expect(new Date(history[0].lastAccessedAt).getTime()).toBeGreaterThan(new Date(OLD_TIMESTAMP).getTime());
    expect(launchAi).toHaveBeenCalledWith(
      worktreePath,
      expect.objectContaining({ cmd: 'claude' }),
      { resume: true },
      undefined, // no port on this session
    );
  });

  it('passes the session port to launchAi as $PORT', async () => {
    seedConfig();
    const session = makeSession({ port: 3042 });
    seedHistory([session]);
    seedTranscript(worktreePath);

    vi.mocked(select).mockResolvedValueOnce(session);

    await (resumeCommand.handler as (argv: unknown) => unknown)({ _: [] });

    expect(launchAi).toHaveBeenCalledWith(worktreePath, expect.objectContaining({ cmd: 'claude' }), { resume: true }, 3042);
  });

  it('starts a fresh session (resume: false) when no transcript exists', async () => {
    seedConfig();
    const session = makeSession();
    seedHistory([session]);
    // No seedTranscript — Claude was never used in this worktree.

    vi.mocked(select).mockResolvedValueOnce(session);

    await (resumeCommand.handler as (argv: unknown) => unknown)({ _: [] });

    expect(launchAi).toHaveBeenCalledWith(worktreePath, expect.objectContaining({ cmd: 'claude' }), { resume: false }, undefined);
  });

  it('preserves createdAt when resuming', async () => {
    seedConfig();
    const session = makeSession();
    seedHistory([session]);

    vi.mocked(select).mockResolvedValueOnce(session);

    await (resumeCommand.handler as (argv: unknown) => unknown)({ _: [] });

    const history = loadHistory();
    expect(history[0].createdAt).toBe(OLD_TIMESTAMP);
  });
});

describe('recent --resume updates lastAccessedAt', () => {
  it('updates lastAccessedAt when resuming', async () => {
    seedConfig();
    const session = makeSession();
    seedHistory([session]);
    seedTranscript(worktreePath);

    vi.mocked(select).mockResolvedValueOnce(session);

    await (recentCommand.handler as (argv: unknown) => unknown)({
      count: 10,
      resume: true,
      _: [],
    });

    const history = loadHistory();
    expect(history).toHaveLength(1);
    expect(history[0].lastAccessedAt).not.toBe(OLD_TIMESTAMP);
    expect(new Date(history[0].lastAccessedAt).getTime()).toBeGreaterThan(new Date(OLD_TIMESTAMP).getTime());
    expect(launchAi).toHaveBeenCalledWith(
      worktreePath,
      expect.objectContaining({ cmd: 'claude' }),
      { resume: true },
      undefined, // no port on this session
    );
  });
});

describe('--unsafe, retired', () => {
  it('dirigent resume / recent still take it, say it is gone, and launch with no skip-permissions flag; an old row read back no longer says launchedUnsafe', async () => {
    vi.mocked(launchAi).mockClear();
    seedConfig();
    const old = Object.assign(makeSession(), { launchedUnsafe: true }); // a row from before
    seedHistory([old]);
    seedTranscript(worktreePath);
    vi.mocked(select).mockResolvedValue(old);
    await (resumeCommand.handler as (argv: unknown) => unknown)({ unsafe: true, _: [] });
    await (recentCommand.handler as (argv: unknown) => unknown)({ count: 10, resume: true, unsafe: true, _: [] });
    const warned = vi.mocked(console.error).mock.calls.map((c) => String(c[0]));
    expect(warned.filter((w) => w.includes(UNSAFE_GONE))).toHaveLength(2);
    for (const call of vi.mocked(launchAi).mock.calls) expect(call[2]).toEqual({ resume: true });
    // Launched normally now: the row from before no longer guards it (legacy-unsafe.ts), and keeps the rest.
    const back = loadHistory().find((x) => x.branch === old.branch);
    expect(back).toBeDefined();
    expect(back).not.toHaveProperty('launchedUnsafe');
    expect(back?.paths).toEqual(old.paths);
    vi.mocked(select).mockReset();
  });

  it('is hidden from help, and without it nothing is said', async () => {
    for (const cmd of [treeCommand, resumeCommand, recentCommand]) {
      const help = await (cmd.builder as (y: Argv) => Argv)(yargs([]).scriptName('work')).getHelp();
      expect(help).not.toContain('unsafe');
    }
    expect(warnRetiredUnsafe({ unsafe: false })).toBe(false);
    expect(warnRetiredUnsafe({})).toBe(false);
    expect(console.error).not.toHaveBeenCalled();
    expect(warnRetiredUnsafe({ unsafe: true })).toBe(true);
  });
});
