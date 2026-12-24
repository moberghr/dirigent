// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  NOTHING_SAID,
  type ChatAbout,
  type ChatAnswer,
  type ChatAsk,
  type ChatFrame,
  type ChatSentState,
  type ChatState,
} from '../../src/core/chat/chat-live.js';
import type { ChatMessage } from '../../src/core/chat/chat-view.js';
import type { ChatPageWire } from '../../src/core/chat/chat-wire.js';
import type { SessionSummary } from '../../src/web/src/api/client.js';

/** A session in Chat as its page follows it: the pages of its conversation, and its agent straight from the PTY host. */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Stream {
  url: string | null;
  onOpen?: () => void;
  events: Record<string, (data: unknown) => void>;
}
const sse = vi.hoisted((): Stream => ({ url: null, events: {} }));
vi.mock('../../src/web/src/api/events.js', () => ({
  useSse: (url: string, on: Omit<Stream, 'url'>) => void Object.assign(sse, { url, ...on }),
}));

import { followChat, switchRunsIn } from '../../src/web/src/api/chat-api.js';
import { useChat, usePart, type Chat, type Told } from '../../src/web/src/hooks/use-chat.js';
import { draftOf, EMPTY_DRAFT, keepDraft, storedSent } from '../../src/web/src/state/chat.js';

const pass = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

// ---- dirigent web and the PTY host, which answer when they are told to ----

interface Asked {
  sessionId: string;
  /** The last part of its path: chat, ticket, message, … */
  what: string;
  query: Record<string, string>;
  body: unknown;
  done: boolean;
  say(body: unknown, status?: number): Promise<void>;
  /** The connection is lost before an answer comes. */
  lose(): Promise<void>;
}
let asked: Asked[] = [];
const fakeFetch = (address: string, init?: RequestInit) =>
  new Promise((resolve, reject) => {
    const url = new URL(address, 'http://127.0.0.1');
    const parts = url.pathname.split('/');
    const done = (how: () => void): Promise<void> => {
      call.done = true;
      how();
      return pass();
    };
    const call: Asked = {
      sessionId: parts[3],
      what: parts.at(-1)!,
      query: Object.fromEntries(url.searchParams),
      body: init?.body ? JSON.parse(init.body as string) : null,
      done: false,
      say: (body, status = 200) => done(() => resolve({ ok: status < 300, status, json: async () => body })),
      lose: () => done(() => reject(new TypeError('Failed to fetch'))),
    };
    asked.push(call);
  });
const open = (what: string) => asked.filter((a) => a.what === what && !a.done);
/** The one call of its kind that waits for its answer. */
function only(what: string): Asked {
  expect(open(what), `open calls: ${what}`).toHaveLength(1);
  return open(what)[0];
}

