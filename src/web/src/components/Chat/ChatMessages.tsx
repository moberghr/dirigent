import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { PICTURE_TYPES, type ChatItem } from '../../../../core/chat/chat-view.js';
import type { Told, YourMessage } from '../../hooks/use-chat.js';
import { useChatActs, useChatPage, useChatPart } from '../../hooks/use-chat-page.js';
import { ConversationContext, useConversation, useItsConversation } from '../../hooks/use-conversation.js';
import type { PendingMessage } from '../../state/chat.js';
import { withoutMark } from '../../state/chat-composer.js';
import { callState, isObj, lastSaid, resultState, rowsOf, type Row, type Step } from '../../state/chat-items.js';
import { Button, IconButton } from '../../ui/index.js';
import { ChatSubagent } from './ChatSubagent.js';
import { AgentText, CopyText, ItsText, When } from './ChatText.js';
import { CallRun, Fold, LostResult, Output, ToolCall } from './ChatTool.js';

/** How many of the newest lines are drawn first: more than a window holds, and drawn in a moment however long the rest is. */
export const FIRST_DRAWN = 40;
/** How many of the older ones follow at a time. */
const MORE_DRAWN = 50;
/** The text being written is drawn at most this often: each time is the whole of its Markdown again. */
export const LIVE_MS = 100;

/**
 * A conversation as it is drawn: its items, what you sent that its agent took and that isn't in it yet, the text being written,
 * then what else you sent: that text is in the conversation before it. Everything here is text an agent or a tool wrote,
 * so it is shown as text or as `plain` Markdown (nothing in it is fetched, styled or a control), never as HTML. An item is
 * drawn once and again only when it changed: not for another one, for the text being written, or for a key you press.
 */
export function ChatMessages() {
  const { asks } = useChatPage();
  const { items, yours, loaded, pending, working, writes } = useChatPart((chat) => ({
    items: chat.items,
    yours: chat.yours,
    loaded: chat.loaded,
    pending: chat.pending,
    working: chat.state?.work === 'working',
    writes: !!chat.live,
  }));
  const sent = (taken: boolean) => pending.filter((m) => (m.as === 'taken') === taken).map((m) => <Pending key={m.id} message={m} />);
  return (
    <ChatItems
      items={items}
      yours={yours}
      loaded={loaded}
      asked={asks.map((a) => a.toolId ?? '').join(' ')}
      working={working}
      writes={writes}
    >
      {/* One list, so that one that is taken stays the same element. */}
      {[...sent(true), <Live key="live" />, ...sent(false)]}
    </ChatItems>
  );
}

// ---- The conversation's items ----

interface ItemsProps {
  items: ChatItem[];
  /** The messages you wrote among them. Absent: it isn't your conversation but a subagent's, to read. */
  yours?: YourMessage[];
  /** The conversation was read: without items, it is empty. */
  loaded: boolean;
  /** The ids of the calls that wait for you, with spaces between them (a text, so the same ones are the same prop). */
  asked?: string;
  /** A turn runs: a call without a result is still at it. Without one it never got a result. */
  working: boolean;
  /** Something is being written after them. */
  writes?: boolean;
}

/** The items of a conversation, this session's or a subagent's, and what stands after them. */
export function ChatItems({ children, ...of }: ItemsProps & { children?: ReactNode }) {
  return (
    <ConversationContext value={useItsConversation()}>
      <div className="wd-chat-messages">
        <Items {...of} />
        {children}
      </div>
    </ConversationContext>
  );
}

