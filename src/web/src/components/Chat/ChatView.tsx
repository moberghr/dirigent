import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { RunsIn } from '../../../../core/api-types.js';
import type { ChatAnswer, ChatAsk as Ask } from '../../../../core/chat/chat-live.js';
import { SETTING_UP } from '../../../../core/pty/start-refused.js';
import type { SessionSummary } from '../../api/client.js';
import { useChat, type Chat, type Told } from '../../hooks/use-chat.js';
import { FORM_NAME } from '../../hooks/use-runs-in.js';
import { agentName } from '../../state/session-display.js';
import { Button } from '../../ui/index.js';
import { useSetupState } from '../Dashboard/SetupChip.js';
import { ChatAsk } from './ChatAsk.js';
import { ChatBar } from './ChatBar.js';
import { ChatComposer } from './ChatComposer.js';
import { ChatMessages } from './ChatMessages.js';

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
 */
export function ChatView({ session, shown, switching, onSwitch }: Props) {
  const chat = useChat(session);
  const name = agentName(session);
  const archived = !!session.archivedAt;
  const working = chat.state?.work === 'working';
  const settingUp = useSetupState(session.id).state?.run?.state === 'running';
  const foot = useRef<HTMLDivElement>(null);
  const place = usePlace(chat.items.at(-1)?.key);
  const { box: list, fits, toEnd } = place;
  const toList = useCallback(() => list.current?.focus({ preventScroll: true }), [list]);
  /** For when what you pressed is off or gone: with the keyboard you are else nowhere. An archived one has no box. */
  const toBox = useCallback(() => {
    const box = foot.current?.querySelector('textarea');
    if (box) box.focus();
    else toList();
  }, [toList]);
  const { asks, answer, answering } = useAsks(chat, toBox);

  const { items, error, hasOlder, loadingOlder, loadOlder, send } = chat;
  const older = () => {
    if (hasOlder && !loadingOlder) loadOlder();
  };
  const pressedOlder = useFocusOnceGone(hasOlder, toList);
  const pressedAgain = useFocusOnceGone(!!error, toList);
  // A page that doesn't fill the window (one of long outputs, all folded) has no top to scroll to: what stands above it is
  // asked for at once. Not after one that couldn't be read: that is tried again when you say so.
  useEffect(() => {
    if (hasOlder && !loadingOlder && !error && fits()) loadOlder();
  }, [items, error, hasOlder, loadingOlder, loadOlder, fits]);
  const onSend = useCallback<Chat['send']>(
    (message) => {
      toEnd();
      send(message);
    },
    [toEnd, send],
  );

  const closed = switching ? `Switching to ${FORM_NAME[switching]}…` : null;
  const empty = !items.length && !chat.pending.length && !chat.live;

  return (
    <div className="wd-chat">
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
        >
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
                {!chat.loaded
                  ? 'Reading the conversation…'
                  : closed || archived
                    ? 'Nothing was said here.'
                    : nothingYet(chat, name, settingUp)}
              </p>
            )}
            <ChatMessages
              items={items}
              loaded={chat.loaded}
              pending={chat.pending}
              onSendAgain={(id) => {
                toEnd();
                chat.sendAgain(id);
              }}
              onEdit={(id) => {
                chat.edit(id);
                toBox();
              }}
              onRemove={chat.remove}
              onLeft={toBox}
              name={name}
              archived={archived}
              live={chat.live}
              asks={asks}
              working={working}
            />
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
            {place.news ? 'Something new ↓' : 'To the newest ↓'}
          </Button>
        )}
      </div>
      {!archived && asks.length > 0 && (
        // Out of sight while it is switched, not gone: cancelled or refused, what you had filled in is still there.
        <div className="wd-chat-asks" ref={answering} hidden={!!closed}>
          {asks.map((ask) => (
            <ChatAsk key={ask.id} ask={ask} onAnswer={(a) => answer(ask, a)} />
          ))}
        </div>
      )}
      <div className="wd-chat-troubles" role="status">
        {!switching && (
          <Troubles
            chat={chat}
            name={name}
            archived={archived}
            onRetry={() => {
              pressedAgain();
              chat.retry();
            }}
            onMove={() => {
              toBox();
              onSwitch('chat');
            }}
          />
        )}
      </div>
      <div className="wd-chat-foot" ref={foot}>
        {archived ? (
          <p className="wd-chat-quiet wd-chat-archived">This session is archived: restore it to write to it again.</p>
        ) : (
          <>
            <ChatBar
              state={chat.state}
              runs={chat.runs}
              heard={chat.heard}
              about={chat.about}
              settingUp={settingUp}
              closed={closed}
              onStop={chat.stop}
              onStopped={() => {
                if (isLeftIn(foot.current?.querySelector('.wd-chat-bar'))) toBox();
              }}
              onSet={chat.set}
            />
            <ChatComposer
              session={session}
              about={chat.about}
              ownAbout={chat.ownAbout}
              working={working}
              asked={asks.length > 0}
              closed={closed}
              shown={shown}
              onSend={onSend}
              onStop={chat.stop}
              onSwitch={onSwitch}
            />
          </>
        )}
      </div>
    </div>
  );
}

/** What an empty one says. Its first message may be with its agent already, or wait for the setup script: then you aren't asked for one. */
function nothingYet({ state, runs }: Chat, name: string, settingUp: boolean): string {
  if (state?.work === 'working') return `${name} is at work on your first message: what it says comes here.`;
  if (state?.work === 'starting') return `${name} is starting: what it says comes here.`;
  if (settingUp && !runs) return SETTING_UP;
  return `Nothing was said here yet. Write what ${name} should do: it answers here, without a terminal.`;
}

// ---- What is wrong ----

