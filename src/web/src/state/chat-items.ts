import { diffLines } from 'diff';
import { stripAnsi, type ChatItem } from '../../../core/chat/chat-view.js';
import type { IconName } from '../ui/index.js';
import { asWritten } from './chat.js';
import { withoutMark } from './chat-composer.js';

/**
 * PURE — a conversation's items as they are drawn: how each tool call goes and what it did, in words; which calls fold into one
 * line; where a day begins; and where words are in it.
 */

type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export type Call = Extract<ChatItem, { kind: 'tool' }>;
type Result = NonNullable<Call['result']>;

/** How a tool call goes. `none`: it has no result and nothing runs that could still give one. `background`: it goes on beside the turn. */
export type CallState = 'running' | 'waiting' | 'background' | 'done' | 'failed' | 'denied' | 'stopped' | 'none';

/** One you refused didn't fail: it never ran. */
export const resultState = ({ isError, denied }: Pick<Result, 'isError' | 'denied'>): CallState =>
  denied ? 'denied' : isError ? 'failed' : 'done';

/** `waiting`: the ids of the calls that wait for you. `running`: something runs that may still give it a result. */
export function callState({ id, result, ended }: Call, waiting: readonly string[], running: boolean): CallState {
  if (result?.background) return ended ?? 'background';
  if (result) return resultState(result);
  if (id && waiting.includes(id)) return 'waiting';
  return running ? 'running' : 'none';
}

/** Where something was last said or thought: the calls before it are over, with a result or without one. -1: nowhere. */
export function lastSaid(items: readonly ChatItem[]): number {
  let i = items.length - 1;
  while (i >= 0 && !['you', 'command', 'text', 'thinking'].includes(items[i].kind)) i--;
  return i;
}

// ---- What a call did, in words ----

const firstLine = (v: unknown): string => (typeof v === 'string' ? v.trim().split('\n')[0].slice(0, 200) : '');
/** The first of these fields that says something. */
const field =
  (...names: string[]) =>
  (input: Obj): string =>
    names.map((n) => firstLine(input[n])).find(Boolean) ?? '';
const nothing = (): string => '';
/** A command by its first line, with a sign where there is more of it. */
const theCommand = ({ command }: Obj): string =>
  firstLine(command) + (typeof command === 'string' && command.trim().includes('\n') ? ' …' : '');
const theFile = field('file_path', 'notebook_path');
/** The tools that are looked for: by their names, a server's without what it is called by, or by words. */
const theTools = ({ query }: Obj): string => {
  const [, names] = /^select:(.*)/.exec(firstLine(query)) ?? [];
  if (names === undefined) return firstLine(query).replace(/^\+/, '');
  return names
    .split(',')
    .map((name) => OF_SERVER.exec(name.trim())?.[2] ?? name.trim())
    .join(', ');
};

interface Does {
  icon: IconName;
  /** While it didn't run, while it runs, and once it did. */
  words: [does: string, doing: string, did: string];
  /** What to. */
  to: (input: Obj) => string;
  /** That is code: a command, a pattern. */
  code?: true;
  /** That is a file. */
  file?: true;
  /** Where, beside it. */
  where?: (input: Obj) => string;
  /** Several of them in a run: "read 4 files". Those with the same words for it are counted together. */
  many: (n: number) => string;
  /** It ran also when it failed: a command that ends with an error. */
  ran?: true;
}