const Items = memo(function Items({ items, yours, loaded, asked = '', working, writes = false }: ItemsProps) {
  /** The calls and thoughts you opened, came to or found: they don't fold into a line with others while you read them. */
  const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set());
  const keep = useCallback((key: string) => setKept((all) => (all.has(key) ? all : new Set(all).add(key))), []);
  const rows = useMemo(() => {
    const waiting = asked.split(' ');
    const said = lastSaid(items);
    return rowsOf(items, {
      stateOf: (call, at) => callState(call, waiting, working && at > said),
      kept,
      more: writes,
      now: Date.now(),
    });
  }, [items, asked, working, writes, kept]);
  const ids = useMemo(() => new Map(yours?.map((m) => [m.key, m.id])), [yours]);

  // Older calls can join only the run the oldest one is in. That stays the line it was, with what you opened in it.
  const [oldest, setOldest] = useState<ReadonlySet<string>>(() => new Set());
  const first = items.find((i) => i.kind === 'tool')?.key;
  if (first !== undefined && !oldest.has(first)) setOldest(new Set(oldest).add(first));
  const lineOf = ({ key, steps }: Row): string => steps.filter((s) => oldest.has(s.item.key)).at(-1)?.item.key ?? key;

  // A long conversation shows its end at once. The rest follows bit by bit, so a key pressed meanwhile soon has its turn; not
  // in a transition: while its agent writes, each new word starts one over, and it is never through.
  const [drawn, setDrawn] = useState(FIRST_DRAWN);
  // All of it is there: from then on each new one is too, and none of the oldest goes.
  if (rows.length && rows.length <= drawn && drawn !== Infinity) setDrawn(Infinity);
  useEffect(() => {
    if (rows.length <= drawn) return;
    const timer = setTimeout(() => setDrawn((n) => n + MORE_DRAWN));
    return () => clearTimeout(timer);
  }, [drawn, rows.length]);

  /** The newest one there was when this conversation was opened; null: it was empty. What is after it is news. */
  const [opened, setOpened] = useState<string | null>();
  const news = opened === null ? 0 : items.findIndex((i) => i.key === opened) + 1;
  // Read for the first time, or another conversation in its place.
  if (loaded && opened !== null && !news) setOpened(items.at(-1)?.key ?? null);

  return rows.slice(Math.max(0, rows.length - drawn)).map((row) => (
    <Line
      key={lineOf(row)}
      row={row}
      isYours={!!yours}
      id={ids.get(row.key)}
      // A run says again what its calls said as they came.
      quiet={row.run || row.last < news}
      onTouch={keep}
    />
  ));
});

interface LineProps {
  row: Row;
  /** It is your conversation: what is said to the agent in it is said by you. */
  isYours: boolean;
  /** A message of yours: its id for its agent. */
  id: string | undefined;
  /** It isn't news: not announced as it comes in (the list is a log, which reads out what is put in it). */
  quiet: boolean;
  /** A call or a thought was opened, come to with the keyboard, or found. */
  onTouch: (key: string) => void;
}

const Line = memo(
  function Line({ row, isYours, id, quiet, onTouch }: LineProps) {
    const { key, steps, run, day } = row;
    const touched = !run && ['tool', 'thinking'].includes(steps[0].item.kind) ? () => onTouch(key) : undefined;
    return (
      <div
        className="wd-chat-item"
        data-key={key}
        // Where the search finds what is in it (ChatFind).
        data-holds={run ? steps.map((s) => s.item.key).join(' ') : undefined}
        aria-live={quiet ? 'off' : undefined}
        onFocus={touched}
        onClick={touched}
      >
        {isYours && day && <p className="wd-chat-day">{day}</p>}
        {run ? (
          <CallRun steps={steps}>
            {() =>
              steps.map((step) => (
                <div key={step.item.key} data-key={step.item.key}>
                  <ItemBody step={step} isYours={isYours} />
                </div>
              ))
            }
          </CallRun>
        ) : (
          <ItemBody step={steps[0]} isYours={isYours} id={id} />
        )}
      </div>
    );
  },
  (a, b) =>
    a.quiet === b.quiet &&
    a.id === b.id &&
    a.isYours === b.isYours &&
    a.onTouch === b.onTouch &&
    a.row.day === b.row.day &&
    a.row.run === b.row.run &&
    a.row.steps.length === b.row.steps.length &&
    a.row.steps.every((step, i) => step.state === b.row.steps[i].state && sameItem(step.item, b.row.steps[i].item)),
);

