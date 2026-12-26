import { describe, expect, it } from 'vitest';
import { claudeChatProtocol as protocol } from '../../../../src/core/agents/claude/chat-protocol.js';
import type { ChatEvent } from '../../../../src/core/agents/types.js';

/**
 * What Claude Code says of its commands, subagents and workflows (agents/claude/chat-tasks.ts), in the shapes recorded on
 * 2.1.358 (docs/specs/2026-12-24-chat-complete.md), with made-up ids and words.
 */

const system = (subtype: string, more: Record<string, unknown> = {}) => protocol.read({ type: 'system', subtype, ...more });
/** The one event a line says. */
function one(events: ChatEvent[]): ChatEvent {
  expect(events).toHaveLength(1);
  return events[0];
}

const started = { task_id: 'b1', tool_use_id: 'toolu_1', task_type: 'local_bash', description: 'Run the tests', is_backgrounded: true };
const at = Date.UTC(2026, 11, 24, 9);

describe('one that starts', () => {
  it('a command, with the call it is of', () => {
    expect(one(system('task_started', started))).toEqual({
      type: 'task',
      id: 'b1',
      starts: true,
      news: { kind: 'shell', name: 'Run the tests', toolId: 'toolu_1', background: true },
    });
    expect(one(system('task_started', { ...started, is_backgrounded: false }))).toMatchObject({ news: { background: false } });
  });

  it('a subagent with its type, and a workflow, which no turn waits for', () => {
    const agent = {
      task_id: 'a1',
      task_type: 'local_agent',
      description: 'Find the callers',
      subagent_type: 'Explore',
      is_backgrounded: false,
    };
    expect(one(system('task_started', agent))).toMatchObject({
      news: { kind: 'agent', name: 'Find the callers', agentType: 'Explore', background: false },
    });
    expect(one(system('task_started', { task_id: 'w1', task_type: 'local_workflow', workflow_name: 'review' }))).toMatchObject({
      news: { kind: 'workflow', name: 'review', background: true },
    });
    expect(one(system('task_started', { task_id: 'x1', task_type: 'brand_new' }))).toMatchObject({ news: { kind: 'other' } });
  });

  it('nothing of its own housekeeping, nor of a step its subagent waits for', () => {
    for (const more of [{ ambient: true }, { skip_transcript: true }, { parent_task_id: 'a1', is_backgrounded: false }])
      expect(system('task_started', { ...started, ...more }), JSON.stringify(more)).toEqual([]);
    expect(system('task_started', { ...started, parent_task_id: 'a1' })).toHaveLength(1); // that one runs on by itself
  });

  it('an id that is none, or a call’s that is none, goes nowhere', () => {
    for (const id of [undefined, null, 7, '', '../../x', 'a b', 'x'.repeat(200)]) {
      expect(system('task_started', { ...started, task_id: id }), String(id)).toEqual([]);
      const e = one(system('task_started', { ...started, tool_use_id: id }));
      expect(e.type === 'task' && e.news, String(id)).not.toHaveProperty('toolId');
    }
  });

  it('its name is text on one line: no terminal codes, nothing that turns the text around it', () => {
    const description = '\u001b[31mrun\u001b[0m\nthe \u202etests\u0007';
    expect(one(system('task_started', { ...started, description }))).toMatchObject({ news: { name: 'run the tests' } });
    const long = one(system('task_started', { ...started, description: 'x'.repeat(1000) }));
    expect(long.type === 'task' && long.news.name).toHaveLength(200);
  });
});

