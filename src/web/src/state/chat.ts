import type { RunsIn } from '../../../core/api-types.js';
import type {
  ChatAbout,
  ChatAsk,
  ChatCommand,
  ChatModel,
  ChatSentMessage,
  ChatSentState,
  ChatState,
} from '../../../core/chat/chat-live.js';
import { stripAnsi, type ChatMessage } from '../../../core/chat/chat-view.js';
import type { ChatPageWire } from '../../../core/chat/chat-wire.js';

/**
 * A session in Chat as its page knows it. Pure, but for what the browser keeps (the drafts, and what you sent): what you are
 * writing (drafts, `/` suggestions, the model's and the mode's names), and `Known`, what is put together from the pages of its
 * conversation, the frames of its agent and what you sent (hooks/use-chat.ts brings them, in whatever order they come).
 */

// ---- Drafts ----

/**
 * A picture in the composer or in a message shown at once: `url` an object URL or data URL for its preview, `id` once
 * dirigent web keeps it.
 */
export interface ChatPicture {
  n: number;
  url: string;
  id?: string;
  error?: string;
}
export interface ChatDraft {
  text: string;
  pictures: ChatPicture[];
}
export const EMPTY_DRAFT: ChatDraft = { text: '', pictures: [] };

const drafts = new Map<string, ChatDraft>();
/** Per window, as the browser's back button is: two windows on one session each keep what is typed in them. */
const draftKey = (sessionId: string): string => `work-web:chat-draft:${sessionId}`;

/**
 * The draft of a session's composer, kept while the page is open (its text across a reload too: a picture's preview doesn't
 * outlive the page). Not React state: writing one re-renders nothing. Its pictures' object URLs are the composer's until it
 * is sent (`useChat`'s `send`).
 */
export function draftOf(sessionId: string): ChatDraft {
  const kept = drafts.get(sessionId);
  if (kept) return kept;
  try {
    const text = sessionStorage.getItem(draftKey(sessionId));
    return text ? { text, pictures: [] } : EMPTY_DRAFT;
  } catch {
    return EMPTY_DRAFT; // blocked storage
  }
}

/** Keep it; an empty one is forgotten. */
export function keepDraft(sessionId: string, draft: ChatDraft): void {
  if (draft.text || draft.pictures.length) drafts.set(sessionId, draft);
  else drafts.delete(sessionId);
  try {
    if (draft.text) sessionStorage.setItem(draftKey(sessionId), draft.text);
    else sessionStorage.removeItem(draftKey(sessionId));
  } catch {
    /* blocked or full: it is kept until a reload */
  }
}

export type DraftChange = (was: ChatDraft) => ChatDraft;

/** `why`: what is wrong, said under the box from now on; null: nothing is any more; left out: what was said stays. */
export type PutDraft = (change: DraftChange, why?: string | null) => void;

/** The composer on screen, by session (`changeDraft`). */
export const onScreen = new Map<string, { now: () => ChatDraft; put: PutDraft }>();

/**
 * Change a session's draft where it is now: in the composer that shows it, else where it is kept. What is asked of the server
 * is answered later, when you may be in another session, or back in this one with a new composer.
 */
export function changeDraft(sessionId: string, change: DraftChange, why?: string | null): void {
  const composer = onScreen.get(sessionId);
  if (composer) composer.put(change, why);
  else keepDraft(sessionId, change(draftOf(sessionId)));
}

export const numbered = (pictures: ChatPicture[]): ChatPicture[] => pictures.map((p, i) => ({ ...p, n: i + 1 }));

/** A message to be written anew, and what is in the box: both, the message first. */
export const together = (message: ChatDraft, box: ChatDraft): ChatDraft => ({
  text: [message.text, box.text].filter(Boolean).join('\n\n'),
  pictures: numbered([...message.pictures, ...box.pictures]),
});

// ---- What an agent wrote, before you allow it ----