/** Items are made anew from the messages each time (`chatItems`), a call's result with them; their texts and inputs are the same ones. */
function sameItem(a: ChatItem, b: ChatItem): boolean {
  if (a === b) return true;
  const same = (x: Record<string, unknown>, y: Record<string, unknown>): boolean => {
    const keys = Object.keys(x);
    return (
      keys.length === Object.keys(y).length &&
      keys.every((k) => Object.is(x[k], y[k]) || (k === 'result' && isObj(x[k]) && isObj(y[k]) && same(x[k], y[k])))
    );
  };
  return same(a, b);
}

function ItemBody({ step: { item, state }, isYours, id }: { step: Step; isYours: boolean; id?: string }): ReactNode {
  switch (item.kind) {
    case 'you':
    case 'command':
      return isYours ? (
        <YourMessageItem text={withoutMark(item.text)} time={item.time} command={item.kind === 'command'} id={id} />
      ) : (
        <YourText text={item.text} label="What it was told" />
      );
    case 'picture':
      return PICTURE_TYPES.includes(item.mediaType) ? (
        <Picture src={`data:${item.mediaType};base64,${item.data}`} />
      ) : (
        <p className="wd-chat-quiet">A picture that can&apos;t be shown here</p>
      );
    case 'command-output':
      return <Output text={item.text} isError={item.isError} />;
    case 'text':
      return <AgentText text={item.text} time={item.time} />;
    case 'thinking':
      return (
        <Fold className="wd-chat-thinking" label={<span className="wd-chat-tool-where">Thinking</span>} beside={<When time={item.time} />}>
          {() => <div className="wd-chat-thought">{item.text}</div>}
        </Fold>
      );
    case 'tool':
      return (
        <ToolCall
          call={item}
          state={state ?? 'none'}
          agent={(tool, started) => <ChatSubagent of={{ tool }} Items={ChatItems} started={started} />}
        />
      );
    case 'tool-result':
      return (
        <LostResult state={resultState(item)}>{() => <Output text={item.text} isError={resultState(item) === 'failed'} />}</LostResult>
      );
    case 'notice':
      return <p className="wd-chat-quiet wd-chat-notice">{item.text}</p>;
    case 'raw':
      return (
        <Fold label={<span className="wd-chat-tool-where">{item.label}</span>}>
          {() => <pre className="wd-chat-pre">{JSON.stringify(item.raw, null, 2)}</pre>}
        </Fold>
      );
  }
}

/** Yours in the conversation, with what you can do from there. */
function YourMessageItem({ text, time, command, id }: { text: string; time?: string; command: boolean; id?: string }) {
  const { rewindTo } = useConversation();
  return (
    <div className="wd-chat-said wd-chat-said-yours">
      <YourText text={text} command={command} />
      <div className="wd-chat-tools">
        <When time={time} />
        {id && rewindTo && <IconButton icon="undo" size="sm" label="Rewind files to here" onClick={() => rewindTo(id)} />}
        <CopyText label={command ? 'Copy your command' : 'Copy your message'} text={text} />
      </div>
    </div>
  );
}

/** What you wrote, as you wrote it: never read as Markdown. */
function YourText({
  text,
  command = false,
  label = command ? 'Your command' : 'You',
}: {
  text: string;
  command?: boolean;
  label?: string;
}) {
  return (
    <div className={'wd-chat-you' + (command ? ' wd-chat-command' : '')} role="group" aria-label={label}>
      {text}
    </div>
  );
}

function Picture({ src }: { src: string }) {
  const { showPicture } = useChatPage();
  return (
    <Button variant="link" className="wd-chat-picture" aria-label="Open the picture" onClick={() => showPicture(src)}>
      <img src={src} alt="" decoding="async" />
    </Button>
  );
}

// ---- What isn't in the conversation yet ----

