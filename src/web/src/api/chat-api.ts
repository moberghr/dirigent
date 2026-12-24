import type { RunsIn } from '../../../core/api-types.js';
import {
  NOTHING_SAID,
  type ChatAct,
  type ChatAnswer,
  type ChatFrame,
  type ChatQuery,
  type ChatQueryAnswer,
  type ChatSetting,
} from '../../../core/chat/chat-live.js';
import type {
  ChatAgentPageWire,
  ChatAskedWire,
  ChatConversation,
  ChatConversationRequest,
  ChatConversationsWire,
  ChatConversationWire,
  ChatMessageRequest,
  ChatPageWire,
  ChatSentWire,
  ChatTicketWire,
  RunsInRefusedWire,
  RunsInRequest,
  RunsInWire,
} from '../../../core/chat/chat-wire.js';

/**
 * A session in Chat, as its page asks dirigent web about it (server/routes/chat-routes.ts), and how the page follows its
 * agent: straight at the PTY host, with a one-time ticket, as the Terminal tab does (terminal-socket.ts). None of the calls
 * throws: a refusal is its reason, in the server's words, which are written for you.
 */

/** `but`: done, and what of it was left (`ChatActOutcome`). */
export type Told = { ok: true; but?: string } | { ok: false; error: string };
export type Answered<T> = { ok: true; wire: T } | { ok: false; error: string };
/** What its agent answered to a question of the page's. */
export type Heard<T> = { ok: true; answer: T } | { ok: false; error: string };
/** `working`: refused only because it works or waits on you, which `force` cuts off. */
export type Switched<T> = { ok: true; wire: T } | { ok: false; error: string; working: boolean };

/** Nothing came back, so whether it was done isn't known. */
const NO_ANSWER = "dirigent web didn't answer";

interface Refusal {
  ok: false;
  error: string;
  /** No answer at all, rather than a no. */
  lost: boolean;
  body: unknown;
}

