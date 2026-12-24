import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import yargs, { type CommandModule } from 'yargs';
import type { SessionQuestion } from '../../src/core/api-types.js';

/**
 * The commands that open a terminal for a session (`dirigent attach | tree | resume | recent`), on one in Chat: they start
 * nothing and say where it is; `attach --terminal` moves it. And a message to one, and `dirigent answer` / `child answer`.
 * The dashboard is a local server, the PTY host and its socket are faked.
 */

const h = vi.hoisted(() => ({ sockets: [] as string[] }));
vi.mock('ws', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  /** Opens, and its agent ends at once. */
  class WebSocket extends Emitter {
    static readonly OPEN = 1;
    readyState = 1;
    constructor(url: string) {
      super();
      h.sockets.push(url);
      setImmediate(() => {
        this.emit('open');
        this.emit('close');
      });
    }
    send(): void {}
    close(): void {}
  }
  return { WebSocket };
});
vi.mock('@inquirer/prompts', () => ({ select: vi.fn() }));
vi.mock('../../src/core/platform/launch.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/launch.js')>()),
  launchAi: vi.fn(),
}));
vi.mock('../../src/core/pty/pty-host-client.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/pty/pty-host-client.js')>()),
  ensureHost: vi.fn(async () => ({ port: 4321, token: 'tok', pid: 1 })),
}));

const { select } = await import('@inquirer/prompts');
const { launchAi } = await import('../../src/core/platform/launch.js');
const { ensureHost, PtyHostClient } = await import('../../src/core/pty/pty-host-client.js');
const { OTHER_FORM } = await import('../../src/core/pty/pty-pool.js');
const { getConfigDir, saveConfig } = await import('../../src/core/platform/config.js');
const { findSession, loadHistory, saveHistory, setSessionRunsIn } = await import('../../src/core/sessions/history.js');
const { sessionIdFor } = await import('../../src/core/sessions/session-id.js');
const { setCoordinator, setParent } = await import('../../src/core/sessions/session-children.js');
const { recordStatusEvent } = await import('../../src/core/status/session-status.js');
const { attachCommand } = await import('../../src/commands/attach.js');
const { treeCommand } = await import('../../src/commands/tree.js');
const { resumeCommand } = await import('../../src/commands/resume.js');
const { recentCommand } = await import('../../src/commands/recent.js');
const { answerCommand } = await import('../../src/commands/answer.js');
const { childCommand } = await import('../../src/commands/child.js');
const { sendCommand } = await import('../../src/commands/send.js');
const { reportCommand } = await import('../../src/commands/report.js');
const { runHookEvent } = await import('../../src/commands/hook.js');

const LAST_ACCESSED = '2026-01-01T00:00:00.000Z';
const CONVERSATION = '0a1b2c3d-1111-4222-8333-444455556666';
const id = sessionIdFor({ target: 'api', branch: 'feat/x' });

let home: string;
let repo: string;
let wt: string;
const out: string[] = [];
const errors: string[] = [];
const said = () => errors.join('\n');

/** The requests the dashboard got. None runs until `dashboard` starts one. */
const asked: Array<{ route: string; body: unknown }> = [];
let web: http.Server | null = null;
async function dashboard(answer: () => { status: number; body: object }): Promise<void> {
  web = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      asked.push({ route: `${req.method} ${req.url}`, body: JSON.parse(body) });
      const a = answer();
      res.writeHead(a.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(a.body));
    });
  });
  await new Promise<void>((r) => web!.listen(0, '127.0.0.1', () => r()));
  fs.writeFileSync(path.join(getConfigDir(), 'web.url'), `http://127.0.0.1:${(web.address() as AddressInfo).port}/`);
}
/** One that switches the session, as the real one records it. */
const switches = () =>
  dashboard(() => {
    setSessionRunsIn('api', 'feat/x', null);
    return { status: 200, body: { in: 'terminal', how: 'restarted' } };
  });

