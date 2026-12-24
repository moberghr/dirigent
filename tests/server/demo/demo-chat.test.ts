import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { startDemoServer } from '../../../src/server/demo/demo-server.js';
import { DemoScenario } from '../../../src/server/demo/scenario.js';
import type { SessionWire } from '../../../src/core/api-types.js';
import type { ChatRecord } from '../../../src/core/chat/chat-view.js';
import type { ChatConversation, ChatPageWire } from '../../../src/core/chat/chat-wire.js';
import type { ChatQuery, ChatQueryAnswer, ChatTask } from '../../../src/core/chat/chat-live.js';

/** The demo's Chat over HTTP: the routes of a session in Chat, with a played agent on the scenario's clock. */

/** The demo's session in Chat, and one in its terminal that is done with its turn. */
const CHAT = 'demo-api-fix-webhook-retries';
const TERMINAL = 'demo-api-feat-invoice-pdf';
/** One whose agent works in its terminal. */
const BUSY = 'demo-shop-feat-checkout-v2';
/** Long enough for any answer of the played agent, in steps of its own pace. */
const TURN_STEPS = 60;

let clock: number;
let scenario: DemoScenario;
let server: Awaited<ReturnType<typeof startDemoServer>>;
let webRoot: string;

beforeEach(async () => {
  clock = Date.parse('2026-09-29T09:00:00Z');
  webRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-chat-'));
  fs.writeFileSync(path.join(webRoot, 'index.html'), '<!doctype html><title>work</title><div id="root"></div>');
  scenario = new DemoScenario({ now: () => clock });
  server = await startDemoServer({ webRoot, scenario });
});
afterEach(async () => {
  await server.stop();
  fs.rmSync(webRoot, { recursive: true, force: true });
});

const advance = (ms: number) => {
  clock += ms;
  scenario.tick();
};
const finishTurn = () => {
  for (let i = 0; i < TURN_STEPS; i++) advance(500);
};
const url = (id: string, p: string) => `${server.url}api/sessions/${id}/${p}`;
const page = async (id: string, query: Record<string, string> = {}): Promise<ChatPageWire> =>
  (await (await fetch(`${url(id, 'chat')}?${new URLSearchParams(query)}`)).json()) as ChatPageWire;
/** A POST: its status with its answer. */
const post = async (id: string, p: string, body: unknown = {}): Promise<{ status: number; [key: string]: unknown }> => {
  const res = await fetch(url(id, p), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, ...((await res.json()) as Record<string, unknown>) };
};
const wire = async (id: string): Promise<SessionWire> => {
  const { sessions } = (await (await fetch(`${server.url}api/sessions?archived=1`)).json()) as { sessions: SessionWire[] };
  return sessions.find((s) => s.id === id)!;
};
const recordsOf = (p: ChatPageWire): ChatRecord[] => p.messages.flatMap((m) => m.records);
const stateOf = async (id = CHAT) => (await page(id)).live!.state;
const say = (text: string) => post(CHAT, 'chat/message', { text });
/** What its agent answers to a question of the page's. */
const ask = async <Q extends ChatQuery>(query: Q) => {
  const { status, answer } = await post(CHAT, 'chat/ask', query);
  expect(status).toBe(200);
  return answer as ChatQueryAnswer<Q>;
};

