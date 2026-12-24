import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { asSpoken, forgetSpoken, useChatDictation, type ChatDictation, type Note } from '../../hooks/use-chat-dictation.js';
import type { Told } from '../../hooks/use-chat.js';
import { useChatActs, useChatPage, useChatPart } from '../../hooks/use-chat-page.js';
import { changeDraft, draftOf, EMPTY_DRAFT, keepDraft, onScreen, type ChatDraft, type PutDraft } from '../../state/chat.js';
import { commandBegun, mentionOf, modeAfter, needsTerminal, panelOfCommand, withoutMark, yourWords } from '../../state/chat-composer.js';
import { panelOf } from '../../state/chat-panels.js';
import { modeName } from '../../state/chat-status.js';
import { modalOpen } from '../../state/modal-open.js';
import { clipboardImages, insertAt } from '../../state/pasted-images.js';
import { Button, IconButton, TextArea } from '../../ui/index.js';
import { ChatComposerTools } from './ChatComposerTools.js';
import { ChatContextRing } from './ChatContext.js';
import { ChatPicks } from './ChatPicks.js';
import { addPictures, ChatPictures, isKept, isPicture, removePicture, useDroppedFiles } from './ChatPictures.js';
import { useChatSuggest } from './ChatSuggest.js';

/** The same ones at each letter you type, so they aren't drawn again for it. */
const PICKS = <ChatPicks />;
const RING = <ChatContextRing />;

/**
 * The box you write in: the text, and its tools under it. What you type is its own until you send it: nothing outside is
 * rendered for it, and nothing is asked of the server but the files for an `@`. The draft is the session's (state/chat.ts): it
 * is there again when you come back. Whatever else writes in the box adds to it or can be undone: nothing you wrote is lost.
 */
