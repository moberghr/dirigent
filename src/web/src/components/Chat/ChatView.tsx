import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import type { RunsIn } from '../../../../core/api-types.js';
import type { ChatAnswer, ChatAsk as Ask } from '../../../../core/chat/chat-live.js';
import { SETTING_UP } from '../../../../core/pty/start-refused.js';
import type { SessionSummary } from '../../api/client.js';
import { usePart, useChat, type Chat, type ChatStore, type Told } from '../../hooks/use-chat.js';
import { ChatPageContext, useChatPage, useChatPart, type ChatPage } from '../../hooks/use-chat-page.js';
import { FORM_NAME } from '../../hooks/use-runs-in.js';
import type { ChatPanel } from '../../state/chat-panels.js';
import { platformOf } from '../../state/terminal-links.js';
import { agentName } from '../../state/session-display.js';
import { Dialog } from '../../ui/Dialog.js';
import { Button } from '../../ui/index.js';
import { useSetupState } from '../Dashboard/SetupChip.js';
import { ChatAsk } from './ChatAsk.js';
import { ChatComposer } from './ChatComposer.js';
import { ChatLimitLine } from './ChatContext.js';
import { ChatFind } from './ChatFind.js';
import { ChatMessages } from './ChatMessages.js';
import { ChatPanels } from './ChatPanels.js';
import { ChatRunning } from './ChatRunning.js';
import { ChatStatus } from './ChatStatus.js';
import { ChatWhere } from './ChatWhere.js';

interface Props {
  session: SessionSummary;
  /** Its tab is the one you see. Kept behind another one, it has what you filled in and where you read. */
  shown: boolean;
  /** The session is being switched: nothing is sent meanwhile. */
  switching: RunsIn | null;
  /** The switch, for what Chat can't do (a command that needs a terminal, an agent that still runs in one). */
  onSwitch: (to: RunsIn) => void;
}

/**
 * A session in Chat: its conversation as messages, what its agent asks, and the box you write in. Showing it starts no
 * agent; a message does. Keyed by the session's id where it is used, so nothing here is another session's.
 *
 * Its parts, from the top, each in a file of its own and a place of its own (chat.css), all as wide as the column of text:
 *
 *   ChatWhere       where you are: one line
 *   ChatFind        find in the conversation, while it is open (Ctrl+F)
 *   ChatMessages    the conversation, which scrolls and takes what the rest leaves
 *   ChatRunning     what runs beside the turn; nothing there when nothing does
 *   ChatAsk         what it asks: one card each
 *   Notices         what is wrong or runs out (ChatLimitLine), and what went wrong with something you pressed (`say`)
 *   ChatStatus      what it does now: a line that is always there
 *   ChatPanels      the panel that is open, over the box
 *   ChatComposer    the box: the text, and in its foot its tools, ChatPicks, ChatContextRing, Stop and Send
 *
 * They take no props but ChatAsk, ChatFind (`onClose`) and ChatSubagent (`of`, `Items`): what they show and do they take from
 * the page's context (hooks/use-chat-page.ts), so one that changes is drawn alone. This file has only what is between them:
 * where you read, where the focus goes, which panel is open.
 */
