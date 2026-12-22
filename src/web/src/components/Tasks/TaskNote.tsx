import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent } from 'react';
import type { TaskItem } from '../../api/panes.js';
import { displayStatus } from '../../state/session-display.js';
import { tiltOf, type NoteSession } from '../../state/task-board.js';
import { relativeTime } from '../../utils/time.js';
import { Button, TextArea } from '../../ui/index.js';
import { StatusIcon } from '../Dashboard/StatusIcon.js';
import { taskColor, type TaskDesign } from '../../../../core/tasks/task-board.js';

/** Where a dragged note would land, drawn on the note under the pointer: an accent line on that side. */
export type NoteDrop = 'before' | 'after' | null;

export interface TaskNoteProps {
  task: TaskItem;
  design: TaskDesign;
  /** Tilt the sticky notes (Settings, `tasks.tilt`): only Sticky notes tilt. */
  tilt: boolean;
  /** The session its link names (`linkedSession`). */
  session: NoteSession;
  /** Its text is being edited (a click, F2 or Enter on the note, or the menu's Edit text: the page keeps which one). */
  editing: boolean;
  /** The text the editor starts from, when not the note's own (what you typed, after the server refused it). */
  editText?: string | undefined;
  onEdit: () => void;
  onEditEnd: () => void;
  onSave: (text: string) => void;
  /** + : the keyboard to the quick-add field. */
  onAddNote: () => void;
  onDone: () => void;
  onReopen: () => void;
  onOpenSession: (id: string) => void;
  onStart: () => void;
  /** Its menu at (x, y): a right-click, or the keyboard's menu key. */
  onMenu: (x: number, y: number) => void;
  /** Open notes only: being dragged, and where a dragged one would drop on it. */
  dragging?: boolean;
  drop?: NoteDrop;
  onDragStart?: (e: DragEvent<HTMLLIElement>) => void;
  onDragOver?: (e: DragEvent<HTMLLIElement>) => void;
  onDragEnd?: () => void;
}

/**
 * One task as a note: the same markup in all three designs (tasks.css draws Sticky notes, Cards and List from it). Its
 * strip (+ and ✓, or ↶ Reopen once done), its text (React text, never HTML, with its line breaks), and its foot: the
 * session it is linked to or Start a worktree, and its age.
 */