async function call<T>(sessionId: string, path: string, init?: RequestInit): Promise<{ ok: true; wire: T } | Refusal> {
  const lost: Refusal = { ok: false, error: NO_ANSWER, lost: true, body: null };
  let res: Response;
  try {
    res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}${path}`, init);
  } catch {
    return lost;
  }
  const body: unknown = await res.json().catch(() => null);
  if (res.ok) return body === null ? lost : { ok: true, wire: body as T };
  const { error } = (body ?? {}) as { error?: unknown };
  return { ok: false, error: typeof error === 'string' && error ? error : `dirigent web answered ${res.status}`, lost: false, body };
}

const post = <T>(sessionId: string, path: string, body: unknown = {}) =>
  call<T>(sessionId, path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const told = (r: { ok: true } | Refusal): Told => (r.ok ? { ok: true } : { ok: false, error: r.error });

/** Where a page of a conversation starts from: what stands `before` a cursor, or was written `after` one; neither: the newest. */
type From = { before?: string; after?: string };

/** A page of its conversation. */
export function fetchChatPage(sessionId: string, from: From = {}): Promise<Answered<ChatPageWire>> {
  const query = new URLSearchParams(from).toString();
  return call<ChatPageWire>(sessionId, `/chat${query ? `?${query}` : ''}`);
}

/** A subagent, by the tool call that started it; a workflow's by its own id. */
export type AgentOf = { tool: string } | { agent: string };
/** A page of a subagent's conversation. */
export const fetchAgentPage = (sessionId: string, of: AgentOf, from: From = {}): Promise<Answered<ChatAgentPageWire>> =>
  call<ChatAgentPageWire>(sessionId, `/chat/agent?${new URLSearchParams({ ...of, ...from }).toString()}`);

/** Where to follow its agent. Starts nothing. */
export const askChatTicket = (sessionId: string): Promise<Answered<ChatTicketWire>> => post(sessionId, '/chat/ticket');

/**
 * Send a message, once; its agent is started first if none runs. Why it was refused, or null: it went, or no answer came,
 * which is no refusal.
 */
export async function sendChatMessage(sessionId: string, message: ChatMessageRequest): Promise<string | null> {
  const r = await post<ChatSentWire>(sessionId, '/chat/message', message);
  return r.ok || r.lost ? null : r.error;
}

export const answerChat = async (sessionId: string, answer: ChatAnswer): Promise<Told> =>
  told(await post(sessionId, '/chat/answer', answer));
/** End its turn. */
export const stopChat = async (sessionId: string): Promise<Told> => told(await post(sessionId, '/chat/stop'));
export const setChat = async (sessionId: string, setting: ChatSetting): Promise<Told> =>
  told(await post(sessionId, '/chat/settings', setting));

/** Ask its running agent something; nothing is changed by it, and none is started for it. */
export async function askChat<Q extends ChatQuery>(sessionId: string, query: Q): Promise<Heard<ChatQueryAnswer<Q>>> {
  const r = await post<ChatAskedWire<Q>>(sessionId, '/chat/ask', query);
  return r.ok ? { ok: true, answer: r.wire.answer } : { ok: false, error: r.error };
}
/** Have it do something: a click of yours, never the page's own idea. */
export async function doInChat(sessionId: string, act: ChatAct): Promise<Told> {
  const r = await post<{ but?: string }>(sessionId, '/chat/do', act);
  return r.ok ? { ok: true, ...(r.wire.but && { but: r.wire.but }) } : { ok: false, error: r.error };
}

/** The conversations of its folder it could go on with, newest first. */
export async function fetchConversations(sessionId: string): Promise<Heard<ChatConversation[]>> {
  const r = await call<ChatConversationsWire>(sessionId, '/chat/conversations');
  return r.ok ? { ok: true, answer: r.wire.conversations } : { ok: false, error: r.error };
}

const switched = <T>(r: { ok: true; wire: T } | Refusal): Switched<T> =>
  r.ok ? r : { ok: false, error: r.error, working: (r.body as RunsInRefusedWire | null)?.working === true };
const forced = (force: boolean) => (force ? { force } : {});

/** Go on in another of them. */
export const goOnInConversation = async (sessionId: string, id: string, force: boolean): Promise<Switched<ChatConversationWire>> =>
  switched(await post(sessionId, '/chat/conversation', { id, ...forced(force) } satisfies ChatConversationRequest));

/** Switch it between Terminal and Chat. */
export const switchRunsIn = async (sessionId: string, to: RunsIn, force: boolean): Promise<Switched<RunsInWire>> =>
  switched(await post(sessionId, '/runs-in', { in: to, ...forced(force) } satisfies RunsInRequest));

// ---- Following its agent ----

/** What a page that follows an agent in Chat is told. */
export interface ChatLinkEvents {
  /** A frame, in its order. `first`: of a connection just made, so what was written before it is to be read now. */
  frame(frame: ChatFrame, first: boolean): void;
  /** No agent of it runs in Chat. `ended`: why the last one ended by itself, when that is known. */
  none(ended: string | null): void;
  /** There is nothing to follow here (the demo): the page is read again at each change instead. */
  fallback(): void;
  /** Why its agent can't be followed, in words; null: it is followed, or none runs. It is tried again by itself. */
  trouble(error: string | null): void;
}

export interface ChatLinkOptions {
  /** Tests: the WebSocket class. */
  WebSocketImpl?: typeof WebSocket;
  /** Tests: the clock. Runs `run` in `ms`; returns what calls it off. */
  after?: (ms: number, run: () => void) => () => void;
}

export interface ChatLink {
  /** Something changed in some session: ask again if nothing is followed, at most once a second. */
  changed(): void;
  /** Ask again now, if nothing is followed. */
  again(): void;
  /** It is connected and was told what its agent does: what was said last of it holds now. Not so between two connections. */
  follows(): boolean;
  close(): void;
}

const FIRST_WAIT_MS = 1000;
const MOST_WAIT_MS = 30_000;
const ASK_EVERY_MS = 1000;
const NOT_FOLLOWED = "the PTY host didn't let this page follow its agent";

/** How long to wait before the next try, after `failed` that failed one after another. */
export const waitAfter = (failed: number): number => Math.min(FIRST_WAIT_MS * 2 ** (failed - 1), MOST_WAIT_MS);

const FRAMES: readonly string[] = ['state', 'about', 'text', 'entry', 'none'] satisfies Array<ChatFrame['type']>;

/** What the host said; null for anything that isn't a frame known here (a newer host may have more of them, an older one says less of its state). */
function frameFrom(data: unknown): ChatFrame | null {
  try {
    const frame = JSON.parse(String(data)) as ChatFrame | null;
    if (frame?.type === 'state') return { ...frame, state: { ...NOTHING_SAID, ...frame.state } };
    return frame && FRAMES.includes(frame.type) ? frame : null;
  } catch {
    return null;
  }
}

/**
 * Follow a session's agent in Chat until `close`. A connection that ends or fails is made again with a new ticket, after a
 * wait that grows; never while the page is hidden, and at once when it is shown again. Never starts an agent.
 */
export function followChat(sessionId: string, on: ChatLinkEvents, opts: ChatLinkOptions = {}): ChatLink {
  const Impl = opts.WebSocketImpl ?? WebSocket;
  const after =
    opts.after ??
    ((ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });
  let at: 'asking' | 'following' | 'waiting' | 'none' | 'fallback' | 'closed' = 'none';
  let ws: WebSocket | null = null;
  /** Nothing was heard over it yet. */
  let first = true;
  let callOff = (): void => {};
  let failed = 0;
  let askedAt = 0;
  /** Something changed while the ticket was on its way: its answer may be from before. */
  let missed = false;

  const ask = async (): Promise<void> => {
    callOff();
    at = 'asking';
    askedAt = Date.now();
    missed = false;
    const ticket = await askChatTicket(sessionId);
    if (at !== 'asking') return; // closed meanwhile
    if (!ticket.ok) return fail(ticket.error);
    if ('url' in ticket.wire) return connect(ticket.wire.url);
    if ('fallback' in ticket.wire) {
      at = 'fallback';
      return on.fallback();
    }
    none(ticket.wire.ended ?? null);
  };

  const none = (ended: string | null): void => {
    at = 'none';
    failed = 0;
    on.trouble(null);
    on.none(ended);
    if (missed) soon();
  };

  /** Not while the page is hidden: it is asked once it is shown. */
  const askIn = (ms: number): void => {
    callOff();
    callOff = after(ms, () => {
      if (!document.hidden) void ask();
    });
  };
  const soon = (): void => askIn(Math.max(0, askedAt + ASK_EVERY_MS - Date.now()));

  const fail = (error: string | null): void => {
    at = 'waiting';
    if (error) on.trouble(error);
    askIn(waitAfter(++failed));
  };

  const connect = (url: string): void => {
    at = 'following';
    const sock = new Impl(url);
    ws = sock;
    first = true;
    sock.addEventListener('message', (e: MessageEvent) => {
      const frame = ws === sock ? frameFrom(e.data) : null;
      if (!frame) return;
      if (frame.type === 'none') {
        drop();
        return none(null);
      }
      if (first) on.trouble(null);
      // One that only says it ended isn't a connection that works: the next one waits longer.
      if (frame.type === 'state' && frame.state.work !== 'ended') failed = 0;
      on.frame(frame, first);
      first = false;
    });
    sock.addEventListener('close', () => {
      if (ws !== sock) return;
      ws = null;
      fail(first ? NOT_FOLLOWED : null);
    });
  };

  /** Let go of the connection: nothing of it is heard any more. */
  const drop = (): void => {
    const sock = ws;
    ws = null;
    sock?.close();
  };

  const again = (): void => {
    if (at === 'asking') missed = true;
    else if (at === 'waiting' || at === 'none') void ask();
  };
  const shown = (): void => {
    if (!document.hidden) again();
  };
  document.addEventListener('visibilitychange', shown);

  void ask();
  return {
    changed() {
      if (at === 'asking') missed = true;
      else if (at === 'waiting' || at === 'none') soon();
    },
    again,
    follows: () => ws !== null && !first,
    close() {
      at = 'closed';
      callOff();
      document.removeEventListener('visibilitychange', shown);
      drop();
    },
  };
}