/** Characters that turn the direction of the text after them, and are not seen themselves. */
const TURNS_TEXT = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * The text with those characters shown instead of obeyed: `<U+2067>`. A browser would else draw a command in another order
 * than the one it runs in, and you would allow what you didn't see. (CSS can't do it: such a character starts its own direction.)
 */
export const asWritten = (text: string): string =>
  text.replace(TURNS_TEXT, (c) => `<U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`);

// ---- Commands, models, modes ----

/**
 * The commands for what is typed: the text is `/` and the start of a name, nothing after it. Best first: a name that starts
 * with it (the whole name before a longer one), an alias that does, one that contains it. [] when there is nothing to suggest.
 */
export function suggestCommands(text: string, commands: readonly ChatCommand[]): ChatCommand[] {
  const typed = /^\/([^\s/]*)$/.exec(text)?.[1].toLowerCase();
  if (typed === undefined) return [];
  const rank = ({ name, aliases = [] }: ChatCommand): number => {
    const lower = name.toLowerCase();
    if (lower === typed) return 0;
    if (lower.startsWith(typed)) return 1;
    if (aliases.some((a) => a.toLowerCase().startsWith(typed))) return 2;
    return lower.includes(typed) ? 3 : 4;
  };
  return commands
    .map((command) => ({ command, rank: rank(command) }))
    .filter((c) => c.rank < 4)
    .sort((a, b) => a.rank - b.rank)
    .map((c) => c.command);
}

/** Commands that are only a menu: they never work without a terminal. */
const MENUS = ['permissions', 'login', 'resume', 'theme'];

/** The name of the `/` command a text is; undefined: it isn't one, as a path such as /etc/hosts isn't. */
const commandIn = (text: string): string | undefined => /^\/(\p{L}[\p{L}\p{N}_:.-]*)(?:\s|$)/u.exec(text)?.[1];

/**
 * The name of a `/` command that isn't among those that work without a terminal; null: not a command, known, or nothing is
 * known yet: then only one that is a menu is named.
 */
export function needsTerminal(text: string, about: ChatAbout | null): string | null {
  const name = commandIn(text);
  if (!name) return null;
  const typed = name.toLowerCase();
  // An agent that named no command at all didn't say what it can do.
  if (!about?.commands.length) return MENUS.includes(typed) ? name : null;
  const known = about.commands.some((c) => [c.name, ...(c.aliases ?? [])].some((n) => n.toLowerCase() === typed));
  return known ? null : name;
}

/**
 * Which of the models is the current one, as its `value`; null: none of them (the bar then shows `current` itself).
 * `chosen`: the value you last picked here, which wins where two stand for the same model.
 */
export function currentModel(models: readonly ChatModel[], current: string | null, chosen?: string | null): string | null {
  const same = models.filter((m) => m.value === current || (current !== null && m.resolved === current));
  return (same.find((m) => m.value === chosen) ?? same.find((m) => m.value === current) ?? same[0])?.value ?? null;
}

const MODES = new Map([
  ['default', 'Ask before edits'],
  ['acceptEdits', 'Accept edits'],
  ['plan', 'Plan'],
  ['auto', 'Auto'],
]);
/** A permission mode in words; one not known here as it is. */
export const modeName = (mode: string): string => MODES.get(mode) ?? mode;

// ---- What you sent ----

/** A picture of a message: its id at dirigent web, and its preview's address, which doesn't outlive the page. */
export interface SentPicture {
  id: string;
  url?: string;
}
/** Yours, until the conversation has a message with its id. */
export interface SentMessage {
  id: string;
  text: string;
  pictures: SentPicture[];
  /** When you sent it (ms). */
  at: number;
  /** dirigent web refused it: why. */
  refused?: string;
}

const sentKey = (sessionId: string): string => `work-web:chat-sent:${sessionId}`;

