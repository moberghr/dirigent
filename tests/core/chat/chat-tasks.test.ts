import { describe, expect, it } from 'vitest';
import type { ChatTaskNews } from '../../../src/core/agents/types.js';
import { TASKS_KEPT, type ChatTask } from '../../../src/core/chat/chat-live.js';
import { ended, withBackground, withNews } from '../../../src/core/chat/chat-tasks.js';

/** What an agent in Chat runs, kept from what it says of it (core/chat/chat-tasks.ts). */

const T0 = '2026-12-24T09:00:00.000Z';
const T1 = '2026-12-24T09:01:00.000Z';
const start = (tasks: readonly ChatTask[], id: string, news: ChatTaskNews = {}, now = T0) =>
  withNews(tasks, id, { kind: 'shell', name: id, background: false, ...news }, { starts: true, now });
const say = (tasks: readonly ChatTask[], id: string, news: ChatTaskNews, now = T1) => withNews(tasks, id, news, { now });
const listed = (tasks: readonly ChatTask[], ids: string[], before: string[] = [], now = T1) =>
  withBackground(
    tasks,
    ids.map((id) => ({ id, news: { kind: 'shell', name: id, background: true } })),
    { before: new Set(before), now },
  );

describe('one of them', () => {
  it('starts, does something, and ends: then it does nothing any more, and has a time', () => {
    let tasks = start([], 'a', { toolId: 'toolu_1' });
    expect(tasks).toEqual([{ id: 'a', kind: 'shell', name: 'a', toolId: 'toolu_1', background: false, is: 'running', startedAt: T0 }]);
    tasks = say(tasks, 'a', { now: 'Reading', tokens: 10 });
    expect(tasks[0]).toMatchObject({ is: 'running', now: 'Reading', tokens: 10, name: 'a' });
    tasks = say(tasks, 'a', { is: 'done' });
    expect(tasks[0]).toMatchObject({ is: 'done', endedAt: T1, tokens: 10 });
    expect(tasks[0]).not.toHaveProperty('now');
  });

  it('news of one that was never said to start changes nothing', () => {
    const tasks = start([], 'a');
    expect(say(tasks, 'b', { now: 'x' })).toBe(tasks);
  });

  it('it says when it started and ended itself, where it does; and may say later how', () => {
    let tasks = start([], 'a', { startedAt: '2026-12-24T08:00:00.000Z' });
    tasks = say(tasks, 'a', { is: 'stopped', endedAt: '2026-12-24T08:30:00.000Z' });
    tasks = say(tasks, 'a', { is: 'failed' });
    expect(tasks[0]).toMatchObject({ startedAt: '2026-12-24T08:00:00.000Z', endedAt: '2026-12-24T08:30:00.000Z', is: 'failed' });
  });

  it('one that had ended and starts again is a new one, last on the list', () => {
    let tasks = start(start([], 'a', { tokens: 9 }), 'b');
    tasks = say(tasks, 'a', { is: 'done' });
    tasks = start(tasks, 'a', { name: 'again' }, T1);
    expect(tasks.map((t) => t.id)).toEqual(['b', 'a']);
    expect(tasks[1]).toEqual({ id: 'a', kind: 'shell', name: 'again', background: false, is: 'running', startedAt: T1 });
  });
});

describe('all that runs in the background', () => {
  it('one only the list names is on it, and keeps what it is told after', () => {
    let tasks = listed([], ['a']);
    expect(tasks).toMatchObject([{ id: 'a', background: true, is: 'running', startedAt: T1 }]);
    tasks = start(tasks, 'a', { background: true, toolId: 'toolu_1' }, T1);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ toolId: 'toolu_1' });
  });

  it('one that was on the last list and isn’t on this one has ended; one on neither may only not be on it yet', () => {
    const tasks = start(listed(start([], 'front'), ['a', 'b']), 'new', { background: true });
    const now = listed(tasks, ['b'], ['a', 'b']);
    expect(Object.fromEntries(now.map((t) => [t.id, t.is]))).toEqual({ front: 'running', a: 'stopped', b: 'running', new: 'running' });
    // How it ended is said, and counts, whichever comes first.
    expect(say(now, 'a', { is: 'done' }).find((t) => t.id === 'a')!.is).toBe('done');
  });

  it('one still on it though it was said to have ended stays ended', () => {
    const tasks = say(listed([], ['a']), 'a', { is: 'done' });
    expect(listed(tasks, ['a'], ['a'])).toMatchObject([{ is: 'done' }]);
  });

  it('one the turn waited for that goes on in the background does not end with it', () => {
    const tasks = listed(start(start([], 'a'), 'b'), ['a']);
    expect(ended(tasks, (t) => !t.background, T1).map((t) => t.is)).toEqual(['running', 'stopped']);
  });
});

describe('how many are kept', () => {
  it('all that run, and the last that ended', () => {
    let tasks: readonly ChatTask[] = start([], 'runs');
    for (let i = 0; i < TASKS_KEPT + 5; i++) tasks = say(start(tasks, `t${i}`), `t${i}`, { is: 'done' });
    expect(tasks).toHaveLength(TASKS_KEPT + 1);
    expect(tasks[0].id).toBe('runs');
    expect(tasks[1].id).toBe('t5');
    expect(ended(tasks, () => true, T1)).toHaveLength(TASKS_KEPT);
  });

  it('with none that ends the list is the very same', () => {
    const tasks = start([], 'a');
    expect(ended(tasks, () => false, T1)).toBe(tasks);
  });
});
