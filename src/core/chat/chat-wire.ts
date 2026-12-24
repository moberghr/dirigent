import type { RunsIn } from '../api-types.js';
import type { ChatAbout, ChatQuery, ChatQueryAnswer, ChatState } from './chat-live.js';
import type { ChatPage } from './chat-view.js';

/**
 * What dirigent web and the page say to each other about a session in Chat (server/routes/chat-routes.ts; the demo's:
 * server/demo/demo-chat.ts). Types only. Four more bodies are what the PTY host takes, as they are: `ChatAnswer` for
 * `POST …/chat/answer`, `ChatSetting` for `POST …/chat/settings`, `ChatQuery` for `POST …/chat/ask` and `ChatAct` for
 * `POST …/chat/do` (chat-live.ts), the last answered with `{ ok: true }`. A refusal is `{ error }`.
 */

/**
 * GET /api/sessions/:id/chat: a page of the conversation the session is in — the newest, or with `?before=` / `?after=`
 * (a page's own cursors) what stands above that page (`before` null: nothing does) or what was written since.
 */
export interface ChatPageWire extends Omit<ChatPage, 'after'> {
  /** The conversation's id; null: the session has none yet, and the page is empty (`reset` if you asked with a cursor). */
  conversation: string | null;
  /** Null only while there is no conversation: ask for the newest page again. */
  after: string | null;
  /** How its agent runs in the PTY host now, whatever the session says; null: it doesn't run there. */
  runs: RunsIn | null;
  /** Only from the demo, which has no PTY host to follow (`ChatTicketWire` `fallback`): what a follower would have been told. */
  live?: { state: ChatState; about: ChatAbout };
}

/**
 * POST /api/sessions/:id/chat/ticket: where the page follows its agent (`ChatFrame`s), straight at the PTY host, with a
 * one-time ticket for the page's origin. Starts nothing: `none` while no agent of it runs in Chat (`ended`: why the last one
 * ended by itself, in words, which a page that followed it then has as `ChatState.reason`). `fallback`: there is nothing to
 * follow here (the demo): read the page again at `sessions-changed`.
 */
export type ChatTicketWire = { url: string } | { none: true; ended?: string } | { fallback: true };

/** POST /api/sessions/:id/chat/message: starts its agent first if none runs. */
export interface ChatMessageRequest {
  text: string;
  /** A UUID of the page's: the id the message has in the conversation (`ChatMessage.id`). */
  id?: string;
  /** Pictures, by their ids from `POST /api/pasted-images`. Kept until its agent took the message, so it can be sent again. */
  images?: string[];
}

export interface ChatSentWire {
  how: 'sent' | 'started';
}

/** POST /api/sessions/:id/chat/ask, a `ChatQuery`: what its running agent says. Starts nothing: 409 while none runs. */
export interface ChatAskedWire<Q extends ChatQuery = ChatQuery> {
  answer: ChatQueryAnswer<Q>;
}

/**
 * GET /api/sessions/:id/chat/agent?tool=<the id of the call that started it> (or `?agent=` a workflow's agent, by its id),
 * with `&before=` / `&after=` as the conversation's own: a subagent's conversation, also while it works. One that has
 * written nothing yet, or isn't there, is an empty page whose `after` is '': ask for the newest page again.
 */
export type ChatAgentPageWire = ChatPage;

/** GET /api/sessions/:id/chat/conversations: the ones of this session's own folder its agent could go on with, newest first. */
export interface ChatConversationsWire {
  conversations: ChatConversation[];
}
export interface ChatConversation {
  id: string;
  /** Its title, else the start of its first message. */
  title: string;
  /** When it was last written (ISO). */
  at: string;
  bytes: number;
  /** The one the session is in. */
  current?: true;
}

/**
 * POST /api/sessions/:id/chat/conversation: go on in another of them. Its agent is stopped and started there; one that isn't
 * running starts there next (`recorded`). Refused as `RunsInRefusedWire` says, `working` too.
 */
export interface ChatConversationRequest {
  id: string;
  /** Also while it works or waits on you: that turn is cut. */
  force?: boolean;
}
export interface ChatConversationWire {
  id: string;
  how: RunsInWire['how'];
}

/** POST /api/sessions/:id/runs-in: switch the session between Terminal and Chat, on the same conversation. */
export interface RunsInRequest {
  in: RunsIn;
  /** Also while it works or waits on you: that turn is cut. */
  force?: boolean;
}

/** `same`: it was there already. `recorded`: its agent wasn't running, and starts there next. `restarted`: stopped, and started there. */
export interface RunsInWire {
  in: RunsIn;
  how: 'same' | 'recorded' | 'restarted';
}

/** Why it wasn't switched; it stays where it was. `working`: only because it works or waits on you, so `force` would do it. */
export interface RunsInRefusedWire {
  error: string;
  working?: true;
}
