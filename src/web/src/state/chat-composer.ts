import type { ChatAbout, ChatCommand } from '../../../core/chat/chat-live.js';
import type { ChatItem } from '../../../core/chat/chat-view.js';
import { panelOf, type ChatPanelName } from './chat-panels.js';
import { DICTATED_MARKER } from './dictation.js';

/**
 * PURE — what is in a Chat's message box: the start of a `/` command, one that needs a terminal, a file that is being named with
 * `@`, or a message. And what its keys bring: your last messages, the next permission mode.
 */

// ---- `/` commands ----

/** The menus that open here as a panel, by what they are for: an agent without a terminal names few of them itself. */
const PANELS: Record<ChatPanelName, string> = {
  model: 'Pick its model',
  effort: 'Pick how hard it thinks',
  context: 'Show what fills its context',
  usage: 'Show how much of your limits is used',
  permissions: 'Show what it may do without asking',
  mcp: 'Show its MCP servers',
  resume: 'Go on in another conversation',
  rewind: 'Put files back as they were before a message',
  config: 'Show its settings',
  theme: 'Pick how this page looks',
  login: 'Sign in',
};
const MENU_COMMANDS: readonly ChatCommand[] = Object.entries(PANELS).map(([name, description]) => ({ name, description }));

const namesOf = ({ name, aliases = [] }: ChatCommand): string[] => [name, ...aliases].map((n) => n.toLowerCase());

/** All that can be typed after a `/`: what its agent names, and the menus it doesn't. By name. */
export function allCommands(commands: readonly ChatCommand[]): ChatCommand[] {
  const named = new Set(commands.flatMap(namesOf));
  return [...commands, ...MENU_COMMANDS.filter((c) => !named.has(c.name))].sort((a, b) => a.name.localeCompare(b.name));
}

/** The start of a `/` command, and nothing after it: what was typed of its name; null: it isn't one. */
export const commandBegun = (text: string): string | null => /^\/([^\s/]*)$/.exec(text)?.[1] ?? null;

/**
 * The commands for what is typed (`commandBegun`). Best first: a name that starts with it (the whole name before a longer
 * one), an alias that does, one that contains it. [] when there is nothing to suggest.
 */
export function suggestCommands(text: string, commands: readonly ChatCommand[]): ChatCommand[] {
  const typed = commandBegun(text)?.toLowerCase();
  if (typed === undefined) return [];
  const rank = ({ name, aliases = [] }: ChatCommand): number => {
    const lower = name.toLowerCase();
    if (lower === typed) return 0;
    if (lower.startsWith(typed)) return 1;
    if (aliases.some((a) => a.toLowerCase().startsWith(typed))) return 2;
    return lower.includes(typed) ? 3 : 4;
  };
  return commands
    .map((command) => ({ command, rank: rank(command) }))
    .filter((c) => c.rank < 4)
    .sort((a, b) => a.rank - b.rank)
    .map((c) => c.command);
}

/** Commands that are only a menu: they never work without a terminal. */
const MENUS = ['permissions', 'login', 'resume', 'theme'];

/** The name of the `/` command a text is; undefined: it isn't one, as a path such as /etc/hosts isn't. */
const commandIn = (text: string): string | undefined => /^\/(\p{L}[\p{L}\p{N}_:.-]*)(?:\s|$)/u.exec(text)?.[1];

/**
 * The name of a `/` command that isn't among those that work without a terminal, or `!` for a shell command, which never does;
 * null: not a command, known, or nothing is known yet: then only one that is a menu is named. One that opens a panel here never
 * comes to this (chat-panels.ts, `panelOf`).
 */
export function needsTerminal(text: string, about: ChatAbout | null): string | null {
  if (/^!\s*\S/.test(text)) return '!';
  const name = commandIn(text);
  if (!name) return null;
  const typed = name.toLowerCase();
  // An agent that named no command at all didn't say what it can do.
  if (!about?.commands.length) return MENUS.includes(typed) ? name : null;
  return about.commands.some((c) => namesOf(c).includes(typed)) ? null : name;
}

/** Taken from the list, it opens its panel at once: there is nothing to add to it. `own`: as for `panelOf`. */
export const panelOfCommand = ({ name }: ChatCommand, own?: readonly ChatCommand[]) => panelOf(`/${name}`, own);

// ---- `@` files ----

/** The file that is being named where the caret is: `start` at its `@`, `end` after what there is of it. */
export interface Mention {
  start: number;
  end: number;
  query: string;
}

/** As far back as its `@` is looked for: at every key, so not through all of a long text. */
const LONGEST_MENTION = 400;

