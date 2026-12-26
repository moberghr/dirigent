import { useMemo } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { blockName } from '../state/chat.js';

interface Props {
  source: string;
  /** Wrap the rendered HTML in a `<div>` instead of `<span>` and skip
   *  `breaks: true`. Use for full-document previews (.md files) where
   *  block-level elements inside a span would be invalid HTML and single
   *  newlines should NOT become `<br>`. Default `false` keeps the
   *  comment-body behaviour. */
  block?: boolean;
  /** Text an agent wrote, shown as it writes it (a session's Chat): only text and its shape (`plainPurify`). */
  plain?: boolean;
  className?: string;
}

/**
 * Our own DOMPurify, so its hook doesn't reach anyone else's sanitize. Every
 * link in rendered markdown (a URL in a comment, a PR description, a .md
 * preview) opens in a new tab, which the desktop app hands to the user's
 * browser: followed in place it replaced the dashboard, and in the app there
 * was no way back. An in-page `#anchor` stays.
 */
let ownPurify: ReturnType<typeof DOMPurify> | null = null;
/**
 * Made when first used, not when this file is loaded: `window` isn't there for a test (or anything) that only
 * imports a component which imports this one, and a whole test file failed on that import (the 2.12.1 release's tests).
 */
function purify(): ReturnType<typeof DOMPurify> {
  if (ownPurify) return ownPurify;
  ownPurify = DOMPurify(window);
  ownPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName !== 'A') return;
    const href = node.getAttribute('href');
    if (!href || href.startsWith('#')) return;
    opensOutside(node);
  });
  return ownPurify;
}

function opensOutside(link: Element): void {
  link.setAttribute('target', '_blank');
  link.setAttribute('rel', 'noopener noreferrer');
}

/**
 * What `plain` text may hold: what Markdown itself makes, and HTML that only shapes text. A list of what may be there and
 * not of what may not, so a picture, a style, a form control, a frame or an svg needs no entry of its own. No `class` or
 * `id` either: with one of ours, a text could cover the page with a dialog of its own.
 */
const PLAIN = {
  ALLOWED_TAGS: (
    'p br hr h1 h2 h3 h4 h5 h6 blockquote pre code ul ol li dl dt dd div span a details summary ' +
    'table caption thead tbody tfoot tr th td strong b em i u s del ins mark small sub sup kbd samp var q cite abbr'
  ).split(' '),
  ALLOWED_ATTR: ['href', 'title', 'start', 'align', 'colspan', 'rowspan'],
  ALLOW_ARIA_ATTR: false,
  ALLOW_DATA_ATTR: false,
};

/** An address outside the dashboard. A relative one, `#…` or a file's path would lead to a page of the dashboard's own server. */
const leadsOutside = (href: string): boolean => /^(https?:\/\/|mailto:)/i.test(href.trim());

let agentPurify: ReturnType<typeof DOMPurify> | null = null;
/**
 * The sanitizer of `plain` text. Nothing in it is fetched by being shown: an agent writes down what it read, and a picture's
 * address can carry what it knows to whoever serves it. So a picture becomes a link with its words, which only a click
 * follows; a link that doesn't lead outside is text.
 */
function plainPurify(): ReturnType<typeof DOMPurify> {
  if (agentPurify) return agentPurify;
  agentPurify = DOMPurify(window);
  agentPurify.addHook('uponSanitizeElement', (node, { tagName }) => {
    // Neither is on the list, so it is dropped after this. What stands in for it goes behind it, where the sanitizer still
    // comes past; before it, nothing would check it.
    const el = node as Element;
    if (tagName === 'img') el.after(pictureInWords(el));
    // A task list's box, as marked makes it.
    else if (tagName === 'input' && el.getAttribute('type') === 'checkbox') el.after(el.hasAttribute('checked') ? '☑' : '☐');
  });
  agentPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName !== 'A') return;
    if (leadsOutside(node.getAttribute('href') ?? '')) opensOutside(node);
    else node.removeAttribute('href');
  });
  return agentPurify;
}

/** A link to the picture with its alt text; only the words where it stands in a link already, or its address leads nowhere outside. */
function pictureInWords(img: Element): Node | string {
  const src = img.getAttribute('src') ?? '';
  const words = img.getAttribute('alt')?.trim() || (/^\s*data:/i.test(src) ? '' : src) || 'picture';
  if (!leadsOutside(src) || img.closest('a')) return words;
  const link = img.ownerDocument.createElement('a');
  link.setAttribute('href', src);
  link.textContent = words;
  return link;
}

/** Markdown → sanitized HTML whose links open outside the page. */
export function markdownToHtml(source: string, block = false, plain = false): string {
  const raw = marked.parse(source, { breaks: !block, gfm: true, async: false });
  return plain ? plainPurify().sanitize(String(raw), PLAIN) : purify().sanitize(String(raw), { USE_PROFILES: { html: true } });
}

/** A character written as its number or name: `&#8238;`, `&rlm;`. Outside code the character itself is shown, or obeyed. */
const REFERENCE = /&(#\d+|#x[\da-f]+|\w+);/i;

/** A letter or a digit you see: some that count as letters are drawn as nothing (U+3164). */
const READABLE = /(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}]/u;

/**
 * Some of a `plain` text can't be read once it is Markdown: HTML (a comment), a link's definition, its title, an address that
 * leads nowhere or whose words have nothing `READABLE`, what a code block's head doesn't say of what stands behind its fence
 * (`blockName`), a table's cell past its last column, a character that is written as a `REFERENCE`. For what you allow by
 * reading it.
 */
export function leavesOut(source: string): boolean {
  const tokens = marked.lexer(source, { gfm: true });
  let some = Object.keys(tokens.links).length > 0;
  void marked.walkTokens(tokens, (t) => {
    if (t.type === 'html') some = true;
    // Its `raw`: in its `text`, marked has some of them read already. One with tokens of its own holds code too.
    else if (t.type === 'text') some ||= !t.tokens && REFERENCE.test(t.raw);
    else if (t.type === 'code') some ||= !!t.lang && blockName(t.lang) !== t.lang;
    else if (t.type === 'link' || t.type === 'image') {
      // A picture without words is shown as its address (`pictureInWords`).
      const words = t.type === 'link' || !!t.text.trim();
      some ||= !!t.title || !leadsOutside(t.href) || (words && !READABLE.test(t.text));
    } else if (t.type === 'table') some ||= t.raw.split('\n').some((row: string) => cellsIn(row) > t.header.length);
  });
  return some;
}

const cellsIn = (row: string): number =>
  row
    .trim()
    .replace(/\\[\\|]/g, '') // a bar that is written, but not one after a backslash that is
    .replace(/^\||\|$/g, '')
    .split('|').length;

/**
 * Renders a markdown string as sanitized HTML. Used for comment bodies and
 * (with `block`) for the `.md` rendered preview in the diff view. GFM
 * enabled; output is sanitized with DOMPurify so even claude-authored
 * content can't smuggle scripts.
 */
export function Markdown({ source, block, plain, className }: Props) {
  const html = useMemo(() => {
    try {
      return markdownToHtml(source, block, plain);
    } catch {
      return null;
    }
  }, [source, block, plain]);
  if (html === null) {
    return block ? <div className={className}>{source}</div> : <span className={className}>{source}</span>;
  }
  if (block) {
    return <div className={className} dangerouslySetInnerHTML={{ __html: html }} />;
  }
  return <span className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}