export function ChatView({ session, shown, switching, onSwitch }: Props) {
  const store = useChat(session);
  const name = agentName(session);
  const archived = !!session.archivedAt;
  const settingUp = useSetupState(session.id).state?.run?.state === 'running';
  const [panel, openPanel] = useState<ChatPanel | null>(null);
  const [picture, showPicture] = useState<string | null>(null);
  const [wrong, say] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  const work = usePart(store, workOf);

  const box = useRef<HTMLDivElement>(null);
  const place = usePlace(usePart(store, (chat) => chat.items.at(-1)?.key));
  const { box: list, toEnd, toItem, letGo } = place;
  const toList = useCallback(() => list.current?.focus({ preventScroll: true }), [list]);
  const toBox = useCallback(() => {
    const text = box.current?.querySelector('textarea');
    if (text) text.focus();
    else toList();
  }, [toList]);
  const { asks, answer, answering } = useAsks(store, toBox);
  const switchTo = useLatest(onSwitch);

  const closed = switching ? `Switching to ${FORM_NAME[switching]}…` : null;
  const page = useMemo(
    (): ChatPage => ({
      ...{ store, session, name, archived, shown, settingUp, closed, asks, panel },
      ...{ openPanel, say, toBox, toEnd, toItem, showPicture },
      onSwitch: switchTo,
    }),
    [store, session, name, archived, shown, settingUp, closed, asks, panel, toBox, toEnd, toItem, switchTo],
  );

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented || e.altKey) return;
    if (e.key === 'F6' && !e.ctrlKey && !e.metaKey) {
      const part = partBeside(e.currentTarget, e.target as Element, e.shiftKey ? 'above' : 'below');
      if (!part) return;
      e.preventDefault();
      const newest = e.shiftKey && part === list.current ? newestInView(part) : undefined;
      if (newest) newest.focus({ preventScroll: true });
      else if (part === list.current) toList();
      else if (part.contains(box.current?.querySelector('textarea') ?? null)) toBox();
      else part.querySelector<HTMLElement>(CAN_FOCUS)?.focus();
    } else if (e.key.toLowerCase() === 'f' && !e.shiftKey && (platformOf(navigator.platform) === 'mac' ? e.metaKey : e.ctrlKey)) {
      // The browser's own search sees only what is drawn, and not what is folded.
      e.preventDefault();
      setFinding(true);
      // Open already: back to its words, to write others over them.
      const words = e.currentTarget.querySelector<HTMLInputElement>('.wd-chat-find input');
      words?.focus();
      words?.select();
    }
  };

  return (
    <ChatPageContext value={page}>
      <div className="wd-chat" data-work={work} data-asks={asks.length && !closed && !archived ? '' : undefined} onKeyDown={onKeyDown}>
        <div className="wd-chat-head">
          <ChatWhere />
          {finding && (
            <ChatFind
              onClose={() => {
                setFinding(false);
                letGo();
                toBox();
              }}
            />
          )}
        </div>
        <Conversation place={place} toList={toList} />
        <div className="wd-chat-dock">
          {!archived && <ChatRunning />}
          {!archived && asks.length > 0 && (
            // Out of sight while it is switched, not gone: cancelled or refused, what you had filled in is still there.
            <div className="wd-chat-asks" ref={answering} hidden={!!closed}>
              {asks.map((ask) => (
                <ChatAsk key={ask.id} ask={ask} onAnswer={(a) => answer(ask, a)} />
              ))}
            </div>
          )}
          <div className="wd-chat-notices" role="status">
            {!switching && <Troubles toList={toList} />}
            {!archived && <ChatLimitLine />}
            {wrong && (
              <p className="wd-chat-bad" role="alert">
                {wrong}
              </p>
            )}
          </div>
          <div className="wd-chat-foot" ref={box}>
            {archived ? (
              <p className="wd-chat-quiet wd-chat-archived">This session is archived: restore it to write to it again.</p>
            ) : (
              <>
                <ChatStatus />
                <div className="wd-chat-box">
                  <ChatPanels />
                  <ChatComposer />
                </div>
              </>
            )}
          </div>
        </div>
        {picture && (
          <Dialog title="Picture" size="xl" onClose={() => showPicture(null)}>
            <img className="wd-chat-picture-large" src={picture} alt="A picture of the conversation" />
          </Dialog>
        )}
      </div>
    </ChatPageContext>
  );
}

/** What F6 and Shift+F6 go round: in the message box Shift+Tab is the next permission mode, so it has no way up without them. */
const PARTS = '.wd-chat-list, .wd-chat-running, .wd-chat-asks:not([hidden]), .wd-chat-box';
const CAN_FOCUS = 'button:not(:disabled), a[href], input:not(:disabled), select, textarea, [tabindex="0"]';