class FakeWs extends EventTarget {
  static made: FakeWs[] = [];
  closed = false;
  constructor(readonly url: string) {
    super();
    FakeWs.made.push(this);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.dispatchEvent(new Event('close'));
  }
  says(data: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}
const connected = () => FakeWs.made.filter((s) => !s.closed);
const frame = (f: ChatFrame) =>
  act(async () => {
    expect(connected()).toHaveLength(1);
    connected()[0].says(JSON.stringify(f));
  });
const dropped = () => act(async () => connected()[0].close());

// ---- What they say ----

const says = (at: number, text: string): ChatMessage => ({ at, records: [{ kind: 'text', text }] });
const yours = (at: number, text: string, id: string): ChatMessage => ({ at, id, records: [{ kind: 'you', text }] });
const page = (messages: ChatMessage[] = [], over: Partial<ChatPageWire> = {}): ChatPageWire => ({
  conversation: 'c1',
  messages,
  before: null,
  after: `after-${messages.at(-1)?.at ?? 0}`,
  more: false,
  reset: false,
  runs: 'chat',
  ...over,
});
const state = (over: Partial<ChatState> = {}): ChatState => ({
  work: 'idle',
  conversation: 'c1',
  live: null,
  asks: [],
  queued: 0,
  sent: [],
  model: null,
  mode: null,
  ...NOTHING_SAID,
  ...over,
});
const stateIs = (over: Partial<ChatState> = {}) => frame({ type: 'state', state: state(over) });
const ask = (id: string): ChatAsk => ({ id, at: '2026-12-23T10:00:00.000Z' }) as ChatAsk;
const ABOUT: ChatAbout = { models: [{ value: 'large', name: 'Large' }], modes: ['default'], commands: [{ name: 'compact' }] };

// ---- The page ----

let made = 0;
/** Each its own id, and its agent too: what is remembered of one is there in the next test. */
const newSession = (over: Partial<SessionSummary> = {}): SessionSummary => {
  made++;
  return { id: `s${made}`, agent: { id: `agent${made}`, name: 'Claude' }, ...over } as unknown as SessionSummary;
};

let root: Root;
let chat: Chat;
/** Every render, with the session it was for. */
let renders: Array<{ id: string; chat: Chat }> = [];
/** `useChat`, of the page as it is loaded now. */
let use = useChat;
function Page({ session }: { session: SessionSummary }) {
  chat = usePart(use(session), (all) => all);
  renders.push({ id: session.id, chat });
  return null;
}
const show = (session: SessionSummary | null) => act(async () => root.render(session && createElement(Page, { session })));
const changed = () => act(async () => sse.events['sessions-changed']({}));
let hidden = false;
const setHidden = (to: boolean) =>
  act(async () => {
    hidden = to;
    document.dispatchEvent(new Event('visibilitychange'));
  });

/** Answer the news it reads now, and those it looks for a moment later, with nothing new. `of`: in another conversation. */
async function nothingNew(of: Partial<ChatPageWire> = {}): Promise<void> {
  for (const wait of [0, 300]) {
    await pass(wait);
    while (open('chat').length) await only('chat').say(page([], { after: only('chat').query.after, ...of }));
  }
}
/** Show a session whose agent runs: its first page read, its agent followed, nothing asked any more. */
async function followed(session = newSession(), first = page([says(1, 'one')])): Promise<SessionSummary> {
  await show(session);
  await only('chat').say(first);
  await only('ticket').say({ url: `ws://host/${session.id}` });
  await stateIs();
  await nothingNew();
  asked = [];
  return session;
}
/** Show a session that sleeps. */
async function sleeping(session = newSession()): Promise<SessionSummary> {
  await show(session);
  await only('chat').say(page([says(1, 'one')], { runs: null }));
  await only('ticket').say({ none: true });
  expect(open('chat')).toEqual([]); // its page is read once
  asked = [];
  return session;
}
const texts = (of = chat) => of.items.map((i) => ('text' in i ? i.text : i.kind));
/** What you sent that isn't in the conversation, each with what is known of it. */
const sentAs = () => chat.pending.map((m) => `${m.text}: ${m.as}`);

/** The id of what was sent last with a text. */
const ids = new Map<string, string>();
const idOf = (text: string): string => ids.get(text)!;
async function send(text: string, pictures: Parameters<Chat['send']>[0]['pictures'] = []): Promise<void> {
  await act(async () => chat.send({ text, pictures }));
  ids.set(text, chat.pending.at(-1)!.id);
}
const posted = () => open('message').map((m) => (m.body as { text: string }).text);
/** What its agent says of what you sent, by the texts. */
const sentIs = (words: Record<string, ChatSentState>, over: Partial<ChatState> = {}) =>
  stateIs({ sent: Object.entries(words).map(([text, is]) => ({ id: idOf(text), is })), ...over });
/** One sent into a running turn, which waits for its end. */
async function sentWaiting(text: string): Promise<void> {
  await stateIs({ work: 'working' });
  await send(text);
  await sentIs({ [text]: 'waits' }, { work: 'working', queued: 1 });
  await only('message').say({ how: 'sent' });
  await nothingNew();
}

beforeEach(() => {
  use = useChat;
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fakeFetch);
  vi.stubGlobal('WebSocket', FakeWs);
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  hidden = false;
  asked = [];
  renders = [];
  FakeWs.made = [];
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await show(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a session that is shown', () => {
  it('asks for its newest page and a ticket at once', async () => {
    await show(newSession());
    expect(only('chat').query).toEqual({});
    expect(only('ticket')).toBeDefined();
    expect(chat).toMatchObject({ loaded: false, items: [], error: null, state: null, hasOlder: false });
    await only('chat').say(page([says(1, 'one')], { before: 'b1' }));
    expect(chat).toMatchObject({ loaded: true, hasOlder: true, runs: 'chat' });
    expect(texts()).toEqual(['one']);
  });

  it('is told what its agent does and what it can be told', async () => {
    await followed();
    await frame({ type: 'about', about: ABOUT });
    await stateIs({ work: 'working', asks: [ask('a1')], model: 'large-1' });
    expect(chat).toMatchObject({
      state: { work: 'working', model: 'large-1' },
      about: ABOUT,
      asks: [{ id: 'a1' }],
      runs: 'chat',
      ended: null,
    });
  });

  it('says whether its agent was heard, or that none is there: until then nobody knows what it does', async () => {
    const answers = [
      [{ url: 'ws://host/1' }, () => stateIs({ work: 'working' }), 'working'],
      [{ none: true }, () => pass(), undefined],
      [{ fallback: true }, () => only('chat').say(page([], { runs: null })), undefined],
    ] as const;
    for (const [ticket, then, work] of answers) {
      const session = newSession();
      for (const _again of [false, true]) {
        asked = [];
        await show(session);
        await only('chat').say(page([says(1, 'one')]));
        expect(chat.heard).toBe(false);
        await only('ticket').say(ticket);
        await then();
        expect([chat.heard, chat.state?.work], JSON.stringify(ticket)).toEqual([true, work]);
        await nothingNew();
        await show(null);
      }
    }
    asked = [];
    await show(newSession());
    await only('ticket').say({ error: "The PTY host isn't there" }, 502);
    expect(chat.heard).toBe(false);
  });

  it('what came before it was followed is read once more', async () => {
    await show(newSession());
    await only('chat').say(page([says(1, 'one')]));
    await only('ticket').say({ url: 'ws://host/1' });
    expect(open('chat')).toEqual([]);
    await stateIs();
    expect(only('chat').query).toEqual({ after: 'after-1' });
  });

  it('ignores what is no frame, or one it does not know', async () => {
    await followed();
    const before = chat;
    await act(async () => {
      for (const data of ['not json', 'null', '7', '{"type":"later"}', new ArrayBuffer(2)]) connected()[0].says(data);
    });
    expect(chat).toBe(before);
    expect(connected()).toHaveLength(1);
  });

  it('text is drawn once per animation frame, and neither it nor a state makes a new list of items', async () => {
    await followed();
    const { items } = chat;
    await stateIs({ work: 'working', live: { kind: 'text', text: '' } });
    renders = [];
    for (const text of ['Hel', 'lo ', 'there']) await frame({ type: 'text', text });
    expect(renders).toEqual([]);
    await pass(20);
    expect(renders).toHaveLength(1);
    expect(chat.live).toEqual({ kind: 'text', text: 'Hello there' });
    expect(chat.items).toBe(items);
  });

  it('text gathered when a state comes is not drawn twice', async () => {
    await followed();
    await stateIs({ work: 'working', live: { kind: 'text', text: 'Hel' } });
    await frame({ type: 'text', text: 'lo' });
    await stateIs({ work: 'working', live: { kind: 'text', text: 'Hello' }, queued: 1 });
    await pass(20);
    expect(chat.live?.text).toBe('Hello');
  });

  it('text gives way to its message, and goes when that does not come', async () => {
    await followed();
    await stateIs({ work: 'working', live: { kind: 'text', text: 'Done.' } });
    await frame({ type: 'entry' });
    await stateIs({ work: 'working' });
    expect(chat.live?.text).toBe('Done.');
    renders = [];
    await only('chat').say(page([says(2, 'Done.')]));
    expect(renders.map((r) => [r.chat.live?.text, texts(r.chat)])).toEqual([[undefined, ['one', 'Done.']]]);
    await nothingNew();

    await stateIs({ work: 'working', live: { kind: 'text', text: 'Lost' } });
    await stateIs({ work: 'working' });
    await pass(1900);
    expect(chat.live?.text).toBe('Lost');
    await pass(200);
    expect(chat.live).toBeNull();
  });

  it('text stays as long as the news cannot be read: it is all there is of that reply', async () => {
    await followed();
    await stateIs({ work: 'working', live: { kind: 'text', text: 'Done.' } });
    await frame({ type: 'entry' });
    await stateIs({ work: 'working' });
    await pass(5000); // one read that takes long
    expect(chat.live?.text).toBe('Done.');
    await only('chat').lose();
    for (let i = 0; i < 3; i++) {
      await pass(10_000);
      await only('chat').lose();
    }
    expect(chat.live?.text).toBe('Done.');
    await act(async () => chat.retry());
    await only('chat').say(page([says(2, 'Done.')]));
    expect([chat.live, texts()]).toEqual([null, ['one', 'Done.']]);
  });
});

describe('its news', () => {
  it('are read at each entry, after what is there, and once more a moment later', async () => {
    await followed();
    await frame({ type: 'entry' });
    expect(only('chat').query).toEqual({ after: 'after-1' });
    await only('chat').say(page([says(2, 'two')]));
    expect(texts()).toEqual(['one', 'two']);
    // The agent may say it a moment before it stands in the file.
    await pass(300);
    expect(only('chat').query).toEqual({ after: 'after-2' });
    await only('chat').say(page([says(3, 'three')]));
    expect(texts()).toEqual(['one', 'two', 'three']);
    await pass(5000);
    expect(open('chat')).toEqual([]);
  });

  it('asked for while they are read are read once more after it, not once each', async () => {
    await followed();
    for (let i = 0; i < 4; i++) await frame({ type: 'entry' });
    await only('chat').say(page([says(2, 'two')]));
    await only('chat').say(page([says(3, 'three')]));
    expect(open('chat')).toEqual([]);
    expect(texts()).toEqual(['one', 'two', 'three']);
  });

  it('are read on while there is more', async () => {
    await followed();
    await frame({ type: 'entry' });
    await only('chat').say(page([says(2, 'two')], { more: true }));
    expect(only('chat').query).toEqual({ after: 'after-2' });
    await only('chat').say(page([says(3, 'three')]));
    expect(open('chat')).toEqual([]);
    expect(texts()).toEqual(['one', 'two', 'three']);
  });

  it('of another conversation (a /clear) take the place of the old one, and an older page of that is thrown away', async () => {
    await followed(newSession(), page([says(5, 'old')], { before: 'b5' }));
    act(() => chat.loadOlder());
    const older = only('chat');
    expect(older.query).toEqual({ before: 'b5' });
    // The agent names another conversation than the one that is shown.
    await stateIs({ work: 'working', conversation: 'c2' });
    const news = open('chat').find((c) => c !== older)!;
    await news.say(page([says(1, 'new')], { conversation: 'c2', reset: true, before: 'b1' }));
    expect(texts()).toEqual(['new']);
    await older.say(page([says(4, 'older')]));
    expect(texts()).toEqual(['new']);
    expect(chat).toMatchObject({ loadingOlder: false, hasOlder: true });
  });

  it('that cannot be read say why, are tried again after waits that grow, and at once when asked', async () => {
    await show(newSession());
    await only('ticket').say({ none: true });
    await only('chat').lose();
    expect(chat).toMatchObject({ loaded: false, error: "dirigent web didn't answer" });
    await pass(1000);
    await only('chat').say({ error: 'The conversation is on a disk that is away' }, 500);
    expect(chat.error).toBe('The conversation is on a disk that is away');
    await pass(1900);
    expect(open('chat')).toEqual([]);
    await pass(100);
    await only('chat').say(null, 503);
    expect(chat.error).toBe('dirigent web answered 503');
    act(() => chat.retry());
    await only('chat').say(page([says(1, 'one')], { runs: null }));
    expect(chat).toMatchObject({ loaded: true, error: null });
    asked = [];
    await pass(60_000);
    expect(open('chat')).toEqual([]);
  });

  it('that cannot be read are not tried while the page is hidden, and at once when it is shown again', async () => {
    await show(newSession());
    await only('ticket').say({ none: true });
    await setHidden(true);
    await only('chat').lose();
    await pass(60_000);
    expect(open('chat')).toEqual([]);
    await setHidden(false);
    await only('chat').say(page([says(1, 'one')]));
    expect(chat).toMatchObject({ loaded: true, error: null });
  });
});

describe('older messages', () => {
  it('are read once at a time, before what is there', async () => {
    await followed(newSession(), page([says(5, 'five')], { before: 'b5' }));
    act(() => {
      chat.loadOlder();
      chat.loadOlder();
    });
    expect(chat.loadingOlder).toBe(true);
    await only('chat').say(page([says(4, 'four')], { before: null }));
    expect(texts()).toEqual(['four', 'five']);
    expect(chat).toMatchObject({ loadingOlder: false, hasOlder: false });
    act(() => chat.loadOlder());
    expect(open('chat')).toEqual([]);
  });
  it('that cannot be read say why, until they are', async () => {
    await followed(newSession(), page([says(5, 'five')], { before: 'b5' }));
    act(() => chat.loadOlder());
    await only('chat').lose();
    expect(chat).toMatchObject({ loadingOlder: false, hasOlder: true, error: "dirigent web didn't answer" });
    act(() => chat.retry());
    expect(open('chat').map((c) => c.query)).toEqual([{ after: 'after-5' }, { before: 'b5' }]);
    await open('chat')[1].say(page([says(4, 'four')]));
    expect(chat.error).toBeNull();
    expect(texts()).toEqual(['four', 'five']);
  });
  it('of a conversation that is another by now: the news are read, which say so', async () => {
    await followed(newSession(), page([says(5, 'five')], { before: 'b5' }));
    act(() => chat.loadOlder());
    const another = page([says(1, 'new')], { conversation: 'c2', reset: true });
    await only('chat').say(another);
    expect(texts()).toEqual(['five']);
    expect(only('chat').query).toEqual({ after: 'after-5' });
    await only('chat').say(another);
    expect(texts()).toEqual(['new']);
  });
});

describe('the connection to its agent', () => {
  /** How long after now it asks for a ticket. */
  const nextAskIn = async (): Promise<number> => {
    for (let ms = 0; ms <= 60_000; ms += 500) {
      if (open('ticket').length) return ms;
      await pass(500);
    }
    return Infinity;
  };

  it('is made again with a new ticket, after waits that grow up to 30 s', async () => {
    await followed();
    await dropped();
    expect(chat.error).toBeNull();
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      waits.push(await nextAskIn());
      await only('ticket').say({ error: "The PTY host isn't there" }, 502);
      expect(chat.error).toBe("The PTY host isn't there");
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
    // Try again asks now, not when that wait is over.
    act(() => chat.retry());
    await only('chat').say(page([], { after: 'after-1' }));
    await only('ticket').say({ url: 'ws://host/again' });
    await stateIs({ work: 'working' });
    expect(chat).toMatchObject({ error: null, state: { work: 'working' } });
    // It worked: the next one starts at the first wait again, and the news were read.
    expect(only('chat').query).toEqual({ after: 'after-1' });
    // And that wait is over with nothing asked: the page is connected.
    await nothingNew();
    await pass(30_000);
    expect(open('ticket')).toEqual([]);
    await dropped();
    expect(await nextAskIn()).toBe(1000);
  });

  it('that ends before it says anything says so, and counts as failed', async () => {
    await show(newSession());
    await only('ticket').say({ url: 'ws://host/1' });
    await dropped();
    expect(chat.error).toBe("the PTY host didn't let this page follow its agent");
    await nextAskIn();
    await only('ticket').say({ url: 'ws://host/2' });
    await dropped();
    expect(await nextAskIn()).toBe(2000);
  });

  it('is not made while the page is hidden, and at once when it is shown again', async () => {
    await followed();
    await setHidden(true);
    await dropped();
    await pass(120_000);
    await changed();
    await pass(2000);
    expect(asked).toEqual([]);
    await setHidden(false);
    expect(only('ticket')).toBeDefined();
  });

  it('is made at once when something changed, whatever the wait has grown to', async () => {
    await followed();
    await dropped();
    for (let i = 0; i < 5; i++) {
      await nextAskIn();
      await only('ticket').lose();
    }
    await pass(5000);
    await changed();
    await pass();
    expect(only('ticket')).toBeDefined();
  });

  it('without an agent: asked again when something changed, at most once a second', async () => {
    await sleeping();
    expect(sse.url).toBe('/events');
    expect(chat).toMatchObject({ state: null, runs: null, error: null });
    await pass(60_000);
    expect(asked).toEqual([]);
    // The stream that says so is back: what it said meanwhile is lost.
    await act(async () => sse.onOpen?.());
    await pass();
    await only('ticket').say({ none: true });
    await pass(1000);
    await changed();
    await pass();
    await only('ticket').say({ none: true });
    for (let i = 0; i < 5; i++) await changed();
    await pass(900);
    expect(open('ticket')).toEqual([]);
    await pass(100);
    // Changed while it is asked: its answer may be from before.
    await changed();
    await only('ticket').say({ none: true });
    await pass(1000);
    await only('ticket').say({ url: 'ws://host/1' });
    await stateIs({ work: 'starting' });
    expect(chat).toMatchObject({ state: { work: 'starting' }, runs: 'chat' });
  });

  it('without an agent: a change while it is asked has it asked once more, and not again and again', async () => {
    await show(newSession());
    await only('chat').say(page([says(1, 'one')], { runs: null }));
    await changed();
    await only('ticket').say({ none: true });
    await pass(1000);
    await only('ticket').say({ none: true });
    await pass(60_000);
    expect(asked.filter((a) => a.what === 'ticket')).toHaveLength(2);
  });

  it('that failed says why only until it is heard that no agent runs', async () => {
    await show(newSession());
    await only('chat').say(page([says(1, 'one')], { runs: null }));
    await only('ticket').lose();
    expect(chat.error).toBe("dirigent web didn't answer");
    await nextAskIn();
    await only('ticket').say({ none: true });
    expect(chat.error).toBeNull();
  });

  it('without an agent, how it runs instead is read again: it may be in a terminal by now', async () => {
    await sleeping();
    await changed();
    await pass(1000);
    await only('ticket').say({ none: true });
    await only('chat').say(page([says(2, 'from the terminal')], { runs: 'terminal' }));
    expect(chat.runs).toBe('terminal');
    expect(texts()).toEqual(['one', 'from the terminal']);
  });

  it('an agent that ended by itself says why, and so does a ticket, until one runs again', async () => {
    const session = await followed();
    await stateIs({ work: 'ended', reason: 'It crashed' });
    await dropped();
    expect(chat).toMatchObject({ state: null, ended: 'It crashed', runs: null });
    await nextAskIn();
    await only('ticket').say({ none: true });
    expect(chat.ended).toBe('It crashed');

    await show(null);
    asked = [];
    await show(session);
    expect(chat.ended).toBeNull();
    await only('ticket').say({ none: true, ended: 'It ran out of memory' });
    expect(chat.ended).toBe('It ran out of memory');
    await pass(1000);
    await changed();
    await pass();
    await only('ticket').say({ url: 'ws://host/2' });
    await stateIs({ work: 'starting' });
    expect(chat.ended).toBeNull();
  });

  it('a host that has none by now closes it, and is asked again when something changed', async () => {
    await followed();
    const [socket] = connected();
    await frame({ type: 'none' });
    expect(socket.closed).toBe(true);
    expect(chat.state).toBeNull();
    await pass(60_000);
    expect(open('ticket')).toEqual([]);
    await changed();
    await pass();
    expect(only('ticket')).toBeDefined();
  });

  it('where there is nothing to follow, the page is read at each change and says what the agent does', async () => {
    const doing = (text: string | null) => ({
      live: { state: state({ work: 'working', live: text === null ? null : { kind: 'text', text } }), about: ABOUT },
    });
    await show(newSession());
    await only('chat').say(page([says(1, 'one')], doing('Do')));
    await only('ticket').say({ fallback: true });
    await only('chat').say(page([], doing('Done')));
    expect(chat).toMatchObject({ live: { text: 'Done' }, state: { work: 'working' }, about: ABOUT });
    renders = [];
    await changed();
    await only('chat').say(page([says(2, 'Done.')], doing(null)));
    expect(renders.map((r) => [r.chat.live, texts(r.chat)])).toEqual([[null, ['one', 'Done.']]]);
    expect(FakeWs.made).toEqual([]);
    expect(open('ticket')).toEqual([]);

    await changed();
    await only('chat').say(page([], { runs: null }));
    expect(chat.state).toBeNull();
  });
});

describe('what you sent', () => {
  /** The rest of the 30 s after which nothing known of a message is said, a moment before they are over. */
  const almost30s = (since: number) => pass(since + 30_000 - Date.now() - 1);

  it('is there at once, until the conversation has it', async () => {
    await followed();
    await send('hello', [{ id: 'p1', url: 'data:1' }]);
    expect(chat.pending).toMatchObject([{ text: 'hello', pictures: [{ id: 'p1', url: 'data:1' }], as: 'sending' }]);
    expect(only('message').body).toEqual({ text: 'hello', id: idOf('hello'), images: ['p1'] });
    await sentIs({ hello: 'taken' }, { work: 'working' });
    await only('message').say({ how: 'sent' });
    expect(sentAs()).toEqual(['hello: taken']);
    renders = [];
    await only('chat').say(page([yours(2, 'hello', idOf('hello'))]));
    expect(renders.map((r) => [r.chat.pending.length, texts(r.chat)])).toEqual([[0, ['one', 'hello']]]);
    expect(open('message')).toEqual([]);
  });

  it('is posted at once and in order, also to one that sleeps: its agent is followed as it starts, and says what it does with each', async () => {
    await sleeping();
    await send('first');
    await send('second');
    expect(posted()).toEqual(['first', 'second']);
    expect(sentAs()).toEqual(['first: sending', 'second: sending']);
    await open('message')[0].say({ how: 'started' });
    await only('ticket').say({ url: 'ws://host/1' });
    await sentIs({ first: 'taken', second: 'waits' }, { work: 'working', queued: 1 });
    await only('message').say({ how: 'sent' });
    expect(sentAs()).toEqual(['first: taken', 'second: waits']);
  });

  it('refused, it stays where you sent it with the reason, and so do two behind it: nothing is in the box, or sent by itself', async () => {
    const session = await sleeping();
    for (const text of ['first', 'second', 'third']) await send(text);
    while (open('message').length) await open('message')[0].say({ error: `no agent` }, 502);
    await nothingNew();
    await pass(60_000);
    expect(sentAs()).toEqual(['first: refused', 'second: refused', 'third: refused']);
    expect(chat.pending.map((m) => m.refused)).toEqual(['no agent', 'no agent', 'no agent']);
    expect(draftOf(session.id)).toEqual(EMPTY_DRAFT);
    expect(asked.filter((a) => a.what === 'message')).toHaveLength(3);
    // What dirigent web could not say for sure is right when the conversation says otherwise.
    await changed();
    await pass();
    await only('ticket').say({ url: 'ws://host/1' });
    await stateIs();
    await only('chat').say(page([yours(2, 'second', idOf('second'))]));
    expect(sentAs()).toEqual(['first: refused', 'third: refused']);
  });

  it('with its answer lost: that is no refusal, and it isn’t sent twice. The conversation says it, or after 30 s that nothing is known', async () => {
    for (const has of [true, false]) {
      await followed();
      const at = Date.now();
      await send('hello');
      await only('message').lose();
      await nothingNew();
      expect(sentAs()).toEqual(['hello: sending']);
      await almost30s(at);
      expect([sentAs(), open('chat')]).toEqual([['hello: sending'], []]);
      await pass(1);
      expect(sentAs()).toEqual(['hello: sending']); // it may be in the file
      await only('chat').say(page(has ? [yours(2, 'hello', idOf('hello'))] : [], { after: 'after-2' }));
      expect(sentAs()).toEqual(has ? [] : ['hello: unknown']);
      await pass(60_000);
      expect(open('chat')).toEqual([]);
      expect(asked.filter((a) => a.what === 'message')).toHaveLength(1);
    }
  });

  it('without any answer yet, after 30 s nothing is known of it either; what is heard later counts', async () => {
    await sleeping();
    await send('hello');
    await pass(30_000);
    await only('chat').say(page([], { after: 'after-1' }));
    expect(sentAs()).toEqual(['hello: unknown']);
    await only('message').say({ how: 'started' });
    await only('ticket').say({ url: 'ws://host/1' });
    await sentIs({ hello: 'taken' }, { work: 'working' });
    expect(sentAs()).toEqual(['hello: taken']);
  });

  it('stays as it is while the news can’t be read', async () => {
    await followed();
    await sentWaiting('hello');
    await sentIs({ hello: 'lost' });
    await pass(300);
    for (const wait of [1000, 2000, 4000]) {
      await only('chat').lose();
      expect(sentAs()).toEqual(['hello: sending']);
      await pass(wait);
    }
    await only('chat').say(page([], { after: 'after-1' }));
    expect(sentAs()).toEqual(['hello: lost']);
  });

  it('with dirigent web gone, after 30 s nothing is known of it, though the news can’t be read; back again, they say it', async () => {
    const session = await followed();
    const lost = async () => {
      for (const what of ['message', 'chat', 'ticket']) for (const call of open(what)) await call.lose();
    };
    const at = Date.now();
    await send('hello');
    await lost();
    while (Date.now() < at + 29_900) {
      await pass(100);
      await lost();
    }
    expect(sentAs()).toEqual(['hello: sending']);
    await pass(100);
    await lost();
    expect(sentAs()).toEqual(['hello: unknown']);
    renders = [];
    for (let i = 0; i < 100; i++) {
      await pass(1000);
      await lost();
    }
    expect(renders).toEqual([]); // nothing new to say
    act(() => chat.retry());
    await only('chat').say(page([yours(2, 'hello', idOf('hello'))]));
    expect(sentAs()).toEqual([]);
    // Nothing is asked for a session nobody shows any more.
    await send('again');
    await lost();
    await show(newSession());
    asked = [];
    await pass(60_000);
    expect(asked.filter((a) => a.sessionId === session.id)).toEqual([]);
  });

  it('done, it goes once the news were read since, though the conversation never has it (a command that leaves no line)', async () => {
    await followed();
    await send('/context');
    await sentIs({ '/context': 'taken' }, { work: 'working' });
    await only('message').say({ how: 'sent' });
    await nothingNew();
    expect(sentAs()).toEqual(['/context: taken']);
    await sentIs({ '/context': 'done' });
    await only('chat').say(page([], { after: 'after-1' }));
    expect(sentAs()).toEqual(['/context: taken']); // not in the file, or not yet
    await pass(300);
    await only('chat').say(page([], { after: 'after-1' }));
    expect(sentAs()).toEqual([]);
    await pass(60_000);
    expect(open('chat')).toEqual([]);
  });

  it('lost while its agent goes on, or in the last thing that one said: so it is, unless the conversation has it', async () => {
    for (const over of [{ work: 'working' }, { work: 'ended', reason: 'It crashed' }] as const) {
      for (const has of [false, true]) {
        const session = await followed();
        await sentWaiting('hello');
        await sentIs({ hello: 'lost' }, over);
        await pass(300);
        await nothingNew(has ? { messages: [yours(2, 'hello', idOf('hello'))], after: 'after-2' } : {});
        expect(sentAs(), `${over.work}, ${has}`).toEqual(has ? [] : ['hello: lost']);
        expect(draftOf(session.id)).toEqual(EMPTY_DRAFT);
      }
    }
  });

  it('is in the conversation it was taken in, before a /clear or after it', async () => {
    await followed();
    await stateIs({ work: 'working' });
    for (const text of ['commit it', '/clear', 'do X', 'then Y']) await send(text);
    while (open('message').length) await open('message')[0].say({ how: 'sent' });
    await sentIs(
      { 'commit it': 'done', '/clear': 'done', 'do X': 'taken', 'then Y': 'waits' },
      { work: 'working', conversation: 'c2', queued: 1 },
    );
    const inNew = { conversation: 'c2', after: 'after-9' };
    await only('chat').say(page([yours(9, 'do X', idOf('do X'))], { ...inNew, reset: true }));
    await nothingNew(inNew);
    expect(sentAs()).toEqual(['then Y: waits']);
    expect(texts()).toEqual(['do X']);
  });

  it('is not known to another agent that took its agent’s place unheard (the PTY host was restarted), nor when none is there', async () => {
    for (const there of [true, false]) {
      await followed();
      const at = Date.now();
      await sentWaiting('hello');
      await dropped();
      expect(sentAs()).toEqual(['hello: waits']); // the last that is known
      await pass(1000);
      if (there) {
        await only('ticket').say({ url: 'ws://host/another' });
        await stateIs({ work: 'starting', conversation: null });
      } else await only('ticket').say({ none: true });
      await nothingNew();
      expect(sentAs(), String(there)).toEqual(['hello: sending']);
      await almost30s(at);
      expect(open('chat')).toEqual([]);
      await pass(1);
      await only('chat').say(page([], { after: 'after-1' }));
      expect(sentAs(), String(there)).toEqual(['hello: unknown']);
    }
  });

  it('two that waited, taken together, are both there with the one message that says them', async () => {
    await followed();
    await stateIs({ work: 'working' });
    for (const text of ['rename the button', 'and its test']) await send(text);
    await sentIs({ 'rename the button': 'waits', 'and its test': 'waits' }, { work: 'working', queued: 2 });
    expect(sentAs()).toEqual(['rename the button: waits', 'and its test: waits']);
    await sentIs({ 'rename the button': 'taken', 'and its test': 'taken' }, { work: 'working' });
    await frame({ type: 'entry' });
    await only('chat').say(page([yours(5, 'rename the button\nand its test', idOf('and its test'))]));
    expect(sentAs()).toEqual([]);
  });

  it('taken together with one from elsewhere (another window, a note), whose id that message has: it is there, whatever its agent does then', async () => {
    const together = page([yours(5, 'rename the button\na note', 'the id of the note')]);
    for (const then of ['works on', 'crashes', 'sleeps when you are back'] as const) {
      const session = await followed();
      await sentWaiting('rename the button');
      if (then === 'sleeps when you are back') {
        await show(newSession());
        asked = [];
        await show(session);
        await only('chat').say(together);
        await only('ticket').say({ none: true });
      } else {
        await sentIs({ 'rename the button': 'taken' }, { work: 'working' });
        await frame({ type: 'entry' });
        await only('chat').say(together);
        if (then === 'crashes') await sentIs({ 'rename the button': 'lost' }, { work: 'ended', reason: 'It crashed' });
      }
      expect(sentAs(), then).toEqual([]);
      expect(storedSent(session.id), then).toEqual([]);
      await nothingNew();
    }
  });

  it('still waiting, or lost, it stays when a message from elsewhere has the same line: it isn’t in that one', async () => {
    for (const is of ['waits', 'lost'] as const) {
      const session = await followed();
      await sentWaiting('run the tests');
      if (is === 'lost') {
        await sentIs({ 'run the tests': is }, { work: 'working' });
        await nothingNew();
      }
      await frame({ type: 'entry' });
      await only('chat').say(page([yours(5, 'In api:\nrun the tests\nthen report', 'the id of the note')]));
      expect(sentAs()).toEqual([`run the tests: ${is}`]);
      expect(storedSent(session.id), is).toHaveLength(1);
      await nothingNew();
    }
  });

  it('waiting when the connection to its agent was lost, it is there with one from elsewhere all the same: that it waits is old by now', async () => {
    await followed();
    await sentWaiting('rename the button');
    await dropped();
    await send('then push');
    await only('message').say({ how: 'sent' });
    const together = page([yours(5, 'rename the button\na note', 'the id of the note')]);
    await only('chat').say(together); // before the new connection says anything
    expect(sentAs()).toEqual(['then push: sending']);
    await only('ticket').say({ url: 'ws://host/again' });
    await sentIs({ 'rename the button': 'taken', 'then push': 'waits' }, { work: 'working', queued: 1 });
    expect(sentAs()).toEqual(['then push: waits']);
  });

  it('what is said of it while the news are read counts from the next read on: this one may have begun before it was in the file', async () => {
    for (const [is, shown] of [
      ['lost', 'sending'],
      ['done', 'taken'],
    ] as const) {
      await followed();
      await send('hello');
      await sentIs({ hello: 'taken' }, { work: 'working' });
      await only('message').say({ how: 'sent' });
      await only('chat').say(page([], { after: 'after-1' }));
      await pass(300);
      const began = only('chat');
      await sentIs({ hello: is }, { work: 'working' });
      await began.say(page([], { after: 'after-1' }));
      expect(sentAs(), is).toEqual([`hello: ${shown}`]);
      await pass(300);
      await only('chat').say(page([yours(2, 'hello', idOf('hello'))]));
      expect(sentAs(), is).toEqual([]);
    }
  });

  it('what became of it is looked for a moment later, also while nothing is known of another, which is looked for after its 30 s', async () => {
    await followed();
    await send('first');
    await send('second');
    await open('message')[1].say({ how: 'sent' });
    await nothingNew();
    await sentIs({ second: 'lost' }, { work: 'working' });
    await nothingNew();
    expect(sentAs()).toEqual(['first: sending', 'second: lost']);
  });

  describe('and the page', () => {
    /** The page loaded again, or a new window: nothing is in its memory. The old one is gone, and hears only of its own requests. */
    const loadedAgain = async (session: SessionSummary): Promise<void> => {
      await show(null);
      vi.resetModules();
      ({ useChat: use } = await import('../../src/web/src/hooks/use-chat.js'));
      asked = [];
      await show(session);
    };

    it.each(['before', 'after'])(
      'loaded again while the first starts its agent, both requests rejected %s it is gone: nothing changed',
      async (when) => {
        const session = await sleeping();
        await send('first');
        await send('second');
        const requests = open('message');
        const reject = async () => {
          for (const r of requests) await r.lose();
        };
        if (when === 'before') await reject();
        await loadedAgain(session);
        if (when === 'after') await reject();
        await only('chat').say(page([says(1, 'one')], { runs: null }));
        await only('ticket').say({ url: 'ws://host/1' });
        expect(sentAs()).toEqual(['first: sending', 'second: sending']);
        await sentIs({ first: 'taken', second: 'waits' }, { work: 'working', queued: 1 });
        expect(sentAs()).toEqual(['first: taken', 'second: waits']);
        await only('chat').say(page([yours(2, 'first', idOf('first'))]));
        expect(sentAs()).toEqual(['second: waits']);
        expect(asked.filter((a) => a.what === 'message')).toEqual([]);
        expect(sessionStorage.length).toBe(0); // nothing in the box
      },
    );

    it('closed, its window gone: a new one has them, with what became of each', async () => {
      const session = await followed();
      await sentWaiting('hello');
      await send('refused', [{ id: 'p1', url: 'blob:1' }]);
      await only('message').say({ error: 'no' }, 409);
      sessionStorage.clear();
      await loadedAgain(session);
      expect(chat.pending).toMatchObject([
        { text: 'hello', as: 'sending' },
        { text: 'refused', as: 'refused', refused: 'no', pictures: [{ id: 'p1' }] },
      ]);
      expect(chat.pending[1].pictures[0].url).toBeUndefined(); // it went with its page
      await only('chat').say(page([says(1, 'one')]));
      await only('ticket').say({ url: 'ws://host/again' });
      await sentIs({ hello: 'lost' });
      await nothingNew();
      expect(sentAs()).toEqual(['hello: lost', 'refused: refused']);
    });

    it('loaded again long after: it isn’t said that nothing is known before its agent was asked', async () => {
      const session = await followed();
      await sentWaiting('hello');
      await pass(300_000);
      await loadedAgain(session);
      await only('chat').say(page([says(1, 'one')]));
      await pass(10_000);
      expect(open('chat')).toEqual([]);
      await only('ticket').say({ url: 'ws://host/again' });
      await sentIs({ hello: 'waits' }, { work: 'working', queued: 1 });
      expect(renders.flatMap((r) => r.chat.pending.map((m) => m.as))).not.toContain('unknown');
      expect(sentAs()).toEqual(['hello: waits']);
    });

    it('loaded again long after, and its agent can’t be asked: then nothing is known', async () => {
      const session = await followed();
      await sentWaiting('hello');
      await pass(300_000);
      await loadedAgain(session);
      await only('chat').say(page([says(1, 'one')]));
      await only('ticket').say({ error: "The PTY host isn't there" }, 502);
      await nothingNew();
      expect(sentAs()).toEqual(['hello: unknown']);
    });

    it('its older messages count too, once they are loaded', async () => {
      const session = await followed();
      await sentWaiting('hello');
      await pass(300_000);
      await loadedAgain(session);
      await only('chat').say(page([says(90, 'the end of a long reply')], { before: 'b90' }));
      await only('ticket').say({ url: 'ws://host/another' });
      await stateIs();
      await nothingNew();
      expect(sentAs()).toEqual(['hello: unknown']);
      act(() => chat.loadOlder());
      await only('chat').say(page([yours(2, 'hello', idOf('hello'))]));
      expect(sentAs()).toEqual([]);
      expect(localStorage.length).toBe(0);
    });

    it('shows another session meanwhile: what became of it there is said when you are back', async () => {
      const session = await followed();
      await sentWaiting('waits');
      await send('refused');
      const request = only('message');
      await show(newSession());
      expect(sentAs()).toEqual([]);
      await request.say({ error: 'no' }, 409);
      asked = [];
      await show(session);
      expect(sentAs()).toEqual(['waits: waits', 'refused: refused']);
      await only('chat').say(page([], { after: 'after-1' }));
      await only('ticket').say({ none: true, ended: 'It crashed' });
      await nothingNew();
      expect(sentAs()).toEqual(['waits: sending', 'refused: refused']);
      await pass(30_000);
      await only('chat').say(page([], { after: 'after-1' }));
      expect(sentAs()).toEqual(['waits: unknown', 'refused: refused']);
    });

    it('in a browser that stores nothing: it is there until the page goes', async () => {
      const blocked = (['getItem', 'setItem', 'removeItem'] as const).map((what) =>
        vi.spyOn(Storage.prototype, what).mockImplementation(() => {
          throw new Error('blocked');
        }),
      );
      const session = await followed();
      await send('hello');
      await only('message').say({ error: 'no' }, 409);
      await show(newSession());
      asked = [];
      await show(session);
      expect(sentAs()).toEqual(['hello: refused']);
      for (const spy of blocked) spy.mockRestore();
    });
  });

  describe('one that waits for its turn', () => {
    const waiting = async (text = 'later'): Promise<SessionSummary> => {
      const session = await followed();
      await sentWaiting(text);
      asked = [];
      return session;
    };
    /** What `how` came to, once it is over. */
    const outcome = async (how: () => Promise<Told>) => {
      const told: { is?: Told } = {};
      await act(async () => void how().then((t) => (told.is = t)));
      return told;
    };

    it('taken back is hidden at once and gone with its agent’s yes; its agent is asked for it, by its id', async () => {
      const session = await waiting();
      const told = await outcome(() => chat.remove(idOf('later')));
      expect(sentAs()).toEqual([]);
      expect(only('do').body).toEqual({ do: 'take-back', messageId: idOf('later') });
      expect(storedSent(session.id)).toHaveLength(1); // not gone yet: the page could be closed now
      await only('do').say({ ok: true });
      expect(told.is).toEqual({ ok: true });
      expect([sentAs(), storedSent(session.id), draftOf(session.id)]).toEqual([[], [], EMPTY_DRAFT]);
    });

    it('edited is in the box, only once its agent let go of it: it must not be there twice', async () => {
      const session = await waiting();
      const told = await outcome(() => chat.edit(idOf('later')));
      expect(draftOf(session.id)).toEqual(EMPTY_DRAFT);
      await only('do').say({ ok: true });
      expect(told.is).toEqual({ ok: true });
      expect([sentAs(), draftOf(session.id).text]).toEqual([[], 'later']);
      keepDraft(session.id, EMPTY_DRAFT);
    });

    it('that its agent took by now is there again, as what it is, and why is said; nothing of it is in the box', async () => {
      const session = await waiting();
      for (const how of [() => chat.edit(idOf('later')), () => chat.remove(idOf('later'))]) {
        const told = await outcome(how);
        await sentIs({ later: 'taken' }, { work: 'working' });
        expect(sentAs()).toEqual([]);
        await only('do').say({ error: 'It has taken that message already' }, 409);
        expect(told.is).toEqual({ ok: false, error: 'It has taken that message already' });
        expect([sentAs(), draftOf(session.id)]).toEqual([['later: taken'], EMPTY_DRAFT]);
        await sentIs({ later: 'waits' }, { work: 'working' });
      }
    });
  });

  it('is looked for in an archived session too, where nobody tells more of it', async () => {
    const session = await followed();
    const at = Date.now();
    await sentWaiting('hello');
    asked = [];
    await show({ ...session, archivedAt: '2026-12-22T10:00:00.000Z' });
    await nothingNew();
    expect(sentAs()).toEqual(['hello: sending']);
    await almost30s(at);
    await pass(1);
    await only('chat').say(page([], { after: 'after-1' }));
    expect(sentAs()).toEqual(['hello: unknown']);
    await pass(60_000);
    expect(open('chat')).toEqual([]);
  });

  describe('one that didn’t get there', () => {
    const revoke = vi.fn();
    beforeEach(() => {
      revoke.mockReset();
      vi.stubGlobal('URL', Object.assign(URL, { revokeObjectURL: revoke }));
    });
    /** Three, all refused, the first with a picture. */
    const refused = async (): Promise<SessionSummary> => {
      const session = await followed();
      await send('first', [{ id: 'p1', url: 'blob:1' }]);
      await send('second');
      await send('third');
      while (open('message').length) await open('message')[0].say({ error: 'no' }, 409);
      await nothingNew();
      asked = [];
      return session;
    };

    it('is sent again as a new message with the same text and pictures, behind the others', async () => {
      const session = await refused();
      const before = idOf('first');
      await act(async () => chat.sendAgain(before));
      expect(sentAs()).toEqual(['second: refused', 'third: refused', 'first: sending']);
      const { id, pictures } = chat.pending[2];
      expect(id).not.toBe(before);
      expect(pictures).toEqual([{ id: 'p1', url: 'blob:1' }]);
      expect(only('message').body).toEqual({ text: 'first', id, images: ['p1'] });
      expect(storedSent(session.id).map((m) => m.id)).toEqual(chat.pending.map((m) => m.id));
      expect(revoke).not.toHaveBeenCalled();
      await act(async () => chat.sendAgain(before)); // it is gone
      expect(open('message')).toHaveLength(1);
    });

    it('is edited: it goes to the box, in front of what is there, with the pictures that are still here', async () => {
      const session = await refused();
      keepDraft(session.id, { text: 'since', pictures: [{ n: 1, url: 'blob:2', id: 'p2' }] });
      await act(async () => chat.edit(idOf('first')));
      expect(draftOf(session.id)).toEqual({
        text: 'first\n\nsince',
        pictures: [
          { n: 1, url: 'blob:1', id: 'p1' },
          { n: 2, url: 'blob:2', id: 'p2' },
        ],
      });
      expect(sentAs()).toEqual(['second: refused', 'third: refused']);
      expect(revoke).not.toHaveBeenCalled();
      expect(asked).toEqual([]);
      keepDraft(session.id, EMPTY_DRAFT);
    });

    it('is removed, and kept nowhere', async () => {
      const session = await refused();
      for (const text of ['first', 'third']) await act(async () => chat.remove(idOf(text)));
      expect(sentAs()).toEqual(['second: refused']);
      expect(storedSent(session.id).map((m) => m.text)).toEqual(['second']);
      expect(draftOf(session.id)).toEqual(EMPTY_DRAFT);
      expect(revoke.mock.calls).toEqual([['blob:1']]);
      expect(asked).toEqual([]);
    });
  });

  it("lets go of its pictures' object URLs once the conversation shows its own", async () => {
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { revokeObjectURL: revoke }));
    await followed();
    await send('look', [{ id: 'p2', url: 'blob:sent' }]);
    await only('message').say({ how: 'sent' });
    expect(revoke).not.toHaveBeenCalled();
    await only('chat').say(page([yours(2, 'look', idOf('look'))]));
    expect(revoke.mock.calls).toEqual([['blob:sent']]);
  });
});