describe('demo Chat: conversations', () => {
  it('has one session in Chat, and every session can be', async () => {
    const { sessions } = (await (await fetch(`${server.url}api/sessions`)).json()) as { sessions: SessionWire[] };
    expect(sessions.filter((s) => s.runsIn === 'chat').map((s) => s.id)).toEqual([CHAT]);
    expect(sessions.every((s) => s.agent?.can.chat)).toBe(true);
  });

  it('gives the newest page, how its agent runs, and what a follower would be told', async () => {
    const p = await page(CHAT);
    expect(p).toMatchObject({ runs: 'chat', more: false, reset: false });
    expect(p.conversation).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(p.before).toBe(`${p.conversation}:${p.messages[0].at}`);
    expect(recordsOf(p).at(-1)).toMatchObject({ kind: 'text', text: expect.stringContaining('Opened PR #221') });
    expect(p.live?.state).toMatchObject({ work: 'idle', live: null, asks: [], queued: 0, sent: [], conversation: p.conversation });
    expect(p.live?.about?.modes).toEqual(['default', 'acceptEdits', 'plan', 'auto']);
    expect(p.live?.about?.commands).toHaveLength(12);
    expect(p.live?.about?.models.map((m) => m.value)).toContain(p.live?.state.model);
  });

  it('pages back to the start and forward again without a gap or a double', async () => {
    const all = scenario.sessions.get(CHAT)!.conversation.messages.map((m) => m.at);
    const back: number[][] = [];
    let first = await page(CHAT);
    const newest = first.after;
    back.unshift(first.messages.map((m) => m.at));
    while (first.before) {
      first = await page(CHAT, { before: first.before });
      back.unshift(first.messages.map((m) => m.at));
    }
    expect(back.length).toBeGreaterThan(2);
    expect(back.flat()).toEqual(all);

    const forward = first.messages.map((m) => m.at);
    let last = first;
    do {
      last = await page(CHAT, { after: last.after! });
      forward.push(...last.messages.map((m) => m.at));
    } while (last.more);
    expect(forward).toEqual(all);
    expect(last.after).toBe(newest);
    // Nothing came since: nothing is given, and the same place to ask from.
    expect(await page(CHAT, { after: newest! })).toMatchObject({ messages: [], after: newest, more: false, reset: false });
  });

  it('starts over at the newest page for a cursor that does not fit, and refuses two', async () => {
    const newest = await page(CHAT);
    for (const [which, cursor] of [
      ['before', 'nonsense'],
      ['after', `${newest.conversation}:3`], // inside a message
      ['after', newest.after!.replace(/^./, 'x')], // of another conversation
    ])
      expect(await page(CHAT, { [which]: cursor })).toEqual({ ...newest, reset: true });
    expect((await fetch(`${url(CHAT, 'chat')}?before=a&after=b`)).status).toBe(400);
    expect((await fetch(url('demo-nobody', 'chat'))).status).toBe(404);
  });

  it('shows everything a conversation holds: a picture, Markdown, tool calls that worked and failed, a notice', () => {
    const records = scenario.sessions.get(CHAT)!.conversation.messages.flatMap((m) => m.records);
    expect(new Set(records.map((r) => r.kind))).toEqual(
      new Set(['you', 'picture', 'thinking', 'text', 'tool', 'tool-result', 'command', 'notice']),
    );
    const text = records.flatMap((r) => (r.kind === 'text' ? [r.text] : [])).join('\n');
    expect(text).toMatch(/^- /m);
    expect(text).toMatch(/^```ts$/m);
    // Each call has its result, and one of them failed.
    const calls = records.flatMap((r) => (r.kind === 'tool' ? [r.id] : []));
    const results = records.flatMap((r) => (r.kind === 'tool-result' ? [r] : []));
    expect(results.map((r) => r.toolId)).toEqual(calls);
    expect(results.some((r) => r.isError)).toBe(true);
  });

  it('gives every session the story of its screen: its prompt, what was run, and its last reply', async () => {
    for (const s of scenario.sessions.values()) {
      const said = s.conversation.messages.flatMap((m) => m.records);
      const prompts = s.transcript.flatMap((l) => /^> (.+)$/.exec(l)?.[1] ?? []);
      expect(said.flatMap((r) => (r.kind === 'you' ? [r.text] : [])).slice(-prompts.length || Infinity)).toEqual(prompts);
      const calls = s.transcript.filter((l) => /^● (Read|Write|Update|Bash)\(/.test(l)).length;
      expect(said.filter((r) => r.kind === 'tool').length).toBeGreaterThanOrEqual(calls);
    }
    // A session in its terminal is read the same way; it has nobody to follow.
    const p = await page(TERMINAL);
    expect(p.messages.length).toBeGreaterThan(0);
    expect(p.live).toBeUndefined();
  });

  it('says when each thing was said: over two days, in order, and now for what is said now', async () => {
    const times = scenario.sessions.get(CHAT)!.conversation.messages.map((m) => m.time!);
    expect(new Set(times.map((t) => t.slice(0, 10))).size).toBe(2);
    expect([...times].sort()).toEqual(times);
    await say('Now');
    expect((await page(CHAT)).messages.at(-1)!.time).toBe(new Date(clock).toISOString());
  });

  it('knows the files it names that the Code tab has, and opens one beside the conversation', async () => {
    const told: string[] = [];
    scenario.subscribe((e) => told.push(e.event));
    const named = async (id: string) =>
      (await post(id, 'terminal-paths/resolve', { paths: ['src/webhooks/probe.ts:12', 'gone.ts'] })).results;
    const [probe, gone] = (await named(CHAT)) as { kind: string; path: string; line?: number }[];
    expect(probe).toMatchObject({ kind: 'file', line: 12 });
    expect(gone).toMatchObject({ kind: 'missing', path: null });
    expect(await post(CHAT, 'show', { view: 'code', file: probe.path, line: 12 })).toMatchObject({
      status: 200,
      pane: { tab: 'code', place: { path: 'src/webhooks/probe.ts', line: 12 } },
    });
    expect(await post(CHAT, 'show', { view: 'code', file: 'gone.ts' })).toMatchObject({ status: 404 });
    // A pretend terminal links to none.
    expect(await named(TERMINAL)).toMatchObject([{ kind: 'missing' }, { kind: 'missing' }]);
  });

  it('has nothing to follow: the page reads again', async () => {
    expect(await post(CHAT, 'chat/ticket')).toEqual({ status: 200, fallback: true });
  });
});

describe('demo Chat: a message', () => {
  it('is in the conversation, then worked on, then answered a few words at a time, each step told to the page', async () => {
    let told = 0;
    scenario.subscribe((e) => (told += e.event === 'sessions-changed' ? 1 : 0));
    const step = async (ms: number) => {
      const before = told;
      advance(ms);
      expect(told).toBeGreaterThan(before);
      return stateOf();
    };
    const id = '11111111-2222-4333-8444-555555555555';
    expect(await post(CHAT, 'chat/message', { text: 'What is left?', id })).toEqual({ status: 200, how: 'sent' });
    expect(told).toBeGreaterThan(0);
    const sent = await page(CHAT);
    expect(sent.messages.at(-1)).toMatchObject({ id, records: [{ kind: 'you', text: 'What is left?' }] });
    expect(sent.live?.state).toMatchObject({ work: 'working', live: null });

    const first = (await step(1000)).live!;
    const second = (await step(500)).live!;
    expect(first).toMatchObject({ kind: 'text', text: expect.stringContaining('You wrote') });
    expect(second.text.startsWith(first.text)).toBe(true);
    expect(second.text.length).toBeGreaterThan(first.text.length);
    expect((await page(CHAT)).messages.at(-1)?.id).toBe(id); // not a message until it is whole

    finishTurn();
    const done = await page(CHAT, { after: sent.after! });
    expect(done.messages).toHaveLength(1);
    expect(recordsOf(done)[0]).toMatchObject({ kind: 'text', text: expect.stringContaining(second.text) });
    expect(done.live?.state).toMatchObject({ work: 'idle', live: null });
    expect((await wire(CHAT)).attention).toMatchObject({ state: 'idle', seen: false });
  });

  it('waits for the turn to end when its agent works', async () => {
    await say('One');
    await say('Two');
    const yours = async () => recordsOf(await page(CHAT)).flatMap((r) => (r.kind === 'you' ? [r.text] : []));
    expect((await stateOf()).queued).toBe(1);
    expect((await yours()).at(-1)).toBe('One');
    finishTurn();
    expect((await yours()).at(-1)).toBe('Two');
    expect(await stateOf()).toMatchObject({ queued: 0, work: 'idle' });
  });

  it('says what became of each: it waits, it is taken, it is done; and nothing took what waited when its agent goes', async () => {
    const [one, two, three] = [1, 2, 3].map((n) => `${n}1111111-2222-4333-8444-555555555555`);
    const sent = async () => (await stateOf()).sent;
    await post(CHAT, 'chat/message', { text: 'One', id: one });
    await post(CHAT, 'chat/message', { text: 'Two', id: two });
    expect(await sent()).toEqual([
      { id: one, is: 'taken' },
      { id: two, is: 'waits' },
    ]);
    await post(CHAT, 'chat/stop'); // the turn is over, and it was in it
    expect(await sent()).toEqual([
      { id: one, is: 'done' },
      { id: two, is: 'taken' },
    ]);
    await post(CHAT, 'chat/message', { text: 'Three', id: three });
    await post(CHAT, 'runs-in', { in: 'terminal', force: true });
    await post(CHAT, 'runs-in', { in: 'chat' });
    expect(await sent()).toEqual([
      { id: one, is: 'done' },
      { id: two, is: 'done' },
      { id: three, is: 'lost' },
    ]);
    expect(await stateOf()).toMatchObject({ work: 'idle', queued: 0 });
    // One with no id of its own has one all the same, that of its place in the conversation.
    await say('Four');
    expect((await sent()).at(-1)).toEqual({ id: (await page(CHAT)).messages.at(-1)!.id, is: 'taken' });
  });

  it('refuses one with "refuse", which reaches nobody, and says that word to whoever asks', async () => {
    const before = await page(CHAT);
    expect(await say('Ask me for a permission, and refuse')).toEqual({
      status: 409,
      error: 'the demo refuses a message with the word “refuse”',
    });
    expect(await page(CHAT)).toEqual(before);
    await say('What can I do here?');
    finishTurn();
    expect(recordsOf(await page(CHAT)).at(-1)).toMatchObject({ kind: 'text', text: expect.stringContaining('**refuse**') });
  });

  it('takes pictures pasted before, and a command as a command', async () => {
    const paste = (body: Buffer) =>
      fetch(`${server.url}api/pasted-images`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array(body) });
    // What it is goes by its bytes, never by what the browser says.
    expect((await paste(Buffer.from('<svg onload="x"/>'))).status).toBe(400);
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const { id } = (await (await paste(bytes)).json()) as { id: string };
    expect((await post(CHAT, 'chat/message', { text: '', images: [id] })).status).toBe(200);
    expect(recordsOf(await page(CHAT)).at(-1)).toEqual({ kind: 'picture', mediaType: 'image/jpeg', data: bytes.toString('base64') });
    finishTurn();
    await say('/cost');
    expect(recordsOf(await page(CHAT)).at(-1)).toEqual({ kind: 'command', text: '/cost' });
  });

  it('is refused empty, with a picture that is gone, with a wrong id, in Terminal and archived', async () => {
    expect(await say('  ')).toMatchObject({ status: 400, error: 'the message is empty' });
    expect(await post(CHAT, 'chat/message', {})).toMatchObject({ status: 400, error: 'text is required' });
    expect(await post(CHAT, 'chat/message', { text: 'x', id: 'x' })).toMatchObject({ status: 400 });
    expect(await post(CHAT, 'chat/message', { text: 'x', images: ['gone'] })).toMatchObject({ status: 400 });
    expect(await post(TERMINAL, 'chat/message', { text: 'x' })).toMatchObject({ status: 409, error: expect.stringContaining('Terminal') });
    scenario.setArchived(CHAT, true);
    expect(await say('x')).toMatchObject({ status: 409, error: expect.stringContaining('archived') });
  });

  it('comes from outside too (dirigent send)', async () => {
    expect(await post(CHAT, 'send', { text: 'From outside' })).toMatchObject({ status: 200, how: 'typed' });
    expect(recordsOf(await page(CHAT)).at(-1)).toEqual({ kind: 'you', text: 'From outside' });
  });
});

describe('demo Chat: new sessions start in it (chat.newSessions)', () => {
  const make = async (branch: string, prompt?: string) => {
    const res = await fetch(`${server.url}api/worktrees`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'api', branch, ...(prompt ? { prompt } : {}) }),
    });
    return ((await res.json()) as { sessionId: string }).sessionId;
  };
  const setting = (value: string | null) =>
    fetch(`${server.url}api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'chat.newSessions', value }),
    });

  it('with a first message, which it answers there; without one it waits for yours; unset it is a Terminal', async () => {
    expect((await wire(await make('feat/plain', 'Go'))).runsIn).toBeUndefined();
    expect((await setting('chat')).status).toBe(200);
    const asked = await make('feat/asked', 'Add gift cards');
    expect((await wire(asked)).runsIn).toBe('chat');
    expect(recordsOf(await page(asked))).toEqual([{ kind: 'you', text: 'Add gift cards' }]);
    finishTurn();
    expect(recordsOf(await page(asked)).at(-1)).toMatchObject({ kind: 'text' });
    const quiet = await make('feat/quiet');
    expect((await wire(quiet)).runsIn).toBe('chat');
    expect(await page(quiet)).toMatchObject({ messages: [], runs: null });
    expect(await post(quiet, 'chat/message', { text: 'Hello' })).toEqual({ status: 200, how: 'started' });
  });
});

