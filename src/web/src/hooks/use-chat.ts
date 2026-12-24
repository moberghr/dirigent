import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { RunsIn } from '../../../core/api-types.js';
import {
  NOTHING_SAID,
  type ChatAbout,
  type ChatAct,
  type ChatAnswer,
  type ChatAsk,
  type ChatFrame,
  type ChatQuery,
  type ChatQueryAnswer,
  type ChatSetting,
  type ChatState,
} from '../../../core/chat/chat-live.js';
import { chatItems, type ChatItem, type ChatMessage } from '../../../core/chat/chat-view.js';
import type { ChatConversation, ChatConversationWire } from '../../../core/chat/chat-wire.js';
import {
  answerChat,
  askChat,
  doInChat,
  fetchChatPage,
  fetchConversations,
  followChat,
  goOnInConversation,
  sendChatMessage,
  setChat,
  stopChat,
  waitAfter,
  type ChatLink,
  type Heard,
  type Switched,
  type Told,
} from '../api/chat-api.js';
import type { SessionSummary } from '../api/client.js';
import { useSse } from '../api/events.js';
import {
  changeDraft,
  dueIn,
  keepSent,
  liveText,
  NOTHING_KNOWN,
  openAsks,
  pendingOf,
  storedSent,
  together,
  withAnswered,
  withChecked,
  withUnread,
  withKept,
  withNews,
  withOlder,
  withoutAgent,
  withoutAnswered,
  withoutSent,
  withoutTakenBack,
  withoutWaitingText,
  withRefusal,
  withSent,
  withState,
  withTakenBack,
  withText,
  wordsNow,
  type Known,
  type PendingMessage,
  type SentMessage,
  type SentPicture,
} from '../state/chat.js';
import { fromSpoken } from './use-chat-dictation.js';

export type { Heard, Told } from '../api/chat-api.js';

/** What you can do in it. The same functions as long as it is the same session. */
export interface ChatActs {
  /** Read what couldn't be read, and follow its agent, now. */
  retry: () => void;
  loadOlder: () => void;
  /**
   * The message is in `pending` at once, and what becomes of it is said there. Its pictures' object URLs aren't the composer's
   * any more: they are revoked here once it is gone.
   */
  send: (message: { text: string; pictures: SentPicture[] }) => void;
  /** One of `pending`, by its id, goes for a new message with the same text and pictures. */
  sendAgain: (id: string) => void;
  /** It goes from `pending` into the box, in front of what is there. One its agent holds is taken back first: refused once it was taken. */
  edit: (id: string) => Promise<Told>;
  /** It goes from `pending`, taken back as `edit` does it. */
  remove: (id: string) => Promise<Told>;
  /** Any answer to an ask: a prompt's, with what to do instead (`words`), a menu's, a form's. The ask is hidden at once; refused, it is in `asks` again. */
  answer: (answer: ChatAnswer) => Promise<Told>;
  /** End its turn. */
  stop: () => Promise<Told>;
  /** Its model, its permission mode or its effort. */
  set: (setting: ChatSetting) => Promise<Told>;
  /** What its running agent says to a question of the page's. Changes nothing, and starts nothing. */
  ask: <Q extends ChatQuery>(query: Q) => Promise<Heard<ChatQueryAnswer<Q>>>;
  /** Have it do something. Only for a click of yours. */
  act: (act: ChatAct) => Promise<Told>;
  /** The conversations it could go on with, newest first. */
  conversations: () => Promise<Heard<ChatConversation[]>>;
  /** Go on in another one: its agent is stopped and started there. `force`: also while it works or waits on you. */
  goOnIn: (conversation: string, force?: boolean) => Promise<Switched<ChatConversationWire>>;
}

/** A message of yours in the conversation: what a rewind goes back to. */
export interface YourMessage {
  /** Its id for its agent (`ChatQuery` and `ChatAct` `rewind`). */
  id: string;
  /** Its item, by its key. */
  key: string;
  text: string;
  time?: string;
}

