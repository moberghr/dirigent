import { once } from 'node:events';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';

// ---- fakes for the pool's collaborators -----------------------------------

// Real folders: a session whose folder is gone is refused before the host is asked.
const WT = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-pool-wt-'));
const sessions: Record<string, { paths: string[]; isGroup?: boolean; port?: number; archivedAt?: string }> = {
  single: { paths: [path.join(WT, 'api', 'feat-x')], port: 4100 },
  archived: { paths: [path.join(WT, 'api', 'old')], archivedAt: '2026-10-01T10:33:03Z' },
  group: { paths: [path.join(WT, 'shop', 'feat-y', 'backend'), path.join(WT, 'shop', 'feat-y', 'frontend')], isGroup: true },
  removed: { paths: [path.join(WT, 'api', 'removed-by-hand')] },
};
for (const p of [...sessions.single.paths, ...sessions.group.paths]) fs.mkdirSync(p, { recursive: true });

const host = {
  spawned: [] as Array<{ id: string; spec: { cwd: string; port?: number } }>,
  killed: [] as string[],
  written: [] as Array<[string, string]>,
  live: new Set<string>(),
  /** The next spawn doesn't get there, or it does and only its answer is lost. */
  failNextSpawn: false as boolean | 'its answer',
  restarted: [] as string[],
  /** The environment each restart carried (a session moved to another account). */
  restartEnv: [] as unknown[],
  /** What the host answers halt / resume (a host from before: `unsupported` for halt). */
  haltAnswer: 'halted' as 'halted' | 'not-running' | 'unsupported',
  resumeAnswer: 'resumed' as 'resumed' | 'not-halted',
  halted: [] as string[],
  resumed: [] as Array<[string, unknown]>,
  /** What the host answers a restart: a host from before the call says `unsupported` (404). */
  restartAnswer: 'restarted' as 'restarted' | 'not-running' | 'unsupported',
  /** The cached client's host moved (restarted on a new port): the first call fails. */
  restartFailsOnce: false,
  /** The next restart or halt doesn't see the old agent stop in time: its session is let go, and the call fails. */
  givesUp: false,
  /** What `/health` says it supports: [] = a host from before features; null = it couldn't be asked. */
  features: ['agentEnv', 'halt'] as string[] | null,
  /** The release `/health` says it runs: '' = a host from before it said. */
  workVersion: '2.8.0' as string | null,
  /** The list request fails (the host went away mid-way); `once`: the cached client's host moved, the next one answers. */
  listFails: false as boolean | 'once',
  /** What a kill waits for: its process to end. */
  killWaits: null as Promise<void> | null,
  /** What a spawn waits for, as the host does for the agent before it to be gone, and the starts that wait. */
  spawnWaits: null as Promise<void> | null,
  waiting: new Set<{ id: string; stopped: boolean }>(),
  /** Ids whose PTY exited (still listed by the host, in its linger window). */
  exited: new Set<string>(),
  /** What the host says each PTY's stream says (`PtyInfo.signal`): any shape, as off the wire. */
  signals: new Map<string, unknown>(),
  /** How many times a PTY was looked up (`get`), and how many lookups in a row answer nothing (a stale client). */
  gets: 0,
  getsMissing: 0,
  /** Dirigent's typing (a host with `type`): what it answers. */
  answerAnswer: { answered: true } as { answered: true } | { answered: false; why: string },
  typeAnswer: { typed: true } as { typed: true } | { typed: false; why: string },
  /** Its screen as plain text, and the terminals attached to it (a host from before `type`: what decides). */
  screen: null as string | null,
  clients: 0,
  /** The PTYs whose agent runs without a terminal (`PtyInfo.form`), whatever a later spawn says. */
  chats: new Set<string>(),
  /** Those the host itself started again from its list (`PtyInfo.restored`). */
  restored: new Set<string>(),
  /** When each was started; none: `LONG_AGO`. */
  startedAt: new Map<string, string>(),
  /** What it was asked of a session in Chat, and what it answers. */
  asked: [] as unknown[],
  chatAnswer: { ok: true } as { ok: true } | { ok: false; why: string },
  /** Where its followers of a Chat are answered (`chatHost`), and the process of each PTY it lists. */
  followAt: 'ws://host',
  pid: 7001,
};
/** What the host answers a start that a kill dropped (pty-host-protocol.ts). */
const STOPPED_FIRST = 'stopped first';
const formIn = (id: string) => (host.chats.has(id) ? { form: 'chat' } : {});
/** When the PTYs that were there before a test asked for anything were started. */
const LONG_AGO = '2026-11-23T11:00:00.000Z';
let hostRunning = false;
const ensureHost = vi.fn(async () => {
  hostRunning = true;
  return { pid: 1, port: 9, token: 't', version: 1 };
});
const findHost = vi.fn(async () => (hostRunning ? { pid: 1, port: 9, token: 't', version: 1 } : null));
/** The patient variant: what the real one returns after waiting. */
const findHostPatient = vi.fn(async () => findHost());
class PtyHostVersionError extends Error {}
class PtyHostBusyError extends Error {}

/** What a wait for a stopped agent's process resolves with (process.ts `pidGone`): by default it is gone at once. */
const ends = vi.hoisted(() => ({ wait: null as Promise<void> | null, asked: [] as number[] }));
vi.mock('../../../src/core/platform/process.js', async (orig) => ({
  ...(await orig<object>()),
  pidGone: async (pid: number) => {
    ends.asked.push(pid);
    await ends.wait;
    return true;
  },
}));
// Sessions whose setup script runs now (repo-scripts.ts reads its row in state.db).
const settingUp = vi.hoisted(() => new Set<string>());
vi.mock('../../../src/core/worktree/repo-scripts.js', async (orig) => ({
  ...(await orig<object>()),
  isSettingUp: (id: string) => settingUp.has(id),
}));
vi.mock('../../../src/core/sessions/web-state.js', () => ({
  findSession: (id: string) => sessions[id] ?? null,
  sessionIdFor: (x: { target: string; branch: string }) => `${x.target}:${x.branch}`,
}));
const cfg = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
// The real module (agent settings read its path, isAgentId), with the config and its folder ours.
vi.mock('../../../src/core/platform/config.js', async (orig) => ({
  ...(await orig<object>()),
  loadConfig: () => cfg.value,
  getConfigDir: () => os.tmpdir(),
}));
// The cached raw config the per-row readers share (agent settings, Claude's accounts): the same config.
vi.mock('../../../src/core/platform/config-cache.js', () => ({
  configView:
    <T>(derive: (raw: Record<string, unknown> | null) => T) =>
    () =>
      derive(cfg.value),
}));
vi.mock('../../../src/core/platform/ai-launcher.js', () => ({
  getAiTool: (c?: { aiCommand?: string }) => ({ cmd: (c?.aiCommand ?? 'claude').split(' ')[0], baseArgs: [] }),
}));
vi.mock('../../../src/core/pty/pty-host-client.js', () => ({
  ensureHost: (...a: unknown[]) => ensureHost(...(a as [])),
  findHost: (...a: unknown[]) => findHost(...(a as [])),
  findHostPatient: (...a: unknown[]) => findHostPatient(...(a as [])),
  PtyHostVersionError,
  PtyHostBusyError,
  PtyHostClient: class {
    async spawn(id: string, spec: { cwd: string; port?: number; form?: 'chat' }) {
      if (host.failNextSpawn === true) {
        host.failNextSpawn = false;
        throw new Error('ECONNREFUSED');
      }
      const start = { id, stopped: false };
      host.waiting.add(start);
      await host.spawnWaits;
      host.waiting.delete(start);
      if (start.stopped) throw new Error(STOPPED_FIRST);
      host.spawned.push({ id, spec });
      // As the host: one that is there is given as it is, also between the two processes of a restart in place.
      if (!host.live.has(id)) host.startedAt.set(id, new Date().toISOString());
      if (spec.form && !host.live.has(id)) host.chats.add(id);
      host.live.add(id);
      if (host.failNextSpawn === 'its answer') {
        host.failNextSpawn = false;
        throw new Error('The operation was aborted due to timeout');
      }
      return {
        exited: host.exited.has(id),
        startedAt: host.startedAt.get(id) ?? LONG_AGO,
        restored: host.restored.has(id),
        ...formIn(id),
      };
    }
    chatUrl(id: string) {
      return `${host.followAt}/${id}/chat`;
    }
    async chatTicketUrl(id: string, origin: string) {
      if (origin === 'broken') throw new Error('fetch failed');
      return `ws://host/${id}/chat?ticket=for-${origin}`;
    }
    async message(id: string, message: unknown) {
      host.asked.push({ id, message });
      return host.chatAnswer;
    }
    async answerChat(id: string, answer: unknown) {
      host.asked.push({ id, answer });
      return host.chatAnswer;
    }
    async interrupt(id: string) {
      host.asked.push({ id, interrupt: true });
      return host.chatAnswer;
    }
    async setChat(id: string, setting: unknown) {
      host.asked.push({ id, setting });
      return host.chatAnswer;
    }
    async askChat(id: string, query: unknown) {
      host.asked.push({ id, query });
      return host.chatAnswer;
    }
    async actInChat(id: string, act: unknown) {
      host.asked.push({ id, act });
      return host.chatAnswer;
    }
    async get(id: string) {
      host.gets++;
      if (host.getsMissing > 0) {
        host.getsMissing--;
        return null;
      }
      return host.live.has(id) ? { id, exited: host.exited.has(id), clients: host.clients, ...formIn(id) } : null;
    }
    async list() {
      const fails = host.listFails;
      if (fails === 'once') host.listFails = false;
      if (fails) throw new Error('fetch failed');
      return [...host.live].map((id) => ({
        id,
        pid: host.pid,
        exited: host.exited.has(id),
        tool: 'codex',
        startedAt: LONG_AGO,
        ...(host.signals.has(id) ? { signal: host.signals.get(id) } : {}),
        ...formIn(id),
      }));
    }
    async write(id: string, data: string) {
      host.written.push([id, data]);
      return true;
    }
    async features() {
      return host.features;
    }
    async typeIn() {
      return host.features?.includes('type') ? host.typeAnswer : { typed: false, why: 'unsupported' };
    }
    async screen() {
      return host.screen;
    }
    async answer(id: string, spec: unknown) {
      host.asked.push({ id, spec });
      return host.features?.includes('answer') ? host.answerAnswer : { answered: false, why: 'unsupported' };
    }
    async workVersion() {
      return host.workVersion;
    }
    /** Whether it runs, for a restart or a halt; `givesUp` is what those fail with. */
    private toStop(id: string): boolean {
      if (!host.givesUp) return host.live.has(id);
      host.givesUp = false;
      host.live.delete(id);
      throw new Error("its agent didn't stop within 3 s");
    }
    async halt(id: string) {
      host.halted.push(id);
      return this.toStop(id) ? host.haltAnswer : 'not-running';
    }
    async resume(id: string, opts: { agentEnv?: unknown } = {}) {
      host.resumed.push([id, opts.agentEnv]);
      return host.resumeAnswer;
    }
    async restart(id: string, opts: { agentEnv?: unknown } = {}) {
      host.restartEnv.push(opts.agentEnv);
      if (host.restartFailsOnce) {
        host.restartFailsOnce = false;
        throw new Error('fetch failed');
      }
      if (!this.toStop(id)) return 'not-running';
      host.restarted.push(id);
      return host.restartAnswer;
    }
    // As the host: forgotten at once, answered once its process ended; a second one finds nothing, and is answered at once.
    async kill(id: string) {
      host.killed.push(id);
      for (const start of host.waiting) if (start.id === id) start.stopped = true;
      host.chats.delete(id);
      if (host.live.delete(id)) await host.killWaits;
    }
    attachUrl(id: string) {
      return `ws://host/${id}`;
    }
  },
}));