describe('demo Chat: what it asks', () => {
  const asks = async (text: string) => {
    await say(text);
    advance(1000);
    return (await stateOf()).asks[0];
  };

  it('asks to run something for a message with "permission", and goes on once allowed', async () => {
    const ask = await asks('Show me a permission');
    expect(ask).toMatchObject({
      request: { tool: 'Bash', detail: 'npm test' },
      input: { command: 'npm test' },
      always: expect.stringContaining('npm test'),
    });
    expect(recordsOf(await page(CHAT)).at(-1)).toMatchObject({ kind: 'tool', id: ask.toolId, name: 'Bash' });
    expect((await wire(CHAT)).attention).toMatchObject({ state: 'needs_input', request: ask.request });

    expect(await post(CHAT, 'chat/answer', { askId: ask.id })).toMatchObject({ status: 400 });
    expect(await post(CHAT, 'chat/answer', { askId: ask.id, answer: 'maybe' })).toMatchObject({ status: 400 });
    expect(await post(CHAT, 'chat/answer', { askId: ask.id, answer: 'always' })).toEqual({ status: 200, ok: true });
    expect(await stateOf()).toMatchObject({ work: 'working', asks: [] });
    // Answered once: the second click finds nothing.
    expect(await post(CHAT, 'chat/answer', { askId: ask.id, answer: 'allow' })).toMatchObject({ status: 409 });

    finishTurn();
    expect(recordsOf(await page(CHAT)).slice(-2)).toMatchObject([
      { kind: 'tool-result', toolId: ask.toolId, isError: false },
      { kind: 'text', text: expect.stringContaining('tests pass') },
    ]);
    expect((await stateOf()).work).toBe('idle');
  });

  it('ends its turn when the user says no, also from the Inbox', async () => {
    const ask = await asks('permission');
    expect(await post(CHAT, 'answer', { answer: 'deny', request: { tool: 'Bash', detail: 'something else' } })).toMatchObject({
      status: 409,
    });
    expect(await post(CHAT, 'answer', { answer: 'deny', request: ask.request })).toEqual({ status: 200, ok: true });
    expect(recordsOf(await page(CHAT)).slice(-2)).toEqual([
      { kind: 'tool-result', toolId: ask.toolId, text: 'The user said no.', isError: true, denied: true },
      { kind: 'notice', text: 'Interrupted' },
    ]);
    expect(await stateOf()).toMatchObject({ work: 'idle', asks: [] });
    expect(await post(CHAT, 'answer', { answer: 'deny', request: ask.request })).toMatchObject({ status: 409 });
  });

  it('asks a question that takes several answers for a message with "question"', async () => {
    const ask = await asks('Ask me a question');
    expect(ask.questions).toMatchObject([{ multiSelect: true, options: [{}, {}, {}] }]);
    for (const answers of [[], [{ picks: [] }], [{ picks: [4] }], 'all'])
      expect(await post(CHAT, 'chat/answer', { askId: ask.id, answers })).toMatchObject({ status: 400 });
    expect(await post(CHAT, 'chat/answer', { askId: ask.id, answers: [{ picks: [1, 3], text: 'and a build' }] })).toMatchObject({
      status: 200,
    });
    expect(recordsOf(await page(CHAT)).at(-1)).toMatchObject({
      kind: 'tool-result',
      text: 'Which checks should run before I push? Unit tests, Browser tests, and a build',
    });
    finishTurn();
    expect(recordsOf(await page(CHAT)).at(-1)).toMatchObject({ kind: 'text', text: expect.stringContaining('Unit tests, Browser tests') });
  });
});

