import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

// The running agents and the host's pids, for the legacy --unsafe closure (legacy-unsafe-io.ts; remove next release).
const live = vi.hoisted(() => ({ agents: [] as Array<{ pid: number; cwd: string }>, hostPids: new Set<number>() }));
vi.mock('../../../src/core/agents/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/agents/index.js')>()),
  liveAgents: () =>
    live.agents.map((a) => ({ ...a, conversationId: 'c', busy: false, state: 'idle', stateAt: null, waitingFor: null, startedAt: null })),
}));
vi.mock('../../../src/core/pty/pty-pool.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/pty/pty-pool.js')>()),
  ptyPids: () => live.hostPids,
}));
import { mountSessionControlRoutes, type ControlDeps } from '../../../src/server/routes/session-control-routes.js';
import { saveHistory, type WorktreeSession } from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import { dbPtySessions } from '../../../src/core/pty/pty-sessions-file.js';
import { stillUnsafeMessage } from '../../../src/core/sessions/legacy-unsafe.js';
import { LOOP_AFTER } from '../../../src/core/sessions/message-threads.js';
import { purgeSessionRows, withDb } from '../../../src/core/platform/db.js';
import type { MessageHoldsWire, SendWire } from '../../../src/core/api-types.js';

/** POST …/send, …/agent/start, …/agent/stop and GET …/screen, with the PTY host and comment route faked. */

const s: WorktreeSession = { target: 'api', branch: 'feat/x', isGroup: false, paths: ['/wt/x'], createdAt: 'x', lastAccessedAt: 'x' };
const id = sessionIdFor(s);
const REPLY = '## Done\n\nThe build passes.';

function app(over: Partial<ControlDeps> = {}) {
  const events: string[] = [];
  const deps: Partial<ControlDeps> = {
    post: vi.fn(async () => ({ delivery: null })),
    hostRuns: () => false,
    runningOutside: () => false,
    start: vi.fn(async () => true),
    resume: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
    screen: vi.fn(async () => '❯ Done.'),
    lastReply: () => ({ text: REPLY }),
    state: () => 'idle',
    archived: () => null,
    ...over,
  };
  const a = new Hono();
  mountSessionControlRoutes(a, { broadcast: (e) => events.push(e), deps });
  return { a, deps, events };
}
const post = (a: Hono, url: string, body: unknown = {}) =>
  a.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('POST /api/sessions/:id/send', () => {
  it('queues the message, says how it went, and tells the dashboard', async () => {
    saveHistory([s]);
    const { a, deps, events } = app({ hostRuns: () => true, post: vi.fn(async () => ({ delivery: 'typed' as const })) });
    const res = await post(a, `/api/sessions/${id}/send`, { text: 'Run the tests' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ how: 'typed', sentAt: expect.any(String) });
    expect(deps.post).toHaveBeenCalledWith(id, 'Run the tests');
    expect(events).toContain('sessions-changed');
  });

  it("refuses an agent an older host still runs as started --unsafe (its restore entry), until a current host's entry says otherwise (remove next release)", async () => {
    saveHistory([s]);
    const tool = { cmd: 'claude', flags: [], resumeFlag: '--continue' };
    dbPtySessions.write({ [id]: { cwd: '/wt/x', tool, startedAt: 'x', ...{ unsafe: true } } as never });
    const { a, deps } = app({ hostRuns: () => true });
    const res = await post(a, `/api/sessions/${id}/send`, { text: 'Run the tests' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: stillUnsafeMessage('old-host') });
    expect(deps.post).not.toHaveBeenCalled();
    dbPtySessions.write({ [id]: { cwd: '/wt/x', tool, startedAt: 'y' } as never }); // restarted by a current host
    expect((await post(a, `/api/sessions/${id}/send`, { text: 'Run the tests' })).status).toBe(200);
    dbPtySessions.write({});
  });

  it('refuses while a direct launch from before still runs outside the host, a current host entry beside it or not (remove next release)', async () => {
    saveHistory([{ ...s, launchedUnsafe: true }]);
    const tool = { cmd: 'claude', flags: [], resumeFlag: '--continue' };
    dbPtySessions.write({ [id]: { cwd: '/wt/x', tool, startedAt: 'y' } as never });
    live.agents = [
      { pid: 100, cwd: '/wt/x' },
      { pid: 200, cwd: '/wt/x' },
    ];
    live.hostPids = new Set([200]);
    try {
      const { a, deps } = app({ hostRuns: () => true });
      const res = await post(a, `/api/sessions/${id}/send`, { text: 'Run the tests' });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: stillUnsafeMessage('outside') });
      expect(deps.post).not.toHaveBeenCalled();
      live.agents = [{ pid: 200, cwd: '/wt/x' }]; // the old one was quit
      expect((await post(a, `/api/sessions/${id}/send`, { text: 'Run the tests' })).status).toBe(200);
    } finally {
      live.agents = [];
      live.hostPids = new Set();
      dbPtySessions.write({});
    }
  });

  it('refusals keep their reason; an unknown session is 404; a failed queue is 502', async () => {
    saveHistory([s]);
    expect((await post(app().a, '/api/sessions/nope/send', { text: 'x' })).status).toBe(404);
    expect((await post(app().a, `/api/sessions/${id}/send`, {})).status).toBe(400);
    // A `force` from an older `dirigent send` is taken and changes nothing.
    expect((await post(app().a, `/api/sessions/${id}/send`, { text: 'x', force: true })).status).toBe(200);
    const broken = await post(
      app({
        post: async () => {
          throw new Error('queueing the message failed (500)');
        },
      }).a,
      `/api/sessions/${id}/send`,
      { text: 'x' },
    );
    expect(broken.status).toBe(502);
  });
});