/** `@` at the start of a word, and the path after it: up to a space, or in quotes. Null: none is being written there. */
export function mentionAt(text: string, caret: number): Mention | null {
  const from = Math.max(0, caret - LONGEST_MENTION);
  const typed = /(?<!\S)@(?:"([^"\x00-\x1f]*)|([^\s"@]*))$/.exec(text.slice(from, caret));
  if (!typed) return null;
  const start = from + typed.index;
  // The slice may have begun in the middle of a word.
  if (start > 0 && /\S/.test(text[start - 1])) return null;
  const after = text.slice(caret, caret + LONGEST_MENTION);
  const quoted = typed[1] !== undefined;
  const rest = (quoted ? /^[^"\x00-\x1f]*"/ : /^[^\s"@]*/).exec(after)?.[0].length ?? 0;
  return { start, end: caret + rest, query: typed[1] ?? typed[2] };
}

export const isFolder = (path: string): boolean => path.endsWith('/');

/**
 * What stands in the text for a path that was picked. A folder has no space after it, so its files are suggested next: its
 * quotes, if it needs them, stay open for them.
 */
export function mentionOf(path: string): string {
  const quoted = /\s/.test(path);
  if (isFolder(path)) return quoted ? `@"${path}` : `@${path}`;
  return quoted ? `@"${path}" ` : `@${path} `;
}

/** A path as it is shown and typed. An agent on Windows says its folders `src\`, and its files `src/a.ts`. */
export const slashed = (path: string): string => (path.endsWith('\\') ? path.replaceAll('\\', '/') : path);

/** The files of a session and their folders, ready to be looked through: the shortest path first. */
export interface FileList {
  paths: readonly string[];
  lower: readonly string[];
}

export function fileList(files: readonly string[]): FileList {
  const folders = new Set<string>();
  for (const file of files) {
    for (let at = file.lastIndexOf('/'); at > 0; at = file.lastIndexOf('/', at - 1)) {
      const folder = file.slice(0, at + 1);
      if (folders.has(folder)) break;
      folders.add(folder);
    }
  }
  const paths = [...folders, ...files].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  return { paths, lower: paths.map((p) => p.toLowerCase()) };
}

/**
 * Those that match what is typed after the `@`. Nothing yet, or a folder: what is in it, folders first. Else best first: a
 * name that starts with it, a name that has it, a path that has it, one that has its letters in that order.
 */
export function findFiles({ paths, lower }: FileList, query: string, limit: number): string[] {
  const typed = query.toLowerCase().replaceAll('\\', '/');
  if (!typed || isFolder(typed)) {
    const inside = paths.filter((p, i) => {
      const rest = lower[i].slice(typed.length);
      return lower[i].startsWith(typed) && rest && !rest.slice(0, -1).includes('/');
    });
    if (inside.length) return inside.sort((a, b) => Number(isFolder(b)) - Number(isFolder(a)) || a.localeCompare(b)).slice(0, limit);
  }
  const ranks: string[][] = [[], [], [], []];
  for (let i = 0; i < paths.length && ranks[0].length < limit; i++) {
    const path = lower[i];
    const name = path.lastIndexOf('/', path.length - 2) + 1;
    const at = path.lastIndexOf(typed);
    const rank = at < 0 ? (hasLetters(path, typed) ? 3 : 4) : path.startsWith(typed, name) ? 0 : at >= name ? 1 : 2;
    if (rank < 4 && ranks[rank].length < limit) ranks[rank].push(paths[i]);
  }
  return ranks.flat().slice(0, limit);
}

/** `letters` stand in `text` in that order, with anything between them. */
export function hasLetters(text: string, letters: string): boolean {
  let at = -1;
  for (const letter of letters) {
    at = text.indexOf(letter, at + 1);
    if (at < 0) return false;
  }
  return true;
}

// ---- Your last messages ----

/** A message in your words: without what is said to its agent of a dictated one. */
export const withoutMark = (text: string): string => (text.startsWith(DICTATED_MARKER) ? text.slice(DICTATED_MARKER.length) : text);

/**
 * What you wrote here, oldest first, to be written again: each once if you said it several times in a row. Not a `!` command,
 * which only a terminal has.
 */
export function yourWords(items: readonly ChatItem[], pending: readonly { text: string }[]): string[] {
  const texts = items.flatMap((i) => (i.kind === 'you' || (i.kind === 'command' && !i.text.startsWith('!')) ? [i.text] : []));
  return [...texts, ...pending.map((m) => m.text)]
    .map(withoutMark)
    .filter((t) => t.trim())
    .filter((t, i, all) => t !== all[i - 1]);
}

// ---- The permission mode ----

/** The one after it, and after the last the first. Null: there is no other. */
export function modeAfter(modes: readonly string[], mode: string | null): string | null {
  const next = modes[(modes.indexOf(mode ?? '') + 1) % modes.length];
  return next === undefined || next === mode ? null : next;
}
