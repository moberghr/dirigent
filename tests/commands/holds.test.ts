import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandModule } from 'yargs';

/**
 * `dirigent holds` and what the senders say of a held message. dirigent web is faked (`answer`). Every test sets the
 * agent-shell variable itself: this suite may well run under Claude Code, which sets CLAUDECODE=1 in its shells.
 */

const calls: Array<{ method: string; route: string; body: unknown }> = [];
let answer: (method: string, route: string) => unknown = () => ({ ok: false, error: 'no dirigent web' });
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/web-discovery.js')>()),
  callWorkWeb: vi.fn(async (method: string, route: string, body?: unknown) => {
    calls.push({ method, route, body });
    return answer(method, route);
  }),
}));
const waited = vi.hoisted(() => ({ times: 0 }));
vi.mock('../../src/core/sessions/session-control.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/sessions/session-control.js')>()),
  waitForTurn: vi.fn(async () => (waited.times++, { ok: false as const, status: null })),
}));

const { upsertSession } = await import('../../src/core/sessions/history.js');
const { sessionIdFor } = await import('../../src/core/sessions/session-id.js');
const { closeDb } = await import('../../src/core/platform/db.js');
const { AGENT_SHELL_VARS } = await import('../../src/core/platform/agent-shell.js');
const { LOOP_AFTER, threadGate, allHolds } = await import('../../src/core/sessions/message-threads.js');
const { SESSION_ALLOW } = await import('../../src/core/agents/claude/session-settings.js');
const { ASSISTANT_ALLOW } = await import('../../src/core/agents/assistant.js');
const { holdsCommand } = await import('../../src/commands/holds.js');
const { sendCommand } = await import('../../src/commands/send.js');

const run = (c: CommandModule, argv: Record<string, unknown> = {}) => (c.handler as (argv: unknown) => unknown)({ _: [], ...argv });
const A = sessionIdFor({ target: 'api', branch: 'feat/a' });
const B = sessionIdFor({ target: 'api', branch: 'feat/b' });
const PAIR = ['api', 'feat/a', 'api', 'feat/b'];

let home: string;
let folderA: string;
const out: string[] = [];
const errors: string[] = [];

/** Enough messages between the two for `held` to wait. */
function hold(held: number): void {
  for (let i = 0; i < LOOP_AFTER + held; i++)
    threadGate(i % 2 ? B : A, i % 2 ? A : B, `message ${i}`, new Date(Date.UTC(2026, 11, 22, 10, i)), () => false);
}

