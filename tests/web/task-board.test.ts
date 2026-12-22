import { describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import type { TaskItem } from '../../src/web/src/api/panes.js';
import type { MenuEntry, MenuItem, MenuSwatches } from '../../src/web/src/ui/index.js';
import { TASK_COLORS } from '../../src/core/tasks/task-board.js';
import {
  beforeIdForDrop,
  dropBefore,
  failureText,
  linkedSession,
  noteMenu,
  sessionsMatching,
  shownTasks,
  taskCounts,
  taskSlug,
  tiltOf,
  type NoteMenuContext,
} from '../../src/web/src/state/task-board.js';

const task = (id: number, extra: Partial<TaskItem> = {}): TaskItem => ({ id, text: `task ${id}`, done: false, createdAt: '', ...extra });
const session = (id: string, target: string, branch: string, extra: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id,
    target,
    branch,
    isGroup: false,
    paths: [`/wt/${id}`],
    createdAt: '',
    lastAccessedAt: '',
    archivedAt: null,
    ...extra,
  }) as SessionSummary;

const live = session('s1', 'web', 'feat/search');
const archived = session('s2', 'api', 'fix/login', { archivedAt: '2026-12-01T00:00:00Z' });

function ctx(sessions: SessionSummary[] = [live, archived]) {
  const c = {
    sessions,
    start: vi.fn((_t: TaskItem) => {}),
    link: vi.fn((_t: TaskItem) => {}),
    openSession: vi.fn((_id: string) => {}),
    unlink: vi.fn((_t: TaskItem) => {}),
    edit: vi.fn((_t: TaskItem) => {}),
    color: vi.fn((_t: TaskItem, _c: string) => {}),
    done: vi.fn((_t: TaskItem) => {}),
    reopen: vi.fn((_t: TaskItem) => {}),
    remove: vi.fn((_t: TaskItem) => {}),
  } satisfies NoteMenuContext;
  return c;
}
const isSwatches = (e: MenuEntry): e is MenuSwatches => 'swatches' in e;
const labels = (entries: MenuEntry[]) => entries.map((e) => e.label);
const item = (entries: MenuEntry[], label: string): MenuItem => {
  const e = entries.find((x) => x.label === label);
  if (!e || isSwatches(e)) throw new Error(`no item ${label}`);
  return e;
};
const swatches = (entries: MenuEntry[]): MenuSwatches => {
  const e = entries.find(isSwatches);
  if (!e) throw new Error('no swatches');
  return e;
};

describe('taskCounts and shownTasks', () => {
  const tasks = [
    task(4),
    task(2, { done: true, doneAt: '2026-12-18T10:00:00Z' }),
    task(1),
    task(3, { done: true, doneAt: '2026-12-19T10:00:00Z' }),
    task(5, { done: true }),
  ];

  it('counts open, done and all', () => {
    expect(taskCounts(tasks)).toEqual({ open: 2, done: 3, all: 5 });
    expect(taskCounts([])).toEqual({ open: 0, done: 0, all: 0 });
  });

  it('Open: the open notes in the order they came (the board order), no pile', () => {
    const s = shownTasks(tasks, 'open');
    expect(s.open.map((t) => t.id)).toEqual([4, 1]);
    expect(s.done).toEqual([]);
  });

  it('Done: the pile only, the last finished first and one without a time last', () => {
    const s = shownTasks(tasks, 'done');
    expect(s.open).toEqual([]);
    expect(s.done.map((t) => t.id)).toEqual([3, 2, 5]);
  });

  it('All: the board and the pile', () => {
    const s = shownTasks(tasks, 'all');
    expect(s.open.map((t) => t.id)).toEqual([4, 1]);
    expect(s.done.map((t) => t.id)).toEqual([3, 2, 5]);
  });

  it('does not reorder the list it was given', () => {
    const copy = [...tasks];
    shownTasks(tasks, 'all');
    expect(tasks).toEqual(copy);
  });
});

describe('tiltOf', () => {
  it('is the same for the same id, between -1.5 and 1.5 degrees in tenths, never -0', () => {
    for (let id = 1; id <= 500; id++) {
      const t = tiltOf(id);
      expect(tiltOf(id)).toBe(t);
      expect(t).toBeGreaterThanOrEqual(-1.5);
      expect(t).toBeLessThanOrEqual(1.5);
      expect(Number.isInteger(Math.round(t * 10))).toBe(true);
      expect(Math.abs(t * 10 - Math.round(t * 10))).toBeLessThan(1e-9);
      expect(Object.is(t, -0)).toBe(false);
    }
  });

  it('varies from note to note', () => {
    const tilts = new Set(Array.from({ length: 50 }, (_, i) => tiltOf(i + 1)));
    expect(tilts.size).toBeGreaterThan(10);
  });
});

