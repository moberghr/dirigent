import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent } from 'react';
import type { SessionSummary } from '../../../api/client.js';
import { createTask, deleteTask, fetchTasks, moveTask, updateTask, type TaskItem } from '../../../api/panes.js';
import { useSse } from '../../../api/events.js';
import { setTaskBoard, useTaskBoard } from '../../../state/appearance.js';
import { keyLabel, useKeyCommand } from '../../../state/keyboard.js';
import {
  beforeIdForDrop,
  dropBefore,
  failureText,
  linkedSession,
  noteMenu,
  shownTasks,
  taskCounts,
  type NoteMenuContext,
  type TaskFilter,
} from '../../../state/task-board.js';
import { Button, Input, Menu, PageHeader, Segmented, SectionTitle, type MenuEntry } from '../../../ui/index.js';
import { focusStep, menuStep } from '../../../ui/Menu.js';
import { LinkSessionDialog } from '../../Tasks/LinkSessionDialog.js';
import { TaskNote } from '../../Tasks/TaskNote.js';
import { orderAfterMove, TASK_DESIGNS } from '../../../../../core/tasks/task-board.js';

interface Props {
  sessions: SessionSummary[];
  onOpenSession: (id: string) => void;
  /** Start a worktree from this task (DashboardApp opens New worktree and links the task when it is created). */
  onStart: (task: TaskItem) => void;
  /** Tell the user a change failed (DashboardApp's toast). */
  onError: (text: string) => void;
}

// The slug Start a worktree names its branch with: state/task-board.ts has it (pure); the page's name for it stays.
export { taskSlug } from '../../../state/task-board.js';

const FILTER_LABEL: Record<TaskFilter, string> = { open: 'Open', done: 'Done', all: 'All' };

/** The note with the keyboard's focus, if one has it. */
function focusedNoteId(): number | null {
  const at = (document.activeElement as HTMLElement | null)?.closest?.('[data-task-note]')?.getAttribute('data-task-note');
  return at ? Number(at) : null;
}