describe('answering and telling it what to do', () => {
  it('an ask you answered is hidden at once, and is back when the answer was refused', async () => {
    await followed();
    await stateIs({ work: 'working', asks: [ask('a1')] });
    let told: Told | null = null;
    await act(async () => void chat.answer({ askId: 'a1', answer: 'allow' }).then((t) => (told = t)));
    expect(chat.asks).toEqual([]);
    expect(only('answer').body).toEqual({ askId: 'a1', answer: 'allow' });
    await only('answer').say({ error: 'It asks something else by now' }, 409);
    expect(told).toEqual({ ok: false, error: 'It asks something else by now' });
    expect(chat.asks).toMatchObject([{ id: 'a1' }]);

    await act(async () => void chat.answer({ askId: 'a1', answer: 'deny' }));
    await only('answer').say({ ok: true });
    expect(chat.asks).toEqual([]);
  });

  it('stops its turn, and sets its model and mode', async () => {
    const session = await followed();
    const tell = async (what: string, how: () => Promise<Told>, answer: [unknown, number?]) => {
      let told: Told | null = null;
      await act(async () => void how().then((t) => (told = t)));
      const call = only(what);
      expect(call.sessionId).toBe(session.id);
      await call.say(...answer);
      return { body: call.body, told };
    };
    expect((await tell('stop', chat.stop, [{ ok: true }])).told).toEqual({ ok: true });
    expect(await tell('settings', () => chat.set({ model: 'large' }), [{ ok: true }])).toEqual({
      body: { model: 'large' },
      told: { ok: true },
    });
    const refused = await tell('settings', () => chat.set({ mode: 'auto' }), [{ error: 'It has no such mode' }, 409]);
    expect(refused).toEqual({ body: { mode: 'auto' }, told: { ok: false, error: 'It has no such mode' } });
  });

  it('denies with what to do instead, and answers a form', async () => {
    await followed();
    await stateIs({ work: 'working', asks: [ask('a1'), ask('a2'), ask('a3')] });
    const answers: ChatAnswer[] = [
      { askId: 'a1', answer: 'deny', words: 'use the staging one' },
      { askId: 'a2', form: { title: 'x', labels: ['a', 'b'], urgent: true } },
      { askId: 'a3', decline: true },
    ];
    for (const answer of answers) {
      await act(async () => void chat.answer(answer));
      expect(only('answer').body).toEqual(answer);
      await only('answer').say({ ok: true });
    }
    expect(chat.asks).toEqual([]);
  });

  it('asks its agent and has it do something, each as the server takes it; what it says is what you get', async () => {
    const session = await followed();
    let heard: unknown;
    const hear = (how: () => Promise<unknown>) => act(async () => void how().then((h) => (heard = h)));
    await hear(() => chat.ask({ ask: 'files', query: 'src/a' }));
    expect(only('ask')).toMatchObject({ sessionId: session.id, body: { ask: 'files', query: 'src/a' } });
    await only('ask').say({ answer: { files: ['src/a.ts'] } });
    expect(heard).toEqual({ ok: true, answer: { files: ['src/a.ts'] } });
    await hear(() => chat.ask({ ask: 'usage' }));
    await only('ask').say({ error: 'Its agent is asleep' }, 409);
    expect(heard).toEqual({ ok: false, error: 'Its agent is asleep' });
    await hear(() => chat.act({ do: 'stop-task', taskId: 't1' }));
    expect(only('do').body).toEqual({ do: 'stop-task', taskId: 't1' });
    await only('do').lose();
    expect(heard).toEqual({ ok: false, error: "dirigent web didn't answer" });
    await hear(() => chat.set({ effort: 'high' }));
    expect(only('settings').body).toEqual({ effort: 'high' });
  });

  it('goes on in another conversation: refused because it works, a yes forces it, and its news are read at once', async () => {
    const session = await followed();
    let heard: unknown;
    const hear = (how: () => Promise<unknown>) => act(async () => void how().then((h) => (heard = h)));
    await hear(() => chat.conversations());
    const one = { id: 'c0', title: 'The one before', at: '2026-12-22T10:00:00.000Z', bytes: 10 };
    await only('conversations').say({ conversations: [one] });
    expect(heard).toEqual({ ok: true, answer: [one] });
    await hear(() => chat.goOnIn('c0'));
    expect(only('conversation')).toMatchObject({ sessionId: session.id, body: { id: 'c0' } });
    await only('conversation').say({ error: 'It works', working: true }, 409);
    expect(heard).toEqual({ ok: false, error: 'It works', working: true });
    await nothingNew();
    await hear(() => chat.goOnIn('c0', true));
    expect(only('conversation').body).toEqual({ id: 'c0', force: true });
    await only('conversation').say({ id: 'c0', how: 'restarted' });
    expect(heard).toEqual({ ok: true, wire: { id: 'c0', how: 'restarted' } });
    await only('chat').say(page([says(1, 'from before')], { conversation: 'c0', reset: true }));
    expect(texts()).toEqual(['from before']);
  });

  it('switching says whether it is only refused because it works', async () => {
    const outcome = (force: boolean) => {
      let told: unknown;
      void switchRunsIn('s1', 'terminal', force).then((t) => (told = t));
      return () => told;
    };
    const first = outcome(false);
    expect(only('runs-in').body).toEqual({ in: 'terminal' });
    await only('runs-in').say({ error: 'It works', working: true }, 409);
    expect(first()).toEqual({ ok: false, error: 'It works', working: true });
    const second = outcome(true);
    expect(only('runs-in').body).toEqual({ in: 'terminal', force: true });
    await only('runs-in').say({ in: 'terminal', how: 'restarted' });
    expect(second()).toEqual({ ok: true, wire: { in: 'terminal', how: 'restarted' } });
    const third = outcome(false);
    await only('runs-in').lose();
    expect(third()).toEqual({ ok: false, error: "dirigent web didn't answer", working: false });
  });
});