/** The messages you sent that are kept for a session, also from another window or before a reload; [] when none can be read. */
export function storedSent(sessionId: string): SentMessage[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(sentKey(sessionId)) ?? '[]');
    return Array.isArray(stored) ? stored.flatMap(sentFrom) : [];
  } catch {
    return []; // blocked storage, or not ours
  }
}

function sentFrom(stored: unknown): SentMessage[] {
  const { id, text, pictures, at, refused } = (stored ?? {}) as Partial<Record<keyof SentMessage, unknown>>;
  if (typeof id !== 'string' || typeof text !== 'string' || typeof at !== 'number' || !Array.isArray(pictures)) return [];
  if (!pictures.every((p) => typeof p === 'string')) return [];
  const message = { id, text, pictures: pictures.map((p) => ({ id: p })), at: Math.min(at, Date.now()) };
  return [typeof refused === 'string' ? { ...message, refused } : message];
}

/** Keep what changed between two lists of them, and only that: another window may have changed the others. */
export function keepSent(sessionId: string, was: readonly SentMessage[], now: readonly SentMessage[]): void {
  const kept = new Map(storedSent(sessionId).map((m) => [m.id, m]));
  for (const { id } of was) if (!now.some((m) => m.id === id)) kept.delete(id);
  for (const m of now) if (!was.includes(m)) kept.set(m.id, m);
  try {
    if (!kept.size) return localStorage.removeItem(sentKey(sessionId));
    const messages = [...kept.values()].map((m) => ({ ...m, pictures: m.pictures.map((p) => p.id) }));
    localStorage.setItem(sentKey(sessionId), JSON.stringify(messages));
  } catch {
    /* blocked or full: they are kept until a reload */
  }
}

// ---- What is known of a session in Chat ----

/** The part of the conversation that was read. */
interface Read {
  conversation: string | null;
  /** In the file's order, each once: `at` names one within its conversation. */
  messages: ChatMessage[];
  before: string | null;
  after: string | null;
}

/** The block of text being written, or the last one until its message was read. */
interface Block {
  kind: 'text' | 'thinking';
  text: string;
  /** The conversation it is in, as its agent says it. */
  of: string | null;
  /** Where the last message known stood when it began: its own is after that. */
  since: number;
  /** It is written to the end, and only waits for its message. */
  over: boolean;
}

export interface Known {
  /** Null until its first page was read. */
  read: Read | null;
  /** How its agent runs, as the last page said. */
  runs: RunsIn | null;
  /** Null: no agent of it runs in Chat. */
  state: ChatState | null;
  ended: string | null;
  about: ChatAbout | null;
  block: Block | null;
  /** The asks you answered, by their ids, until the agent no longer names them. */
  answered: readonly string[];
  /** What you sent that the conversation doesn't have, in that order. */
  sent: SentMessage[];
  /** What its agent says of the messages it was sent, by their ids; `done` and `lost` for good, also once it names them no more. */
  said: ReadonlyMap<string, ChatSentState>;
  /** What was known of them (`wordsNow`) as the last read of the news began that came to its end. */
  checked: ReadonlyMap<string, Word>;
}

export const NOTHING_KNOWN: Known = {
  read: null,
  runs: null,
  state: null,
  ended: null,
  about: null,
  block: null,
  answered: [],
  sent: [],
  said: new Map(),
  checked: new Map(),
};

const lastAt = (known: Known): number => known.read?.messages.at(-1)?.at ?? -1;

/**
 * The newest page, or one of news: behind what is there if it goes on from it, else in its place (`reset`, a /clear).
 * `followed`: its agent is, so what is known of it is what it says now.
 */
