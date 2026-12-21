import { detachChild } from './session-children.js';

/**
 * Moving a child session to the top level, and who is told (session-children.ts `detachChild`; the rail's "Move to top
 * level", `POST /api/sessions/:id/detach`, `dirigent coordinate --detach`).
 *
 * The link goes first; then, best effort, each side's agent gets a note (a published comment: typed in once its
 * prompt is empty, or handed over with its next prompt — never started for it) and the coordinator's Activity says
 * so. A note that fails is said in Activity, and the move stands: it is what you asked for.
 */

export interface SessionRef {
  label: string;
  target: string;
  branch: string;
  archived: boolean;
}

export interface DetachDeps {
  /** The session for an id, or null when it is gone. */
  session: (id: string) => SessionRef | null;
  /** Hand its agent a note (the comment route's published comment); throws when it could not be queued. */
  post: (id: string, text: string) => Promise<void>;
  /** A line in Activity, linked to the session. */
  activity: (text: string, opts: { level: 'action' | 'warn'; sessionId?: string }) => void;
}

export type DetachOutcome =
  { ok: true; parentId: string; told: { child: boolean; coordinator: boolean } } | { ok: false; status: 404 | 409; error: string };

/** What the child's agent is told: it answers to you now, not by `dirigent report`. Work's words. Pure. */
export function detachedChildNote(parentLabel: string): string {
  return (
    `work: this session was moved to the top level: "${parentLabel}" no longer coordinates it. ` +
    'From now on report to the user directly, in your replies here — not with `dirigent report`, which has no one to reach.'
  );
}

/** What the coordinator's agent is told: the child is out of its reach. Work's words. Pure. */
export function detachedCoordinatorNote(child: Pick<SessionRef, 'label' | 'target' | 'branch'>): string {
  return (
    `work: the session "${child.label}" (${child.target} ${child.branch}) you started was moved to the top level: ` +
    '`dirigent child send` and `finish` no longer reach it, and it reports to the user, not to you. ' +
    'Leave its part to the user unless they say otherwise.'
  );
}

export async function detachAndTell(childId: string, deps: DetachDeps): Promise<DetachOutcome> {
  const child = deps.session(childId);
  if (!child) return { ok: false, status: 404, error: 'unknown session' };
  const r = detachChild(childId);
  if (!r.ok) return { ok: false, status: 409, error: r.error };
  const parent = deps.session(r.parentId);
  const name = `${child.target} ${child.branch}`;
  const tell = async (id: string, who: SessionRef | null, text: string): Promise<boolean> => {
    // An archived (or gone) session's agent is stopped: a note would wait for a Restore to say something stale.
    if (!who || who.archived) return false;
    try {
      await deps.post(id, text);
      return true;
    } catch (err) {
      deps.activity(
        `${who.target} ${who.branch}: couldn't tell its agent that ${name} moved to the top level (${(err as Error).message})`,
        {
          level: 'warn',
          sessionId: id,
        },
      );
      return false;
    }
  };
  const toChild = await tell(childId, child, detachedChildNote(parent?.label ?? 'the session that started it'));
  const toParent = await tell(r.parentId, parent, detachedCoordinatorNote(child));
  deps.activity(`${name}: moved to the top level${parent ? ` — ${parent.target} ${parent.branch} no longer coordinates it` : ''}`, {
    level: 'action',
    sessionId: parent ? r.parentId : childId,
  });
  return { ok: true, parentId: r.parentId, told: { child: toChild, coordinator: toParent } };
}
