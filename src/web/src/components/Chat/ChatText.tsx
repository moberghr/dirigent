import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { useConversation } from '../../hooks/use-conversation.js';
import { whenNear } from '../../hooks/use-near.js';
import { codeBlocksIn, colouredCode, colouredLately } from '../../state/chat-code.js';
import { whenSaid } from '../../state/chat-items.js';
import { styleTables, writeRich } from '../../state/rich-copy.js';
import { buttonClass, IconButton } from '../../ui/index.js';
import { Markdown, markdownToHtml } from '../Markdown.js';
import { linkFiles, openLinked } from './ChatFile.js';

/**
 * An agent's text: `plain` Markdown, whose code gets a head with its language and Copy, and its colours. All of that is put into
 * the sanitized HTML's own elements, which React leaves alone, and none of it is taken from the text but as text.
 */

/** How long a Copy button says what became of it. */
const SAID_MS = 1500;
/** Of a text that is being written, code this long is coloured each time it is drawn; more of it once it is a message. */
const LIVE_CHARS = 4000;

export function AgentText({ text, time }: { text: string; time?: string }) {
  const { sessionId, files, openFile } = useConversation();
  const box = useCodeBlocks(text);
  // Drawn for its text alone, not when the page around it changes.
  const words = useMemo(() => <Markdown source={text} block plain />, [text]);
  useEffect(() => {
    const el = box.current;
    if (!el || !files) return;
    return whenNear(el, () => void linkFiles(el, files, sessionId));
  }, [box, text, files, sessionId]);
  return (
    <div className="wd-chat-said">
      <div
        className="wd-chat-text"
        ref={box}
        onClick={(e) => {
          copyCode(e);
          openLinked(e, files, openFile);
        }}
      >
        {words}
      </div>
      <div className="wd-chat-tools">
        <CopyText label="Copy this message" text={text} html={() => styleTables(markdownToHtml(text, true, true))} />
        <When time={time} />
      </div>
    </div>
  );
}

/** One that isn't a message of the conversation: what is being written (`live`), a plan. */
export function ItsText({ source, live = false, className = '' }: { source: string; live?: boolean; className?: string }) {
  const box = useCodeBlocks(source, live);
  return (
    <div className={`wd-chat-text ${className}`.trim()} ref={box} aria-live={live ? 'off' : undefined} onClick={copyCode}>
      <Markdown source={source} block plain />
    </div>
  );
}

/** When it was said: seen where you point, its place always kept. */
export function When({ time }: { time?: string }) {
  const at = whenSaid(time);
  return (
    at && (
      <time className="wd-chat-when" dateTime={time} title={at.whole}>
        {at.clock}
      </time>
    )
  );
}

// ---- Its code ----

/** Before it is painted, so nothing moves: heads and Copy. Its colours when it comes near, which moves nothing. */
function useCodeBlocks(source: string, live = false): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (box.current) dressBlocks(box.current, source, live);
  }, [source, live]);
  useEffect(() => {
    const el = box.current;
    if (!el || live || !el.querySelector('.wd-chat-code')) return;
    return whenNear(el, () => el.querySelectorAll<HTMLElement>('.wd-chat-code').forEach(colour));
  }, [source, live]);
  return box;
}

function dressBlocks(text: HTMLElement, source: string, live: boolean): void {
  const pres = text.querySelectorAll('pre');
  if (!pres.length) return;
  const blocks = codeBlocksIn(source);
  for (const pre of pres) {
    if (pre.parentElement?.classList.contains('wd-chat-code')) continue; // it has its head: the same HTML, drawn again
    const said = withoutLastBreak(pre.textContent ?? '');
    const at = blocks.findIndex((b) => b.text === said);
    const lang = at < 0 ? '' : blocks.splice(at, 1)[0].lang;
    const block = made('div', 'wd-chat-code');
    pre.replaceWith(block);
    if (lang) {
      block.dataset.lang = lang;
      const head = made('div', 'wd-chat-code-head');
      head.append(made('span', 'wd-chat-code-lang', lang));
      block.append(head);
    }
    block.append(pre);
    // While it is written each word brings a new one: there would be nothing to press.
    if (!live) (block.querySelector('.wd-chat-code-head') ?? block).append(copyButton());
    if (live ? said.length <= LIVE_CHARS : colouredLately(pre.textContent ?? '', lang) !== undefined) colour(block);
  }
}

function made(tag: 'div' | 'span', className: string, words = ''): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = words;
  return el;
}

/** Its last line break, which Markdown puts there itself. */
const withoutLastBreak = (code: string): string => code.replace(/\n$/, '');

function colour(block: HTMLElement): void {
  const { lang, coloured } = block.dataset;
  const code = block.querySelector('pre code') ?? block.querySelector('pre');
  const text = code?.textContent;
  if (!lang || coloured || !code || !text) return;
  block.dataset.coloured = 'yes';
  const html = colouredCode(text, lang);
  if (html === null) return;
  code.innerHTML = html;
  // It has to say what it said.
  if (code.textContent !== text) code.textContent = text;
}

// ---- Copying ----

/** A button of the sanitized HTML's own elements; a click on it comes to `copyCode`. */
function copyButton(): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = buttonClass('link', { tone: 'muted', className: 'wd-chat-copy-code' });
  button.textContent = 'Copy';
  const place = made('span', 'wd-chat-copy');
  place.append(button);
  return place;
}

function copyCode(e: MouseEvent): void {
  const button = (e.target as Element).closest('.wd-chat-copy-code');
  const code = button?.closest('.wd-chat-code')?.querySelector('pre');
  if (!button || !code) return;
  // Without its last line break: with it, a command pasted into a terminal runs at once.
  void writeRich({ text: withoutLastBreak(code.textContent ?? ''), html: null })
    .then(
      () => 'Copied',
      () => "Couldn't copy",
    )
    .then((said) => {
      button.textContent = said;
      setTimeout(() => (button.textContent = 'Copy'), SAID_MS);
    });
}

/** A message, as it was written; `html`: as it looks here too (rich-copy.ts), where it is pasted into something that knows both. */
export function CopyText({ label, text, html }: { label: string; text: string; html?: () => string }) {
  const { say } = useConversation();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), SAID_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async (): Promise<void> => {
    try {
      await writeRich({ text, html: html?.() ?? null });
      say(null);
      setCopied(true);
    } catch {
      say("The message couldn't be copied.");
    }
  };
  return <IconButton icon={copied ? 'check' : 'copy'} size="sm" label={copied ? 'Copied' : label} onClick={() => void copy()} />;
}