export interface Chat extends ChatActs {
  /** False until the first page was read; a session seen before shows what it had at once, then the news. */
  loaded: boolean;
  /** Why the conversation can't be read, or its agent not followed; null: fine. It is tried again by itself; `retry` does it now. */
  error: string | null;
  items: ChatItem[];
  hasOlder: boolean;
  loadingOlder: boolean;
  /** The messages you wrote among `items`, oldest first; not commands, and not those that came without an id. */
  yours: YourMessage[];
  /** What you sent that isn't in the conversation, and what is known of each (state/chat.ts). */
  pending: PendingMessage[];
  live: { kind: 'text' | 'thinking'; text: string } | null;
  asks: ChatAsk[];
  /** Null: no agent of it runs in Chat (it sleeps); a message starts it. */
  state: ChatState | null;
  /** Its agent was heard, or that none is there, since this is shown. Until then a missing `state` says nothing. */
  heard: boolean;
  /** Its agent ended by itself: why, in words (`ChatState.reason`, or the ticket's `ended`). Gone once one runs. */
  ended: string | null;
  /** How its agent runs in the host, whatever the session says ('terminal': it has yet to be moved). */
  runs: RunsIn | null;
  /** What it said at its start. Kept from the last time, per agent, while none runs: null only when nothing was ever heard. */
  about: ChatAbout | null;
  /** The same, of this session's own agent only: another session's repo has other commands. */
  ownAbout: ChatAbout | null;
}

/** A session's Chat, to read from (`usePart`): the same object as long as it is the same session. */
export interface ChatStore {
  subscribe: (listener: () => void) => () => void;
  /** What is known of it now. Another object at every change, with each part of it that is the same still the same one. */
  view: () => Chat;
}

/** What is new is in the file, or will be within a moment: how long that moment is given before the last look. */
const LOOK_AGAIN_MS = 300;
/** How long a text that is written to the end waits for its message, once the news can be read. */
const WAITING_TEXT_MS = 2000;
/** How many sessions are remembered, besides those with a message in `pending`. */
const KEPT = 8;

/** The sessions shown last, the newest at the end: going back to one shows its Chat at once. */
const kept = new Map<string, SessionChat>();
/** What each agent said last that it can be told: a session whose agent sleeps offers it too. */
const abouts = new Map<string, ChatAbout>();

function chatOf(session: SessionSummary): SessionChat {
  let chat = kept.get(session.id);
  if (!chat) kept.set(session.id, (chat = new SessionChat(session.id, session.agent?.id ?? '')));
  return chat;
}

/**
 * A session's Chat: its conversation, read a page at a time, and its agent, followed while it is shown. An archived session
 * is read, not followed. Nothing here ever starts an agent but `send` and `goOnIn`. It renders nothing by itself: what shows
 * some of it takes that with `usePart`.
 */
export function useChat(session: SessionSummary): ChatStore {
  // The session's own, never this component's: nothing of another session can show, whatever arrives late.
  const chat = chatOf(session);
  const archived = !!session.archivedAt;
  useEffect(() => chat.show(archived), [chat, archived]);
  // Also when the stream is back: what it said meanwhile is lost.
  useSse('/events', { events: { 'sessions-changed': chat.changed }, onOpen: chat.changed });
  return chat;
}

/**
 * What `pick` takes of a Chat. It renders again only when that changed: a value, or a list or an object with another thing in it.
 * So what doesn't pick `live` isn't drawn again for each word its agent writes.
 */
export function usePart<Part>({ subscribe, view }: ChatStore, pick: (chat: Chat) => Part): Part {
  const last = useRef<{ chat: Chat; pick: (chat: Chat) => Part; part: Part }>(undefined);
  return useSyncExternalStore(subscribe, () => {
    const chat = view();
    const was = last.current;
    // Picked from the same Chat, it is the same part: React asks more than once, and draws for ever when a pick makes a new list each time.
    if (was?.chat === chat && was.pick === pick) return was.part;
    const part = pick(chat);
    last.current = { chat, pick, part: was && sameParts(was.part, part) ? was.part : part };
    return last.current.part;
  });
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype);

function sameParts(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isPlain(a) || !isPlain(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && Object.is(a[k], b[k]));
}