describe('linkedSession', () => {
  it('a note with no link has none', () => {
    expect(linkedSession(task(1), [live])).toBeNull();
  });

  it('finds a live session by target and branch, named "target · branch"', () => {
    expect(linkedSession(task(1, { link: 'web:feat/search' }), [archived, live])).toEqual({
      state: 'live',
      session: live,
      name: 'web · feat/search',
    });
  });

  it('an archived session is found too, marked archived; a live one of the same name wins', () => {
    expect(linkedSession(task(1, { link: 'api:fix/login' }), [live, archived])).toMatchObject({ state: 'archived', session: archived });
    const again = session('s3', 'api', 'fix/login');
    expect(linkedSession(task(1, { link: 'api:fix/login' }), [archived, again])).toMatchObject({ state: 'live', session: again });
  });

  it('a link whose session is gone keeps its stored name; one that does not parse is shown as stored', () => {
    expect(linkedSession(task(1, { link: 'web:feat/old' }), [live])).toEqual({ state: 'gone', name: 'web · feat/old' });
    expect(linkedSession(task(1, { link: 'nonsense' }), [live])).toEqual({ state: 'gone', name: 'nonsense' });
  });

  it('a group target with a colon-free branch splits at the last colon', () => {
    const group = session('g', 'my:group', 'feat/x');
    expect(linkedSession(task(1, { link: 'my:group:feat/x' }), [group])).toMatchObject({ state: 'live', session: group });
  });
});

describe('noteMenu', () => {
  it('an open note with no link: Start a worktree, Link to a session…, Edit text (F2), Colour, Mark done, Delete', () => {
    const c = ctx();
    const t = task(7);
    const m = noteMenu(t, c);
    expect(labels(m)).toEqual(['Start a worktree from it', 'Link to a session…', 'Edit text', 'Colour', 'Mark done', 'Delete']);
    expect(item(m, 'Edit text').hint).toBe('F2');
    expect(item(m, 'Delete').danger).toBe(true);

    item(m, 'Start a worktree from it').run();
    expect(c.start).toHaveBeenCalledWith(t);
    item(m, 'Link to a session…').run();
    expect(c.link).toHaveBeenCalledWith(t);
    item(m, 'Edit text').run();
    expect(c.edit).toHaveBeenCalledWith(t);
    item(m, 'Mark done').run();
    expect(c.done).toHaveBeenCalledWith(t);
    item(m, 'Delete').run();
    expect(c.remove).toHaveBeenCalledWith(t);
  });

  it('an open linked note: Open its session, Link to another session…, Unlink, Edit text, Colour, Mark done, Delete', () => {
    const c = ctx();
    const t = task(7, { link: 'web:feat/search' });
    const m = noteMenu(t, c);
    expect(labels(m)).toEqual(['Open its session', 'Link to another session…', 'Unlink', 'Edit text', 'Colour', 'Mark done', 'Delete']);
    item(m, 'Open its session').run();
    expect(c.openSession).toHaveBeenCalledWith('s1');
    item(m, 'Link to another session…').run();
    expect(c.link).toHaveBeenCalledWith(t);
    item(m, 'Unlink').run();
    expect(c.unlink).toHaveBeenCalledWith(t);
  });

  it('a link to an archived session still opens it; a link whose session is gone offers no Open', () => {
    expect(labels(noteMenu(task(1, { link: 'api:fix/login' }), ctx()))[0]).toBe('Open its session');
    const gone = noteMenu(task(1, { link: 'web:feat/old' }), ctx());
    expect(labels(gone)).toEqual(['Link to another session…', 'Unlink', 'Edit text', 'Colour', 'Mark done', 'Delete']);
  });

  it('a done note: Reopen, Colour, Delete', () => {
    const c = ctx();
    const t = task(9, { done: true, link: 'web:feat/search' });
    const m = noteMenu(t, c);
    expect(labels(m)).toEqual(['Reopen', 'Colour', 'Delete']);
    item(m, 'Reopen').run();
    expect(c.reopen).toHaveBeenCalledWith(t);
    expect(item(m, 'Delete').danger).toBe(true);
  });

  it('the colour row: the six papers in order, each with its class and name, the note’s own marked', () => {
    const c = ctx();
    const t = task(3, { color: 'pink' });
    const row = swatches(noteMenu(t, c));
    expect(row.swatches.map((s) => s.key)).toEqual([...TASK_COLORS]);
    expect(row.swatches.map((s) => s.className)).toEqual(TASK_COLORS.map((x) => `wd-note-swatch-${x}`));
    expect(row.swatches.map((s) => s.label)).toEqual(['Yellow', 'Blue', 'Green', 'Pink', 'Purple', 'White']);
    expect(row.swatches.filter((s) => s.current).map((s) => s.key)).toEqual(['pink']);
    row.swatches.find((s) => s.key === 'green')!.run();
    expect(c.color).toHaveBeenCalledWith(t, 'green');
  });

  it('a note with no colour is marked yellow', () => {
    const row = swatches(noteMenu(task(3), ctx()));
    expect(row.swatches.filter((s) => s.current).map((s) => s.key)).toEqual(['yellow']);
  });

  it('a done note has the colour row too', () => {
    const row = swatches(noteMenu(task(3, { done: true, color: 'blue' }), ctx()));
    expect(row.swatches.filter((s) => s.current).map((s) => s.key)).toEqual(['blue']);
  });
});