describe('what a part of the page takes of it', () => {
  it('is drawn only when that changed: not for the text being written, nor for a list with the same things in it', async () => {
    const drawn = { items: 0, asks: 0, work: 0, live: 0 };
    type Of = keyof typeof drawn;
    const picks: Record<Of, (chat: Chat) => unknown> = {
      items: (chat) => ({ items: chat.items, older: chat.hasOlder }),
      asks: (chat) => chat.asks,
      work: (chat) => chat.state?.work,
      live: (chat) => chat.live?.text,
    };
    const Part = ({ session, of }: { session: SessionSummary; of: Of }) => {
      usePart(useChat(session), picks[of]);
      drawn[of]++;
      return null;
    };
    const session = newSession();
    const parts = (['items', 'asks', 'work', 'live'] as const).map((of) => createElement(Part, { key: of, session, of }));
    await act(async () => root.render(createElement('div', null, parts)));
    await only('chat').say(page([says(1, 'one')]));
    await only('ticket').say({ url: 'ws://host/parts' });
    await stateIs({ work: 'working', live: { kind: 'text', text: 'a' }, asks: [ask('a1')] });
    await nothingNew();
    Object.assign(drawn, { items: 0, asks: 0, work: 0, live: 0 });
    for (const text of ['b', 'c', 'd']) {
      await frame({ type: 'text', text });
      await pass(20);
    }
    expect(drawn).toEqual({ items: 0, asks: 0, work: 0, live: 3 });
    await stateIs({ work: 'working', live: { kind: 'text', text: 'abcd' }, asks: [ask('a1')], queued: 1 });
    expect(drawn).toEqual({ items: 0, asks: 0, work: 0, live: 3 });
    await stateIs({ work: 'idle' });
    expect(drawn).toMatchObject({ items: 0, asks: 1, work: 1 });
  });

  it('can be a list made anew each time it is picked', async () => {
    const Part = ({ session }: { session: SessionSummary }) => {
      const { models } = usePart(useChat(session), (chat) => ({ models: chat.about?.models ?? [] }));
      return createElement('p', null, `${models.length} models`);
    };
    const place = document.createElement('div');
    const own = createRoot(place);
    await act(async () => own.render(createElement(Part, { session: newSession() })));
    expect(place.textContent).toBe('0 models');
    await act(async () => own.unmount());
  });

  it('what you can do in it is the same as long as it is the same session', async () => {
    await followed();
    const { send, ask: question, act: does, answer } = chat;
    await stateIs({ work: 'working' });
    expect([chat.send, chat.ask, chat.act, chat.answer]).toEqual([send, question, does, answer]);
  });

  it('your messages are there with the ids a rewind names; not a command, nor one that came without an id', async () => {
    const command: ChatMessage = { at: 4, id: 'm4', records: [{ kind: 'command', text: '/compact' }] };
    const nameless: ChatMessage = { at: 5, records: [{ kind: 'you', text: 'from before' }] };
    const then = { ...yours(3, 'then', 'm3'), time: '2026-12-23T10:00:00Z' };
    await followed(newSession(), page([yours(1, 'first', 'm1'), says(2, 'done'), then, command, nameless]));
    expect(chat.yours).toEqual([
      { id: 'm1', key: chat.items[0].key, text: 'first' },
      { id: 'm3', key: chat.items[2].key, text: 'then', time: '2026-12-23T10:00:00Z' },
    ]);
    const { yours: list } = chat;
    await stateIs({ work: 'working' });
    expect(chat.yours).toBe(list);
  });

  it('a host from before Chat said so much leaves some of it out, and the page goes on', async () => {
    await show(newSession());
    await only('chat').say(page([says(1, 'one')]));
    await only('ticket').say({ url: 'ws://host/older' });
    const older = Object.fromEntries(Object.entries(state({ work: 'working' })).filter(([key]) => !(key in NOTHING_SAID)));
    await frame({ type: 'state', state: older as unknown as ChatState });
    expect(older).not.toHaveProperty('tasks');
    expect(chat.state).toEqual(state({ work: 'working' }));
  });
});