let sessionsFile: string;
vi.mock('../../../src/core/pty/pty-host-protocol.js', () => ({
  hostStartLockPath: () => sessionsFile + '.start.lock',
  STOPPED_FIRST,
}));
// The host's restore list (state.db in real life), in memory here.
const restore = vi.hoisted(() => ({ list: {} as Record<string, unknown> }));
vi.mock('../../../src/core/pty/pty-sessions-file.js', () => ({
  dbPtySessions: {
    read: () => restore.list,
    write: (all: Record<string, unknown>) => void (restore.list = all),
  },
  forgetPersistedSession: async (id: string) => void delete restore.list[id],
}));

async function freshPool() {
  // A test's second one: the first would go on asking the same host every 2 s, in the tests after it too.
  (await import('../../../src/core/pty/pty-pool.js')).detachPtyPool();
  vi.resetModules();
  return import('../../../src/core/pty/pty-pool.js');
}

beforeEach(() => {
  host.spawned = [];
  host.killed = [];
  host.written = [];
  host.live = new Set();
  host.failNextSpawn = false;
  host.restarted = [];
  host.restartEnv = [];
  host.haltAnswer = 'halted';
  host.resumeAnswer = 'resumed';
  host.halted = [];
  host.resumed = [];
  host.restartAnswer = 'restarted';
  host.givesUp = false;
  host.features = ['agentEnv', 'halt'];
  host.workVersion = '2.8.0';
  host.listFails = false;
  host.killWaits = null;
  host.spawnWaits = null;
  host.waiting.clear();
  host.exited = new Set();
  host.signals = new Map();
  host.gets = 0;
  host.getsMissing = 0;
  host.typeAnswer = { typed: true };
  host.answerAnswer = { answered: true };
  host.screen = null;
  host.clients = 0;
  host.chats = new Set();
  host.restored = new Set();
  host.startedAt = new Map();
  host.asked = [];
  host.chatAnswer = { ok: true };
  host.followAt = 'ws://host';
  host.pid = 7001;
  hostRunning = false;
  ensureHost.mockClear();
  findHost.mockClear();
  findHostPatient.mockClear();
  findHostPatient.mockImplementation(async () => findHost());
  sessionsFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pty-pool-')), 'pty-sessions.json');
  restore.list = {};
});
afterEach(async () => {
  (await import('../../../src/core/pty/pty-pool.js')).detachPtyPool();
});

describe('spawnSpecFor', () => {
  it('launches a single repo in its worktree and a group in the group root', async () => {
    const pool = await freshPool();
    expect(pool.spawnSpecFor(sessions.single as never)?.cwd).toBe(sessions.single.paths[0]);
    expect(pool.spawnSpecFor(sessions.single as never)?.port).toBe(4100);
    expect(pool.spawnSpecFor(sessions.group as never)?.cwd).toBe(path.join(WT, 'shop', 'feat-y'));
    expect(pool.spawnSpecFor({ paths: [] } as never)).toBeNull();
  });

  it('runs the agent the session was created with, not whatever the default is now', async () => {
    const pool = await freshPool();
    expect(pool.spawnSpecFor(sessions.single as never)?.tool.cmd).toBe('claude');
    try {
      cfg.value = { aiCommand: 'opencode' };
      expect(pool.spawnSpecFor({ ...sessions.single, agent: 'claude' } as never)?.tool.cmd).toBe('claude'); // recorded
      expect(pool.spawnSpecFor(sessions.single as never)?.tool.cmd).toBe('opencode'); // from before: the default
    } finally {
      cfg.value = {};
    }
  });
});

describe("a child session gets its coordinator's scratch folders as its own", () => {
  it('reported: a child sat at "read outside the working directories?" over a file in its coordinator’s scratch folder', async () => {
    const pool = await freshPool();
    const { setParent } = await import('../../../src/core/sessions/session-children.js');
    const { claudeAgent } = await import('../../../src/core/agents/claude/adapter.js');
    const scratch = path.resolve('/tmp/claude-501/-wt-api-main');
    const was = claudeAgent.tempFolders;
    sessions.parent = { paths: [path.resolve('/wt/api/main')] };
    sessions.kid = { paths: [path.resolve('/wt/api/kid')] };
    Object.assign(sessions.parent, { target: 'parent', branch: 'x' });
    Object.assign(sessions.kid, { target: 'kid', branch: 'y' });
    claudeAgent.tempFolders = (s) => (s.paths[0] === path.resolve('/wt/api/main') ? [scratch] : []);
    const trustWas = claudeAgent.launch.trustFolder;
    const trusted: string[] = [];
    claudeAgent.launch.trustFolder = (_s, folder) => void trusted.push(folder);
    try {
      setParent('kid:y', 'parent');
      const args = pool.spawnSpecFor(sessions.kid as never)!.tool.baseArgs;
      expect(args.slice(-1)).toEqual([`--add-dir=${scratch}`]);
      // Reported: it then sat at "Adding a new directory: … Is this a directory you trust?". Trusted with its own folder.
      expect(trusted).toEqual([path.resolve('/wt/api/kid'), scratch]);
      // A session nobody started gets none.
      trusted.length = 0;
      expect(pool.spawnSpecFor(sessions.single as never)!.tool.baseArgs.some((a) => a.startsWith('--add-dir'))).toBe(false);
      expect(trusted).not.toContain(scratch);
    } finally {
      claudeAgent.launch.trustFolder = trustWas;
      claudeAgent.tempFolders = was;
      delete sessions.parent;
      delete sessions.kid;
    }
  });
});