describe('POST /api/sessions/:id/agent/start | stop', () => {
  it('start: resumes it; already running says so; archived and unknown are refused', async () => {
    saveHistory([s]);
    const { a, deps } = app();
    expect(await (await post(a, `/api/sessions/${id}/agent/start`)).json()).toEqual({ how: 'started' });
    expect(deps.resume).toHaveBeenCalledWith(id);
    expect(await (await post(app({ hostRuns: () => true }).a, `/api/sessions/${id}/agent/start`)).json()).toEqual({ how: 'running' });
    expect((await post(app({ resume: async () => false }).a, `/api/sessions/${id}/agent/start`)).status).toBe(502);
    expect((await post(a, '/api/sessions/nope/agent/start')).status).toBe(404);
    saveHistory([{ ...s, archivedAt: '2026-10-01T00:00:00Z' }]);
    const refused = await post(a, `/api/sessions/${id}/agent/start`);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain('`dirigent start api feat/x`');
  });

  it('start: never a second Claude on a conversation running outside work, unless forced', async () => {
    saveHistory([s]);
    const outside = app({ runningOutside: () => true });
    const res = await post(outside.a, `/api/sessions/${id}/agent/start`);
    expect(res.status).toBe(409);
    expect(outside.deps.resume).not.toHaveBeenCalled();
    expect(await (await post(outside.a, `/api/sessions/${id}/agent/start`, { force: true })).json()).toEqual({ how: 'started' });
  });

  it('stop: stops a host Claude; nothing running says so; one outside work is stopped there', async () => {
    saveHistory([s]);
    const running = app({ hostRuns: () => true });
    expect(await (await post(running.a, `/api/sessions/${id}/agent/stop`)).json()).toEqual({ how: 'stopped' });
    expect(running.deps.stop).toHaveBeenCalledWith(id);
    expect(await (await post(app().a, `/api/sessions/${id}/agent/stop`)).json()).toEqual({ how: 'not-running' });
    expect((await post(app({ runningOutside: () => true }).a, `/api/sessions/${id}/agent/stop`)).status).toBe(409);
  });
});

describe('GET /api/sessions/:id/screen', () => {
  it('the terminal as text when the host runs it; null otherwise — and it never starts one', async () => {
    saveHistory([s]);
    expect(await (await app({ hostRuns: () => true }).a.request(`/api/sessions/${id}/screen`)).json()).toEqual({ text: '❯ Done.' });
    const idle = app();
    expect(await (await idle.a.request(`/api/sessions/${id}/screen`)).json()).toEqual({ text: null });
    expect(idle.deps.screen).not.toHaveBeenCalled();
    expect(idle.deps.resume).not.toHaveBeenCalled();
    expect((await idle.a.request('/api/sessions/nope/screen')).status).toBe(404);
  });
});

describe('GET /api/sessions/:id/last-reply', () => {
  it("its agent's newest message as written; none yet is null; an agent work can't read is 409; unknown 404", async () => {
    saveHistory([s]);
    expect(await (await app().a.request(`/api/sessions/${id}/last-reply`)).json()).toEqual({ text: REPLY });
    expect(await (await app({ lastReply: () => ({ text: null }) }).a.request(`/api/sessions/${id}/last-reply`)).json()).toEqual({
      text: null,
    });
    const cant = await app({ lastReply: () => ({ error: "work can't read opencode's conversations yet" }) }).a.request(
      `/api/sessions/${id}/last-reply`,
    );
    expect(cant.status).toBe(409);
    expect((await app().a.request('/api/sessions/nope/last-reply')).status).toBe(404);
  });
});

