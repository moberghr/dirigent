import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { WebSocket } from 'ws';
import type {
  ChatAct,
  ChatActOutcome,
  ChatAnswer,
  ChatQuery,
  ChatQueryOutcome,
  ChatSend,
  ChatSetting,
  ChatSettingOutcome,
} from '../../../src/core/chat/chat-live.js';
import type { ChatTold, PtyForm } from '../../../src/core/pty/pty-pool.js';

/**
 * A session in Chat over HTTP (chat-routes.ts), with the routes' own wiring over a faked PTY host pool. Where the pool
 * starts an agent it answers an address with the host's token, which no answer here may ever hold.
 */
const HOST_URL = 'ws://127.0.0.1:1/ptys/x/chat?token=HOST-TOKEN';
const pool = vi.hoisted(() => ({
  ensurePty: vi.fn<(id: string, extra?: object) => Promise<string | null>>(),
  sendToChat: vi.fn<(id: string, message: ChatSend) => Promise<ChatTold>>(),
  answerChat: vi.fn<(id: string, answer: ChatAnswer) => Promise<ChatTold>>(),
  interruptChat: vi.fn<(id: string) => Promise<ChatTold>>(),
  setChat: vi.fn<(id: string, setting: ChatSetting) => Promise<ChatTold<ChatSettingOutcome>>>(),
  queryChat: vi.fn<(id: string, query: ChatQuery) => Promise<ChatTold<ChatQueryOutcome>>>(),
  actInChat: vi.fn<(id: string, act: ChatAct) => Promise<ChatTold<ChatActOutcome>>>(),
  chatTicketUrl: vi.fn<(id: string, origin: string) => Promise<string | null>>(),
  chatStartRefusal: vi.fn<() => Promise<string | null>>(),
  askPtyForm: vi.fn<(id: string) => Promise<PtyForm | null>>(),
  disposePty: vi.fn<(id: string) => Promise<void>>(),
  ptyStopped: vi.fn<(id: string) => Promise<boolean>>(),
  chatAtWork: vi.fn<(id: string) => Promise<boolean>>(),
  chatAtRest: vi.fn<(id: string) => Promise<boolean>>(),
  chatIsUp: vi.fn<(id: string) => Promise<void>>(),
  chatEndReason: vi.fn<(id: string) => Promise<string | null>>(),
  haltPty: vi.fn<(id: string) => Promise<'halted' | 'stopped' | 'gone'>>(),
  restartPty: vi.fn<(id: string) => Promise<string | void>>(),
  listHostPtys: vi.fn<() => Promise<Array<{ id: string; exited: boolean }>>>(),
}));
/** How the session's agent runs in the host, as the pool remembers it, and its process there; the agents running on this machine. */
const host = vi.hoisted(() => ({
  form: null as PtyForm | null,
  pid: null as number | null,
  agents: [] as Array<{ pid: number; cwd: string; state?: string; stateAt?: number }>,
  startedMs: 0,
}));
const agentWith = vi.hoisted(() => (a: object) => ({
  conversationId: 'c',
  busy: false,
  state: 'idle',
  stateAt: null,
  waitingFor: null,
  startedAt: null,
  ...a,
}));
vi.mock('../../../src/core/pty/pty-pool.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/pty/pty-pool.js')>()),
  ...pool,
  ptyForm: () => host.form,
  peekPty: () => host.form !== null,
  ptyPid: () => host.pid,
  ptyStartedMs: () => host.startedMs,
  ptyPids: () => new Set(host.pid === null ? [] : [host.pid]),
}));
/** Every wait for a process to end: how long it may take. Looked at once here. */
const waits = vi.hoisted(() => [] as number[]);
vi.mock('../../../src/core/platform/process.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/platform/process.js')>();
  return { ...real, pidGone: async (pid: number, withinMs: number) => (waits.push(withinMs), !real.isPidAlive(pid)) };
});
vi.mock('../../../src/core/agents/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/agents/index.js')>()),
  liveAgents: () => host.agents.map(agentWith),
  hostedAgent: (pid: number) => host.agents.filter((a) => a.pid === pid).map(agentWith)[0] ?? null,
}));

import { mountChatRoutes, type ChatRouteDeps } from '../../../src/server/routes/chat-routes.js';
import { agentById, registerAgent } from '../../../src/core/agents/index.js';
import { encodeProjectDir, projectsRootOf } from '../../../src/core/agents/claude/activity.js';
import { getConfigPath, saveConfig } from '../../../src/core/platform/config.js';
import { loadHistory, saveHistory, type WorktreeSession } from '../../../src/core/sessions/history.js';
import { MAX_SEND_CHARS } from '../../../src/core/sessions/session-control.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import { readStatus, recordStatusEvent, turnInProgress } from '../../../src/core/status/session-status.js';
import { AGENT_END_MS, IN_CHAT } from '../../../src/core/pty/pty-pool.js';
import { StartRefusedError } from '../../../src/core/pty/start-refused.js';
import { refuseReason } from '../../../src/server/local-origin.js';
import { launch } from '../../../src/server/local-server.js';
import { mountSessionControlRoutes } from '../../../src/server/routes/session-control-routes.js';
import { startWebServer, type WebServerHandle } from '../../../src/server/web-server.js';

const CONVERSATION = '3f0c1a52-6f0e-4b52-9a35-0d6c5a1f7e11';
const page = 'http://127.0.0.1:54989';
let wt: string;
let s: WorktreeSession;
let id: string;
let events: string[];
let file: string;

beforeAll(() => {
  wt = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-routes-'));
});
afterAll(() => fs.rmSync(wt, { recursive: true, force: true }));

beforeEach(() => {
  s = {
    target: 'api',
    branch: `feat/${Math.random().toString(36).slice(2)}`,
    isGroup: false,
    paths: [wt],
    createdAt: 'x',
    lastAccessedAt: 'x',
    runsIn: 'chat',
  };
  id = sessionIdFor(s);
  saveHistory([s]);
  events = [];
  Object.assign(host, { form: 'chat', pid: null, agents: [], startedMs: 0 });
  for (const f of Object.values(pool)) f.mockReset();
  pool.ensurePty.mockResolvedValue(HOST_URL);
  pool.sendToChat.mockResolvedValue({ ok: true });
  pool.answerChat.mockResolvedValue({ ok: true });
  pool.interruptChat.mockResolvedValue({ ok: true });
  pool.setChat.mockResolvedValue({ ok: true });
  pool.queryChat.mockResolvedValue({ ok: true, answer: { files: [] } });
  pool.actInChat.mockResolvedValue({ ok: true });
  pool.chatTicketUrl.mockResolvedValue('ws://127.0.0.1:1/ptys/x/chat?ticket=once');
  pool.chatStartRefusal.mockResolvedValue(null);
  pool.askPtyForm.mockImplementation(async () => host.form);
  pool.disposePty.mockResolvedValue();
  pool.ptyStopped.mockResolvedValue(true);
  pool.chatAtWork.mockResolvedValue(false);
  pool.chatAtRest.mockResolvedValue(true);
  pool.chatIsUp.mockResolvedValue();
  pool.chatEndReason.mockResolvedValue(null);
  pool.listHostPtys.mockResolvedValue([]);
  const dir = path.join(projectsRootOf(undefined), encodeProjectDir(wt));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, `${CONVERSATION}.jsonl`);
});

