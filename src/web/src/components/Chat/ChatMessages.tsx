import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { diffLines } from 'diff';
import type { ChatAsk } from '../../../../core/chat/chat-live.js';
import { PICTURE_TYPES, stripAnsi, type ChatItem } from '../../../../core/chat/chat-view.js';
import type { Chat } from '../../hooks/use-chat.js';
import { asWritten, type PendingMessage } from '../../state/chat.js';
import { styleTables, writeRich } from '../../state/rich-copy.js';
import { Dialog } from '../../ui/Dialog.js';
import { Button, buttonClass } from '../../ui/index.js';
import { leavesOut, Markdown, markdownToHtml } from '../Markdown.js';

interface Props {
  items: ChatItem[];
  /** The conversation was read: without items, it is empty. */
  loaded: boolean;
  /** Yours, sent and not in the conversation, with what is known of each. */
  pending: PendingMessage[];
  /** What the buttons of one that didn't get there do, by its id. */
  onSendAgain: (id: string) => void;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  /** The focus was in such a button, and the button is gone. */
  onLeft: () => void;
  /** Its agent, by name. */
  name: string;
  /** Nothing can be sent. */
  archived: boolean;
  /** What is being written now. */
  live: Chat['live'];
  /** What it asks now: their tool calls are marked as waiting for you. */
  asks: ChatAsk[];
  /** A turn runs: a call without a result is still at it. Without one it never got a result. */
  working: boolean;
}

/** How many of the newest items are drawn first: more than a window holds, and drawn in a moment however long the rest is. */
export const FIRST_DRAWN = 60;
/** How many of the older ones follow at a time. */
const MORE_DRAWN = 100;
/** The text being written is drawn at most this often: each time is the whole of its Markdown again. */
export const LIVE_MS = 100;
/** How long a Copy button says what became of it. */
const SAID_MS = 1500;

/**
 * A conversation as it is drawn: its items, what you sent that its agent took and that isn't in it yet, the text being written,
 * then what else you sent: that text is in the conversation before it. Everything here is text an agent or a tool wrote,
 * so it is shown as text or as `plain` Markdown (nothing in it is fetched, styled or a control), never as HTML. An item is
 * drawn once and again only when it changed: not for another one, for the text being written, or for a key you press.
 */
export function ChatMessages({ items, loaded, pending, live, asks, working, ...of }: Props) {
  const [picture, setPicture] = useState<string | null>(null);
  const yours = (taken: boolean) =>
    pending.filter((m) => (m.as === 'taken') === taken).map((m) => <Pending key={m.id} message={m} onPicture={setPicture} {...of} />);
  return (
    <div className="wd-chat-messages" onClick={copyCode}>
      <Items items={items} loaded={loaded} asked={asks.map((a) => a.toolId ?? '').join(' ')} working={working} onPicture={setPicture} />
      {/* One list, so that one that is taken stays the same element. */}
      {[...yours(true), live && <Live key={live.kind} kind={live.kind} text={live.text} />, ...yours(false)]}
      {picture && (
        <Dialog title="Picture" size="xl" onClose={() => setPicture(null)}>
          <img className="wd-chat-picture-large" src={picture} alt="A picture of your message" />
        </Dialog>
      )}
    </div>
  );
}

// ---- The conversation's items ----

/** How a tool call goes. `none`: it has no result and nothing runs that could still give one. */
type CallState = 'running' | 'waiting' | 'done' | 'failed' | 'denied' | 'none';

/** `asked`: the ids of the calls that wait for you, with spaces between them (a text, so the same ones are the same prop). */
const Items = memo(function Items({
  items,
  loaded,
  asked,
  working,
  onPicture,
}: {
  items: ChatItem[];
  loaded: boolean;
  asked: string;
  working: boolean;
  onPicture: (src: string) => void;
}) {
  // A long conversation shows its end at once. The rest follows bit by bit, so a key pressed meanwhile soon has its turn; not
  // in a transition: while its agent writes, each new word starts one over, and it is never through.
  const [drawn, setDrawn] = useState(FIRST_DRAWN);
  // All of it is there: from then on each new one is too, and none of the oldest goes.
  if (items.length && items.length <= drawn && drawn !== Infinity) setDrawn(Infinity);
  useEffect(() => {
    if (items.length <= drawn) return;
    const timer = setTimeout(() => setDrawn((n) => n + MORE_DRAWN));
    return () => clearTimeout(timer);
  }, [drawn, items.length]);

  /** The newest one there was when this conversation was opened; null: it was empty. What is after it is news. */
  const [opened, setOpened] = useState<string | null>();
  const news = opened === null ? 0 : items.findIndex((i) => i.key === opened) + 1;
  // Read for the first time, or another conversation in its place.
  if (loaded && opened !== null && !news) setOpened(items.at(-1)?.key ?? null);

  const waiting = asked.split(' ');
  const said = lastSaid(items);
  const from = Math.max(0, items.length - drawn);
  return items
    .slice(from)
    .map((item, i) => (
      <Item
        key={item.key}
        item={item}
        state={item.kind === 'tool' ? callState(item, waiting, working && from + i > said) : null}
        quiet={from + i < news}
        onPicture={onPicture}
      />
    ));
});

