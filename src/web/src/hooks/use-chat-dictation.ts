import { useCallback, useEffect, useRef, useState } from 'react';
import { DICTATION_LANG, SILENCE_MS } from '../components/Terminal/DictationBox.js';
import { dictationMarkerOn } from '../state/appearance.js';
import { withoutMark } from '../state/chat-composer.js';
import { appendPhrase, applyPhrase, DICTATED_MARKER, interimTail, isDictationShortcut, osDictationHint } from '../state/dictation.js';
import { DESTINATIONS, firstNotice, webSpeechEngine, type DictationEngine } from '../state/dictation-engine.js';
import { modalOpen } from '../state/modal-open.js';
import { platformOf } from '../state/terminal-links.js';

/** Said under the box: not that something is wrong with a message, only what became of something. `back`: undoes it. */
export interface Note {
  text: string;
  back?: () => void;
}

interface Box {
  sessionId: string;
  /** Something can be written in it, and you see it. */
  open: boolean;
  /** Its text now, also between two renders. */
  now: () => string;
  write: (text: string) => void;
  send: () => void;
  tell: (note: Note | null) => void;
}

export interface ChatDictation {
  mic: 'off' | 'starting' | 'listening';
  /** The phrase it is hearing, not in the text yet. */
  hearing: string;
  /** Who recognizes it. `first`: you weren't told so before, in this browser. */
  where: { label: string; first: string | null } | null;
  toggle: () => void;
  /** The mic off. What it was still hearing is in the text. */
  settle: () => void;
}

/** One time the mic is on. */
interface Listening {
  /** The text without what was said: what "cancel" leaves. `marked`: some of that was said too, before. */
  before: string;
  marked: boolean;
  /** As the last phrase left it. */
  wrote: string;
  hearing: string;
  /** It has heard something: an error from then on isn't that it can't be done here. */
  heard: boolean;
  silence?: ReturnType<typeof setTimeout>;
}

/**
 * Dictation into the message box, by the rules of the terminal's (DictationBox.tsx): what you say goes at the end of the
 * text, `send it`, `new line` and `cancel` at the end of a phrase are done, and writing, a hidden page or a minute of silence
 * turns the mic off. Here the text is the message's own, so what was in it before is never taken out.
 */