const times = (n: number): string => (n === 1 ? 'once' : `${n} times`);
const READ: Does = { icon: 'file', words: ['Read', 'Reading', 'Read'], to: theFile, file: true, many: (n) => `read ${n} files` };
const EDIT: Does = { icon: 'pencil', words: ['Edit', 'Editing', 'Edited'], to: theFile, file: true, many: (n) => `edited ${n} files` };
const WRITE: Does = { icon: 'pencil', words: ['Write', 'Writing', 'Wrote'], to: theFile, file: true, many: (n) => `wrote ${n} files` };
const RUN: Does = {
  icon: 'terminal',
  words: ['Run', 'Running', 'Ran'],
  to: theCommand,
  code: true,
  many: (n) => `ran ${n} commands`,
  ran: true,
};
const searched = (n: number): string => `searched ${times(n)}`;
const AGENT: Does = {
  icon: 'agent',
  words: ['Ask an agent', 'Asking an agent', 'Asked an agent'],
  to: field('description', 'prompt'),
  many: (n) => `asked ${n} agents`,
};
const LIST: Does = {
  icon: 'list',
  words: ['Update its to-do list', 'Updating its to-do list', 'Updated its to-do list'],
  to: nothing,
  many: () => 'updated its to-do list',
};
const LOOK_AT_LIST: Does = {
  icon: 'list',
  words: ['Look at its to-do list', 'Looking at its to-do list', 'Looked at its to-do list'],
  to: nothing,
  many: () => 'looked at its to-do list',
};
const LOOK_AT_OUTPUT: Does = {
  icon: 'terminal',
  words: ['Look at what a command printed', 'Looking at what a command printed', 'Looked at what a command printed'],
  to: nothing,
  many: (n) => `looked ${times(n)} at what a command printed`,
};
const STOP: Does = {
  icon: 'stop',
  words: ['Stop something in the background', 'Stopping something in the background', 'Stopped something in the background'],
  to: nothing,
  many: (n) => `stopped ${n} things in the background`,
};

/** Tools by the names they have in a conversation. One that isn't here is called by its name. */
const TOOLS: Record<string, Does> = {
  Read: READ,
  Edit: EDIT,
  MultiEdit: EDIT,
  NotebookEdit: EDIT,
  Write: WRITE,
  Bash: RUN,
  PowerShell: RUN,
  Grep: {
    icon: 'search',
    words: ['Search for', 'Searching for', 'Searched for'],
    to: field('pattern'),
    code: true,
    where: field('path', 'glob'),
    many: searched,
  },
  Glob: {
    icon: 'search',
    words: ['Look for files', 'Looking for files', 'Looked for files'],
    to: field('pattern'),
    code: true,
    where: field('path'),
    many: searched,
  },
  LS: { icon: 'folder', words: ['List', 'Listing', 'Listed'], to: field('path'), file: true, many: (n) => `listed ${n} folders` },
  WebFetch: { icon: 'globe', words: ['Read', 'Reading', 'Read'], to: field('url'), many: (n) => `read ${n} web pages` },
  WebSearch: {
    icon: 'globe',
    words: ['Search the web for', 'Searching the web for', 'Searched the web for'],
    to: field('query'),
    many: (n) => `searched the web ${times(n)}`,
  },
  Agent: AGENT,
  Task: AGENT,
  Workflow: {
    icon: 'workflow',
    words: ['Run a workflow', 'Running a workflow', 'Ran a workflow'],
    to: field('name', 'description'),
    many: (n) => `ran ${n} workflows`,
  },
  Skill: {
    icon: 'bookmark',
    words: ['Use the skill', 'Using the skill', 'Used the skill'],
    to: field('skill', 'command'),
    code: true,
    many: (n) => `used ${n} skills`,
  },
  ToolSearch: {
    icon: 'search',
    words: ['Look for tools', 'Looking for tools', 'Looked for tools'],
    to: theTools,
    many: () => 'looked for tools',
  },
  TodoWrite: LIST,
  TaskCreate: LIST,
  TaskUpdate: LIST,
  TaskGet: LOOK_AT_LIST,
  TaskList: LOOK_AT_LIST,
  BashOutput: LOOK_AT_OUTPUT,
  TaskOutput: LOOK_AT_OUTPUT,
  KillShell: STOP,
  TaskStop: STOP,
  EnterPlanMode: {
    icon: 'list',
    words: ['Plan first', 'Beginning to plan', 'Began to plan'],
    to: nothing,
    many: () => 'began to plan',
  },
  ExitPlanMode: {
    icon: 'list',
    words: ['Its plan', 'Its plan', 'Made a plan'],
    to: nothing,
    many: (n) => `made ${n} plans`,
  },
  AskUserQuestion: {
    icon: 'list',
    words: ['Asks you', 'Asking you', 'Asked you'],
    to: ({ questions }) => (Array.isArray(questions) && isObj(questions[0]) ? firstLine(questions[0].question) : ''),
    many: (n) => `asked you ${times(n)}`,
  },
};

const usedOthers = (n: number): string => `used ${n} other tools`;
/** `mcp__linear__create_issue`: the tool of a server. */
export const OF_SERVER = /^mcp__(.+?)__(.+)$/;