/** What is wrong, each with what to do about it. In a place that is always there, so a screen reader hears of it. */
function Troubles({
  chat,
  name,
  archived,
  onRetry,
  onMove,
}: {
  chat: Chat;
  name: string;
  archived: boolean;
  onRetry: () => void;
  onMove: () => void;
}) {
  return (
    <>
      {chat.error && (
        <Trouble what={chat.loaded ? 'This may not be up to date.' : "The conversation can't be read."} why={chat.error}>
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
        </Trouble>
      )}
      {!archived && chat.runs === 'terminal' && (
        <Trouble what={`${name} still runs in this session's terminal, so it can't be written to from here.`}>
          <Button size="sm" onClick={onMove}>
            Move it to Chat
          </Button>
        </Trouble>
      )}
      {!archived && chat.ended && (
        <Trouble what={`${name} ended by itself. Your next message starts it again, on the same conversation.`} why={chat.ended} />
      )}
    </>
  );
}

function Trouble({ what, why, children }: { what: string; why?: string; children?: ReactNode }) {
  return (
    <div className="wd-chat-trouble">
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
function useAsks(chat: Chat, toBox: () => void) {
  const [sent, setSent] = useState<Ask[]>([]);
  const answering = useRef<HTMLDivElement>(null);

  const answer = async (ask: Ask, given: ChatAnswer): Promise<Told> => {
    const here = !!answering.current?.contains(document.activeElement);
    setSent((all) => [...all, ask]);
    const told = await chat.answer(given);
    setSent((all) => all.filter((a) => a.id !== ask.id));
    if (told.ok && here && isLeftIn(answering.current)) toBox();
    return told;
  };

  const waiting = sent.filter((s) => !chat.asks.some((a) => a.id === s.id));
  const asks = waiting.length ? [...chat.asks, ...waiting].sort((a, b) => a.at.localeCompare(b.at)) : chat.asks;
  return { asks, answer, answering };
}

// ---- Where you read ----

/** Going down, this close to the end is the end. */
const NEAR_END_PX = 40;
/** Going up, this close to the top asks for what stands above: it is there by the time you are. */
const NEAR_TOP_PX = 400;
/** How many items are remembered as what you read. One can go (a result whose call is loaded joins it), hardly all of them. */
const READING = 8;

/**
 * Where you are in the list. At its end you stay there, whatever grows: the text being written, the message box, a picture
 * that loads. Anywhere else what you read stays in its place, whatever is put in above it or turns out taller than it was
 * taken for (`content-visibility`). The browser's own scroll anchoring is switched off for it (chat.css): Safari has none,
 * and no browser does it at the very top, where older messages come in.
 *
 * `newest`: the last item's key. `news`: it is another one than when you left the end.
 */
function usePlace(newest: string | undefined) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const stays = useRef(true);
  const lastTop = useRef(0);
  /** What you read while you aren't at the end: the items in view, and where each stood in the content. */
  const reading = useRef<Place[]>([]);

  /** Something changed its size, or came in: back to the end, or what you read back where it was. */
  const settle = useCallback(() => {
    const el = box.current;
    if (!el?.clientHeight) return; // not shown: nothing has a place
    if (stays.current) el.scrollTop = el.scrollHeight;
    else {
      const was = reading.current.filter((r) => r.item.isConnected);
      reading.current = placesOf(
        was.map((r) => r.item),
        content.current,
      );
      const moved = was.length ? reading.current[0].at - was[0].at : 0;
      if (moved) el.scrollTop += moved;
      if (leftBelow(el) < 2) stays.current = true;
    }
    lastTop.current = el.scrollTop;
    setAtEnd(stays.current);
  }, []);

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
  const scrolled = (): boolean => {
    const el = box.current;
    if (!el?.clientHeight) return false;
    const by = el.scrollTop - lastTop.current;
    lastTop.current = el.scrollTop;
    // Any way up leaves the end: text that is being written would else pull you back at each step.
    if (leftBelow(el) < 2 || (by > 0 && leftBelow(el) < NEAR_END_PX)) stays.current = true;
    else if (by < 0) stays.current = false;
    // Not when it was `settle` that moved it: the item above what you read may be in view now, and still has to get its height.
    if (by && !stays.current) reading.current = placesOf(inView(el), content.current);
    setAtEnd(stays.current);
    return by < 0 && el.scrollTop < NEAR_TOP_PX;
  };

  /** What you unfold stays under the pointer, also at the end: you want to read it, not what comes after it. */
  const holdFor = (e: MouseEvent): void => {
    const item = (e.target as Element).closest('[aria-expanded]')?.closest('.wd-chat-item');
    if (!item) return;
    stays.current = false;
    reading.current = placesOf([item], content.current);
  };

  const toEnd = useCallback(() => {
    stays.current = true;
    settle();
  }, [settle]);

  /** All of it is in view: there is nothing to scroll. */
  const fits = useCallback((): boolean => {
    const el = box.current;
    return !!el?.clientHeight && el.scrollHeight <= el.clientHeight;
  }, []);

  const seen = useRef(newest);
  useEffect(() => {
    if (atEnd) seen.current = newest;
  }, [atEnd, newest]);

  return { box, content, atEnd, news: !atEnd && seen.current !== newest, scrolled, holdFor, toEnd, fits };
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

/** The first items in view. They stand one under the other, so the first is found by halves and not by measuring them all. */
function inView(list: Element): Element[] {
  const items = list.getElementsByClassName('wd-chat-item');
  const top = list.getBoundingClientRect().top;
  let from = 0;
  let to = items.length;
  while (from < to) {
    const mid = (from + to) >> 1;
    if (items[mid].getBoundingClientRect().bottom > top) to = mid;
    else from = mid + 1;
  }
  return Array.from({ length: Math.min(READING, items.length - from) }, (_, i) => items[from + i]);
}