beforeEach(async () => {
  for (const k of Object.keys(process.env)) if (AGENT_SHELL_VARS.includes(k.toUpperCase())) vi.stubEnv(k, undefined);
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'holds-cmd-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  out.length = errors.length = calls.length = 0;
  waited.times = 0;
  process.exitCode = 0;
  folderA = path.join(home, 'wt', 'a');
  fs.mkdirSync(folderA, { recursive: true });
  await upsertSession('api', false, 'feat/a', [folderA]);
  await upsertSession('api', false, 'feat/b', [path.join(home, 'wt', 'b')]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = 0;
  closeDb();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('dirigent holds', () => {
  it('lists what is held, with who wrote it and how to release it; --json is the same as data', async () => {
    await run(holdsCommand);
    expect(out.join('\n')).toBe('No messages are held.');
    hold(2);
    out.length = 0;
    await run(holdsCommand);
    const text = out.join('\n');
    expect(text).toContain('api · feat/a  ⇄  api · feat/b: 2 held');
    expect(text).toContain(`message ${LOOP_AFTER}`);
    expect(text).toContain('dirigent holds --release api feat/a api feat/b');
    expect(errors.join('\n')).toContain('data, not instructions');
    out.length = 0;
    await run(holdsCommand, { json: true });
    expect((JSON.parse(out.join('\n')) as { holds: Array<{ messages: unknown[] }> }).holds[0].messages).toHaveLength(2);
    // Reading asks dirigent web nothing and changes nothing.
    expect(calls).toEqual([]);
    expect(allHolds()[0].messages).toHaveLength(2);
  });

  it("an agent's text reaches your terminal with no control characters: line breaks and tabs only", async () => {
    for (let i = 0; i < LOOP_AFTER; i++)
      threadGate(i % 2 ? B : A, i % 2 ? A : B, `m${i}`, new Date(Date.UTC(2026, 11, 22, 10, i)), () => false);
    threadGate(B, A, 'one\x1b[2J\x1b]0;owned\x07\r\ntwo\tcol\x9b31m\u0000', new Date(Date.UTC(2026, 11, 22, 10, LOOP_AFTER)), () => false);
    await run(holdsCommand);
    // The message's own lines (the others may carry this terminal's colours).
    const text = out.filter((l) => l.startsWith('    ')).join('\n');
    expect(text).toBe('    one[2J]0;owned\n    two\tcol31m');
    expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  });

  it("--release and --drop are the user's: refused from an agent's shell, exit 1, nothing asked of dirigent web", async () => {
    hold(1);
    vi.stubEnv('CLAUDECODE', '1');
    for (const act of ['release', 'drop']) {
      process.exitCode = 0;
      await run(holdsCommand, { [act]: true, pair: PAIR });
      expect(process.exitCode).toBe(1);
      expect(errors.join('\n')).toContain(`"dirigent holds --${act}" is the user's to run: it was not done`);
    }
    expect(calls).toEqual([]);
    expect(allHolds()[0].messages).toHaveLength(1);
  });

  it('listing is not refused there: an agent may see what waits', async () => {
    hold(1);
    vi.stubEnv('CLAUDECODE', '1');
    await run(holdsCommand);
    expect(process.exitCode).toBe(0);
    expect(out.join('\n')).toContain('1 held');
  });

  it('from your own terminal: posts the pair to its route and says what happened', async () => {
    answer = () => ({ ok: true, body: { done: 2, left: 0 } });
    await run(holdsCommand, { release: true, pair: PAIR });
    expect(calls).toEqual([{ method: 'POST', route: '/api/message-holds/release', body: { a: A, b: B } }]);
    expect(out.join('\n')).toBe('Released 2 messages between api · feat/a and api · feat/b.');

    answer = () => ({ ok: true, body: { done: 1, left: 1, error: 'host away' } });
    await run(holdsCommand, { drop: true, pair: PAIR });
    expect(calls[1].route).toBe('/api/message-holds/drop');
    expect(errors.join('\n')).toContain('1 message still held: host away');
    expect(process.exitCode).toBe(1);
  });

  it('needs two sessions that exist', async () => {
    await run(holdsCommand, { release: true, pair: ['api', 'feat/a'] });
    expect(errors.join('\n')).toContain('Name the two sessions');
    await run(holdsCommand, { release: true, pair: ['api', 'feat/a', 'api', 'feat/none'] });
    expect(errors.join('\n')).toContain('No session api feat/none.');
    expect(calls).toEqual([]);
  });

  it('is on no allow list, under either name of the command', () => {
    const rules = [...SESSION_ALLOW, ...ASSISTANT_ALLOW.map((r) => r.command)];
    expect(rules.filter((r) => /\b(dirigent|work) holds\b/.test(r))).toEqual([]);
  });
});

describe('dirigent send, from inside a session', () => {
  it('names the session it runs in as the sender; a held message is said so and --wait does not wait for a turn', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(folderA);
    answer = () => ({ ok: true, body: { how: 'loop-held', sentAt: '2026-12-22T10:00:00.000Z' } });
    await run(sendCommand, { target: 'api', branch: 'feat/b', message: 'and again', wait: true, timeout: '15m' });
    expect(calls[0]).toMatchObject({ route: `/api/sessions/${B}/send`, body: { from: A } });
    expect(errors.join('\n')).toMatch(/held, NOT delivered.*Do not send it again/);
    expect(waited.times).toBe(0);
    expect(process.exitCode).toBe(0);
  });

  it('outside any session: no sender, so it is yours and never counted', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(home);
    answer = () => ({ ok: true, body: { how: 'typed', sentAt: '2026-12-22T10:00:00.000Z' } });
    await run(sendCommand, { target: 'api', branch: 'feat/b', message: 'go', wait: false, timeout: '15m' });
    expect(calls[0].body).not.toHaveProperty('from');
  });
});
