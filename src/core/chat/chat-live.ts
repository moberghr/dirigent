import type { ChatQuestionAnswer, PermissionRequest, SessionQuestion } from '../api-types.js';

export type { ChatQuestionAnswer } from '../api-types.js';

/**
 * PURE — shared by the PTY host, dirigent web, the page and the demo: types, and what a state says while nothing is known.
 *
 * An agent that runs without a terminal (a session in Chat), as it is right now. The conversation itself is read from
 * its file (chat-page.ts); this is what isn't in the file yet or never will be: the text being written, what the agent
 * asks, whether it works, its model, mode and commands. The PTY host holds it (core/pty/chat-process.ts) and tells it to
 * each follower: everything at once, then each change (`ChatFrame`).
 */

/** What the agent does: `starting` until it takes messages, `ended` once its process is gone (the last thing said). */
export type ChatWork = 'starting' | 'idle' | 'working' | 'ended';

/** Something it asks and waits on: a permission prompt (`request`), a question menu (`questions`) or a form. Exactly one of them. */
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
  /** Why it asks, in the agent's own words, where it says so: plain text, never Markdown or HTML. */
  why?: string;
  /**
   * What "Allow and don't ask again" would do, in words, from what the agent itself suggests for this request; absent: it
   * suggests nothing, and that answer isn't offered.
   */
  always?: string;
  questions?: SessionQuestion[];
  /** What an MCP server asks you for, by way of the agent: a form, or a page to open. Then it is neither of the other two. */
  form?: ChatForm;
}

export type ChatForm = { server: string; message: string } & ({ fields: ChatFormField[] } | { url: string });
export interface ChatFormField {
  /** What the answer names it. */
  key: string;
  label: string;
  about?: string;
  /** `picks`: several of `options`; `pick`: one. */
  is: 'text' | 'number' | 'yes-no' | 'pick' | 'picks';
  required?: true;
  options?: { value: string; label: string }[];
  /** What is filled in at first. */
  first?: string | number | boolean | string[];
}
export type ChatFormValues = Record<string, string | number | boolean | string[]>;

/**
 * The answer to an ask, by its id: a prompt's decision, a question menu's answers, one per question and in their order, or a
 * form's values. `words`, with a `deny`: what to do instead; the turn goes on with them. Without, it ends.
 */
export type ChatAnswer =
  | { askId: string; answer: 'allow' | 'always' | 'deny'; words?: string }
  | { askId: string; answers: ChatQuestionAnswer[] }
  | { askId: string; form: ChatFormValues }
  | { askId: string; decline: true };

export interface ChatModel {
  /** What choosing it sends. */
  value: string;
  /** The model it stands for now, as `ChatState.model` names it, where that is another word (`opus`, `default`). */
  resolved?: string;
  name: string;
  description?: string;
  /** How hard it can be told to think, least first; absent: it can't be told. */
  efforts?: string[];
}

/** A `/` command that works without a terminal. */
export interface ChatCommand {
  /** Without the slash. */
  name: string;
  description?: string;
  /** What to write after it, as a hint: `[name]`. */
  argumentHint?: string;
  aliases?: string[];
  /** Not the agent's own: yours, your project's, a plugin's, an MCP server's. Absent: its own, or it doesn't say which. */
  yours?: true;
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

/** Something it runs beside its own words: a command, a subagent, a workflow. */
export interface ChatTask {
  id: string;
  /** The tool call that started it (`ChatRecord` `id`): its card. */
  toolId?: string;
  kind: 'shell' | 'agent' | 'workflow' | 'other';
  name: string;
  /** A subagent's type: `Explore`. */
  agentType?: string;
  /** The turn doesn't wait for it. */
  background: boolean;
  is: 'running' | 'done' | 'failed' | 'stopped';
  /** ISO, as `endedAt`. */
  startedAt: string;
  endedAt?: string;
  /** What it does now, in its words. */
  now?: string;
  tokens?: number;
  toolUses?: number;
  workflow?: { phases: string[]; agents: ChatWorkflowAgent[] };
}
export interface ChatWorkflowAgent {
  /** Names its conversation file; absent: it hasn't started. */
  id?: string;
  label: string;
  phase?: string;
  is: 'waiting' | 'running' | 'done' | 'failed';
  tokens?: number;
  toolUses?: number;
  ms?: number;
  /** The start of what it answered. */
  result?: string;
}

/**
 * One that may still change files though the agent is idle: a subagent or a workflow goes on after its turn, and after Stop. No
 * rewind beside it, on the page or in the host. A command isn't one (a dev server would be in the way for good), nor a kind not known.
 */
export const stillWrites = (tasks: readonly ChatTask[]): ChatTask | undefined =>
  tasks.find((t) => t.is === 'running' && (t.kind === 'agent' || t.kind === 'workflow'));

/** A limit of the account's plan. `used`: 0 to 1. */
export interface ChatLimit {
  window: 'five_hour' | 'seven_day';
  used: number;
  /** ISO. */
  resetsAt: string | null;
  reached?: true;
}

/** What it does that is neither writing nor a tool. */
export type ChatDoing =
  | { is: 'compacting' }
  /** Its API refused it for now: it tries again by itself `until` then (ISO). */
  | { is: 'retrying'; attempt: number; of: number; until: string; why: string };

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
   * from whether it works. The oldest that are `done` or `lost` are left out once there are many, and so is one you took
   * back (`ChatAct` `take-back`).
   */
  sent: ChatSentMessage[];
  model: string | null;
  mode: string | null;
  /** One of its model's `efforts`; null: it doesn't say. */
  effort: string | null;
  /** What runs, and the last that ended (`TASKS_KEPT`), in the order they started. */
  tasks: ChatTask[];
  doing: ChatDoing | null;
  /** When the turn that runs began (ISO); null: none does. */
  turnSince: string | null;
  /** How long the last turn took; null: none was yet. */
  lastTurnMs: number | null;
  /** Of the thinking that goes on now, about; null: it doesn't think. */
  thinkingTokens: number | null;
  /** How full its context is, in tokens; null: not known yet. */
  context: { used: number; window: number } | null;
  /** The account's plan; empty: not known, or it has none. */
  limits: ChatLimit[];
}

