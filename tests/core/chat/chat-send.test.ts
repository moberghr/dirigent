import { describe, expect, it, vi } from 'vitest';
import { whileArchiving } from '../../../src/core/archive/archiving.js';
import { chatRefusal, sendChatMessage, type ChatSendDeps } from '../../../src/core/chat/chat-send.js';
import { OLD_HOST_ACCOUNTS, OLD_HOST_CHAT, OTHER_FORM, type ChatTold } from '../../../src/core/pty/pty-pool.js';
import { SETTING_UP, StartRefusedError } from '../../../src/core/pty/start-refused.js';
import { stillUnsafeMessage } from '../../../src/core/sessions/legacy-unsafe.js';
import { MAX_PASTED_IMAGES } from '../../../src/core/sessions/pasted-images.js';
import { archivedRefusal, MAX_SEND_CHARS } from '../../../src/core/sessions/session-control.js';
import type { WorktreeSession } from '../../../src/core/sessions/session-types.js';

/** A message to a session in Chat: the policy (chat-send.ts), with its I/O faked. */

const UUID = '0b6f0c1e-7a4e-4c53-9d0f-2a1f6f0f9b11';
const OK: ChatTold = { ok: true };
const refused = (why: 'gone' | 'busy' | 'terminal' | 'picture' | 'old-host'): ChatTold => ({ ok: false, why });

const session = (over: Partial<WorktreeSession> = {}): WorktreeSession => ({
  target: 'api',
  branch: 'feat/x',
  isGroup: false,
  paths: ['/wt/api/feat-x'],
  createdAt: '2026-12-22T09:00:00Z',
  lastAccessedAt: '2026-12-22T09:00:00Z',
  runsIn: 'chat',
  ...over,
});

/** What a test sets of the session and its state; what is done to it (send, start, sleep) is the world's own. */
type State = Partial<Omit<ChatSendDeps, 'send' | 'start' | 'sleep'>>;

/** The host answers a send with `told`, one after the other and then the last again; an Error is thrown. */
function world(told: Array<ChatTold | Error> = [OK], over: State = {}) {
  const left = [...told];
  const answer = () => (left.length > 1 ? left.shift()! : left[0]!);
  const waited: number[] = [];
  const deps = {
    session: (id: string) => (id === 's' ? session() : null),
    canChat: () => true,
    runningOutside: () => false,
    picture: (id: string) => (id.startsWith('pic') ? `/kept/${id}.png` : null),
    send: vi.fn(async () => {
      const a = answer();
      if (a instanceof Error) throw a;
      return a;
    }),
    start: vi.fn(async () => {}),
    sleep: vi.fn(async (ms: number) => void waited.push(ms)),
    ...over,
  } satisfies ChatSendDeps;
  /** How often it reached the agent. */
  const arrived = async () =>
    (await Promise.all(deps.send.mock.results.map((r) => r.value as Promise<ChatTold>))).filter((t) => t.ok).length;
  return { deps, arrived, waitedMs: () => waited.reduce((a, b) => a + b, 0) };
}

