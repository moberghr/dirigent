import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import type { RunsIn } from '../../../../core/api-types.js';
import type { ChatAbout, ChatCommand } from '../../../../core/chat/chat-live.js';
import type { SessionSummary } from '../../api/client.js';
import { discardPastedImage, uploadPastedImage } from '../../api/panes.js';
import type { Chat } from '../../hooks/use-chat.js';
import {
  changeDraft,
  draftOf,
  EMPTY_DRAFT,
  keepDraft,
  needsTerminal,
  numbered,
  onScreen,
  suggestCommands,
  type ChatDraft,
  type ChatPicture,
  type PutDraft,
} from '../../state/chat.js';
import { modalOpen } from '../../state/modal-open.js';
import { clipboardImages } from '../../state/pasted-images.js';
import { agentName } from '../../state/session-display.js';
import { Button, TextArea } from '../../ui/index.js';

interface Props {
  session: SessionSummary;
  /** What is suggested; asleep, it can be what another session's agent said. */
  about: ChatAbout | null;
  /** What this session's own agent said: only that tells whether a command needs a terminal. */
  ownAbout: ChatAbout | null;
  /** A turn runs: what you send waits for its end, and Esc stops it. */
  working: boolean;
  /** It asks you something: its turn goes on once you answered. */
  asked: boolean;
  /** Why nothing can be written now. */
  closed: string | null;
  /** Its tab is the one you see. */
  shown: boolean;
  onSend: Chat['send'];
  onStop: Chat['stop'];
  onSwitch: (to: RunsIn) => void;
}

/**
 * The box you write in. What you type is its own until you send it: nothing outside is rendered for it, and nothing is asked
 * of the server. The draft is the session's (state/chat.ts): it is there again when you come back.
 */
