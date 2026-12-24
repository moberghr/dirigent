import type { ChatTask, ChatWorkflowAgent } from '../../chat/chat-live.js';
import { isId } from '../../chat/chat-requests.js';
import type { ChatEvent, ChatTaskNews } from '../types.js';
import { isObj, isoOf, num, objects, str, words, type Obj } from './chat-json.js';

/**
 * What Claude Code says of the things it runs beside its own words: commands, subagents, workflows (recorded, 2.1.358:
 * docs/specs/2026-12-24-chat-complete.md). Pure.
 *
 * Its order: for one that starts in the background the list of them comes first, then `task_started`, which alone names the
 * call; for one that ends `task_updated`, `task_notification`, then the list without it. A command in the foreground is told of
 * only once it ran for about 2 s.
 */

const KINDS = new Map<unknown, ChatTask['kind']>([
  ['local_bash', 'shell'],
  ['local_agent', 'agent'],
  ['local_workflow', 'workflow'],
]);
const ENDS = new Map<unknown, ChatTaskNews['is']>([
  ['completed', 'done'],
  ['failed', 'failed'],
  ['stopped', 'stopped'],
  ['killed', 'stopped'],
]);
/** How much of a workflow agent's answer is passed on: its whole one is in its conversation. */
const RESULT_CHARS = 300;

/** Its own housekeeping, which it asks not to be shown as work. */
const isOwn = (o: Obj): boolean => o.ambient === true || o.skip_transcript === true;

/** The events of a `system` line about them; null: it is about something else. */
export function taskEvents(line: Obj): ChatEvent[] | null {
  if (line.subtype === 'background_tasks_changed') {
    const listed = objects(line.tasks).filter((t) => isId(t.task_id) && !isOwn(t));
    const tasks = listed.map((t) => ({
      id: str(t.task_id),
      news: news({ ...about(t), background: true, startedAt: isoOf(t.start_time) }),
    }));
    return [{ type: 'background', tasks }];
  }
  if (!['task_started', 'task_progress', 'task_updated', 'task_notification'].includes(str(line.subtype))) return null;
  const { task_id: id } = line;
  if (!isId(id) || isOwn(line)) return [];
  switch (line.subtype) {
    case 'task_started': {
      const kind = kindOf(line.task_type);
      // Only a command and a subagent say it: the others always run in the background.
      const background = kind === 'shell' || kind === 'agent' ? line.is_backgrounded === true : true;
      // A step of a subagent's own, which the subagent waits for: that one is on the list.
      if (line.parent_task_id != null && !background) return [];
      return [{ type: 'task', id, starts: true, news: news({ ...about(line), ...call(line), background }) }];
    }
    case 'task_progress':
      return [{ type: 'task', id, news: news({ ...call(line), ...soFar(line), now: words(line.description) }) }];
    case 'task_updated': {
      const patch = isObj(line.patch) ? line.patch : {};
      const is = ENDS.get(patch.status);
      const background = typeof patch.is_backgrounded === 'boolean' ? patch.is_backgrounded : undefined;
      return [{ type: 'task', id, news: news({ background, is, endedAt: is && isoOf(patch.end_time) }) }];
    }
    default:
      return [{ type: 'task', id, news: news({ ...call(line), ...soFar(line), is: ENDS.get(line.status) }) }];
  }
}

const kindOf = (type: unknown): ChatTask['kind'] => KINDS.get(type) ?? 'other';

const about = (t: Obj): ChatTaskNews => ({
  kind: kindOf(t.task_type),
  name: words(t.description) || words(t.workflow_name),
  agentType: words(t.subagent_type, 60),
});

const call = (t: Obj): ChatTaskNews => (isId(t.tool_use_id) ? { toolId: t.tool_use_id } : {});

function soFar(t: Obj): ChatTaskNews {
  const usage = isObj(t.usage) ? t.usage : {};
  return { tokens: num(usage.total_tokens), toolUses: num(usage.tool_uses), workflow: workflowOf(t.workflow_progress) };
}

/** Without what the line didn't say, so that nothing known is written over with nothing. */
const news = (said: ChatTaskNews): ChatTaskNews =>
  Object.fromEntries(Object.entries(said).filter(([, v]) => v !== undefined && v !== '')) as ChatTaskNews;

/** Its phases and agents: the whole list each time. */
function workflowOf(v: unknown): ChatTask['workflow'] | undefined {
  const parts = objects(v);
  if (!parts.length) return undefined;
  const inOrder = (type: string) => parts.filter((p) => p.type === type).sort((a, b) => (num(a.index) ?? 0) - (num(b.index) ?? 0));
  return { phases: inOrder('workflow_phase').map((p) => words(p.title)), agents: inOrder('workflow_agent').map(workflowAgent) };
}

function workflowAgent(a: Obj): ChatWorkflowAgent {
  const optional = {
    id: isId(a.agentId) ? a.agentId : undefined,
    phase: words(a.phaseTitle) || undefined,
    tokens: num(a.tokens),
    toolUses: num(a.toolCalls),
    ms: num(a.durationMs),
    result: words(a.resultPreview, RESULT_CHARS) || undefined,
  };
  const known = Object.fromEntries(Object.entries(optional).filter(([, x]) => x !== undefined));
  return { ...known, label: words(a.label) || 'agent', is: agentState(a) };
}

/** `start` and `done` are recorded; the words for one that failed are taken from the tasks'. */
function agentState(a: Obj): ChatWorkflowAgent['is'] {
  if (a.state === 'done' || a.state === 'completed') return 'done';
  if (['failed', 'error', 'killed', 'stopped'].includes(str(a.state))) return 'failed';
  return a.startedAt !== undefined || isId(a.agentId) ? 'running' : 'waiting';
}