/** Where something was last said or thought: the calls before it are over, with a result or without one. -1: nowhere. */
function lastSaid(items: ChatItem[]): number {
  let i = items.length - 1;
  while (i >= 0 && !['you', 'command', 'text', 'thinking'].includes(items[i].kind)) i--;
  return i;
}

type Call = Extract<ChatItem, { kind: 'tool' }>;

type Result = NonNullable<Call['result']>;

/** One you refused didn't fail: it never ran. */
const resultState = ({ isError, denied }: Result): CallState => (denied ? 'denied' : isError ? 'failed' : 'done');

function callState({ id, result }: Call, waiting: string[], running: boolean): CallState {
  if (result) return resultState(result);
  if (id && waiting.includes(id)) return 'waiting';
  return running ? 'running' : 'none';
}

interface ItemProps {
  item: ChatItem;
  /** A tool call's. */
  state: CallState | null;
  /** It isn't news: not announced as it comes in (the list is a log, which reads out what is put in it). */
  quiet: boolean;
  onPicture: (src: string) => void;
}

const Item = memo(
  function Item(props: ItemProps) {
    return (
      <div className="wd-chat-item" aria-live={props.quiet ? 'off' : undefined}>
        {itemBody(props)}
      </div>
    );
  },
  (a, b) => a.state === b.state && a.quiet === b.quiet && a.onPicture === b.onPicture && sameItem(a.item, b.item),
);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Items are made anew from the messages each time (`chatItems`), a call's result with them; their texts and inputs are the same ones. */
function sameItem(a: ChatItem, b: ChatItem): boolean {
  if (a === b) return true;
  const same = (x: Obj, y: Obj): boolean => {
    const keys = Object.keys(x);
    return (
      keys.length === Object.keys(y).length &&
      keys.every((k) => Object.is(x[k], y[k]) || (k === 'result' && isObj(x[k]) && isObj(y[k]) && same(x[k], y[k])))
    );
  };
  return same(a, b);
}

function itemBody({ item, state, onPicture }: ItemProps): ReactNode {
  switch (item.kind) {
    case 'you':
      return <YourText text={item.text} />;
    case 'picture':
      return PICTURE_TYPES.includes(item.mediaType) ? (
        <Picture src={`data:${item.mediaType};base64,${item.data}`} onOpen={onPicture} />
      ) : (
        <p className="wd-chat-quiet">A picture that can&apos;t be shown here</p>
      );
    case 'command':
      return <YourText text={item.text} command />;
    case 'command-output':
      return <Output text={item.text} isError={item.isError} />;
    case 'text':
      return <AgentText text={item.text} />;
    case 'thinking':
      return (
        <Fold label="Thinking" className="wd-chat-quiet">
          {() => <div className="wd-chat-thought">{item.text}</div>}
        </Fold>
      );
    case 'tool':
      return <ToolCall call={item} state={state ?? 'none'} />;
    case 'tool-result':
      return (
        <Fold label={<CallLine name="Result" about="of a call further up" state={resultState(item)} />}>
          {() => <Output text={item.text} isError={resultState(item) === 'failed'} />}
        </Fold>
      );
    case 'notice':
      return <p className="wd-chat-quiet wd-chat-notice">{item.text}</p>;
    case 'raw':
      return (
        <Fold label={item.label} className="wd-chat-quiet">
          {() => <pre className="wd-chat-pre">{JSON.stringify(item.raw, null, 2)}</pre>}
        </Fold>
      );
  }
}

/** What you wrote, as you wrote it: never read as Markdown. */
function YourText({ text, command }: { text: string; command?: boolean }) {
  return (
    <div className={'wd-chat-you' + (command ? ' wd-chat-command' : '')} role="group" aria-label={command ? 'Your command' : 'You'}>
      {text}
    </div>
  );
}

