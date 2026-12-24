import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { ChatAct, ChatTask } from '../../../../core/chat/chat-live.js';
import { useChatActs, useChatPage, useChatPart } from '../../hooks/use-chat-page.js';
import { useNow } from '../../hooks/use-now.js';
import { useStaysAtEnd } from '../../hooks/use-stays-at-end.js';
import { useTaskOutput } from '../../hooks/use-task-output.js';
import { callInWords, canGoBehind, taskName, taskOfCall } from '../../state/chat-tasks.js';
import { Button, Icon } from '../../ui/index.js';

/**
 * What an agent in Chat runs beside its own words, in pieces: for the strip over the box (ChatRunning.tsx) and for a tool call's
 * card in the conversation. That card draws a subagent's conversation, so nothing here may take from the conversation.
 */

/** How often what counts the time is drawn. */
export const TICK_MS = 1000;

/** For the card of a call that started something: how that stands, and Run in background while the turn waits for it. Nothing where nothing is known of it. */
export function ChatCallTask({ toolId }: { toolId: string }) {
  const task = useChatPart((chat) => taskOfCall(chat.state?.tasks, toolId));
  const { shown } = useChatPage();
  const now = useNow(shown && task?.is === 'running' ? TICK_MS : null);
  if (!task) return null;
  const { is, counts } = callInWords(task, now);
  return (
    <span className="wd-chat-call-task">
      <span className="wd-chat-quiet">
        {is && `${is} · `}
        <span className="wd-chat-counts" aria-live="off">
          {counts}
        </span>
      </span>
      <RunInBackground task={task} />
    </span>
  );
}

/** For the same card, unfolded: what the command printed so far, going on while it runs. */
export function ChatCallOutput({ toolId }: { toolId: string }) {
  const task = useChatPart((chat) => taskOfCall(chat.state?.tasks, toolId));
  return task?.kind === 'shell' ? <ChatTaskOutput task={task} /> : null;
}

/** The turn goes on without waiting for it. Nothing where the turn doesn't wait. */
export const RunInBackground = ({ task }: { task: ChatTask }) => (canGoBehind(task) ? <SendBehind task={task} /> : null);

function SendBehind({ task }: { task: ChatTask }) {
  const { closed, toBox } = useChatPage();
  const { does, press } = useTaskAct({ do: 'background', toolId: task.toolId ?? '' });
  const button = useRef<HTMLButtonElement>(null);
  useFocusWhenGone(button, toBox);
  const words = does ? 'Sending it there…' : 'Run in background';
  return (
    <Button
      ref={button}
      size="sm"
      title="The agent goes on without waiting for it"
      aria-label={`${words}: ${taskName(task)}`}
      aria-disabled={does}
      disabled={!!closed}
      onClick={() => void press()}
    >
      {words}
    </Button>
  );
}

/** `stopped`: it took it, and ends. */
export function StopTask({ task, stopped }: { task: ChatTask; stopped: () => void }) {
  const { closed, toBox } = useChatPage();
  const { does, press } = useTaskAct({ do: 'stop-task', taskId: task.id });
  const button = useRef<HTMLButtonElement>(null);
  useFocusWhenGone(button, toBox);
  const words = does ? 'Stopping…' : 'Stop';
  return (
    <Button
      ref={button}
      size="sm"
      aria-label={`${words}: ${taskName(task)}`}
      aria-disabled={does}
      disabled={!!closed}
      onClick={async () => {
        if (await press()) stopped();
      }}
    >
      {words}
    </Button>
  );
}

/** `does`: from the click on, and still once it was done: the button goes with what it did, and isn't pressed twice. Refused, it is said over the box. */
function useTaskAct(what: ChatAct): { does: boolean; press: () => Promise<boolean> } {
  const { act } = useChatActs();
  const { say } = useChatPage();
  const [does, setDoes] = useState(false);
  const press = async (): Promise<boolean> => {
    if (does) return false;
    setDoes(true);
    const told = await act(what);
    say(told.ok ? null : told.error);
    if (!told.ok) setDoes(false);
    return told.ok;
  };
  return { does, press };
}

