// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import type { TaskItem } from '../../src/web/src/api/panes.js';
import { orderAfterMove, type TaskColor, type TaskDesign } from '../../src/core/tasks/task-board.js';
import { withKeyDispatcher } from './keyboard-dispatcher.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
withKeyDispatcher();

type Patch = { text?: string; done?: boolean; color?: TaskColor; session?: string | null };

/** The server, as the page sees it: the list in the board's order, each change answered with the list as it now stands. */
const m = vi.hoisted(() => ({
  tasks: [] as TaskItem[],
  fetchTasks: vi.fn(),
  /** The page's live-update handlers (useSse), to send it a `tasks-changed`. */
  sse: {} as Record<string, () => void>,
  createTask: vi.fn(),
  updateTask: vi.fn(),
  deleteTask: vi.fn(),
  moveTask: vi.fn(),
  board: { design: 'cards', tilt: true } as { design: string; tilt: boolean },
  boardSubs: new Set<() => void>(),
  setTaskBoard: vi.fn(),
}));
vi.mock('../../src/web/src/api/panes.js', () => ({
  fetchTasks: () => m.fetchTasks(),
  createTask: (text: string, opts?: unknown) => m.createTask(text, opts),
  updateTask: (id: number, patch: Patch) => m.updateTask(id, patch),
  deleteTask: (id: number) => m.deleteTask(id),
  moveTask: (id: number, before: number | null) => m.moveTask(id, before),
}));
vi.mock('../../src/web/src/api/events.js', () => ({
  useSse: (_path: string, opts: { events: Record<string, () => void> }) => {
    m.sse = opts.events;
  },
}));
// The board's settings: a small store, as state/appearance.ts keeps them (that module has its own tests).
vi.mock('../../src/web/src/state/appearance.js', async () => {
  const React = await import('react');
  const subscribe = (fn: () => void) => {
    m.boardSubs.add(fn);
    return () => void m.boardSubs.delete(fn);
  };
  return {
    useTaskBoard: () => React.useSyncExternalStore(subscribe, () => m.board),
    setTaskBoard: (patch: Partial<typeof m.board>) => {
      m.setTaskBoard(patch);
      m.board = { ...m.board, ...patch };
      m.boardSubs.forEach((f) => f());
    },
  };
});

const { TasksTab, taskSlug } = await import('../../src/web/src/components/Dashboard/tabs/TasksTab.js');

const now = new Date().toISOString();
const session = (id: string, target: string, branch: string, extra: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id,
    target,
    branch,
    isGroup: false,
    paths: [`/wt/${id}`],
    createdAt: now,
    lastAccessedAt: now,
    draftCount: 0,
    commentCount: 0,
    claudeCount: 0,
    ptyStatus: 'idle',
    lastActivity: null,
    activityState: 'open',
    pendingForClaudeCount: 0,
    attention: null,
    diffStat: null,
    archivedAt: null,
    port: null,
    ...extra,
  }) as SessionSummary;
const SESSIONS = [
  session('s1', 'web', 'feat/search'),
  session('s2', 'api', 'fix/login', { title: 'The login bug' }),
  session('s3', 'web', 'feat/old', { archivedAt: now }),
];

const task = (id: number, text: string, extra: Partial<TaskItem> = {}): TaskItem => ({ id, text, done: false, createdAt: now, ...extra });

let container: HTMLDivElement;
let root: Root;
const onStart = vi.fn();
const onOpenSession = vi.fn();
const onError = vi.fn();

async function render(tasks: TaskItem[], design: TaskDesign = 'cards', tilt = true) {
  m.tasks = tasks;
  m.board = { design, tilt };
  await act(async () => root.render(createElement(TasksTab, { sessions: SESSIONS, onOpenSession, onStart, onError })));
}