/** `make`, asked again only when what it is made from changed. */
function memo<From extends unknown[], Made>(make: (...from: From) => Made): (...from: From) => Made {
  let last: { from: From; made: Made } | undefined;
  return (...from) => {
    if (!last || from.some((v, i) => v !== last?.from[i])) last = { from, made: make(...from) };
    return last.made;
  };
}

type Timer = ReturnType<typeof setTimeout>;
/** What can go wrong by itself: reading the news, following its agent, reading an older page. */
type Trouble = 'read' | 'link' | 'older';
const NO_MESSAGES: ChatMessage[] = [];
const previewsOf = (sent: readonly SentMessage[]): string[] => sent.flatMap((m) => m.pictures.flatMap((p) => p.url ?? []));

/** What is known of one session in Chat, kept up to date while something shows it (`show`). */
class SessionChat {
  private known: Known = NOTHING_KNOWN;
  private readonly trouble: Record<Trouble, string | null> = { read: null, link: null, older: null };
  private loadingOlder = false;

  private readonly listeners = new Set<() => void>();
  /** How many show it now. None: nothing is followed, and no timer runs. */
  private shownBy = 0;
  private link: ChatLink | null = null;
  /** There is no agent to follow here (the demo): a page says what it does. */
  private fallback = false;
  private heard = false;

  private reading: Promise<boolean> | null = null;
  private readAgain = false;
  private failedReads = 0;
  private retryTimer?: Timer;
  private lookTimer?: Timer;
  /** When it is due. */
  private lookAt = 0;
  private textTimer?: Timer;
  /** Text it wrote since the last animation frame. */
  private gathered = '';
  private frame?: number;

  private readonly itemsOf = memo(chatItems);
  private readonly yoursOf = memo((messages: ChatMessage[]) =>
    messages.flatMap(({ at, id, time, records }): YourMessage[] => {
      const i = records.findIndex((r) => r.kind === 'you');
      const said = records[i];
      return id && said?.kind === 'you' ? [{ id, key: `${at}:${i}`, text: said.text, ...(time && { time }) }] : [];
    }),
  );
  private readonly pendingOf = memo((sent: Known['sent'], said: Known['said'], checked: Known['checked'], takenBack: Known['takenBack']) =>
    pendingOf({ sent, said, checked, takenBack }),
  );
  private readonly asksOf = memo((state: Known['state'], answered: Known['answered']) => openAsks({ state, answered }));
  private readonly liveOf = memo((block: Known['block'], read: Known['read']) => liveText({ block, read }));
  private drawn: Chat;

  constructor(
    private readonly id: string,
    private readonly agent: string,
  ) {
    this.drawn = this.draw();
  }

  // ---- For the hook ----

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  view = (): Chat => this.drawn;

  /** Something changed in some session. */
  changed = (): void => {
    if (this.fallback) void this.read();
    else this.link?.changed();
  };

  /** It is shown, until the returned function is called. */
  show(archived: boolean): () => void {
    kept.delete(this.id);
    kept.set(this.id, this);
    // Not one with a message in `pending`: its request may still be answered, and its previews are only here.
    const rest = [...kept.values()].filter((chat) => !chat.known.sent.length);
    for (const chat of rest.slice(0, -KEPT)) if (!chat.shownBy) chat.forget(chat.id);
    if (this.shownBy++ === 0) this.open(archived);
    return () => {
      if (--this.shownBy === 0) this.close();
    };
  }

  private open(archived: boolean): void {
    document.addEventListener('visibilitychange', this.seen);
    const known = withKept(this.known, storedSent(this.id));
    // Why its agent ended is the ticket's to say again: one may have run since.
    this.put(archived ? withoutAgent(known, null) : { ...known, ended: null });
    void this.read();
    if (archived) return this.lookForSent();
    // What you sent is looked for once its agent was heard, or can't be: until then it isn't so that nothing is known of it.
    this.link = followChat(this.id, {
      frame: (frame, first) => this.told(frame, first),
      none: (ended) => this.none(ended),
      fallback: () => {
        this.fallback = true;
        void this.read();
      },
      trouble: (error) => {
        this.fails('link', error);
        if (error) this.lookForSent();
      },
    });
  }