describe('sending', () => {
  it('its agent runs: sent, once, nothing started', async () => {
    const { deps } = world();
    expect(await sendChatMessage('s', { text: 'Run the tests', id: UUID }, deps)).toEqual({ ok: true, how: 'sent' });
    expect(deps.send.mock.calls).toEqual([['s', { text: 'Run the tests', id: UUID }]]);
    expect(deps.start).not.toHaveBeenCalled();
  });

  it('the text goes on exactly as it was written: line breaks and spaces, first and last ones too', async () => {
    const { deps } = world();
    const text = '\n\n  if (x) {\r\n    y();\n  }  \n';
    await sendChatMessage('s', { text }, deps);
    expect(deps.send.mock.calls).toEqual([['s', { text }]]);
  });

  it('pictures go as the files dirigent web kept, in their order; one alone is a message', async () => {
    const { deps } = world();
    expect(await sendChatMessage('s', { text: '', images: ['pic-b', 'pic-a'] }, deps)).toEqual({ ok: true, how: 'sent' });
    expect(deps.send.mock.calls).toEqual([['s', { text: '', images: ['/kept/pic-b.png', '/kept/pic-a.png'] }]]);
  });

  it('none runs: started, then sent; the message reaches it once', async () => {
    const w = world([refused('gone'), OK]);
    expect(await sendChatMessage('s', { text: 'Go on' }, w.deps)).toEqual({ ok: true, how: 'started' });
    expect(w.deps.start.mock.calls).toEqual([['s']]);
    expect(await w.arrived()).toBe(1);
    // The first send, the start, the second send.
    expect(w.deps.start.mock.invocationCallOrder[0]).toBeGreaterThan(w.deps.send.mock.invocationCallOrder[0]);
    expect(w.deps.start.mock.invocationCallOrder[0]).toBeLessThan(w.deps.send.mock.invocationCallOrder[1]);
  });

  it('busy (being restarted, just ending): sent again after a moment, nothing started', async () => {
    const w = world([refused('busy'), refused('busy'), OK]);
    expect(await sendChatMessage('s', { text: 'x' }, w.deps)).toEqual({ ok: true, how: 'sent' });
    expect(w.deps.start).not.toHaveBeenCalled();
    expect(w.deps.sleep).toHaveBeenCalledTimes(2);
    expect(await w.arrived()).toBe(1);
  });

  it('busy, and then it is gone: started', async () => {
    const w = world([refused('busy'), refused('gone'), OK]);
    expect(await sendChatMessage('s', { text: 'x' }, w.deps)).toEqual({ ok: true, how: 'started' });
    expect(w.deps.start).toHaveBeenCalledTimes(1);
  });

  it('busy for good: as long as a restart may take, then it says to try again', async () => {
    const w = world([refused('busy')]);
    expect(await sendChatMessage('s', { text: 'x' }, w.deps)).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining('try again in a moment'),
    });
    // The host lists what the old one started (up to 20 s), then gives it 3 s to end.
    expect(w.waitedMs()).toBeGreaterThanOrEqual(23_000);
    // The page says after 30 s that nothing is known of it (UNKNOWN_AFTER_MS, state/chat.ts).
    expect(w.waitedMs()).toBeLessThan(30_000);
    expect(w.deps.start).not.toHaveBeenCalled();
  });

  it('after a start the new process may take a moment: waited for, never started a second time', async () => {
    const w = world([refused('gone'), refused('busy'), refused('gone'), OK]);
    expect(await sendChatMessage('s', { text: 'x' }, w.deps)).toEqual({ ok: true, how: 'started' });
    expect(w.deps.start).toHaveBeenCalledTimes(1);
    expect(await w.arrived()).toBe(1);
  });

  it('an agent that ends right after its start: bounded, started once, and said', async () => {
    const w = world([refused('gone')]);
    expect(await sendChatMessage('s', { text: 'x' }, w.deps)).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining('started and ended again'),
    });
    expect(w.deps.start).toHaveBeenCalledTimes(1);
    expect(w.waitedMs()).toBeLessThanOrEqual(10_000);
  });

  it('a send that fails on the way may have arrived: never sent again, nothing started, and you are told to look', async () => {
    const w = world([new Error('socket hang up'), OK]);
    const r = await sendChatMessage('s', { text: 'x' }, w.deps);
    expect(r).toMatchObject({ ok: false, status: 502, error: expect.stringContaining('may have arrived') });
    expect(r).toMatchObject({ error: expect.stringContaining('socket hang up') });
    expect(w.deps.send).toHaveBeenCalledTimes(1);
    expect(w.deps.start).not.toHaveBeenCalled();
    // After a start as well.
    const after = world([refused('gone'), new Error('timed out'), OK]);
    expect(await sendChatMessage('s', { text: 'x' }, after.deps)).toMatchObject({ ok: false, status: 502 });
    expect(after.deps.send).toHaveBeenCalledTimes(2);
  });
});

