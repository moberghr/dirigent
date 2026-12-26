import type { RunsIn } from '../../../core/api-types.js';
import type { ChatState, ChatTask, ChatWorkflowAgent } from '../../../core/chat/chat-live.js';
import { stripAnsi } from '../../../core/chat/chat-view.js';
import { formatTokens } from '../../../core/usage/usage.js';
import type { AgentOf } from '../api/chat-api.js';
import { asWritten } from './chat.js';
import type { CallState } from './chat-items.js';
import { lasted } from './chat-status.js';

/**
 * PURE — what an agent in Chat runs beside its own words: a row each in the strip over the box, and what a tool call's card says
 * of what it started. Their names, labels and output are the agent's words or a program's: text only, without terminal codes.
 */

/** Its words on one line, with nothing in them that isn't seen. */
export const inPlain = (words: string): string => asWritten(stripAnsi(words).replace(/[\s\u0000-\u001f\u007f]+/g, ' ')).trim();

export const runningOf = (tasks: readonly ChatTask[]): ChatTask[] => tasks.filter((t) => t.is === 'running');

/** What one is called: what it does. Of two subagents of a type, that tells which is which. */
export const taskName = ({ name }: ChatTask): string => inPlain(name);

/** What stands beside its name: what it does now, else of which type a subagent is. */
export const taskAbout = ({ agentType, now }: ChatTask): string => inPlain(now || agentType || '');

/** "2 running: npm run dev · Look for the callers". */
export const tasksInWords = (running: readonly ChatTask[]): string => `${running.length} running: ${running.map(taskName).join(' · ')}`;

/** What the strip has a row for: what runs, and `kept`, the one you look into, also once it ended. In the order they started. */
export const stripRows = (tasks: readonly ChatTask[], kept: string | null): ChatTask[] =>
  tasks.filter((t) => t.is === 'running' || t.id === kept);

/** The strip's one line: open, its rows say the names. With nothing running it is there for the one you look into. */
export function stripInWords(rows: readonly ChatTask[], open: boolean): string {
  const running = runningOf(rows);
  if (!running.length) return 'Nothing runs now';
  return open ? `${running.length} running` : tasksInWords(running);
}

/** How long it runs, or ran. */
const taskMs = ({ startedAt, endedAt }: ChatTask, now: number): number => (endedAt ? Date.parse(endedAt) : now) - Date.parse(startedAt);

interface Counted {
  ms?: number;
  tokens?: number;
  toolUses?: number;
}
/** "1m 12s · 24k tokens · 6 tool uses", as far as it is known. */
function counted({ ms, tokens, toolUses }: Counted): string {
  return [
    ms === undefined ? '' : lasted(ms),
    tokens ? `${formatTokens(tokens)} tokens` : '',
    toolUses ? `${toolUses} tool ${toolUses === 1 ? 'use' : 'uses'}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What a row counts; of one that ended, how it did. */
export function taskCounts(task: ChatTask, now: number): string {
  const count = counted({ ms: taskMs(task, now), tokens: task.tokens, toolUses: task.toolUses });
  return task.is === 'running' ? count : `${task.is} · ${count}`;
}

// ---- The call that started one ----

export const taskOfCall = (tasks: readonly ChatTask[] | undefined, toolId: string): ChatTask | null =>
  tasks?.filter((t) => t.toolId === toolId).at(-1) ?? null;

/**
 * How a call stands that went on beside the turn, while its conversation doesn't say how it ended: as its agent says. An agent
 * that doesn't know it isn't the one that ran it any more: it was cut off, and nothing will say so there.
 */
export function stateBeside(
  { state, runs, heard }: { state: ChatState | null; runs: RunsIn | null; heard: boolean },
  toolId: string,
): CallState {
  const task = taskOfCall(state?.tasks, toolId);
  if (task) return task.is === 'running' ? 'background' : task.is;
  // One that doesn't say which call started it may be it.
  const known = state ? !state.tasks.some((t) => t.is === 'running' && !t.toolId) : heard && runs !== 'terminal';
  return known ? 'stopped' : 'background';
}

/** How what a call started stands ("in the background", "done"), and for how long. While the turn waits for it only that: the card's own words say it runs. */
export function callInWords(task: ChatTask, now: number): { is: string; counts: string } {
  const took = lasted(taskMs(task, now));
  if (task.is !== 'running') return { is: task.is, counts: `after ${took}` };
  return { is: task.background ? 'in the background' : '', counts: took };
}

/** The turn waits for it, and it can go on without: a command or a subagent. */
export const canGoBehind = (task: ChatTask): boolean =>
  task.is === 'running' && !task.background && !!task.toolId && (task.kind === 'shell' || task.kind === 'agent');

// ---- A command's output ----

/** More than the host sends of it (8 KB): however much came, the page has no more than this to draw. */
const OUTPUT_CHARS = 20_000;

/** The end of what a program printed, as text. */
export function outputShown({ text, cut }: { text: string; cut: boolean }): { text: string; cut: boolean } {
  const clean = stripAnsi(text).replace(/\s+$/, '');
  if (clean.length <= OUTPUT_CHARS) return { text: clean, cut };
  const end = clean.slice(-OUTPUT_CHARS);
  // From a whole line on, unless it is all one line.
  return { text: end.slice(end.indexOf('\n') + 1), cut: true };
}

// ---- Subagents and workflows ----

/** A subagent, as far as it is known: only while its agent runs, and of those that ended the last few. */
export interface AgentAbout {
  name: string;
  is: ChatTask['is'] | ChatWorkflowAgent['is'];
  /** What it does now. */
  now: string;
  counts: string;
}

export function agentAbout(tasks: readonly ChatTask[] | undefined, of: AgentOf, now: number): AgentAbout | null {
  if ('tool' in of) {
    const task = taskOfCall(tasks, of.tool);
    if (!task) return null;
    const counts = counted({ ms: taskMs(task, now), tokens: task.tokens, toolUses: task.toolUses });
    // Under the line of its call, which says what it does.
    return { name: inPlain(task.agentType ?? task.name), is: task.is, now: inPlain(task.now ?? ''), counts };
  }
  const agent = tasks?.flatMap((t) => t.workflow?.agents ?? []).find((a) => a.id === of.agent);
  return agent ? { name: inPlain(agent.label), is: agent.is, now: '', counts: counted(agent) } : null;
}

type Workflow = NonNullable<ChatTask['workflow']>;
export interface WorkflowPhase {
  /** '': its agents are in none that was named. */
  title: string;
  agents: ChatWorkflowAgent[];
}

/** Its phases in their order, each with its agents; one that is only named by an agent comes after them. */
export function phasesOf({ phases, agents }: Workflow): WorkflowPhase[] {
  const titles = [...new Set([...phases, ...agents.map((a) => a.phase ?? '')])];
  return titles
    .map((title) => ({ title: inPlain(title), agents: agents.filter((a) => (a.phase ?? '') === title) }))
    .filter((p) => p.title || p.agents.length);
}

const isOver = ({ is }: Pick<ChatWorkflowAgent, 'is'>): boolean => is === 'done' || is === 'failed';

/** "3 of 6 done". */
export const doneOf = (agents: readonly ChatWorkflowAgent[]): string =>
  agents.length ? `${agents.filter(isOver).length} of ${agents.length} done` : 'not started';

export const agentCounts = (a: ChatWorkflowAgent): string => counted(a);