  private close(): void {
    this.link?.close();
    this.link = null;
    this.fallback = false;
    this.heard = false;
    this.trouble.link = null;
    document.removeEventListener('visibilitychange', this.seen);
    clearTimeout(this.retryTimer);
    clearTimeout(this.lookTimer);
    this.lookTimer = undefined;
    this.put(this.withGathered());
  }

  private forget(id: string): void {
    kept.delete(id);
    this.put(NOTHING_KNOWN);
  }

  /** The page is shown again: what couldn't be read is asked for at once (the link does the same for itself). */
  private seen = (): void => {
    if (!document.hidden && this.trouble.read) void this.lateLook();
  };

  // ---- What is drawn ----

  /** `inBox`: the previews that are the composer's again. */
  private put(known: Known, inBox: readonly string[] = []): void {
    // With nobody to see it, no text waits for its message: that is there when it is shown again.
    const next = this.shownBy ? known : withoutWaitingText(known);
    if (next === this.known) return;
    const { block, sent } = this.known;
    this.known = next;
    if (next.block !== block) {
      clearTimeout(this.textTimer);
      if (next.block?.over) this.waitForMessage();
    }
    if (next.sent !== sent) {
      keepSent(this.id, sent, next.sent);
      // The conversation shows its own pictures, and nothing needs those of a message that is gone.
      const needed = [...previewsOf(next.sent), ...inBox];
      for (const url of previewsOf(sent)) if (url.startsWith('blob:') && !needed.includes(url)) URL.revokeObjectURL(url);
    }
    this.tell();
  }

  /** The text goes when its message didn't come, but not while the news can't be read: it is all there is of that reply. */
  private waitForMessage(): void {
    this.textTimer = setTimeout(() => {
      if (this.reading || this.trouble.read) this.waitForMessage();
      else this.put(withoutWaitingText(this.known));
    }, WAITING_TEXT_MS);
  }

  private tell(): void {
    this.drawn = this.draw();
    for (const listener of [...this.listeners]) listener();
  }

  private fails(what: Trouble, error: string | null): void {
    if (this.trouble[what] === error) return;
    this.trouble[what] = error;
    this.tell();
  }

  private draw(): Chat {
    const { read, state, runs, ended, about, block, answered, sent, said, checked, takenBack } = this.known;
    const { trouble } = this;
    return {
      loaded: read !== null,
      error: trouble.read ?? trouble.link ?? trouble.older,
      retry: this.retry,
      items: this.itemsOf(read?.messages ?? NO_MESSAGES),
      yours: this.yoursOf(read?.messages ?? NO_MESSAGES),
      hasOlder: !!read?.before,
      loadingOlder: this.loadingOlder,
      loadOlder: this.loadOlder,
      pending: this.pendingOf(sent, said, checked, takenBack),
      live: this.liveOf(block, read),
      asks: this.asksOf(state, answered),
      state,
      heard: this.heard,
      ended,
      runs: state ? 'chat' : runs,
      about: about ?? abouts.get(this.agent) ?? null,
      ownAbout: about,
      send: this.send,
      sendAgain: this.sendAgain,
      edit: this.edit,
      remove: this.remove,
      answer: this.answer,
      stop: this.stop,
      set: this.set,
      ask: this.ask,
      act: this.act,
      conversations: this.conversations,
      goOnIn: this.goOnIn,
    };
  }

  // ---- Its conversation ----

  /**
   * Read what is new, to the end; one read at a time, and what is asked for while one runs is read after it. False: it
   * couldn't be read (and is tried again), or nobody shows it any more.
   */
  private read(): Promise<boolean> {
    if (!this.shownBy) return Promise.resolve(false);
    this.readAgain = true;
    this.reading ??= this.readNews();
    return this.reading;
  }

