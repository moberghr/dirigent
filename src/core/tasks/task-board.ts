/**
 * PURE — shared by the SPA, the demo and the server; keep it import-free.
 *
 * The Tasks board: a note's paper (six colours), the board's designs, the
 * order you gave the notes by dragging, and the text of a link to a session.
 * The store (core/tasks.ts) keeps a note's colour and position in its row;
 * a note without them is yellow and sits at its id.
 */

/** A note's paper: told apart at a glance (the SPA's `--note-<color>`). */
export const TASK_COLORS = ['yellow', 'blue', 'green', 'pink', 'purple', 'white'] as const;
export type TaskColor = (typeof TASK_COLORS)[number];

/** Each colour's name, for its tooltip and screen readers (never the colour alone). */
export const TASK_COLOR_LABEL: Record<TaskColor, string> = {
  yellow: 'Yellow',
  blue: 'Blue',
  green: 'Green',
  pink: 'Pink',
  purple: 'Purple',
  white: 'White',
};

export function isTaskColor(x: unknown): x is TaskColor {
  return typeof x === 'string' && (TASK_COLORS as readonly string[]).includes(x);
}

/** A task's colour: yellow when it has none or one we don't know. */
export function taskColor(t: { color?: unknown }): TaskColor {
  return isTaskColor(t.color) ? t.color : 'yellow';
}

/** The page's looks; the same notes in each. */
export const TASK_DESIGNS = [
  { id: 'sticky', label: 'Sticky notes' },
  { id: 'cards', label: 'Cards' },
  { id: 'list', label: 'List' },
] as const;
export type TaskDesign = (typeof TASK_DESIGNS)[number]['id'];

/** Anything else (absent, unknown) is 'cards'. */
export function asTaskDesign(x: unknown): TaskDesign {
  return TASK_DESIGNS.find((d) => d.id === x)?.id ?? 'cards';
}

/** Where a task sits: the position you gave it, else its id (a row from before the board has none). */
function sortKey(t: { id: number; position?: number }): number {
  return typeof t.position === 'number' && Number.isFinite(t.position) ? t.position : t.id;
}

/** The board's order: the lowest key first, the lower id when two share one. */
export function orderTasks<T extends { id: number; position?: number }>(tasks: readonly T[]): T[] {
  return [...tasks].sort((a, b) => sortKey(a) - sortKey(b) || a.id - b.id);
}

/** The position that puts a task before all of these; 0 when there are none. Positions may be negative. */
export function firstPosition(tasks: ReadonlyArray<{ id: number; position?: number }>): number {
  return tasks.length === 0 ? 0 : Math.min(...tasks.map(sortKey)) - 1;
}

/** The ids in their new order; `beforeId` null or unknown: at the end. Null when `id` isn't in the list. */
export function orderAfterMove(ids: readonly number[], id: number, beforeId: number | null): number[] | null {
  if (!ids.includes(id)) return null;
  // Dropped on itself: it stays where it was.
  if (beforeId === id) return [...ids];
  const rest = ids.filter((x) => x !== id);
  const at = beforeId === null ? -1 : rest.indexOf(beforeId);
  rest.splice(at === -1 ? rest.length : at, 0, id);
  return rest;
}

/** The text a task's link is stored as. */
export function taskLink(target: string, branch: string): string {
  return `${target}:${branch}`;
}

/** Split at the last colon: a branch name never holds one. Null when either half is empty. */
export function parseTaskLink(link: string | undefined): { target: string; branch: string } | null {
  if (!link) return null;
  const at = link.lastIndexOf(':');
  if (at <= 0 || at === link.length - 1) return null;
  return { target: link.slice(0, at), branch: link.slice(at + 1) };
}