describe('one that runs', () => {
  it('what it does now, and how much it took so far', () => {
    const progress = {
      task_id: 'a1',
      tool_use_id: 'toolu_2',
      description: 'Reading src/a.ts',
      usage: { total_tokens: 8100, tool_uses: 3, duration_ms: 9000 },
      last_tool_name: 'Read',
      subagent_type: 'Explore',
    };
    expect(one(system('task_progress', progress))).toEqual({
      type: 'task',
      id: 'a1',
      news: { toolId: 'toolu_2', tokens: 8100, toolUses: 3, now: 'Reading src/a.ts' },
    });
  });

  it('a workflow: its phases and agents, in their order, each as far as it is', () => {
    const agent = (index: number, more: Record<string, unknown>) => ({
      type: 'workflow_agent',
      index,
      phaseIndex: 1,
      phaseTitle: 'Find',
      ...more,
    });
    const workflow_progress = [
      agent(3, { label: 'third' }),
      agent(2, { label: 'second', agentId: 'a22', state: 'start', startedAt: at, tokens: 12, toolCalls: 1 }),
      agent(1, {
        label: 'first',
        agentId: 'a11',
        state: 'done',
        startedAt: at,
        tokens: 900,
        toolCalls: 4,
        durationMs: 5000,
        resultPreview: 'Two\nfound',
      }),
      agent(4, { label: 'fourth', agentId: 'a44', state: 'failed' }),
      { type: 'workflow_phase', index: 2, title: 'Judge' },
      { type: 'workflow_phase', index: 1, title: 'Find' },
      { type: 'something_new', index: 0 },
    ];
    const e = one(system('task_progress', { task_id: 'w1', workflow_progress }));
    expect(e.type === 'task' && e.news.workflow).toEqual({
      phases: ['Find', 'Judge'],
      agents: [
        { id: 'a11', label: 'first', phase: 'Find', is: 'done', tokens: 900, toolUses: 4, ms: 5000, result: 'Two found' },
        { id: 'a22', label: 'second', phase: 'Find', is: 'running', tokens: 12, toolUses: 1 },
        { label: 'third', phase: 'Find', is: 'waiting' },
        { id: 'a44', label: 'fourth', phase: 'Find', is: 'failed' },
      ],
    });
  });

  it('all that runs in the background now, without its own housekeeping', () => {
    const tasks = [
      { task_id: 'b1', task_type: 'local_bash', description: 'Watch', start_time: at },
      { task_id: 'b2', task_type: 'local_bash', description: 'Its own', ambient: true },
      { task_id: '../x', task_type: 'local_bash', description: 'No id' },
      null,
    ];
    const news = { kind: 'shell', name: 'Watch', background: true, startedAt: '2026-12-24T09:00:00.000Z' };
    expect(system('background_tasks_changed', { tasks })).toEqual([{ type: 'background', tasks: [{ id: 'b1', news }] }]);
    expect(system('background_tasks_changed', { tasks: [] })).toEqual([{ type: 'background', tasks: [] }]);
  });
});

describe('one that ends', () => {
  it.each([
    ['completed', 'done'],
    ['failed', 'failed'],
    ['stopped', 'stopped'],
    ['killed', 'stopped'],
  ])('%s: %s', (status, is) => {
    expect(
      one(system('task_notification', { task_id: 'b1', tool_use_id: 'toolu_1', status, summary: 'It ended', output_file: '/tmp/x' })),
    ).toEqual({
      type: 'task',
      id: 'b1',
      news: { toolId: 'toolu_1', is },
    });
    expect(one(system('task_updated', { task_id: 'b1', patch: { status, end_time: at } }))).toEqual({
      type: 'task',
      id: 'b1',
      news: { is, endedAt: '2026-12-24T09:00:00.000Z' },
    });
  });

  it('a change that is no end: it was put in the background, or anything else', () => {
    expect(one(system('task_updated', { task_id: 'b1', patch: { is_backgrounded: true } }))).toMatchObject({ news: { background: true } });
    expect(one(system('task_updated', { task_id: 'b1', patch: { status: 'running', end_time: at } }))).toMatchObject({ news: {} });
    expect(one(system('task_updated', { task_id: 'b1' }))).toMatchObject({ news: {} });
  });
});