/** A note on the page by its id. */
function noteEl(id: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-task-note="${id}"]`);
}

/**
 * The Tasks page: every task as a note on a board, in one of three designs (Sticky notes, Cards, List: the Design menu,
 * `tasks.design`). Quick add puts a note first; drag or Alt+↑ / Alt+↓ reorder the open ones; a right-click (or the menu
 * key) opens a note's menu. Open / Done / All picks what is shown; done notes are the pile under the board.
 *
 * The keyboard: arriving, it is in the quick-add field; ↓ / ↑ (and j / k off the field) step through the field and the
 * notes in the order shown. A change that fails is said (`onError`) and the board shows what the server holds.
 */
export function TasksTab({ sessions, onOpenSession, onStart, onError }: Props) {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  /** The first read failed: the page says so, with a Retry, until a read succeeds. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [filter, setFilter] = useState<TaskFilter>('open');
  const [draft, setDraft] = useState('');
  /** The note being edited, and the text its editor starts from when not the note's (a rename the server refused). */
  const [editing, setEditing] = useState<{ id: number; text?: string } | null>(null);
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const [designMenu, setDesignMenu] = useState<{ x: number; y: number } | null>(null);
  const [linkingId, setLinkingId] = useState<number | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ id: number; before: boolean } | null>(null);
  const addRef = useRef<HTMLInputElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const designRef = useRef<HTMLButtonElement>(null);
  /** A note to give the focus back to once the board is drawn again (a moved note is taken out and put back). */
  const refocus = useRef<number | null>(null);
  const { design, tilt } = useTaskBoard();

  /** Read the list; the promise rejects when the read fails (the caller decides what the page shows then). */
  const read = useCallback(
    () =>
      fetchTasks().then((r) => {
        setTasks(r.tasks);
        setLoaded(true);
        setLoadFailed(false);
      }),
    [],
  );
  const refresh = useCallback(() => {
    read().catch(() => {
      // Before the first list: the page says it could not read it (Retry). After it: the board stays as it was.
      setLoadFailed(true);
    });
  }, [read]);
  useEffect(refresh, [refresh]);
  useSse('/events', { events: { 'tasks-changed': refresh } });

  // Arriving (the tab, `g t`, Go to Tasks), the keyboard is in the quick-add field, as Reviews puts it on its first row:
  // from wherever it was, a terminal too (the key that brought you here was the dispatcher's, not typed into it).
  useEffect(() => addRef.current?.focus(), []);

  useEffect(() => {
    const id = refocus.current;
    if (id === null) return;
    refocus.current = null;
    noteEl(id)?.focus();
  }, [tasks]);

  /**
   * Send a change; the answer is the list as it now stands. A failed one is said (with the server's reason when it gave
   * one) and the page shows the truth: the list read again, or, when that read fails too, the list as it was before the
   * change was shown (`before`: a move shows its new order at once).
   */
  const apply = useCallback(
    (req: Promise<{ tasks: TaskItem[] }>, fail = 'The task was not changed', before?: TaskItem[]) => {
      req.then(
        (r) => setTasks(r.tasks),
        (err: unknown) => {
          onError(failureText(fail, err));
          read().catch(() => {
            if (before) setTasks(before);
          });
        },
      );
    },
    [read, onError],
  );

  async function submitAdd(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    try {
      const r = await createTask(text);
      setTasks(r.tasks);
      // A new note is open: the page shows it whatever the filter.
      setFilter((f) => (f === 'done' ? 'open' : f));
    } catch (err) {
      // Not added: said, and the text comes back to the field, unless something new was typed meanwhile.
      onError(failureText('The note was not added', err));
      setDraft((d) => d || text);
    }
  }

  const rename = (t: TaskItem, text: string) => {
    const next = text.trim();
    if (!next || next === t.text) return;
    updateTask(t.id, { text: next }).then(
      (r) => setTasks(r.tasks),
      (err: unknown) => {
        // Not saved: said, and the editor opens again with what was typed (unless another note is being edited now).
        onError(failureText('The text was not saved', err));
        setEditing((e) => e ?? { id: t.id, text: next });
        read().catch(() => {
          // The board was not changed for the rename: it stays as it was.
        });
      },
    );
  };

  /** Move an open note before another (null: to the end): at once on the page, then as the server has it. */
  const move = useCallback(
    (id: number, beforeId: number | null) => {
      const openIds = tasks.filter((t) => !t.done).map((t) => t.id);
      const next = orderAfterMove(openIds, id, beforeId);
      if (!next || next.join() === openIds.join()) return;
      const byId = new Map(tasks.map((t) => [t.id, t]));
      setTasks([...next.map((x) => byId.get(x)!), ...tasks.filter((t) => t.done)]);
      apply(moveTask(id, beforeId), 'The note was not moved', tasks);
    },
    [tasks, apply],
  );

  // Alt+↑ / Alt+↓ (by default: `row.move-up` / `row.move-down`) move the focused open note one place. No note has the
  // focus: not ours (false), so the rail still gets the key.
  const moveFocused = (delta: -1 | 1) => () => {
    const id = focusedNoteId();
    const openIds = tasks.filter((t) => !t.done).map((t) => t.id);
    const i = id === null ? -1 : openIds.indexOf(id);
    if (id === null || i < 0) return false;
    const to = i + delta;
    if (to < 0 || to >= openIds.length) return;
    refocus.current = id;
    move(id, delta < 0 ? openIds[to] : (openIds[to + 1] ?? null));
  };
  useKeyCommand('row.move-up', moveFocused(-1));
  useKeyCommand('row.move-down', moveFocused(1));

  // ↓ / ↑ (j / k off the field: they are typing there) step through the quick-add field and the notes in the order
  // shown, as the old panel did: from the field or a note only (a note's text being edited is a text box), never with a
  // modifier held (Alt+↑ / Alt+↓ move a note), nor while a menu or the dialog is open.
  const onPageKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.shiftKey || menu || designMenu || linkingId !== null) return;
    const t = e.target as HTMLElement;
    const inAdd = t === addRef.current;
    if (!inAdd && !t.matches('[data-task-note]')) return;
    const step = menuStep(e);
    if (!step || (inAdd && e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const add = addRef.current;
    const stops = [...(add ? [add] : []), ...(pageRef.current?.querySelectorAll<HTMLElement>('[data-task-note]') ?? [])];
    e.preventDefault();
    focusStep(stops, step);
  };

  const counts = useMemo(() => taskCounts(tasks), [tasks]);
  const shown = useMemo(() => shownTasks(tasks, filter), [tasks, filter]);
  const openIds = useMemo(() => shown.open.map((t) => t.id), [shown]);

  const ctx: NoteMenuContext = {
    sessions,
    start: onStart,
    link: (t) => setLinkingId(t.id),
    openSession: onOpenSession,
    unlink: (t) => apply(updateTask(t.id, { session: null }), 'The note was not unlinked'),
    edit: (t) => setEditing({ id: t.id }),
    color: (t, color) => apply(updateTask(t.id, { color }), 'The colour was not changed'),
    done: (t) => apply(updateTask(t.id, { done: true }), 'The note was not marked done'),
    reopen: (t) => apply(updateTask(t.id, { done: false }), 'The note was not reopened'),
    remove: (t) => apply(deleteTask(t.id), 'The note was not deleted'),
  };

  const endDrag = () => {
    setDragId(null);
    setDrop(null);
  };
  const dragHandlers = (t: TaskItem) => ({
    dragging: dragId === t.id,
    drop: drop?.id === t.id ? (drop.before ? ('before' as const) : ('after' as const)) : null,
    onDragStart: (e: DragEvent<HTMLLIElement>) => {
      setMenu(null);
      setDragId(t.id);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(t.id));
    },
    onDragOver: (e: DragEvent<HTMLLIElement>) => {
      if (dragId === null) return;
      e.preventDefault();
      // Over itself: it would stay where it is, so no line.
      if (t.id === dragId) {
        if (drop) setDrop(null);
        return;
      }
      const before = dropBefore(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY, design);
      if (drop?.id !== t.id || drop.before !== before) setDrop({ id: t.id, before });
    },
    onDragEnd: endDrag,
  });
  // A release does what the line shows. The list takes the drop, not the note under the pointer: between notes there is none.
  const applyDrop = () => {
    if (dragId !== null && drop) move(dragId, beforeIdForDrop(openIds, drop.id, drop.before));
    endDrag();
  };

  const noteProps = (t: TaskItem) => ({
    task: t,
    design,
    tilt,
    session: linkedSession(t, sessions),
    editing: editing?.id === t.id,
    editText: editing?.id === t.id ? editing.text : undefined,
    onEdit: () => setEditing({ id: t.id }),
    onEditEnd: () => setEditing(null),
    onSave: (text: string) => rename(t, text),
    onAddNote: () => addRef.current?.focus(),
    onDone: () => ctx.done(t),
    onReopen: () => ctx.reopen(t),
    onOpenSession,
    onStart: () => onStart(t),
    onMenu: (x: number, y: number) => setMenu({ id: t.id, x, y }),
  });

  const menuTask = menu ? tasks.find((t) => t.id === menu.id) : undefined;
  const linking = linkingId === null ? undefined : tasks.find((t) => t.id === linkingId);
  const designItems: MenuEntry[] = [
    ...TASK_DESIGNS.map((d) => ({ label: d.label, checked: design === d.id, run: () => setTaskBoard({ design: d.id }) })),
    ...(design === 'sticky' ? [{ label: 'Tilt the notes', checked: tilt, separated: true, run: () => setTaskBoard({ tilt: !tilt }) }] : []),
  ];
  const goKey = keyLabel('go.tasks');
  const nothingShown = shown.open.length === 0 && shown.done.length === 0;

  return (
    <div className="wd-dash-tab-pane wd-tab-tasks" onKeyDown={onPageKey}>
      <PageHeader compact title="Tasks">
        <Segmented
          kind="tabs"
          label="Show"
          className="wd-task-filter"
          value={filter}
          onChange={setFilter}
          options={(['open', 'done', 'all'] as const).map((f) => ({ value: f, label: `${FILTER_LABEL[f]} · ${counts[f]}` }))}
        />
        <Button
          ref={designRef}
          size="sm"
          className="wd-task-design"
          aria-haspopup="menu"
          aria-expanded={!!designMenu}
          // A click on it while its menu is open closes it (the menu's own outside-click handler would otherwise close
          // it and this reopen it), as the session's ⋯ and the theme button do.
          onMouseDown={(e) => {
            if (designMenu) e.stopPropagation();
          }}
          onClick={(e) => {
            if (designMenu) return setDesignMenu(null);
            const r = e.currentTarget.getBoundingClientRect();
            setDesignMenu({ x: r.right, y: r.bottom + 4 });
          }}
        >
          Design ▾
        </Button>
      </PageHeader>
      <div className="wd-task-page" ref={pageRef}>
        <form className="wd-task-add" onSubmit={submitAdd}>
          <Input
            ref={addRef}
            className="wd-task-add-field"
            aria-label="New task"
            placeholder="Jot a task and press Enter…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" variant="primary" disabled={!draft.trim()}>
            Add note
          </Button>
          <span className="wd-task-add-hint">
            Right-click a note for more · drag to reorder
            {goKey && (
              <>
                {' · '}
                <kbd>{goKey}</kbd> comes back here
              </>
            )}
          </span>
        </form>
        {!loaded && loadFailed ? (
          <div className="wd-tab-empty wd-task-load-failed" role="alert">
            Couldn’t read the tasks.{' '}
            <Button size="sm" onClick={refresh}>
              Retry
            </Button>
          </div>
        ) : loaded && nothingShown ? (
          <div className="wd-tab-empty">
            {tasks.length === 0
              ? 'No tasks yet. Add one above, or `dirigent todo add <text>` from a terminal.'
              : filter === 'done'
                ? 'Nothing done yet.'
                : 'No open tasks — Done shows the finished ones.'}
          </div>
        ) : (
          <>
            {shown.open.length > 0 && (
              <ul
                className={`wd-task-board wd-task-board-${design}`}
                aria-label="Open tasks"
                onDragOver={(e) => {
                  // Anywhere on the board while a note is dragged (between notes too): keep the drop allowed.
                  if (dragId !== null && drop) e.preventDefault();
                }}
                onDragLeave={(e) => {
                  // Off the board: no line, and a release there moves nothing. Told by where the pointer is (see the rail).
                  if (dragId === null) return;
                  const r = e.currentTarget.getBoundingClientRect();
                  if (e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom) setDrop(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  applyDrop();
                }}
              >
                {shown.open.map((t) => (
                  <TaskNote key={t.id} {...noteProps(t)} {...dragHandlers(t)} />
                ))}
              </ul>
            )}
            {shown.done.length > 0 && (
              <>
                <SectionTitle className="wd-task-pile-title">Done · {shown.done.length}</SectionTitle>
                <ul className={`wd-task-board wd-task-board-${design} wd-task-pile`} aria-label="Done tasks">
                  {shown.done.map((t) => (
                    <TaskNote key={t.id} {...noteProps(t)} />
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
      {menu && menuTask && (
        <Menu
          x={menu.x}
          y={menu.y}
          items={noteMenu(menuTask, ctx)}
          onClose={() => {
            const id = menu.id;
            setMenu(null);
            noteEl(id)?.focus();
          }}
        />
      )}
      {designMenu && (
        <Menu
          x={designMenu.x}
          y={designMenu.y}
          anchor="right"
          items={designItems}
          onClose={() => {
            setDesignMenu(null);
            designRef.current?.focus();
          }}
        />
      )}
      {linking && (
        <LinkSessionDialog
          sessions={sessions}
          link={linking.link}
          onClose={() => setLinkingId(null)}
          onPick={(id) => {
            setLinkingId(null);
            apply(updateTask(linking.id, { session: id }), 'The note was not linked');
          }}
        />
      )}
    </div>
  );
}
