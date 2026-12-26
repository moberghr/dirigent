import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ChatCommand } from '../../../../core/chat/chat-live.js';
import { useChatFiles } from '../../hooks/use-chat-files.js';
import { useChatPart } from '../../hooks/use-chat-page.js';
import { asWritten } from '../../state/chat.js';
import { allCommands, commandBegun, isFolder, mentionAt, mentionOf, suggestCommands, type Mention } from '../../state/chat-composer.js';
import { Icon } from '../../ui/index.js';

/** What can be taken: a command, or a path for the `@` that is being written. */
type Option = { key: string; command: ChatCommand; path?: undefined } | { key: string; path: string; command?: undefined };

/** Left free over the list. */
const GAP_PX = 4;

interface Writing {
  text: string;
  /** Where the caret is; null: something is selected. */
  caret: number | null;
  /** It is one of your messages, brought back with ↑: the arrows go on through those, so nothing is suggested until you change it. */
  recalled: boolean;
  /** `now`: with Enter or a click, so one that opens a panel opens it; with Tab you want to write on. */
  onCommand: (command: ChatCommand, now: boolean) => void;
  onFile: (path: string, mention: Mention) => void;
}

/**
 * What the `/` or the `@` you are typing can be, over the box: ↑ and ↓ move, Tab or Enter take one (Enter sends what you typed in
 * full), Esc closes them until you start another. `box`: what goes on the text box, which keeps the focus; `takes`: whether a
 * key was theirs.
 */
export function useChatSuggest({ text, caret, recalled, onCommand, onFile }: Writing) {
  // Asleep, it can be what another session's agent said: better than nothing to pick from.
  const about = useChatPart((chat) => chat.about);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);
  const [writing, setWriting] = useState(false);
  /** All commands, whatever is written: for the `/` button. */
  const [all, setAll] = useState(false);
  /** The one you closed them for. */
  const [dismissed, setDismissed] = useState<string | null>(null);
  /** The one you moved to, for this text: another text starts at its best one again. */
  const [active, setActive] = useState({ text: '', at: 0 });

  const commands = useMemo(() => allCommands(about?.commands ?? []), [about]);
  const mention = useMemo(() => (caret === null ? null : mentionAt(text, caret)), [text, caret]);
  const token = commandBegun(text) !== null ? '/' : mention ? `@${mention.start}` : null;
  const open = writing && (all || (!recalled && token !== null && token !== dismissed));
  const naming = open && !all && token !== '/' ? mention : null;
  const { files, error } = useChatFiles(naming?.query ?? null);
  const options = useMemo((): Option[] => {
    if (!open) return [];
    if (naming) return files.map((path) => ({ key: path, path }));
    return (all ? commands : suggestCommands(text, commands)).map((command) => ({ key: command.name, command }));
  }, [open, all, naming, files, commands, text]);

  // In a folder you may be done: nothing is picked until you go on, and Enter sends.
  const first = naming && isFolder(naming.query) ? -1 : 0;
  const at = active.text === text ? Math.min(active.at, options.length - 1) : first;
  const moveTo = (to: number) => setActive({ text, at: Math.max(0, Math.min(to, options.length - 1)) });

  useEffect(() => {
    if (dismissed !== null && token !== dismissed) setDismissed(null);
  }, [token, dismissed]);
  useEffect(() => setAll(false), [text]);
  useLayoutEffect(() => {
    // Its bottom stands on the box, so in a low window its first ones would be above the Chat, where nothing of it shows.
    const el = list.current;
    const chat = el?.closest('.wd-chat');
    if (!el || !chat) return;
    const room = el.getBoundingClientRect().bottom - chat.getBoundingClientRect().top - GAP_PX;
    if (room > 0) el.style.setProperty('--wd-chat-commands-room', `${Math.round(room)}px`);
  }, [text, options.length]);
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView?.({ block: 'nearest' });
  }, [at]);

  const close = (): void => {
    setAll(false);
    setDismissed(token);
  };
  const take = (option: Option, now: boolean): void => {
    setAll(false);
    setActive({ text: '', at: 0 });
    if (option.command) onCommand(option.command, now);
    else if (naming) onFile(option.path, naming);
  };
  /** Typed in full: there is nothing left to take, so Enter sends it. */
  const isWritten = ({ command, path }: Option): boolean =>
    command ? text === `/${command.name}` : !!naming && text.slice(naming.start, naming.end) === mentionOf(path).trimEnd();

  const takes = (e: KeyboardEvent): boolean => {
    if (!options.length || e.shiftKey) return false;
    if (e.key === 'Enter' && (at < 0 || isWritten(options[at]))) return false;
    if (e.key === 'ArrowDown') moveTo(at + 1);
    else if (e.key === 'ArrowUp') moveTo(at - 1);
    else if (e.key === 'Enter' || e.key === 'Tab') take(options[Math.max(at, 0)], e.key === 'Enter');
    else if (e.key === 'Escape') close();
    else return false;
    return true;
  };

  /** The `/` button: all of them, or none. */
  const toggleCommands = (): void => {
    if (open && !naming) return close();
    setDismissed(null);
    setAll(true);
  };

  // Said only for the `@` alone: more of it can as well be somebody's name, and no file.
  const nothing = naming?.query === '' ? error : null;
  let shown: ReactNode = null;
  if (options.length)
    shown = (
      <ul id={listId} ref={list} className="wd-chat-commands" role="listbox" aria-label={naming ? 'Files' : 'Commands'}>
        {options.map((option, i) => (
          <li
            key={option.key}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === at}
            className={'wd-chat-commands-item' + (i === at ? ' wd-chat-commands-active' : '')}
            title={option.command ? option.command.description : asWritten(option.path)}
            // The box keeps the focus.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => take(option, true)}
            // Only a pointer that moves: the list may open, or scroll, under one that rests.
            onMouseMove={() => i !== at && moveTo(i)}
          >
            {option.command ? <CommandOption {...option.command} /> : <FileOption path={asWritten(option.path)} />}
          </li>
        ))}
      </ul>
    );
  else if (nothing) shown = <p className="wd-chat-commands wd-chat-commands-nothing">{nothing}</p>;

  return {
    takes,
    toggleCommands,
    /** What is open: `/` commands or `@` files. */
    is: options.length ? (naming ? ('files' as const) : ('commands' as const)) : null,
    box: {
      'aria-autocomplete': 'list' as const,
      'aria-controls': options.length ? listId : undefined,
      'aria-activedescendant': options.length && at >= 0 ? `${listId}-${at}` : undefined,
      onFocus: () => setWriting(true),
      onBlur: () => {
        setWriting(false);
        setAll(false);
      },
    },
    list: shown,
  };
}

function CommandOption({ name, argumentHint, description }: ChatCommand) {
  return (
    <>
      <span className="wd-chat-commands-name">/{name}</span>
      {argumentHint && <span className="wd-chat-commands-hint">{argumentHint}</span>}
      {description && <span className="wd-chat-commands-about">{description}</span>}
    </>
  );
}

/** Its name first, then where it is: names are what differs. */
function FileOption({ path }: { path: string }) {
  const name = path.lastIndexOf('/', path.length - 2) + 1;
  return (
    <>
      <Icon name={isFolder(path) ? 'folder' : 'file'} />
      <span className="wd-chat-commands-name">{path.slice(name)}</span>
      {name > 0 && <span className="wd-chat-commands-about">{path.slice(0, name)}</span>}
    </>
  );
}