function doesOf(name: string): Does {
  if (Object.hasOwn(TOOLS, name)) return TOOLS[name];
  const [, server, tool] = OF_SERVER.exec(name) ?? [];
  if (server) return { icon: 'plug', words: ['Use', 'Using', 'Used'], to: () => tool, code: true, where: () => server, many: usedOthers };
  return { icon: 'plug', words: [name, name, name], to: callAbout, many: usedOthers };
}

/** A call in words: "Edited" `src/a.ts`, "Searched for" `deliver(` in `src`. */
export interface CallWords {
  icon: IconName;
  verb: string;
  /** What to; '' for nothing that can be said. */
  object: string;
  /** It is code. */
  code: boolean;
  /** Where, after "in"; '': it doesn't say. */
  where: string;
  /** The file it is about, as the call was given it. */
  file: string | null;
}

/** `roots`: the session's folders. A path in one of them is said from there. */
export function callWords(name: string, input: unknown, state: CallState, roots: readonly string[] = []): CallWords {
  const { icon, words, to, code, file, where, ran } = doesOf(name);
  const given = isObj(input) ? input : {};
  const object = to(given);
  const did = state === 'done' || state === 'stopped' || (state === 'failed' && ran);
  const place = where?.(given) ?? '';
  return {
    icon,
    verb: words[did ? 2 : state === 'running' || state === 'background' ? 1 : 0],
    object: asWritten(file ? shortPath(object, roots) : object),
    code: !!object && (!!code || !!file),
    where: asWritten(OF_SERVER.test(name) ? place : shortPath(place, roots)),
    file: (file && object) || null,
  };
}

/** What a call is about, in one line: its file (the end of its path, which tells it), its own description, else the first words of its input. */
export function callAbout(input: unknown): string {
  if (!isObj(input)) return '';
  const file = theFile(input);
  return file ? shortPath(file) : field('description', 'command')(input) || (Object.values(input).map(firstLine).find(Boolean) ?? '');
}

const slashed = (path: string): string => path.replace(/\\/g, '/');
/** A drive's paths are the same in any case. */
const samePath = (a: string, b: string): boolean => a === b || (/^[a-z]:/i.test(a) && a.toLowerCase() === b.toLowerCase());

/** A path from the session's folder it is in, with that folder's name where there are several; one elsewhere by its end, which tells it. */
export function shortPath(path: string, roots: readonly string[] = []): string {
  const whole = slashed(path);
  for (const root of roots) {
    const folder = slashed(root).replace(/\/$/, '');
    if (whole[folder.length] !== '/' || !samePath(whole.slice(0, folder.length), folder)) continue;
    return whole.slice(roots.length > 1 ? folder.lastIndexOf('/') + 1 : folder.length + 1);
  }
  const parts = path.split(/[\\/]/);
  return parts.length > 4 ? `…/${parts.slice(-3).join('/')}` : path;
}

// ---- What an edit changed ----

export interface TextEdit {
  before: string;
  after: string;
}

/** The old and new texts of an edit (`old_string`, `new_string`, or several of them in `edits`); null when they aren't all there, or one says more than that. */
export function editsIn({ old_string, new_string, edits }: Obj): TextEdit[] | null {
  if (typeof old_string === 'string' && typeof new_string === 'string') return [{ before: old_string, after: new_string }];
  if (!Array.isArray(edits)) return null;
  const all = edits.flatMap((e: unknown): TextEdit[] => {
    if (!isObj(e) || Object.keys(e).length !== 2) return [];
    return typeof e.old_string === 'string' && typeof e.new_string === 'string' ? [{ before: e.old_string, after: e.new_string }] : [];
  });
  return all.length === edits.length ? all : null;
}

/** Past this many changed lines they aren't lined up any more: the old text, then the new one. */
const MOST_CHANGES = 1000;

export interface Lines {
  is: 'added' | 'removed' | 'same';
  lines: string[];
}

/** An edit by its lines: what goes, what comes, what stays. */
export function linesOf({ before, after }: TextEdit): Lines[] {
  // Without a line break at the end of either, the last line would count as changed as soon as one comes after it.
  const end = before && after && !before.endsWith('\n') && !after.endsWith('\n') ? '\n' : '';
  const parts = diffLines(before + end, after + end, { maxEditLength: MOST_CHANGES }) ?? [
    { value: before, removed: true, added: false },
    { value: after, removed: false, added: true },
  ];
  return parts.map((p) => ({
    is: p.added ? 'added' : p.removed ? 'removed' : 'same',
    lines: p.value.replace(/\n$/, '').split('\n'),
  }));
}

