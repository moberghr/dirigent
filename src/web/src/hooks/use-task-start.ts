import { useCallback, useMemo, useRef } from 'react';
import { updateTask, type TaskItem } from '../api/panes.js';
import { failureText, taskSlug } from '../state/task-board.js';

/**
 * Start a worktree from a task, and link the task to it once it exists. DashboardApp holds it, since New worktree is
 * its dialog: `start` remembers the task and opens the dialog on `todo/<slug>`; `created` (the dialog's onCreated) links
 * the remembered task to the new session; `forget` (the dialog closed without creating) drops it. A link that fails is
 * said (`onError`, DashboardApp's toast): the worktree is made, the note stays unlinked.
 */
export function useTaskStart(openNew: (initial: { branch: string }) => void, onError: (text: string) => void) {
  const pending = useRef<number | null>(null);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const start = useCallback(
    (task: TaskItem) => {
      pending.current = task.id;
      openNew({ branch: 'todo/' + taskSlug(task.text) });
    },
    [openNew],
  );
  const created = useCallback((sessionId: string) => {
    const id = pending.current;
    pending.current = null;
    if (id === null) return;
    updateTask(id, { session: sessionId }).catch((err: unknown) =>
      errorRef.current(failureText('The worktree was created, but the note was not linked to it', err)),
    );
  }, []);
  const forget = useCallback(() => {
    pending.current = null;
  }, []);
  return useMemo(() => ({ start, created, forget }), [start, created, forget]);
}