describe('demo Chat: what else it asks', () => {
  const asks = async (text: string) => {
    await say(text);
    advance(1000);
    return (await stateOf()).asks[0];
  };
  const last = async () => recordsOf(await page(CHAT)).at(-1);

  it('goes on with your words when you say no and what to do instead', async () => {
    const ask = await asks('permission');
    expect(await post(CHAT, 'chat/answer', { askId: ask.id, answer: 'deny', words: 'Only the unit tests' })).toEqual({
      status: 200,
      ok: true,
    });
    expect(await last()).toMatchObject({ kind: 'tool-result', denied: true, text: expect.stringContaining('Only the unit tests') });
    expect(await stateOf()).toMatchObject({ work: 'working', asks: [] });
    finishTurn();
    expect(await last()).toMatchObject({ kind: 'text', text: expect.stringContaining('Only the unit tests') });
  });

  it('asks whether to go ahead with a plan for a message with "plan"; a yes ends the plan mode', async () => {
    await post(CHAT, 'chat/settings', { mode: 'plan' });
    const ask = await asks('Make a plan');
    expect(ask).toMatchObject({ request: { tool: 'ExitPlanMode' }, input: { plan: expect.stringContaining('## Follow a redirect once') } });
    await post(CHAT, 'chat/answer', { askId: ask.id, answer: 'allow' });
    expect((await stateOf()).mode).toBe('default');
  });

  it('asks what an MCP server wants to know for a message with "form", and takes only what fits it', async () => {
    const ask = await asks('Show me a form');
    expect(ask.form).toMatchObject({ server: 'linear', fields: expect.any(Array) as unknown });
    expect([ask.request, ask.questions]).toEqual([undefined, undefined]);
    for (const form of [{}, { title: 'x' }, { title: 'x', priority: '9' }, 'all'])
      expect(await post(CHAT, 'chat/answer', { askId: ask.id, form }), JSON.stringify(form)).toMatchObject({ status: 400 });
    expect(await post(CHAT, 'chat/answer', { askId: ask.id, form: { title: 'x', priority: '2', labels: ['bug'], notify: false } })).toEqual(
      {
        status: 200,
        ok: true,
      },
    );
    finishTurn();
    expect(await last()).toMatchObject({ kind: 'text', text: expect.stringContaining('PAY-231') });
  });

  it('asks you to open a page for a message with "link"; declined, nothing is done', async () => {
    const ask = await asks('a link');
    expect(ask.form).toMatchObject({ server: 'linear', url: expect.stringMatching(/^https:/) });
    expect(await post(CHAT, 'chat/answer', { askId: ask.id, decline: true })).toEqual({ status: 200, ok: true });
    finishTurn();
    expect(await last()).toMatchObject({ kind: 'text', text: expect.stringContaining('nothing was filed') });
  });
});