beforeEach(() => {
  vi.clearAllMocks();
  m.fetchTasks.mockImplementation(async () => ({ tasks: m.tasks }));
  m.updateTask.mockImplementation(async (id: number, patch: Patch) => {
    m.tasks = m.tasks.map((t) => {
      if (t.id !== id) return t;
      const { session: link, ...rest } = patch;
      const next: TaskItem = { ...t, ...rest };
      if (link === null) delete next.link;
      else if (link) {
        const s = SESSIONS.find((x) => x.id === link)!;
        next.link = `${s.target}:${s.branch}`;
      }
      if (patch.done) next.doneAt = new Date().toISOString();
      return next;
    });
    return { task: m.tasks.find((t) => t.id === id), tasks: m.tasks };
  });
  m.createTask.mockImplementation(async (text: string) => {
    const t = task(99, text);
    m.tasks = [t, ...m.tasks];
    return { task: t, tasks: m.tasks };
  });
  m.deleteTask.mockImplementation(async (id: number) => {
    m.tasks = m.tasks.filter((t) => t.id !== id);
    return { tasks: m.tasks };
  });
  m.moveTask.mockImplementation(async (id: number, before: number | null) => {
    const open = m.tasks.filter((t) => !t.done);
    const ids = orderAfterMove(
      open.map((t) => t.id),
      id,
      before,
    )!;
    m.tasks = [...ids.map((x) => open.find((t) => t.id === x)!), ...m.tasks.filter((t) => t.done)];
    return { task: m.tasks.find((t) => t.id === id), tasks: m.tasks };
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const notes = () => [...container.querySelectorAll<HTMLLIElement>('li.wd-task-note')];
const note = (id: number) => container.querySelector<HTMLLIElement>(`[data-task-note="${id}"]`)!;
const texts = () => notes().map((n) => n.querySelector('.wd-task-note-text')?.textContent);
const field = () => container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Task text"]');
const addField = () => container.querySelector<HTMLInputElement>('input[aria-label="New task"]')!;
const menuLabels = () => [...document.querySelectorAll('[role="menu"] .wd-row-menu-item > span:first-child')].map((s) => s.textContent);
const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] .wd-row-menu-item')].find((b) => b.textContent?.startsWith(label))!;
const filterTab = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('.wd-task-filter [role="tab"]')].find((b) => b.textContent?.startsWith(label))!;

/** Set a field's value as typing does (React reads it from the native setter). */
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
const key = (el: Element, k: string, opts: KeyboardEventInit = {}) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }));
const click = (el: Element) => act(async () => void (el as HTMLElement).click());
const rightClick = (el: Element) =>
  act(async () => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })));

describe('TasksTab: the board', () => {
  it('a note: li.wd-task-note.wd-note-<colour>, focusable, its id, draggable while open; its text as text, never HTML', async () => {
    await render([
      task(1, '<b>bold?</b>\nsecond line', { color: 'blue' }),
      task(2, 'no colour'),
      task(3, 'finished', { done: true, doneAt: now }),
    ]);
    await click(filterTab('All'));
    const [first, second] = notes();
    expect(first.className).toContain('wd-note-blue');
    expect(second.className).toContain('wd-note-yellow');
    expect(first.tabIndex).toBe(0);
    expect(first.getAttribute('draggable')).toBe('true');
    expect(note(3).getAttribute('draggable')).toBe('false');
    expect(first.querySelector('b')).toBeNull();
    expect(first.querySelector('.wd-task-note-text')!.textContent).toBe('<b>bold?</b>\nsecond line');
    expect(container.querySelector('ul.wd-task-board.wd-task-board-cards')).not.toBeNull();
  });

  it('quick add puts a yellow note first and empties the field', async () => {
    await render([task(1, 'older')]);
    await act(async () => type(addField(), '  Buy milk  '));
    await act(async () => void addField().form!.requestSubmit());
    expect(m.createTask).toHaveBeenCalledWith('Buy milk', undefined);
    expect(texts()).toEqual(['Buy milk', 'older']);
    expect(notes()[0].className).toContain('wd-note-yellow');
    expect(addField().value).toBe('');
  });

  it('Open / Done / All filter with their counts; the pile under its title, the last done first', async () => {
    await render([
      task(1, 'one'),
      task(2, 'two'),
      task(3, 'done earlier', { done: true, doneAt: '2026-12-01T10:00:00Z' }),
      task(4, 'done later', { done: true, doneAt: '2026-12-02T10:00:00Z' }),
    ]);
    expect(filterTab('Open').textContent).toBe('Open · 2');
    expect(filterTab('Done').textContent).toBe('Done · 2');
    expect(filterTab('All').textContent).toBe('All · 4');
    expect(texts()).toEqual(['one', 'two']);
    expect(container.querySelector('.wd-task-pile')).toBeNull();

    await click(filterTab('Done'));
    expect(texts()).toEqual(['done later', 'done earlier']);
    expect(container.querySelector('.wd-task-pile-title')!.textContent).toBe('Done · 2');

    await click(filterTab('All'));
    expect(texts()).toEqual(['one', 'two', 'done later', 'done earlier']);
  });

  it('✓ marks a note done; in the pile it has ↶ Reopen instead', async () => {
    await render([task(1, 'one'), task(2, 'two')]);
    await click(note(1).querySelector('[aria-label="Mark done"]')!);
    expect(m.updateTask).toHaveBeenCalledWith(1, { done: true });
    expect(texts()).toEqual(['two']);

    await click(filterTab('Done'));
    expect(note(1).querySelector('[aria-label="Mark done"]')).toBeNull();
    expect(note(1).querySelector('[aria-label="Add a note"]')).toBeNull();
    await click(note(1).querySelector('[aria-label="Reopen"]')!);
    expect(m.updateTask).toHaveBeenCalledWith(1, { done: false });
  });

  it('+ on a note puts the keyboard in the quick-add field', async () => {
    await render([task(1, 'one')]);
    note(1).focus();
    await click(note(1).querySelector('[aria-label="Add a note"]')!);
    expect(document.activeElement).toBe(addField());
  });

  it('says so when there is nothing yet, and when nothing is open', async () => {
    await render([]);
    expect(container.querySelector('.wd-tab-empty')!.textContent).toContain('No tasks yet');
    act(() => root.unmount());
    root = createRoot(container);
    await render([task(1, 'finished', { done: true, doneAt: now })]);
    expect(container.querySelector('.wd-tab-empty')!.textContent).toContain('No open tasks');
  });
});