export function useChatDictation(given: Box): ChatDictation {
  const { sessionId, open } = given;
  const [mic, setMic] = useState<ChatDictation['mic']>('off');
  const [hearing, setHearing] = useState('');
  const [where, setWhere] = useState<ChatDictation['where']>(null);
  const engine = useRef<DictationEngine>(undefined);
  const live = useRef<Listening | null>(null);
  const box = useRef(given);
  box.current = given;

  /** The mic off. Returned: what it was hearing; null: it was off already. */
  const off = useCallback((): Listening | null => {
    const was = live.current;
    live.current = null;
    if (!was) return null;
    clearTimeout(was.silence);
    engine.current?.stop();
    setMic('off');
    setHearing('');
    return was;
  }, []);
  const settle = useCallback(() => {
    const was = off();
    const { now, write } = box.current;
    const tail = interimTail(now(), was?.hearing ?? '');
    if (!tail) return;
    spoken.add(sessionId);
    write(now() + tail);
  }, [off, sessionId]);

  const listen = async (): Promise<void> => {
    const speech = (engine.current ??= webSpeechEngine());
    const { tell, now } = box.current;
    if (!speech.available()) return tell({ text: cantHere("This browser can't turn speech into text.") });
    tell(null);
    const mine: Listening = { before: now(), marked: spoken.has(sessionId), wrote: now(), hearing: '', heard: false };
    live.current = mine;
    setMic('starting');
    const to = await speech.destination(DICTATION_LANG).catch(() => DESTINATIONS.apple);
    if (live.current !== mine) return;
    setWhere({ label: to.label, first: firstNotice(to) });

    const stillThere = (): void => {
      clearTimeout(mine.silence);
      mine.silence = setTimeout(() => {
        settle();
        box.current.tell({ text: 'Stopped listening after a minute of silence.' });
      }, SILENCE_MS);
    };
    const ifMine =
      <Args extends unknown[]>(does: (...args: Args) => void) =>
      (...args: Args): void => {
        if (live.current === mine) does(...args);
      };
    stillThere();
    speech.start(DICTATION_LANG, {
      onStart: ifMine(() => setMic('listening')),
      onInterim: ifMine((words: string) => {
        mine.hearing = words;
        setHearing(words);
        if (!words) return;
        mine.heard = true;
        stillThere();
      }),
      onFinal: ifMine((phrase: string) => {
        stillThere();
        mine.heard = true;
        mine.hearing = '';
        setHearing('');
        setMic('listening');
        const text = box.current.now();
        // Something else wrote in it, a message that came back for one: that isn't what was said.
        if (text !== mine.wrote) Object.assign(mine, { before: text, marked: spoken.has(sessionId) });
        const { text: next, command } = applyPhrase(text, phrase);
        if (next.trim() !== text.trim()) spoken.add(sessionId);
        mine.wrote = next;
        if (command === 'cancel') return cancel(mine);
        if (next !== text) box.current.write(next);
        if (command !== 'send') return;
        off();
        box.current.send();
      }),
      onError: ifMine(({ fatal, message }) => {
        if (fatal) settle();
        box.current.tell({ text: fatal && !mine.heard ? cantHere(`${message}.`) : `${message}.` });
      }),
      onEnd: ifMine(settle),
    });
  };
  /** What was said since the mic went on is out, and can be had back: the word may only have ended a sentence. */
  const cancel = ({ before, marked, wrote }: Listening): void => {
    off();
    const { now, write, tell } = box.current;
    write(before);
    if (!marked) forgetSpoken(sessionId);
    const back = (): void => {
      spoken.add(sessionId);
      // A message can have come back into the box since: it stays.
      write(now() === before ? wrote : appendPhrase(now(), wrote.slice(before.length)));
    };
    if (wrote !== before) tell({ text: 'What you said was taken out.', back });
  };
  const toggle = (): void => {
    if (live.current) settle();
    else void listen();
  };
  const toggled = useRef(toggle);
  toggled.current = toggle;

  useEffect(() => {
    if (!open) return;
    const mac = platformOf(navigator.userAgent) === 'mac';
    const onKey = (e: KeyboardEvent): void => {
      if (!isDictationShortcut(e, mac) || modalOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) toggled.current();
    };
    const onHidden = (): void => {
      if (document.visibilityState === 'hidden') settle();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('visibilitychange', onHidden);
      settle();
    };
  }, [open, settle]);

  return { mic, hearing, where, toggle, settle };
}

/** The sessions whose text has something in it that was said. */
const spoken = new Set<string>();
/** Nothing in its box was said: it is empty, or what you said was taken out. */
export const forgetSpoken = (sessionId: string): void => void spoken.delete(sessionId);

/** The text as it is sent: said to be dictated, if some of it was (the setting `dictation.marker`). A command stays one. */
export function asSpoken(sessionId: string, text: string): string {
  const marked = spoken.delete(sessionId) && dictationMarkerOn() && !!text.trim() && !/^\//.test(text) && !text.startsWith(DICTATED_MARKER);
  return marked ? DICTATED_MARKER + text : text;
}

/** A message that comes back into the box, in your words: a dictated one is marked again as it is sent. */
export function fromSpoken(sessionId: string, text: string): string {
  const words = withoutMark(text);
  if (words !== text) spoken.add(sessionId);
  return words;
}

/** Why it can't be done here, and what the system has for it. */
const cantHere = (why: string): string => [why, osDictationHint(platformOf(navigator.userAgent))].filter(Boolean).join(' ');