function app(over: Partial<ChatRouteDeps> = {}): Hono {
  const a = new Hono();
  mountChatRoutes(a, { broadcast: (e) => events.push(e), deps: { sleep: async () => {}, ...over } });
  return a;
}
const post = (what: string, body: unknown = {}, { a = app(), headers = {} }: { a?: Hono; headers?: Record<string, string> } = {}) =>
  a.request(`/api/sessions/${id}/${what}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const get = (query = '') => app().request(`/api/sessions/${id}/chat${query}`);
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

const said = (text: string) =>
  JSON.stringify({
    type: 'user',
    uuid: '0b0b0b0b-1111-4222-8333-444444444444',
    timestamp: '2026-12-22T10:00:00Z',
    entrypoint: 'cli',
    message: { role: 'user', content: text },
  }) + '\n';
const write = (...texts: string[]) => fs.writeFileSync(file, texts.map(said).join(''));

/** The session, with an agent that has no Chat. */
function withoutChat(run: () => Promise<void>): Promise<void> {
  const off = registerAgent(agentById('opencode'));
  saveHistory([{ ...s, agent: 'opencode' }]);
  return run().finally(off);
}

describe('GET /api/sessions/:id/chat', () => {
  type Page = { messages: Array<{ records: unknown[] }>; after: string; conversation: string | null; runs: string | null; reset: boolean };

  it("a page of its conversation, then what was written since; it starts nothing and doesn't even ask the host", async () => {
    write('first');
    const res = await get();
    expect(res.status).toBe(200);
    const p = (await res.json()) as Page;
    expect(p).toMatchObject({ conversation: CONVERSATION, runs: 'chat', reset: false, before: null, more: false });
    expect(p.messages).toHaveLength(1);
    expect(p.messages[0]).toMatchObject({ time: '2026-12-22T10:00:00Z' });
    expect(JSON.stringify(p.messages[0].records)).toContain('first');

    fs.appendFileSync(file, said('second'));
    const next = (await (await get(`?after=${encodeURIComponent(p.after)}`)).json()) as Page;
    expect(next.reset).toBe(false);
    expect(next.messages).toHaveLength(1);
    expect(JSON.stringify(next.messages[0].records)).toContain('second');
    expect(pool.ensurePty).not.toHaveBeenCalled();
    expect(pool.askPtyForm).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('also of a session in Terminal, and of an archived one: `runs` says how its agent runs', async () => {
    write('first');
    host.form = 'terminal';
    saveHistory([{ ...s, runsIn: undefined }]);
    expect(await (await get()).json()).toMatchObject({ conversation: CONVERSATION, runs: 'terminal' });
    host.form = null;
    saveHistory([{ ...s, archivedAt: '2026-12-01T00:00:00Z' }]);
    expect(await (await get()).json()).toMatchObject({ conversation: CONVERSATION, runs: null });
  });

  it('no conversation yet: an empty page, to read again from the start if it was asked for with a cursor', async () => {
    const empty = { conversation: null, messages: [], before: null, after: null, more: false, runs: 'chat' };
    expect(await (await get()).json()).toEqual({ ...empty, reset: false });
    expect(await (await get('?after=x')).json()).toEqual({ ...empty, reset: true });
  });

  it('before and after together are refused; a cursor that names something else gives the newest page, never another file', async () => {
    write('first');
    expect((await get('?before=a&after=b')).status).toBe(400);
    const other = path.join(path.dirname(file), 'other.jsonl');
    fs.writeFileSync(other, said('of another conversation'));
    for (const cursor of ['../other:0', 'other:0', '..%2F..%2Fsettings.json:0', 'nonsense']) {
      const p = (await (await get(`?after=${encodeURIComponent(cursor)}`)).json()) as Page;
      expect(p).toMatchObject({ conversation: CONVERSATION, reset: true });
      expect(JSON.stringify(p)).not.toContain('of another conversation');
    }
  });

  it('a file that is there and cannot be read is a 502 with the reason, not an empty page', async () => {
    write('first');
    const open = vi.spyOn(fs.promises, 'open').mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }));
    try {
      const res = await get();
      expect(res.status).toBe(502);
      expect(await errorOf(res)).toBe("its conversation can't be read (EBUSY: resource busy)");
    } finally {
      open.mockRestore();
    }
  });

  it('an unknown session is 404, an agent with no Chat 409', async () => {
    expect((await app().request('/api/sessions/nope/chat')).status).toBe(404);
    await withoutChat(async () => {
      const res = await get();
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toMatch(/has no Chat/);
    });
  });
});

describe('POST /api/sessions/:id/chat/ticket', () => {
  it("the host's address with a ticket for the page's own origin, from its header only", async () => {
    const res = await post('chat/ticket', { origin: 'https://evil.example' }, { headers: { Origin: page } });
    expect(await res.json()).toEqual({ url: 'ws://127.0.0.1:1/ptys/x/chat?ticket=once' });
    expect(pool.chatTicketUrl).toHaveBeenCalledWith(id, page);
    expect(pool.ensurePty).not.toHaveBeenCalled();
  });

  it('nothing of it runs in Chat: none, asked of the host itself, and nothing started', async () => {
    for (const form of [null, 'terminal'] as const) {
      pool.askPtyForm.mockResolvedValueOnce(form); // the pool remembers Chat
      expect(await (await post('chat/ticket', {}, { headers: { Origin: page } })).json()).toEqual({ none: true });
    }
    expect(pool.chatTicketUrl).not.toHaveBeenCalled();
    expect(pool.ensurePty).not.toHaveBeenCalled();
  });

  it('its agent ended by itself: none, and why, for a page that opens after it', async () => {
    host.form = null;
    pool.chatEndReason.mockResolvedValueOnce('out of memory');
    const res = await post('chat/ticket', {}, { headers: { Origin: page } });
    expect(await res.json()).toEqual({ none: true, ended: 'out of memory' });
    expect(pool.chatEndReason).toHaveBeenCalledWith(id);
    expect(pool.ensurePty).not.toHaveBeenCalled();
  });

  it('a host that runs and can’t be asked: a 502 with its words, never none (its agent may well run)', async () => {
    pool.askPtyForm.mockRejectedValueOnce(new Error('The PTY host is running but not answering (busy?).'));
    const res = await post('chat/ticket', {}, { headers: { Origin: page } });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'The PTY host is running but not answering (busy?).' });
  });

  it('its agent runs and the host gives no ticket: a 502, never none', async () => {
    for (const fails of [
      () => pool.chatTicketUrl.mockResolvedValueOnce(null),
      () => pool.chatTicketUrl.mockRejectedValueOnce(new Error('x')),
    ]) {
      fails();
      const res = await post('chat/ticket', {}, { headers: { Origin: page } });
      expect(res.status).toBe(502);
      expect(await errorOf(res)).toMatch(/gave no way to follow its agent/);
    }
  });

  it('a request that comes from no page: fallback; an unknown session: 404', async () => {
    expect(await (await post('chat/ticket')).json()).toEqual({ fallback: true });
    id = 'nope';
    expect((await post('chat/ticket', {}, { headers: { Origin: page } })).status).toBe(404);
  });

  it('is a POST: a page on another site cannot have one made by opening an address', async () => {
    expect((await app().request(`/api/sessions/${id}/chat/ticket`)).status).toBe(404);
    expect(pool.chatTicketUrl).not.toHaveBeenCalled();
  });
});

describe('POST /api/sessions/:id/chat/message', () => {
  it('goes to its agent as it was written', async () => {
    const res = await post('chat/message', { text: '  Run\nthe tests ', id: CONVERSATION });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ how: 'sent' });
    expect(pool.sendToChat).toHaveBeenCalledWith(id, { text: '  Run\nthe tests ', id: CONVERSATION });
    expect(pool.ensurePty).not.toHaveBeenCalled();
  });

  it('asleep: starts its agent in the form it has, says so everywhere, and keeps the address of the host to itself', async () => {
    host.form = null;
    pool.sendToChat.mockResolvedValueOnce({ ok: false, why: 'gone' });
    const res = await post('chat/message', { text: 'go' });
    expect(await res.text()).toBe('{"how":"started"}');
    expect(pool.ensurePty.mock.calls).toEqual([[id]]);
    expect(events).toEqual(['sessions-changed']);
  });

  it('a start that fails is said in its own words; one that finds nothing to start too', async () => {
    host.form = null;
    pool.sendToChat.mockResolvedValue({ ok: false, why: 'gone' });
    pool.ensurePty.mockRejectedValueOnce(new Error('the PTY host could not be started'));
    const failed = await post('chat/message', { text: 'go' });
    expect(failed.status).toBe(502);
    expect(await errorOf(failed)).toBe('the PTY host could not be started');
    pool.ensurePty.mockResolvedValueOnce(null);
    expect(await errorOf(await post('chat/message', { text: 'go' }))).toBe('its agent could not be started');
    expect(events).toEqual([]);
  });

  it('an agent that ends as soon as it is started: refused with why, and the message never handed over', async () => {
    host.form = null;
    pool.sendToChat.mockResolvedValue({ ok: false, why: 'gone' });
    pool.chatIsUp.mockImplementationOnce(async () => {
      expect(events).toEqual(['sessions-changed']); // its page follows it from its start on, not only once it is up
      throw new Error('Claude Code ended as soon as it was started: No conversation found');
    });
    const res = await post('chat/message', { text: 'go' });
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toBe('Claude Code ended as soon as it was started: No conversation found');
    expect(pool.chatIsUp).toHaveBeenCalledWith(id);
    expect(pool.sendToChat).toHaveBeenCalledTimes(1); // the one that found it gone
  });

  it('refusals: nothing to send, an unknown session, one in Terminal, one open in another terminal', async () => {
    expect((await post('chat/message', {})).status).toBe(400);
    expect((await post('chat/message', { text: ' ' })).status).toBe(400);
    expect((await app().request('/api/sessions/nope/chat/message', { method: 'POST', body: '{"text":"x"}' })).status).toBe(404);
    saveHistory([{ ...s, runsIn: undefined }]);
    expect((await post('chat/message', { text: 'go' })).status).toBe(409);
    saveHistory([s]);
    expect(pool.sendToChat).not.toHaveBeenCalled();
    host.form = null;
    host.agents = [{ pid: process.pid, cwd: wt }];
    pool.sendToChat.mockResolvedValue({ ok: false, why: 'gone' });
    const outside = await post('chat/message', { text: 'go' });
    expect(outside.status).toBe(409);
    expect(await errorOf(outside)).toMatch(/open in another terminal/);
    expect(pool.sendToChat).toHaveBeenCalledTimes(1); // the host's word that it runs none
    expect(pool.ensurePty).not.toHaveBeenCalled();
  });

  it('a call that failed on the way is a 502, and is not sent again: it may have arrived', async () => {
    pool.sendToChat.mockRejectedValue(new Error('socket hang up'));
    const res = await post('chat/message', { text: 'go' });
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toMatch(/may have arrived/);
    expect(pool.sendToChat).toHaveBeenCalledTimes(1);
  });

  it('takes the longest message there may be, however it is written, and reads no body far beyond it', async () => {
    const control = '\u0001'.repeat(MAX_SEND_CHARS); // six bytes each in JSON
    expect((await post('chat/message', { text: control })).status).toBe(200);
    expect((await post('chat/message', { text: 'x'.repeat(MAX_SEND_CHARS + 1) })).status).toBe(400);
    const res = await post('chat/message', { text: 'x'.repeat(MAX_SEND_CHARS * 7) });
    expect(res.status).toBe(413);
    expect(await errorOf(res)).toContain(String(MAX_SEND_CHARS));
    expect(pool.sendToChat).toHaveBeenCalledTimes(1);
  });
});

describe('messages of one session go on one after the other, in the order their requests came', () => {
  /** What reached its agent, in order. */
  const reached = () => pool.sendToChat.mock.calls.map(([, m]) => m.text);
  /** The first message finds no agent, and starting one takes until `up` is called, or fails. */
  let up: () => void;
  let fails: (err: Error) => void;
  beforeEach(() => {
    host.form = null;
    pool.sendToChat.mockResolvedValueOnce({ ok: false, why: 'gone' });
    pool.chatIsUp.mockImplementationOnce(() => new Promise((resolve, reject) => ([up, fails] = [resolve, reject])));
  });
  const starting = () => vi.waitFor(() => expect(pool.chatIsUp).toHaveBeenCalled());
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('the one that starts its agent first; the next would be there before it', async () => {
    const a = app();
    const first = post('chat/message', { text: 'one' }, { a });
    await starting();
    const second = post('chat/message', { text: 'two' }, { a });
    await quiet();
    expect(reached()).toEqual(['one']); // asked once, and its agent was gone
    up();
    expect(await (await first).json()).toEqual({ how: 'started' });
    expect(await (await second).json()).toEqual({ how: 'sent' });
    expect(reached()).toEqual(['one', 'one', 'two']);
  });

  it('its place is that of its request, however long its text takes to arrive', async () => {
    pool.sendToChat.mockReset().mockResolvedValue({ ok: true });
    const a = app();
    const text = JSON.stringify({ text: 'long' });
    let arrives!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => void (arrives = () => (c.enqueue(new TextEncoder().encode(text)), c.close())),
    });
    const init = { method: 'POST', headers: { 'Content-Length': String(text.length) }, body, duplex: 'half' };
    const long = a.request(new Request(`http://127.0.0.1/api/sessions/${id}/chat/message`, init as RequestInit));
    const short = post('chat/message', { text: 'short' }, { a });
    await quiet();
    expect(reached()).toEqual([]);
    arrives();
    expect([(await long).status, (await short).status]).toEqual([200, 200]);
    expect(reached()).toEqual(['long', 'short']);
  });

  it('refused, those that came behind it are refused with it, in words that say why; one sent after that goes on', async () => {
    const a = app();
    const first = post('chat/message', { text: 'one' }, { a });
    await starting();
    const behind = ['two', 'three'].map((text) => post('chat/message', { text }, { a }));
    fails(new Error('Claude Code ended as soon as it was started: bad config'));
    expect(await errorOf(await first)).toBe('Claude Code ended as soon as it was started: bad config');
    for (const res of await Promise.all(behind)) {
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toBe(
        'not sent, because a message before it was refused: “Claude Code ended as soon as it was started: bad config”',
      );
    }
    expect(reached()).toEqual(['one']);
    expect((await post('chat/message', { text: 'four' }, { a })).status).toBe(200);
    expect(reached()).toEqual(['one', 'four']);
  });

  it('`dirigent send` has its place among them, and a refusal of either takes along what came behind it', async () => {
    const a = app();
    const note = vi.fn(async () => ({ delivery: 'typed' as const }));
    mountSessionControlRoutes(a, { broadcast: () => {}, deps: { post: note, archived: () => null } });
    const first = post('chat/message', { text: 'one' }, { a });
    await starting();
    const second = post('send', { text: 'from a shell' }, { a });
    const third = post('chat/message', { text: 'three' }, { a });
    await quiet();
    expect(note).not.toHaveBeenCalled();
    note.mockImplementationOnce(async () => {
      expect(reached()).toEqual(['one', 'one']);
      throw new Error('queueing the message failed (500)');
    });
    up();
    expect((await first).status).toBe(200);
    expect([(await second).status, await errorOf(await second)]).toEqual([502, 'queueing the message failed (500)']);
    expect(await errorOf(await third)).toContain('“queueing the message failed (500)”');
    expect(reached()).toEqual(['one', 'one']);
  });

  it('one that waited while the session was moved to its terminal is refused with that', async () => {
    const a = app();
    const first = post('chat/message', { text: 'one' }, { a });
    await starting();
    const second = post('chat/message', { text: 'two' }, { a });
    let gone!: () => void;
    pool.askPtyForm.mockResolvedValue('chat');
    pool.disposePty.mockImplementationOnce(() => new Promise((resolve) => (gone = resolve)));
    const moved = post('runs-in', { in: 'terminal', force: true }, { a });
    await vi.waitFor(() => expect(pool.disposePty).toHaveBeenCalled());
    up();
    expect((await first).status).toBe(200);
    expect(await errorOf(await second)).toBe('it is being switched right now: send it again in a moment');
    expect(reached()).not.toContain('two');
    gone();
    expect((await moved).status).toBe(200);
  });

  it('one whose page is gone before its turn is sent all the same', async () => {
    const server = await launch(app());
    try {
      const send = (text: string) => {
        const req = http.request(`${server.url}api/sessions/${id}/chat/message`, { method: 'POST' });
        req.on('error', () => {}); // hung up, by the page
        // About as big as the longest there may be: of one not read yet when its page goes, only the first 64 KB are kept.
        req.end(JSON.stringify({ text }) + ' '.repeat(120_000));
        return req;
      };
      send('one').on('response', (res) => res.resume());
      await starting();
      const left = send('two');
      await quiet(); // it is there, and waits
      const closed = new Promise((resolve) => left.on('close', resolve)); // `once` would throw what it hung up with
      left.destroy();
      await closed;
      await quiet();
      expect(reached()).toEqual(['one']);
      up();
      await vi.waitFor(() => expect(reached()).toEqual(['one', 'one', 'two']));
    } finally {
      up?.(); // whatever failed: it stops only once no request is open
      await server.stop();
    }
  });
});