export function withNews(known: Known, page: ChatPageWire, followed = false): Known {
  const { read, block } = known;
  const another = read !== null && page.conversation !== read.conversation;
  const goesOn = read !== null && !page.reset && !another;
  const news = goesOn ? page.messages.filter((m) => m.at > lastAt(known)) : page.messages;
  // The same list when nothing came: what is drawn from it is made anew with it.
  const messages = !goesOn ? news : news.length ? [...read.messages, ...news] : read.messages;
  /** The text is of the conversation that goes: its message went with it, or is never read any more. */
  const gone = another && read.conversation !== null && block?.of === read.conversation;
  return {
    ...known,
    read: { conversation: page.conversation, messages, before: goesOn ? read.before : page.before, after: page.after },
    runs: page.runs,
    // All of another conversation than the one that was read is new too.
    sent: notIn(news, known, goesOn || another, followed),
    // Another conversation counts from its own start; one opened in the middle of a reply from what that reply is to.
    block: gone ? null : goesOn || !block ? block : { ...block, since: read || block.over ? -1 : lastAsked(messages) },
  };
}

/**
 * What you sent that isn't in these messages, which name it by its id. An agent may take those that waited together as one: a
 * message that says them all, each in lines of its own, under the id of the last. So the others are there too as far as it
 * says them; not one that may only say the same as one that was taken: refused, or shown as lost before these were read
 * (`news`). The last can be from elsewhere (another window, a note), its id not among these: that is looked at only in what
 * is `news`, since you may have said the same long ago, and never for one that its agent, `followed`, says still waits.
 */
function notIn(messages: ChatMessage[], known: Pick<Known, 'sent' | 'said' | 'checked'>, news = false, followed = false): SentMessage[] {
  const { sent } = known;
  const here = new Set<SentMessage>();
  for (const { id, records } of messages) {
    const last = sent.findIndex((m) => m.id === id);
    if (last >= 0) here.add(sent[last]);
    else if (!id || !news) continue;
    const all = inLines(records.map((r) => (r.kind === 'picture' ? PICTURE : r.kind === 'you' ? r.text : '')));
    // Of one from elsewhere nothing is known but that it ends the message: its last line is no other's.
    let says = last >= 0 ? (aheadOf(sent[last], all) ?? all) : all.slice(0, all.lastIndexOf('\n', all.length - 2) + 1);
    for (const m of sent.slice(0, last >= 0 ? last : undefined).reverse()) {
      const as = sentAs(m, known);
      if (as === 'refused' || (news && as === 'lost') || (last < 0 && followed && as === 'waits')) continue;
      const rest = aheadOf(m, says);
      if (rest === null) continue;
      here.add(m);
      says = rest;
    }
  }
  return here.size ? sent.filter((m) => !here.has(m)) : sent;
}
/** Stands for a picture among the texts of a message; nobody types it. */
const PICTURE = '\0';
/** Texts as whole lines, a line end before and after each; without empty lines, or spaces around one. */
const inLines = (texts: string[]): string => {
  const lines = texts.flatMap((t) => t.split('\n')).map((l) => l.trim());
  return `\n${lines.filter(Boolean).join('\n')}\n`;
};
/** What these lines say ahead of a message's own; null: they don't say it. */
function aheadOf({ text, pictures }: SentMessage, says: string): string | null {
  const at = says.lastIndexOf(inLines([...pictures.map(() => PICTURE), stripAnsi(text)]));
  return at < 0 ? null : says.slice(0, at + 1);
}

/** Where the agent was last given something to go on with: your message, or a tool's result. -1: not in these. */
const lastAsked = (messages: ChatMessage[]): number =>
  messages.filter((m) => m.records.some((r) => ['you', 'picture', 'command', 'tool-result'].includes(r.kind))).at(-1)?.at ?? -1;

/** The page that was asked for `before` a cursor, in front; thrown away when that isn't where the conversation begins here any more. */
export function withOlder(known: Known, page: ChatPageWire, before: string): Known {
  const { read } = known;
  if (!read || page.reset || page.conversation !== read.conversation || read.before !== before) return known;
  const first = read.messages[0]?.at ?? Infinity;
  const older = page.messages.filter((m) => m.at < first);
  return { ...known, read: { ...read, messages: [...older, ...read.messages], before: page.before }, sent: notIn(older, known) };
}