describe('from one session to another', () => {
  it('shows what was there at once when you come back, then the news', async () => {
    const a = await followed();
    const b = newSession();
    await show(b);
    expect(chat).toMatchObject({ loaded: false, items: [], state: null });
    await show(a);
    expect(chat.loaded).toBe(true);
    expect(texts()).toEqual(['one']);
    const news = open('chat').filter((c) => c.sessionId === a.id);
    expect(news.map((c) => c.query)).toEqual([{ after: 'after-1' }]);
    await news[0].say(page([says(2, 'two')]));
    expect(texts()).toEqual(['one', 'two']);
  });

  it('left in the middle of a reply, which was cleared away since: nothing of it stands under the new conversation', async () => {
    for (const sleeps of [false, true]) {
      const session = await followed();
      await stateIs({ work: 'working', live: { kind: 'text', text: 'I will first' } });
      await show(null);
      await show(session);
      expect(chat.live?.text).toBe('I will first');
      await only('ticket').say(sleeps ? { none: true } : { url: 'ws://host/again' });
      if (!sleeps) await stateIs({ conversation: 'c2' });
      await only('chat').say(page([yours(0, '/clear', 'm9')], { conversation: 'c2', reset: true }));
      expect([chat.live, texts()], `sleeps: ${sleeps}`).toEqual([null, ['/clear']]);
      await nothingNew({ conversation: 'c2' });
    }
  });

  it('never shows one what is of the other, however late it comes', async () => {
    const a = newSession();
    const b = newSession();
    await show(a);
    const [pageOfA, ticketOfA] = [only('chat'), only('ticket')];
    await show(b);
    await open('chat')[1].say(page([says(1, 'of b')], { conversation: 'cb' }));
    await pageOfA.say(page([says(1, 'of a')]));
    await ticketOfA.say({ url: 'ws://host/a' });
    expect(FakeWs.made).toEqual([]);
    expect(texts()).toEqual(['of b']);
    for (const r of renders) expect(texts(r.chat)).not.toContain(r.id === a.id ? 'of b' : 'of a');
  });

  it('closes the connection of the one it leaves', async () => {
    await followed();
    const [socket] = FakeWs.made;
    await show(newSession());
    expect(socket.closed).toBe(true);
    await pass(60_000);
    expect(open('ticket')).toHaveLength(1);
  });

  it('remembers the last 8, and no more', async () => {
    const first = await followed();
    /** Whether it is still remembered after that many others were shown. */
    const after = async (others: number) => {
      for (let i = 0; i < others; i++) await show(newSession());
      await show(first);
      return chat.loaded;
    };
    expect(await after(7)).toBe(true);
    expect(await after(7)).toBe(true); // counted from when it was shown last
    expect(await after(8)).toBe(false);
  });

  it('and any with a message that isn’t in the conversation: what its request is answered is said there', async () => {
    const first = await followed();
    await send('look', [{ id: 'p1', url: 'blob:1' }]);
    const request = only('message');
    for (let i = 0; i < 8; i++) await show(newSession());
    await request.say({ error: 'no' }, 409);
    asked = [];
    await show(first);
    expect(chat.loaded).toBe(true);
    expect(chat.pending).toMatchObject([{ refused: 'no', pictures: [{ id: 'p1', url: 'blob:1' }] }]);
    await act(async () => chat.remove(idOf('look')));
    // Nothing is left of it: it goes as any other does.
    for (let i = 0; i < 8; i++) await show(newSession());
    await show(first);
    expect(chat.loaded).toBe(false);
  });

  it('those take no place of the last 8', async () => {
    for (let i = 0; i < 9; i++) {
      await sleeping();
      await send('hello');
    }
    const last = await sleeping();
    for (let i = 0; i < 7; i++) await show(newSession());
    await show(last);
    expect([chat.loaded, texts()]).toEqual([true, ['one']]);
  });

  it('what an agent can be told is known in the next session of the same agent, while that one sleeps', async () => {
    const agent = { id: 'shared-agent', name: 'Claude' } as SessionSummary['agent'];
    await followed(newSession({ agent }));
    await frame({ type: 'about', about: ABOUT });
    await sleeping(newSession({ agent }));
    expect(chat.about).toEqual(ABOUT);
    // Not as its own word: another session's repo has other commands.
    expect(chat.ownAbout).toBeNull();
    await sleeping();
    expect(chat.about).toBeNull();
  });

  it('what its own agent said is its own, also once it sleeps', async () => {
    await followed();
    await frame({ type: 'about', about: ABOUT });
    expect(chat.ownAbout).toEqual(ABOUT);
    await stateIs({ work: 'ended' });
    expect(chat).toMatchObject({ state: null, ownAbout: ABOUT, about: ABOUT });
  });
});