describe('the folder a session starts in is trusted on its account first', () => {
  it('a worktree its account never opened gets its trust entry before the spawn (no "do you trust this folder?")', async () => {
    const pool = await freshPool();
    const file = path.join(os.homedir(), '.claude.json');
    fs.writeFileSync(file, JSON.stringify({ projects: {} }));
    try {
      pool.spawnSpecFor(sessions.group as never);
      expect(JSON.parse(fs.readFileSync(file, 'utf-8')).projects[path.join(WT, 'shop', 'feat-y')]).toEqual({
        hasTrustDialogAccepted: true,
      });
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});

describe("work's hooks in the spawn spec", () => {
  it('a Claude session carries `--settings <work’s file>` in the spec itself, so a PTY host from before this build starts it with them', async () => {
    const pool = await freshPool();
    const file = path.join(os.homedir(), '.dirigent', 'claude-settings.json');
    expect(pool.spawnSpecFor(sessions.single as never)?.tool.baseArgs.slice(-2)).toEqual(['--settings', file]);
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toHaveProperty('hooks.Stop');
    expect(pool.assistantSpec().tool.baseArgs.slice(-2)).toEqual(['--settings', file]);
  });

  it('the dev server names the file the installed Dirigent wrote and never rewrites it with its own build', async () => {
    const pool = await freshPool();
    const file = path.join(os.homedir(), '.dirigent', 'claude-settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"written":"by the installed Dirigent"}');
    pool.configurePtyPool({ workBin: '/checkout/dist/bin.js', startHost: false });
    expect(pool.spawnSpecFor(sessions.single as never)?.tool.baseArgs.slice(-2)).toEqual(['--settings', file]);
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"written":"by the installed Dirigent"}');
  });
});

describe("a session's Claude account in the spawn spec", () => {
  const work = path.resolve('/acc/work');
  afterEach(() => {
    cfg.value = {};
  });

  it('a named account sets CLAUDE_CONFIG_DIR; the default takes it out once accounts exist; no accounts: no change', async () => {
    const pool = await freshPool();
    expect(pool.spawnSpecFor(sessions.single as never)).not.toHaveProperty('agentEnv'); // no accounts: today's behaviour
    cfg.value = { claudeAccounts: { work } };
    expect(pool.spawnSpecFor({ ...sessions.single, account: 'work' } as never)?.agentEnv).toEqual({ CLAUDE_CONFIG_DIR: work });
    expect(pool.spawnSpecFor({ ...sessions.single, account: 'default' } as never)?.agentEnv).toEqual({ CLAUDE_CONFIG_DIR: null });
    expect(pool.spawnSpecFor(sessions.single as never)?.agentEnv).toEqual({ CLAUDE_CONFIG_DIR: null }); // a row from before
  });

  it('a session on another agent gets no Claude account env', async () => {
    const pool = await freshPool();
    cfg.value = { claudeAccounts: { work }, aiCommand: 'opencode' };
    expect(pool.spawnSpecFor({ ...sessions.single, account: 'work' } as never)).not.toHaveProperty('agentEnv');
  });

  it('the assistant runs on the configured default account', async () => {
    const pool = await freshPool();
    cfg.value = { claudeAccounts: { work }, claudeAccount: 'work' };
    expect(pool.assistantSpec().agentEnv).toEqual({ CLAUDE_CONFIG_DIR: work });
    cfg.value = { claudeAccounts: { work }, claudeAccount: 'default' };
    expect(pool.assistantSpec().agentEnv).toEqual({ CLAUDE_CONFIG_DIR: null });
  });

  it('ensurePty hands the host the account with the spec', async () => {
    const pool = await freshPool();
    cfg.value = { claudeAccounts: { work } };
    sessions.single = { ...sessions.single, account: 'work' } as never;
    try {
      await pool.ensurePty('single');
      expect(host.spawned.at(-1)?.spec).toMatchObject({ agentEnv: { CLAUDE_CONFIG_DIR: work } });
    } finally {
      delete (sessions.single as { account?: string }).account;
    }
  });
});

describe("a connection's login terminal (Jira's Sign in)", () => {
  // Only the PATH lookup is a stand-in: CI has no acli.
  const whereAcli = (found: string | null) =>
    vi.doMock('../../../src/core/pty/connection-login.js', async (orig) => {
      const real = await orig<typeof import('../../../src/core/pty/connection-login.js')>();
      return { ...real, connectionLoginSpec: (id: string) => real.connectionLoginSpec(id, path.join(WT, 'connection-login'), () => found) };
    });
  afterEach(() => vi.doUnmock('../../../src/core/pty/connection-login.js'));

  it('starts only by startConnectionLogin — the fixed command, plain; a terminal connecting only attaches', async () => {
    whereAcli('/opt/bin/acli');
    host.features = ['agentEnv', 'halt', 'loginIds'];
    const pool = await freshPool();
    // A terminal asking first (a page that guessed the id): nothing is started for it, and that is final.
    const early = await pool.ensurePty('connection-login:jira').catch((e: unknown) => e);
    expect(early).toBeInstanceOf(Error);
    expect((early as Error).message).toBe(pool.LOGIN_ENDED);
    expect((early as Error).constructor.name).toBe('StartRefusedError');
    expect(host.spawned).toEqual([]);

    expect(await pool.startConnectionLogin('jira')).toBe('connection-login:jira');
    expect(host.spawned).toHaveLength(1);
    expect(host.spawned[0]).toMatchObject({
      id: 'connection-login:jira',
      spec: {
        cwd: path.join(WT, 'connection-login'),
        plain: true,
        fresh: true,
        tool: { cmd: '/opt/bin/acli', baseArgs: ['jira', 'auth', 'login', '--web'] },
      },
    });
    expect(JSON.stringify(host.spawned[0].spec)).not.toMatch(/agentEnv|--settings|dangerously|skip-permissions/i);
    expect(await pool.connectionLoginRuns('jira')).toBe(true);
    // The page's terminal attaches to the running one: no second start.
    expect(await pool.ensurePty('connection-login:jira')).toBe('ws://host/connection-login:jira');
    expect(host.spawned).toHaveLength(1);
  });

  it('once its command ended, a reconnecting terminal never runs the sign-in again', async () => {
    whereAcli('/opt/bin/acli');
    host.features = ['agentEnv', 'halt', 'loginIds'];
    const pool = await freshPool();
    await pool.startConnectionLogin('jira');
    host.exited.add('connection-login:jira');
    await expect(pool.ensurePty('connection-login:jira')).rejects.toThrow(pool.LOGIN_ENDED);
    host.live.delete('connection-login:jira'); // and once the host forgot it
    await expect(pool.ensurePty('connection-login:jira')).rejects.toThrow(pool.LOGIN_ENDED);
    expect(host.spawned).toHaveLength(1);
    expect(await pool.connectionLoginRuns('jira')).toBe(false);
    await pool.stopConnectionLogin('jira');
  });

  it('closed while its start still waits for the one before it to end: the sign-in never runs', async () => {
    whereAcli('/opt/bin/acli');
    host.features = ['agentEnv', 'halt', 'loginIds'];
    const pool = await freshPool();
    let gone!: () => void;
    host.spawnWaits = new Promise((resolve) => (gone = resolve));
    const signingIn = expect(pool.startConnectionLogin('jira')).rejects.toThrow(STOPPED_FIRST);
    await vi.waitFor(() => expect(host.waiting.size).toBe(1));
    await pool.stopConnectionLogin('jira');
    gone();
    await signingIn;
    expect(host.spawned).toEqual([]);
  });

  it('a PTY host from before login terminals is never handed one (it would restore it: the sign-in run again); a missing acli is said', async () => {
    whereAcli('/opt/bin/acli');
    host.features = ['agentEnv', 'halt'];
    let pool = await freshPool();
    await expect(pool.startConnectionLogin('jira')).rejects.toThrow(pool.OLD_HOST_LOGINS);
    host.features = null; // it couldn't be asked: not assumed
    await expect(pool.startConnectionLogin('jira')).rejects.toThrow(pool.OLD_HOST_LOGINS);
    expect(host.spawned).toEqual([]);

    whereAcli(null);
    host.features = ['loginIds'];
    pool = await freshPool();
    await expect(pool.startConnectionLogin('jira')).rejects.toThrow('acli is not installed');
    await expect(pool.startConnectionLogin('github')).rejects.toThrow('no sign-in');
    expect(host.spawned).toEqual([]);
  });
});

describe('ensurePty', () => {
  it('returns null for an unknown session without starting a host', async () => {
    const pool = await freshPool();
    expect(await pool.ensurePty('nope')).toBeNull();
    expect(ensureHost).not.toHaveBeenCalled();
  });

  it("an account's login terminal: the agent's CLI fresh on that account, in work's own folder; stopped on ask; an unknown account refused", async () => {
    const pool = await freshPool();
    const work = path.resolve('/acc/work');
    cfg.value = { claudeAccounts: { work } };
    expect(await pool.startAccountLogin('work')).toBe('account-login:work');
    const spawned = host.spawned.at(-1)!;
    expect(spawned.id).toBe('account-login:work');
    expect(spawned.spec).toMatchObject({
      cwd: path.join(os.tmpdir(), 'account-login'),
      fresh: true,
      agentEnv: { CLAUDE_CONFIG_DIR: work },
    });
    expect(JSON.stringify(spawned.spec)).not.toMatch(/dangerously|skip-permissions/i);
    await pool.stopAccountLogin('work');
    expect(host.killed).toContain('account-login:work');
    await expect(pool.startAccountLogin('nope')).rejects.toThrow('no account');
  });

  it('starts the host on demand, spawns, and reports the session live', async () => {
    const pool = await freshPool();
    expect(await pool.ensurePty('single')).toBe('ws://host/single');
    expect(ensureHost).toHaveBeenCalledTimes(1);
    expect(host.spawned[0]).toMatchObject({ id: 'single', spec: { cwd: sessions.single.paths[0] } });
    expect(pool.peekPty('single')).toBe(true);
  });

  it("the dev server (startHost: false) uses the running host and never starts one from its checkout's build", async () => {
    const pool = await freshPool();
    pool.configurePtyPool({ workBin: '/checkout/dist/bin.js', startHost: false });
    // None running: nothing started, and it says why (not "unknown session").
    await expect(pool.ensurePty('single')).rejects.toThrow(/No PTY host is running, and the dev server doesn't start one/);
    expect(ensureHost).not.toHaveBeenCalled();
    hostRunning = true;
    expect(await pool.ensurePty('single')).toBe('ws://host/single'); // the running one is used
    expect(ensureHost).not.toHaveBeenCalled();
  });

  it('the dashboard assistant spawns in its own folder, written first — not a worktree', async () => {
    const pool = await freshPool();
    expect(await pool.ensurePty('assistant')).toBe('ws://host/assistant');
    const spec = host.spawned.find((s) => s.id === 'assistant')!.spec as { cwd: string; unsafe?: boolean };
    const { assistantDir } = await import('../../../src/core/agents/assistant.js');
    expect(spec.cwd).toBe(assistantDir());
    expect(spec.unsafe).toBeFalsy(); // normal permission mode, always
    expect(fs.existsSync(path.join(spec.cwd, '.claude', 'settings.json'))).toBe(true);
  });

  it('passes a first prompt to the spawn (a session started from a ticket)', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single', { initialPrompt: 'Work on ABC-1' });
    expect(host.spawned[0].spec).toMatchObject({ cwd: sessions.single.paths[0], initialPrompt: 'Work on ABC-1' });
  });

  it('starts the agent at the grid of the tab it is started for; with none, the host picks (its last grid)', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single', { grid: { cols: 133, rows: 41 } });
    expect(host.spawned[0].spec).toMatchObject({ cols: 133, rows: 41 });
    await pool.ensurePty('group');
    expect(host.spawned[1].spec).not.toHaveProperty('cols');
    expect(host.spawned[1].spec).not.toHaveProperty('rows');
  });

  it("never starts an archived session's Claude, or one being archived (a Terminal tab still open on it reconnects)", async () => {
    const pool = await freshPool();
    await expect(pool.ensurePty('archived')).rejects.toThrow(/archived\. Restore it/);
    const { whileArchiving } = await import('../../../src/core/archive/archiving.js');
    let during: unknown;
    await whileArchiving('single', async () => {
      during = await pool.ensurePty('single').catch((e: Error) => e.message);
    });
    expect(during).toBe('This session is being archived.');
    expect(host.spawned).toEqual([]);
    expect(await pool.ensurePty('single')).toBe('ws://host/single'); // after: as before
  });

  it("never starts a session's agent while its setup script runs; one already running is still attached to (a repo added to it)", async () => {
    const pool = await freshPool();
    settingUp.add('single');
    try {
      await expect(pool.ensurePty('single', { initialPrompt: 'go' })).rejects.toThrow(
        'Setting up: the agent starts when the setup script ends.',
      );
      expect(host.spawned).toEqual([]);
      expect(ensureHost).not.toHaveBeenCalled(); // not even a host for it
      // Its agent runs already: attached to, nothing started, its prompt not sent.
      hostRunning = true;
      host.live.add('single');
      expect(await pool.ensurePty('single', { initialPrompt: 'go' })).toBe('ws://host/single');
      expect(host.spawned).toEqual([]);
    } finally {
      settingUp.delete('single');
    }
    expect(await pool.ensurePty('single', { initialPrompt: 'go' })).toBe('ws://host/single'); // after: as before
    expect(host.spawned).toHaveLength(1);
  });

  it('a session whose folder is gone is refused plainly and for good, the host never asked (reported: "cwd does not exist", tried again and again)', async () => {
    const pool = await freshPool();
    const err = await pool.ensurePty('removed').catch((e: unknown) => e);
    expect((err as Error).message).toBe(`its folder is gone (${sessions.removed.paths[0]}); Clean up can forget the session`);
    const { isFinalStart } = await import('../../../src/core/pty/start-refused.js');
    expect(isFinalStart(err)).toBe(true);
    expect(ensureHost).not.toHaveBeenCalled();
    expect(host.spawned).toEqual([]);
    // Put back (a drive mounted again, the worktree made again): it starts.
    fs.mkdirSync(sessions.removed.paths[0], { recursive: true });
    try {
      expect(await pool.ensurePty('removed')).toBe('ws://host/removed');
    } finally {
      fs.rmSync(sessions.removed.paths[0], { recursive: true, force: true });
    }
  });

  it('stopped while a PTY host is started for it, when there is none to tell yet: nothing is started, also while that stop still looks', async () => {
    for (const looksFor of [0, 20]) {
      const pool = await freshPool();
      hostRunning = false;
      findHostPatient.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(null), looksFor)));
      ensureHost.mockImplementationOnce(async () => {
        const stop = pool.disposePty('single');
        if (!looksFor) await stop;
        hostRunning = true;
        return { pid: 1, port: 9, token: 't', version: 1 };
      });
      await expect(pool.ensurePty('single', { terminal: true })).rejects.toThrow(STOPPED_FIRST);
      expect(host.spawned).toEqual([]);
    }
  });

  it('retries once with a fresh host connection when the cached one is stale', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    host.failNextSpawn = true;
    expect(await pool.ensurePty('group')).toBe('ws://host/group');
    expect(ensureHost).toHaveBeenCalledTimes(2);
  });
});