export function ChatComposer() {
  const page = useChatPage();
  const { store, session, name, closed, shown, asks, onSwitch, openPanel, toEnd, showPicture, say: sayOver } = page;
  const { send: sendIt, stop: stopIt, edit, set } = useChatActs();
  const { working, mode, queued, ownAbout } = useChatPart((chat) => ({
    working: chat.state?.work === 'working',
    mode: chat.state?.mode,
    queued: chat.state?.queued ?? 0,
    ownAbout: chat.ownAbout,
  }));
  const { id } = session;
  const { draft, now, said, put, say } = useDraft(id);
  const { text, pictures } = draft;
  /** The one you tried to send that wasn't: why is said until something of it changes. */
  const [heldBack, setHeldBack] = useState<ChatDraft | null>(null);
  const [note, tell] = useState<Note | null>(null);
  /** Null: something is selected. */
  const [caret, setCaret] = useState<number | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useFocusWhenOpened(box, closed !== null, shown);
  useGrowing(box, text);
  useNarrow(card);

  // ---- Writing in it ----

  /** Also as this box goes: the draft has the last words you said all the same. */
  const write = (words: string): void => changeDraft(id, (d) => ({ ...d, text: words }), null);
  /** In place of what stands from `start` to `end`, as if you had typed it: Ctrl+Z takes it back, where a browser can do that. */
  const type = (start: number, end: number, words: string): void => {
    const el = box.current;
    if (!el || closed) return;
    el.focus();
    if (start === end && !words) return;
    el.setSelectionRange(start, end);
    if (document.execCommand?.(words ? 'insertText' : 'delete', false, words)) return;
    const next = insertAt(el.value, start, end, words);
    flushSync(() => write(next.text));
    el.setSelectionRange(next.caret, next.caret);
    setCaret(next.caret);
  };
  const dictation = useChatDictation({
    sessionId: id,
    open: shown && !closed,
    now: () => now().text,
    write,
    send: () => send(),
    tell,
  });
  const { mic } = dictation;
  useClearCorner(shown, pictures.length > 0, mic !== 'off');
  useLayoutEffect(() => {
    // What you say goes at the end of it: there you see it.
    if (mic !== 'off') box.current?.scrollTo?.({ top: box.current.scrollHeight });
  }, [mic, text]);
  const { recall, recalled } = useRecall(box, text, now, type);

  const suggested = useChatSuggest({
    text,
    caret,
    recalled,
    onCommand: (command, atOnce) => {
      const panel = atOnce && !pictures.length ? panelOfCommand(command, ownAbout?.commands) : null;
      const begun = commandBegun(text) !== null;
      if (panel) {
        if (begun) type(0, text.length, '');
        return openPanel(panel);
      }
      // One picked for what is written already goes in front of it.
      type(0, begun ? text.length : 0, `/${command.name} `);
    },
    onFile: (path, { start, end }) => {
      const words = mentionOf(path);
      const spaced = words.endsWith(' ') && text[end] === ' ';
      type(start, spaced ? end + 1 : end, words);
    },
  });
  const onCommands = (): void => {
    box.current?.focus();
    if (text || suggested.is === 'commands') suggested.toggleCommands();
    else type(0, 0, '/');
  };
  const onFiles = (): void => {
    const el = box.current;
    if (!el) return;
    const { selectionStart: start, selectionEnd: end } = el;
    if (suggested.is === 'files') el.focus();
    else type(start, end, start > 0 && /\S/.test(text[start - 1]) ? ' @' : '@');
  };
  const onPrompt = (prompt: string): void => {
    const written = text.trimEnd().length;
    type(written, text.length, (written ? '\n\n' : '') + prompt);
  };
  const onPictures = (files: File[]): void => {
    addPictures(id, files);
    box.current?.focus();
  };
  const onDrop = (files: File[]): void => {
    const some = files.filter(isPicture);
    if (some.length) onPictures(some);
    tell(
      some.length === files.length
        ? null
        : { text: 'Only pictures can be attached: PNG, JPEG, GIF or WebP. For any other file, write @ and its name.' },
    );
  };
  const dropping = useDroppedFiles(card, shown, closed ? null : onDrop);

  // ---- Sending it ----

  const empty = !text.trim() && !pictures.length;
  const canSend = !closed && !empty;
  const held = heldBack === draft;
  const pictureWaits = pictures.some((p) => p.error)
    ? "A picture couldn't be kept: remove it, or paste it again."
    : pictures.some((p) => !p.id)
      ? 'A picture is still on its way: send it in a moment.'
      : null;
  const command = needsTerminal(text, ownAbout);
  const hint = !working
    ? `Write to ${name}…`
    : asks.length
      ? `${name} waits for your answer above: what you send here waits for its turn to end`
      : `${name} is working: what you send waits for its turn to end`;

  const send = (anyway = false): void => {
    // With the words it was still hearing: what you see is what goes.
    dictation.settle();
    const message = now();
    if (closed || (!message.text.trim() && !message.pictures.length)) return;
    const panel = message.pictures.length || anyway ? null : panelOf(message.text, ownAbout?.commands);
    const refused = !message.pictures.every(isKept) || (!anyway && needsTerminal(message.text, ownAbout) !== null);
    if (!panel && refused) return setHeldBack(message);
    put(() => EMPTY_DRAFT, null);
    // At once: a reload within the next moment must not bring back what was sent.
    keepDraft(id, EMPTY_DRAFT);
    tell(null);
    box.current?.focus();
    const words = asSpoken(id, message.text);
    if (panel) return openPanel(panel);
    sayOver(null);
    toEnd();
    sendIt({ text: words, pictures: message.pictures.filter(isKept) });
  };
  const stop = async (): Promise<boolean> => {
    say(null);
    const told = await stopIt();
    if (!told.ok) say(told.error);
    return told.ok;
  };

  // ---- Its keys ----

  const [modeSaid, setModeSaid] = useState('');
  /** The one you asked for, until its agent says another one than it did then. */
  const asked = useRef<{ mode: string; was: string | null } | null>(null);
  useEffect(() => {
    if (asked.current && asked.current.was !== mode) asked.current = null;
  }, [mode]);
  const nextMode = async (): Promise<void> => {
    const { about, state } = store.view();
    if (!state || state.work === 'starting' || !about) return tell({ text: 'Its permission mode can be set once its agent runs.' });
    const next = modeAfter(about.modes, asked.current?.was === state.mode ? asked.current.mode : state.mode);
    if (!next) return;
    asked.current = { mode: next, was: state.mode };
    setModeSaid(`Permission mode: ${modeName(next)}`);
    sayOver(null);
    const told = await set({ mode: next });
    if (told.ok) return;
    asked.current = null;
    setModeSaid('');
    sayOver(told.error);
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
    } else if (e.key === 'Escape' && page.panel) {
      // It stands over the box, and hears its keys only while the focus is in it.
      e.preventDefault();
      openPanel(null);
    } else if (e.key === 'Escape' && mic !== 'off') {
      e.preventDefault();
      dictation.settle();
    } else if (e.key === 'Escape' && working && !closed) {
      e.preventDefault();
      void stop();
    } else if (closed || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    } else if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      void nextMode();
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && recall(e.key === 'ArrowUp' ? 1 : -1, edit, sayOver)) {
      e.preventDefault();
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
      <div className="wd-chat-composer-card" ref={card}>
        {pictures.length > 0 && (
          <ChatPictures
            pictures={pictures}
            onOpen={showPicture}
            onRemove={(picture) => {
              removePicture(id, picture);
              box.current?.focus();
            }}
          />
        )}
        <div className="wd-chat-composer-row">
          <TextArea
            ref={box}
            bare
            rows={1}
            className="wd-chat-composer-text"
            aria-label={`Message to ${name}`}
            placeholder={closed ?? hint}
            value={text}
            readOnly={closed !== null}
            onChange={(e) => {
              write(e.target.value);
              setCaret(caretOf(e.target));
              tell(null);
              if (!e.target.value) forgetSpoken(id);
              // You go on by hand: the next phrase would else land under it.
              dictation.settle();
            }}
            onSelect={(e) => setCaret(caretOf(e.currentTarget))}
            onMouseDown={dictation.settle}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            {...suggested.box}
          />
        </div>
        {mic !== 'off' && <Hearing {...dictation} />}
        <div className="wd-chat-composer-foot">
          <ChatComposerTools
            off={closed !== null}
            open={suggested.is}
            listening={mic !== 'off'}
            onPictures={onPictures}
            onCommands={onCommands}
            onFiles={onFiles}
            onPrompt={onPrompt}
            onMic={() => {
              dictation.toggle();
              box.current?.focus();
            }}
            tell={tell}
          />
          <span className="wd-chat-composer-picks">{PICKS}</span>
          {RING}
          <span className="wd-chat-composer-go">
            {working && (
              <Stop
                off={!!closed}
                queued={queued}
                onStop={async () => {
                  const stopped = await stop();
                  // The button is off from then on and goes with the turn: it can't keep the focus.
                  if (stopped && (document.activeElement === document.body || document.activeElement?.closest('.wd-chat-composer-foot')))
                    box.current?.focus();
                  return stopped;
                }}
              />
            )}
            {(!working || !empty) && (
              <IconButton
                icon="arrow-up"
                variant={canSend ? 'primary' : 'secondary'}
                label="Send"
                title="Send (Enter; Shift+Enter is a new line)"
                disabled={!canSend}
                onClick={() => send()}
              />
            )}
          </span>
        </div>
        {dropping && <p className="wd-chat-composer-drop">Drop pictures here to attach them</p>}
      </div>
      <span className="wd-visually-hidden" role="status">
        {modeSaid}
      </span>
      {/* In an empty box the placeholder says it. */}
      {closed && text && <p className="wd-chat-quiet">{closed}</p>}
      {note && (
        <p className="wd-chat-quiet" role="status">
          {note.text}{' '}
          {note.back && (
            <Button
              variant="link"
              onClick={() => {
                note.back?.();
                tell(null);
                box.current?.focus();
              }}
            >
              Put it back
            </Button>
          )}
        </p>
      )}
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
          <p className="wd-chat-quiet">
            {command === '!' ? 'A ! command needs a terminal' : `/${command} isn't one of the commands that work without a terminal`}, so it
            wasn&apos;t sent.
          </p>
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

const caretOf = ({ selectionStart, selectionEnd }: HTMLTextAreaElement): number | null =>
  selectionStart === selectionEnd ? selectionStart : null;

/** While the mic is on: what it hears, which isn't in the text yet, and who recognizes it. */
function Hearing({ mic, hearing, where }: ChatDictation) {
  return (
    <div className="wd-chat-hearing">
      <p className="wd-chat-hearing-words" aria-live="polite">
        <span>
          {hearing || (mic === 'starting' ? 'Starting…' : 'Listening. End with “send it”, “new line” or “cancel”, or stop it with Esc.')}
        </span>
      </p>
      {where && <p className="wd-chat-quiet">{where.first ?? where.label}</p>}
    </div>
  );
}

/** How long a turn may still go on after Stop before it can be pressed again. */
export const STOP_AGAIN_MS = 5000;

/** Ends its turn: in Send's place while there is nothing to send, else beside it. `queued`: how many messages wait for its end. */
function Stop({ off, queued, onStop }: { off: boolean; queued: number; onStop: () => Promise<boolean> }) {
  const [stopping, setStopping] = useState(false);
  const [waited, setWaited] = useState(queued);
  if (queued !== waited) {
    setWaited(queued);
    // One that waited has its turn: that is another one than you stopped.
    if (queued < waited) setStopping(false);
  }
  useEffect(() => {
    if (!stopping) return;
    const timer = setTimeout(() => setStopping(false), STOP_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [stopping]);
  const stop = async (): Promise<void> => {
    setStopping(true);
    if (!(await onStop())) setStopping(false);
  };
  return (
    <IconButton
      icon="stop"
      variant="secondary"
      label={stopping ? 'Stopping…' : 'Stop'}
      title="End its turn (Esc)"
      disabled={off || stopping}
      onClick={() => void stop()}
    />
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

/** Below this its foot is two lines (chat-composer.css, `data-narrow`): all of it in one doesn't fit. */
const NARROW_PX = 600;
/** And below this the ring goes without its words. */
const VERY_NARROW_PX = 300;

/** By its own width, not the window's: beside the side pane it is as narrow as on a phone. */
function useNarrow(card: RefObject<HTMLDivElement | null>): void {
  useLayoutEffect(() => {
    const el = card.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = (): void => {
      const width = el.clientWidth;
      if (!width) return;
      if (width < NARROW_PX) el.dataset.narrow = width < VERY_NARROW_PX ? 'very' : '';
      else delete el.dataset.narrow;
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    return () => resized.disconnect();
  }, [card]);
}

/** What makes it taller than its text, for the cards that float in the window's corner (chat-composer.css). */
function useClearCorner(shown: boolean, pictures: boolean, hearing: boolean): void {
  useLayoutEffect(() => {
    if (!shown) return;
    const { dataset } = document.body;
    dataset.chatBox = [pictures && 'pictures', hearing && 'hearing'].filter(Boolean).join(' ');
    return () => void delete dataset.chatBox;
  }, [shown, pictures, hearing]);
}

// ---- Your last messages ----

/**
 * ↑ in a box without text: your last message, to be written again, and the one before with each ↑ after it; ↓ goes back. As soon
 * as you change it, or move in it, the arrows are the text's again. One that still waits for its turn is taken back for it, as
 * a terminal does: else you would send it twice. `recall`: whether the key was used; `recalled`: the text is one of them, as it was.
 */
function useRecall(
  box: RefObject<HTMLTextAreaElement | null>,
  text: string,
  now: () => ChatDraft,
  type: (from: number, to: number, words: string) => void,
) {
  const { store } = useChatPage();
  const last = useRef<{ words: string; ago: number } | null>(null);
  useEffect(() => {
    // Changed or sent: the same words again would be typed by you.
    if (last.current?.words !== now().text) last.current = null;
  }, [text, now]);
  const recall = (step: 1 | -1, takeBack: (id: string) => Promise<Told>, say: (why: string | null) => void): boolean => {
    const written = now().text;
    const atEnd = !!box.current && caretOf(box.current) === written.length;
    const from = written && atEnd && last.current?.words === written ? last.current.ago : 0;
    if (!from && (written || step < 0)) return false;
    const { items, pending, hasOlder, loadOlder } = store.view();
    const newest = pending.at(-1);
    if (!from && newest?.as === 'waits') {
      say(null);
      void takeBack(newest.id).then((told) => {
        if (told.ok) return;
        // Its agent took it meanwhile: a copy of it, as of any other. One that still waits there would be sent twice.
        const waits = store.view().pending.some((m) => m.id === newest.id && m.as === 'waits');
        if (waits) say(told.error);
        else if (!now().text) type(0, 0, withoutMark(newest.text));
      });
      return true;
    }
    const all = yourWords(items, pending);
    const ago = from + step;
    const words = ago ? all.at(-ago) : '';
    if (words !== undefined) {
      last.current = { words, ago };
      type(0, written.length, words);
    } else if (hasOlder) loadOlder();
    return true;
  };
  return { recall, recalled: !!text && last.current?.words === text };
}

// ---- The draft ----

/** The draft is written this often at most while you type. */
const KEEP_EVERY_MS = 300;

function useDraft(sessionId: string) {
  const [draft, setDraft] = useState(() => draftOf(sessionId));
  const [said, say] = useState<string | null>(null);
  const latest = useRef(draft);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const now = useCallback(() => latest.current, []);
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
    onScreen.set(sessionId, { now, put });
    return () => {
      onScreen.delete(sessionId);
      clearTimeout(timer.current);
      timer.current = undefined;
      keepDraft(sessionId, latest.current);
    };
  }, [sessionId, now, put]);
  return { draft, now, said, put, say };
}
