import { json, tx, withDb, type Db } from './platform/db.js';
import { firstPosition, isTaskColor, orderAfterMove, orderTasks, type TaskColor } from './tasks/task-board.js';

export interface Task {
  id: number;
  text: string;
  done: boolean;
  createdAt: string;
  doneAt?: string;
  /** Optional link to a worktree session (target:branch). */
  link?: string;
  /** Its paper: one of TASK_COLORS. Absent: yellow. */
  color?: TaskColor;
  /** Its place on the board, the lowest first. Absent: its id. */
  position?: number;
}

// Tasks live in state.db's `tasks` table (db.ts), one row per task; the
// next id is meta 'tasks:nextId' so a removed task's id is never reused.
// Every change is a transaction, so concurrent `dirigent todo` and dirigent web
// edits can't clobber each other. A task's colour and position live in the
// row's JSON like the rest (no column), and `getTasks()` lists the tasks in the
// board's order (task-board.ts).

// The row each Task was read from. A write lays the task over its row, so a key this Dirigent doesn't know (one a
// newer Dirigent stored) survives it: callers get only a checked Task, the row keeps everything it held.
const rowOf = new WeakMap<Task, Record<string, unknown>>();

/** A stored row as a Task; a colour or position that isn't one is dropped, the task stays. */
function asTask(x: unknown): Task | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  if (typeof o.id !== 'number' || typeof o.text !== 'string') return null;
  const t: Task = { id: o.id, text: o.text, done: o.done === true, createdAt: typeof o.createdAt === 'string' ? o.createdAt : '' };
  if (typeof o.doneAt === 'string') t.doneAt = o.doneAt;
  if (typeof o.link === 'string') t.link = o.link;
  if (isTaskColor(o.color)) t.color = o.color;
  if (typeof o.position === 'number' && Number.isFinite(o.position)) t.position = o.position;
  rowOf.set(t, o);
  return t;
}

function all(d: Db): Task[] {
  const rows = d.prepare('SELECT data FROM tasks ORDER BY id').all() as Array<{ data: string }>;
  return orderTasks(rows.map((r) => asTask(json.parse(r.data))).filter((t): t is Task => t !== null));
}

function get(d: Db, id: number): Task | null {
  const r = d.prepare('SELECT data FROM tasks WHERE id = ?').get(id) as { data: string } | undefined;
  return r ? asTask(json.parse(r.data)) : null;
}

function put(d: Db, t: Task): void {
  d.prepare('INSERT OR REPLACE INTO tasks (id, data) VALUES (?, ?)').run(t.id, JSON.stringify({ ...rowOf.get(t), ...t }));
}

function nextId(d: Db): number {
  const r = d.prepare("SELECT value FROM meta WHERE key = 'tasks:nextId'").get() as { value: string } | undefined;
  const max = (d.prepare('SELECT MAX(id) AS m FROM tasks').get() as { m: number | null }).m ?? 0;
  const id = Math.max(r ? Number(r.value) : 1, max + 1);
  d.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('tasks:nextId', ?)").run(String(id + 1));
  return id;
}

/** Every task in the board's order. */
export function getTasks(): Task[] {
  return withDb(all);
}

/** A new task goes first: it is what you are about to do. */
export async function addTask(text: string, link?: string, color?: TaskColor): Promise<Task> {
  return tx((d) => {
    const task: Task = {
      id: nextId(d),
      text,
      done: false,
      createdAt: new Date().toISOString(),
      link,
      color,
      position: firstPosition(all(d)),
    };
    put(d, task);
    return task;
  });
}

/** What a PATCH may change; an absent field is left as it is. */
export interface TaskPatch {
  text?: string;
  color?: TaskColor;
  /** `null` takes the link off. */
  link?: string | null;
  /** `true` stamps `doneAt`; `false` reopens a done task and puts it first (an open one stays where it is). */
  done?: boolean;
}

/**
 * Apply a whole patch to one task in one transaction: all of it or, when the task doesn't exist, nothing (null).
 * An empty patch answers the task as it is and writes nothing.
 */
export async function patchTask(id: number, patch: TaskPatch): Promise<Task | null> {
  return tx((d) => {
    const t = get(d, id);
    if (!t) return null;
    const { text, color, link, done } = patch;
    if (text === undefined && color === undefined && link === undefined && done === undefined) return t;
    if (text !== undefined) t.text = text;
    if (color !== undefined) t.color = color;
    if (link !== undefined) t.link = link ?? undefined;
    if (done === true) {
      t.done = true;
      t.doneAt = new Date().toISOString();
    } else if (done === false) {
      // Only a task that was done is reopened, and that one goes first, like a new one.
      if (t.done) t.position = firstPosition(all(d).filter((o) => o.id !== id));
      t.done = false;
      t.doneAt = undefined;
    }
    put(d, t);
    return t;
  });
}

export async function completeTask(id: number): Promise<Task | null> {
  return patchTask(id, { done: true });
}

/** A reopened task goes first, like a new one; one that is open stays where it is. */
export async function uncompleteTask(id: number): Promise<Task | null> {
  return patchTask(id, { done: false });
}

export async function removeTask(id: number): Promise<Task | null> {
  return tx((d) => {
    const t = get(d, id);
    if (!t) return null;
    d.prepare('DELETE FROM tasks WHERE id = ?').run(id);
    return t;
  });
}

export async function editTask(id: number, text: string): Promise<Task | null> {
  return patchTask(id, { text });
}

export async function setTaskColor(id: number, color: TaskColor): Promise<Task | null> {
  return patchTask(id, { color });
}

/** `null` takes the link off. */
export async function setTaskLink(id: number, link: string | null): Promise<Task | null> {
  return patchTask(id, { link });
}

/**
 * Put an open task before another (`beforeId` null, or no longer open: at the end) and number the open tasks in
 * their new order. Null when `id` is not an open task. Done tasks are not touched. The list is read inside the
 * transaction, so a task another connection added meanwhile is in it.
 */
export async function moveTask(id: number, beforeId: number | null): Promise<Task | null> {
  return tx((d) => {
    const open = all(d).filter((t) => !t.done);
    const ids = orderAfterMove(
      open.map((t) => t.id),
      id,
      beforeId,
    );
    if (!ids) return null;
    const byId = new Map(open.map((t) => [t.id, t]));
    ids.forEach((tid, i) => {
      const t = byId.get(tid);
      if (!t || t.position === i) return;
      t.position = i;
      put(d, t);
    });
    return byId.get(id) ?? null;
  });
}
