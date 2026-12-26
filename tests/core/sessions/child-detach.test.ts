import { describe, expect, it, vi } from 'vitest';
import { detachChild, parentOf, setParent } from '../../../src/core/sessions/session-children.js';
import {
  detachAndTell,
  detachedChildNote,
  detachedCoordinatorNote,
  type DetachDeps,
  type SessionRef,
} from '../../../src/core/sessions/child-detach.js';
import { tx } from '../../../src/core/platform/db.js';

/** Move to top level: the link goes (detachChild), then each agent is told and Activity says so (detachAndTell). */

describe('detachChild (state.db)', () => {
  it('lets go of whatever session coordinates it, and says which', () => {
    setParent('d-kid', 'd-boss');
    expect(detachChild('d-kid')).toEqual({ ok: true, parentId: 'd-boss' });
    expect(parentOf('d-kid')).toBeNull();
  });

  it('a session with no coordinator: said so, nothing changed', () => {
    expect(detachChild('d-alone')).toEqual({ ok: false, error: expect.stringContaining('at the top level already') });
  });

  it('an unreadable link goes too (it would keep nothing nested), and is said as none', () => {
    tx((d) => d.prepare('INSERT OR REPLACE INTO session_parents (session_id, data) VALUES (?, ?)').run('d-odd', '{"nope":1}'));
    expect(detachChild('d-odd').ok).toBe(false);
    const left = tx((d) => d.prepare('SELECT 1 FROM session_parents WHERE session_id = ?').get('d-odd'));
    expect(left).toBeUndefined();
  });
});

describe('detachAndTell', () => {
  const ref = (target: string, branch: string, archived = false): SessionRef => ({
    label: `${target} · ${branch}`,
    target,
    branch,
    archived,
  });
  function deps(sessions: Record<string, SessionRef>, post: DetachDeps['post'] = vi.fn(async () => {})) {
    const activity = vi.fn();
    return { post, activity, session: (id: string) => sessions[id] ?? null } satisfies DetachDeps;
  }

  it('tells the child to report to the user, the coordinator that it is out of reach, and Activity', async () => {
    setParent('t-kid', 't-boss');
    const d = deps({ 't-kid': ref('api', 'feat/kid'), 't-boss': ref('api', 'main') });
    const r = await detachAndTell('t-kid', d);
    expect(r).toEqual({ ok: true, parentId: 't-boss', told: { child: true, coordinator: true } });
    expect(parentOf('t-kid')).toBeNull();
    expect(d.post).toHaveBeenCalledWith('t-kid', detachedChildNote('api · main'));
    expect(d.post).toHaveBeenCalledWith('t-boss', detachedCoordinatorNote(ref('api', 'feat/kid')));
    expect(d.activity).toHaveBeenCalledWith(expect.stringContaining('api feat/kid: moved to the top level'), {
      level: 'action',
      sessionId: 't-boss',
    });
  });

  it('the notes say what changes for each', () => {
    expect(detachedChildNote('api · main')).toMatch(/report to the user directly.*not with `dirigent report`/);
    expect(detachedCoordinatorNote(ref('api', 'feat/kid'))).toContain('`dirigent child send` and `finish` no longer reach it');
  });

  it('an archived side gets no note; a note that fails is a warning, and the move stands', async () => {
    setParent('f-kid', 'f-boss');
    const post = vi.fn(async () => {
      throw new Error('queueing the note failed (500)');
    });
    const d = deps({ 'f-kid': ref('api', 'feat/f'), 'f-boss': ref('api', 'main', true) }, post);
    const r = await detachAndTell('f-kid', d);
    expect(r).toEqual({ ok: true, parentId: 'f-boss', told: { child: false, coordinator: false } });
    expect(post).toHaveBeenCalledTimes(1); // the child only: the archived coordinator is not written to
    expect(d.activity).toHaveBeenCalledWith(expect.stringContaining("couldn't tell its agent"), { level: 'warn', sessionId: 'f-kid' });
    expect(parentOf('f-kid')).toBeNull();
  });

  it('refused: an unknown session (404), one with no coordinator (409) — nobody told', async () => {
    const d = deps({ 'n-alone': ref('api', 'feat/alone') });
    expect(await detachAndTell('n-gone', d)).toMatchObject({ ok: false, status: 404 });
    expect(await detachAndTell('n-alone', d)).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining('top level already'),
    });
    expect(d.post).not.toHaveBeenCalled();
    expect(d.activity).not.toHaveBeenCalled();
  });
});