describe('a session in Chat', () => {
  const cwd = path.join(WT, 'api', 'feat-chat');
  const available = vi.fn(async (): Promise<{ ok: boolean; why?: string }> => ({ ok: true }));
  const trusted = vi.fn((_session: unknown, _folder: string) => true);
  const conversation = vi.fn((): { cwd: string; id: string } | null => null);
  /** The pool, with what Claude says of Chat ours (never the `claude` on this machine). */
  const chatPool = async () => {
    const pool = await freshPool();
    const { claudeAgent } = await import('../../../src/core/agents/claude/adapter.js');
    Object.assign(claudeAgent.chat!, { available, trusted, conversation });
    return pool;
  };
  const refusal = async (p: Promise<unknown>) => {
    const err = await p.then(
      (url) => new Error(`not refused: ${String(url)}`),
      (e: unknown) => e as Error,
    );
    return { message: err.message, final: (err as { final?: boolean }).final === true, name: err.constructor.name };
  };
  beforeEach(() => {
    fs.mkdirSync(cwd, { recursive: true });
    sessions.chat = { paths: [cwd], port: 4200, runsIn: 'chat' } as never;
    available.mockReset().mockResolvedValue({ ok: true });
    trusted.mockReset().mockReturnValue(true);
    conversation.mockReset().mockReturnValue(null);
    host.features = ['agentEnv', 'halt', 'tickets', 'type', 'answer', 'loginIds', 'chat'];
  });
  afterEach(() => {
    delete sessions.chat;
    cfg.value = {};
  });

  it('is started without a terminal, where its conversation is kept; an agent that can’t be, and any other session, in one', async () => {
    const pool = await chatPool();
    expect(pool.spawnSpecFor(sessions.chat as never)).toMatchObject({ cwd, port: 4200, form: 'chat' });
    conversation.mockReturnValue({ cwd: path.join(cwd, 'backend'), id: 'x' });
    expect(pool.spawnSpecFor(sessions.chat as never)?.cwd).toBe(path.join(cwd, 'backend'));
    expect(pool.spawnSpecFor(sessions.single as never)).not.toHaveProperty('form');
    expect(pool.spawnSpecFor({ ...sessions.chat, runsIn: undefined } as never)).toMatchObject({ cwd });
    cfg.value = { aiCommand: 'opencode' };
    expect(pool.spawnSpecFor(sessions.chat as never)).not.toHaveProperty('form');
    expect(await pool.ensurePty('chat', { terminal: true })).toBe('ws://host/chat'); // so its terminal opens too
  });

  it('back in the Terminal it starts where the conversation it had in Chat is kept; any other one where it always did', async () => {
    const pool = await chatPool();
    const backend = sessions.group.paths[0];
    const root = path.dirname(backend);
    const group = (over: object) => pool.spawnSpecFor({ ...sessions.group, ...over } as never)!;
    conversation.mockReturnValue({ cwd: backend, id: 'x' });
    const back = group({ conversation: { id: 'x', chat: true } });
    expect(back).toMatchObject({ cwd: backend, conversation: { id: 'x', chat: true } });
    expect(back).not.toHaveProperty('form');
    // One that never was in Chat, or whose file is gone (another is shown then): `--continue` in the group's folder, as ever.
    expect(group({ conversation: { id: 'x' } }).cwd).toBe(root);
    expect(group({ conversation: { id: 'gone', chat: true } }).cwd).toBe(root);
    conversation.mockReturnValue(null);
    expect(group({ conversation: { id: 'x', chat: true } }).cwd).toBe(root);
  });

  it('a caller that wants its agent to run gets it, and where it is followed: never a terminal’s address', async () => {
    const pool = await chatPool();
    expect(await pool.ensurePty('chat', { initialPrompt: 'go' })).toBe('ws://host/chat/chat');
    expect(host.spawned).toEqual([{ id: 'chat', spec: expect.objectContaining({ form: 'chat', initialPrompt: 'go' }) }]);
    expect(trusted).toHaveBeenCalledWith(sessions.chat, cwd);
    expect(pool.peekPty('chat')).toBe(true);
    expect(pool.ptyForm('chat')).toBe('chat');
    // Reached again, by one that wants what runs only too; what is asked before a start is not asked again.
    available.mockClear();
    available.mockResolvedValue({ ok: false, why: 'gone old' });
    expect(await pool.ensurePty('chat')).toBe('ws://host/chat/chat');
    expect(await pool.ensurePty('chat', { attachOnly: true })).toBe('ws://host/chat/chat');
    expect(available).not.toHaveBeenCalled();
  });

  describe('a first prompt, which the host drops when it has an agent of that session already', () => {
    const go = { initialPrompt: 'go' };
    /** The host has one, and the pool doesn't count it as running. */
    const there = () => {
      hostRunning = true;
      host.live.add('chat');
      host.chats.add('chat');
    };

    it('is told as not started while that one is restarted in place, or was a moment ago: who asked keeps the prompt', async () => {
      for (const exited of [['chat'], []]) {
        const pool = await chatPool();
        there();
        host.exited = new Set(exited);
        await expect(pool.ensurePty('chat', go)).rejects.toThrow(pool.NOT_ITS_FIRST);
        // Nothing to lose without one: it runs, or is about to.
        expect(await pool.ensurePty('chat')).toBe('ws://host/chat/chat');
      }
    });

    it('so is one for an agent the host brought back itself, however late: a host that took the place of the one asked first', async () => {
      const pool = await chatPool();
      await pool.ensurePty('single');
      host.failNextSpawn = true;
      ensureHost.mockImplementationOnce(async () => {
        there();
        host.restored.add('chat');
        host.startedAt.set('chat', new Date(Date.now() + 1000).toISOString());
        return { pid: 2, port: 10, token: 't', version: 1 };
      });
      await expect(pool.ensurePty('chat', go)).rejects.toThrow(pool.NOT_ITS_FIRST);
    });

    it('is not when the agent was started with it, and only the host’s answer was lost', async () => {
      const pool = await chatPool();
      host.failNextSpawn = 'its answer';
      ensureHost.mockImplementationOnce(ensureHost.getMockImplementation()!).mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20)); // asked again later than it was started
        return { pid: 1, port: 9, token: 't', version: 1 };
      });
      expect(await pool.ensurePty('chat', go)).toBe('ws://host/chat/chat');
      expect(host.spawned).toHaveLength(2);
    });
  });

  it('a terminal for it is refused for good, with how to go back: nothing started, nothing attached', async () => {
    const pool = await chatPool();
    const asked = [{ terminal: true }, { terminal: true, attachOnly: true }, { terminal: true, grid: { cols: 80, rows: 24 } }];
    for (const extra of asked) {
      const r = await refusal(pool.ensurePty('chat', extra));
      expect(r).toEqual({ message: pool.IN_CHAT, final: true, name: 'StartRefusedError' });
    }
    expect(pool.IN_CHAT).toContain('dirigent attach --terminal');
    await pool.ensurePty('chat'); // also while it runs
    expect((await refusal(pool.ensurePty('chat', { terminal: true }))).message).toBe(pool.IN_CHAT);
    settingUp.add('chat'); // and while its setup script runs
    try {
      expect((await refusal(pool.ensurePty('chat', { terminal: true }))).message).toBe(pool.IN_CHAT);
    } finally {
      settingUp.delete('chat');
    }
    expect(host.spawned).toHaveLength(1);
    expect(host.gets).toBe(0);
    // A session in the Terminal: as ever.
    expect(await pool.ensurePty('single', { terminal: true })).toBe('ws://host/single');
  });

  it('while its setup script runs: reached when it runs, never started', async () => {
    const pool = await chatPool();
    settingUp.add('chat');
    try {
      expect((await refusal(pool.ensurePty('chat'))).message).toBe('Setting up: the agent starts when the setup script ends.');
      expect(ensureHost).not.toHaveBeenCalled();
      hostRunning = true;
      host.live.add('chat');
      host.chats.add('chat');
      expect(await pool.ensurePty('chat')).toBe('ws://host/chat/chat');
      expect(host.spawned).toEqual([]);
    } finally {
      settingUp.delete('chat');
    }
  });

  it('an agent too old for it: refused with its reason and what to do, before a host is started', async () => {
    const pool = await chatPool();
    available.mockResolvedValue({ ok: false, why: 'Chat needs Claude Code 9.9.9 or newer, and 1.0.0 is installed' });
    const r = await refusal(pool.ensurePty('chat'));
    expect(r.final).toBe(true);
    expect(r.message).toBe(
      'Chat needs Claude Code 9.9.9 or newer, and 1.0.0 is installed. Update Claude Code, or use this session in Terminal',
    );
    expect(ensureHost).not.toHaveBeenCalled();
  });

  it('a folder that isn’t trusted (its trust couldn’t be written): refused, pointed at the Terminal, which can ask you', async () => {
    const pool = await chatPool();
    trusted.mockReturnValue(false);
    const r = await refusal(pool.ensurePty('chat'));
    expect(r.final).toBe(true);
    expect(r.message).toContain(cwd);
    expect(r.message).toContain('open this session in Terminal');
    expect(ensureHost).not.toHaveBeenCalled();
  });

  it('a PTY host from before Chat would start a terminal: refused with the restart; one that can’t be asked is busy, not old', async () => {
    const pool = await chatPool();
    host.features = ['agentEnv', 'halt', 'loginIds'];
    expect(await refusal(pool.ensurePty('chat'))).toEqual({ message: pool.OLD_HOST_CHAT, final: true, name: 'StartRefusedError' });
    expect(pool.OLD_HOST_CHAT).toContain('dirigent pty-host --restart');
    host.features = null;
    expect(await refusal(pool.ensurePty('chat'))).toMatchObject({ final: false, name: 'PtyHostBusyError' }); // tried again
    expect(host.spawned).toEqual([]);
    expect(pool.peekPty('chat')).toBe(false);
    // Any other session starts there as before.
    host.features = [];
    expect(await pool.ensurePty('single')).toBe('ws://host/single');
  });

  it('chatStartRefusal: what would refuse a session that isn’t in Chat yet, asked before anything is stopped; it starts nothing', async () => {
    const pool = await chatPool();
    const terminal = { ...sessions.chat, runsIn: undefined } as never;
    // No host runs: none is started to ask it, and the one a start brings is ours.
    expect(await pool.chatStartRefusal(terminal)).toBeNull();
    expect(trusted).toHaveBeenCalledWith(expect.objectContaining({ runsIn: 'chat' }), cwd);
    expect(ensureHost).not.toHaveBeenCalled();
    hostRunning = true;
    expect(await pool.chatStartRefusal(terminal)).toBeNull();
    host.features = ['agentEnv', 'halt'];
    expect(await pool.chatStartRefusal(terminal)).toBe(pool.OLD_HOST_CHAT);
    host.features = null;
    expect(await pool.chatStartRefusal(terminal)).not.toBeNull(); // busy: not taken for one that can
    available.mockResolvedValue({ ok: false, why: 'too old' });
    expect(await pool.chatStartRefusal(terminal)).toBe('too old. Update Claude Code, or use this session in Terminal');
    available.mockResolvedValue({ ok: true });
    trusted.mockReturnValue(false);
    expect(await pool.chatStartRefusal(terminal)).toContain(cwd);
    expect(await pool.chatStartRefusal({ ...sessions.chat, paths: [] } as never)).toBe('the session has no folder');
    cfg.value = { aiCommand: 'opencode' };
    expect(await pool.chatStartRefusal(terminal)).toContain('without a terminal');
    expect(host.spawned).toEqual([]);
  });

  it('askPtyForm, ptyStopped: what the host says, not what the pool remembers, which follows it; nothing runs with no host', async () => {
    const pool = await chatPool();
    expect([await pool.askPtyForm('chat'), await pool.ptyStopped('chat')]).toEqual([null, true]);
    await pool.ensurePty('chat');
    expect([await pool.askPtyForm('chat'), await pool.ptyStopped('chat')]).toEqual(['chat', false]);
    host.chats.delete('chat');
    expect(await pool.askPtyForm('chat')).toBe('terminal');
    expect(pool.ptyForm('chat')).toBe('terminal');
    host.exited.add('chat'); // an entry that ended stays listed for its terminals
    expect(await pool.ptyStopped('chat')).toBe(true);
    host.exited.clear();
    expect(await pool.ptyStopped('chat')).toBe(false);
    host.live.delete('chat');
    expect(pool.peekPty('chat')).toBe(true); // still remembered
    expect(await pool.ptyStopped('chat')).toBe(true);
    expect(pool.peekPty('chat')).toBe(false);
  });

  it('a host that runs and can’t be asked is never taken for one where nothing runs; one that moved is found again', async () => {
    const pool = await chatPool();
    await pool.ensurePty('chat');
    host.listFails = 'once';
    expect(await pool.askPtyForm('chat')).toBe('chat');
    host.listFails = true;
    await expect(pool.askPtyForm('chat')).rejects.toThrow('fetch failed');
    await expect(pool.ptyStopped('chat')).rejects.toThrow('fetch failed');
    host.listFails = 'once';
    findHost.mockRejectedValueOnce(new PtyHostBusyError('busy'));
    await expect(pool.askPtyForm('chat')).rejects.toThrow('busy');
  });

  it('one being stopped is started again only once its process ended: a second would share its conversation', async () => {
    const pool = await chatPool();
    await pool.ensurePty('chat');
    let ended!: () => void;
    host.killWaits = new Promise((resolve) => (ended = resolve));
    const stops = [pool.disposePty('chat'), pool.disposePty('chat')]; // the second is answered at once: it isn't gone for that
    await stops[1];
    // Switched to its terminal meanwhile, and its tab connects: judged by what the session is by then.
    delete (sessions.chat as { runsIn?: string }).runsIn;
    const starts = [pool.ensurePty('chat', { terminal: true }), pool.ensurePty('chat')];
    expect(await pool.ensurePty('single')).toBe('ws://host/single'); // no other session waits for it
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.spawned.map((s) => s.id)).toEqual(['chat', 'single']);
    ended();
    await stops[0];
    expect(await Promise.all(starts)).toEqual(['ws://host/chat', 'ws://host/chat']);
  });

  it('stopped again while its start waits for the first stop: it stays stopped, and who asked for it is told', async () => {
    const pool = await chatPool();
    await pool.ensurePty('chat');
    let ended!: () => void;
    host.killWaits = new Promise((resolve) => (ended = resolve));
    const first = pool.disposePty('chat');
    const started = refusal(pool.ensurePty('chat', { initialPrompt: 'go' }));
    await pool.disposePty('chat'); // nothing runs by now, as far as the host knows
    ended();
    await first;
    expect(await started).toEqual({ message: STOPPED_FIRST, final: true, name: 'StartRefusedError' });
    expect(host.spawned).toHaveLength(1);
    expect(await pool.ensurePty('chat')).toBe('ws://host/chat/chat'); // one asked for after it
  });

  it('stopped only to be started again (a restart on an older host): a start under way is not dropped for that', async () => {
    const pool = await chatPool();
    hostRunning = true;
    host.live.add('chat'); // it runs, and the pool doesn't know yet
    host.chats.add('chat');
    host.restartAnswer = 'unsupported';
    let ended!: () => void;
    host.killWaits = new Promise((resolve) => (ended = resolve));
    let restarted!: Promise<string | void>;
    available.mockImplementationOnce(async () => {
      restarted = pool.restartPty('chat');
      await vi.waitFor(() => expect(host.killed).toEqual(['chat']));
      return { ok: true };
    });
    const started = pool.ensurePty('chat');
    await vi.waitFor(() => expect(host.killed).toEqual(['chat']));
    ended();
    expect(await started).toBe('ws://host/chat/chat');
    await restarted;
    expect([...host.live]).toEqual(['chat']);
  });

  it('the host gives up waiting for its process after 3 s: a start waits on until that process is gone', async () => {
    const pool = await chatPool();
    await pool.ensurePty('chat');
    await pool.askPtyForm('chat'); // its pid is known from the host's list
    let gone!: () => void;
    ends.wait = new Promise((resolve) => (gone = resolve));
    ends.asked = [];
    await pool.disposePty('chat'); // the host's answer: the caller isn't held up by it
    const started = pool.ensurePty('chat');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ends.asked).toEqual([host.pid]);
    expect(host.spawned).toHaveLength(1);
    gone();
    ends.wait = null;
    expect(await started).toBe('ws://host/chat/chat');
    expect(host.spawned).toHaveLength(2);
  });

  it('stopped, and switched to its terminal, while its start was looked into: started once that is done, as what it is then', async () => {
    const pool = await chatPool();
    hostRunning = true;
    host.live.add('chat'); // it runs, and the pool doesn't know yet
    host.chats.add('chat');
    let ended!: () => void;
    host.killWaits = new Promise((resolve) => (ended = resolve));
    available.mockImplementationOnce(async () => {
      void pool.disposePty('chat');
      delete (sessions.chat as { runsIn?: string }).runsIn;
      return { ok: true };
    });
    const started = pool.ensurePty('chat');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.spawned).toEqual([]);
    ended();
    expect(await started).toBe('ws://host/chat');
    expect(host.spawned).toEqual([{ id: 'chat', spec: expect.not.objectContaining({ form: 'chat' }) }]);
  });

  describe('switched while its start was under way, which nothing stopped (it did not run yet)', () => {
    /** The PTY host takes its time to start, and the session is switched meanwhile. */
    const whileTheHostStarts = (switched: () => void) =>
      ensureHost.mockImplementationOnce(async () => {
        switched();
        hostRunning = true;
        return { pid: 1, port: 9, token: 't', version: 1 };
      });
    const toChat = () => Object.assign(sessions.chat, { runsIn: 'chat' });
    const toTerminal = () => void delete (sessions.chat as { runsIn?: string }).runsIn;

    it('to Chat: its tab gets no terminal, and none is started', async () => {
      const pool = await chatPool();
      toTerminal();
      whileTheHostStarts(toChat);
      expect(await refusal(pool.ensurePty('chat', { terminal: true }))).toMatchObject({ message: pool.IN_CHAT, final: true });
      expect(host.spawned).toEqual([]);
    });

    it('to the Terminal: started there, not in Chat', async () => {
      const pool = await chatPool();
      whileTheHostStarts(toTerminal);
      expect(await pool.ensurePty('chat')).toBe('ws://host/chat');
      expect(host.spawned).toEqual([{ id: 'chat', spec: expect.not.objectContaining({ form: 'chat' }) }]);
    });

    it('also while a host that went away is replaced', async () => {
      const pool = await chatPool();
      await pool.ensurePty('single');
      host.failNextSpawn = true;
      whileTheHostStarts(toTerminal);
      expect(await pool.ensurePty('chat')).toBe('ws://host/chat');
      expect(host.spawned.at(-1)).toEqual({ id: 'chat', spec: expect.not.objectContaining({ form: 'chat' }) });
    });
  });

  describe('while its start waits in the host for the agent before it to be gone (one a restart gave up on)', () => {
    /** Its start waits in the host; `gone`: that agent is. */
    const waiting = async () => {
      const pool = await chatPool();
      let gone!: () => void;
      host.spawnWaits = new Promise((resolve) => (gone = resolve));
      const started = refusal(pool.ensurePty('chat'));
      await vi.waitFor(() => expect(host.waiting.size).toBe(1));
      return { pool, started, gone };
    };
    const archive = () => Object.assign(sessions.chat, { archivedAt: '2026-12-23T10:00:00Z' });

    it('archived: its start is stopped with it, and no agent runs for it', async () => {
      const { pool, started, gone } = await waiting();
      archive();
      await pool.disposePty('chat');
      gone();
      expect((await started).message).toContain('This session is archived.');
      expect(host.spawned).toEqual([]);
    });

    it('archived, removed or deleted in a way that stopped nothing: the agent that was started is stopped', async () => {
      for (const away of [archive, () => delete sessions.chat]) {
        const { started, gone } = await waiting();
        away();
        gone();
        expect((await started).message).toMatch(/This session is archived\.|not refused: null/);
        expect(host.killed).toEqual(['chat']);
        expect([...host.live]).toEqual([]);
        sessions.chat = { paths: [cwd], port: 4200, runsIn: 'chat' } as never;
        host.killed = [];
      }
    });

    it('switched: it is started as what it is by then, also for its tab that connected meanwhile', async () => {
      const { pool, started, gone } = await waiting();
      delete (sessions.chat as { runsIn?: string }).runsIn;
      const opened = pool.ensurePty('chat', { terminal: true });
      await vi.waitFor(() => expect(host.waiting.size).toBe(2));
      gone();
      expect(await opened).toBe('ws://host/chat');
      expect((await started).message).toBe('not refused: ws://host/chat');
      expect(host.spawned.at(-1)).toEqual({ id: 'chat', spec: expect.not.objectContaining({ form: 'chat' }) });
      expect([[...host.live], [...host.chats]]).toEqual([['chat'], []]);
    });

    it('moved to another account: it is started on that one, not on the one its start began with', async () => {
      const [a, b] = ['/acc/a', '/acc/b'].map((dir) => path.resolve(dir));
      cfg.value = { claudeAccounts: { a, b } };
      const on = (account: string) => void (sessions.chat = { paths: [cwd], port: 4200, account } as never); // one in Chat keeps its own
      on('a');
      const { started, gone } = await waiting();
      on('b');
      gone();
      expect((await started).message).toBe('not refused: ws://host/chat');
      expect(host.killed).toEqual(['chat']);
      expect(host.spawned.at(-1)).toEqual({ id: 'chat', spec: expect.objectContaining({ agentEnv: { CLAUDE_CONFIG_DIR: b } }) });
      expect([...host.live]).toEqual(['chat']);
    });

    it('stopped: it stays so, and its tab stops trying', async () => {
      const { pool, started, gone } = await waiting();
      await pool.disposePty('chat');
      gone();
      expect(await started).toEqual({ message: STOPPED_FIRST, final: true, name: 'StartRefusedError' });
      expect(host.spawned).toEqual([]);
      expect(ensureHost).toHaveBeenCalledTimes(1); // nor is it tried again as with a host that moved
      host.spawnWaits = null;
      expect(await pool.ensurePty('chat')).toBe('ws://host/chat/chat');
    });
  });

  it('a stop that failed holds up no start', async () => {
    const pool = await chatPool();
    findHostPatient.mockRejectedValueOnce(new Error('busy'));
    await expect(pool.disposePty('chat')).rejects.toThrow('busy');
    expect(await pool.ensurePty('chat')).toBe('ws://host/chat/chat');
  });

  it('a retry on another host asks that one what it knows, whichever of the two is the old one', async () => {
    const pool = await chatPool();
    await pool.ensurePty('single');
    host.failNextSpawn = true;
    ensureHost.mockImplementationOnce(async () => {
      host.features = ['agentEnv', 'halt']; // the one that answers now
      return { pid: 2, port: 10, token: 't', version: 1 };
    });
    expect((await refusal(pool.ensurePty('chat'))).message).toBe(pool.OLD_HOST_CHAT);
    expect(host.spawned.map((s) => s.id)).toEqual(['single']);
    // Restarted since: the cached client still says the old one's features.
    ensureHost.mockImplementationOnce(async () => {
      host.features = ['agentEnv', 'halt', 'chat'];
      return { pid: 3, port: 11, token: 't', version: 1 };
    });
    expect(await pool.ensurePty('chat')).toBe('ws://host/chat/chat');
  });

  it('its agent runs the other way than the session says: refused, never taken for what it isn’t', async () => {
    const pool = await chatPool();
    hostRunning = true;
    host.live = new Set(['chat', 'single']);
    host.chats = new Set(['single']); // the session in Chat has a terminal's agent, the other one Chat's
    for (const extra of [{}, { attachOnly: true }]) {
      const chat = await refusal(pool.ensurePty('chat', extra));
      expect(chat).toMatchObject({ final: true, message: expect.stringContaining('still runs in its terminal') });
      const terminal = await refusal(pool.ensurePty('single', extra));
      expect(terminal).toMatchObject({ final: true, message: expect.stringContaining('still runs in Chat') });
    }
    // How it really runs is known from then on.
    expect([pool.ptyForm('chat'), pool.ptyForm('single')]).toEqual(['terminal', 'chat']);
  });

  it('ptyForm: how each runs, from the host’s list; null when it doesn’t', async () => {
    const pool = await chatPool();
    expect(pool.ptyForm('chat')).toBeNull();
    hostRunning = true;
    host.live = new Set(['chat', 'single']);
    host.chats = new Set(['chat']);
    await pool.syncPtyPool();
    expect([pool.ptyForm('chat'), pool.ptyForm('single'), pool.ptyForm('nope')]).toEqual(['chat', 'terminal', null]);
    host.live.delete('chat');
    await pool.syncPtyPool();
    expect(pool.ptyForm('chat')).toBeNull();
  });

  it('has no screen to read, however the host answers', async () => {
    const pool = await chatPool();
    host.screen = 'a screen';
    await pool.ensurePty('chat');
    await pool.ensurePty('single');
    expect(await pool.readPtyScreen('chat')).toBeNull();
    expect(await pool.readPtyScreen('single')).toBe('a screen');
  });

  it('told, answered, stopped and set through the host, whose answer is passed on; an old host is said as such', async () => {
    const pool = await chatPool();
    const calls = [
      () => pool.sendToChat('chat', { text: 'hi', id: 'm1' }),
      () => pool.answerChat('chat', { askId: 'x', answer: 'always' }),
      () => pool.interruptChat('chat'),
      () => pool.setChat('chat', { mode: 'plan' }),
      () => pool.queryChat('chat', { ask: 'context' }),
      () => pool.actInChat('chat', { do: 'stop-task', taskId: 'b1' }),
    ];
    // No host: nothing runs, and none is started for it.
    for (const call of calls) expect(await call()).toEqual({ ok: false, why: 'gone' });
    expect(ensureHost).not.toHaveBeenCalled();
    hostRunning = true;
    for (const call of calls) expect(await call()).toEqual({ ok: true });
    expect(host.asked).toEqual([
      { id: 'chat', message: { text: 'hi', id: 'm1' } },
      { id: 'chat', answer: { askId: 'x', answer: 'always' } },
      { id: 'chat', interrupt: true },
      { id: 'chat', setting: { mode: 'plan' } },
      { id: 'chat', query: { ask: 'context' } },
      { id: 'chat', act: { do: 'stop-task', taskId: 'b1' } },
    ]);
    host.chatAnswer = { ok: false, why: 'terminal' };
    for (const call of calls) expect(await call()).toEqual({ ok: false, why: 'terminal' });
    host.chatAnswer = { ok: false, why: 'unsupported' };
    for (const call of calls) expect(await call()).toEqual({ ok: false, why: 'old-host' });
  });

  it('where it is followed: by us, and by a page with a ticket for its origin; null with no host, or one that gives none', async () => {
    const pool = await chatPool();
    expect(await pool.chatUrl('chat')).toBeNull();
    expect(await pool.chatTicketUrl('chat', 'http://p')).toBeNull();
    hostRunning = true;
    expect(await pool.chatUrl('chat')).toBe('ws://host/chat/chat');
    expect(await pool.chatTicketUrl('chat', 'http://p')).toBe('ws://host/chat/chat?ticket=for-http://p');
    expect(await pool.chatTicketUrl('chat', 'broken')).toBeNull();
  });

  describe('what it does right now, as the host tells its followers', () => {
    let server: WebSocketServer;
    /** What each follower is told at once, and those that follow. */
    let told: unknown[];
    let followers: WebSocket[];
    const state = (work: string, more: object = {}) => ({ type: 'state', state: { work, asks: [], queued: 0, live: null, ...more } });

    beforeEach(async () => {
      told = [];
      followers = [];
      server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
      server.on('connection', (ws) => {
        followers.push(ws);
        for (const frame of told) ws.send(typeof frame === 'string' ? frame : JSON.stringify(frame));
        if (told.some((f) => (f as { type?: string }).type === 'none')) ws.close(1000);
      });
      await once(server, 'listening');
      host.followAt = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterEach(async () => {
      vi.useRealTimers();
      for (const ws of server.clients) ws.terminate();
      await new Promise((resolve) => server.close(resolve));
    });

    /** It runs in Chat, and the pool knows. */
    const running = async () => {
      const pool = await chatPool();
      await pool.ensurePty('chat');
      return pool;
    };

    it('chatAtWork: in a turn, or about to be (a message it was just sent); not once it is idle or ended', async () => {
      const pool = await running();
      for (const [work, atWork] of [
        ['working', true],
        ['starting', true],
        ['idle', false],
        ['ended', false],
      ] as const) {
        told = [state(work)];
        expect([work, await pool.chatAtWork('chat')]).toEqual([work, atWork]);
      }
      await vi.waitFor(() => expect(server.clients.size).toBe(0)); // it follows no longer than it asks
    });

    it('chatAtWork: also while it waits for your answer with its turn over (a background agent of it asked)', async () => {
      const pool = await running();
      told = [state('idle', { asks: [{ id: 'a1', at: '2026-12-22T10:00:00Z', request: { tool: 'Bash', detail: 'npm test' } }] })];
      expect(await pool.chatAtWork('chat')).toBe(true);
    });

    it('chatAtWork: nothing of it in Chat, a host that says nothing we know, or can’t be reached: not known to', async () => {
      const pool = await running();
      told = [{ type: 'none' }];
      expect(await pool.chatAtWork('chat')).toBe(false);
      told = ['not JSON'];
      expect(await pool.chatAtWork('chat')).toBe(false);
      followers = [];
      expect(await pool.chatAtWork('single')).toBe(false); // it doesn't run
      await pool.ensurePty('single');
      expect(await pool.chatAtWork('single')).toBe(false); // it runs in a terminal
      expect(followers).toEqual([]); // so nobody was asked
      host.followAt = 'ws://127.0.0.1:1';
      expect(await pool.chatAtWork('chat')).toBe(false);
    });

    it('chatAtRest: once its turn is over and it asks nothing', async () => {
      const pool = await running();
      const asks = [{ id: 'a1', at: '2026-12-22T10:00:00Z' }];
      told = [state('working'), state('idle', { asks })];
      let rested: boolean | null = null;
      const waiting = pool.chatAtRest('chat').then((r) => (rested = r));
      await vi.waitFor(() => expect(followers).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(rested).toBeNull();
      followers[0].send(JSON.stringify(state('idle')));
      await waiting;
      expect(rested).toBe(true);
    });

    it('chatAtRest: not one that goes on with a message that waited, that ended, or that nobody can follow', async () => {
      const pool = await running();
      told = [state('ended'), { type: 'none' }];
      expect(await pool.chatAtRest('chat')).toBe(false);
      host.followAt = 'ws://127.0.0.1:1';
      expect(await pool.chatAtRest('chat')).toBe(false);
      host.followAt = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
      told = [state('working', { queued: 1 }), state('working')];
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const waiting = pool.chatAtRest('chat');
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await waiting).toBe(false);
    });

    it('chatIsUp: waits until it takes messages; one that ended instead is thrown, with why', async () => {
      const pool = await running();
      told = [state('starting')];
      let up = false;
      const waiting = pool.chatIsUp('chat').then(() => (up = true));
      await vi.waitFor(() => expect(followers).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(up).toBe(false);
      followers[0].send(JSON.stringify(state('idle')));
      await waiting;

      told = [state('starting'), state('ended', { reason: 'No conversation found' })];
      await expect(pool.chatIsUp('chat')).rejects.toThrow('Claude Code ended as soon as it was started: No conversation found');
      told = [state('ended'), { type: 'none' }]; // told to end meanwhile: the host lets its followers go
      await expect(pool.chatIsUp('chat')).rejects.toThrow('Claude Code was stopped as it started');
    });

    it('chatIsUp: one that is restarted in place says first that the old one was stopped: the next one is waited for', async () => {
      const pool = await running();
      told = [state('ended')];
      let up = false;
      const waiting = pool.chatIsUp('chat').then(() => (up = true));
      await vi.waitFor(() => expect(followers).toHaveLength(1));
      for (const next of [null, state('starting')]) {
        if (next) followers[0].send(JSON.stringify(next));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(up).toBe(false);
      }
      followers[0].send(JSON.stringify(state('idle')));
      await waiting;

      // That one couldn't be started either: the host lets its followers go.
      told = [state('ended')];
      const none = pool.chatIsUp('chat');
      await vi.waitFor(() => expect(followers).toHaveLength(2));
      followers[1].close(1000);
      await expect(none).rejects.toThrow('Claude Code was stopped as it started');

      // What the old one left running takes long to stop: slow, no failure.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const slow = pool.chatIsUp('chat');
      await vi.advanceTimersByTimeAsync(10_000);
      await slow;
    });

    it('chatIsUp: a slow one counts as started, and so does one in a terminal, at once', async () => {
      const pool = await running();
      await pool.ensurePty('single');
      await pool.chatIsUp('single');
      expect(followers).toEqual([]);
      told = [state('starting')];
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const waiting = pool.chatIsUp('chat');
      await vi.advanceTimersByTimeAsync(10_000);
      await waiting;
    });

    it('chatEndReason: why it ended by itself, also once the host has forgotten it, until it runs again', async () => {
      const pool = await running();
      expect(await pool.chatEndReason('chat')).toBeNull();
      told = [state('ended', { reason: 'out of memory' })];
      host.exited.add('chat');
      expect(await pool.askPtyForm('chat')).toBeNull();
      expect(await pool.chatEndReason('chat')).toBe('out of memory');
      await pool.syncPtyPool(); // still listed for a few seconds: asked once
      expect(followers).toHaveLength(1);
      host.live.delete('chat');
      await pool.syncPtyPool();
      expect(await pool.chatEndReason('chat')).toBe('out of memory');
      // Another one of it that ended since: its own reason.
      told = [state('ended', { reason: 'no such model' })];
      host.pid++;
      host.live.add('chat');
      await pool.syncPtyPool();
      expect(await pool.chatEndReason('chat')).toBe('no such model');
      host.exited.clear();
      await pool.syncPtyPool();
      expect(await pool.chatEndReason('chat')).toBeNull();
    });

    it('chatEndReason: none for one that was stopped, one whose host can’t say, or a terminal’s', async () => {
      const pool = await running();
      told = [state('ended')];
      host.exited.add('chat');
      await pool.syncPtyPool();
      expect(await pool.chatEndReason('chat')).toBeNull();
      host.pid++;
      host.followAt = 'ws://127.0.0.1:1';
      await pool.syncPtyPool();
      expect(await pool.chatEndReason('chat')).toBeNull();
      followers = [];
      host.pid++;
      host.chats.clear();
      await pool.syncPtyPool();
      expect(await pool.chatEndReason('chat')).toBeNull();
      expect(followers).toEqual([]);
    });
  });

  it('an answer from the Inbox goes to the host with its decision', async () => {
    const pool = await chatPool();
    await pool.ensurePty('chat');
    const spec = { request: { tool: 'Bash', detail: 'npm test' }, keys: ['\r'], decision: 'deny' as const };
    expect(await pool.answerInPty('chat', spec)).toEqual({ answered: true });
    expect(host.asked).toEqual([{ id: 'chat', spec }]);
  });
});

describe('the assistant: a new conversation once the old one went quiet', () => {
  const MIN = 60_000;
  it('spawned with no prompt lately (or none ever): fresh; asked something a minute ago: it continues', async () => {
    const pool = await freshPool();
    const { noteAssistantPrompt } = await import('../../../src/core/agents/assistant.js');
    expect(pool.assistantSpec().fresh).toBe(true); // never asked anything
    noteAssistantPrompt(Date.now() - MIN);
    expect(pool.assistantSpec().fresh).toBeUndefined();
    noteAssistantPrompt(Date.now() - 31 * MIN);
    expect(pool.assistantSpec().fresh).toBe(true);
  });

  it('the pane opening stops a running one gone quiet, so the next attach starts it fresh; one in use is kept', async () => {
    const pool = await freshPool();
    const { noteAssistantPrompt } = await import('../../../src/core/agents/assistant.js');
    expect(await pool.freshenAssistant()).toBe(false); // nothing runs: nothing to stop
    noteAssistantPrompt(Date.now() - MIN);
    await pool.ensurePty('assistant');
    expect(host.spawned.at(-1)!.spec).not.toHaveProperty('fresh');
    expect(await pool.freshenAssistant()).toBe(false);
    expect(host.killed).toEqual([]);
    noteAssistantPrompt(Date.now() - 31 * MIN);
    expect(await pool.freshenAssistant()).toBe(true);
    expect(host.killed).toEqual(['assistant']);
    await pool.ensurePty('assistant');
    expect(host.spawned.at(-1)!.spec).toMatchObject({ fresh: true });
  });
});

describe('ensurePty for a terminal reconnecting with its screen kept (attachOnly)', () => {
  it('attaches to what runs, and never starts a host or an agent', async () => {
    hostRunning = true;
    host.live.add('single');
    const pool = await freshPool();
    expect(await pool.ensurePty('single', { attachOnly: true, grid: { cols: 80, rows: 24 } })).toBe('ws://host/single');
    expect(ensureHost).not.toHaveBeenCalled();
    expect(host.spawned).toEqual([]);
  });

  it('no host running: NOT_RUNNING, and none is started', async () => {
    const pool = await freshPool();
    await expect(pool.ensurePty('single', { attachOnly: true })).rejects.toThrow(pool.NOT_RUNNING);
    expect(ensureHost).not.toHaveBeenCalled();
    expect(host.spawned).toEqual([]);
  });

  it('its PTY absent or exited: NOT_RUNNING, nothing started', async () => {
    hostRunning = true;
    const pool = await freshPool();
    await expect(pool.ensurePty('single', { attachOnly: true })).rejects.toThrow(pool.NOT_RUNNING);
    host.live.add('single');
    host.exited.add('single');
    await expect(pool.ensurePty('single', { attachOnly: true })).rejects.toThrow(pool.NOT_RUNNING);
    expect(ensureHost).not.toHaveBeenCalled();
    expect(host.spawned).toEqual([]);
  });

  it('a client that finds nothing (stale: the host moved) is asked once more, fresh — and only once', async () => {
    hostRunning = true;
    host.live.add('single');
    const pool = await freshPool();
    host.getsMissing = 1;
    expect(await pool.ensurePty('single', { attachOnly: true })).toBe('ws://host/single');
    expect(host.gets).toBe(2);
    host.gets = 0;
    host.getsMissing = 5;
    await expect(pool.ensurePty('single', { attachOnly: true })).rejects.toThrow(pool.NOT_RUNNING);
    expect(host.gets).toBe(2);
    expect(host.spawned).toEqual([]);
  });
});

describe('writeToPty / disposePty / detach', () => {
  it('never writes to (or spawns) a session with no live PTY', async () => {
    const pool = await freshPool();
    expect(await pool.writeToPty('single', 'hi')).toBe(false);
    expect(ensureHost).not.toHaveBeenCalled();
  });

  it('writes to a live PTY and kills it on dispose', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    expect(await pool.writeToPty('single', 'hi')).toBe(true);
    expect(host.written).toEqual([['single', 'hi']]);
    await pool.disposePty('single');
    expect(host.killed).toEqual(['single']);
    expect(pool.peekPty('single')).toBe(false);
  });

  it('disposePty with no cached client finds the host (waiting out a busy one) and kills', async () => {
    hostRunning = true;
    const pool = await freshPool();
    await pool.disposePty('single');
    expect(findHostPatient).toHaveBeenCalled();
    expect(host.killed).toEqual(['single']);
  });

  it('disposePty reports a host that stays busy instead of silently skipping the kill', async () => {
    const pool = await freshPool();
    findHostPatient.mockRejectedValueOnce(new Error('The PTY host is running but not answering (busy?).'));
    await expect(pool.disposePty('single')).rejects.toThrow(/busy/);
    expect(host.killed).toEqual([]);
  });

  it('disposePty leaves a host from another build alone', async () => {
    const pool = await freshPool();
    findHostPatient.mockRejectedValueOnce(new PtyHostVersionError('old'));
    await pool.disposePty('single');
    expect(host.killed).toEqual([]);
  });

  it('its process is the host’s own until it is gone, though the host lists it no more: not one open in another terminal', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    await pool.syncPtyPool();
    expect([...pool.ptyPids()]).toEqual([7001]);
    let gone!: () => void;
    ends.wait = new Promise((resolve) => (gone = resolve));
    try {
      await pool.disposePty('single');
      await pool.syncPtyPool();
      expect(pool.peekPty('single')).toBe(false);
      expect([...pool.ptyPids()]).toEqual([7001]);
    } finally {
      gone();
      ends.wait = null;
    }
    await vi.waitFor(() => expect([...pool.ptyPids()]).toEqual([]));
  });

  it('detaching (dirigent web shutdown) kills nothing', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    pool.detachPtyPool();
    expect(host.killed).toEqual([]);
  });
});