describe('POST /api/sessions/:id/chat/answer', () => {
  const bash = { tool: 'Bash', detail: 'npm test' };
  const asksPermission = () =>
    recordStatusEvent(id, { kind: 'notification', message: 'Claude needs your permission to use Bash', request: bash });

  it('allow, always, deny and answers go to the ask they name, and the Inbox no longer says it needs you', async () => {
    const cases: Array<[ChatAnswer, 'working' | 'idle']> = [
      [{ askId: 'a1', answer: 'allow' }, 'working'],
      [{ askId: 'a2', answer: 'always' }, 'working'],
      [{ askId: 'a3', answer: 'deny' }, 'idle'],
      [{ askId: 'a4', answers: [{ picks: [1, 3], text: 'and more' }] }, 'working'],
      [{ askId: 'a5', form: { city: 'Rijeka', nights: 2, extras: ['wifi'] } }, 'working'],
      [{ askId: 'a6', decline: true }, 'working'],
    ];
    for (const [answer, state] of cases) {
      await asksPermission();
      events = [];
      const res = await post('chat/answer', answer);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(pool.answerChat).toHaveBeenLastCalledWith(id, answer);
      expect(readStatus(id)?.state).toBe(state);
      expect(events).toEqual(['sessions-changed']);
    }
  });

  it('what is no answer is refused, and nothing is sent', async () => {
    for (const bad of [
      {},
      { askId: 'a' },
      { answer: 'allow' },
      { askId: 'a', answer: 'yes' },
      { askId: 'a', answer: 'allow', answers: [] },
      { askId: 'a', answer: 'allow', words: 'but not there' },
      { askId: 'a', form: { city: { deep: 1 } } },
      { askId: 'a', form: {}, decline: true },
      { askId: 'a', answer: 'deny', words: 'x'.repeat(MAX_SEND_CHARS + 1) },
    ])
      expect((await post('chat/answer', bad)).status).toBe(400);
    expect(pool.answerChat).not.toHaveBeenCalled();
  });

  it('a no with words is a no whose turn goes on; a host that would drop them says what to do', async () => {
    await asksPermission();
    const answer = { askId: 'a1', answer: 'deny', words: 'Put it in docs/ instead.' } as const;
    expect(await (await post('chat/answer', answer)).json()).toEqual({ ok: true });
    expect(pool.answerChat).toHaveBeenLastCalledWith(id, answer);
    expect(readStatus(id)?.state).toBe('working');
    pool.answerChat.mockResolvedValueOnce({ ok: false, why: 'old-host' });
    const res = await post('chat/answer', answer);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toMatch(/dirigent pty-host --restart.*The rest of Chat goes on/);
  });

  it('a form that wasn’t filled in as it was asked for says so', async () => {
    pool.answerChat.mockResolvedValueOnce({ ok: false, why: 'bad-answer' });
    const res = await post('chat/answer', { askId: 'a1', form: { nights: 0 } });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatch(/something in the form/);
  });

  it('an agent that is gone, or an ask that is: refused in words, and it still needs you', async () => {
    await asksPermission();
    for (const [why, words] of [
      ['gone', /isn't running in this session/],
      ['no-ask', /doesn't ask that any more/],
      ['old-host', /from before Chat/],
    ] as const) {
      pool.answerChat.mockResolvedValueOnce({ ok: false, why });
      const res = await post('chat/answer', { askId: 'a1', answer: 'allow' });
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toMatch(words);
    }
    pool.answerChat.mockResolvedValueOnce({ ok: false, why: 'bad-answer' });
    expect((await post('chat/answer', { askId: 'a1', answers: [{ picks: [9] }] })).status).toBe(400);
    pool.answerChat.mockRejectedValueOnce(new Error('socket hang up'));
    expect((await post('chat/answer', { askId: 'a1', answer: 'allow' })).status).toBe(502);
    expect(readStatus(id)?.state).toBe('needs_input');
    expect(events).toEqual([]);
    expect(pool.ensurePty).not.toHaveBeenCalled();
  });
});

describe('POST /api/sessions/:id/chat/stop', () => {
  it('ends its turn; also fine when none runs, or no agent does', async () => {
    expect(await (await post('chat/stop')).json()).toEqual({ ok: true });
    expect(pool.interruptChat).toHaveBeenCalledWith(id);
    pool.interruptChat.mockResolvedValueOnce({ ok: false, why: 'gone' });
    expect(await (await post('chat/stop')).json()).toEqual({ ok: true });
    expect(pool.disposePty).not.toHaveBeenCalled(); // its agent goes on
    expect(pool.ensurePty).not.toHaveBeenCalled();
  });

  it('its turn is over in its record too, once its agent is at rest: no hook says so, and it would read as working for good', async () => {
    await recordStatusEvent(id, { kind: 'prompt', prompt: 'go' });
    let rests!: (rested: boolean) => void;
    pool.chatAtRest.mockImplementationOnce(() => new Promise((resolve) => (rests = resolve)));
    expect(await (await post('chat/stop')).json()).toEqual({ ok: true }); // which doesn't wait for that
    expect(pool.chatAtRest).toHaveBeenCalledWith(id);
    expect([turnInProgress(readStatus(id)), events]).toEqual([true, []]);
    rests(true);
    await vi.waitFor(() => expect(events).toEqual(['sessions-changed']));
    expect(readStatus(id)).toMatchObject({ state: 'idle', seen: true });
    expect(turnInProgress(readStatus(id))).toBe(false);
  });

  it('not over in its record when a message you had sent goes on, or nobody knows, or nothing was stopped', async () => {
    await recordStatusEvent(id, { kind: 'prompt', prompt: 'go' });
    pool.chatAtRest.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('no host'));
    for (let i = 0; i < 2; i++) expect((await post('chat/stop')).status).toBe(200);
    expect(pool.chatAtRest).toHaveBeenCalledTimes(2);
    pool.interruptChat.mockResolvedValueOnce({ ok: false, why: 'terminal' });
    await post('chat/stop');
    pool.interruptChat.mockResolvedValueOnce({ ok: false, why: 'gone' });
    await post('chat/stop');
    expect(pool.chatAtRest).toHaveBeenCalledTimes(2);
    expect([readStatus(id)?.state, events]).toEqual(['working', []]);
  });

  it('refused in words where its agent runs in a terminal; 502 when the host did not answer; 404 unknown', async () => {
    pool.interruptChat.mockResolvedValueOnce({ ok: false, why: 'terminal' });
    const res = await post('chat/stop');
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toMatch(/still runs in its terminal/);
    pool.interruptChat.mockRejectedValueOnce(new Error('socket hang up'));
    expect((await post('chat/stop')).status).toBe(502);
    id = 'nope';
    expect((await post('chat/stop')).status).toBe(404);
  });
});

describe('POST /api/sessions/:id/chat/settings', () => {
  it('a model, a mode or an effort, one of the three', async () => {
    for (const setting of [{ model: 'opus' }, { mode: 'plan' }, { mode: 'acceptEdits' }, { effort: 'xhigh' }]) {
      expect(await (await post('chat/settings', setting)).json()).toEqual({ ok: true });
      expect(pool.setChat).toHaveBeenLastCalledWith(id, setting);
    }
    pool.setChat.mockClear();
    const bad = [
      {},
      { model: 'opus', mode: 'plan' },
      { model: '' },
      { model: ' ' },
      { mode: 3 },
      { model: null },
      { model: 'x'.repeat(201) },
      { effort: 'more than ever' }, // its agent would say yes and do nothing
      { effort: 'high', model: 'opus' },
    ];
    for (const body of bad) expect((await post('chat/settings', body)).status).toBe(400);
    expect(pool.setChat).not.toHaveBeenCalled();
  });

  it('a mode that skips permission checks is refused here, whatever the host would do with it', async () => {
    for (const mode of ['bypassPermissions', 'dontAsk', 'bypasspermissions', 'nonsense']) {
      const res = await post('chat/settings', { mode });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toMatch(/does not put a session in that mode/);
    }
    expect(pool.setChat).not.toHaveBeenCalled();
  });

  it('nothing runs: 409 saying what starts it, and nothing is started; what its agent does not take is said in its words', async () => {
    pool.setChat.mockResolvedValueOnce({ ok: false, why: 'gone' });
    const gone = await post('chat/settings', { model: 'opus' });
    expect(gone.status).toBe(409);
    expect(await errorOf(gone)).toMatch(/starts with your next message$/);
    expect(pool.ensurePty).not.toHaveBeenCalled();
    pool.setChat.mockResolvedValueOnce({ ok: false, error: "There's an issue with the selected model (opsu)." });
    const refused = await post('chat/settings', { model: 'opsu' });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe("There's an issue with the selected model (opsu).");
    pool.setChat.mockResolvedValueOnce({ ok: false, why: 'old-host' });
    expect((await post('chat/settings', { model: 'opus' })).status).toBe(409);
    pool.setChat.mockRejectedValueOnce(new Error('socket hang up'));
    expect((await post('chat/settings', { model: 'opus' })).status).toBe(502);
  });
});

describe('POST /api/sessions/:id/chat/ask and chat/do', () => {
  it('a question goes to its agent as one of those there are, and only its answer comes back', async () => {
    pool.queryChat.mockResolvedValueOnce({ ok: true, answer: { servers: [{ name: 'tiny', is: 'connected' }] } });
    const res = await post('chat/ask', { ask: 'mcp', config: true });
    expect(await res.json()).toEqual({ answer: { servers: [{ name: 'tiny', is: 'connected' }] } });
    expect(pool.queryChat).toHaveBeenCalledWith(id, { ask: 'mcp' });
    expect(events).toEqual([]); // nothing changed
  });

  it('something to do goes to its agent', async () => {
    expect(await (await post('chat/do', { do: 'take-back', messageId: CONVERSATION })).json()).toEqual({ ok: true });
    expect(pool.actInChat).toHaveBeenCalledWith(id, { do: 'take-back', messageId: CONVERSATION });
    expect(pool.ensurePty).not.toHaveBeenCalled();
    pool.actInChat.mockResolvedValueOnce({ ok: true, but: '1 file was left as it is' });
    const back = await post('chat/do', { do: 'rewind', messageId: CONVERSATION });
    expect(await back.json()).toEqual({ ok: true, but: '1 file was left as it is' });
  });

  it('two closed lists: anything else, or an id that is none, is refused here and reaches nothing', async () => {
    const asks = [
      {},
      { ask: 'get_settings' },
      { subtype: 'mcp_status' },
      { ask: 'output', taskId: '../../x' },
      { ask: 'rewind', messageId: 'x' },
    ];
    const acts = [
      {},
      { do: 'set_permission_mode', mode: 'bypassPermissions' },
      { do: 'mcp-add', server: 'x' },
      { do: 'stop-task', taskId: '' },
      { do: 'rewind', messageId: '../x' },
      { do: 'mcp-toggle', server: 'x', on: 'yes' },
    ];
    for (const body of asks) expect((await post('chat/ask', body)).status, JSON.stringify(body)).toBe(400);
    for (const body of acts) expect((await post('chat/do', body)).status, JSON.stringify(body)).toBe(400);
    expect(pool.queryChat).not.toHaveBeenCalled();
    expect(pool.actInChat).not.toHaveBeenCalled();
  });

  it('its own no is said in its words; no agent, an older host, a terminal and a host that broke each in ours', async () => {
    const no = [
      [{ ok: false, error: 'Server not found: x' }, 409, /^Server not found: x$/],
      [{ ok: false, why: 'gone' }, 409, /isn't running in this session/],
      [{ ok: false, why: 'old-host' }, 409, /dirigent pty-host --restart.*The rest of Chat goes on/],
    ] as const;
    for (const [outcome, status, words] of no) {
      pool.queryChat.mockResolvedValueOnce(outcome);
      pool.actInChat.mockResolvedValueOnce(outcome);
      for (const res of [await post('chat/ask', { ask: 'context' }), await post('chat/do', { do: 'mcp-reconnect', server: 'x' })]) {
        expect(res.status).toBe(status);
        expect(await errorOf(res)).toMatch(words);
      }
    }
    pool.queryChat.mockRejectedValueOnce(new Error('socket hang up'));
    pool.actInChat.mockRejectedValueOnce(new Error('socket hang up'));
    expect((await post('chat/ask', { ask: 'context' })).status).toBe(502);
    expect(await errorOf(await post('chat/do', { do: 'stop-task', taskId: 'b1' }))).toMatch(/may have arrived/);
    expect(pool.ensurePty).not.toHaveBeenCalled();
  });
});

describe('GET /api/sessions/:id/chat/agent', () => {
  type Page = { messages: Array<{ records: unknown[] }>; before: string | null; after: string; reset: boolean };
  const agentPage = async (query: string) => {
    const res = await get(`/agent?${query}`);
    return { status: res.status, page: (await res.json()) as Page };
  };
  const line = (text: string) => said(text).replace('{', '{"isSidechain":true,"agentId":"a11",');
  let its: string;
  beforeEach(() => {
    write('first');
    const dir = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    its = path.join(dir, 'agent-a11.jsonl');
    fs.writeFileSync(path.join(dir, 'agent-a11.meta.json'), JSON.stringify({ agentType: 'Explore', toolUseId: 'toolu_1' }));
  });

  it('a page of its conversation, by its call or its id; then what was written since', async () => {
    fs.writeFileSync(its, line('Look for it'));
    const { page: p } = await agentPage('tool=toolu_1');
    expect(p.messages.map((m) => m.records)).toEqual([[{ kind: 'you', text: 'Look for it' }]]);
    expect((await agentPage('agent=a11')).page).toEqual(p);
    fs.appendFileSync(its, line('And there'));
    const { page: next } = await agentPage(`tool=toolu_1&after=${encodeURIComponent(p.after)}`);
    expect(next).toMatchObject({ reset: false, messages: [{ records: [{ kind: 'you', text: 'And there' }] }] });
    expect(pool.queryChat).not.toHaveBeenCalled();
    expect(pool.askPtyForm).not.toHaveBeenCalled();
  });

  it('one that has written nothing yet is an empty page, asked again with its cursor', async () => {
    const { page: empty } = await agentPage('tool=toolu_1');
    expect(empty).toEqual({ messages: [], before: null, after: '', more: false, reset: false });
    fs.writeFileSync(its, line('Look for it'));
    expect((await agentPage('tool=toolu_1&after=')).page.messages).toHaveLength(1);
  });

  it('an id that is none, both, or neither: 400, and no file is looked at', async () => {
    fs.writeFileSync(its, line('Look for it'));
    const none = ['', 'tool=toolu_1&agent=a11', 'tool=', 'agent=..%2F..%2Fx', 'agent=a11.jsonl', 'tool=a%00b'];
    for (const query of none) expect((await agentPage(query)).status, query).toBe(400);
    expect((await agentPage('tool=toolu_1&before=a&after=b')).status).toBe(400);
    // Another conversation's cursor names no file here either.
    expect((await agentPage('tool=toolu_1&after=..%2Fother%3A0')).page).toMatchObject({ reset: true });
  });
});

describe('the conversations of its folder', () => {
  const OTHER = '7a7a7a7a-6f0e-4b52-9a35-0d6c5a1f7e11';
  const now = () => loadHistory().find((x) => x.branch === s.branch)?.conversation;
  const goOn = (body: object = {}) => post('chat/conversation', { id: OTHER, ...body });
  beforeEach(() => {
    write('first');
    fs.writeFileSync(path.join(path.dirname(file), `${OTHER}.jsonl`), said('The other one'));
    s = { ...s, conversation: { id: CONVERSATION, chat: true } };
    saveHistory([s]);
  });

  it('are listed, with the one it is in; nothing is started for it', async () => {
    const res = await get('/conversations');
    const { conversations } = (await res.json()) as { conversations: Array<{ id: string; title: string; current?: true }> };
    expect(conversations.map(({ id: at, title, current }) => [at, title, current]).sort()).toEqual([
      [CONVERSATION, 'first', true],
      [OTHER, 'The other one', undefined],
    ]);
    expect(pool.askPtyForm).not.toHaveBeenCalled();
    expect(pool.ensurePty).not.toHaveBeenCalled();
  });

  it('go on in another: its agent is stopped, the other recorded, and one started in it', async () => {
    const order: string[] = [];
    pool.disposePty.mockImplementation(async () => void order.push('stop'));
    pool.ensurePty.mockImplementation(async () => (order.push(`start in ${now()?.id}`), HOST_URL));
    const res = await goOn();
    expect(await res.json()).toEqual({ id: OTHER, how: 'restarted' });
    expect(order).toEqual(['stop', `start in ${OTHER}`]);
    expect(now()).toEqual({ id: OTHER, chat: true });
    expect(events).toContain('sessions-changed');
    expect(await (await goOn()).json()).toEqual({ id: OTHER, how: 'same' });
  });

  it('while no agent runs it is only recorded', async () => {
    pool.askPtyForm.mockResolvedValue(null);
    expect(await (await goOn()).json()).toEqual({ id: OTHER, how: 'recorded' });
    expect(now()?.id).toBe(OTHER);
    expect(pool.disposePty).not.toHaveBeenCalled();
    // No start says it here: every page reads the conversation it is in now.
    expect(events).toEqual(['sessions-changed']);
  });

  it('messages sent while it goes on there wait for that, and reach it there, in their order', async () => {
    const a = app();
    const reached: string[] = [];
    pool.sendToChat.mockImplementation(async (_, { text }) => (reached.push(`${text} in ${now()?.id}`), { ok: true }));
    let gone!: () => void;
    pool.disposePty.mockImplementationOnce(() => new Promise((resolve) => (gone = resolve)));
    const moved = post('chat/conversation', { id: OTHER }, { a });
    await vi.waitFor(() => expect(pool.disposePty).toHaveBeenCalled());
    const messages = ['one', 'two'].map((text) => post('chat/message', { text }, { a }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reached).toEqual([]); // the agent there now is about to be stopped
    gone();
    for (const m of messages) expect(await (await m).json()).toEqual({ how: 'sent' });
    expect(reached).toEqual([`one in ${OTHER}`, `two in ${OTHER}`]);
    expect((await moved).status).toBe(200);
  });

  it('…and are refused with why where that fails: they were not written for the conversation it goes back to', async () => {
    const a = app();
    pool.chatIsUp.mockRejectedValueOnce(new Error('Claude Code ended as soon as it was started'));
    let sent!: Promise<Response>;
    pool.disposePty.mockImplementationOnce(async () => void (sent = Promise.resolve(post('chat/message', { text: 'one' }, { a }))));
    expect((await post('chat/conversation', { id: OTHER }, { a })).status).toBe(502);
    expect((await sent).status).toBe(409);
    expect(await errorOf(await sent)).toMatch(/^it waited for the switch to another conversation, which failed: .*ended as soon as/);
    expect(pool.sendToChat).not.toHaveBeenCalled();
    expect((await post('chat/message', { text: 'two' }, { a })).status).toBe(200);
  });

  it('while it works it is asked first', async () => {
    pool.chatAtWork.mockResolvedValue(true);
    for (const force of [undefined, 'true', 1]) {
      const res = await goOn({ force });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ working: true, error: expect.stringMatching(/cuts that turn off/) });
    }
    expect(now()?.id).toBe(CONVERSATION);
    expect(await (await goOn({ force: true })).json()).toEqual({ id: OTHER, how: 'restarted' });
  });

  it('one that isn’t its own, or no id: refused, and nothing is touched', async () => {
    for (const bad of [undefined, '', '../../x', 7, `${OTHER}.jsonl`]) expect((await goOn({ id: bad })).status).toBe(400);
    const res = await goOn({ id: '99999999-6f0e-4b52-9a35-0d6c5a1f7e11' });
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toMatch(/no such conversation/);
    saveHistory([{ ...s, runsIn: undefined }]);
    const terminal = await goOn();
    expect(terminal.status).toBe(409);
    expect(await errorOf(terminal)).toMatch(/\/resume/);
    expect(now()?.id).toBe(CONVERSATION);
    expect(pool.disposePty).not.toHaveBeenCalled();
  });

  it('one that doesn’t start leaves it in the conversation it had, running there again', async () => {
    pool.chatIsUp.mockRejectedValueOnce(new Error('Claude Code ended as soon as it was started'));
    const res = await goOn();
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toMatch(/ended as soon as it was started.*it stays in the conversation it had, where its agent runs/);
    expect(now()?.id).toBe(CONVERSATION);
  });
});

it('a session switched to Terminal in another window: an answer, a Stop and a setting are refused with that, not told to stop its agent', async () => {
  saveHistory([{ ...s, runsIn: undefined }]);
  const refused = { ok: false, why: 'terminal' } as const;
  pool.answerChat.mockResolvedValueOnce(refused);
  pool.interruptChat.mockResolvedValueOnce(refused);
  pool.setChat.mockResolvedValueOnce(refused);
  pool.queryChat.mockResolvedValueOnce(refused);
  pool.actInChat.mockResolvedValueOnce(refused);
  for (const [what, body] of [
    ['answer', { askId: 'a1', answer: 'allow' }],
    ['stop', {}],
    ['settings', { mode: 'plan' }],
    ['ask', { ask: 'context' }],
    ['do', { do: 'stop-task', taskId: 'b1' }],
  ] as const) {
    const res = await post(`chat/${what}`, body);
    expect(res.status, what).toBe(409);
    expect(await errorOf(res), what).toMatch(/^this session is in Terminal, not in Chat/);
  }
});

it('…and a setting also when no agent runs, or in an archived session: no message starts it there', async () => {
  for (const [now, words] of [
    [{ runsIn: undefined }, /^this session is in Terminal, not in Chat/],
    [{ archivedAt: '2026-12-01T00:00:00Z' }, /archived/],
  ] as const) {
    saveHistory([{ ...s, ...now }]);
    pool.setChat.mockResolvedValueOnce({ ok: false, why: 'gone' });
    const res = await post('chat/settings', { mode: 'plan' });
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toMatch(words);
  }
});

describe('POST /api/sessions/:id/runs-in', () => {
  const recorded = () => loadHistory().find((x) => x.branch === s.branch)?.runsIn ?? 'terminal';
  beforeEach(() => {
    saveHistory([{ ...s, runsIn: undefined }]);
    host.form = 'terminal';
  });

  it('stops its agent, then starts it in the other form; said everywhere, and not recorded as one you stopped', async () => {
    const order: string[] = [];
    pool.disposePty.mockImplementation(async () => void order.push('stop'));
    pool.ptyStopped.mockImplementation(async () => (order.push('gone?'), true));
    pool.ensurePty.mockImplementation(async () => (order.push(`start in ${recorded()}`), HOST_URL));
    const res = await post('runs-in', { in: 'chat' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"in":"chat","how":"restarted"}');
    expect(order).toEqual(['stop', 'gone?', 'start in chat']);
    expect(pool.disposePty).toHaveBeenCalledWith(id, { again: true }); // no start that waits is dropped for it
    expect(events).toContain('sessions-changed');
    expect(readStatus(id)?.stoppedAt).toBeUndefined();
  });

  it("not running: only recorded, as the host itself says, not the pool's memory; there already: same", async () => {
    pool.askPtyForm.mockResolvedValue(null);
    expect(await (await post('runs-in', { in: 'chat' })).json()).toEqual({ in: 'chat', how: 'recorded' });
    expect(recorded()).toBe('chat');
    expect(await (await post('runs-in', { in: 'chat' })).json()).toEqual({ in: 'chat', how: 'same' });
    expect(await (await post('runs-in', { in: 'terminal' })).json()).toEqual({ in: 'terminal', how: 'recorded' });
    expect(recorded()).toBe('terminal');
    expect(pool.disposePty).not.toHaveBeenCalled();
    expect(pool.ensurePty).not.toHaveBeenCalled();
  });

  it('working, or waiting on you: refused as that, unless force is exactly true', async () => {
    await recordStatusEvent(id, { kind: 'prompt', prompt: 'go' });
    for (const force of [undefined, 'true', 1]) {
      const res = await post('runs-in', { in: 'chat', force });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: expect.stringMatching(/cuts that turn off/) as string, working: true });
    }
    await recordStatusEvent(id, { kind: 'notification', message: 'Claude needs your permission to use Bash' });
    expect((await post('runs-in', { in: 'chat' })).status).toBe(409);
    expect(pool.disposePty).not.toHaveBeenCalled();
    expect(recorded()).toBe('terminal');
    expect(await (await post('runs-in', { in: 'chat', force: true })).json()).toEqual({ in: 'chat', how: 'restarted' });
  });

  it('the turn it cuts off is over in its record too: no hook says so, and it would wait for you for good', async () => {
    const asks = { tool: 'Bash', detail: 'npm test' };
    await recordStatusEvent(id, { kind: 'notification', message: 'Claude needs your permission to use Bash', request: asks });
    pool.ptyStopped.mockResolvedValueOnce(false); // it goes on, and so does what it asks
    expect((await post('runs-in', { in: 'chat', force: true })).status).toBe(502);
    expect(readStatus(id)).toMatchObject({ state: 'needs_input', request: asks });

    pool.ensurePty.mockImplementationOnce(async () => {
      expect(turnInProgress(readStatus(id))).toBe(false); // before the next one starts, whose turn it could be
      return HOST_URL;
    });
    expect(await (await post('runs-in', { in: 'chat', force: true })).json()).toEqual({ in: 'chat', how: 'restarted' });
    expect(readStatus(id)).toMatchObject({ state: 'idle', seen: true });
    expect(readStatus(id)?.request).toBeUndefined();
    expect(readStatus(id)?.stoppedAt).toBeUndefined();
  });

  it('in Chat, a message just sent counts, before any hook has told of its turn: asked first, not cut off or lost', async () => {
    saveHistory([s]);
    host.form = 'chat';
    await recordStatusEvent(id, { kind: 'prompt', prompt: 'go' });
    await recordStatusEvent(id, { kind: 'stop' });
    pool.chatAtWork.mockResolvedValue(true); // the host holds it
    const res = await post('runs-in', { in: 'terminal' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ working: true });
    expect(pool.chatAtWork).toHaveBeenCalledWith(id);
    expect(pool.disposePty).not.toHaveBeenCalled();
    expect(recorded()).toBe('chat');
    pool.chatAtWork.mockResolvedValue(false);
    expect(await (await post('runs-in', { in: 'terminal' })).json()).toEqual({ in: 'terminal', how: 'restarted' });
  });

  it('no hook of it has fired yet: its own process file says that it works or waits, and it is asked first too', async () => {
    host.pid = 2 ** 30; // above any real one
    expect(readStatus(id)).toBeNull();
    for (const state of ['busy', 'waiting']) {
      host.agents = [{ pid: host.pid, cwd: wt, state }];
      const res = await post('runs-in', { in: 'chat' });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ working: true });
    }
    expect(pool.disposePty).not.toHaveBeenCalled();
    expect(recorded()).toBe('terminal');
    host.agents = [{ pid: host.pid, cwd: wt, state: 'idle' }];
    expect(await (await post('runs-in', { in: 'chat' })).json()).toEqual({ in: 'chat', how: 'restarted' });
  });

  it('a turn its hooks never saw end is over once its agent says so (you stopped it): not in the way', async () => {
    await recordStatusEvent(id, { kind: 'prompt', prompt: 'go' });
    const pid = 2 ** 30; // above any real one: gone once its agent is stopped
    host.pid = pid;
    host.agents = [{ pid, cwd: wt, state: 'busy', stateAt: Date.now() + 1000 }];
    expect((await post('runs-in', { in: 'chat' })).status).toBe(409);
    host.agents = [{ pid, cwd: wt, state: 'idle', stateAt: Date.now() + 1000 }];
    expect(await (await post('runs-in', { in: 'chat' })).json()).toEqual({ in: 'chat', how: 'restarted' });
  });

  it('its turn is over, and something it started runs on in the background, which a switch would stop: asked first', async () => {
    await recordStatusEvent(id, { kind: 'prompt', prompt: 'go' });
    await recordStatusEvent(id, { kind: 'stop' });
    host.pid = 2 ** 30; // above any real one
    const asksFirst = async () => {
      const res = await post('runs-in', { in: 'chat' });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: expect.stringMatching(/in the background.*cuts that turn off/) as string, working: true });
    };
    // A command, or a workflow or an agent of it: `busy` since before its Stop.
    for (const state of ['shell', 'busy']) {
      host.agents = [{ pid: host.pid, cwd: wt, state, stateAt: Date.now() - 60_000 }];
      await asksFirst();
    }
    // Its process says it is idle, and its conversation names commands started since that process did.
    host.agents = [{ pid: host.pid, cwd: wt, state: 'idle', stateAt: Date.now() }];
    host.startedMs = Date.now() - 60_000;
    const commands = vi.spyOn(agentById('claude').conversation!, 'backgroundCommands').mockReturnValue(1);
    try {
      await asksFirst();
      expect(commands).toHaveBeenCalledWith(expect.objectContaining({ branch: s.branch }), host.startedMs);
      expect(pool.disposePty).not.toHaveBeenCalled();
      commands.mockReturnValue(0);
      expect(await (await post('runs-in', { in: 'chat' })).json()).toEqual({ in: 'chat', how: 'restarted' });
    } finally {
      commands.mockRestore();
    }
  });

  it('a switch that fails says what became of it, and is said everywhere: its agent may have been stopped and come back', async () => {
    pool.ensurePty.mockRejectedValueOnce(new Error('Claude Code is too old'));
    const failed = await post('runs-in', { in: 'chat' });
    expect(failed.status).toBe(502);
    expect(await errorOf(failed)).toMatch(/couldn't be started in Chat \(Claude Code is too old\); it stays in Terminal/);
    expect(recorded()).toBe('terminal');
    expect(events).toContain('sessions-changed');

    pool.ptyStopped.mockResolvedValueOnce(false);
    pool.ensurePty.mockClear();
    expect((await post('runs-in', { in: 'chat' })).status).toBe(502);
    expect(pool.ensurePty).not.toHaveBeenCalled(); // never two on one conversation
    expect(recorded()).toBe('terminal');
  });

  it('its agent ends as soon as it is started in Chat: said with why, and it runs in its terminal again', async () => {
    const starts: string[] = [];
    pool.ensurePty.mockImplementation(async () => (starts.push(recorded()), HOST_URL));
    pool.chatIsUp.mockRejectedValueOnce(new Error('Claude Code ended as soon as it was started: bad config'));
    const res = await post('runs-in', { in: 'chat' });
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toBe(
      "its agent couldn't be started in Chat (Claude Code ended as soon as it was started: bad config); it stays in Terminal, where its agent runs",
    );
    expect(starts).toEqual(['chat', 'terminal']);
    expect(recorded()).toBe('terminal');
  });

  it('its agent starts in neither form: recorded as stopped by Dirigent, so its terminal starts it again when opened', async () => {
    await recordStatusEvent(id, { kind: 'stop' });
    pool.ensurePty.mockRejectedValue(new Error('no'));
    expect((await post('runs-in', { in: 'chat' })).status).toBe(502);
    expect(readStatus(id)?.stoppedAt).toBeDefined();
  });

  it('its process outlives the stop (the host gives up waiting, and forgets it): nothing is started beside it', async () => {
    host.pid = process.pid; // one that runs
    waits.length = 0;
    const res = await post('runs-in', { in: 'chat' });
    expect(waits).toEqual([AGENT_END_MS]); // well past the 3 s the host waits: a busy machine takes that long
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toBe("its agent didn't stop; it stays in Terminal");
    expect(pool.ensurePty).not.toHaveBeenCalled();
    expect(recorded()).toBe('terminal');
  });

  it('a host that runs and can’t be asked: 502, and nothing is recorded or stopped, as if its agent didn’t run', async () => {
    pool.askPtyForm.mockRejectedValueOnce(new Error('the PTY host is busy'));
    const res = await post('runs-in', { in: 'chat' });
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toBe('the PTY host is busy');
    expect(recorded()).toBe('terminal');
    expect(pool.disposePty).not.toHaveBeenCalled();
  });

  it('refused while the session is being moved to another account; a switch here says so to that one', async () => {
    const a = new Hono();
    let moving = true;
    const { switching } = mountChatRoutes(a, { broadcast: () => {}, accountSwitching: (x) => x === id && moving });
    const refused = await post('runs-in', { in: 'chat' }, { a });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toMatch(/moved to another account right now/);
    expect(pool.disposePty).not.toHaveBeenCalled();
    expect(recorded()).toBe('terminal');

    moving = false;
    let during = false;
    pool.disposePty.mockImplementation(async () => void (during = switching(id)));
    expect((await post('runs-in', { in: 'chat' }, { a })).status).toBe(200);
    expect([during, switching(id)]).toEqual([true, false]);
  });

  it('refused while its agent is being restarted in place, which runs nowhere for that moment', async () => {
    const a = new Hono();
    mountChatRoutes(a, { broadcast: () => {}, restarting: (x) => x === id });
    host.form = null;
    const refused = await post('runs-in', { in: 'chat' }, { a });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toMatch(/being restarted right now/);
    expect(recorded()).toBe('terminal');
  });

  it('a message sent while it is being switched reaches its agent once it runs in Chat; in its terminal it is refused with that', async () => {
    const a = app();
    let sent!: Promise<Response>;
    pool.disposePty.mockImplementation(async () => void (sent = Promise.resolve(post('chat/message', { text: 'hi' }, { a }))));
    pool.ensurePty.mockImplementation(async () => {
      expect(pool.sendToChat).not.toHaveBeenCalled();
      host.form = recorded();
      return HOST_URL;
    });
    expect((await post('runs-in', { in: 'chat' }, { a })).status).toBe(200);
    expect(await (await sent).json()).toEqual({ how: 'sent' });
    expect(pool.sendToChat).toHaveBeenCalledExactlyOnceWith(id, { text: 'hi' });

    pool.sendToChat.mockClear();
    expect((await post('runs-in', { in: 'terminal' }, { a })).status).toBe(200);
    expect((await sent).status).toBe(409);
    expect(await errorOf(await sent)).toMatch(/^this session is in Terminal, not in Chat/);
    expect(pool.sendToChat).not.toHaveBeenCalled();
  });

  it('refusals: not a form, an unknown session, an agent that has no Chat, a Chat that cannot start here', async () => {
    for (const bad of [{}, { in: 'both' }, { in: 1 }, null]) expect((await post('runs-in', bad)).status).toBe(400);
    expect((await app().request('/api/sessions/nope/runs-in', { method: 'POST', body: '{"in":"chat"}' })).status).toBe(404);
    pool.chatStartRefusal.mockResolvedValueOnce('this PTY host is from before Chat');
    const old = await post('runs-in', { in: 'chat' });
    expect(old.status).toBe(409);
    expect(await old.json()).toEqual({ error: 'this PTY host is from before Chat' });
    await withoutChat(async () => expect((await post('runs-in', { in: 'chat' })).status).toBe(409));
    expect(pool.disposePty).not.toHaveBeenCalled();
  });

  it('one switch at a time for a session, over requests: the same again shares it, the other way is refused', async () => {
    const a = app();
    let release = () => {};
    pool.disposePty.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    const first = post('runs-in', { in: 'chat' }, { a });
    await vi.waitFor(() => expect(pool.disposePty).toHaveBeenCalledTimes(1));
    const again = post('runs-in', { in: 'chat' }, { a });
    expect((await post('runs-in', { in: 'terminal' }, { a })).status).toBe(409);
    release();
    expect(await (await first).json()).toEqual({ in: 'chat', how: 'restarted' });
    expect(await (await again).json()).toEqual({ in: 'chat', how: 'restarted' });
    expect(pool.disposePty).toHaveBeenCalledTimes(1);
  });
});