describe('a page that goes', () => {
  it('closes its connection, asks nothing more, and draws nothing more', async () => {
    const session = await followed();
    await stateIs({ work: 'working', live: { kind: 'text', text: 'Hel' } });
    await frame({ type: 'text', text: 'lo' });
    await frame({ type: 'entry' });
    const news = only('chat');
    renders = [];
    await show(null);
    expect(connected()).toEqual([]);
    await news.say(page([says(2, 'two')], { more: true }));
    await setHidden(true);
    await setHidden(false);
    await pass(120_000);
    expect(open('chat')).toEqual([]);
    expect(open('ticket')).toEqual([]);
    expect(renders).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    // What came is there when it is shown again.
    await show(session);
    expect(texts()).toEqual(['one', 'two']);
  });

  it('while the news cannot be read: they are not tried again', async () => {
    await show(newSession());
    const first = only('chat');
    await show(null);
    await first.lose();
    await pass(60_000);
    expect(open('chat')).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('while its connection waits to be made again: it is not', async () => {
    await show(newSession());
    await only('chat').say(page([says(1, 'one')]));
    await only('ticket').lose();
    await show(null);
    await pass(60_000);
    expect(open('ticket')).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("StrictMode's double effects leave one connection, which is used", async () => {
    await act(async () => root.render(createElement(StrictMode, null, createElement(Page, { session: newSession() }))));
    for (const ticket of open('ticket')) await ticket.say({ url: `ws://host/${FakeWs.made.length}` });
    expect(FakeWs.made).toHaveLength(1);
    await stateIs({ work: 'working' });
    expect(chat.state?.work).toBe('working');
    await show(null);
    expect(connected()).toEqual([]);
  });
});

describe('an archived session', () => {
  it('is read, not followed', async () => {
    await show(newSession({ archivedAt: '2026-12-22T10:00:00.000Z' }));
    await only('chat').say(page([says(1, 'one')], { runs: null }));
    await changed();
    await pass(60_000);
    expect(texts()).toEqual(['one']);
    expect(asked.map((a) => a.what)).toEqual(['chat']);
    expect(FakeWs.made).toEqual([]);
  });
  it('is let go of as it is archived, and followed as it is restored', async () => {
    const session = await followed();
    await show({ ...session, archivedAt: '2026-12-22T10:00:00.000Z' });
    expect(connected()).toEqual([]);
    expect(chat).toMatchObject({ state: null, loaded: true });
    await show(session);
    expect(only('ticket')).toBeDefined();
  });
});

describe('followChat', () => {
  it('takes its WebSocket class and its clock from who asks', async () => {
    vi.stubGlobal('WebSocket', undefined);
    const waits: Array<{ ms: number; run: () => void }> = [];
    const heard: string[] = [];
    const link = followChat(
      's1',
      {
        frame: (f, first) => heard.push(`${f.type} ${first}`),
        none: (ended) => heard.push(`none ${ended}`),
        fallback: () => heard.push('fallback'),
        trouble: (error) => heard.push(`trouble ${error}`),
      },
      {
        WebSocketImpl: FakeWs as unknown as typeof WebSocket,
        after: (ms, run) => {
          const wait = { ms, run };
          waits.push(wait);
          return () => void (waits.includes(wait) && waits.splice(waits.indexOf(wait), 1));
        },
      },
    );
    await only('ticket').say({ url: 'ws://host/1' });
    expect(link.follows()).toBe(false); // nothing was heard over it yet
    await stateIs();
    expect(link.follows()).toBe(true);
    await frame({ type: 'entry' });
    await dropped();
    expect(link.follows()).toBe(false);
    expect(heard).toEqual(['trouble null', 'state true', 'entry false']);
    expect(waits.map((w) => w.ms)).toEqual([1000]);
    waits[0].run();
    expect(only('ticket')).toBeDefined();
    link.close();
    await only('ticket').say({ url: 'ws://host/2' });
    expect(FakeWs.made).toHaveLength(1);
    expect(waits).toEqual([]);
  });
});