describe('TasksTab: editing a note in place', () => {
  it('click the text, change it, Enter saves; the focus goes back to the note', async () => {
    await render([task(1, 'old text')]);
    await click(note(1).querySelector('.wd-task-note-text')!);
    expect(field()!.value).toBe('old text');
    await act(async () => type(field()!, 'new text'));
    await act(async () => void key(field()!, 'Enter'));
    expect(m.updateTask).toHaveBeenCalledWith(1, { text: 'new text' });
    expect(texts()).toEqual(['new text']);
    expect(document.activeElement).toBe(note(1));
  });

  it('Shift+Enter is a new line; Esc puts it back without saving', async () => {
    await render([task(1, 'old text')]);
    await click(note(1).querySelector('.wd-task-note-text')!);
    await act(async () => void key(field()!, 'Enter', { shiftKey: true }));
    expect(field()).not.toBeNull();
    await act(async () => type(field()!, 'scratch'));
    await act(async () => void key(field()!, 'Escape'));
    expect(field()).toBeNull();
    expect(m.updateTask).not.toHaveBeenCalled();
    expect(texts()).toEqual(['old text']);
  });

  it('F2 or Enter on the focused note edits it; unchanged or empty text saves nothing', async () => {
    await render([task(1, 'old text')]);
    note(1).focus();
    await act(async () => void key(note(1), 'F2'));
    await act(async () => type(field()!, '   '));
    await act(async () => void key(field()!, 'Enter'));
    await act(async () => void key(note(1), 'Enter'));
    expect(field()!.value).toBe('old text');
    await act(async () => void key(field()!, 'Enter'));
    expect(m.updateTask).not.toHaveBeenCalled();
  });
});

