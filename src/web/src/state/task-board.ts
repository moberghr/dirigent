import type { SessionSummary } from '../api/client.js';
import type { TaskItem } from '../api/panes.js';
import type { MenuEntry, MenuItem, MenuSwatches } from '../ui/index.js';
import {
  parseTaskLink,
  TASK_COLOR_LABEL,
  TASK_COLORS,
  taskColor,
  type TaskColor,
  type TaskDesign,
} from '../../../core/tasks/task-board.js';

/**
 * What the Tasks page shows, worked out from the tasks and the sessions: the filter, the two piles, a note's tilt, its
 * session, its right-click menu, where a dragged note lands, a task's branch slug, the sessions a link may pick and what
 * a failed change says. Pure: the page (TasksTab, TaskNote, LinkSessionDialog) draws it.
 */

/** The page's filter: open notes, done ones, or both. */
export type TaskFilter = 'open' | 'done' | 'all';

/** How many notes each filter shows (the filter's labels: "Open · N"). */
export function taskCounts(tasks: readonly TaskItem[]): Record<TaskFilter, number> {
  const done = tasks.filter((t) => t.done).length;
  return { open: tasks.length - done, done, all: tasks.length };
}

/** When a note was finished, for the pile's order; one without a time goes last. */
function doneTime(t: TaskItem): number {
  const ms = t.doneAt ? Date.parse(t.doneAt) : NaN;
  return Number.isFinite(ms) ? ms : -Infinity;
}

/**
 * The notes a filter shows: `open` on the board in the order they came (the server's, the board's order), `done` the pile,
 * the last finished first. Each is empty when the filter hides it (Open: no pile; Done: no board).
 */
export function shownTasks(tasks: readonly TaskItem[], filter: TaskFilter): { open: TaskItem[]; done: TaskItem[] } {
  const open = filter === 'done' ? [] : tasks.filter((t) => !t.done);
  const done = filter === 'open' ? [] : tasks.filter((t) => t.done).sort((a, b) => doneTime(b) - doneTime(a) || b.id - a.id);
  return { open, done };
}

/**
 * A sticky note's tilt in degrees, from -1.5 to 1.5 in steps of 0.1: the same for the same id on every render (a hash
 * of the id, not a random number), so a note never wobbles when the page redraws.
 */
export function tiltOf(id: number): number {
  const h = Math.imul(id | 0, 2654435761) >>> 0;
  // The high bits mix best: 31 steps, -15 to 15 tenths (`|| 0`: never -0).
  return (((h >>> 16) % 31) - 15) / 10 || 0;
}

/**
 * The session a note's link names, for its chip: `live` (a button that opens it), `archived` (the same, dashed), `gone`
 * (the stored name, muted: no session has it now). Null for a note with no link. `name` is "target · branch".
 */
export type NoteSession = { state: 'live' | 'archived'; session: SessionSummary; name: string } | { state: 'gone'; name: string } | null;

/** Find the session a task is linked to among `sessions` (a live one before an archived one of the same name). */
export function linkedSession(task: Pick<TaskItem, 'link'>, sessions: readonly SessionSummary[]): NoteSession {
  if (!task.link) return null;
  const at = parseTaskLink(task.link);
  if (!at) return { state: 'gone', name: task.link };
  const name = `${at.target} · ${at.branch}`;
  const same = sessions.filter((s) => s.target === at.target && s.branch === at.branch);
  const live = same.find((s) => !s.archivedAt);
  if (live) return { state: 'live', session: live, name };
  const archived = same.find((s) => !!s.archivedAt);
  if (archived) return { state: 'archived', session: archived, name };
  return { state: 'gone', name };
}

/** The class that gives a menu swatch a note's colour. */
function noteSwatchClass(color: TaskColor): string {
  return `wd-note-swatch-${color}`;
}

/** What a note's menu can do; the page (TasksTab) carries each out. */
export interface NoteMenuContext {
  /** The sessions a link may name (`linkedSession`): the menu offers Open its session only when one has it. */
  sessions: readonly SessionSummary[];
  /** Start a worktree from it (New worktree on `todo/<slug>`; the task is linked once it is created). */
  start: (task: TaskItem) => void;
  /** Link to a session… (LinkSessionDialog). */
  link: (task: TaskItem) => void;
  openSession: (id: string) => void;
  unlink: (task: TaskItem) => void;
  edit: (task: TaskItem) => void;
  color: (task: TaskItem, color: TaskColor) => void;
  done: (task: TaskItem) => void;
  reopen: (task: TaskItem) => void;
  remove: (task: TaskItem) => void;
}

