import type { Hono } from 'hono';
import { detachAndTell, type DetachDeps } from '../../core/sessions/child-detach.js';
import { findSession } from '../../core/sessions/web-state.js';
import type { DetachWire } from '../../core/api-types.js';

/**
 * A coordinator's sessions (session-children.ts), what only the user does to them from the dashboard:
 *
 *   POST /api/sessions/:id/detach    → DetachWire  (Move to top level: its coordinator lets go; both agents told)
 *
 * Behind `refuseReason` like every route (§1.5); a POST, so no page elsewhere can make the browser do it.
 * `dirigent coordinate --detach` calls it too (the CLI refuses it from an agent's shell but for its own coordinator).
 */
export function mountChildRoutes(
  app: Hono,
  opts: { broadcast: (event: string, data: unknown) => void; activity: DetachDeps['activity']; deps?: Partial<DetachDeps> },
): void {
  const deps: DetachDeps = {
    session: (id) => {
      const s = findSession(id);
      return s
        ? { label: s.title?.trim() || `${s.target} · ${s.branch}`, target: s.target, branch: s.branch, archived: !!s.archivedAt }
        : null;
    },
    // The comment route: typed in once its prompt is empty, or handed over with its next prompt (note-delivery.ts).
    post: async (id, text) => {
      const res = await app.request(`/api/sessions/${encodeURIComponent(id)}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'general', status: 'published', body: text }),
      });
      if (!res.ok) throw new Error(`queueing the note failed (${res.status})`);
    },
    activity: opts.activity,
    ...opts.deps,
  };

  app.post('/api/sessions/:id/detach', async (c) => {
    const r = await detachAndTell(c.req.param('id'), deps);
    if (!r.ok) return c.json({ error: r.error }, r.status);
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ ok: true, parentId: r.parentId, told: r.told } satisfies DetachWire);
  });
}