describe('demo Chat: what it runs beside its words', () => {
  const act = (body: object) => post(CHAT, 'chat/do', body);
  const tasks = async (): Promise<ChatTask[]> => (await stateOf()).tasks;
  const agentPage = async (query: Record<string, string>): Promise<ChatRecord[]> =>
    recordsOf((await (await fetch(`${url(CHAT, 'chat/agent')}?${new URLSearchParams(query)}`)).json()) as ChatPageWire);

  it('a command in the background, for "background": the turn ends, what it prints grows, and its end is said', async () => {
    await say('Run it in the background');
    advance(1000);
    const [task] = await tasks();
    expect(task).toMatchObject({ kind: 'shell', background: true, is: 'running' });
    const call = recordsOf(await page(CHAT)).slice(-2);
    expect(call).toMatchObject([
      { kind: 'tool', id: task.toolId },
      { kind: 'tool-result', toolId: task.toolId, background: true },
    ]);
    for (let i = 0; i < 8; i++) advance(1000);
    expect((await stateOf()).work).toBe('idle');
    const output = async () => (await ask({ ask: 'output', taskId: task.id })).text;
    const first = await output();
    advance(3000);
    const more = await output();
    expect(more.startsWith(first)).toBe(true);
    expect(more.length).toBeGreaterThan(first.length);
    finishTurn();
    expect((await tasks())[0]).toMatchObject({ is: 'done', endedAt: expect.any(String) as string });
    expect(recordsOf(await page(CHAT)).at(-1)).toMatchObject({ kind: 'notice', ended: { toolId: task.toolId, is: 'done' } });
  });

  it('it can be stopped, once', async () => {
    await say('background');
    advance(1000);
    const [{ id, toolId }] = await tasks();
    expect(await act({ do: 'stop-task', taskId: id })).toEqual({ status: 200, ok: true });
    expect((await tasks())[0].is).toBe('stopped');
    expect(recordsOf(await page(CHAT)).at(-1)).toMatchObject({ ended: { toolId, is: 'stopped' } });
    expect(await act({ do: 'stop-task', taskId: id })).toMatchObject({ status: 409 });
    finishTurn();
    expect((await tasks())[0].is).toBe('stopped');
  });

  it('a long one the turn waits for, for "long": sent to the background, the turn goes on and so does the command', async () => {
    await say('Something long');
    advance(2500);
    const [task] = await tasks();
    expect(task).toMatchObject({ background: false, is: 'running' });
    expect(await act({ do: 'background', toolId: task.toolId })).toEqual({ status: 200, ok: true });
    expect(await act({ do: 'background', toolId: task.toolId })).toMatchObject({ status: 409 });
    expect((await tasks())[0]).toMatchObject({ background: true, is: 'running' });
    for (let i = 0; i < 10; i++) advance(500);
    expect(await stateOf()).toMatchObject({ work: 'idle', tasks: [{ is: 'running' }] });
  });

  it('a stopped turn takes with it what it waited for, not what runs in the background', async () => {
    await say('background');
    for (let i = 0; i < 6; i++) advance(1000);
    await say('Something long');
    advance(1000);
    expect((await tasks()).map((t) => t.is)).toEqual(['running', 'running']);
    await post(CHAT, 'chat/stop');
    expect((await tasks()).map((t) => t.is)).toEqual(['running', 'stopped']);
  });

  it('a subagent, for "subagent": its own conversation grows by steps and can be read by its call', async () => {
    await say('Send a subagent');
    advance(1000);
    const [task] = await tasks();
    expect(task).toMatchObject({ kind: 'agent', agentType: 'Explore', background: false });
    expect(await agentPage({ tool: task.toolId! })).toEqual([]);
    advance(2000);
    advance(2000);
    const early = await agentPage({ tool: task.toolId! });
    expect(early).toMatchObject([{ kind: 'you' }, { kind: 'tool', name: 'Grep' }]);
    expect((await tasks())[0]).toMatchObject({ now: 'Searching for fetch(', toolUses: 1 });
    finishTurn();
    expect((await agentPage({ tool: task.toolId! })).length).toBeGreaterThan(early.length);
    expect((await tasks())[0].is).toBe('done');
    expect((await fetch(url(CHAT, 'chat/agent'))).status).toBe(400);
    expect((await fetch(`${url(CHAT, 'chat/agent')}?tool=a&agent=b`)).status).toBe(400);
  });

  it('a workflow, for "workflow": its agents go in their phases, and what each said can be read by its id', async () => {
    await say('Start a workflow');
    advance(1000);
    const agents = async () => (await tasks())[0].workflow!.agents.map((a) => a.is);
    expect(await agents()).toEqual(Array(6).fill('waiting'));
    advance(2000);
    expect(await agents()).toEqual(['running', 'running', 'running', 'waiting', 'waiting', 'waiting']);
    finishTurn();
    const [task] = await tasks();
    expect([task.is, await agents()]).toEqual(['done', Array(6).fill('done')]);
    const report = task.workflow!.agents.at(-1)!;
    expect((await agentPage({ agent: report.id! })).at(-1)).toMatchObject({ kind: 'text', text: report.result });
  });
});