describe('TasksTab: a note’s menu', () => {
  it('an open note with no link: Start a worktree, Link, Edit text, the six colours, Mark done, Delete', async () => {
    await render([task(1, 'Fix the login', { color: 'green' })]);
    await rightClick(note(1));
    expect(menuLabels()).toEqual(['Start a worktree from it', 'Link to a session…', 'Edit text', 'Mark done', 'Delete']);
    const swatches = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitemradio"]')];
    expect(swatches.map((s) => s.getAttribute('aria-label'))).toEqual(['Yellow', 'Blue', 'Green', 'Pink', 'Purple', 'White']);
    expect(swatches.map((s) => s.className.match(/wd-note-swatch-\w+/)?.[0])).toEqual([
      'wd-note-swatch-yellow',
      'wd-note-swatch-blue',
      'wd-note-swatch-green',
      'wd-note-swatch-pink',
      'wd-note-swatch-purple',
      'wd-note-swatch-white',
    ]);
    expect(swatches.filter((s) => s.getAttribute('aria-checked') === 'true').map((s) => s.getAttribute('aria-label'))).toEqual(['Green']);

    await click(menuItem('Start a worktree from it'));
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ id: 1, text: 'Fix the login' }));
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('each item does what it says: a colour, Edit text, Mark done, Delete', async () => {
    await render([task(1, 'one'), task(2, 'two')]);
    await rightClick(note(1));
    await click(document.querySelector('[role="menu"] [aria-label="Purple"]')!);
    expect(m.updateTask).toHaveBeenLastCalledWith(1, { color: 'purple' });
    expect(note(1).className).toContain('wd-note-purple');

    await rightClick(note(1));
    await click(menuItem('Edit text'));
    expect(field()!.value).toBe('one');
    await act(async () => void key(field()!, 'Escape'));

    await rightClick(note(2));
    await click(menuItem('Mark done'));
    expect(m.updateTask).toHaveBeenLastCalledWith(2, { done: true });

    await rightClick(note(1));
    await click(menuItem('Delete'));
    expect(m.deleteTask).toHaveBeenCalledWith(1);
    expect(notes()).toHaveLength(0);
  });

  it('Link to a session… lists the live sessions; a pick sends its id', async () => {
    await render([task(1, 'one')]);
    await rightClick(note(1));
    await click(menuItem('Link to a session…'));
    const dialog = document.querySelector('.wd-task-link-dialog')!;
    const rows = () => [...dialog.querySelectorAll<HTMLButtonElement>('.wd-task-link-row')];
    expect(rows().map((r) => r.querySelector('.wd-list-row-title')!.textContent?.trim())).toEqual(['web · feat/search', 'api · fix/login']);
    expect(rows()[1].querySelector('.wd-list-row-meta')!.textContent).toBe('The login bug');
    // The status icon and the name in one box of the dialog's own (tasks.css centres the icon on the name's line).
    expect(rows()[0].querySelector('.wd-list-row-title > .wd-task-link-row-name > .wd-status-icon')).not.toBeNull();
    await act(async () => type(dialog.querySelector<HTMLInputElement>('input[aria-label="Filter sessions"]')!, 'login'));
    expect(rows()).toHaveLength(1);
    await click(rows()[0]);
    expect(m.updateTask).toHaveBeenCalledWith(1, { session: 's2' });
    expect(document.querySelector('.wd-task-link-dialog')).toBeNull();
    expect(note(1).querySelector('.wd-task-note-chip')!.textContent).toBe('api · fix/login');
  });

  it('a linked note: Open its session, Link to another session…, Unlink', async () => {
    await render([task(1, 'one', { link: 'web:feat/search' })]);
    await rightClick(note(1));
    expect(menuLabels()).toEqual(['Open its session', 'Link to another session…', 'Unlink', 'Edit text', 'Mark done', 'Delete']);
    await click(menuItem('Open its session'));
    expect(onOpenSession).toHaveBeenCalledWith('s1');
    await rightClick(note(1));
    await click(menuItem('Unlink'));
    expect(m.updateTask).toHaveBeenCalledWith(1, { session: null });
    expect(note(1).querySelector('.wd-task-note-chip')).toBeNull();
    expect(note(1).querySelector('.wd-task-note-start')).not.toBeNull();
  });

  it('a done note: Reopen, the colours, Delete', async () => {
    await render([task(1, 'finished', { done: true, doneAt: now })]);
    await click(filterTab('Done'));
    await rightClick(note(1));
    expect(menuLabels()).toEqual(['Reopen', 'Delete']);
    expect(document.querySelectorAll('[role="menu"] [role="menuitemradio"]')).toHaveLength(6);
  });
});