/** How many ended tasks are remembered, so that their cards say how they ended. */
export const TASKS_KEPT = 20;

/**
 * What a state says of these while nothing is known. A PTY host from before them (feature `chat`, not `chat-ask`) sends a
 * state without them: a follower puts what it is told over this, and the rest of Chat goes on.
 */
export const NOTHING_SAID = {
  effort: null,
  tasks: [],
  doing: null,
  turnSince: null,
  lastTurnMs: null,
  thinkingTokens: null,
  context: null,
  limits: [],
} satisfies Partial<ChatState>;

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
export type ChatSetting = { model: string } | { mode: string } | { effort: string };
export type ChatSettingOutcome = { ok: true } | { ok: false; why: ChatRefusal } | { ok: false; error: string };

/**
 * What a page may ask of a running agent. Closed on purpose: there is no way to send it a request that isn't named here, and
 * each answer has only what is named in `ChatQueryAnswers`. None of them changes anything or uses the model.
 */
export type ChatQuery =
  | { ask: 'context' }
  | { ask: 'usage' }
  | { ask: 'files'; query: string }
  | { ask: 'output'; taskId: string }
  | { ask: 'mcp' }
  | { ask: 'rules' }
  /** What `rewind` to before that message of yours would change. */
  | { ask: 'rewind'; messageId: string };

export interface ChatQueryAnswers {
  context: {
    used: number;
    window: number;
    /** It compacts the conversation by itself at so many tokens. */
    compactAt?: number;
    parts: { name: string; tokens: number; kind: 'used' | 'free' | 'buffer' | 'deferred' }[];
  };
  /** Since it started. `costUsd`: at the API's list price, whatever the plan pays. */
  usage: {
    limits: ChatLimit[];
    costUsd?: number;
    ms?: number;
    models: { name: string; input: number; output: number; costUsd?: number }[];
  };
  /** As it would complete them, from its folder; one that ends in a separator is a folder. */
  files: { files: string[] };
  /** The end of what it printed; `cut`: there is more above it. */
  output: { text: string; cut: boolean };
  /** `is`: its own word for it (`connected`, `failed`, `needs-auth`, …). Never a server's settings: they can hold tokens. */
  mcp: { servers: { name: string; is: string; error?: string; tools?: number }[] };
  rules: { rules: { rule: string; does: 'allow' | 'ask' | 'deny'; where: string }[] };
  /** `stay`: how many more it changed that can't go back, since what was in them before wasn't kept. */
  rewind: { can: boolean; why?: string; files: string[]; added: number; removed: number; stay?: number };
}
export type ChatQueryAnswer<Q extends ChatQuery = ChatQuery> = ChatQueryAnswers[Q['ask']];

/** What a page may have it do, besides a message, an answer, a setting and Stop. Each is a click of the user's. */
export type ChatAct =
  | { do: 'stop-task'; taskId: string }
  /** The call that runs goes on in the background, and the turn with it. */
  | { do: 'background'; toolId: string }
  /** A message it holds: not sent after all. Refused once it was taken. */
  | { do: 'take-back'; messageId: string }
  /** Its files as they were before that message of yours. The conversation stays. */
  | { do: 'rewind'; messageId: string }
  | { do: 'mcp-reconnect'; server: string }
  | { do: 'mcp-toggle'; server: string; on: boolean };

type ChatNo = { ok: false; why: ChatRefusal } | { ok: false; error: string };
export type ChatQueryOutcome<Q extends ChatQuery = ChatQuery> = { ok: true; answer: ChatQueryAnswer<Q> } | ChatNo;
/** `but`: done, and what of it was left, in words. */
export type ChatActOutcome = { ok: true; but?: string } | ChatNo;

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
  ask<Q extends ChatQuery>(query: Q): Promise<ChatQueryOutcome<Q>>;
  act(act: ChatAct): Promise<ChatActOutcome>;
}