/** What its agent does, as it says it: `state.live` is the whole text of its block so far. */
export function withState(was: Known, state: ChatState): Known {
  const known = withSaid(was, state.sent);
  if (state.work === 'ended') return withoutAgent(known, state.reason ?? null);
  return {
    ...known,
    state,
    ended: null,
    block: nextBlock(known, state.live, state.conversation),
    answered: known.answered.filter((id) => state.asks.some((a) => a.id === id)),
  };
}

/** No agent of it runs in Chat. `ended`: why the last one ended by itself; null: it was stopped, or nobody knows. */
export function withoutAgent(known: Known, ended: string | null): Known {
  return {
    ...withSaid(known, []),
    state: null,
    runs: known.runs === 'chat' ? null : known.runs,
    ended,
    block: nextBlock(known, null, null),
    answered: [],
  };
}

/** `of`: the conversation its agent is in. */
function nextBlock(known: Known, live: ChatState['live'], of: string | null): Block | null {
  const { block } = known;
  // Thinking mostly has no text to wait for.
  if (!live) return !block?.text.trim() ? null : block.over ? block : { ...block, over: true };
  // One goes on by growing; any other is a new one. After a lost connection too.
  const same = block && !block.over && block.kind === live.kind && live.text.startsWith(block.text);
  return { ...live, of, since: same ? block.since : lastAt(known), over: false };
}

/** More of the text being written. */
export function withText(known: Known, text: string): Known {
  const { block } = known;
  return block && !block.over ? { ...known, block: { ...block, text: block.text + text } } : known;
}

/** Its message didn't come: the text of a block that is over goes all the same. */
export const withoutWaitingText = (known: Known): Known => (known.block?.over ? { ...known, block: null } : known);

/**
 * The text being written, as it is shown. It gives way to its message without a gap and without both at once: the agent
 * says "a message" and "nothing is being written" in either order, and the page reads the message later still. So the text
 * stays until a message that begins with it was read, whatever was said before.
 */
export function liveText({ block, read }: Pick<Known, 'block' | 'read'>): { kind: 'text' | 'thinking'; text: string } | null {
  if (!block) return null;
  const text = stripAnsi(block.text); // as its message has it
  const start = text.trim();
  const messages = read?.messages ?? [];
  for (let i = messages.length - 1; start && i >= 0 && messages[i].at > block.since; i--) {
    if (messages[i].records.some((r) => r.kind === block.kind && r.text.trim().startsWith(start))) return null;
  }
  return { kind: block.kind, text };
}

/** What it asks and you haven't answered. */
export function openAsks({ state, answered }: Pick<Known, 'state' | 'answered'>): ChatAsk[] {
  return state?.asks.filter((a) => !answered.includes(a.id)) ?? [];
}
export const withAnswered = (known: Known, askId: string): Known => ({ ...known, answered: [...known.answered, askId] });
/** The answer was refused: it is asked again, unless the agent took it back meanwhile. */
export const withoutAnswered = (known: Known, askId: string): Known => ({
  ...known,
  answered: known.answered.filter((id) => id !== askId),
});

// ---- What became of what you sent ----

/** How long nothing may be known of a message before that is said. */
export const UNKNOWN_AFTER_MS = 30_000;

/** What is known of a message besides the conversation: its agent's word, or that there was none for long. */
type Word = ChatSentState | 'unknown';
/** What is shown of one. `sending`: nothing to say yet; `done`: nothing any more, and it goes. */
export type SentAs = Word | 'sending' | 'refused';
export interface PendingMessage extends SentMessage {
  as: SentAs;
}

export const pendingOf = (known: Pick<Known, 'sent' | 'said' | 'checked'>): PendingMessage[] =>
  known.sent.map((m) => ({ ...m, as: sentAs(m, known) }));