  private async readNews(): Promise<boolean> {
    try {
      while (this.readAgain && this.shownBy) {
        this.readAgain = false;
        const after = this.known.read?.after;
        const page = await fetchChatPage(this.id, after ? { after } : {});
        if (!page.ok) {
          this.readFailed(page.error);
          return false;
        }
        this.readAgain ||= page.wire.more;
        clearTimeout(this.retryTimer);
        this.failedReads = 0;
        this.trouble.read = null;
        // Of the demo only: what its agent does comes with the page, drawn in one go with it.
        const { live } = page.wire;
        const next = withNews(this.known, page.wire, this.link?.follows());
        if (live) this.hear({ ...withState(next, { ...NOTHING_SAID, ...live.state }), about: this.keepAbout(live.about) });
        else if (this.fallback) this.hear(withoutAgent(next, next.ended));
        else this.put(next);
      }
      return !this.readAgain;
    } finally {
      this.reading = null;
    }
  }

  private readFailed(error: string): void {
    this.fails('read', error);
    clearTimeout(this.retryTimer);
    if (!this.shownBy) return;
    this.retryTimer = setTimeout(() => {
      if (!document.hidden) void this.lateLook();
    }, waitAfter(++this.failedReads));
  }

  /** Something is in the file, or will be within a moment: read now, and once more after that moment. */
  private look(): void {
    if (!this.shownBy) return;
    void this.read();
    this.lookIn(LOOK_AGAIN_MS);
  }

  private lookIn(ms: number): void {
    clearTimeout(this.lookTimer);
    this.lookAt = Date.now() + ms;
    this.lookTimer = setTimeout(() => void this.lateLook(), ms);
  }

  /** What became of a message you sent is said only once the news were read since that was known (`dueIn`). */
  private lookForSent(): void {
    const due = Math.max(LOOK_AGAIN_MS, dueIn(this.known, Date.now()));
    const soonEnough = this.lookTimer !== undefined && this.lookAt <= Date.now() + due;
    if (this.shownBy && due < Infinity && !soonEnough) this.lookIn(due);
  }

  /** By now the file has whatever was said of it. */
  private async lateLook(): Promise<void> {
    clearTimeout(this.lookTimer);
    this.lookTimer = undefined;
    const began = wordsNow(this.known, Date.now());
    if (await this.read()) {
      this.put(withChecked(this.known, began));
      this.lookForSent();
    } else if (this.trouble.read && this.shownBy) {
      this.put(withUnread(this.known, began));
      // Besides the tries of `readFailed`, which can be far apart: one as the 30 s of a message are over.
      const due = dueIn(this.known, Date.now());
      if (due > 0 && due < Infinity && this.lookTimer === undefined) this.lookIn(due);
    }
  }

  private loadOlder = (): void => void this.readOlder();

  private async readOlder(): Promise<void> {
    const before = this.known.read?.before;
    if (!before || this.loadingOlder) return;
    this.loadingOlder = true;
    this.tell();
    const page = await fetchChatPage(this.id, { before });
    this.loadingOlder = false;
    this.trouble.older = page.ok ? null : page.error;
    const next = page.ok ? withOlder(this.known, page.wire, before) : this.known;
    if (next === this.known) this.tell();
    else this.put(next);
    // Another conversation by now: the news say so too, and what was there goes with them.
    if (page.ok && page.wire.reset) this.look();
  }

  private retry = (): void => {
    void this.lateLook();
    this.link?.again();
    if (!this.trouble.older) return;
    this.fails('older', null);
    void this.readOlder();
  };

  // ---- Its agent ----

  private told(frame: ChatFrame, first: boolean): void {
    // What was written before it was followed.
    if (first) this.look();
    switch (frame.type) {
      case 'text':
        this.gathered += frame.text;
        this.frame ??= requestAnimationFrame(() => this.put(this.withGathered()));
        return;
      case 'entry':
        return this.look();
      case 'about':
        return this.put({ ...this.known, about: this.keepAbout(frame.about) });
      case 'state': {
        this.hear(withState(this.withGathered(), frame.state));
        const { conversation } = frame.state;
        // A /clear: the news say so once the server knows it too.
        if (conversation && this.known.read && conversation !== this.known.read.conversation) this.look();
      }
    }
  }

  private none(ended: string | null): void {
    // How it runs instead is the page's to say, and what an agent in a terminal writes is told by nobody. The page read as
    // it was shown says so the first time.
    const readAgain = this.heard;
    this.hear(withoutAgent(this.withGathered(), ended ?? this.known.ended));
    if (readAgain) void this.read();
  }