describe('restartPty', () => {
  it('restarts in place in the host; one from before the call is stopped and started again', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    host.spawned = [];
    await pool.restartPty('single');
    expect(host.restarted).toEqual(['single']);
    expect(host.killed).toEqual([]);
    host.restartAnswer = 'unsupported';
    await pool.restartPty('single');
    expect(host.killed).toEqual(['single']);
    expect(host.spawned.map((s) => s.id)).toEqual(['single']);
  });

  it('a host that moved since the last look is found again, once (as ensurePty does)', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    host.restartFailsOnce = true;
    await pool.restartPty('single');
    expect(host.restarted).toEqual(['single']);
  });

  it('an old one that did not stop in time is the host’s own until it is gone, though the host lists it no more; so is one a halt or a switch gave up on', async () => {
    const pool = await freshPool();
    const stops = [
      () => pool.restartPty('single'),
      () => pool.haltPty('single'),
      () => pool.resumePtyOnAccount('single', 'halted'), // started again meanwhile, so restarted
    ];
    host.resumeAnswer = 'not-halted';
    for (const stop of stops) {
      await pool.ensurePty('single');
      await pool.syncPtyPool();
      expect([...pool.ptyPids()]).toEqual([7001]);
      let gone!: () => void;
      ends.wait = new Promise((resolve) => (gone = resolve));
      host.givesUp = true;
      try {
        await stop().catch(() => {});
        await pool.syncPtyPool();
        expect(pool.peekPty('single')).toBe(false);
        expect([...pool.ptyPids()]).toEqual([7001]);
      } finally {
        gone();
        ends.wait = null;
      }
      await vi.waitFor(() => expect([...pool.ptyPids()]).toEqual([]));
    }
  });

  it('says so when its agent is not running, or there is no host', async () => {
    const pool = await freshPool();
    await expect(pool.restartPty('single')).rejects.toThrow(/PTY host is not running/);
    await pool.ensurePty('single');
    host.restartAnswer = 'not-running';
    await expect(pool.restartPty('single')).rejects.toThrow(/not running in the PTY host/);
  });
});

