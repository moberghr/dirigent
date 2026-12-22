import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Hono } from 'hono';
import { mountPanesRoutes } from '../../../src/server/routes/panes-routes.js';
import { DEFAULT_PROMPTS } from '../../../src/core/sessions/saved-prompts.js';
import type { PromptsResponse } from '../../../src/core/api-types.js';
import { upsertSession } from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import { closeDb } from '../../../src/core/platform/db.js';
import { addTask, completeTask, getTasks, type Task } from '../../../src/core/tasks.js';

let home: string;
let app: Hono;
let events: string[];
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'panes-routes-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  fs.mkdirSync(path.join(home, '.work'));
  app = new Hono();
  events = [];
  mountPanesRoutes(app, { broadcast: (event) => events.push(event) });
});
afterEach(() => {
  closeDb(); // state.db is open in the temp home: close it before the folder goes
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});
const writeConfig = (extra: Record<string, unknown>) =>
  fs.writeFileSync(
    path.join(home, '.work', 'config.json'),
    JSON.stringify({ worktreesRoot: home, repos: {}, groups: {}, copyFiles: [], ...extra }),
  );
const prompts = async () => (await (await app.request('/api/prompts')).json()) as PromptsResponse;

describe('GET /api/prompts', () => {
  it('the built-in prompts until config.json has its own', async () => {
    writeConfig({});
    expect(await prompts()).toEqual({ prompts: DEFAULT_PROMPTS, configured: false });
    writeConfig({ prompts: [{ label: 'Lint', prompt: 'npm run lint', repos: ['api'] }, { label: '' }] });
    expect(await prompts()).toEqual({ prompts: [{ label: 'Lint', prompt: 'npm run lint', repos: ['api'] }], configured: true });
  });

  it('works with no config at all', async () => {
    expect((await prompts()).prompts).toEqual(DEFAULT_PROMPTS);
  });
});

