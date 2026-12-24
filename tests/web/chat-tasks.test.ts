import { describe, expect, it } from 'vitest';
import type { ChatTask, ChatWorkflowAgent } from '../../src/core/chat/chat-live.js';
import {
  agentAbout,
  agentCounts,
  callInWords,
  canGoBehind,
  doneOf,
  outputShown,
  phasesOf,
  runningOf,
  stateBeside,
  stripInWords,
  stripRows,
  taskAbout,
  taskCounts,
  taskName,
  taskOfCall,
  tasksInWords,
} from '../../src/web/src/state/chat-tasks.js';
import { stateWith } from './chat-parts.js';

/** What an agent in Chat runs beside its words, as the page says it. */

const START = '2026-12-24T10:00:00Z';
const after = (s: number): string => new Date(Date.parse(START) + s * 1000).toISOString();
const NOW = Date.parse(after(72));
const task = (id: string, over: Partial<ChatTask> = {}): ChatTask => ({
  ...{ id, toolId: `call-${id}`, kind: 'shell', name: `run ${id}`, background: true, is: 'running', startedAt: START },
  ...over,
});
const explore = task('b', { kind: 'agent', name: 'Look around', agentType: 'Explore', background: false, tokens: 24_300, toolUses: 6 });

describe('a row of what runs', () => {
  it('is named by what it does, a subagent too, on one line, with nothing in it that isn’t seen', () => {
    const tasks = [task('a'), task('over', { is: 'done' }), explore, task('c', { name: '\x1b[31mred\x1b[0m\n\u202etxt\u0007' })];
    expect(runningOf(tasks).map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(tasks.map(taskName)).toEqual(['run a', 'run over', 'Look around', 'red <U+202E>txt']);
    expect(tasksInWords(runningOf(tasks))).toBe('3 running: run a · Look around · red <U+202E>txt');
  });

  it('says what it does now, else of which type a subagent is', () => {
    expect(taskAbout(explore)).toBe('Explore');
    expect(taskAbout({ ...explore, now: 'Reading\x1b[1m a.ts' })).toBe('Reading a.ts');
    expect(taskAbout(task('a'))).toBe('');
  });

  it('counts its time, tokens and tool uses, as far as they are known, and says how it ended', () => {
    expect(taskCounts(task('a'), NOW)).toBe('1m 12s');
    expect(taskCounts(explore, NOW)).toBe('1m 12s · 24k tokens · 6 tool uses');
    expect(taskCounts({ ...explore, tokens: undefined, toolUses: 1 }, NOW)).toBe('1m 12s · 1 tool use');
    expect(taskCounts(task('a', { is: 'failed', endedAt: after(31) }), NOW)).toBe('failed · 31s');
    // This computer's clock is a moment behind.
    expect(taskCounts(task('a'), Date.parse(START) - 500)).toBe('0s');
  });

  it('is there while it runs, and longer only for the one you look into', () => {
    const tasks = [task('a', { is: 'done' }), task('b'), task('c', { is: 'stopped' })];
    expect(stripRows(tasks, null).map((t) => t.id)).toEqual(['b']);
    expect(stripRows(tasks, 'a').map((t) => t.id)).toEqual(['a', 'b']);
    expect([false, true].map((open) => stripInWords(stripRows(tasks, 'a'), open))).toEqual(['1 running: run b', '1 running']);
    expect(stripInWords([tasks[0]], true)).toBe('Nothing runs now');
    expect(stripRows(tasks, 'gone').map((t) => t.id)).toEqual(['b']);
  });
});

describe('the card of the call that started one', () => {
  it('finds it by the call, the newest where one was started again', () => {
    const again = task('a2', { toolId: 'call-a' });
    expect(taskOfCall([task('a', { is: 'done' }), again], 'call-a')).toBe(again);
    expect(taskOfCall([task('a')], 'another')).toBeNull();
    expect(taskOfCall(undefined, 'call-a')).toBeNull();
  });

  it('says that it goes on in the background, then how it ended', () => {
    expect(callInWords(task('a'), NOW)).toEqual({ is: 'in the background', counts: '1m 12s' });
    expect(callInWords(task('a', { background: false }), NOW)).toEqual({ is: '', counts: '1m 12s' });
    expect(callInWords(task('a', { is: 'stopped', endedAt: after(8) }), NOW)).toEqual({ is: 'stopped', counts: 'after 8s' });
  });

  it('of one that went on beside the turn: at work only as long as its agent says so, or may still run it', () => {
    const chat = (over: Partial<Parameters<typeof stateBeside>[0]>) => ({ state: null, runs: null, heard: true, ...over });
    const tasks = (...all: ChatTask[]) => chat({ state: stateWith({ tasks: all }) });
    expect(stateBeside(tasks(task('a')), 'call-a')).toBe('background');
    for (const is of ['done', 'failed', 'stopped'] as const) expect(stateBeside(tasks(task('a', { is })), 'call-a')).toBe(is);
    // Its agent is gone, or is another one: it was cut off with it.
    expect(stateBeside(chat({}), 'call-a')).toBe('stopped');
    expect(stateBeside(tasks(task('b')), 'call-a')).toBe('stopped');
    // Not known: nothing was heard yet, it runs in a terminal, or what runs doesn't say which call began it.
    expect(stateBeside(chat({ heard: false }), 'call-a')).toBe('background');
    expect(stateBeside(chat({ runs: 'terminal' }), 'call-a')).toBe('background');
    expect(stateBeside(tasks(task('b', { toolId: undefined })), 'call-a')).toBe('background');
    expect(stateBeside(tasks(task('b', { toolId: undefined, is: 'done' })), 'call-a')).toBe('stopped');
  });

  it('only a command or a subagent the turn waits for can go on without it', () => {
    expect(canGoBehind(explore)).toBe(true);
    expect(canGoBehind(task('a', { background: false }))).toBe(true);
    expect(canGoBehind(task('a'))).toBe(false);
    expect(canGoBehind(task('a', { background: false, is: 'done' }))).toBe(false);
    expect(canGoBehind(task('a', { background: false, toolId: undefined }))).toBe(false);
    expect(canGoBehind(task('a', { background: false, kind: 'other' }))).toBe(false);
  });
});

describe('what a command printed', () => {
  it('is text without terminal codes, and no more of it than its end', () => {
    expect(outputShown({ text: '\x1b[32mok\x1b[0m <b>1</b>\n\n', cut: false })).toEqual({ text: 'ok <b>1</b>', cut: false });
    expect(outputShown({ text: 'ok', cut: true })).toEqual({ text: 'ok', cut: true });
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}`);
    const { text, cut } = outputShown({ text: lines.join('\n'), cut: false });
    expect(cut).toBe(true);
    expect(text.length).toBeLessThanOrEqual(20_000);
    // It starts with a whole line.
    expect(text.split('\n')[0]).toMatch(/^line \d+$/);
    expect(text.endsWith('line 4999')).toBe(true);
    expect(outputShown({ text: 'x'.repeat(30_000), cut: false }).text).toHaveLength(20_000);
  });
});

describe('a workflow and its agents', () => {
  const agent = (label: string, over: Partial<ChatWorkflowAgent> = {}): ChatWorkflowAgent => ({ label, is: 'waiting', ...over });
  const bugs = agent('Bugs', { id: 'a1', phase: 'Look', is: 'done', tokens: 14_000, toolUses: 6, ms: 9000, result: 'One.' });
  const workflow = {
    phases: ['Look', 'Check'],
    agents: [bugs, agent('Tests', { phase: 'Look', is: 'running' }), agent('Loose'), agent('Late', { phase: 'Extra' })],
  };

  it('has its phases in their order, then the ones only an agent names', () => {
    expect(phasesOf(workflow).map((p) => [p.title, p.agents.map((a) => a.label)])).toEqual([
      ['Look', ['Bugs', 'Tests']],
      ['Check', []],
      ['', ['Loose']],
      ['Extra', ['Late']],
    ]);
    expect(phasesOf({ phases: ['Look', 'Look'], agents: [bugs] })).toHaveLength(1);
    expect(phasesOf({ phases: [''], agents: [] })).toEqual([]);
  });

  it('says how many of them are through, and what each counts', () => {
    expect(doneOf(phasesOf(workflow)[0].agents)).toBe('1 of 2 done');
    expect(doneOf([agent('x', { is: 'failed' })])).toBe('1 of 1 done');
    expect(doneOf([])).toBe('not started');
    expect(agentCounts(bugs)).toBe('9s · 14k tokens · 6 tool uses');
    expect(agentCounts(agent('x'))).toBe('');
  });

  it('a subagent’s head: by the call that started it, or as one of a workflow’s; null: nothing is known of it any more', () => {
    const tasks = [{ ...explore, now: 'Reading a.ts' }, task('w', { kind: 'workflow', workflow })];
    expect(agentAbout(tasks, { tool: 'call-b' }, NOW)).toEqual({
      ...{ name: 'Explore', is: 'running', now: 'Reading a.ts', counts: '1m 12s · 24k tokens · 6 tool uses' },
    });
    expect(agentAbout(tasks, { agent: 'a1' }, NOW)).toEqual({ name: 'Bugs', is: 'done', now: '', counts: '9s · 14k tokens · 6 tool uses' });
    expect(agentAbout(tasks, { agent: 'nobody' }, NOW)).toBeNull();
    expect(agentAbout(undefined, { tool: 'call-b' }, NOW)).toBeNull();
  });
});