function Picture({ src, onOpen }: { src: string; onOpen: (src: string) => void }) {
  return (
    <Button variant="link" className="wd-chat-picture" aria-label="Open the picture" onClick={() => onOpen(src)}>
      <img src={src} alt="" decoding="async" />
    </Button>
  );
}

/** The agent's text, with a Copy button for the whole of it and one on each block of code. */
function AgentText({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (box.current) addCopyButtons(box.current);
  }, [text]);
  return (
    <div className="wd-chat-text" ref={box}>
      <Markdown source={text} block plain />
      <span className="wd-chat-copy">
        <CopyMessage text={text} />
      </span>
    </div>
  );
}

/** What unfolds on a click. Its body isn't made, nor in the page, until then. */
function Fold({ label, className, children }: { label: ReactNode; className?: string; children: () => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={className}>
      <Button variant="link" tone="inherit" className="wd-chat-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="wd-chat-fold-mark" aria-hidden="true">
          {open ? '▾' : '▸'}
        </span>
        {label}
      </Button>
      {open && <div className="wd-chat-fold-body">{children()}</div>}
    </div>
  );
}

/** How much of a long text stands there until you ask for all of it. */
const LINES_SHOWN = 20;
const CHARS_SHOWN = 4000;

/** What a tool or a command printed: text in a box of its own. */
function Output({ text, isError }: { text: string; isError: boolean }) {
  const [all, setAll] = useState(false);
  const box = useRef<HTMLPreElement>(null);
  const clean = useMemo(() => stripAnsi(text), [text]);
  if (!clean.trim()) return <p className="wd-chat-quiet">It printed nothing.</p>;
  const start = clean.split('\n', LINES_SHOWN).join('\n').slice(0, CHARS_SHOWN);
  const lines = clean.split('\n').length;
  return (
    <div>
      <pre className={'wd-chat-pre' + (isError ? ' wd-chat-pre-bad' : '')} ref={box} tabIndex={-1}>
        {all ? clean : start}
      </pre>
      {!all && start.length < clean.length && (
        <Button
          variant="link"
          aria-expanded={false}
          onClick={() => {
            // It goes: the focus to what it shows.
            box.current?.focus({ preventScroll: true });
            setAll(true);
          }}
        >
          Show all {lines > LINES_SHOWN ? `${lines} lines` : `${clean.length} characters`}
        </Button>
      )}
    </div>
  );
}

// ---- Tool calls ----

const CALL_WORDS: Record<CallState, [glyph: string, words: string]> = {
  running: ['●', 'running'],
  waiting: ['●', 'waits for you'],
  done: ['✓', 'done'],
  failed: ['✗', 'failed'],
  denied: ['–', 'denied'],
  none: ['–', 'no result'],
};

/** A call's one line: which tool, what about, how it goes. */
function CallLine({ name, about, state }: { name: string; about: string; state: CallState }) {
  const [glyph, words] = CALL_WORDS[state];
  return (
    <>
      <span className="wd-chat-tool-name">{name}</span>
      <span className="wd-chat-tool-about">{about}</span>
      <span className={`wd-chat-tool-state wd-chat-tool-${state}`}>
        <span className="wd-chat-tool-glyph" aria-hidden="true">
          {glyph}
        </span>{' '}
        <span className={state === 'done' ? 'wd-visually-hidden' : undefined}>{words}</span>
      </span>
    </>
  );
}

function ToolCall({ call, state }: { call: Call; state: CallState }) {
  const { name, input, result } = call;
  return (
    <Fold label={<CallLine name={name} about={callAbout(input)} state={state} />}>
      {() => (
        <>
          <ToolInput name={name} input={input} />
          {result && <Output text={result.text} isError={resultState(result) === 'failed'} />}
        </>
      )}
    </Fold>
  );
}

/** What a call is about, in one line: its file (the end of its path, which tells it), its own description, else the first words of its input. */
function callAbout(input: unknown): string {
  if (!isObj(input)) return '';
  const words = (v: unknown): string => (typeof v === 'string' ? v.trim().split('\n')[0].slice(0, 200) : '');
  const file = words(input.file_path) || words(input.notebook_path);
  if (file) {
    const parts = file.split(/[\\/]/);
    return parts.length > 4 ? `…/${parts.slice(-3).join('/')}` : file;
  }
  return words(input.description) || words(input.command) || (Object.values(input).map(words).find(Boolean) ?? '');
}

/**
 * A tool call's input, readable: a command, a path, old and new text; what is left field by field, a text as it is and
 * anything else as JSON. All of it is there, in the order it is in (`asWritten`): what you allow is what you see. So a plan is
 * Markdown only while that shows the whole of it (`leavesOut`). Used by the tool card and by ChatAsk.
 */