/** "Colour ● ● ● ● ● ●": the six papers, the note's own marked. */
function colourSwatches(task: TaskItem, ctx: NoteMenuContext): MenuSwatches {
  const current = taskColor(task);
  return {
    label: 'Colour',
    separated: true,
    swatches: TASK_COLORS.map((c) => ({
      key: c,
      label: TASK_COLOR_LABEL[c],
      className: noteSwatchClass(c),
      current: c === current,
      run: () => ctx.color(task, c),
    })),
  };
}

/**
 * A note's right-click menu, as entries for the shared `Menu`:
 * - open, no link: Start a worktree from it · Link to a session… · Edit text (F2) · Colour · Mark done · Delete;
 * - open, linked: Open its session (when the session is still there) · Link to another session… · Unlink · Edit text ·
 *   Colour · Mark done · Delete;
 * - done: Reopen · Colour · Delete.
 */
export function noteMenu(task: TaskItem, ctx: NoteMenuContext): MenuEntry[] {
  const remove: MenuItem = { label: 'Delete', danger: true, separated: true, run: () => ctx.remove(task) };
  if (task.done) return [{ label: 'Reopen', run: () => ctx.reopen(task) }, colourSwatches(task, ctx), remove];
  const items: MenuEntry[] = [];
  if (task.link) {
    const linked = linkedSession(task, ctx.sessions);
    if (linked && linked.state !== 'gone') {
      const id = linked.session.id;
      items.push({ label: 'Open its session', run: () => ctx.openSession(id) });
    }
    items.push({ label: 'Link to another session…', run: () => ctx.link(task) }, { label: 'Unlink', run: () => ctx.unlink(task) });
  } else {
    items.push(
      { label: 'Start a worktree from it', run: () => ctx.start(task) },
      { label: 'Link to a session…', run: () => ctx.link(task) },
    );
  }
  items.push(
    { label: 'Edit text', hint: 'F2', separated: true, run: () => ctx.edit(task) },
    colourSwatches(task, ctx),
    { label: 'Mark done', separated: true, run: () => ctx.done(task) },
    { ...remove, separated: false },
  );
  return items;
}

/** Slugify task text into a branch-name-safe suffix (Start a worktree: New worktree on `todo/<slug>`). */
export function taskSlug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'task'
  );
}

/** The live sessions whose target, branch or title holds every word of `query` (any case), in the order given. */
export function sessionsMatching(sessions: readonly SessionSummary[], query: string): SessionSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return sessions.filter((s) => {
    if (s.archivedAt) return false;
    const hay = `${s.target} ${s.branch} ${s.title ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * What a failed change tells the user: `what`, and the server's reason when its answer has one (`{"error": "…"}`, which
 * the API wrapper throws as the error's message). A request that never reached the server has none.
 */
export function failureText(what: string, err: unknown): string {
  let reason: unknown = null;
  if (err instanceof Error) {
    try {
      reason = (JSON.parse(err.message) as { error?: unknown } | null)?.error;
    } catch {
      // Not the server's JSON (the network, a proxy's page): no reason to add.
    }
  }
  return typeof reason === 'string' && reason.trim() ? `${what}: ${reason.trim()}` : what;
}

/** A note's box on the screen, as `getBoundingClientRect` gives it. */
export type NoteRect = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

/**
 * Whether a note dropped at the pointer (x, y) goes before the note under it: the pointer is in its left half on the two
 * board designs (notes in rows), its top half in List (one note a line).
 */
export function dropBefore(rect: NoteRect, x: number, y: number, design: TaskDesign): boolean {
  return design === 'list' ? y < rect.top + rect.height / 2 : x < rect.left + rect.width / 2;
}

/**
 * The note a dropped one goes before (the move route's `before`): the one under the pointer, or the next after it; null
 * for the end, and for a note not among the open ones.
 */
export function beforeIdForDrop(openIds: readonly number[], overId: number, before: boolean): number | null {
  const at = openIds.indexOf(overId);
  if (at === -1) return null;
  if (before) return overId;
  return openIds[at + 1] ?? null;
}