describe('demo Chat: what happens to it, and what it can be asked and told', () => {
  const act = (body: object) => post(CHAT, 'chat/do', body);

  it('compacts for /compact, and has room again', async () => {
    const full = (await stateOf()).context!.used;
    await say('/compact');
    advance(1000);
    expect((await stateOf()).doing).toEqual({ is: 'compacting' });
    advance(4000);
    expect(await stateOf()).toMatchObject({ doing: null, work: 'idle' });
    expect((await stateOf()).context!.used).toBeLessThan(full / 2);
  });

  it('tries again by itself for "retry", and says when', async () => {
    await say('retry');
    advance(1000);
    const { doing } = await stateOf();
    expect(doing).toMatchObject({ is: 'retrying', attempt: 1, until: new Date(clock + 5000).toISOString() });
    advance(5000);
    expect((await stateOf()).doing).toMatchObject({ attempt: 2 });
    finishTurn();
    expect(await stateOf()).toMatchObject({ doing: null, work: 'idle' });
  });

  it('is near a limit after "limit", and counts its turn, its thinking and its context', async () => {
    const quiet = await stateOf();
    expect(quiet).toMatchObject({ turnSince: null, lastTurnMs: null, thinkingTokens: null, effort: 'medium' });
    expect(quiet.limits.map((l) => [l.window, l.used])).toEqual([
      ['five_hour', 0.41],
      ['seven_day', 0.23],
    ]);
    await say('limit');
    expect(await stateOf()).toMatchObject({ turnSince: new Date(clock).toISOString(), thinkingTokens: expect.any(Number) as number });
    finishTurn();
    const after = await stateOf();
    expect(after.limits[0]).toMatchObject({ window: 'five_hour', used: 0.92 });
    expect(after.lastTurnMs).toBeGreaterThan(0);
    expect(after.context!.used).toBeGreaterThan(quiet.context!.used);
  });

  it('takes back a message that waits, and not one it took', async () => {
    const [one, two] = [1, 2].map((n) => `${n}1111111-2222-4333-8444-555555555555`);
    await post(CHAT, 'chat/message', { text: 'One', id: one });
    await post(CHAT, 'chat/message', { text: 'Two', id: two });
    expect(await act({ do: 'take-back', messageId: two })).toEqual({ status: 200, ok: true });
    expect(await stateOf()).toMatchObject({ queued: 0, sent: [{ id: one, is: 'taken' }] });
    expect(await act({ do: 'take-back', messageId: one })).toMatchObject({ status: 409 });
    finishTurn();
    expect(recordsOf(await page(CHAT))).not.toContainEqual({ kind: 'you', text: 'Two' });
  });

  it('puts files back to before a message of yours: it says which first, and then there is nothing left to put back', async () => {
    let at = await page(CHAT);
    const yours = [at];
    while (at.before) yours.unshift((at = await page(CHAT, { before: at.before })));
    const [first] = yours.flatMap((p) => p.messages).filter((m) => m.records.some((r) => r.kind === 'you'));
    const change = await ask({ ask: 'rewind', messageId: first.id! });
    expect(change).toMatchObject({ can: true, files: expect.arrayContaining([expect.any(String)]) as unknown });
    expect(change.removed).toBeGreaterThan(0);
    expect(await act({ do: 'rewind', messageId: first.id })).toEqual({ status: 200, ok: true });
    expect(await ask({ ask: 'rewind', messageId: first.id! })).toMatchObject({ can: true, files: [] });
    expect(await ask({ ask: 'rewind', messageId: 'nobody' })).toMatchObject({ can: false, why: expect.any(String) as string });
    expect(await act({ do: 'rewind', messageId: 'nobody' })).toMatchObject({ status: 409 });
  });

  it('answers each question of the page, and nothing else', async () => {
    const context = await ask({ ask: 'context' });
    expect(context.used).toBe((await stateOf()).context!.used);
    expect(context.parts.reduce((sum, p) => sum + p.tokens, 0)).toBeCloseTo(context.window, -1);
    expect((await ask({ ask: 'usage' })).limits).toEqual((await stateOf()).limits);
    expect((await ask({ ask: 'files', query: 'PROBE' })).files).toEqual(['src/webhooks/probe.ts', 'tests/webhooks/probe.test.ts']);
    expect((await ask({ ask: 'rules' })).rules.map((r) => r.does)).toContain('deny');
    expect(await post(CHAT, 'chat/ask', { ask: 'everything' })).toMatchObject({ status: 409 });
    expect(await post(CHAT, 'chat/do', { do: 'everything' })).toMatchObject({ status: 409 });
    expect(await post(TERMINAL, 'chat/ask', { ask: 'usage' })).toMatchObject({ status: 409 });
  });

  it('has MCP servers that can be connected again, turned off and on', async () => {
    const is = async () => Object.fromEntries((await ask({ ask: 'mcp' })).servers.map((m) => [m.name, m.is]));
    expect(await is()).toEqual({ github: 'connected', linear: 'needs-auth', postgres: 'failed' });
    expect(await act({ do: 'mcp-reconnect', server: 'postgres' })).toEqual({ status: 200, ok: true });
    expect(await act({ do: 'mcp-reconnect', server: 'linear' })).toMatchObject({ status: 409, error: expect.stringContaining('sign in') });
    expect(await act({ do: 'mcp-toggle', server: 'github', on: false })).toEqual({ status: 200, ok: true });
    expect(await is()).toEqual({ github: 'disabled', linear: 'needs-auth', postgres: 'connected' });
    expect(await act({ do: 'mcp-toggle', server: 'nobody', on: true })).toMatchObject({ status: 409 });
  });

  it('goes on in another conversation of its folder, and back; asked first while it works', async () => {
    const all = async () =>
      ((await (await fetch(url(CHAT, 'chat/conversations'))).json()) as { conversations: ChatConversation[] }).conversations;
    const [now, before] = await all();
    expect([now.current, before.current, before.title]).toEqual([true, undefined, 'Why does the webhook list take four seconds to open?']);
    await say('One');
    expect(await post(CHAT, 'chat/conversation', { id: before.id })).toMatchObject({ status: 409, working: true });
    expect(await post(CHAT, 'chat/conversation', { id: before.id, force: true })).toEqual({ status: 200, id: before.id, how: 'restarted' });
    expect(await page(CHAT)).toMatchObject({ conversation: before.id, live: { state: { work: 'idle' } } });
    expect((await all()).map((c) => c.id)).toContain(now.id);
    expect(await post(CHAT, 'chat/conversation', { id: now.id })).toMatchObject({ status: 200 });
    expect(recordsOf(await page(CHAT))).toContainEqual({ kind: 'you', text: 'One' });
    expect(await post(CHAT, 'chat/conversation', { id: 'nobody' })).toMatchObject({ status: 409 });
  });
});