const stdin = Object.assign(new EventEmitter(), { isTTY: false, resume: vi.fn(), pause: vi.fn(), destroy: vi.fn() });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-cmds-'));
  repo = path.join(home, 'repos', 'api');
  wt = path.join(home, 'wt', 'api', 'feat-x');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(wt, { recursive: true });
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as unknown as typeof process.stdin);
  vi.spyOn(PtyHostClient.prototype, 'get').mockResolvedValue(null);
  vi.spyOn(PtyHostClient.prototype, 'spawn').mockResolvedValue(undefined as never);
  for (const list of [out, errors, h.sockets, asked]) list.length = 0;
  for (const fake of [ensureHost, launchAi, select]) vi.mocked(fake).mockClear();
  process.exitCode = undefined;
  saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: repo }, groups: {}, copyFiles: [] });
  saveHistory([
    {
      target: 'api',
      isGroup: false,
      branch: 'feat/x',
      paths: [wt],
      createdAt: LAST_ACCESSED,
      lastAccessedAt: LAST_ACCESSED,
      agent: 'claude',
      runsIn: 'chat',
      conversation: { id: CONVERSATION, chat: true },
    },
  ]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  stdin.removeAllListeners();
  process.exitCode = undefined;
  if (web) {
    const closed = new Promise<void>((r) => web!.close(() => r()));
    web.closeAllConnections();
    await closed;
    web = null;
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const run = (cmd: CommandModule, argv: Record<string, unknown> = {}) => (cmd.handler as (argv: unknown) => unknown)({ _: [], ...argv });
const attach = (extra: Record<string, unknown> = {}) => run(attachCommand, { target: 'api', branch: 'feat/x', ...extra });
const session = () => findSession(loadHistory(), 'api', 'feat/x')!;

/** No agent started or attached to, here or in the PTY host, and none asked for. */
function nothingStarted(): void {
  expect(launchAi).not.toHaveBeenCalled();
  expect(ensureHost).not.toHaveBeenCalled();
  expect(PtyHostClient.prototype.spawn).not.toHaveBeenCalled();
  expect(h.sockets).toEqual([]);
}
/** Where it is, and the two ways on. */
function toldItIsInChat(): void {
  expect(said()).toContain('api · feat/x runs in Chat, without a terminal');
  expect(said()).toContain('dashboard');
  expect(said()).toContain('dirigent attach api feat/x --terminal');
  expect(said()).toContain('dirigent send api feat/x');
  expect(process.exitCode).toBe(1);
}

describe('dirigent attach, on a session in Chat', () => {
  it('starts nothing, the PTY host included, says where it is and exits 1', async () => {
    await attach();
    toldItIsInChat();
    nothingStarted();
    // Nor was its folder trusted, which is done for a start.
    expect(fs.existsSync(path.join(home, '.claude.json'))).toBe(false);
  });

  it('--terminal: moved by the dashboard, then attached, on the conversation it had in Chat', async () => {
    await switches();
    await attach({ terminal: true });
    expect(asked).toEqual([{ route: `POST /api/sessions/${id}/runs-in`, body: { in: 'terminal' } }]);
    expect(process.exitCode).toBe(0);
    const [started, spec] = vi.mocked(PtyHostClient.prototype.spawn).mock.lastCall!;
    expect(started).toBe(id);
    expect(spec).toMatchObject({ cwd: wt, conversation: { id: CONVERSATION, chat: true } });
    expect(spec).not.toHaveProperty('form');
    expect(h.sockets).toHaveLength(1);
  });

  it('--terminal while it works: refused, saying so and how to do it anyway; --force does it', async () => {
    const why = 'its agent is working or waits for your answer: switching to Terminal now cuts that turn off';
    await dashboard(() => ({ status: 409, body: { error: why, working: true } }));
    await attach({ terminal: true });
    expect(said()).toContain(why);
    expect(said()).toContain('dirigent attach api feat/x --terminal --force');
    expect(process.exitCode).toBe(1);
    nothingStarted();
    await attach({ terminal: true, force: true });
    expect(asked.map((a) => a.body)).toEqual([{ in: 'terminal' }, { in: 'terminal', force: true }]);
  });

  it('--terminal refused for another reason: that reason, and no --force offered', async () => {
    await dashboard(() => ({ status: 409, body: { error: 'it is archived: restore it first' } }));
    await attach({ terminal: true });
    expect(said()).toContain('restore it first');
    expect(said()).not.toContain('--force');
    expect(process.exitCode).toBe(1);
    nothingStarted();
  });

  it('--terminal with no dashboard running: says how to start one, and it stays in Chat', async () => {
    await attach({ terminal: true });
    expect(said()).toContain('dirigent web is not running');
    expect(process.exitCode).toBe(1);
    expect(session().runsIn).toBe('chat');
    nothingStarted();
  });

  it('one in the terminal is attached to as ever, --terminal or not: nothing is asked of the dashboard', async () => {
    await switches();
    setSessionRunsIn('api', 'feat/x', null);
    await attach();
    await attach({ terminal: true });
    expect(asked).toEqual([]);
    expect(h.sockets).toHaveLength(2);
    expect(process.exitCode).toBe(0);
  });

  it('one whose agent can’t run without a terminal is in its terminal, whatever its record says', async () => {
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: repo }, groups: {}, copyFiles: [], aiCommand: 'opencode' });
    saveHistory([{ ...session(), agent: undefined }]);
    await attach();
    expect(h.sockets).toHaveLength(1);
    expect(process.exitCode).toBe(0);
  });

  it('one set to the terminal whose agent still runs in Chat is not attached to: it has no screen', async () => {
    setSessionRunsIn('api', 'feat/x', null);
    vi.mocked(PtyHostClient.prototype.get).mockResolvedValue({ exited: false, form: 'chat' } as never);
    await attach();
    expect(said()).toContain(OTHER_FORM.chat);
    expect(process.exitCode).toBe(1);
    expect(PtyHostClient.prototype.spawn).not.toHaveBeenCalled();
    expect(h.sockets).toEqual([]);
  });

  it('--force is for --terminal only', async () => {
    const typed = async (...args: string[]) =>
      yargs(['attach', 'api', 'feat/x', ...args])
        .command({ ...attachCommand, handler: () => {} })
        .exitProcess(false)
        .fail((message) => {
          throw new Error(message);
        })
        .parseAsync();
    await expect(typed('--force')).rejects.toThrow('terminal');
    await expect(typed('--terminal', '--force')).resolves.toMatchObject({ terminal: true, force: true });
    await expect(typed()).resolves.toBeDefined();
  });
});