describe('TasksTab: a note’s session', () => {
  it('live: its chip opens it; archived: dashed; gone: the name, muted, not a button', async () => {
    await render([
      task(1, 'live', { link: 'web:feat/search' }),
      task(2, 'archived', { link: 'web:feat/old' }),
      task(3, 'gone', { link: 'web:feat/nope' }),
    ]);
    const live = note(1).querySelector<HTMLButtonElement>('button.wd-task-note-chip')!;
    expect(live.textContent).toBe('web · feat/search');
    expect(live.querySelector('.wd-status-icon')).not.toBeNull();
    await click(live);
    expect(onOpenSession).toHaveBeenCalledWith('s1');

    const archived = note(2).querySelector<HTMLButtonElement>('button.wd-task-note-chip')!;
    expect(archived.className).toContain('wd-task-note-chip-archived');
    await click(archived);
    expect(onOpenSession).toHaveBeenLastCalledWith('s3');

    const gone = note(3).querySelector('.wd-task-note-chip')!;
    expect(gone.tagName).toBe('SPAN');
    expect(gone.getAttribute('title')).toBe('This session no longer exists');
    expect(gone.textContent).toBe('web · feat/nope');
  });

  it('an unlinked open note offers Start a worktree; a done one does not', async () => {
    await render([task(1, 'open one'), task(2, 'done one', { done: true, doneAt: now })]);
    await click(note(1).querySelector('.wd-task-note-start')!);
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
    await click(filterTab('All'));
    expect(note(2).querySelector('.wd-task-note-start')).toBeNull();
    expect(note(2).querySelector('.wd-task-note-age')!.textContent).toBe('done just now');
  });
});

/** jsdom has no DragEvent: a plain event with what the page reads (as tests/web/session-rail-order.test.ts does). */
function drag(el: Element, type: string, x = 0, y = 0) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', { value: { setData: () => {}, effectAllowed: '' } });
  Object.defineProperty(ev, 'clientX', { value: x });
  Object.defineProperty(ev, 'clientY', { value: y });
  act(() => {
    el.dispatchEvent(ev);
  });
}
const box = { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 } as DOMRect;

describe('TasksTab: reordering', () => {
  it('dropped on a note’s first half it goes before it; on its second half, after it', async () => {
    await render([task(1, 'one'), task(2, 'two'), task(3, 'three')]);
    vi.spyOn(note(1), 'getBoundingClientRect').mockReturnValue(box);
    drag(note(3), 'dragstart');
    drag(note(1), 'dragover', 20, 50); // the left half
    expect(note(1).className).toContain('wd-task-note-drop-before');
    await act(async () => drag(container.querySelector('.wd-task-board')!, 'drop'));
    expect(m.moveTask).toHaveBeenCalledWith(3, 1);
    expect(texts()).toEqual(['three', 'one', 'two']);

    vi.spyOn(note(1), 'getBoundingClientRect').mockReturnValue(box);
    drag(note(3), 'dragstart');
    drag(note(1), 'dragover', 80, 50); // the right half
    expect(note(1).className).toContain('wd-task-note-drop-after');
    await act(async () => drag(note(1), 'drop', 80, 50));
    expect(m.moveTask).toHaveBeenLastCalledWith(3, 2);
    expect(texts()).toEqual(['one', 'three', 'two']);
  });

  it('in List the halves are the top and the bottom', async () => {
    await render([task(1, 'one'), task(2, 'two')], 'list');
    vi.spyOn(note(1), 'getBoundingClientRect').mockReturnValue(box);
    drag(note(2), 'dragstart');
    drag(note(1), 'dragover', 90, 20); // right, but the top half
    expect(note(1).className).toContain('wd-task-note-drop-before');
    await act(async () => drag(note(1), 'drop', 90, 20));
    expect(m.moveTask).toHaveBeenCalledWith(2, 1);
  });

  it('dropped on itself, nothing moves', async () => {
    await render([task(1, 'one'), task(2, 'two')]);
    vi.spyOn(note(1), 'getBoundingClientRect').mockReturnValue(box);
    drag(note(1), 'dragstart');
    drag(note(1), 'dragover', 20, 50);
    expect(note(1).className).not.toContain('wd-task-note-drop');
    await act(async () => drag(note(1), 'drop'));
    expect(m.moveTask).not.toHaveBeenCalled();
  });

  it('Alt+↑ / Alt+↓ on a focused note move it one place, and it keeps the focus', async () => {
    await render([task(1, 'one'), task(2, 'two'), task(3, 'three')]);
    note(2).focus();
    await act(async () => void key(note(2), 'ArrowUp', { code: 'ArrowUp', altKey: true }));
    expect(m.moveTask).toHaveBeenCalledWith(2, 1);
    expect(texts()).toEqual(['two', 'one', 'three']);
    expect(document.activeElement).toBe(note(2));

    await act(async () => void key(note(2), 'ArrowDown', { code: 'ArrowDown', altKey: true }));
    await act(async () => void key(note(2), 'ArrowDown', { code: 'ArrowDown', altKey: true }));
    expect(m.moveTask).toHaveBeenLastCalledWith(2, null);
    expect(texts()).toEqual(['one', 'three', 'two']);
  });

  it('with no note focused Alt+↑ is not the page’s (the rail gets it)', async () => {
    await render([task(1, 'one'), task(2, 'two')]);
    const ev = new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', altKey: true, bubbles: true, cancelable: true });
    await act(async () => void window.dispatchEvent(ev));
    expect(m.moveTask).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
  });
});