function Pending({ message }: { message: PendingMessage }) {
  const { name, archived } = useChatPage();
  const previews = message.pictures.flatMap((p) => p.url ?? []);
  const gone = message.pictures.length - previews.length;
  const wrong = whatIsWrong(message, name);
  const waits = message.as === 'waits';
  return (
    <div className="wd-chat-item wd-chat-pending">
      {previews.map((src) => (
        <Picture key={src} src={src} />
      ))}
      {/* Loaded again since: the previews are gone, the pictures are not. */}
      {gone > 0 && <p className="wd-chat-quiet">{gone === 1 ? 'With a picture' : `With ${gone} pictures`}</p>}
      {message.text && <YourText text={withoutMark(message.text)} />}
      {wrong || waits ? (
        // Said once: the list is a log, which would read it out too, and the buttons with it.
        <div aria-live="off">
          <p className={wrong ? 'wd-chat-bad' : 'wd-chat-quiet'} role={wrong ? 'alert' : undefined}>
            {wrong ?? 'Waits until this turn is over'}
          </p>
          <PendingActions key={`${archived} ${message.as}`} message={message} />
        </div>
      ) : (
        <p className="wd-chat-quiet wd-chat-sending">Sending…</p>
      )}
    </div>
  );
}

function whatIsWrong({ as, refused }: PendingMessage, name: string): string | null {
  if (as === 'refused') return `Not sent: ${refused}`;
  if (as === 'lost') return `${name} didn't take it`;
  return as === 'unknown' ? `It isn't known whether ${name} got this: look above before you send it again` : null;
}

function PendingActions({ message: { id, as } }: { message: PendingMessage }) {
  const { archived, toBox, toEnd, say } = useChatPage();
  const { sendAgain, edit, remove } = useChatActs();
  const box = useRef<HTMLDivElement>(null);
  // Pressed or not, they go once there is nothing to say of it any more, and the focus with them.
  useLayoutEffect(() => {
    const el = box.current;
    return () => {
      // Not while React still changes the page: it hears of no focus then.
      if (el?.contains(document.activeElement)) queueMicrotask(toBox);
    };
  }, [toBox]);
  /** Not on the second click of a double click: another message's button can stand here by then. */
  const press = (act: () => void) => (e: MouseEvent) => {
    if (e.detail < 2) act();
  };
  /** One it holds can be taken by now: said over the box, since this goes with it. */
  const told = async (back: Promise<Told>): Promise<void> => {
    say(null);
    const answer = await back;
    if (!answer.ok) say(answer.error);
  };
  return (
    <div className="wd-chat-pending-actions" ref={box}>
      {!archived && (
        <>
          {as !== 'waits' && (
            <Button
              size="sm"
              onClick={press(() => {
                toEnd();
                sendAgain(id);
              })}
            >
              Send again
            </Button>
          )}
          <Button
            size="sm"
            onClick={press(() => {
              void told(edit(id));
              toBox();
            })}
          >
            Edit
          </Button>
        </>
      )}
      <Button size="sm" onClick={press(() => void told(remove(id)))}>
        {as === 'waits' ? 'Take back' : 'Remove'}
      </Button>
    </div>
  );
}

/** What is being written, the one part here that is drawn for each word. */
function Live() {
  const live = useChatPart((chat) => chat.live);
  return live && <LiveBlock key={live.kind} {...live} />;
}

/** Not announced as it grows: it is once it is a message. */
function LiveBlock({ kind, text }: { kind: 'text' | 'thinking'; text: string }) {
  const shown = useAtMost(text, LIVE_MS);
  return kind === 'thinking' ? (
    <p className="wd-chat-item wd-chat-quiet wd-chat-live-thinking" aria-live="off">
      Thinking…
    </p>
  ) : (
    <ItsText source={shown} live className="wd-chat-item wd-chat-live" />
  );
}

/** `value`, taken over at once and then at most every `ms`: the newest there is by then. */
function useAtMost<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const newest = useRef(value);
  const drawn = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    newest.current = value;
    const take = (): void => {
      timer.current = undefined;
      if (drawn.current === newest.current) return;
      drawn.current = newest.current;
      setShown(newest.current);
      timer.current = setTimeout(take, ms);
    };
    if (timer.current === undefined) take();
  }, [value, ms]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return shown;
}