describe('dirigent resume / dirigent recent, picking a session in Chat', () => {
  const COMMANDS: Array<[string, CommandModule, object]> = [
    ['resume', resumeCommand, {}],
    ['recent', recentCommand, { count: 10, resume: true }],
  ];

  it.each(COMMANDS)('dirigent %s starts nothing, changes nothing of it, and says where it is', async (_name, cmd, argv) => {
    vi.mocked(select).mockResolvedValueOnce(session());
    const before = session();
    await run(cmd, { ...argv });
    toldItIsInChat();
    nothingStarted();
    expect(session()).toEqual(before);
  });

  it.each(COMMANDS)('dirigent %s: one switched to Chat while the picker waited on you is in Chat', async (_name, cmd, argv) => {
    setSessionRunsIn('api', 'feat/x', null);
    vi.mocked(select).mockImplementationOnce((async () => {
      const listed = session();
      setSessionRunsIn('api', 'feat/x', 'chat');
      return listed;
    }) as never);
    await run(cmd, { ...argv });
    toldItIsInChat();
    nothingStarted();
    expect(session().lastAccessedAt).toBe(LAST_ACCESSED);
  });
});

describe('dirigent tree, on a session in Chat', () => {
  let made: string;
  beforeAll(() => {
    made = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-cmds-repo-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: made, stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'first');
  });
  afterAll(() => fs.rmSync(made, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

  const tree = (extra: Record<string, unknown> = {}) =>
    run(treeCommand, { target: 'api', branch: 'feat/x', pull: false, fresh: false, ...extra });
  /** The session as `dirigent tree` made it, switched to Chat since. */
  beforeEach(async () => {
    fs.cpSync(made, repo, { recursive: true });
    saveHistory([]);
    await tree({ 'setup-only': true });
    setSessionRunsIn('api', 'feat/x', 'chat');
    for (const list of [out, errors]) list.length = 0;
  });

  it.each([
    ['in the PTY host', { host: true }],
    ['in this terminal (--no-host)', { host: false }],
  ])('entered as before, then starts nothing %s and says where it is', async (_where, how) => {
    expect(session().paths.every((p) => fs.existsSync(p))).toBe(true);
    await tree(how);
    expect(out.join('\n')).toContain('Worktree path:');
    toldItIsInChat();
    nothingStarted();
    expect(said()).not.toContain('prompt'); // none was given
  });

  it('a prompt given is said to be not sent, and one from a file, deleted once read, is printed', async () => {
    await tree({ prompt: 'fix the login' });
    expect(said()).toContain('Your prompt was not sent: `dirigent send` does that.');
    const file = path.join(home, 'prompt.txt');
    fs.writeFileSync(file, 'fix the logout');
    await tree({ 'prompt-file': file });
    expect(fs.existsSync(file)).toBe(false);
    expect(errors.at(-1)).toBe('fix the logout');
    nothingStarted();
  });

  it('--setup-only starts nothing anyway: as before, with nothing said', async () => {
    await tree({ 'setup-only': true });
    expect(errors).toEqual([]);
    expect(process.exitCode ?? 0).toBe(0);
  });
});

describe('a message to a session in Chat', () => {
  it('dirigent send, child send and report: its agent has it, in its Chat; nothing was typed into a terminal', async () => {
    const inChat = 'sent: its agent has it now, in its Chat';
    await dashboard(() => ({ status: 200, body: { how: 'typed', sentAt: new Date().toISOString() } }));
    await run(sendCommand, { target: 'api', branch: 'feat/x', message: 'go on' });
    expect(errors.at(-1)).toBe(`api · feat/x: ${inChat}`);
    setSessionRunsIn('api', 'feat/x', null);
    await run(sendCommand, { target: 'api', branch: 'feat/x', message: 'go on' });
    expect(errors.at(-1)).toBe('api · feat/x: sent: typed into its terminal');

    // It and the session that started it, both in Chat.
    setSessionRunsIn('api', 'feat/x', 'chat');
    const boss = { ...session(), branch: 'main', paths: [repo] };
    saveHistory([boss, session()]);
    setCoordinator(sessionIdFor(boss), true);
    setParent(id, sessionIdFor(boss));
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(repo);
    await run(childCommand, { action: 'send', target: 'api', branch: 'feat/x', message: 'go on' });
    expect(out.at(-1)).toBe(`api · feat/x: ${inChat}`);
    cwd.mockReturnValue(wt);
    await run(reportCommand, { message: 'done' });
    expect(out.at(-1)).toBe(`Reported to api · main: ${inChat}`);
  });
});

describe('dirigent answer, on a session in Chat', () => {
  const QUESTIONS: SessionQuestion[] = [
    { question: 'Which checks?', multiSelect: true, options: [{ label: 'Unit' }, { label: 'Lint' }, { label: 'Browser' }] },
    { question: 'When?', multiSelect: false, options: [{ label: 'Now' }, { label: 'Later' }] },
  ];
  const asks = () => recordStatusEvent(id, { kind: 'notification', type: 'elicitation_dialog', message: 'asks', questions: QUESTIONS });
  const answered = () => dashboard(() => ({ status: 200, body: { ok: true } }));
  const answer = (...choose: string[]) => run(answerCommand, { target: 'api', branch: 'feat/x', choose });

  it('several options where the question takes them (--choose 1,3), and says in words what was answered', async () => {
    await answered();
    await asks();
    await answer();
    expect(out.join('\n')).toContain('several may be picked: `--choose 1,3`');
    expect(asked).toEqual([]); // showing it answers nothing
    await answer('1,3', 'after lunch');
    expect(asked).toEqual([
      { route: `POST /api/sessions/${id}/answer`, body: { answers: [{ picks: [1, 3] }, { text: 'after lunch' }], questions: QUESTIONS } },
    ]);
    expect(out.at(-1)).toBe('Answered: Which checks? → Unit, Browser; When? → after lunch');
  });

  it('several for a question that takes one: refused, nothing sent', async () => {
    await answered();
    await asks();
    await answer('1', '1,2');
    expect(said()).toContain('"When?" takes one option');
    expect(asked).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('one in its terminal is answered as before: an option each, several left to the terminal', async () => {
    setSessionRunsIn('api', 'feat/x', null);
    await answered();
    const single = [QUESTIONS[1]];
    await recordStatusEvent(id, { kind: 'notification', type: 'elicitation_dialog', message: 'asks', questions: single });
    await answer('2');
    expect(asked.map((a) => a.body)).toEqual([{ answers: [{ option: 2 }], questions: single }]);
    expect(out.at(-1)).toBe('Answered: When? → Later');
    await asks();
    await answer();
    expect(out.at(-1)).toContain('several may be picked: answer it in its terminal');
  });

  it('`dirigent child answer` takes them too, for a session its coordinator answers for', async () => {
    saveConfig({
      worktreesRoot: path.join(home, 'wt'),
      repos: { api: repo },
      groups: {},
      copyFiles: [],
      childPromptsToCoordinator: true,
    });
    const boss = { ...session(), branch: 'main', paths: [repo], runsIn: undefined, conversation: undefined };
    saveHistory([boss, session()]);
    const bossId = sessionIdFor(boss);
    setCoordinator(bossId, true);
    setParent(id, bossId);
    vi.spyOn(process, 'cwd').mockReturnValue(repo);
    await answered();
    await asks();
    await run(childCommand, { action: 'answer', target: 'api', branch: 'feat/x', choose: ['2,3', '1'] });
    expect(asked.map((a) => a.body)).toEqual([{ answers: [{ picks: [2, 3] }, { picks: [1] }], questions: QUESTIONS }]);
    expect(out.at(-1)).toBe('Answered: Which checks? → Lint, Browser; When? → Now');

    // And it is told so when the question comes: there is no terminal to answer it in.
    const transcript = path.join(home, 'c.jsonl');
    const ask = { type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: QUESTIONS } };
    fs.writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', message: { content: [ask] } })}\n`);
    const payload = { cwd: wt, transcript_path: transcript, notification_type: 'permission_prompt', message: 'waits' };
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify(payload))]) as never);
    await runHookEvent('status-notify');
    const told = asked.find((a) => a.route === `POST /api/sessions/${bossId}/send`)!.body as { text: string };
    expect(told.text).toContain('1. Which checks? (several may be picked: `--choose 1,3`)');
    expect(told.text).not.toContain('in its terminal');
  });
});