describe('every route', () => {
  const POSTS: Array<[string, unknown]> = [
    ['chat/ticket', {}],
    ['chat/message', { text: 'go' }],
    ['chat/answer', { askId: 'a', answer: 'allow' }],
    ['chat/stop', {}],
    ['chat/settings', { model: 'opus' }],
    ['chat/ask', { ask: 'context' }],
    ['chat/do', { do: 'stop-task', taskId: 'b1' }],
    ['chat/conversation', { id: CONVERSATION }],
    ['runs-in', { in: 'terminal', force: true }],
  ];

  it("never answers the host's token, or the address it follows an agent at itself", async () => {
    pool.sendToChat.mockResolvedValueOnce({ ok: false, why: 'gone' });
    write('first');
    const answers = [await (await get()).text()];
    for (const [route, body] of POSTS) answers.push(await (await post(route, body, { headers: { Origin: page } })).text());
    // Both starts ran: the message's, and the switch's.
    expect(pool.ensurePty).toHaveBeenCalledTimes(2);
    for (const answer of answers) expect(answer).not.toMatch(/HOST-TOKEN|token=/);
  });

  it('that changes anything is a POST, which refuseReason refuses from another site, as every route (§1.5)', async () => {
    for (const [route] of POSTS) expect((await app().request(`/api/sessions/${id}/${route}`)).status).toBe(404);
    const facts = { method: 'POST', host: '127.0.0.1:4000', origin: 'https://evil.example', secFetchSite: 'cross-site' };
    expect(refuseReason(facts, 4000)).not.toBeNull();
  });
});

