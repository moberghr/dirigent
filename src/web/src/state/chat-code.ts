import hljs from 'highlight.js/lib/core';
import { marked } from 'marked';
import { findPathRefs } from '../../../core/worktree/terminal-path-refs.js';
import { highlightBlock } from '../utils/highlight.js';
import { languageForPath } from '../utils/language.js';

/** PURE — code in a conversation: its language, its colours, and the file names among the words. */

/** Names agents write for a language that highlight.js knows by another. */
const OTHER_NAMES = new Map([
  ['shell', 'bash'],
  ['console', 'bash'],
  ['shellsession', 'bash'],
  ['jsonc', 'json'],
  ['json5', 'json'],
  ['vue', 'xml'],
]);

/** A text for sure: by an ending like `.constructor`, the list of endings gives what every object has. */
const known = (name: unknown): string | null => (typeof name === 'string' && hljs.getLanguage(name) ? name : null);

/** The language of a file, by its name. */
export const languageOf = (path: string): string | null => known(languageForPath(path.replace(/\\/g, '/')));

/** What highlight.js calls the language written behind a fence (`ts`, `Python`, `csproj`); null: it knows none of that name. */
export function languageNamed(name: string): string | null {
  const its = OTHER_NAMES.get(name.toLowerCase()) ?? name.toLowerCase();
  return known(its) ?? languageOf(`x.${its}`);
}

/** Longer than this it stays in one colour: colouring it would hold the page. */
const MOST_CHARS = 60_000;

/** As highlight.js writes it. */
const escaped = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

/** Each line of a diff in the colour of its sign. */
const DIFFS = ['diff', 'patch'];
const diffLine = (line: string): string => {
  const is = /^\+(?!\+\+ )/.test(line) ? 'addition' : /^-(?!-- )/.test(line) ? 'deletion' : '';
  return is ? `<span class="hljs-${is}">${escaped(line)}</span>` : escaped(line);
};

/**
 * The lines of a text as HTML that only colours them; null: it isn't coloured. Whoever wrote the text, that HTML has `<span>`s and
 * exactly that text: else it isn't given out.
 */
export function colouredLines(lines: string[], lang: string | null): string[] | null {
  if (!lang || lines.reduce((n, l) => n + l.length + 1, 0) > MOST_CHARS) return null;
  const isDiff = DIFFS.includes(lang.toLowerCase());
  const its = isDiff ? null : languageNamed(lang);
  if (!its && !isDiff) return null;
  const html = its ? highlightBlock(lines, its).map((h, i) => h ?? escaped(lines[i])) : lines.map(diffLine);
  return html.every((h, i) => h.replace(/<span class="[\w -]*">|<\/span>/g, '') === escaped(lines[i])) ? html : null;
}

/** The last ones, so that a text that was just written has its colours at once when it is drawn again as a message. */
const recent = new Map<string, string | null>();
const MOST_RECENT = 60;
const RECENT_CHARS = 10_000;

const nameOf = (text: string, lang: string | null): string => `${lang ?? ''}\n${text}`;
/** What `colouredCode` said of it lately; undefined: it would have to be coloured now. */
export const colouredLately = (text: string, lang: string | null): string | null | undefined => recent.get(nameOf(text, lang));

export function colouredCode(text: string, lang: string | null): string | null {
  const known = colouredLately(text, lang);
  if (known !== undefined) return known;
  const html = colouredLines(text.split('\n'), lang)?.join('\n') ?? null;
  if (text.length > RECENT_CHARS) return html;
  recent.set(nameOf(text, lang), html);
  if (recent.size > MOST_RECENT) recent.delete(recent.keys().next().value!);
  return html;
}

/** A block of code of a Markdown text. */
export interface CodeBlock {
  text: string;
  /** As it was written behind the fence; '': nothing was. */
  lang: string;
}

/** The blocks of code of a Markdown text, in their order. For their languages: `plain` Markdown has none. */
export function codeBlocksIn(source: string): CodeBlock[] {
  // Asked for each text as it is written: read once more only when a block says its language.
  if (!/(`{3}|~{3})[ \t]*[\w.#+-]/.test(source)) return [];
  const blocks: CodeBlock[] = [];
  void marked.walkTokens(marked.lexer(source, { gfm: true }), (t) => {
    if (t.type === 'code')
      blocks.push({ text: t.text as string, lang: /^[\w.#+-]{1,24}(?=\s|$)/.exec((t.lang as string | undefined) ?? '')?.[0] ?? '' });
  });
  return blocks;
}

/** The path that all of these words are (`src/a.ts`, `src/a.ts:12`), as the server is asked about it; null: they are something else. */
export function pathIn(words: string): string | null {
  // `a.ts:10-20` and `a.ts#L10-L20`: from its first line on.
  const text = words.trim().replace(/(?::|#L)(\d+)(?:[-–]L?\d+)?$/, ':$1');
  const [ref] = findPathRefs(text);
  return ref?.start === 0 && ref.end === text.length ? ref.raw : null;
}
