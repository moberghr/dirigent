import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { mountChildRoutes } from '../../../src/server/routes/child-routes.js';
import { saveHistory, type WorktreeSession } from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import { parentOf, setParent } from '../../../src/core/sessions/session-children.js';

/** POST /api/sessions/:id/detach: Move to top level, over detachAndTell, with the comment route faked. */

const boss: WorktreeSession = { target: 'api', branch: 'main', isGroup: false, paths: ['/r/api'], createdAt: 'x', lastAccessedAt: 'x' };
const kid: WorktreeSession = { ...boss, branch: 'feat/kid', paths: ['/wt/kid'], title: 'Export' };
const bossId = sessionIdFor(boss);
const kidId = sessionIdFor(kid);

function app() {
  const events: string[] = [];
  const posted: Array<{ id: string; text: string }> = [];
  const activity = vi.fn();
  const a = new Hono();
  mountChildRoutes(a, {
    broadcast: (e) => events.push(e),
    activity,
    deps: { post: async (id, text) => void posted.push({ id, text }) },
  });
  return { a, events, posted, activity };
}
const detach = (a: Hono, id: string) => a.request(`/api/sessions/${id}/detach`, { method: 'POST' });

describe('POST /api/sessions/:id/detach', () => {
  it('moves a child to the top level, tells both agents and the dashboard', async () => {
    saveHistory([boss, kid]);
    setParent(kidId, bossId);
    const { a, events, posted, activity } = app();
    const res = await detach(a, kidId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, parentId: bossId, told: { child: true, coordinator: true } });
    expect(parentOf(kidId)).toBeNull();
    expect(posted.map((p) => p.id)).toEqual([kidId, bossId]);
    expect(posted[1]!.text).toContain('"Export" (api feat/kid)');
    expect(events).toContain('sessions-changed');
    expect(activity).toHaveBeenCalledWith(expect.stringContaining('moved to the top level'), expect.objectContaining({ level: 'action' }));
  });

  it('409 for a session nobody coordinates, 404 for an unknown one; nothing broadcast', async () => {
    saveHistory([boss, kid]);
    const { a, events } = app();
    const res = await detach(a, bossId);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('top level already');
    expect((await detach(a, 'nope')).status).toBe(404);
    expect(events).toEqual([]);
  });
});