export function ChatComposer({ session, about, ownAbout, working, asked, closed, shown, onSend, onStop, onSwitch }: Props) {
  const { id } = session;
  const { draft, said, put, say } = useDraft(id);
  const { text, pictures } = draft;
  /** The one you tried to send that wasn't: why is said until something of it changes. */
  const [heldBack, setHeldBack] = useState<ChatDraft | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const suggested = useSuggestions(text, about, (command) => put((d) => ({ ...d, text: `/${command.name} ` }), null));
  useFocusWhenOpened(box, closed !== null, shown);
  useGrowing(box, text);

  const name = agentName(session);
  const empty = !text.trim() && !pictures.length;
  const held = heldBack === draft;
  const pictureWaits = pictures.some((p) => p.error)
    ? "A picture couldn't be kept: remove it, or paste it again."
    : pictures.some((p) => !p.id)
      ? 'A picture is still on its way: send it in a moment.'
      : null;
  const command = needsTerminal(text, ownAbout);
  const hint = !working
    ? `Write to ${name}…`
    : asked
      ? `${name} waits for your answer above: what you send here waits for its turn to end`
      : `${name} is working: what you send waits for its turn to end`;

  const send = (anyway = false): void => {
    if (closed || empty) return;
    if (!pictures.every(isKept) || (command && !anyway)) return setHeldBack(draft);
    put(() => EMPTY_DRAFT, null);
    // At once: a reload within the next moment must not bring back what was sent.
    keepDraft(id, EMPTY_DRAFT);
    box.current?.focus();
    onSend({ text, pictures });
  };
  const stop = async (): Promise<void> => {
    const told = await onStop();
    if (!told.ok) say(told.error);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    // An input method's own: its Enter takes a word. (The key code: Safari's last Enter of one isn't `isComposing` any more.)
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // Held down, a key comes again, and what it was pressed for may be done: Allow, whose focus comes here, or the turn that ran.
    if (e.repeat && ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Escape')) return e.preventDefault();
    if (suggested.takes(e)) return e.preventDefault();
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    } else if (e.key === 'Escape' && working && !closed) {
      e.preventDefault();
      void stop();
    }
  };
  const onPaste = (e: ClipboardEvent): void => {
    const files = clipboardImages(e.clipboardData);
    if (!files.length) return;
    e.preventDefault();
    if (!closed) addPictures(id, files);
  };

  return (
    <div className="wd-chat-composer">
      {suggested.list}
      {pictures.length > 0 && (
        <ul className="wd-chat-composer-pictures" aria-label="Pictures to send">
          {pictures.map((p) => (
            <li key={p.url}>
              <img src={p.url} alt={`Picture ${p.n}`} />
              {p.error ? <span className="wd-chat-bad">{p.error}</span> : !p.id && <span className="wd-chat-quiet">On its way…</span>}
              <Button
                variant="quiet"
                icon
                aria-label={`Remove picture ${p.n}`}
                onClick={() => {
                  removePicture(id, p);
                  box.current?.focus();
                }}
              >
                ×
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="wd-chat-composer-row">
        <TextArea
          ref={box}
          rows={2}
          className="wd-chat-composer-text"
          aria-label={`Message to ${name}`}
          placeholder={closed ?? hint}
          value={text}
          readOnly={closed !== null}
          onChange={(e) => {
            const typed = e.target.value;
            put((d) => ({ ...d, text: typed }), null);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          {...suggested.box}
        />
        <Button variant="primary" title="Send (Enter; Shift+Enter is a new line)" disabled={!!closed || empty} onClick={() => send()}>
          Send
        </Button>
      </div>
      {/* In an empty box the placeholder says it. */}
      {closed && text && <p className="wd-chat-quiet">{closed}</p>}
      {said && (
        <p className="wd-chat-bad" role="alert">
          {said}
        </p>
      )}
      {held && pictureWaits && (
        <p className="wd-chat-bad" role="alert">
          {pictureWaits}
        </p>
      )}
      {held && !pictureWaits && command && (
        <div className="wd-chat-composer-terminal" role="alert">
          <p className="wd-chat-quiet">/{command} isn&apos;t one of the commands that work without a terminal, so it wasn&apos;t sent.</p>
          <Button
            size="sm"
            disabled={!!closed}
            onClick={() => {
              // This button is off while it is switched, and the focus with it: cancelled or refused, you are back in the box.
              box.current?.focus();
              onSwitch('terminal');
            }}
          >
            Switch to Terminal
          </Button>
          <Button size="sm" disabled={!!closed} onClick={() => send(true)}>
            Send anyway
          </Button>
        </div>
      )}
    </div>
  );
}

// ---- The box ----

/**
 * It takes the keyboard when it is opened, as the terminal does, so you can write at once: its session, its tab again, or
 * Chat after a switch, once that is over. Once each time: a later switch that failed must not take it. Not from a dialog, nor
 * from a field you are writing in; a terminal that was shown until now is no such field.
 */
function useFocusWhenOpened(box: RefObject<HTMLTextAreaElement | null>, closed: boolean, shown: boolean): void {
  const opened = useRef(false);
  useEffect(() => {
    if (!shown) opened.current = false;
    if (!shown || closed || opened.current) return;
    opened.current = true;
    const at = document.activeElement;
    const writing = !!at?.matches('input, textarea, select, [contenteditable="true"]') && !at.closest('.wd-term-deck');
    if (!writing && !modalOpen()) box.current?.focus({ preventScroll: true });
  }, [box, closed, shown]);
}

const GROWS_BY_ITSELF = typeof CSS !== 'undefined' && !!CSS.supports?.('field-sizing', 'content');

/** As tall as its text, as far as chat-composer.css lets it. Measured only where the browser doesn't do it by itself. */
function useGrowing(box: RefObject<HTMLTextAreaElement | null>, text: string): void {
  useLayoutEffect(() => {
    const el = box.current;
    const row = el?.parentElement;
    if (GROWS_BY_ITSELF || !el || !row) return;
    // Its row keeps its height meanwhile. The list over it would else be taller for as long as the box is measured: at its end
    // the browser moves it up for that, and it is taken for you scrolling away from the newest.
    row.style.minHeight = `${row.offsetHeight}px`;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
    row.style.minHeight = '';
  }, [box, text]);
}

// ---- The draft ----

/** The draft is written this often at most while you type. */
const KEEP_EVERY_MS = 300;

const draftNow = (sessionId: string): ChatDraft => onScreen.get(sessionId)?.now() ?? draftOf(sessionId);

function useDraft(sessionId: string) {
  const [draft, setDraft] = useState(() => draftOf(sessionId));
  const [said, say] = useState<string | null>(null);
  const latest = useRef(draft);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const put = useCallback<PutDraft>(
    (change, why) => {
      latest.current = change(latest.current);
      setDraft(latest.current);
      if (why !== undefined) say(why);
      timer.current ??= setTimeout(() => {
        timer.current = undefined;
        keepDraft(sessionId, latest.current);
      }, KEEP_EVERY_MS);
    },
    [sessionId],
  );
  useEffect(() => {
    onScreen.set(sessionId, { now: () => latest.current, put });
    return () => {
      onScreen.delete(sessionId);
      clearTimeout(timer.current);
      timer.current = undefined;
      keepDraft(sessionId, latest.current);
    };
  }, [sessionId, put]);
  return { draft, said, put, say };
}

// ---- Pictures ----

/** As many as dirigent web takes with one message (MAX_PASTED_IMAGES in core/sessions/pasted-images.ts, which isn't for the page). */
export const MOST_PICTURES = 10;

/** dirigent web has it, so a message can go with it. */
const isKept = (p: ChatPicture): p is ChatPicture & { id: string } => !!p.id;

/** Shown at once, and kept by dirigent web meanwhile: the message can go once it has them. */
function addPictures(sessionId: string, files: File[]): void {
  const room = Math.max(0, MOST_PICTURES - draftNow(sessionId).pictures.length);
  const added = files.slice(0, room).map((file) => ({ file, url: URL.createObjectURL(file) }));
  changeDraft(
    sessionId,
    (d) => ({ ...d, pictures: numbered([...d.pictures, ...added.map(({ url }) => ({ n: 0, url }))]) }),
    files.length > room ? `A message takes ${MOST_PICTURES} pictures at most.` : null,
  );
  for (const { file, url } of added) {
    uploadPastedImage(file).then(
      (id) => settlePicture(sessionId, url, { id }),
      (err: Error) => settlePicture(sessionId, url, { error: err.message }),
    );
  }
}

function settlePicture(sessionId: string, url: string, now: Pick<ChatPicture, 'id' | 'error'>): void {
  if (draftNow(sessionId).pictures.some((p) => p.url === url))
    changeDraft(sessionId, (d) => ({ ...d, pictures: d.pictures.map((p) => (p.url === url ? { ...p, ...now } : p)) }));
  // Removed while it was on its way.
  else if (now.id) discardPastedImage(now.id);
}

function removePicture(sessionId: string, { url, id }: ChatPicture): void {
  changeDraft(sessionId, (d) => ({ ...d, pictures: numbered(d.pictures.filter((p) => p.url !== url)) }), null);
  URL.revokeObjectURL(url);
  if (id) discardPastedImage(id);
}

// ---- `/` commands ----

/**
 * The commands for the `/` you are typing, over the box: ↑ and ↓ move, Tab or Enter take one (Enter sends the one you typed in
 * full), Esc closes them until you start another. `box`: what goes on the text box, which keeps the focus; `takes`: whether a key was theirs.
 */
function useSuggestions(text: string, about: ChatAbout | null, onTake: (command: ChatCommand) => void) {
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);
  const [writing, setWriting] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  /** The one you moved to, for this text: another text starts at its best one again. */
  const [active, setActive] = useState({ text: '', at: 0 });

  const found = useMemo(() => suggestCommands(text, about?.commands ?? []), [text, about]);
  const shown = writing && !dismissed ? found : [];
  const at = active.text === text ? Math.min(active.at, shown.length - 1) : 0;
  const moveTo = (to: number) => setActive({ text, at: Math.max(0, Math.min(to, shown.length - 1)) });

  const starts = text.startsWith('/');
  useEffect(() => {
    if (!starts) setDismissed(false);
  }, [starts]);
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView?.({ block: 'nearest' });
  }, [at]);

  const takes = (e: KeyboardEvent): boolean => {
    if (!shown.length || e.shiftKey) return false;
    // Typed in full: there is nothing left to take, so Enter sends it.
    if (e.key === 'Enter' && text === `/${shown[at].name}`) return false;
    if (e.key === 'ArrowDown') moveTo(at + 1);
    else if (e.key === 'ArrowUp') moveTo(at - 1);
    else if (e.key === 'Enter' || e.key === 'Tab') onTake(shown[at]);
    else if (e.key === 'Escape') setDismissed(true);
    else return false;
    return true;
  };

  return {
    takes,
    box: {
      'aria-autocomplete': 'list' as const,
      'aria-controls': shown.length ? listId : undefined,
      'aria-activedescendant': shown.length ? `${listId}-${at}` : undefined,
      onFocus: () => setWriting(true),
      onBlur: () => setWriting(false),
    },
    list: shown.length > 0 && (
      <ul id={listId} ref={list} className="wd-chat-commands" role="listbox" aria-label="Commands">
        {shown.map((c, i) => (
          <li
            key={c.name}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === at}
            className={'wd-chat-commands-item' + (i === at ? ' wd-chat-commands-active' : '')}
            title={c.description}
            // The box keeps the focus.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onTake(c)}
            // Only a pointer that moves: the list may open, or scroll, under one that rests.
            onMouseMove={() => i !== at && moveTo(i)}
          >
            <span className="wd-chat-commands-name">/{c.name}</span>
            {c.argumentHint && <span className="wd-chat-commands-hint">{c.argumentHint}</span>}
            {c.description && <span className="wd-chat-commands-about">{c.description}</span>}
          </li>
        ))}
      </ul>
    ),
  };
}