describe('POST /api/sessions/:id/background/stop', () => {
  it('stops its agent’s background commands, says which, and tells the dashboard', async () => {
    saveHistory([s]);
    const stopBackground = vi.fn(async () => ({ stopped: [{ pid: 30, what: 'dotnet run' }] }));
    const { a, events } = app({ stopBackground });
    const res = await post(a, `/api/sessions/${id}/background/stop`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stopped: [{ pid: 30, what: 'dotnet run' }] });
    expect(stopBackground).toHaveBeenCalledWith(id);
    expect(events).toContain('sessions-changed');
  });

  it('mid-turn: refused with why (409); an unknown session: 404', async () => {
    saveHistory([s]);
    const { a } = app({ stopBackground: vi.fn(async () => ({ error: 'its agent is in the middle of a turn' })) });
    const res = await post(a, `/api/sessions/${id}/background/stop`);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'its agent is in the middle of a turn' });
    expect((await post(a, '/api/sessions/nope/background/stop')).status).toBe(404);
  });

  it('is a POST: a GET from another page can’t stop anything', async () => {
    saveHistory([s]);
    const stopBackground = vi.fn();
    const { a } = app({ stopBackground });
    expect((await a.request(`/api/sessions/${id}/background/stop`)).status).toBe(404);
    expect(stopBackground).not.toHaveBeenCalled();
  });
});