describe('a start that fails gives its own words', () => {
  const startFails = async (err: Error) => {
    const { deps } = world([refused('gone'), OK]);
    deps.start.mockRejectedValue(err);
    const r = await sendChatMessage('s', { text: 'x' }, deps);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.start).toHaveBeenCalledTimes(1);
    return r;
  };

  it('a final refusal (folder gone or not trusted, an old Claude Code, an old host): 409', async () => {
    expect(await startFails(new StartRefusedError(OLD_HOST_CHAT))).toEqual({ ok: false, status: 409, error: OLD_HOST_CHAT });
  });

  it('setting up, or a host from before accounts: 409 too, though the pool marks neither', async () => {
    expect(await startFails(new Error(SETTING_UP))).toEqual({ ok: false, status: 409, error: SETTING_UP });
    expect(await startFails(new Error(OLD_HOST_ACCOUNTS))).toEqual({ ok: false, status: 409, error: OLD_HOST_ACCOUNTS });
  });

  it('archived, or being archived, while it was started: 409', async () => {
    const archived = 'This session is archived. Restore it to continue the conversation.';
    let s = session();
    const { deps } = world([refused('gone')], { session: () => s });
    deps.start.mockImplementation(async () => {
      s = session({ archivedAt: '2026-12-22T10:00:00Z' });
      throw new Error(archived);
    });
    expect(await sendChatMessage('s', { text: 'x' }, deps)).toEqual({ ok: false, status: 409, error: archived });

    const archiving = new Error('This session is being archived.');
    expect(await whileArchiving('s', () => startFails(archiving))).toEqual({ ok: false, status: 409, error: archiving.message });
  });

  it('anything else is a failure: 502', async () => {
    expect(await startFails(new Error('spawn claude ENOENT'))).toEqual({ ok: false, status: 502, error: 'spawn claude ENOENT' });
  });
});

describe('refused, nothing sent and nothing started', () => {
  const refusal = async (body: unknown, over: State = {}, id = 's') => {
    const { deps } = world([OK], over);
    const r = await sendChatMessage(id, body, deps);
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.start).not.toHaveBeenCalled();
    if (r.ok) throw new Error('it was sent');
    return r;
  };
  const one = (over: Partial<WorktreeSession>) => ({ session: () => session(over) });

  it('an unknown session: 404', async () => {
    expect(await refusal({ text: 'x' }, {}, 'nobody')).toEqual({ ok: false, status: 404, error: 'unknown session' });
  });

  it('empty: neither a picture nor more than white space', async () => {
    for (const body of [{ text: '' }, { text: ' \n\t ' }, { text: ' ', images: [] }])
      expect(await refusal(body)).toEqual({ ok: false, status: 400, error: 'the message is empty' });
  });

  it('too long, counted as written; the longest one goes', async () => {
    expect(await refusal({ text: 'x'.repeat(MAX_SEND_CHARS) + '\n' })).toMatchObject({
      status: 400,
      error: expect.stringContaining(`over ${MAX_SEND_CHARS} characters`),
    });
    expect(await sendChatMessage('s', { text: 'x'.repeat(MAX_SEND_CHARS) }, world().deps)).toMatchObject({ ok: true });
  });

  it('a picture that is gone: paste it again', async () => {
    expect(await refusal({ text: 'look', images: ['pic-a', 'swept'] })).toMatchObject({
      status: 400,
      error: expect.stringContaining('paste it again'),
    });
  });

  it('a body of another shape', async () => {
    const bodies = [null, undefined, 'hello', [], {}, { text: 5 }];
    for (const body of bodies) expect(await refusal(body)).toEqual({ ok: false, status: 400, error: 'text is required' });
    for (const id of ['1', '../x', 7, null]) expect(await refusal({ text: 'x', id })).toMatchObject({ status: 400 });
    for (const images of ['pic-a', [1], null]) expect(await refusal({ text: 'x', images })).toMatchObject({ status: 400 });
    const many = Array.from({ length: MAX_PASTED_IMAGES + 1 }, (_, i) => `pic-${i}`);
    expect(await refusal({ text: 'x', images: many })).toMatchObject({
      status: 400,
      error: expect.stringContaining(`at most ${MAX_PASTED_IMAGES} pictures`),
    });
  });

  it('an agent that can’t run without a terminal', async () => {
    expect(await refusal({ text: 'x' }, { canChat: () => false })).toMatchObject({
      status: 409,
      error: expect.stringContaining("can't run without a terminal"),
    });
  });

  it('a session in Terminal: says how to switch', async () => {
    expect(await refusal({ text: 'x' }, one({ runsIn: undefined }))).toMatchObject({
      status: 409,
      error: expect.stringContaining('switch it to Chat'),
    });
  });

  it('an archived one: how to bring it back', async () => {
    const archived = session({ archivedAt: '2026-12-22T10:00:00Z' });
    expect(await refusal({ text: 'x' }, { session: () => archived })).toEqual({
      ok: false,
      status: 409,
      error: archivedRefusal(archived),
    });
  });

  it('an agent still running as started --unsafe before the retirement (remove next release)', async () => {
    expect(await refusal({ text: 'x' }, { stillUnsafe: () => 'old-host' })).toEqual({
      ok: false,
      status: 409,
      error: stillUnsafeMessage('old-host'),
    });
  });
});