describe('dropping a dragged note', () => {
  const rect = { left: 100, top: 50, width: 200, height: 80 };

  it('on the board designs, the left half puts it before, the right half after', () => {
    for (const design of ['sticky', 'cards'] as const) {
      expect(dropBefore(rect, 150, 200, design)).toBe(true);
      expect(dropBefore(rect, 250, 0, design)).toBe(false);
    }
  });

  it('in List, the top half puts it before, the bottom half after', () => {
    expect(dropBefore(rect, 290, 60, 'list')).toBe(true);
    expect(dropBefore(rect, 110, 120, 'list')).toBe(false);
  });

  it('the note it goes before: the one under the pointer, the next one, or the end', () => {
    const ids = [4, 1, 7];
    expect(beforeIdForDrop(ids, 1, true)).toBe(1);
    expect(beforeIdForDrop(ids, 1, false)).toBe(7);
    expect(beforeIdForDrop(ids, 7, false)).toBeNull();
    expect(beforeIdForDrop(ids, 4, true)).toBe(4);
  });

  it('a note not on the board goes to the end', () => {
    expect(beforeIdForDrop([4, 1], 99, true)).toBeNull();
  });
});

describe('taskSlug', () => {
  it('a branch-safe slug of the text, at most 40 characters; "task" when nothing is left', () => {
    expect(taskSlug('Fix the Login page!')).toBe('fix-the-login-page');
    expect(taskSlug('  --Ünïcode & spaces--  ')).toBe('n-code-spaces');
    expect(taskSlug('x'.repeat(60))).toHaveLength(40);
    expect(taskSlug('!!!')).toBe('task');
  });
});

describe('sessionsMatching', () => {
  const titled = session('s3', 'api', 'fix/cache', { title: 'The Cache bug' });
  it('the live sessions holding every word of the query in their target, branch or title, any case', () => {
    expect(sessionsMatching([live, archived, titled], '')).toEqual([live, titled]);
    expect(sessionsMatching([live, archived, titled], 'API cache')).toEqual([titled]);
    expect(sessionsMatching([live, archived, titled], 'bug')).toEqual([titled]);
    expect(sessionsMatching([live, archived, titled], 'login')).toEqual([]); // archived: never offered
  });
});

describe('failureText', () => {
  it('the server’s reason after what failed, when its answer has one', () => {
    expect(failureText('Not moved', new Error('{"error":"not found"}'))).toBe('Not moved: not found');
  });
  it('no reason for a request that never reached the server, or an answer without one', () => {
    expect(failureText('Not moved', new TypeError('Failed to fetch'))).toBe('Not moved');
    expect(failureText('Not moved', new Error('{"success":false,"error":{"issues":[]}}'))).toBe('Not moved');
    expect(failureText('Not moved', new Error('500 Internal Server Error for /api/tasks/1'))).toBe('Not moved');
    expect(failureText('Not moved', 'odd')).toBe('Not moved');
  });
});