describe('demo Chat: stop and settings', () => {
  it('stops a turn: what it had written is gone, and nothing of it comes later', async () => {
    await say('Tell me');
    advance(1500);
    expect((await stateOf()).live).not.toBeNull();
    expect(await post(CHAT, 'chat/stop')).toEqual({ status: 200, ok: true });
    const stopped = await page(CHAT);
    expect(recordsOf(stopped).at(-1)).toEqual({ kind: 'notice', text: 'Interrupted' });
    expect(stopped.live?.state).toMatchObject({ work: 'idle', live: null });
    finishTurn();
    expect(await page(CHAT)).toEqual(stopped);
    // Nothing runs: nothing to stop, and that is no error.
    expect(await post(CHAT, 'chat/stop')).toEqual({ status: 200, ok: true });
    expect(await page(CHAT)).toEqual(stopped);
  });

  it('sets the model or the mode it offers, one at a time', async () => {
    expect(await post(CHAT, 'chat/settings', { model: 'opus' })).toEqual({ status: 200, ok: true });
    expect(await post(CHAT, 'chat/settings', { mode: 'plan' })).toEqual({ status: 200, ok: true });
    expect(await stateOf()).toMatchObject({ model: 'opus', mode: 'plan' });
    expect(await post(CHAT, 'chat/settings', { model: 'opus', mode: 'plan' })).toMatchObject({ status: 400 });
    expect(await post(CHAT, 'chat/settings', { mode: 'bypassPermissions' })).toMatchObject({ status: 400 });
    expect(await post(CHAT, 'chat/settings', { model: 'gpt' })).toMatchObject({ status: 409 });
    expect(await post(TERMINAL, 'chat/settings', { model: 'opus' })).toMatchObject({ status: 409 });
  });

  it('sets how hard it thinks, as far as its model takes that', async () => {
    expect(await post(CHAT, 'chat/settings', { effort: 'max' })).toMatchObject({ status: 409 });
    expect(await post(CHAT, 'chat/settings', { effort: 'high' })).toEqual({ status: 200, ok: true });
    expect((await stateOf()).effort).toBe('high');
    await post(CHAT, 'chat/settings', { model: 'haiku' });
    expect((await stateOf()).effort).toBeNull();
  });
});