  /** What its agent does now. Once its turn is over the last of it is read. */
  private hear(next: Known): void {
    this.heard = true;
    const busy = ({ state }: Known) => state?.work === 'working' || state?.work === 'starting';
    const over = busy(this.known) && !busy(next);
    this.put(next);
    if (over) this.look();
    else this.lookForSent();
  }

  /** What is known, with the text gathered so far. */
  private withGathered(): Known {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    const text = this.gathered;
    this.gathered = '';
    return text ? withText(this.known, text) : this.known;
  }

  private keepAbout(about: ChatAbout): ChatAbout {
    abouts.set(this.agent, about);
    return about;
  }

  private send = ({ text, pictures }: Pick<SentMessage, 'text' | 'pictures'>, known = this.known): void => {
    const message = { id: crypto.randomUUID(), text, pictures: pictures.map(({ id, url }) => ({ id, url })), at: Date.now() };
    this.put(withSent(known, message));
    this.lookForSent();
    void this.post(message);
  };

  /** At once, also while another is on its way: dirigent web keeps their order. */
  private async post({ id, text, pictures }: SentMessage): Promise<void> {
    const refused = await sendChatMessage(this.id, { text, id, ...(pictures.length ? { images: pictures.map((p) => p.id) } : {}) });
    if (refused !== null) this.put(withRefusal(this.known, id, refused));
    // Its agent may have been started for it.
    this.link?.again();
    // Whatever the answer was: it may be in the conversation.
    this.look();
  }

  private sendAgain = (id: string): void => {
    const message = this.known.sent.find((m) => m.id === id);
    if (message) this.send(message, withoutSent(this.known, id));
  };

  /** Its agent holds it: it is asked to let it go. Any other is only here. */
  private async takeBack({ id }: SentMessage): Promise<Told> {
    if (this.known.said.get(id) !== 'waits') return { ok: true };
    this.put(withTakenBack(this.known, id));
    const told = await doInChat(this.id, { do: 'take-back', messageId: id });
    if (!told.ok) this.put(withoutTakenBack(this.known, id));
    return told;
  }

  private edit = async (id: string): Promise<Told> => {
    const message = this.known.sent.find((m) => m.id === id);
    if (!message) return { ok: true };
    const told = await this.takeBack(message);
    if (told.ok) this.toBox(message);
    return told;
  };

  private toBox(message: SentMessage): void {
    const pictures = message.pictures.flatMap((p) => (p.url ? [{ n: 0, id: p.id, url: p.url }] : []));
    const gone =
      pictures.length < message.pictures.length ? 'Its pictures are gone since the page was loaded again: paste them again.' : null;
    this.put(withoutSent(withoutTakenBack(this.known, message.id), message.id), previewsOf([message]));
    const text = fromSpoken(this.id, message.text);
    changeDraft(this.id, (box) => together({ text, pictures }, box), gone);
  }

  private remove = async (id: string): Promise<Told> => {
    const message = this.known.sent.find((m) => m.id === id);
    const told = message ? await this.takeBack(message) : { ok: true as const };
    if (told.ok) this.put(withoutSent(withoutTakenBack(this.known, id), id));
    return told;
  };

  private answer = async (answer: ChatAnswer): Promise<Told> => {
    this.put(withAnswered(this.known, answer.askId));
    const told = await answerChat(this.id, answer);
    if (!told.ok) this.put(withoutAnswered(this.known, answer.askId));
    return told;
  };

  private stop = (): Promise<Told> => stopChat(this.id);
  private set = (setting: ChatSetting): Promise<Told> => setChat(this.id, setting);
  private ask = <Q extends ChatQuery>(query: Q): Promise<Heard<ChatQueryAnswer<Q>>> => askChat(this.id, query);
  private act = (act: ChatAct): Promise<Told> => doInChat(this.id, act);
  private conversations = (): Promise<Heard<ChatConversation[]>> => fetchConversations(this.id);
  private goOnIn = async (conversation: string, force = false): Promise<Switched<ChatConversationWire>> => {
    const r = await goOnInConversation(this.id, conversation, force);
    this.link?.again();
    this.look();
    return r;
  };
}