describe('TasksTab: the Design menu', () => {
  const openDesign = () => click(container.querySelector('.wd-task-design')!);

  it('switches between Sticky notes, Cards and List; Tilt only in Sticky notes', async () => {
    await render([task(1, 'one')]);
    await openDesign();
    const items = () => [...document.querySelectorAll('[role="menu"] .wd-row-menu-item')];
    expect(menuLabels()).toEqual(['Sticky notes', 'Cards', 'List']);
    expect(items().map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);

    await click(menuItem('Sticky notes'));
    expect(m.setTaskBoard).toHaveBeenCalledWith({ design: 'sticky' });
    expect(container.querySelector('.wd-task-board-sticky')).not.toBeNull();
    expect(note(1).style.getPropertyValue('--note-tilt')).toMatch(/^-?\d+(\.\d)?deg$/);

    await openDesign();
    expect(menuLabels()).toEqual(['Sticky notes', 'Cards', 'List', 'Tilt the notes']);
    expect(menuItem('Tilt the notes').getAttribute('aria-checked')).toBe('true');
    await click(menuItem('Tilt the notes'));
    expect(m.setTaskBoard).toHaveBeenLastCalledWith({ tilt: false });
    expect(note(1).style.getPropertyValue('--note-tilt')).toBe('');

    await openDesign();
    await click(menuItem('List'));
    expect(m.setTaskBoard).toHaveBeenLastCalledWith({ design: 'list' });
    expect(container.querySelector('.wd-task-board-list')).not.toBeNull();
  });

  it('Cards and List never tilt', async () => {
    await render([task(1, 'one')], 'cards', true);
    expect(note(1).style.getPropertyValue('--note-tilt')).toBe('');
    act(() => root.unmount());
    root = createRoot(container);
    await render([task(1, 'one')], 'list', true);
    expect(container.querySelector('.wd-task-board-list')).not.toBeNull();
    expect(note(1).style.getPropertyValue('--note-tilt')).toBe('');
  });

  it('a click on Design while its menu is open closes it (the press does not close it for the click to open it again)', async () => {
    await render([task(1, 'one')]);
    const button = container.querySelector<HTMLButtonElement>('.wd-task-design')!;
    const press = () => act(async () => void button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })));
    await press();
    await click(button);
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await press();
    await click(button);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });
});

/** A promise the test settles itself: a request the server has not answered yet. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
/** A request the server refused, as api/panes.ts throws it: the answer's body as the message. */
const refused = (error: string) => new Error(JSON.stringify({ error }));

