import type { ChatQuestionAnswer, PermissionRequest, QuestionAnswer, SessionQuestion } from '../api-types.js';

export type { ChatQuestionAnswer } from '../api-types.js';

/**
 * PURE — shared by the PTY host, dirigent web, the page and the demo: types, and one mapping between two of them.
 *
 * An agent that runs without a terminal (a session in Chat), as it is right now. The conversation itself is read from
 * its file (chat-page.ts); this is what isn't in the file yet or never will be: the text being written, what the agent
 * asks, whether it works, its model, mode and commands. The PTY host holds it (core/pty/chat-process.ts) and tells it to
 * each follower: everything at once, then each change (`ChatFrame`).
 */

/** What the agent does: `starting` until it takes messages, `ended` once its process is gone (the last thing said). */
export type ChatWork = 'starting' | 'idle' | 'working' | 'ended';

/** Something it asks and waits on: a permission prompt (`request`), or a question menu (`questions`). Exactly one of the two. */
export interface ChatAsk {
  /** The agent's own id for it: an answer names it, and one for an ask that is gone is refused. */
  id: string;
  /** When it asked (ISO). */
  at: string;
  /** The tool call it is about, as its `tool` record names it (`ChatRecord` `id`); absent: it doesn't say. */
  toolId?: string;
  /** What it wants to do, worded as the Inbox and the terminal's prompt reader word it (`PermissionRequest`). */
  request?: PermissionRequest;
  /** The tool's whole input, for the card that shows it. */
  input?: unknown;
  /**
   * What "Allow and don't ask again" would do, in words, from what the agent itself suggests for this request; absent: it
   * suggests nothing, and that answer isn't offered.
   */
  always?: string;
  questions?: SessionQuestion[];
}

/** The answer to an ask, by its id: a prompt's decision, or a question menu's answers, one per question and in their order. */
export type ChatAnswer = { askId: string; answer: 'allow' | 'always' | 'deny' } | { askId: string; answers: ChatQuestionAnswer[] };

/** An Inbox answer (`QuestionAnswer`: one option, or words) as a Chat one. */
export const chatQuestionAnswer = (a: QuestionAnswer): ChatQuestionAnswer => ('option' in a ? { picks: [a.option] } : { text: a.text });

export interface ChatModel {
  /** What choosing it sends. */
  value: string;
  /** The model it stands for now, as `ChatState.model` names it, where that is another word (`opus`, `default`). */
  resolved?: string;
  name: string;
  description?: string;
}

/** A `/` command that works without a terminal. */
export interface ChatCommand {
  /** Without the slash. */
  name: string;
  description?: string;
  /** What to write after it, as a hint: `[name]`. */
  argumentHint?: string;
  aliases?: string[];
}

/** What it can be told, as it said at its start. */
export interface ChatAbout {
  models: ChatModel[];
  /** The permission modes it may be put in. Never one that skips permission checks. */
  modes: string[];
  commands: ChatCommand[];
}

/**
 * What became of a message it was sent, as it says itself: `waits`, it holds it; `taken`, a turn began with it, or it went
 * into the one that runs; `done`, that turn is over; `lost`, it won't take it, or it ended before that turn was over.
 */
export type ChatSentState = 'waits' | 'taken' | 'done' | 'lost';
export interface ChatSentMessage {
  /** The id it was sent with. */
  id: string;
  is: ChatSentState;
}

/** Everything about it but `ChatAbout`. */
export interface ChatState {
  work: ChatWork;
  /** `ended` by itself, not stopped: why, in words (what it printed on its error output, or its exit code). */
  reason?: string;
  /** The conversation it is in (its id); null until it says. A `/clear` changes it. */
  conversation: string | null;
  /** The block being written now, as far as it is; null: none. Its message comes with an `entry`. */
  live: { kind: 'text' | 'thinking'; text: string } | null;
  /** In the order asked. */
  asks: ChatAsk[];
  /** Messages it holds until its turn ends. */
  queued: number;
  /**
   * The messages it was sent since it started, in their order. The only word on what became of one: a page guesses nothing
   * from whether it works. The oldest that are `done` or `lost` are left out once there are many.
   */
  sent: ChatSentMessage[];
  model: string | null;
  mode: string | null;
}

/** Host → follower, JSON text frames on `/ptys/:id/chat`. A follower sends nothing: what it did would be ignored. */
export type ChatFrame =
  /** First of all, and whenever anything but the live text's length changed. */
  | { type: 'state'; state: ChatState }
  /** After the first `state`, and when it says something new. */
  | { type: 'about'; about: ChatAbout }
  /** More of the live block's text, to put after what is there. */
  | { type: 'text'; text: string }
  /** Something new is in the conversation's file, or will be within a moment: read what comes after your cursor. */
  | { type: 'entry' }
  /** No agent runs in Chat for that session. The connection ends after it. */
  | { type: 'none' };

/** A message to the agent. */
export interface ChatSend {
  text: string;
  /** Its id in the conversation file, a UUID of the sender's: how the page tells its own message from the file's. Another shape is left out. */
  id?: string;
  /** Pictures, as the files `dirigent web` kept (sessions/pasted-images.ts); any other path refuses the message. Removed once it is `taken`. */
  images?: string[];
}

/**
 * Why a message or an answer didn't reach it. `gone`: none runs, and a start starts one. `busy` (the PTY host's): it is
 * being restarted, is halted or is just ending, and a start now would start nothing: ask again in a moment. `terminal`:
 * that session's agent runs in a terminal. `picture`: one can't be read, or isn't one of ours.
 */
export type ChatRefusal = 'gone' | 'busy' | 'terminal' | 'picture' | 'no-ask' | 'bad-answer';
export type ChatOutcome = { ok: true } | { ok: false; why: ChatRefusal };

/** What was asked of it and what it said: a model or a mode it doesn't take is its own error, in its words. */
export type ChatSetting = { model: string } | { mode: string };
export type ChatSettingOutcome = { ok: true } | { ok: false; why: ChatRefusal } | { ok: false; error: string };

/** A running agent in Chat, as the PTY host uses it (`PtyLike.chat`; core/pty/chat-process.ts is one). */
export interface LiveChat {
  /** The state now, then each change, until the returned function is called. A listener that throws stops nobody. */
  follow(listener: (frame: ChatFrame) => void): () => void;
  send(message: ChatSend): ChatOutcome;
  answer(answer: ChatAnswer): ChatOutcome;
  /** The asks it holds now. */
  asks(): readonly ChatAsk[];
  /** End the turn. False: none runs. */
  interrupt(): boolean;
  set(setting: ChatSetting): Promise<ChatSettingOutcome>;
}