const hasBuild = fs.existsSync(path.resolve(__dirname, '../../../dist/web/index.html'));
describe.skipIf(!hasBuild)('in dirigent web itself (startWebServer)', () => {
  let server: WebServerHandle | null = null;
  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it('has these routes, refuses them to another site, and gives a session in Chat no terminal', async () => {
    // As the pool does: a terminal asked for a session in Chat is refused, anything else gets its agent running.
    pool.ensurePty.mockImplementation(async (_id, extra) => {
      if ((extra as { terminal?: boolean } | undefined)?.terminal) throw new StartRefusedError(IN_CHAT);
      return HOST_URL;
    });
    write('first');
    server = await startWebServer({ dev: true });
    const ask = (at: string, body: unknown, origin: string) =>
      fetch(`${server!.url}api/${at}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify(body),
      });
    const own = new URL(server.url).origin;
    expect(await (await fetch(`${server.url}api/sessions/${id}/chat`)).json()).toMatchObject({ conversation: CONVERSATION, runs: 'chat' });

    for (const [at, body] of [
      ['message', { text: 'go' }],
      ['ask', { ask: 'mcp' }],
      ['do', { do: 'mcp-toggle', server: 'x', on: false }],
      ['conversation', { id: CONVERSATION }],
    ] as const)
      expect((await ask(`sessions/${id}/chat/${at}`, body, 'https://evil.example')).status, at).toBe(403);
    for (const told of [pool.sendToChat, pool.queryChat, pool.actInChat]) expect(told).not.toHaveBeenCalled();
    expect(await (await ask(`sessions/${id}/chat/message`, { text: 'go' }, own)).json()).toEqual({ how: 'sent' });

    for (const body of [{}, { force: true }, { attachOnly: true }]) {
      const refused = await ask(`terminals/${id}/ticket`, body, own);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ error: IN_CHAT, final: true });
    }
  }, 60_000);

  describe('whatever else stops and starts its agent, only one at a time', () => {
    let own: string;
    let account: string;
    /** Ends what is held, then all it was held for. */
    let letGo: () => void;
    let held: Promise<Response> | null;
    beforeEach(async () => {
      saveHistory([{ ...s, runsIn: undefined }]);
      host.form = 'terminal';
      letGo = () => {};
      held = null;
      account = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-routes-account-'));
      fs.writeFileSync(path.join(account, '.credentials.json'), '{}');
      saveConfig({ worktreesRoot: wt, repos: {}, groups: {}, copyFiles: [], claudeAccounts: { work: account } });
      // None of the jobs, and none of the dev server's refusals.
      server = await startWebServer({ lean: true });
      own = new URL(server.url).origin;
    });
    afterEach(async () => {
      letGo();
      await held;
      fs.rmSync(getConfigPath());
      fs.rmSync(account, { recursive: true, force: true });
    });
    const send = (at: string, body: unknown) =>
      fetch(`${server!.url}api/${at}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: own },
        body: JSON.stringify(body),
      });
    const switchForm = (to: string) => send(`sessions/${id}/runs-in`, { in: to });
    const refusedWith = async (res: Response) => [res.status, await errorOf(res)];

    it('its form is being switched: it isn’t moved to another account', async () => {
      pool.disposePty.mockImplementation(() => new Promise((resolve) => (letGo = resolve)));
      held = switchForm('chat');
      await vi.waitFor(() => expect(pool.disposePty).toHaveBeenCalled());
      expect(await refusedWith(await send(`sessions/${id}/account`, { to: 'work' }))).toEqual([
        409,
        expect.stringContaining('being switched between Terminal and Chat right now'),
      ]);
      expect(pool.haltPty).not.toHaveBeenCalled();
    }, 60_000);

    it('it is being moved to another account, or its agent restarted: its form isn’t switched', async () => {
      pool.haltPty.mockImplementation(() => new Promise((_resolve, reject) => (letGo = () => reject(new Error('enough')))));
      held = send(`sessions/${id}/account`, { to: 'work' });
      await vi.waitFor(() => expect(pool.haltPty).toHaveBeenCalled());
      expect(await refusedWith(await switchForm('chat'))).toEqual([409, expect.stringContaining('moved to another account right now')]);
      letGo();
      await held;

      pool.listHostPtys.mockResolvedValue([{ id, exited: false }]);
      pool.restartPty.mockImplementation(() => new Promise((resolve) => (letGo = resolve)));
      held = send('agents/restart', { ids: [id] });
      await vi.waitFor(() => expect(pool.restartPty).toHaveBeenCalled());
      expect(await refusedWith(await switchForm('chat'))).toEqual([409, expect.stringContaining('being restarted right now')]);
      expect(pool.disposePty).not.toHaveBeenCalled();
    }, 60_000);

    it('its terminal, opened while it is switched there, waits for it: its agent isn’t taken for one open in another terminal', async () => {
      saveHistory([s]);
      host.form = 'chat';
      await recordStatusEvent(id, { kind: 'prompt', prompt: 'go' });
      await recordStatusEvent(id, { kind: 'stop' }); // just now: the sign of one open somewhere
      pool.disposePty.mockImplementation(async () => {
        host.form = null;
        await new Promise<void>((resolve) => (letGo = resolve));
      });
      held = switchForm('terminal');
      await vi.waitFor(() => expect(host.form).toBeNull());
      const connects = () => send(`terminals/${id}/ticket`, {});
      /** What the relay says of it, until it closes. */
      const relayed = async () => {
        const ws = new WebSocket(`${server!.url.replace('http', 'ws')}ws/sessions/${encodeURIComponent(id)}/terminal`, { origin: own });
        const said: string[] = [];
        ws.on('message', (data) => said.push(String(data)));
        await once(ws, 'close');
        return said;
      };
      expect(await (await connects()).json()).toEqual({ fallback: true }); // no host to give a ticket here
      expect(await relayed()).toEqual([]);
      letGo();
      await held;
      // It is over, and its agent ran nowhere: one open elsewhere may have it.
      host.form = null;
      expect(await (await connects()).json()).toMatchObject({ elsewhere: { type: 'elsewhere' } });
      expect(await relayed()).toEqual([expect.stringContaining('"elsewhere"')]);
    }, 60_000);
  });
});