export function ToolInput({ name, input }: { name: string; input: unknown }) {
  if (input === undefined) return null;
  if (!isObj(input)) return <pre className="wd-chat-pre">{asWritten(JSON.stringify(input, null, 2))}</pre>;
  const rest = { ...input };
  /** A field that is text, out of what is left. */
  const take = (key: string): string | null => {
    const v = rest[key];
    if (typeof v !== 'string') return null;
    delete rest[key];
    return v;
  };
  const plan = name === 'ExitPlanMode' ? take('plan') : null;
  const command = take('command');
  const description = take('description');
  const file = take('file_path') ?? take('notebook_path');
  const edits = takeEdits(rest);
  const content = file !== null ? take('content') : null;
  return (
    <div className="wd-chat-input">
      {plan !== null &&
        (leavesOut(plan) ? (
          <pre className="wd-chat-pre">{asWritten(plan)}</pre>
        ) : (
          <div className="wd-chat-text">
            <Markdown source={asWritten(plan)} block plain />
          </div>
        ))}
      {command !== null && <pre className="wd-chat-pre">{asWritten(command)}</pre>}
      {description && <p className="wd-chat-quiet">{asWritten(description)}</p>}
      {file !== null && <code className="wd-chat-path">{asWritten(file)}</code>}
      {edits.map((e, i) => (
        <Edit key={i} {...e} />
      ))}
      {content !== null && <pre className="wd-chat-pre">{asWritten(content)}</pre>}
      {Object.entries(rest).map(([key, v]) => (
        <div key={key}>
          <span className="wd-chat-quiet">{asWritten(key)}</span>
          <pre className="wd-chat-pre">{asWritten(typeof v === 'string' ? v : JSON.stringify(v, null, 2))}</pre>
        </div>
      ))}
    </div>
  );
}

interface TextEdit {
  before: string;
  after: string;
}

/** The old and new texts of an edit (`old_string`, `new_string`, or several of them in `edits`), out of what is left; none when they aren't all there. */
function takeEdits(rest: Obj): TextEdit[] {
  const { old_string, new_string, edits } = rest;
  if (typeof old_string === 'string' && typeof new_string === 'string') {
    delete rest.old_string;
    delete rest.new_string;
    return [{ before: old_string, after: new_string }];
  }
  if (!Array.isArray(edits)) return [];
  const all = edits.flatMap((e: unknown): TextEdit[] => {
    if (!isObj(e) || Object.keys(e).length !== 2) return []; // it says more than the two texts: shown as it came
    return typeof e.old_string === 'string' && typeof e.new_string === 'string' ? [{ before: e.old_string, after: e.new_string }] : [];
  });
  if (all.length !== edits.length) return [];
  delete rest.edits;
  return all;
}

/** Past this many changed lines they aren't lined up any more: the old text, then the new one. */
const MOST_CHANGES = 1000;

function Edit({ before, after }: TextEdit) {
  const parts = useMemo(
    () =>
      diffLines(before, after, { maxEditLength: MOST_CHANGES }) ?? [
        { value: before, removed: true, added: false },
        { value: after, removed: false, added: true },
      ],
    [before, after],
  );
  return (
    <pre className="wd-chat-pre">
      {parts.map((p, i) => {
        const mark = p.added ? '+ ' : p.removed ? '- ' : '  ';
        const lines = p.value.replace(/\n$/, '').split('\n');
        return (
          <span key={i} className={p.added ? 'wd-chat-line-added' : p.removed ? 'wd-chat-line-removed' : 'wd-chat-line'}>
            {asWritten(lines.map((l) => mark + l).join('\n'))}
          </span>
        );
      })}
    </pre>
  );
}

// ---- What isn't in the conversation yet ----

type PendingProps = Pick<Props, 'onSendAgain' | 'onEdit' | 'onRemove' | 'onLeft' | 'name' | 'archived'> & { message: PendingMessage };