/** By what is known now, never by how that came about (the table in docs/specs/2026-12-22-session-chat.md, "Messages on their way"). */
function sentAs(message: SentMessage, known: Pick<Known, 'said' | 'checked'>): SentAs {
  const word = wordOn(message, known);
  if (standsAlone(word) || known.checked.get(message.id) === word) return word;
  return word === 'done' ? 'taken' : 'sending';
}

/** A refusal counts only as long as its agent says nothing: it can be a call that failed on the way, and arrived all the same. */
const wordOn = ({ id, refused }: SentMessage, { said }: Pick<Known, 'said'>): Word | 'refused' =>
  said.get(id) ?? (refused === undefined ? 'unknown' : 'refused');
/** True as it is. With any other word it may be in the conversation all the same, until that was read since. */
const standsAlone = (word: Word | 'refused'): boolean => ['refused', 'waits', 'taken'].includes(word);

/** What is known now of each. */
export const wordsNow = ({ sent, said }: Known, now: number): Known['checked'] =>
  new Map(
    sent.flatMap(({ id, at }): Array<[string, Word]> => {
      const word = said.get(id) ?? (now - at >= UNKNOWN_AFTER_MS ? 'unknown' : null);
      return word ? [[id, word]] : [];
    }),
  );

/** The news were read to their end, and don't have them. `began`: what was known as that read began. */
export function withChecked(known: Known, began: Known['checked']): Known {
  if (!known.sent.length) return known;
  const next = { ...known, checked: began };
  return { ...next, sent: known.sent.filter((m) => sentAs(m, next) !== 'done') };
}

/** The news can't be read. That nothing is known is true all the same; any other word waits until they are. */
export function withUnread(known: Known, began: Known['checked']): Known {
  const unknown = [...began].filter(([id, word]) => word === 'unknown' && known.checked.get(id) !== word);
  return unknown.length ? { ...known, checked: new Map([...known.checked, ...unknown]) } : known;
}

/** In how many ms the news have to be read for one of them, as its word is known by then; Infinity: for none. */
export const dueIn = (known: Known, now: number): number =>
  Math.min(
    ...known.sent.map((message) => {
      const word = wordOn(message, known);
      if (standsAlone(word) || known.checked.get(message.id) === word) return Infinity;
      return word === 'unknown' ? Math.max(0, message.at + UNKNOWN_AFTER_MS - now) : 0;
    }),
  );

/** What its agent says of them now; `[]`: there is none. Another agent knows nothing of what the last one held. */
function withSaid(known: Known, now: readonly ChatSentMessage[]): Known {
  const said = new Map(now.map((m) => [m.id, m.is]));
  for (const { id } of known.sent) {
    const last = known.said.get(id);
    if (!said.has(id) && (last === 'done' || last === 'lost')) said.set(id, last);
  }
  // What was read since the last word on it wasn't since this one.
  const checked = new Map([...known.checked].filter(([id, word]) => word === (said.get(id) ?? 'unknown')));
  return { ...known, said, checked };
}

/** With those that were kept (`storedSent`), as far as the conversation isn't known to have them. */
export function withKept(known: Known, kept: readonly SentMessage[]): Known {
  const here = new Map(known.sent.map((m) => [m.id, m]));
  for (const m of kept) here.set(m.id, { ...m, pictures: here.get(m.id)?.pictures ?? m.pictures });
  const sent = [...here.values()].sort((a, b) => a.at - b.at);
  return { ...known, sent: notIn(known.read?.messages ?? [], { ...known, sent }) };
}

export const withSent = (known: Known, message: SentMessage): Known => ({ ...known, sent: [...known.sent, message] });
export const withoutSent = (known: Known, id: string): Known => ({ ...known, sent: known.sent.filter((m) => m.id !== id) });
export const withRefusal = (known: Known, id: string, refused: string): Known =>
  known.sent.some((m) => m.id === id) ? { ...known, sent: known.sent.map((m) => (m.id === id ? { ...m, refused } : m)) } : known;
