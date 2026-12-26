/**
 * New worktree as a temporary session: "New worktree" opens a draft in the rail and in the main pane (where a
 * session's terminal would be), not a dialog. A draft is only in this window's memory — it has no folder, no
 * branch and nothing in state.db until Create — so it has its own id space, which no session id can be.
 */

/** What a draft's form says about itself, for its row in the rail. */
export interface DraftSummary {
  project: string;
  branch: string;
  /** Something typed or pasted that a discard would lose. */
  dirty: boolean;
  /** Create is running: the draft can't be thrown away meanwhile. */
  busy: boolean;
}

export interface SessionDraft {
  /** `draft-<n>`, the route's session id while it is open. */
  id: string;
  /** Create was pressed and the request is with the background creation: the form is kept, hidden, until the server answers. */
  creating?: boolean;
  /** The server refused: the form comes back with this. */
  failure?: { message: string };
  /** What the form says now (reported by the form as it changes). */
  summary?: DraftSummary;
  /** What the form starts with (a PR, an issue or a task that asked for it). */
  initial?: {
    target?: string;
    branch?: string;
    base?: string;
    issueKey?: string;
    prompt?: string;
  };
}

const PREFIX = 'draft-';

export function draftId(n: number): string {
  return `${PREFIX}${n}`;
}

/** Whether a route's session id is a draft's (a real session's id is a uuid-like). Pure. */
export function isDraftId(id: string | null | undefined): boolean {
  return !!id && id.startsWith(PREFIX);
}