function Pending({ onPicture, ...props }: PendingProps & { onPicture: (src: string) => void }) {
  const { message, name, archived } = props;
  const previews = message.pictures.flatMap((p) => p.url ?? []);
  const gone = message.pictures.length - previews.length;
  const wrong = whatIsWrong(message, name);
  return (
    <div className="wd-chat-item wd-chat-pending">
      {previews.map((src) => (
        <Picture key={src} src={src} onOpen={onPicture} />
      ))}
      {/* Loaded again since: the previews are gone, the pictures are not. */}
      {gone > 0 && <p className="wd-chat-quiet">{gone === 1 ? 'With a picture' : `With ${gone} pictures`}</p>}
      {message.text && <YourText text={message.text} />}
      {wrong ? (
        // Said once: the list is a log, which would read it out too, and the buttons with it.
        <div aria-live="off">
          <p className="wd-chat-bad" role="alert">
            {wrong}
          </p>
          <PendingActions key={String(archived)} {...props} />
        </div>
      ) : (
        <p className="wd-chat-quiet">{message.as === 'waits' ? 'Waits until this turn is over' : 'Sending…'}</p>
      )}
    </div>
  );
}

function whatIsWrong({ as, refused }: PendingMessage, name: string): string | null {
  if (as === 'refused') return `Not sent: ${refused}`;
  if (as === 'lost') return `${name} didn't take it`;
  return as === 'unknown' ? `It isn't known whether ${name} got this: look above before you send it again` : null;
}

function PendingActions({ message: { id }, archived, onSendAgain, onEdit, onRemove, onLeft }: PendingProps) {
  const box = useRef<HTMLDivElement>(null);
  // Pressed or not, they go once there is nothing wrong any more, and the focus with them.
  useLayoutEffect(() => {
    const el = box.current;
    return () => {
      // Not while React still changes the page: it hears of no focus then.
      if (el?.contains(document.activeElement)) queueMicrotask(onLeft);
    };
  }, [onLeft]);
  /** Not on the second click of a double click: another message's button can stand here by then. */
  const press = (act: (id: string) => void) => (e: MouseEvent) => {
    if (e.detail < 2) act(id);
  };
  return (
    <div className="wd-chat-pending-actions" ref={box}>
      {!archived && (
        <>
          <Button size="sm" onClick={press(onSendAgain)}>
            Send again
          </Button>
          <Button size="sm" onClick={press(onEdit)}>
            Edit
          </Button>
        </>
      )}
      <Button size="sm" onClick={press(onRemove)}>
        Remove
      </Button>
    </div>
  );
}

/** What is being written. Not announced as it grows: it is once it is a message. */
function Live({ kind, text }: { kind: 'text' | 'thinking'; text: string }) {
  const shown = useAtMost(text, LIVE_MS);
  return kind === 'thinking' ? (
    <p className="wd-chat-item wd-chat-quiet wd-chat-live-thinking" aria-live="off">
      Thinking…
    </p>
  ) : (
    <div className="wd-chat-item wd-chat-text wd-chat-live" aria-live="off">
      <Markdown source={shown} block plain />
    </div>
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

// ---- Copying ----

const copied = (parts: { text: string; html: string | null }): Promise<string> =>
  writeRich(parts).then(
    () => 'Copied',
    () => "Couldn't copy",
  );

/** The agent's message, as the Markdown it wrote and as it looks here (rich-copy.ts): where it is pasted, a picture would be fetched. */
function CopyMessage({ text }: { text: string }) {
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <Button
      variant="row"
      title="Copy this message, as Markdown and formatted"
      onClick={() => void copied({ text, html: styleTables(markdownToHtml(text, true, true)) }).then(setSaid)}
    >
      {said ?? 'Copy'}
    </Button>
  );
}

/** A Copy button on each block of code. In the sanitized HTML's own elements, which React leaves alone; a click on one comes to `copyCode`. */
function addCopyButtons(text: HTMLElement): void {
  for (const pre of text.querySelectorAll('pre')) {
    if (pre.parentElement?.classList.contains('wd-chat-code')) continue; // it has one: the same HTML, drawn again
    const button = document.createElement('button');
    button.type = 'button';
    button.className = buttonClass('row', { className: 'wd-chat-copy-code' });
    button.textContent = 'Copy';
    const place = document.createElement('span');
    place.className = 'wd-chat-copy';
    place.append(button);
    const block = document.createElement('div');
    block.className = 'wd-chat-code';
    pre.replaceWith(block);
    block.append(pre, place);
  }
}

function copyCode(e: MouseEvent): void {
  const button = (e.target as Element).closest('.wd-chat-copy-code');
  const code = button?.closest('.wd-chat-code')?.querySelector('pre');
  if (!button || !code) return;
  // Without its last line break: with it, a command pasted into a terminal runs at once.
  void copied({ text: (code.textContent ?? '').replace(/\n$/, ''), html: null }).then((said) => {
    button.textContent = said;
    setTimeout(() => (button.textContent = 'Copy'), SAID_MS);
  });
}