describe('haltPty / resumePtyOnAccount', () => {
  const work = path.resolve('/acc/work');
  afterEach(() => {
    cfg.value = {};
    delete (sessions.single as { account?: string }).account;
  });

  it('halt keeps the session in the host; resume starts it in place with the environment of the account the session records now', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    expect(await pool.haltPty('single')).toBe('halted');
    expect(host.killed).toEqual([]);
    cfg.value = { claudeAccounts: { work } };
    (sessions.single as { account?: string }).account = 'work';
    await pool.resumePtyOnAccount('single', 'halted');
    expect(host.resumed).toEqual([['single', { CLAUDE_CONFIG_DIR: work }]]);
    // The old account again (a switch that failed): the variable is taken out, not left as it was.
    (sessions.single as { account?: string }).account = 'default';
    await pool.resumePtyOnAccount('single', 'halted');
    expect(host.resumed.at(-1)).toEqual(['single', { CLAUDE_CONFIG_DIR: null }]);
  });

  it('an older host (halt is a 404): stopped the old way, and resume starts it fresh from the new spec', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    host.haltAnswer = 'unsupported';
    expect(await pool.haltPty('single')).toBe('stopped');
    expect(host.killed).toEqual(['single']);
    cfg.value = { claudeAccounts: { work } };
    (sessions.single as { account?: string }).account = 'work';
    host.spawned = [];
    await pool.resumePtyOnAccount('single', 'stopped');
    expect(host.resumed).toEqual([]);
    expect((host.spawned[0].spec as { agentEnv?: unknown }).agentEnv).toEqual({ CLAUDE_CONFIG_DIR: work });
  });

  it('nothing running is gone; an unknown session is refused', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    host.haltAnswer = 'not-running';
    expect(await pool.haltPty('single')).toBe('gone');
    await expect(pool.resumePtyOnAccount('nope', 'halted')).rejects.toThrow(/unknown session/);
  });

  it("started again meanwhile (the host's own resume after HALT_RESUME_MS, a host restart): restarted in place on the new account, and said", async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    await pool.haltPty('single');
    cfg.value = { claudeAccounts: { work } };
    (sessions.single as { account?: string }).account = 'work';
    host.resumeAnswer = 'not-halted';
    expect(await pool.resumePtyOnAccount('single', 'halted')).toBe(pool.RESTARTED_AFTER_AUTO_RESUME);
    expect(host.restarted).toEqual(['single']);
    expect(host.restartEnv).toEqual([{ CLAUDE_CONFIG_DIR: work }]);
    expect(host.killed).toEqual([]);
  });

  it('not running by then: started fresh on the new spec; a host that could not restart in place: stopped and started', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    cfg.value = { claudeAccounts: { work } };
    (sessions.single as { account?: string }).account = 'work';
    host.resumeAnswer = 'not-halted';
    host.restartAnswer = 'not-running';
    host.spawned = [];
    expect(await pool.resumePtyOnAccount('single', 'halted')).toBe(pool.RESTARTED_AFTER_AUTO_RESUME);
    expect(host.killed).toEqual([]);
    expect((host.spawned[0].spec as { agentEnv?: unknown }).agentEnv).toEqual({ CLAUDE_CONFIG_DIR: work });
    host.restartAnswer = 'unsupported';
    host.spawned = [];
    await pool.resumePtyOnAccount('single', 'halted');
    expect(host.killed).toEqual(['single']);
    expect(host.spawned).toHaveLength(1);
  });
});