/** What a command prints: text, whatever it is, in a box that stays at its end while it runs. */
export function ChatTaskOutput({ task }: { task: ChatTask }) {
  const running = task.is === 'running';
  const box = useRef<HTMLDivElement>(null);
  const { text, cut, error } = useTaskOutput(task.id, running, box);
  return (
    <div className="wd-chat-output" ref={box}>
      {cut && <p className="wd-chat-quiet">Only the end of what it printed:</p>}
      {text ? (
        <Printed text={text} name={taskName(task)} />
      ) : (
        !error && (
          <p className="wd-chat-quiet">
            {text === null ? 'Reading what it printed…' : `It ${running ? 'has ' : ''}printed nothing${running ? ' yet' : ''}.`}
          </p>
        )
      )}
      {error && <p className="wd-chat-bad">Its output can&apos;t be read: {error}</p>}
    </div>
  );
}

function Printed({ text, name }: { text: string; name: string }) {
  const { box, onScroll } = useStaysAtEnd<HTMLPreElement>(text);
  return (
    // To be scrolled with the keyboard, it has to take the focus.
    <pre className="wd-chat-printed" ref={box} onScroll={onScroll} tabIndex={0} role="region" aria-label={`What it printed: ${name}`}>
      {text}
    </pre>
  );
}

/**
 * A line of a list of what runs: what it is, how it counts, what you can do to it, and more of it under the line. Its focus goes
 * to the message box when the line goes.
 */
export function TaskLine({
  mark,
  name,
  about,
  counts,
  actions,
  open,
  onToggle,
  children,
}: {
  /** Its sign, with its words for who doesn't see it. */
  mark: ReactNode;
  name: string;
  about?: string;
  counts?: string;
  actions?: ReactNode;
  open: boolean;
  /** Absent: there is nothing more of it to show. */
  onToggle?: () => void;
  /** Made once it is open. */
  children?: () => ReactNode;
}) {
  const { toBox } = useChatPage();
  const line = useRef<HTMLLIElement>(null);
  const more = useRef<HTMLDivElement>(null);
  /** Until you unfold something in it: that stays where you see it. */
  const follows = useRef(true);
  useEffect(() => {
    const el = more.current;
    const own = line.current;
    if (!open || !el || !own) return;
    follows.current = true;
    // With its own line: of what is higher than the strip the browser shows the top, and its name and Stop are on that line.
    own.scrollIntoView?.({ block: 'nearest' });
    const strip = el.closest('.wd-card-body');
    if (!strip || typeof ResizeObserver === 'undefined') return;
    let was = el.getBoundingClientRect().height;
    // It is read after it opened, and goes on: in a strip that scrolls its end stays in view, if it was, as long as its own line
    // does too (unless you scrolled that away).
    const grows = new ResizeObserver(() => {
      const { top, height } = el.getBoundingClientRect();
      const { top: start, bottom: end } = strip.getBoundingClientRect();
      const room = own.getBoundingClientRect().top - start;
      if (follows.current && top + was <= end + 1)
        strip.scrollTop += Math.max(0, Math.min(top + height - end, room < -1 ? Infinity : room));
      was = height;
    });
    grows.observe(el);
    return () => grows.disconnect();
  }, [open]);
  useFocusWhenGone(line, toBox);
  const what = (
    <>
      {onToggle ? <Icon name={open ? 'chevron-down' : 'chevron-right'} /> : <span className="wd-chat-task-no-more" />}
      {mark}
      <span className="wd-chat-task-name">{name}</span>
      {about && <span className="wd-chat-task-about">{about}</span>}
    </>
  );
  const title = [name, about].filter(Boolean).join(': ');
  return (
    <li className="wd-chat-task" ref={line}>
      <div className="wd-chat-task-line">
        {onToggle ? (
          <Button variant="link" tone="inherit" className="wd-chat-task-what" title={title} aria-expanded={open} onClick={onToggle}>
            {what}
          </Button>
        ) : (
          <span className="wd-chat-task-what" title={title}>
            {what}
          </span>
        )}
        {counts && <span className="wd-chat-quiet wd-chat-counts">{counts}</span>}
        {actions && <span className="wd-chat-task-actions">{actions}</span>}
      </div>
      {open && children && (
        <div
          className="wd-chat-task-more"
          ref={more}
          onClickCapture={(e) => {
            if ((e.target as Element).closest('[aria-expanded]')) follows.current = false;
          }}
        >
          {children()}
        </div>
      )}
    </li>
  );
}

/** What holds the focus goes, by itself or by a click in it: the focus to `then`, not lost. `place`: the button or the line, or something in it. */
export function useFocusWhenGone(place: RefObject<Element | null>, then: () => void): void {
  useLayoutEffect(() => {
    const el = place.current?.closest('button, li');
    return () => {
      // Not while React still changes the page: it hears of no focus then.
      if (el?.contains(document.activeElement)) queueMicrotask(then);
    };
  }, [place, then]);
}