/** The next part above or below the one you are in, round at the ends; undefined: what you are in is over the page (a dialog). */
function partBeside(page: Element, from: Element, to: 'above' | 'below'): Element | undefined {
  if (!page.contains(from)) return undefined;
  const side = to === 'above' ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING;
  const others = [...page.querySelectorAll(PARTS)].filter((p) => !p.contains(from));
  const there = others.filter((p) => p.compareDocumentPosition(from) & side);
  return (there.length ? there : others).at(to === 'above' ? -1 : 0);
}

/** The last thing of the conversation you can press, of what is in view: from it Shift+Tab goes back through what was said. */
function newestInView(list: Element): HTMLElement | undefined {
  const { top, bottom } = list.getBoundingClientRect();
  return [...list.querySelectorAll<HTMLElement>(CAN_FOCUS)].reverse().find((el) => {
    const at = el.getBoundingClientRect();
    return at.height > 0 && at.top >= top && at.bottom <= bottom;
  });
}

/** What it does, for the page's stylesheet and its tests: words change, this doesn't. */
const workOf = ({ state }: Chat): 'asleep' | 'starting' | 'idle' | 'working' | 'waits' =>
  !state || state.work === 'ended' ? 'asleep' : state.asks.length ? 'waits' : state.work;

/** The same function as long as it is there, and always the newest one that is called. */
function useLatest<Args extends unknown[]>(fn: (...args: Args) => void): (...args: Args) => void {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: Args) => latest.current(...args), []);
}

// ---- The conversation, in its place ----

const Conversation = memo(function Conversation({ place, toList }: { place: ListPlace; toList: () => void }) {
  const { name, archived, closed, settingUp } = useChatPage();
  const { fits, toEnd } = place;
  const { items, error, loaded, hasOlder, loadingOlder, loadOlder } = useChatPart((chat) => ({
    items: chat.items,
    error: chat.error,
    loaded: chat.loaded,
    hasOlder: chat.hasOlder,
    loadingOlder: chat.loadingOlder,
    loadOlder: chat.loadOlder,
  }));
  const empty = useChatPart((chat) => !chat.items.length && !chat.pending.length && !chat.live);
  const { state, runs } = useChatPart((chat) => ({ state: chat.state?.work, runs: chat.runs }));
  const older = () => {
    if (hasOlder && !loadingOlder) loadOlder();
  };
  const pressedOlder = useFocusOnceGone(hasOlder, toList);
  const pressed = usePressCounts();
  // A page that doesn't fill the window (one of long outputs, all folded) has no top to scroll to: what stands above it is
  // asked for at once. Not after one that couldn't be read: that is tried again when you say so.
  useEffect(() => {
    if (hasOlder && !loadingOlder && !error && fits()) loadOlder();
  }, [items, error, hasOlder, loadingOlder, loadOlder, fits]);

  return (
    <div className="wd-chat-frame">
      <div
        className="wd-chat-list"
        ref={place.box}
        role="log"
        aria-label={`Conversation with ${name}`}
        tabIndex={0}
        onScroll={() => {
          if (place.scrolled()) older();
        }}
        onClickCapture={place.holdFor}
        onMouseDownCapture={pressed}
      >
        <div className="wd-chat-held" ref={place.held} />
        <div className="wd-chat-column" ref={place.content}>
          {hasOlder && (
            // Not `disabled` while they load: a browser takes the focus from such a button.
            <Button
              variant="link"
              tone="muted"
              className="wd-chat-older"
              aria-disabled={loadingOlder}
              onClick={() => {
                pressedOlder();
                older();
              }}
            >
              {loadingOlder ? 'Loading older messages…' : 'Show older messages'}
            </Button>
          )}
          {empty && !error && (
            <p className="wd-chat-quiet wd-chat-empty">
              {!loaded
                ? 'Reading the conversation…'
                : closed || archived
                  ? 'Nothing was said here.'
                  : nothingYet(state, runs, name, settingUp)}
            </p>
          )}
          <ChatMessages />
        </div>
      </div>
      {!place.atEnd && (
        <Button
          size="sm"
          className="wd-chat-newest"
          onClick={() => {
            // It goes as you are there.
            toList();
            toEnd();
          }}
        >
          {place.news ? 'Something new' : <span className="wd-chat-newest-words">To the newest</span>} ↓
        </Button>
      )}
    </div>
  );
});