describe('TasksTab: when a change fails, the user is told and the board shows the truth', () => {
  it('a refused change: said with the server’s reason, and the list read again', async () => {
    await render([task(1, 'one'), task(2, 'two')]);
    m.updateTask.mockRejectedValueOnce(refused('not found'));
    m.tasks = [task(2, 'two')]; // the server's list now: someone else deleted it
    m.fetchTasks.mockClear();
    await click(note(1).querySelector('[aria-label="Mark done"]')!);
    expect(onError).toHaveBeenCalledWith('The note was not marked done: not found');
    expect(m.fetchTasks).toHaveBeenCalledTimes(1);
    expect(texts()).toEqual(['two']);
  });

  it('a request that never reached the server: said without a reason', async () => {
    await render([task(1, 'one')]);
    m.deleteTask.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await rightClick(note(1));
    await click(menuItem('Delete'));
    expect(onError).toHaveBeenCalledWith('The note was not deleted');
    expect(texts()).toEqual(['one']);
  });

  it('a move that fails: said; the server’s order when the list can be read, the order before the move when it cannot', async () => {
    await render([task(1, 'one'), task(2, 'two'), task(3, 'three')]);
    // Refused, the list read again: the server's order (here: another's move, 3 first).
    m.moveTask.mockRejectedValueOnce(refused('not found'));
    m.tasks = [task(3, 'three'), task(1, 'one'), task(2, 'two')];
    note(2).focus();
    await act(async () => void key(note(2), 'ArrowUp', { code: 'ArrowUp', altKey: true }));
    expect(onError).toHaveBeenLastCalledWith('The note was not moved: not found');
    expect(texts()).toEqual(['three', 'one', 'two']);

    // The server can't be reached at all: the order goes back to what it was before the move.
    m.moveTask.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    m.fetchTasks.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    note(2).focus();
    await act(async () => void key(note(2), 'ArrowUp', { code: 'ArrowUp', altKey: true }));
    expect(onError).toHaveBeenLastCalledWith('The note was not moved');
    expect(texts()).toEqual(['three', 'one', 'two']);
  });

  it('a refused rename: said, and the editor opens again with the text that was typed', async () => {
    await render([task(1, 'old text')]);
    m.updateTask.mockRejectedValueOnce(refused('text must be text'));
    await click(note(1).querySelector('.wd-task-note-text')!);
    await act(async () => type(field()!, 'my new text'));
    await act(async () => void key(field()!, 'Enter'));
    expect(m.updateTask).toHaveBeenCalledWith(1, { text: 'my new text' });
    expect(onError).toHaveBeenCalledWith('The text was not saved: text must be text');
    expect(field()!.value).toBe('my new text');
    // Saved the second time: the editor closes with the text on the note.
    await act(async () => void key(field()!, 'Enter'));
    expect(field()).toBeNull();
    expect(texts()).toEqual(['my new text']);
  });

  it('a rejecting add: said, and the typed text comes back to the field', async () => {
    await render([task(1, 'older')]);
    m.createTask.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => type(addField(), 'Buy milk'));
    await act(async () => void addField().form!.requestSubmit());
    expect(onError).toHaveBeenCalledWith('The note was not added');
    expect(addField().value).toBe('Buy milk');
    expect(texts()).toEqual(['older']);
  });

  it('a first read that fails: the page says so with a Retry, until a read succeeds', async () => {
    m.fetchTasks.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await render([task(1, 'one')]);
    const failed = () => container.querySelector('.wd-task-load-failed');
    expect(failed()!.textContent).toContain('Couldn’t read the tasks.');
    expect(notes()).toHaveLength(0);
    expect(container.querySelector('.wd-tab-empty:not(.wd-task-load-failed)')).toBeNull();

    m.fetchTasks.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await click([...failed()!.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!);
    expect(failed()).not.toBeNull();
    await click([...failed()!.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!);
    expect(failed()).toBeNull();
    expect(texts()).toEqual(['one']);

    // Later, a refresh that fails keeps the board as it was.
    m.fetchTasks.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => m.sse['tasks-changed']());
    expect(failed()).toBeNull();
    expect(texts()).toEqual(['one']);
  });
});