export interface Changes {
  added: number;
  removed: number;
}

/** By the input, which stays the same object as long as the conversation is there. */
const counted = new WeakMap<object, Changes | null>();

/** How many lines a call adds and takes away; null: it changes no file, or its input doesn't tell (`replace_all`: in how many places). */
export function changesOf(name: string, input: unknown): Changes | null {
  const does = doesOf(name);
  if ((does !== EDIT && does !== WRITE) || !isObj(input)) return null;
  let known = counted.get(input);
  if (known === undefined) counted.set(input, (known = countChanges(input)));
  return known;
}

function countChanges(input: Obj): Changes | null {
  if (typeof input.content === 'string') return { added: input.content.replace(/\n$/, '').split('\n').length, removed: 0 };
  const edits = input.replace_all ? null : editsIn(input);
  if (!edits) return null;
  const all = edits.flatMap(linesOf);
  const count = (is: Lines['is']) => all.reduce((n, l) => n + (l.is === is ? l.lines.length : 0), 0);
  return { added: count('added'), removed: count('removed') };
}

// ---- Several calls in one line ----

/** A call that is done, or what was thought between two of them. */
export interface Step {
  item: ChatItem;
  state: CallState | null;
}

/** What is drawn as one: an item, or a run of calls. */
export interface Row {
  /** Its first item's: so a run stays the same one as calls come to it. */
  key: string;
  steps: Step[];
  run: boolean;
  /** Where its last item is among the items. */
  last: number;
  /** The day that begins with it, in words. */
  day?: string;
}

/** What a run never takes in: a plan, a question to you, and what has a conversation of its own to look into. */
const STANDS_ALONE = [AGENT, TOOLS.Workflow, TOOLS.ExitPlanMode, TOOLS.AskUserQuestion];

/** Its line says no more than that it was done. A failed one, one that waits and one that runs do. */
const folds = ({ item, state }: Step): boolean =>
  item.kind === 'tool' && state === 'done' && !item.result?.background && !STANDS_ALONE.includes(doesOf(item.name));

export interface RowsFrom {
  stateOf: (call: Call, at: number) => CallState;
  /** The calls you opened, by their keys: they stay where you read them. */
  kept: ReadonlySet<string>;
  /** Something is being written after the last one: that call is over. Else it stays by itself until the next comes, so the list doesn't get shorter and longer with each. */
  more: boolean;
  now: number;
}

/** The items as they are drawn: two calls or more that are done, one after the other, are one line. */
export function rowsOf(items: readonly ChatItem[], { stateOf, kept, more, now }: RowsFrom): Row[] {
  const rows: Row[] = [];
  let run: Step[] = [];
  let day = '';
  const put = (steps: Step[], last: number): void => {
    const row: Row = { key: steps[0].item.key, steps, run: steps.length > 1, last };
    const { time } = steps[0].item;
    const its = time && Date.parse(time) ? new Date(time).toDateString() : day;
    // The first of all has its line only when that isn't today: else nothing says how old it is.
    if (its !== day && (day || its !== new Date(now).toDateString())) row.day = dayInWords(time!, now);
    day = its;
    rows.push(row);
  };
  /** `next`: where the item is that comes after them. */
  const close = (next: number): void => {
    const first = next - run.length;
    // It ends with a call: what was thought after the last one belongs to what follows.
    const isCall = run.map((s) => s.item.kind === 'tool');
    const together = isCall.filter(Boolean).length > 1 ? isCall.lastIndexOf(true) + 1 : 0;
    if (together) put(run.slice(0, together), first + together - 1);
    run.slice(together).forEach((s, i) => put([s], first + together + i));
    run = [];
  };
  items.forEach((item, i) => {
    const step: Step = { item, state: item.kind === 'tool' ? stateOf(item, i) : null };
    const last = i === items.length - 1 && !more;
    if (!last && !kept.has(item.key) && (folds(step) || (item.kind === 'thinking' && run.length))) return void run.push(step);
    close(i);
    put([step], i);
  });
  close(items.length);
  return rows;
}