export function TaskNote(p: TaskNoteProps) {
  const { task, design, editing } = p;
  const color = taskColor(task);
  const open = !task.done;
  // Editing ended (Enter, Esc) and the focus went nowhere with the text box: back to the note, for the next key. Not when
  // it ended because you clicked elsewhere (the focus is there).
  const ref = useRef<HTMLLIElement>(null);
  const wasEditing = useRef(editing);
  useEffect(() => {
    const active = document.activeElement;
    if (wasEditing.current && !editing && (!active || active === document.body)) ref.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const style = design === 'sticky' && p.tilt ? ({ '--note-tilt': `${tiltOf(task.id)}deg` } as CSSProperties) : undefined;

  const onKeyDown = (e: KeyboardEvent<HTMLLIElement>) => {
    // The note's own keys, not those of a button or the text box inside it.
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'F2' || e.key === 'Enter') {
      e.preventDefault();
      p.onEdit();
    }
  };

  return (
    <li
      ref={ref}
      className={[
        'wd-task-note',
        `wd-note-${color}`,
        task.done ? 'wd-task-note-done' : '',
        p.dragging ? 'wd-task-note-dragging' : '',
        p.drop ? `wd-task-note-drop-${p.drop}` : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
      tabIndex={0}
      data-task-note={task.id}
      draggable={open && !editing}
      onDragStart={p.onDragStart}
      onDragOver={p.onDragOver}
      onDragEnd={p.onDragEnd}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => {
        e.preventDefault();
        // The keyboard's menu key gives no pointer: open it at the note.
        const r = e.currentTarget.getBoundingClientRect();
        const fromKeys = e.clientX === 0 && e.clientY === 0;
        p.onMenu(fromKeys ? r.left + 16 : e.clientX, fromKeys ? r.top + 16 : e.clientY);
      }}
    >
      <div className="wd-task-note-strip">
        {open ? (
          <>
            <button
              type="button"
              className="wd-task-note-tool wd-task-note-tool-add"
              aria-label="Add a note"
              title="Add a note"
              onClick={p.onAddNote}
            >
              +
            </button>
            <button type="button" className="wd-task-note-tool" aria-label="Mark done" title="Mark done" onClick={p.onDone}>
              ✓
            </button>
          </>
        ) : (
          <button type="button" className="wd-task-note-tool" aria-label="Reopen" title="Reopen" onClick={p.onReopen}>
            ↶
          </button>
        )}
      </div>
      {editing ? (
        <NoteEditor text={p.editText ?? task.text} onEnd={p.onEditEnd} onSave={p.onSave} />
      ) : (
        <p className="wd-task-note-text" title="Click to edit" onClick={p.onEdit}>
          {task.text}
        </p>
      )}
      <div className="wd-task-note-foot">
        <NoteLink session={p.session} open={open} onOpenSession={p.onOpenSession} onStart={p.onStart} />
        <NoteAge task={task} />
      </div>
    </li>
  );
}

/** Edit the text in place: Enter saves, Shift+Enter is a new line, Esc puts it back, leaving the field saves. */
function NoteEditor({ text, onEnd, onSave }: { text: string; onEnd: () => void; onSave: (text: string) => void }) {
  // Mounted each time editing starts: from the task's text then.
  const [draft, setDraft] = useState(text);
  // Once: a field taken away while it has the focus may still say it lost it (Esc must not save after all).
  const ended = useRef(false);
  const end = (save: boolean) => {
    if (ended.current) return;
    ended.current = true;
    onEnd();
    if (save) onSave(draft);
  };
  return (
    <TextArea
      className="wd-task-note-edit"
      aria-label="Task text"
      rows={3}
      value={draft}
      autoFocus
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => end(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          end(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          end(false);
        }
      }}
    />
  );
}

/**
 * The note's session: a live one's status and `target · branch`, a button that opens it; an archived one the same,
 * dashed; a link whose session is gone its stored name, muted, not a button. No link: Start a worktree (open notes).
 */
function NoteLink({
  session,
  open,
  onOpenSession,
  onStart,
}: {
  session: NoteSession;
  open: boolean;
  onOpenSession: (id: string) => void;
  onStart: () => void;
}) {
  if (!session) {
    if (!open) return null;
    return (
      <Button variant="link" tone="inherit" className="wd-task-note-start" onClick={onStart} title="New worktree on todo/<this task>">
        Start a worktree
      </Button>
    );
  }
  if (session.state === 'gone') {
    return (
      <span className="wd-task-note-chip wd-task-note-chip-gone" title="This session no longer exists">
        <span className="wd-task-note-chip-name">{session.name}</span>
      </span>
    );
  }
  const s = session.session;
  const archived = session.state === 'archived';
  return (
    <button
      type="button"
      className={'wd-task-note-chip' + (archived ? ' wd-task-note-chip-archived' : '')}
      title={archived ? 'Open this session (archived)' : 'Open this session'}
      onClick={() => onOpenSession(s.id)}
    >
      <StatusIcon kind={displayStatus(s)} />
      <span className="wd-task-note-chip-name">{session.name}</span>
    </button>
  );
}

/** "3h" since it was written; "done 2h" once finished. The full time is its tooltip. */
function NoteAge({ task }: { task: TaskItem }) {
  const at = task.done && task.doneAt ? task.doneAt : task.createdAt;
  const ago = relativeTime(at);
  if (!ago) return null;
  const when = new Date(at).toLocaleString();
  return (
    <span className="wd-task-note-age" title={task.done ? `Done ${when}` : `Written ${when}`}>
      {task.done ? `done ${ago}` : ago}
    </span>
  );
}
