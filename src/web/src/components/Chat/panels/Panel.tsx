import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ChatQuery, ChatQueryAnswer, ChatSetting } from '../../../../../core/chat/chat-live.js';
import { useChatActs, useChatPage, useChatPart } from '../../../hooks/use-chat-page.js';
import { asWritten } from '../../../state/chat.js';
import { awayInWords, isFound, panelTitle } from '../../../state/chat-panels.js';
import { Button, Icon, Input, ListRow } from '../../../ui/index.js';
import { focusStep } from '../../../ui/Menu.js';
import { Popover } from '../../../ui/Popover.js';

/** What the panels over the message box are made of (ChatPanels.tsx has them): the frame, a list to pick from, an answer of its agent's. */

/**
 * The frame of one: its name, its ×, its buttons (`footer`). It keeps the keyboard: opened, it goes to the field to search with,
 * else to the row that is on, else to the first; ↑ and ↓ move through the rows. When what had it goes or is switched off, it
 * stays in the panel, so Esc still closes it. `step`: of a panel that is several one after the other, which this is: each starts anew.
 */
export function Panel({ step = '', footer, children }: { step?: string; footer?: ReactNode; children: ReactNode }) {
  const { panel, openPanel } = useChatPage();
  const inside = useRef<HTMLDivElement>(null);
  const begun = useRef<string | null>(null);

  useEffect(() => {
    const el = inside.current;
    const frame = el?.closest('.wd-popover');
    const at = document.activeElement;
    const isLost = !at || at === document.body || at === frame || at === el || (!!frame?.contains(at) && at.matches(':disabled'));
    if (!el || !isLost) return;
    const start = begun.current === step ? null : startOf(el);
    if (start) begun.current = step;
    if (start) start.focus();
    else if (at !== el) el.focus({ preventScroll: true });
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return;
    // The Enter that opened it may still be down, and the focus is on a row by now.
    if (e.repeat && e.key === 'Enter') return e.preventDefault();
    const rows = [...(inside.current?.querySelectorAll<HTMLElement>(`input, ${ROW}`) ?? [])];
    const inField = (e.target as Element).matches('input');
    if (!rows.length) return;
    if (e.key === 'ArrowDown') focusStep(rows, 1);
    else if (e.key === 'ArrowUp') focusStep(rows, -1);
    else if (e.key === 'Home' && !inField) rows[0].focus();
    else if (e.key === 'End' && !inField) rows.at(-1)?.focus();
    else return;
    e.preventDefault();
  };

  if (!panel) return null;
  return (
    <Popover title={panelTitle(panel)} footer={footer} onClose={() => openPanel(null)}>
      <div ref={inside} className="wd-chat-panel" tabIndex={-1} onKeyDown={onKeyDown}>
        {children}
      </div>
    </Popover>
  );
}

const ROW = '.wd-list-row:enabled';
const startOf = (el: Element): HTMLElement | null =>
  el.querySelector<HTMLElement>('input') ??
  el.querySelector<HTMLElement>(`${ROW}[aria-current="true"]`) ??
  el.querySelector<HTMLElement>(ROW);

// ---- A list to pick from ----

export interface Pick {
  id: string;
  title: string;
  /** A quieter line under it. */
  about?: string;
  /** The one that holds now. */
  on?: boolean;
  /** It can't be picked. */
  off?: boolean;
}

/** From so many on there is a field to find one with. */
const FIND_FROM = 9;

/**
 * Rows to pick one of. A long list has a field over it, and Enter in that takes the first row found; so has one you opened with
 * words after its command. `off`: none can be picked now.
 */
export function PickList({
  label,
  picks,
  off = false,
  onPick,
}: {
  label: string;
  picks: Pick[];
  off?: boolean;
  onPick: (id: string) => void;
}) {
  const { words, field } = useFind(picks.length, () => first && onPick(first.id));
  const found = words ? picks.filter((p) => isFound(words, p.id, p.title, p.about ?? '')) : picks;
  const first = found.find((p) => !off && !p.off);
  return (
    <>
      {field}
      <div className="wd-chat-panel-picks" role="group" aria-label={label}>
        {found.map(({ id, title, about, on, off: never }) => (
          <ListRow
            key={id}
            active={on}
            disabled={off || never}
            title={
              <span className={off || never ? 'wd-chat-panel-pick wd-chat-panel-pick-off' : 'wd-chat-panel-pick'}>
                <span>{asWritten(title)}</span>
                {on && <Icon name="check" />}
              </span>
            }
            meta={about}
            onClick={() => onPick(id)}
          />
        ))}
      </div>
      <NoneFound words={words} found={found.length} of={picks.length} />
    </>
  );
}

/** The field that finds something in a list of `many`, and what is typed in it; none for a short list, unless its command came with words. */
export function useFind(many: number, onEnter?: () => void): { words: string; field: ReactNode } {
  const { panel } = useChatPage();
  const given = panel?.words ?? '';
  const [typed, setTyped] = useState(given);
  const shown = !!given || many >= FIND_FROM;
  return {
    words: shown ? typed.trim() : '',
    field: shown && (
      <Input
        aria-label="Find"
        placeholder="Find…"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.repeat || e.nativeEvent.isComposing) return;
          e.preventDefault();
          onEnter?.();
        }}
      />
    ),
  };
}

