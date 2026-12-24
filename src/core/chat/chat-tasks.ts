import type { ChatTaskNews } from '../agents/types.js';
import { TASKS_KEPT, type ChatTask } from './chat-live.js';

/**
 * PURE. What an agent in Chat runs beside its own words (`ChatState.tasks`), kept from what its lines say of it. Each function
 * gives a new list, or the very same one where nothing changed. `now`: ISO.
 */

/** News of one of them. Only one that `starts` is put on the list: news of another is of something that isn't shown. */
export function withNews(
  tasks: readonly ChatTask[],
  id: string,
  news: ChatTaskNews,
  { starts, now }: { starts?: boolean; now: string },
): readonly ChatTask[] {
  const known = tasks.find((t) => t.id === id);
  if (!known && !starts) return tasks;
  // One that had ended and starts again (a subagent that is sent more to do) is a new one, last on the list.
  const again = known && starts && known.is !== 'running';
  const before: ChatTask =
    known && !again ? known : { id, kind: 'other', name: 'a task', background: false, is: 'running', startedAt: now };
  const task = settled({ ...before, ...news }, now);
  return trimmed(known && !again ? tasks.map((t) => (t === known ? task : t)) : [...tasks.filter((t) => t !== known), task]);
}

/**
 * All that runs in the background now. One that isn't on this list and was on the last one (`before`) has ended; one that was
 * on neither may only not be on it yet.
 */
export function withBackground(
  tasks: readonly ChatTask[],
  listed: ReadonlyArray<{ id: string; news: ChatTaskNews }>,
  { before, now }: { before: ReadonlySet<string>; now: string },
): readonly ChatTask[] {
  let next = tasks;
  for (const { id, news } of listed) next = withNews(next, id, news, { starts: !tasks.some((t) => t.id === id), now });
  return ended(next, (t) => before.has(t.id) && !listed.some((l) => l.id === t.id), now);
}

/** These have ended, and nothing said how: they were cut off. */
export function ended(tasks: readonly ChatTask[], which: (t: ChatTask) => boolean, now: string): readonly ChatTask[] {
  const over = (t: ChatTask) => t.is === 'running' && which(t);
  return tasks.some(over) ? trimmed(tasks.map((t) => (over(t) ? settled({ ...t, is: 'stopped' }, now) : t))) : tasks;
}

/** One that ended does nothing now, and has a time it ended. */
function settled({ now: doing, ...task }: ChatTask, now: string): ChatTask {
  return task.is === 'running' ? { ...task, ...(doing ? { now: doing } : {}) } : { ...task, endedAt: task.endedAt ?? now };
}

function trimmed(tasks: readonly ChatTask[]): readonly ChatTask[] {
  let tooMany = tasks.filter((t) => t.is !== 'running').length - TASKS_KEPT;
  return tooMany > 0 ? tasks.filter((t) => t.is === 'running' || tooMany-- <= 0) : tasks;
}