describe('a PTY host from before accounts (review W4)', () => {
  const work = path.resolve('/acc/work');
  afterEach(() => {
    cfg.value = {};
    delete (sessions.single as { account?: string }).account;
  });

  it("a session on a named account is not started there (it would run on the host's account), with the way out", async () => {
    const pool = await freshPool();
    hostRunning = true;
    host.features = [];
    cfg.value = { claudeAccounts: { work } };
    (sessions.single as { account?: string }).account = 'work';
    await expect(pool.ensurePty('single')).rejects.toThrow(pool.OLD_HOST_ACCOUNTS);
    expect(pool.OLD_HOST_ACCOUNTS).toContain('dirigent pty-host --restart');
    expect(host.spawned).toEqual([]);
    // A default session (the variable only taken out) still starts; one already running there is only attached to.
    await pool.ensurePty('group');
    expect(host.spawned.map((x) => x.id)).toEqual(['group']);
    host.live.add('single');
    await pool.ensurePty('single');
    expect(host.spawned.map((x) => x.id)).toEqual(['group', 'single']);
  });

  it('a switch asks first (refused on such a host, allowed when it says it takes agentEnv or cannot be asked)', async () => {
    const pool = await freshPool();
    expect(await pool.accountSwitchRefusal()).toBeNull(); // no host
    hostRunning = true;
    host.features = [];
    expect(await pool.accountSwitchRefusal()).toBe(pool.OLD_HOST_ACCOUNTS);
    host.features = ['agentEnv', 'halt'];
    expect(await pool.accountSwitchRefusal()).toBeNull();
    host.features = null;
    expect(await pool.accountSwitchRefusal()).toBeNull();
  });

  it('a resume carrying an environment is refused there, nothing sent', async () => {
    const pool = await freshPool();
    hostRunning = true;
    host.features = [];
    await expect(pool.resumePty('single', { agentEnv: { CLAUDE_CONFIG_DIR: work } })).rejects.toThrow(pool.OLD_HOST_ACCOUNTS);
    expect(host.resumed).toEqual([]);
  });
});