/** What an empty one says. Its first message may be with its agent already, or wait for the setup script: then you aren't asked for one. */
function nothingYet(work: string | undefined, runs: RunsIn | null, name: string, settingUp: boolean): string {
  if (work === 'working') return `${name} is at work on your first message: what it says comes here.`;
  if (work === 'starting') return `${name} is starting: what it says comes here.`;
  if (settingUp && !runs) return SETTING_UP;
  return `Nothing was said here yet. Write what ${name} should do: it answers here, without a terminal.`;
}

/**
 * A press of a button in the list counts where the mouse went down. Text that comes in meanwhile moves the button from under it,
 * and a browser sends the click to what is there as you let go. Returned: for the list's `mousedown`.
 */
function usePressCounts(): (e: MouseEvent) => void {
  const press = useRef<{ button: HTMLButtonElement; at: DOMRect } | null>(null);
  useEffect(() => {
    const up = (e: globalThis.MouseEvent): void => {
      const { button, at } = press.current ?? {};
      press.current = null;
      if (!button || !at || button.contains(e.target as Node)) return; // over it still: the browser's own click comes
      const isThere = e.clientX >= at.left && e.clientX <= at.right && e.clientY >= at.top && e.clientY <= at.bottom;
      if (isThere) button.click();
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);
  return useCallback((e: MouseEvent) => {
    // Not the second of a double click: what is pressed then can be another one's button.
    const button = e.button === 0 && e.detail < 2 ? (e.target as Element).closest('button') : null;
    press.current = button && { button, at: button.getBoundingClientRect() };
  }, []);
}

// ---- What is wrong ----

/** What is wrong, each with what to do about it. In a place that is always there, so a screen reader hears of it. */
function Troubles({ toList }: { toList: () => void }) {
  const { name, archived, toBox, onSwitch } = useChatPage();
  const { error, loaded, runs, ended, retry } = useChatPart((chat) => ({
    error: chat.error,
    loaded: chat.loaded,
    runs: chat.runs,
    ended: chat.ended,
    retry: chat.retry,
  }));
  const pressedAgain = useFocusOnceGone(!!error, toList);
  return (
    <>
      {error && (
        <Trouble what={loaded ? 'This may not be up to date.' : "The conversation can't be read."} why={error}>
          <Button
            size="sm"
            onClick={() => {
              pressedAgain();
              retry();
            }}
          >
            Try again
          </Button>
        </Trouble>
      )}
      {!archived && runs === 'terminal' && (
        <Trouble what={`${name} still runs in this session's terminal, so it can't be written to from here.`}>
          <Button
            size="sm"
            onClick={() => {
              toBox();
              onSwitch('chat');
            }}
          >
            Move it to Chat
          </Button>
        </Trouble>
      )}
      {!archived && ended && (
        <Trouble what={`${name} ended by itself. Your next message starts it again, on the same conversation.`} why={ended} />
      )}
    </>
  );
}

function Trouble({ what, why, children }: { what: string; why?: string; children?: ReactNode }) {
  return (
    <div className="wd-chat-notice-line">
      <div>
        <p>{what}</p>
        {why && <p className="wd-chat-quiet">{why}</p>}
      </div>
      {children}
    </div>
  );
}

// ---- Answering ----

/** The focus is still in there, or it was lost: a button that is switched off gives it to the page. Else you went elsewhere. */
const isLeftIn = (place: Element | null | undefined): boolean =>
  document.activeElement === document.body || !!place?.contains(document.activeElement);

/**
 * A button that goes once what it asks for is done, and the focus with it (`there`: it is there). Returned: to say that you
 * pressed it, then the focus goes to `then`. One that goes by itself takes it from nowhere.
 */
function useFocusOnceGone(there: boolean, then: () => void): () => void {
  const pressed = useRef(false);
  useEffect(() => {
    if (there) return;
    if (pressed.current && isLeftIn(null)) then();
    pressed.current = false;
  }, [there, then]);
  return () => {
    pressed.current = true;
  };
}

/**
 * What it asks, with the ones whose answer is on its way: `useChat` leaves those out at once and brings a refused one back,
 * and it must still be the one you filled in. Once answered, the focus that was in it goes to the message box (`toBox`).
 */
function useAsks(store: ChatStore, toBox: () => void) {
  const open = usePart(store, (chat) => chat.asks);
  const [sent, setSent] = useState<Ask[]>([]);
  const answering = useRef<HTMLDivElement>(null);

  const answer = async (ask: Ask, given: ChatAnswer): Promise<Told> => {
    // The one you answer, not all of them: you may be writing in the next by the time the answer is there.
    const card = answering.current?.contains(document.activeElement) ? document.activeElement?.closest('.wd-chat-ask') : null;
    setSent((all) => [...all, ask]);
    const told = await store.view().answer(given);
    setSent((all) => all.filter((a) => a.id !== ask.id));
    if (told.ok && card && isLeftIn(card)) toBox();
    return told;
  };

  const asks = useMemo(() => {
    const waiting = sent.filter((s) => !open.some((a) => a.id === s.id));
    return waiting.length ? [...open, ...waiting].sort((a, b) => a.at.localeCompare(b.at)) : open;
  }, [open, sent]);
  return { asks, answer, answering };
}

// ---- Where you read ----

/** Going down, this close to the end is the end. */
const NEAR_END_PX = 40;
/** Going up, this close to the top asks for what stands above: it is there by the time you are. */
const NEAR_TOP_PX = 400;
/** The room over the line of what you unfolded, once it is as far up as it goes. */
const OVER_UNFOLDED_PX = 8;
/** How many items are remembered as what you read: one can go (a result whose call is loaded joins it). */
const READING = 8;

interface ListPlace {
  box: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  /** Stands beside the content, as high as the window, where that is: see `usePlace`. */
  held: RefObject<HTMLDivElement | null>;
  atEnd: boolean;
  /** Something came in since you left the end. */
  news: boolean;
  scrolled: () => boolean;
  holdFor: (e: MouseEvent) => void;
  toEnd: () => void;
  toItem: (key: string, on?: () => void) => boolean;
  /** What `toItem` went to needn't stay in its place any more. */
  letGo: () => void;
  fits: () => boolean;
}

/**
 * Where you are in the list. At its end you stay there, whatever grows: the text being written, the message box, a picture
 * that loads. Anywhere else what you read stays in its place, whatever is put in above it or turns out taller than it was
 * taken for (`content-visibility`). The browser's own scroll anchoring is switched off for it (chat.css): Safari has none,
 * and no browser does it at the very top, where older messages come in.
 *
 * Going up leaves the end, whatever it was done with: nothing tells a screen reader's step from a browser's. So the browser must
 * never move the list up by itself. It does when the content gets shorter, also for less than a frame (the text being written
 * goes, then its message comes), and says so only once it is high again. `held` stands where you are, so the list never ends
 * above that until `settle` has looked. And only you come to the end: a list that got shorter down to where you read is no reason
 * to follow it. One whose window got higher is: a prompt you answered goes, and what you see then is the end.
 *
 * `newest`: the last item's key. `news`: it is another one than when you left the end.
 */
function usePlace(newest: string | undefined): ListPlace {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const held = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const stays = useRef(true);
  const lastTop = useRef(0);
  /** Where what you read has its place: further down than `lastTop` while the list is too short for that. */
  const wanted = useRef(0);
  /** What you read while you aren't at the end: the items in view, and where each stood in the content. */
  const reading = useRef<Place[]>([]);
  /** What you unfolded, its line with it, until you scroll. */
  const unfolded = useRef<Element | null>(null);
  /** You folded or unfolded something, so you are at the end if that leaves you there. */
  const folded = useRef(false);
  /** You were at the end when you did. */
  const wasAtEnd = useRef(false);
  /** You are where `toItem` went, until you scroll or it is let go: that isn't left for the end, whatever goes under the list. */
  const isAtItem = useRef(false);
  /** How high the window and what is in it were when `settle` looked last. */
  const heights = useRef({ window: 0, content: 0 });
  /** The last item there is, and the last one there was while you were at the end. */
  const last = useRef(newest);
  const seen = useRef(newest);
  useLayoutEffect(() => {
    last.current = newest;
  }, [newest]);
  /** The list is where it is to be. */
  const isHere = useCallback((el: Element): void => {
    const seesEnd = stays.current || leftBelow(el) < 2;
    if (seesEnd) seen.current = last.current;
    setAtEnd(seesEnd);
    lastTop.current = el.scrollTop;
    // Safari lets you pull it past its end, where nothing is to be held.
    const isPast = content.current && content.current.getBoundingClientRect().bottom < el.getBoundingClientRect().bottom - 1;
    if (held.current && !isPast) held.current.style.top = `${el.scrollTop}px`;
  }, []);

  /**
   * Something changed its size, or came in: back to the end, or what you read back where it was. What you unfolded comes up as
   * far as it is out of view, and never so far that its own line goes: also at the end.
   */
  const settle = useCallback(() => {
    const el = box.current;
    if (!el?.clientHeight) return; // not shown: nothing has a place
    const gutter = `${(el.offsetWidth - el.clientWidth) / 2}px`;
    const page = el.closest<HTMLElement>('.wd-chat')?.style;
    if (page && page.getPropertyValue('--wd-chat-gutter') !== gutter) page.setProperty('--wd-chat-gutter', gutter);
    // By itself the list is as high as its content.
    if (held.current) held.current.style.top = '0px';
    const was = heights.current;
    const isWindowHigher = el.clientHeight > was.window && el.scrollHeight >= was.content;
    heights.current = { window: el.clientHeight, content: el.scrollHeight };
    const line = unfolded.current?.isConnected ? unfolded.current.getBoundingClientRect() : null;
    if (stays.current && !line) {
      el.scrollTop = el.scrollHeight;
      wanted.current = el.scrollTop;
    } else {
      const read = reading.current.filter((r) => r.item.isConnected);
      reading.current = placesOf(
        read.map((r) => r.item),
        content.current,
      );
      if (read.length) wanted.current += reading.current[0].at - read[0].at;
      if (Math.abs(wanted.current - el.scrollTop) >= 1) el.scrollTop = wanted.current;
      if (line) {
        const { top, bottom } = el.getBoundingClientRect();
        const items = itemsIn(el);
        // The last there is: the space the list has under it goes with it, or you would have left the end by looking into it.
        const isLast = wasAtEnd.current && !!items[items.length - 1]?.contains(unfolded.current);
        const up = Math.min(stays.current || isLast ? leftBelow(el) : line.bottom - bottom, line.top - top - OVER_UNFOLDED_PX);
        if (up > 0) el.scrollTop += up;
        wanted.current = el.scrollTop;
      }
      if (line || folded.current || !read.length || (isWindowHigher && !isAtItem.current)) stays.current = leftBelow(el) < 2;
      folded.current = false;
    }
    isHere(el);
  }, [isHere]);

  useLayoutEffect(() => {
    settle();
    if (typeof ResizeObserver === 'undefined' || !box.current || !content.current) return;
    // Called before the frame is painted: nothing is seen out of its place.
    const sizes = new ResizeObserver(settle);
    sizes.observe(box.current);
    sizes.observe(content.current);
    return () => sizes.disconnect();
  }, [settle]);

  /** You scrolled (or `settle` did). True: up, and near the top. */
  const scrolled = useCallback((): boolean => {
    const el = box.current;
    if (!el?.clientHeight) return false;
    const by = el.scrollTop - lastTop.current;
    if (by) {
      unfolded.current = null;
      isAtItem.current = false;
      wanted.current = el.scrollTop;
    }
    // Any way up leaves the end: text that is being written would else pull you back at each step. (Safari's way back from past
    // it goes up too.)
    if (by > 0 && leftBelow(el) < NEAR_END_PX) stays.current = true;
    else if (by < 0 && leftBelow(el) >= 1) stays.current = false;
    // Not when it was `settle` that moved it: the item above what you read may be in view now, and still has to get its height.
    if (by && !stays.current) reading.current = placesOf(inView(el), content.current);
    isHere(el);
    return by < 0 && el.scrollTop < NEAR_TOP_PX;
  }, [isHere]);

  /** What you unfold is what you read from then on, also at the end, not what comes after it. */
  const holdFor = useCallback((e: MouseEvent): void => {
    const button = (e.target as Element).closest('[aria-expanded]');
    const item = button?.closest('.wd-chat-item');
    if (!item) return;
    wasAtEnd.current = stays.current || leftBelow(e.currentTarget as Element) < 2;
    stays.current = false;
    isAtItem.current = false;
    folded.current = true;
    reading.current = placesOf([item], content.current);
    unfolded.current = button?.matches('.wd-chat-fold[aria-expanded="false"]') ? (button.parentElement?.parentElement ?? null) : null;
  }, []);

  const toEnd = useCallback(() => {
    unfolded.current = null;
    isAtItem.current = false;
    stays.current = true;
    settle();
  }, [settle]);

  /**
   * One of its items to the middle, and it stays there, also where that is the end. `on` scrolls on from there, to a place in it:
   * done afterwards that would be you, going down to the end.
   */
  const toItem = useCallback(
    (key: string, on?: () => void): boolean => {
      const el = box.current;
      const item = el && [...itemsIn(el)].find((i) => (i as HTMLElement).dataset.key === key);
      if (!el || !item) return false;
      unfolded.current = null;
      folded.current = false;
      stays.current = false;
      isAtItem.current = true;
      item.scrollIntoView?.({ block: 'center' });
      on?.();
      wanted.current = el.scrollTop;
      reading.current = placesOf([item], content.current);
      isHere(el);
      return true;
    },
    [isHere],
  );

  const letGo = useCallback(() => {
    isAtItem.current = false;
    if (box.current?.clientHeight && leftBelow(box.current) < 2) stays.current = true;
  }, []);

  /** All of it is in view: there is nothing to scroll. */
  const fits = useCallback((): boolean => {
    if (!box.current?.clientHeight || !content.current) return false;
    const { top, bottom } = content.current.getBoundingClientRect();
    return bottom - top <= box.current.clientHeight;
  }, []);

  const news = !atEnd && seen.current !== newest;
  return useMemo(
    () => ({ box, content, held, atEnd, news, scrolled, holdFor, toEnd, toItem, letGo, fits }),
    [atEnd, news, scrolled, holdFor, toEnd, toItem, letGo, fits],
  );
}

/** An item, and where it stands in the content: counted from the content's start, so scrolling doesn't change it. */
interface Place {
  item: Element;
  at: number;
}
function placesOf(items: Element[], content: Element | null): Place[] {
  const start = content?.getBoundingClientRect().top ?? 0;
  return items.map((item) => ({ item, at: item.getBoundingClientRect().top - start }));
}

const leftBelow = (el: Element): number => el.scrollHeight - el.clientHeight - el.scrollTop;

/** The conversation's own items: not those of a subagent's, which stand in one of them. */
const itemsIn = (list: Element): ArrayLike<Element> & Iterable<Element> => list.querySelector('.wd-chat-messages')?.children ?? [];

/**
 * The first items in view, then the one above them: a long text being written can be all there is in view, and it goes when its
 * message comes. They stand one under the other, so the first is found by halves and not by measuring them all.
 */
function inView(list: Element): Element[] {
  const items = itemsIn(list);
  const top = list.getBoundingClientRect().top;
  let from = 0;
  let to = items.length;
  while (from < to) {
    const mid = (from + to) >> 1;
    if (items[mid].getBoundingClientRect().bottom > top) to = mid;
    else from = mid + 1;
  }
  const seen = Array.from({ length: Math.min(READING, items.length - from) }, (_, i) => items[from + i]);
  return from ? [...seen, items[from - 1]] : seen;
}