/** One thing a run did: "read 4 files", or with a single one of its kind what that was about: "edited" `src/a.ts`. */
export interface Did {
  icon: IconName;
  words: string;
  object: string;
  code: boolean;
  changes: Changes | null;
}

/** What a run did, each kind of it once, in the order it began with them. */
export function runWords(steps: readonly Step[], roots: readonly string[] = []): Did[] {
  const kinds = new Map<string, Array<{ words: CallWords; changes: Changes | null; does: Does }>>();
  for (const { item } of steps) {
    if (item.kind !== 'tool') continue;
    const does = doesOf(item.name);
    const kind = does.many(2);
    const one = { words: callWords(item.name, item.input, 'done', roots), changes: changesOf(item.name, item.input), does };
    kinds.set(kind, [...(kinds.get(kind) ?? []), one]);
  }
  return [...kinds.values()].map((all, i) => {
    const [{ words, does }] = all;
    // A file that is read twice is one file, and a tool used twice one tool.
    const byName = does.file || does.many === usedOthers;
    const n = byName ? new Set(all.map((c) => `${c.words.file ?? c.words.verb} ${c.words.object}`)).size : all.length;
    const known = all.map((c) => c.changes);
    const sum = (of: keyof Changes) => known.reduce((s, c) => s + (c?.[of] ?? 0), 0);
    // Its own name is written as it is.
    const said = n > 1 ? does.many(n) : does.words[0] === does.words[2] && does.many === usedOthers ? words.verb : lower(words.verb);
    return {
      icon: words.icon,
      words: i || said === words.verb ? said : said[0].toUpperCase() + said.slice(1),
      object: n > 1 ? '' : words.object,
      code: words.code,
      changes: known.every((c) => c !== null) ? { added: sum('added'), removed: sum('removed') } : null,
    };
  });
}
const lower = (words: string): string => words[0].toLowerCase() + words.slice(1);

// ---- When ----

const dayStart = (at: Date): number => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
const DAY_MS = 86_400_000;

/** "Today", "Yesterday", "Monday, 21 December"; with its year when that is another one. */
export function dayInWords(time: string, now: number): string {
  const [at, today] = [new Date(time), new Date(now)];
  // Rounded: a day has 23 or 25 hours when the clocks change.
  const ago = Math.round((dayStart(today) - dayStart(at)) / DAY_MS);
  if (ago === 0 || ago === 1) return ago ? 'Yesterday' : 'Today';
  const year = at.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' as const };
  return at.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', ...year });
}

/** One each for all lines: making one takes longer than drawing a line. */
const CLOCK = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' });
const WHOLE = new Intl.DateTimeFormat([], { dateStyle: 'full', timeStyle: 'short' });
/** "14:02", and with its day; null for none. */
export function whenSaid(time: string | undefined): { clock: string; whole: string } | null {
  const at = Date.parse(time ?? '');
  return Number.isNaN(at) ? null : { clock: CLOCK.format(at), whole: WHOLE.format(at) };
}

// ---- Finding ----

/** Without what only shapes it: **bold** is found as you read it. */
const plainly = (words: string): string => words.replace(/[*`]/g, '').toLowerCase();

/** What a call's line may say of how it goes, while the conversation doesn't tell which. */
const EITHER: Partial<Record<CallState, CallState[]>> = { running: ['running', 'none'], background: ['background', 'stopped'] };

/** What of an item is looked in: what was said, thought or printed, and a call's line; not what a call was given or gave. */
function saidIn(item: ChatItem, roots: readonly string[]): string {
  if (item.kind === 'tool') {
    const state = callState(item, [], true);
    const lines = (EITHER[state] ?? [state]).map((is) => {
      const { verb, object, where } = callWords(item.name, item.input, is, roots);
      return [verb, object, where && `in ${where}`].filter(Boolean).join(' ');
    });
    return [...lines, item.name].join('\n');
  }
  if (item.kind === 'you') return withoutMark(item.text);
  return 'text' in item && item.kind !== 'tool-result' ? stripAnsi(item.text) : '';
}

/** The keys of the items that say these words, in their order; [] for none. */
export function itemsWith(items: readonly ChatItem[], words: string, roots: readonly string[] = []): string[] {
  const looked = plainly(words.trim());
  return looked ? items.filter((i) => plainly(saidIn(i, roots)).includes(looked)).map((i) => i.key) : [];
}