describe('the heartbeat knows the host\'s release (the banner\'s "older than this work")', () => {
  it('read with each beat; forgotten when the host fails to answer or goes away, so a new host says its own', async () => {
    const pool = await freshPool();
    hostRunning = true;
    await pool.syncPtyPool();
    expect(pool.hostBeat().hostVersion).toBe('2.8.0');
    host.listFails = true;
    await pool.syncPtyPool();
    expect(pool.hostBeat().hostVersion).toBeNull();
    host.listFails = false;
    host.workVersion = '2.9.3';
    await pool.syncPtyPool();
    expect(pool.hostBeat().hostVersion).toBe('2.9.3');
    // Gone: its next answer fails, and then there's none to find.
    hostRunning = false;
    host.listFails = true;
    await pool.syncPtyPool();
    await pool.syncPtyPool();
    expect(pool.hostBeat()).toMatchObject({ known: false, hostVersion: null });
  });
});

describe("an agent's stream signal from the host (PtyInfo.signal)", () => {
  it('is shape-checked as it is copied: a malformed one is dropped, a good one read', async () => {
    const pool = await freshPool();
    hostRunning = true;
    host.live.add('single');
    host.signals.set('single', { program: { id: '', state: 'blocked', kind: 'nonsense', since: 'x' }, progress: 'up' });
    await pool.syncPtyPool();
    const kept = pool.outputStatus('single');
    expect(kept?.summary).toBe('Waiting for you — codex says so in its terminal');
    host.signals.set('single', { program: 'blocked' });
    await pool.syncPtyPool();
    expect(pool.outputStatus('single')?.state).not.toBe('needs_input'); // nothing it says decides: the output guess does
  });
});

describe('resumePersistedSessions', () => {
  it('does nothing without a saved session list', async () => {
    const pool = await freshPool();
    expect(await pool.resumePersistedSessions()).toBe(0);
    expect(ensureHost).not.toHaveBeenCalled();
  });

  it('starts the host (which restores) when sessions were live last time', async () => {
    restore.list = { a: {}, b: {} };
    const pool = await freshPool();
    expect(await pool.resumePersistedSessions()).toBe(2);
    expect(ensureHost).toHaveBeenCalledTimes(1);
  });

  it('leaves an already-running host alone', async () => {
    restore.list = { a: {} };
    hostRunning = true;
    const pool = await freshPool();
    expect(await pool.resumePersistedSessions()).toBe(0);
    expect(ensureHost).not.toHaveBeenCalled();
  });
});

describe('stopSessionPty (CLI removal)', () => {
  it('with a host running: kills the session there', async () => {
    hostRunning = true;
    const pool = await freshPool();
    await pool.stopSessionPty('api', 'feat/x');
    expect(host.killed).toHaveLength(1);
  });

  it('with no host: drops it from the saved list so a later host start does not restore it (reviewed race)', async () => {
    const pool = await freshPool();
    const id = 'api:feat/x'; // the mocked sessionIdFor
    restore.list = { [id]: { cwd: '/x' }, other: { cwd: '/y' } };
    await pool.stopSessionPty('api', 'feat/x');
    expect(restore.list).toEqual({ other: { cwd: '/y' } });
    expect(ensureHost).not.toHaveBeenCalled(); // never starts a host
  });
});

describe('typeInPty: Dirigent typing into a session’s prompt (prompt-gate.ts)', () => {
  const RULE = '─'.repeat(20);
  const box = (inside: string) => ['', RULE, inside, RULE, '  ? for shortcuts'].join('\n');

  it('a host with the check: its answer, nothing typed by the pool itself', async () => {
    const pool = await freshPool();
    host.features = ['agentEnv', 'halt', 'type'];
    await pool.ensurePty('single');
    host.typeAnswer = { typed: false, why: 'draft' };
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: false, why: 'draft' });
    host.typeAnswer = { typed: true };
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: true });
    expect(host.written).toEqual([]);
    expect(await pool.typeInPty('nope', 'NOTE')).toEqual({ typed: false, why: 'gone' });
  });

  it('a host from before it: typed only with nobody attached and a provably empty prompt, else held (old-host)', async () => {
    const pool = await freshPool();
    host.features = ['agentEnv', 'halt'];
    await pool.ensurePty('single');
    host.screen = box('❯ ');
    host.clients = 1; // someone has it open: they may be typing
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: false, why: 'old-host' });
    host.clients = 0;
    host.screen = box('❯ Try "how do I log an error?"'); // a dim placeholder can't be told from a draft in plain text
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: false, why: 'old-host' });
    host.screen = box('❯ half a message');
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: false, why: 'old-host' });
    host.screen = null; // its screen can't be read
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: false, why: 'old-host' });
    expect(host.written).toEqual([]);
    host.screen = box('❯ ');
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: true });
    expect(host.written).toEqual([
      ['single', 'NOTE'],
      ['single', '\r'],
    ]);
  });
});

describe('answerInPty: a permission prompt answered from the dashboard (answer-keys.ts)', () => {
  const DIALOG = [' Bash command', '   npm test', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'].join('\n');
  const spec = { request: { tool: 'Bash', detail: 'npm test' }, keys: ['\r'] };

  it('a host with the gate: its answer, nothing written by the pool itself', async () => {
    const pool = await freshPool();
    host.features = ['agentEnv', 'halt', 'type', 'answer'];
    await pool.ensurePty('single');
    host.answerAnswer = { answered: false, why: 'typing' };
    expect(await pool.answerInPty('single', spec)).toEqual({ answered: false, why: 'typing' });
    host.answerAnswer = { answered: true };
    expect(await pool.answerInPty('single', spec)).toEqual({ answered: true });
    expect(host.written).toEqual([]);
    expect(await pool.answerInPty('nope', spec)).toEqual({ answered: false, why: 'gone' });
  });

  it('a host from before it: only with no terminal attached (nobody typing there), checked on its screen', async () => {
    const pool = await freshPool();
    host.features = ['agentEnv', 'halt'];
    await pool.ensurePty('single');
    host.screen = DIALOG;
    host.clients = 1;
    expect(await pool.answerInPty('single', spec)).toEqual({ answered: false, why: 'old-host' });
    host.clients = 0;
    host.screen = '❯ ';
    expect(await pool.answerInPty('single', spec)).toEqual({ answered: false, why: 'no-dialog' });
    expect(host.written).toEqual([]);
    host.screen = DIALOG;
    expect(await pool.answerInPty('single', spec)).toEqual({ answered: true });
    expect(host.written).toEqual([['single', '\r']]);
  });
});
