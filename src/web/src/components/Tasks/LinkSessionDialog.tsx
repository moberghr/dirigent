import { useMemo, useState } from 'react';
import type { SessionSummary } from '../../api/client.js';
import { displayStatus } from '../../state/session-display.js';
import { sessionsMatching } from '../../state/task-board.js';
import { Button, Input, ListRow } from '../../ui/index.js';
import { Dialog } from '../../ui/Dialog.js';
import { StatusIcon } from '../Dashboard/StatusIcon.js';
import { parseTaskLink } from '../../../../core/tasks/task-board.js';

/**
 * Link to a session…: pick one of the live sessions for a note. What goes to the server is the session's id; it finds
 * the session and stores its `target:branch`. The note's current session is marked.
 */
export function LinkSessionDialog({
  sessions,
  link,
  onPick,
  onClose,
}: {
  sessions: readonly SessionSummary[];
  /** The note's link now (`target:branch`), to mark its session. */
  link?: string;
  onPick: (sessionId: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const shown = useMemo(() => sessionsMatching(sessions, query), [sessions, query]);
  const at = parseTaskLink(link);
  return (
    <Dialog
      title={link ? 'Link to another session' : 'Link to a session'}
      size="md"
      className="wd-task-link-dialog"
      onClose={onClose}
      footer={<Button onClick={onClose}>Cancel</Button>}
    >
      <Input
        className="wd-task-link-filter"
        aria-label="Filter sessions"
        placeholder="Filter by repo, branch or title…"
        value={query}
        autoFocus
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          // Enter takes the first one shown (type until it is the one you want).
          if (e.key === 'Enter' && shown[0]) {
            e.preventDefault();
            onPick(shown[0].id);
          }
        }}
      />
      {shown.length === 0 ? (
        <p className="wd-task-link-empty">{query.trim() ? 'No session matches.' : 'No live sessions.'}</p>
      ) : (
        <ul className="wd-task-link-list" aria-label="Sessions">
          {shown.map((s) => (
            <li key={s.id}>
              <ListRow
                className="wd-task-link-row"
                active={!!at && at.target === s.target && at.branch === s.branch}
                title={
                  // Its status centred on the name's line (the dialog's own class: ListRow is not restyled).
                  <span className="wd-task-link-row-name">
                    <StatusIcon kind={displayStatus(s)} />
                    <span className="wd-mono wd-task-link-row-branch">{`${s.target} · ${s.branch}`}</span>
                  </span>
                }
                meta={s.title || undefined}
                onClick={() => onPick(s.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