describe('TasksTab: the keyboard', () => {
  it('arriving, the keyboard is in the quick-add field', async () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    await render([task(1, 'one')]);
    expect(document.activeElement).toBe(addField());
    outside.remove();
  });

  it('↓ / ↑ step through the field and the notes in the order shown; j / k off the field', async () => {
    await render([task(1, 'one'), task(2, 'two'), task(3, 'done', { done: true, doneAt: now })]);
    await click(filterTab('All'));
    addField().focus();
    await act(async () => void key(addField(), 'ArrowDown'));
    expect(document.activeElement).toBe(note(1));
    await act(async () => void key(note(1), 'ArrowDown'));
    expect(document.activeElement).toBe(note(2));
    await act(async () => void key(note(2), 'j'));
    expect(document.activeElement).toBe(note(3)); // the pile follows the board
    await act(async () => void key(note(3), 'k'));
    await act(async () => void key(note(2), 'k'));
    expect(document.activeElement).toBe(note(1));
    await act(async () => void key(note(1), 'ArrowUp'));
    expect(document.activeElement).toBe(addField());
  });

  it('a key typed in the field is the field’s; a modifier, a note being edited or an open menu keep their keys', async () => {
    await render([task(1, 'one'), task(2, 'two')]);
    addField().focus();
    for (const k of ['j', 'k']) {
      const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
      await act(async () => void addField().dispatchEvent(ev));
      expect(ev.defaultPrevented, k).toBe(false);
      expect(document.activeElement).toBe(addField());
    }

    note(1).focus();
    await act(async () => void key(note(1), 'ArrowDown', { shiftKey: true }));
    await act(async () => void key(note(1), 'j', { ctrlKey: true }));
    expect(document.activeElement).toBe(note(1));

    await act(async () => void key(note(1), 'F2'));
    const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    await act(async () => void field()!.dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(false);
    expect(field()).not.toBeNull();
    await act(async () => void key(field()!, 'Escape'));

    // With its menu open, j is the menu's (it steps through the menu's items): never a note's.
    note(1).focus();
    await rightClick(note(1));
    let reached = 0;
    note(2).addEventListener('focus', () => reached++);
    await act(async () => void key(note(1), 'j'));
    expect(reached).toBe(0);
    expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();
  });

  it('Alt+↑ on the first open note and Alt+↓ on the last do nothing', async () => {
    await render([task(1, 'one'), task(2, 'two')]);
    note(1).focus();
    await act(async () => void key(note(1), 'ArrowUp', { code: 'ArrowUp', altKey: true }));
    note(2).focus();
    await act(async () => void key(note(2), 'ArrowDown', { code: 'ArrowDown', altKey: true }));
    expect(m.moveTask).not.toHaveBeenCalled();
    expect(texts()).toEqual(['one', 'two']);
  });
});

describe('TasksTab: editing, adding and moving, as they happen', () => {
  it('leaving the edit field saves the changed text; Esc and the blur that follows it do not', async () => {
    await render([task(1, 'old text'), task(2, 'other')]);
    await click(note(1).querySelector('.wd-task-note-text')!);
    field()!.focus();
    await act(async () => type(field()!, 'left it'));
    await act(async () => field()!.blur());
    expect(m.updateTask).toHaveBeenCalledWith(1, { text: 'left it' });
    expect(texts()).toEqual(['left it', 'other']);

    m.updateTask.mockClear();
    await click(note(2).querySelector('.wd-task-note-text')!);
    const box = field()!;
    box.focus();
    await act(async () => type(box, 'scratch'));
    // Esc, then the blur a field taken away while it has the focus may still send: one act, so the field is still there.
    await act(async () => {
      key(box, 'Escape');
      box.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(m.updateTask).not.toHaveBeenCalled();
    expect(texts()).toEqual(['left it', 'other']);
  });

  it('adding while the filter is Done shows Open, with the new note', async () => {
    await render([task(1, 'finished', { done: true, doneAt: now })]);
    await click(filterTab('Done'));
    await act(async () => type(addField(), 'New one'));
    await act(async () => void addField().form!.requestSubmit());
    expect(filterTab('Open').getAttribute('aria-selected')).toBe('true');
    expect(texts()).toEqual(['New one']);
  });

  it('a move shows the new order before the server answers, and the server’s order once it does', async () => {
    await render([task(1, 'one'), task(2, 'two'), task(3, 'three')]);
    const answer = deferred<{ tasks: TaskItem[] }>();
    m.moveTask.mockReturnValueOnce(answer.promise);
    note(3).focus();
    await act(async () => void key(note(3), 'ArrowUp', { code: 'ArrowUp', altKey: true }));
    expect(texts()).toEqual(['one', 'three', 'two']);
    // The server's list differs (another move landed first): it wins.
    await act(async () => answer.resolve({ tasks: [task(2, 'two'), task(3, 'three'), task(1, 'one')] }));
    expect(texts()).toEqual(['two', 'three', 'one']);
  });

  it('taskSlug is still the page’s to export', () => {
    expect(taskSlug('Fix the Login page!')).toBe('fix-the-login-page');
  });
});