describe('demo Chat: Terminal or Chat', () => {
  /** The first frame of a session's terminal: its screen, or why there is none. */
  const terminal = (id: string) =>
    new Promise<{ type: string; message?: string; data?: string; final?: boolean }>((resolve, reject) => {
      const ws = new WebSocket(`${server.url.replace(/^http/, 'ws')}ws/sessions/${id}/terminal`);
      ws.on('error', reject);
      ws.once('message', (raw: Buffer) => {
        resolve(JSON.parse(raw.toString()) as { type: string });
        ws.close();
      });
    });

  it('has no terminal and no screen while it is in Chat', async () => {
    expect(await terminal(CHAT)).toMatchObject({
      type: 'error',
      final: true,
      message: expect.stringContaining('dirigent attach --terminal'),
    });
    expect((await fetch(url(CHAT, 'screen'))).status).toBe(409);
  });

  it('switches to Terminal and back, the same conversation in both', async () => {
    expect(await post(CHAT, 'runs-in', { in: 'chat' })).toEqual({ status: 200, in: 'chat', how: 'same' });
    await say('Before the switch');
    finishTurn();
    expect(await post(CHAT, 'runs-in', { in: 'terminal' })).toEqual({ status: 200, in: 'terminal', how: 'restarted' });
    expect((await wire(CHAT)).runsIn).toBeUndefined();
    expect(await page(CHAT)).toMatchObject({ runs: 'terminal' });
    const shown = await terminal(CHAT);
    expect(shown.type).toBe('replay');
    expect(shown.data).toContain('> Before the switch');

    scenario.input(CHAT, 'Typed in the terminal');
    advance(8000);
    expect(await post(CHAT, 'runs-in', { in: 'chat' })).toEqual({ status: 200, in: 'chat', how: 'restarted' });
    const p = await page(CHAT);
    expect(p.live?.state.work).toBe('idle');
    expect(recordsOf(p)).toContainEqual({ kind: 'you', text: 'Typed in the terminal' });
  });

  it('asks first while something runs in the background though its turn is over, and stops that when told to', async () => {
    await say('Run it in the background');
    for (let i = 0; i < 6; i++) advance(1000);
    expect((await page(CHAT)).live?.state.work).toBe('idle');
    const [task] = (await stateOf()).tasks;
    expect(task.is).toBe('running');
    expect(await post(CHAT, 'runs-in', { in: 'terminal' })).toMatchObject({ status: 409, working: true });
    expect(await post(CHAT, 'runs-in', { in: 'terminal', force: true })).toMatchObject({ status: 200, how: 'restarted' });
    expect(recordsOf(await page(CHAT)).at(-1)).toMatchObject({ kind: 'notice', ended: { toolId: task.toolId, is: 'stopped' } });
  });

  it('asks first while its agent works, and cuts the turn when told to', async () => {
    const refused = await post(BUSY, 'runs-in', { in: 'chat' });
    expect(refused).toMatchObject({
      status: 409,
      working: true,
      error: expect.stringContaining('switching to Chat now cuts that turn off'),
    });
    expect((await wire(BUSY)).runsIn).toBeUndefined();
    expect(await post(BUSY, 'runs-in', { in: 'chat', force: true })).toMatchObject({ status: 200, how: 'restarted' });
    const cut = await page(BUSY);
    expect(recordsOf(cut).at(-1)).toEqual({ kind: 'notice', text: 'Interrupted' });
    expect(cut.live?.state.work).toBe('idle');
    // The scripted day ends that turn at 45 seconds in its terminal: not in its Chat.
    advance(60_000);
    expect(recordsOf(await page(BUSY)).at(-1)).toEqual({ kind: 'notice', text: 'Interrupted' });
  });

  it('records it for a session whose agent does not run, and its first message starts it', async () => {
    expect((await page(TERMINAL)).runs).toBeNull(); // asleep
    expect(await post(TERMINAL, 'runs-in', { in: 'chat' })).toEqual({ status: 200, in: 'chat', how: 'recorded' });
    expect(await post(TERMINAL, 'chat/message', { text: 'Go on' })).toEqual({ status: 200, how: 'started' });
    expect(await page(TERMINAL)).toMatchObject({ runs: 'chat', live: { state: { work: 'working' } } });
  });

  it('keeps its account while it is in Chat, alone and with all of them, as the real one', async () => {
    const refused = await post(CHAT, 'account', { to: 'work' });
    expect(refused).toMatchObject({
      status: 409,
      error: expect.stringMatching(/^stays on default: it is in Chat, .*switch it to Terminal/),
    });
    const all = await fetch(`${server.url}api/accounts/work/sessions`, { method: 'POST', body: '{}' });
    const { sessions } = (await all.json()) as { sessions: Array<{ id: string; error?: string }> };
    expect(sessions.filter((s) => s.error).map((s) => s.id)).toEqual([CHAT]);
    expect((await wire(CHAT)).account).toBeUndefined();
    await post(CHAT, 'runs-in', { in: 'terminal' });
    expect((await post(CHAT, 'account', { to: 'work' })).status).toBe(200);
  });

  it('refuses anything else', async () => {
    expect(await post(CHAT, 'runs-in', { in: 'window' })).toMatchObject({ status: 400 });
    expect(await post('demo-nobody', 'runs-in', { in: 'chat' })).toMatchObject({ status: 404 });
    scenario.setArchived(CHAT, true);
    expect(await post(CHAT, 'runs-in', { in: 'terminal' })).toMatchObject({ status: 409 });
  });
});