export const NoneFound = ({ words, found, of }: { words: string; found: number; of: number }) =>
  words &&
  of > 0 &&
  found === 0 && (
    <p className="wd-chat-quiet" role="status">
      Nothing here has “{words}”.
    </p>
  );

// ---- Its agent ----

/** Why its agent can't be asked anything now, and what to do about it; null: it can. */
export function useAway(): string | null {
  const { name, settingUp } = useChatPage();
  return useChatPart(({ state, runs, heard }) => awayInWords({ name, settingUp, state, runs, heard }));
}

export interface Answer<A> {
  /** What it said last; null: nothing yet. */
  answer: A | null;
  /** Why it isn't asked. */
  away: string | null;
  /** Why it didn't answer. */
  error: string | null;
  /** Ask it (once more). What it said before is gone in any case once it can't be asked: what it does then may change it. */
  again: () => void;
}

/**
 * What its agent says to a question. Asked at once, or as soon as it can be; `not`: why it isn't to be asked now. `keeps`: what it
 * said before stands while it is asked again, and when it doesn't answer then.
 */
export function useAnswer<Q extends ChatQuery>(question: Q, not: string | null = null, keeps = true): Answer<ChatQueryAnswer<Q>> {
  const { ask } = useChatActs();
  const away = useAway() ?? not;
  const [heard, setHeard] = useState<{ answer: ChatQueryAnswer<Q> | null; error: string | null }>({ answer: null, error: null });
  const [n, setN] = useState(0);
  const asked = JSON.stringify(question);
  useEffect(() => {
    if (away) return setHeard({ answer: null, error: null });
    let gone = false;
    void ask(JSON.parse(asked) as Q).then((h) => {
      if (!gone) setHeard((was) => (h.ok ? { answer: h.answer, error: null } : { answer: keeps ? was.answer : null, error: h.error }));
    });
    return () => {
      gone = true;
    };
  }, [ask, asked, away, keeps, n]);
  const again = useCallback(() => {
    setHeard((was) => ({ answer: keeps ? was.answer : null, error: null }));
    setN((was) => was + 1);
  }, [keeps]);
  return { ...heard, away, again };
}

/** What stands there while there is no answer: that it is asked, or why there is none and what to do. */
export function NoAnswer({ of: { away, error, again } }: { of: Omit<Answer<unknown>, 'answer'> }) {
  const { name } = useChatPage();
  if (away || !error)
    return (
      <p className="wd-chat-quiet" role="status">
        {away ?? `Asking ${name}…`}
      </p>
    );
  return (
    <>
      <Wrong why={error} />
      <Button size="sm" onClick={again}>
        Try again
      </Button>
    </>
  );
}

export const Wrong = ({ why }: { why: string | null }) =>
  why && (
    <p className="wd-chat-bad" role="alert">
      {why}
    </p>
  );

// ---- What you do in one ----

/** Whether the panel is still open: what you pressed can be answered after you closed it. */
function useStillOpen(): () => boolean {
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return useCallback(() => open.current, []);
}

/** Why what you pressed wasn't done: said in the panel, or over the box when that is closed by then. `done`: it was, and the panel goes. */
export function useOutcome(): { wrong: string | null; tell: (why: string | null) => void; done: () => void } {
  const { say, openPanel } = useChatPage();
  const isOpen = useStillOpen();
  const [wrong, setWrong] = useState<string | null>(null);
  const tell = useCallback((why: string | null) => (isOpen() ? setWrong(why) : why && say(why)), [isOpen, say]);
  const done = useCallback(() => {
    if (isOpen()) openPanel(null);
  }, [isOpen, openPanel]);
  return { wrong, tell, done };
}

/** Set it, and back to the box: refused, that is said there. */
export function useSet(): (setting: ChatSetting) => void {
  const { openPanel, say } = useChatPage();
  const { set } = useChatActs();
  return (setting) => {
    say(null);
    openPanel(null);
    void set(setting).then((told) => {
      if (!told.ok) say(told.error);
    });
  };
}

/** For what works only there. The conversation goes with it. */
export function ToTerminal() {
  const { openPanel, onSwitch, closed } = useChatPage();
  return (
    <Button
      size="sm"
      disabled={!!closed}
      onClick={() => {
        openPanel(null);
        onSwitch('terminal');
      }}
    >
      Switch to Terminal
    </Button>
  );
}