describe("messages between two sessions' agents (message-threads.ts)", () => {
  const other: WorktreeSession = { ...s, branch: 'feat/y', paths: ['/wt/y'] };
  const otherId = sessionIdFor(other);
  const clear = () => withDb((d) => [id, otherId].forEach((x) => purgeSessionRows(d, x)));
  /** `n` messages back and forth through the route, each a new text. How each went. */
  async function volley(a: Hono, n: number, from = 0) {
    const hows: string[] = [];
    for (let i = from; i < from + n; i++) {
      const [to, sender] = i % 2 ? [id, otherId] : [otherId, id];
      const res = await post(a, `/api/sessions/${to}/send`, { text: `message ${i}`, from: sender });
      hows.push(res.ok ? ((await res.json()) as { how: string }).how : String(res.status));
    }
    return hows;
  }

  it(`holds the one after ${LOOP_AFTER}: said so, nothing queued, both rows and the strip told, one notification`, async () => {
    saveHistory([s, other]);
    clear();
    const notify = vi.fn();
    const events: string[] = [];
    const deps = {
      post: vi.fn(async () => ({ delivery: 'typed' as const })),
      hostRuns: () => true,
      archived: () => null,
      state: () => 'idle' as const,
    };
    const a = new Hono();
    mountSessionControlRoutes(a, { broadcast: (e) => events.push(e), deps, notify });
    expect(await volley(a, LOOP_AFTER + 2)).toEqual([...Array<string>(LOOP_AFTER).fill('typed'), 'loop-held', 'loop-held']);
    expect(deps.post).toHaveBeenCalledTimes(LOOP_AFTER);
    expect(events).toContain('message-holds-changed');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatchObject({ kind: 'held' });

    const holds = (await (await a.request('/api/message-holds')).json()) as MessageHoldsWire;
    expect(holds.holds).toHaveLength(1);
    expect(holds.holds[0].messages.map((m) => m.text)).toEqual([`message ${LOOP_AFTER}`, `message ${LOOP_AFTER + 1}`]);
    expect(holds.labels).toEqual({ [id]: 'feat/x', [otherId]: 'feat/y' });
  });

  it('yours (no sender), an unknown sender, or the session itself as sender is never counted', async () => {
    saveHistory([s, other]);
    clear();
    const { a, deps } = app({ hostRuns: () => true, post: vi.fn(async () => ({ delivery: 'typed' as const })) });
    for (let i = 0; i < LOOP_AFTER + 3; i++) {
      const body = [{}, { from: 'nobody' }, { from: otherId }][i % 3];
      expect((await post(a, `/api/sessions/${otherId}/send`, { text: `m${i}`, ...body })).status).toBe(200);
    }
    expect(deps.post).toHaveBeenCalledTimes(LOOP_AFTER + 3);
    expect(((await (await a.request('/api/message-holds')).json()) as MessageHoldsWire).holds).toEqual([]);
  });

  it('release hands them over in order as yours, and the pair goes on; what cannot be sent stays held', async () => {
    saveHistory([s, other]);
    clear();
    const sent: Array<[string, string]> = [];
    let failing = false;
    const { a, events } = app({
      hostRuns: () => true,
      post: vi.fn(async (to: string, body: string) => {
        if (failing && to === otherId) throw new Error('host away');
        sent.push([to, body]);
        return { delivery: 'typed' as const };
      }),
    });
    await volley(a, LOOP_AFTER + 3);
    sent.length = 0;
    failing = true;
    // The one it can't send stays; the other session's still go, in their order.
    const half = await post(a, '/api/message-holds/release', { a: otherId, b: id });
    expect(await half.json()).toEqual({ done: 2, left: 1, error: 'feat/y: host away' });
    expect(sent).toEqual([
      [id, `message ${LOOP_AFTER}`],
      [id, `message ${LOOP_AFTER + 2}`],
    ]);
    // Still held: a message now waits behind it.
    expect(await volley(a, 1, LOOP_AFTER + 3)).toEqual(['loop-held']);
    failing = false;
    expect(await (await post(a, '/api/message-holds/release', { a: id, b: otherId })).json()).toEqual({ done: 2, left: 0 });
    expect(sent.slice(2)).toEqual([
      [otherId, `message ${LOOP_AFTER + 1}`],
      [otherId, `message ${LOOP_AFTER + 3}`],
    ]);
    expect(events.filter((e) => e === 'message-holds-changed').length).toBeGreaterThanOrEqual(3);
    // The count started again.
    expect(await volley(a, 1, LOOP_AFTER + 4)).toEqual(['typed']);
  });

  it('a released message whose agent could not be started is in its queue: handed over once, never twice, and said', async () => {
    saveHistory([s, other]);
    clear();
    let hostUp = true;
    const posted: string[] = [];
    const { a } = app({
      hostRuns: () => hostUp,
      start: vi.fn(async () => false),
      post: vi.fn(async (_to: string, body: string) => (posted.push(body), { delivery: hostUp ? ('typed' as const) : null })),
    });
    await volley(a, LOOP_AFTER + 1);
    posted.length = 0;
    hostUp = false;
    const res = await (await post(a, '/api/message-holds/release', { a: id, b: otherId })).json();
    expect(res).toMatchObject({ done: 1, left: 0, error: expect.stringContaining('could not be started') });
    expect(await (await post(a, '/api/message-holds/release', { a: id, b: otherId })).json()).toEqual({ done: 0, left: 0 });
    expect(posted).toEqual([`message ${LOOP_AFTER}`]);
  });

  it('a send that fails is not counted and its retry is sent; the same text again right after one that went is said, not sent', async () => {
    saveHistory([s, other]);
    clear();
    let failing = true;
    const { a, deps } = app({
      hostRuns: () => true,
      post: vi.fn(async () => {
        if (failing) throw new Error('host away');
        return { delivery: 'typed' as const };
      }),
    });
    expect((await post(a, `/api/sessions/${otherId}/send`, { text: 'ping', from: id })).status).toBe(502);
    failing = false;
    const retry = (await (await post(a, `/api/sessions/${otherId}/send`, { text: 'ping', from: id })).json()) as SendWire;
    expect(retry).toMatchObject({ how: 'typed' });
    expect(retry.repeat).toBeUndefined();
    const again = (await (await post(a, `/api/sessions/${otherId}/send`, { text: 'ping', from: id })).json()) as SendWire;
    expect(again).toEqual({ how: 'typed', sentAt: retry.sentAt, repeat: true });
    expect(deps.post).toHaveBeenCalledTimes(2);
  });

  it('drop forgets them and the next is held again; a pair is two different ids (400)', async () => {
    saveHistory([s, other]);
    clear();
    const { a, deps } = app({ hostRuns: () => true, post: vi.fn(async () => ({ delivery: 'typed' as const })) });
    await volley(a, LOOP_AFTER + 2);
    expect(await (await post(a, '/api/message-holds/drop', { a: id, b: otherId })).json()).toEqual({ done: 2, left: 0 });
    expect(deps.post).toHaveBeenCalledTimes(LOOP_AFTER);
    expect(await volley(a, 1, LOOP_AFTER + 2)).toEqual(['loop-held']);
    expect((await post(a, '/api/message-holds/release', { a: id })).status).toBe(400);
    expect((await post(a, '/api/message-holds/drop', { a: id, b: id })).status).toBe(400);
  });

  it('release and drop are POSTs, and the list changes nothing', async () => {
    saveHistory([s, other]);
    clear();
    const { a } = app({ hostRuns: () => true, post: vi.fn(async () => ({ delivery: 'typed' as const })) });
    await volley(a, LOOP_AFTER + 1);
    expect((await a.request('/api/message-holds/release')).status).toBe(404);
    expect((await a.request('/api/message-holds/drop')).status).toBe(404);
    await a.request('/api/message-holds');
    expect(((await (await a.request('/api/message-holds')).json()) as MessageHoldsWire).holds[0].messages).toHaveLength(1);
  });
});
