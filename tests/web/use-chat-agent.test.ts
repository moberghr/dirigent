// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatTask, ChatWorkflowAgent } from '../../src/core/chat/chat-live.js';
import type { ChatMessage } from '../../src/core/chat/chat-view.js';
import type { ChatAgentPageWire } from '../../src/core/chat/chat-wire.js';
import { AGENT_EVERY_MS, agentRuns, useAgentChat, type AgentChat, type AgentOf } from '../../src/web/src/hooks/use-chat-agent.js';
import { chatWith, FakeChat, inPage, pageWith, stateWith } from './chat-parts.js';

/** A subagent's conversation as the page reads it: its file, again while it works. */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pass = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const says = (at: number, text: string): ChatMessage => ({ at, records: [{ kind: 'text', text }] });
const page = (messages: ChatMessage[], over: Partial<ChatAgentPageWire> = {}): ChatAgentPageWire => ({
  messages,
  before: null,
  after: messages.length ? `a${messages.at(-1)!.at}` : '',
  more: false,
  reset: false,
  ...over,
});
const task = (over: Partial<ChatTask> = {}): ChatTask => ({
  id: 't1',
  toolId: 'call-1',
  kind: 'agent',
  name: 'Look around',
  background: false,
  is: 'running',
  startedAt: '2026-12-24T10:00:00Z',
  ...over,
});
const runs = (is: ChatTask['is'] = 'running') => ({ state: stateWith({ work: 'working', tasks: [task({ is })] }) });

/** What each call asked for, and what it is answered. */
let asked: string[] = [];
let answers: Array<ChatAgentPageWire | { error: string }> = [];
let root: Root;
let store: FakeChat;
let agent: AgentChat;
const Reader = ({ of }: { of: AgentOf }) => {
  agent = useAgentChat(of);
  return null;
};
const show = (of: AgentOf | null = { tool: 'call-1' }, shown = true) =>
  act(async () => root.render(of && inPage(createElement(Reader, { of }), pageWith({ store, shown }))));
const texts = () => agent.items.map((i) => ('text' in i ? i.text : i.kind));
let hidden = false;

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  answers = [];
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url.replace('/api/sessions/s1/chat/agent?', ''));
    const body = answers.shift() ?? page([], { after: 'a-same' });
    const ok = !('error' in body);
    return { ok, status: ok ? 200 : 502, json: async () => body };
  });
  store = new FakeChat(chatWith(runs()));
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await show(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a subagent’s conversation', () => {
  it('is read again while it works, from where it was read to; and once more a moment after it ended', async () => {
    answers = [page([says(1, 'one')]), page([says(2, 'two')]), page([says(3, 'three')]), page([says(4, 'the end')])];
    await show();
    expect([texts(), agent.running, agent.loaded]).toEqual([['one'], true, true]);
    await pass(AGENT_EVERY_MS);
    expect(texts()).toEqual(['one', 'two']);
    act(() => store.say(runs('done')));
    await pass();
    expect([texts(), agent.running]).toEqual([['one', 'two', 'three'], false]);
    await pass(1000);
    expect(texts()).toEqual(['one', 'two', 'three', 'the end']);
    expect(asked).toEqual(['tool=call-1', 'tool=call-1&after=a1', 'tool=call-1&after=a2', 'tool=call-1&after=a3']);
    await pass(60_000);
    expect(asked).toHaveLength(4);
  });

  it('that wrote nothing yet is empty, and its newest page is asked for again; one with more is read on', async () => {
    answers = [page([]), page([says(1, 'one')], { more: true }), page([says(2, 'two')])];
    await show();
    expect([agent.loaded, agent.items]).toEqual([true, []]);
    await pass(AGENT_EVERY_MS);
    expect(texts()).toEqual(['one', 'two']);
    expect(asked).toEqual(['tool=call-1', 'tool=call-1', 'tool=call-1&after=a1']);
  });

  it('older steps come in front, once', async () => {
    answers = [page([says(5, 'five')], { before: 'b5' }), page([says(4, 'four')])];
    await show();
    expect(agent.hasOlder).toBe(true);
    await act(async () => {
      agent.loadOlder();
      await Promise.resolve();
    });
    await pass();
    expect([texts(), agent.hasOlder, agent.loadingOlder]).toEqual([['four', 'five'], false, false]);
    expect(asked).toEqual(['tool=call-1', 'tool=call-1&before=b5']);
  });

  it('that can’t be read says why, is tried again by itself, and at once when you say so', async () => {
    store = new FakeChat(chatWith(runs('done')));
    answers = [{ error: 'Its file is gone' }, { error: 'Its file is gone' }, page([says(1, 'one')])];
    await show();
    expect([agent.error, agent.loaded]).toEqual(['Its file is gone', false]);
    await pass(1000);
    expect(asked).toHaveLength(2);
    await act(async () => agent.retry());
    await pass();
    expect([agent.error, texts()]).toEqual([null, ['one']]);
  });

  it('isn’t read while the page is hidden, and at once when it is shown again', async () => {
    await show();
    hidden = true;
    await pass(60_000);
    expect(asked).toHaveLength(1);
    hidden = false;
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(asked).toHaveLength(2);
  });

  it('nor while another tab of the session is, and goes on from there once you are back', async () => {
    answers = [page([says(1, 'one')])];
    await show();
    await show(undefined, false);
    await pass(60_000);
    expect(asked).toHaveLength(1);
    await show();
    expect(asked).toEqual(['tool=call-1', 'tool=call-1&after=a1']);
    expect(texts()).toEqual(['one']);
  });

  it('nothing is asked once it is folded again', async () => {
    await show();
    await show(null);
    await pass(60_000);
    expect(asked).toHaveLength(1);
  });

  it('a workflow’s agent goes by its own id', async () => {
    const one: ChatWorkflowAgent = { id: 'agent-7', label: 'Check', is: 'running' };
    const state = stateWith({ tasks: [task({ kind: 'workflow', workflow: { phases: [], agents: [one] } })] });
    store = new FakeChat(chatWith({ state }));
    await show({ agent: 'agent-7' });
    expect([asked, agent.running]).toEqual([['agent=agent-7'], true]);
    expect(agentRuns(state, { agent: 'agent-8' })).toBe(false);
    expect(agentRuns(stateWith({ tasks: [task({ is: 'stopped' })] }), { tool: 'call-1' })).toBe(false);
    expect(agentRuns(null, { tool: 'call-1' })).toBe(false);
  });
});