describe('the tasks routes', () => {
  const call = (method: string, url: string, body?: unknown) =>
    app.request(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const patch = (id: number, body: unknown) => call('PATCH', `/api/tasks/${id}`, body);
  const move = (id: number, body: unknown) => call('POST', `/api/tasks/${id}/move`, body);
  const listed = async () => ((await (await call('GET', '/api/tasks')).json()) as { tasks: Task[] }).tasks;
  const session = async () => {
    await upsertSession('api', false, 'feat/linked', [path.join(home, 'wt')]);
    return sessionIdFor({ target: 'api', branch: 'feat/linked' });
  };

  it('POST takes a colour, and a bad one is a 400 that adds nothing', async () => {
    const res = await call('POST', '/api/tasks', { text: 'Pink one', color: 'pink' });
    expect(res.status).toBe(200);
    const { task } = (await res.json()) as { task: Task };
    expect(task.color).toBe('pink');
    expect((await listed()).map((t) => t.color)).toEqual(['pink']);

    expect((await call('POST', '/api/tasks', { text: 'Teal one', color: 'teal' })).status).toBe(400);
    expect(await listed()).toHaveLength(1);
    expect(events).toEqual(['tasks-changed']);
  });

  it('PATCH takes a colour; a bad one is a 400 that changes nothing, whatever else the body carried', async () => {
    const t = await addTask('Keep me');
    expect((await (await patch(t.id, { color: 'blue' })).json()).task.color).toBe('blue');
    events.length = 0;

    expect((await patch(t.id, { text: 'Changed', done: true, color: 'teal' })).status).toBe(400);
    expect(getTasks()[0]).toMatchObject({ text: 'Keep me', done: false, color: 'blue' });
    expect(events).toEqual([]);
  });

  it('PATCH links a task to a session it finds by id, and null takes the link off', async () => {
    const id = await session();
    const t = await addTask('Link me');
    const linked = (await (await patch(t.id, { session: id })).json()) as { task: Task; tasks: Task[] };
    expect(linked.task.link).toBe('api:feat/linked');
    expect(linked.tasks[0].link).toBe('api:feat/linked');

    const unlinked = (await (await patch(t.id, { session: null })).json()) as { task: Task };
    expect(unlinked.task.link).toBeUndefined();
    expect(getTasks()[0].link).toBeUndefined();
  });

  it('an unknown session is a 404 that changes nothing: not even the text or the done flag of the same request', async () => {
    const t = await addTask('Stay as you are', 'api:feat/before', 'green');
    events.length = 0;
    const res = await patch(t.id, { text: 'Changed', done: true, color: 'pink', session: 'no-such-session' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'unknown session' });
    expect(getTasks()[0]).toMatchObject({ text: 'Stay as you are', done: false, color: 'green', link: 'api:feat/before' });
    expect(events).toEqual([]);
  });

  it('a link is stored only from a session id: text the page sends as a link or a path is not kept', async () => {
    const t = await addTask('No link yet');
    await patch(t.id, { link: 'evil:somewhere', session: undefined, text: 'Still no link' });
    expect(getTasks()[0].link).toBeUndefined();
    expect((await patch(t.id, { session: 'api:feat/linked' })).status).toBe(404); // a name is not an id
    expect(getTasks()[0].link).toBeUndefined();
  });

  it('PATCH of a task that is not there is a 404', async () => {
    const id = await session();
    expect((await patch(99, { color: 'blue' })).status).toBe(404);
    expect((await patch(99, { session: id })).status).toBe(404);
    expect(events).toEqual([]);
  });

  it('PATCH done:false on a done task reopens it first in the list, with one tasks-changed', async () => {
    const a = await addTask('a');
    const b = await addTask('b');
    expect((await patch(a.id, { done: true })).status).toBe(200);
    expect((await listed()).map((t) => t.id)).toEqual([b.id, a.id]);
    events.length = 0;

    const res = await patch(a.id, { done: false });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { task: Task; tasks: Task[] };
    expect(body.task).toMatchObject({ id: a.id, done: false });
    expect(body.tasks.map((t) => t.id)).toEqual([a.id, b.id]);
    expect((await listed()).map((t) => t.id)).toEqual([a.id, b.id]);
    expect(events).toEqual(['tasks-changed']);
  });

  it('PATCH done:false on a task that is already open leaves it where it is', async () => {
    const a = await addTask('a');
    const b = await addTask('b');
    const c = await addTask('c');
    expect((await patch(a.id, { done: false })).status).toBe(200);
    expect((await listed()).map((t) => t.id)).toEqual([c.id, b.id, a.id]);
  });

  it('an empty PATCH answers the task unchanged and broadcasts nothing; of a task that is not there, a 404', async () => {
    const t = await addTask('As it is', 'api:main', 'pink');
    events.length = 0;
    const res = await patch(t.id, {});
    expect(res.status).toBe(200);
    const body = (await res.json()) as { task: Task; tasks: Task[] };
    expect(body.task).toEqual(t);
    expect(getTasks()).toEqual([t]);
    expect((await patch(99, {})).status).toBe(404);
    expect(events).toEqual([]);
  });

  it('POST keeps a link as the text it is sent (it is not looked up as a session)', async () => {
    const res = await call('POST', '/api/tasks', { text: 'Linked by hand', link: 'anything:at/all' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { task: Task }).task.link).toBe('anything:at/all');
    expect(getTasks()[0].link).toBe('anything:at/all');
    expect((await call('POST', '/api/tasks', { text: 'x', link: 42 })).status).toBe(400);
  });

  it('POST /move puts an open task before another, and answers the task and the list as it now stands', async () => {
    const a = await addTask('a');
    const b = await addTask('b');
    const c = await addTask('c');
    expect((await listed()).map((t) => t.text)).toEqual(['c', 'b', 'a']);

    const res = await move(a.id, { before: c.id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { task: Task; tasks: Task[] };
    expect(body.task.id).toBe(a.id);
    expect(body.tasks.map((t) => t.text)).toEqual(['a', 'c', 'b']);
    expect((await listed()).map((t) => t.text)).toEqual(['a', 'c', 'b']);

    const last = (await (await move(a.id, { before: null })).json()) as { tasks: Task[] };
    expect(last.tasks.map((t) => t.id)).toEqual([c.id, b.id, a.id]);
    expect(events).toEqual(['tasks-changed', 'tasks-changed']);
  });

  it('a move of a task that is not open (done, or not there) is a 404 that changes nothing; a bad body is a 400', async () => {
    const a = await addTask('a');
    const b = await addTask('b');
    await completeTask(a.id);
    const before = getTasks();
    expect((await move(a.id, { before: b.id })).status).toBe(404);
    expect((await move(99, { before: null })).status).toBe(404);
    expect((await move(b.id, { before: 'a' })).status).toBe(400);
    expect((await move(b.id, {})).status).toBe(400);
    expect(getTasks()).toEqual(before);
    expect(events).toEqual([]);
  });

  it('every mutating route broadcasts tasks-changed, and a GET changes and says nothing', async () => {
    const id = await session();
    await listed();
    expect(events).toEqual([]);

    const { task } = (await (await call('POST', '/api/tasks', { text: 'x' })).json()) as { task: Task };
    await patch(task.id, { color: 'purple' });
    await patch(task.id, { session: id });
    await move(task.id, { before: null });
    await call('DELETE', `/api/tasks/${task.id}`);
    expect(events).toEqual(Array(5).fill('tasks-changed'));
  });
});