describe('its agent runs outside Dirigent', () => {
  const outside = { runningOutside: () => true };

  it('and the host says it runs none: says where, and never starts a second one', async () => {
    const w = world([refused('gone'), OK], outside);
    expect(await sendChatMessage('s', { text: 'x' }, w.deps)).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining('open in another terminal, outside Dirigent'),
    });
    expect(w.deps.start).not.toHaveBeenCalled();
    expect(await w.arrived()).toBe(0);
  });

  it('one in the host gets it, whatever dirigent web takes for outside: after a list the host did not answer, that is the host’s own', async () => {
    expect(await sendChatMessage('s', { text: 'x' }, world([OK], outside).deps)).toEqual({ ok: true, how: 'sent' });
    expect(await sendChatMessage('s', { text: 'x' }, world([refused('busy'), OK], outside).deps)).toEqual({ ok: true, how: 'sent' });
  });
});

describe('the session changed while it waited', () => {
  it('switched to Terminal: not started there for a message to its Chat', async () => {
    let s = session();
    const { deps } = world([refused('busy'), refused('gone')], { session: () => s });
    deps.sleep.mockImplementation(async () => void (s = session({ runsIn: undefined })));
    expect(await sendChatMessage('s', { text: 'x' }, deps)).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining('in Terminal'),
    });
    expect(deps.start).not.toHaveBeenCalled();
  });

  it('switched to Terminal while its agent was started, which then runs there: said so, and not to stop it', async () => {
    let s = session();
    // The host starts it as what the session is by then; or it is still busy, or has none again, after all that was waited.
    for (const then of ['terminal', 'busy', 'gone'] as const) {
      s = session();
      const { deps } = world([refused('gone'), refused(then)], { session: () => s });
      deps.start.mockImplementation(async () => void (s = session({ runsIn: undefined })));
      const r = await sendChatMessage('s', { text: 'x' }, deps);
      expect(r, then).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('this session is in Terminal') });
      expect(deps.start).toHaveBeenCalledTimes(1);
    }
  });

  it('removed: 404', async () => {
    let s: WorktreeSession | null = session();
    const { deps } = world([refused('busy'), refused('gone')], { session: () => s });
    deps.sleep.mockImplementation(async () => void (s = null));
    expect(await sendChatMessage('s', { text: 'x' }, deps)).toMatchObject({ ok: false, status: 404 });
    expect(deps.start).not.toHaveBeenCalled();
  });
});

describe("the host's refusals", () => {
  it('one that waiting does not change is said at once', async () => {
    for (const why of ['terminal', 'picture', 'old-host'] as const) {
      const w = world([refused(why), OK]);
      expect(await sendChatMessage('s', { text: 'x' }, w.deps)).toEqual({ ok: false, ...chatRefusal(why, 'Claude Code') });
      expect(w.deps.send).toHaveBeenCalledTimes(1);
      expect(w.deps.start).not.toHaveBeenCalled();
    }
  });

  it('each in words, with what to do', () => {
    expect(chatRefusal('gone', 'Claude Code')).toEqual({
      status: 409,
      error: "Claude Code isn't running in this session: a message starts it",
    });
    expect(chatRefusal('busy', 'Claude Code')).toMatchObject({ status: 409, error: expect.stringContaining('try again in a moment') });
    expect(chatRefusal('terminal', 'Claude Code')).toEqual({ status: 409, error: OTHER_FORM.terminal });
    expect(chatRefusal('old-host', 'Claude Code')).toEqual({ status: 409, error: OLD_HOST_CHAT });
    expect(chatRefusal('no-ask', 'Claude Code')).toMatchObject({
      status: 409,
      error: expect.stringContaining("doesn't ask that any more"),
    });
    expect(chatRefusal('picture', 'Claude Code')).toMatchObject({ status: 400, error: expect.stringContaining('paste it again') });
    expect(chatRefusal('bad-answer', 'Claude Code')).toMatchObject({ status: 400, error: expect.stringContaining('answer') });
  });
});
