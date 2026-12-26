// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatTask } from '../../src/core/chat/chat-live.js';
import type { ChatRecord } from '../../src/core/chat/chat-view.js';
import { ChatItems } from '../../src/web/src/components/Chat/ChatMessages.js';
import { ChatRunning } from '../../src/web/src/components/Chat/ChatRunning.js';
import { ChatSubagent } from '../../src/web/src/components/Chat/ChatSubagent.js';
import { ChatCallOutput, ChatCallTask } from '../../src/web/src/components/Chat/ChatTask.js';
import type { Chat, Heard, Told } from '../../src/web/src/hooks/use-chat.js';
import { chatWith, FakeChat, inPage, pageWith, stateWith, type TestPage } from './chat-parts.js';

/** What an agent in Chat runs beside its words: the strip over the box, what a call's card says of it, and what a subagent did. */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const START = '2026-12-24T10:00:00Z';
const task = (id: string, over: Partial<ChatTask> = {}): ChatTask => ({
  id,
  toolId: `call-${id}`,
  kind: 'shell',
  name: `run ${id}`,
  background: true,
  is: 'running',
  startedAt: START,
  ...over,
});
const explore = task('b', { kind: 'agent', name: 'Look around', agentType: 'Explore', now: 'Reading a.ts' });
const over = (t: ChatTask, is: ChatTask['is'] = 'done'): ChatTask => ({ ...t, is, endedAt: '2026-12-24T10:00:31Z' });

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-24T10:01:12Z') });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const $ = <E extends Element = HTMLElement>(selector: string) => container.querySelector<E>(selector);
const $$ = <E extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<E>(selector)];
const click = (el: Element | null) => act(async () => (el as HTMLElement).click());
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const show = async (part: ReactNode, chat: Partial<Chat>, on: Partial<TestPage> = {}) => {
  const page = pageWith({ store: new FakeChat(chatWith(chat)), ...on });
  await act(async () => root.render(inPage(part, page)));
  return page;
};
/** What it runs now. */
const runs = (page: TestPage, ...tasks: ChatTask[]) => page.store.say({ state: stateWith({ tasks }) });
const running = (tasks: ChatTask[], chat: Partial<Chat> = {}, on: Partial<TestPage> = {}) =>
  show(createElement(ChatRunning), { state: stateWith({ tasks }), ...chat }, on);

/** Its agent answers `ask` with these outputs in turn, the last one again and again. */
const prints = (...outputs: Array<string | Heard<{ text: string; cut: boolean }>>) =>
  vi.fn(async () => {
    const next = outputs.length > 1 ? outputs.shift()! : outputs[0];
    return typeof next === 'string' ? { ok: true as const, answer: { text: next, cut: false } } : next;
  });
const asks = (ask: unknown) => ({ ask: ask as Chat['ask'] });
const pageOf = (...records: ChatRecord[]) => ({
  ...{ messages: records.map((r, at) => ({ at, records: [r] })), before: null, after: 'x', more: false, reset: false },
});
const serves = (of: (url: string) => unknown) => {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    const body = of(url);
    return body instanceof Error
      ? { ok: false, status: 502, json: async () => ({ error: body.message }) }
      : { ok: true, status: 200, json: async () => body };
  });
  return asked;
};

const head = () => $<HTMLButtonElement>('.wd-card-fold')!;
const row = (name: string) => $$('.wd-card-body > .wd-chat-tasks > li').find((li) => li.textContent!.includes(name))!;
const button = (label: string) => $<HTMLButtonElement>(`[aria-label="${label}"]`);
const unfold = (name: string) => click(row(name).querySelector('button[aria-expanded]'));

describe('ChatRunning', () => {
  it('nothing runs: nothing there', async () => {
    await running([task('a', { is: 'stopped' })]);
    expect(container.innerHTML).toBe('');
    await show(createElement(ChatRunning), { state: null });
    expect(container.innerHTML).toBe('');
  });

  it('one line for all of them; open, a row each with what it does now, what it counts and its own Stop', async () => {
    const answers: Told[] = [{ ok: false, error: 'it ended already' }, { ok: true }];
    const does = vi.fn(async () => answers.shift()!);
    const page = await running([task('a'), { ...explore, tokens: 6200, toolUses: 1 }], { act: does });
    expect([head().textContent, head().getAttribute('aria-expanded'), $$('li').length]).toEqual([
      '2 running: run a · Look around',
      'false',
      0,
    ]);
    await click(head());
    expect($$('li').map((li) => li.textContent)).toEqual([
      'Command: run a1m 12sStop',
      'Subagent: Look aroundReading a.ts1m 12s · 6.2k tokens · 1 tool useStop',
    ]);
    await pass(3000);
    expect(row('run a').textContent).toContain('1m 15s');

    await click(button('Stop: Look around'));
    expect(does).toHaveBeenLastCalledWith({ do: 'stop-task', taskId: 'b' });
    expect(page.say).toHaveBeenLastCalledWith('it ended already');
    await click(button('Stop: Look around'));
    expect(page.say).toHaveBeenLastCalledWith(null);
    // It goes with the task: until then a second press does nothing.
    await click(button('Stopping…: Look around'));
    expect(does).toHaveBeenCalledTimes(2);
    runs(page, task('a'), over(explore, 'stopped'));
    expect(head().textContent).toBe('1 running');
    expect($$('li')).toHaveLength(1);
  });

  it('nothing is stopped or sent to the background while the session is switched', async () => {
    await running([task('a', { background: false })], asks(prints('x')), { closed: 'Switching to Terminal…' });
    await click(head());
    expect([button('Stop: run a')!.disabled, button('Run in background: run a')!.disabled]).toEqual([true, true]);
  });

  it('the only one is open at once: its output, as text, read again while it runs', async () => {
    const ask = prints('\x1b[32mok\x1b[0m 1', 'ok 1\nok 2 <b>x</b>');
    const page = await running([task('a')], asks(ask));
    await click(head());
    expect(ask).toHaveBeenCalledWith({ ask: 'output', taskId: 'a' });
    const printed = () => $('.wd-chat-printed')!;
    expect([printed().textContent, printed().getAttribute('aria-label')]).toEqual(['ok 1', 'What it printed: run a']);
    await pass(2000);
    expect(printed().textContent).toBe('ok 1\nok 2 <b>x</b>');
    expect(printed().querySelector('b')).toBeNull();

    // Closed, or its tab behind another one: nothing is asked.
    await unfold('run a');
    ask.mockClear();
    await pass(10_000);
    expect([ask.mock.calls.length, $('.wd-chat-printed')]).toEqual([0, null]);
    await unfold('run a');
    await act(async () => root.render(inPage(createElement(ChatRunning), { ...page, shown: false })));
    ask.mockClear();
    await pass(10_000);
    expect(ask).not.toHaveBeenCalled();
  });

  it('what you select in its output stays, until you let go of it', async () => {
    await running([task('a')], asks(prints('one', 'two')));
    await click(head());
    document.getSelection()!.selectAllChildren($('.wd-chat-printed')!);
    await pass(4000);
    expect($('.wd-chat-printed')!.textContent).toBe('one');
    document.getSelection()!.removeAllRanges();
    await pass(2000);
    expect($('.wd-chat-printed')!.textContent).toBe('two');
  });

  it('says when it printed nothing yet, that there is more above, and why it can’t be read; what was read stays', async () => {
    const no = { ok: false as const, error: 'Claude Code didn’t answer within 10 s' };
    await running([task('a')], asks(prints('', { ok: true, answer: { text: 'the end', cut: true } }, no, 'again')));
    await click(head());
    expect($('.wd-chat-output')!.textContent).toBe('It has printed nothing yet.');
    await pass(2000);
    expect($('.wd-chat-output')!.textContent).toBe('Only the end of what it printed:the end');
    await pass(2000);
    expect($('.wd-chat-printed')!.textContent).toBe('the end');
    expect($('.wd-chat-bad')!.textContent).toBe(`Its output can't be read: ${no.error}`);
    await pass(2000);
    expect([$('.wd-chat-printed')!.textContent, $('.wd-chat-bad')]).toEqual(['again', null]);
  });

  it('the one you look into stays once it ended, with the last of its output, until you close it', async () => {
    const ask = prints('ok 1', 'ok 1\n14 passed');
    const page = await running([task('a')], asks(ask));
    await click(head());
    runs(page, over(task('a')));
    await pass(0);
    expect(head().textContent).toBe('Nothing runs now');
    expect(row('run a').textContent).toContain('done · 31s');
    expect($('.wd-chat-printed')!.textContent).toBe('ok 1\n14 passed');
    ask.mockClear();
    await pass(10_000);
    expect(ask).not.toHaveBeenCalled();
    const close = button('Close: run a')!;
    close.focus();
    await click(close);
    expect(container.innerHTML).toBe('');
    expect(page.toBox).toHaveBeenCalled();
    // The next one that runs doesn't open it.
    runs(page, task('n'));
    expect(head().getAttribute('aria-expanded')).toBe('false');
  });

  it('its agent knows nothing more of it once it ended: what was read stays, with nothing wrong about it', async () => {
    const page = await running([task('a')], asks(prints('ok 1', { ok: false, error: 'nothing is known of that any more' })));
    await click(head());
    runs(page, over(task('a')));
    await pass(0);
    expect([$('.wd-chat-printed')!.textContent, $('.wd-chat-bad')]).toEqual(['ok 1', null]);
  });

  it('the end of what a row shows stays in view as it grows and as its own line does, not once you scrolled away or unfolded something in it', async () => {
    let high = 50;
    let grows = () => {};
    // Nothing is laid out here: the strip is 100 high, the row's own line is at 30 in it, and what it shows starts at 50.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(told: () => void) {
          grows = told;
        }
        observe() {}
        disconnect() {}
      },
    );
    const strip = () => $('.wd-card-body')!;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('wd-chat-task-more')) return new DOMRect(0, 50 - strip().scrollTop, 0, high);
      if (this.classList.contains('wd-chat-task')) return new DOMRect(0, 30 - strip().scrollTop, 0, 20 + high);
      return new DOMRect(0, 0, 0, 100);
    });
    const grown = (to: number) => {
      high = to;
      grows();
      return strip().scrollTop;
    };
    await running([task('w', { kind: 'workflow', workflow: { phases: [], agents: [{ id: 'x', label: 'Bugs', is: 'running' }] } })]);
    await click(head());
    // Its name and its Stop are on its line: that is at the top then, and what comes more is out of view.
    expect([grown(70), grown(100), grown(120)]).toEqual([20, 30, 30]);
    strip().scrollTop = 0;
    expect(grown(150)).toBe(0);
    // You went to its end yourself, past its line.
    strip().scrollTop = 100;
    expect(grown(160)).toBe(110);
    serves(() => pageOf());
    const before = grows;
    await click($('.wd-chat-workflow button[aria-expanded]'));
    high = 300;
    before();
    expect(strip().scrollTop).toBe(110);
  });

  it('the one you stopped goes, and the focus from its button to the message box', async () => {
    const page = await running([task('a')], asks(prints('ok 1')));
    await click(head());
    button('Stop: run a')!.focus();
    await click(button('Stop: run a'));
    expect(page.toBox).not.toHaveBeenCalled();
    runs(page, over(task('a'), 'stopped'));
    await pass(0);
    expect(container.innerHTML).toBe('');
    expect(page.toBox).toHaveBeenCalled();
  });

  it('a command or a subagent the turn waits for can go on in the background', async () => {
    const does = vi.fn(async (): Promise<Told> => ({ ok: true }));
    const page = await running([task('a', { background: false }), task('c'), { ...explore, background: false }], { act: does });
    await click(head());
    expect(button('Run in background: run c')).toBeNull();
    expect(button('Run in background: Look around')).not.toBeNull();
    button('Run in background: run a')!.focus();
    await click(button('Run in background: run a'));
    expect(does).toHaveBeenLastCalledWith({ do: 'background', toolId: 'call-a' });
    runs(page, task('a'));
    await pass(0);
    expect(button('Run in background: run a')).toBeNull();
    expect(page.toBox).toHaveBeenCalledTimes(1);
  });

  it('a subagent opens its own conversation, one row at a time; one of a kind that isn’t known has nothing to open', async () => {
    const asked = serves(() => pageOf({ kind: 'you', text: 'Look' }, { kind: 'text', text: 'Two places.' }));
    await running([task('a'), explore, task('o', { kind: 'other', name: 'watch' })], asks(prints('x')));
    await click(head());
    // Three of them: none is open by itself.
    expect($$('.wd-chat-task-more')).toHaveLength(0);
    expect(row('watch').querySelector('button[aria-expanded]')).toBeNull();
    await unfold('Look around');
    expect(asked[0]).toBe('/api/sessions/s1/chat/agent?tool=call-b');
    expect(row('Look around').querySelector('.wd-chat-text')!.textContent).toContain('Two places.');
    // Its row says what it counts: its conversation doesn't say it again.
    expect($('.wd-chat-subagent-head')).toBeNull();
    await unfold('run a');
    expect($$('.wd-chat-task-more')).toHaveLength(1);
    expect(row('run a').querySelector('.wd-chat-printed')).not.toBeNull();
  });

  it('a row you open comes into view with its own line, on which its name and its Stop are', async () => {
    const shown: Element[] = [];
    const scrolls = Element.prototype as { scrollIntoView?: unknown };
    scrolls.scrollIntoView = function (this: Element) {
      shown.push(this);
    };
    try {
      await running([task('a'), explore]);
      await click(head());
      shown.length = 0;
      await unfold('Look around');
      expect(shown).toEqual([row('Look around')]);
    } finally {
      delete scrolls.scrollIntoView;
    }
  });

  it('a workflow opens its phases and agents, and each agent that began its conversation', async () => {
    const asked = serves(() => pageOf({ kind: 'text', text: 'One bug.' }));
    const workflow: ChatTask['workflow'] = {
      phases: ['Look', 'Check'],
      agents: [
        { id: 'a1', label: 'Bugs', phase: 'Look', is: 'done', tokens: 14_000, toolUses: 6, ms: 9000, result: 'One\x1b[1m bug.' },
        { id: 'a2', label: 'Tests', phase: 'Look', is: 'running' },
        { label: 'Real?', phase: 'Check', is: 'waiting' },
      ],
    };
    await running([task('w', { kind: 'workflow', name: 'review', workflow })]);
    await click(head());
    expect($$('.wd-chat-workflow-phase').map((p) => p.textContent)).toEqual(['Look1 of 2 done', 'Check0 of 1 done']);
    const agents = () => $$('.wd-chat-workflow li');
    expect(agents().map((li) => li.textContent)).toEqual([
      'done: BugsOne bug.9s · 14k tokens · 6 tool uses',
      'running: Tests',
      'waiting: Real?',
    ]);
    expect(agents()[2].querySelector('button')).toBeNull();
    await click(agents()[0].querySelector('button'));
    expect(asked[0]).toBe('/api/sessions/s1/chat/agent?agent=a1');
    expect(agents()[0].querySelector('.wd-chat-subagent .wd-chat-text')!.textContent).toContain('One bug.');
    await click(agents()[1].querySelector('button'));
    expect($$('.wd-chat-subagent')).toHaveLength(1);
  });
});

describe('for the card of the call that started one', () => {
  const card = () =>
    createElement(
      'div',
      null,
      createElement(ChatCallTask, { toolId: 'call-a' }),
      createElement(ChatCallOutput, { key: 'o', toolId: 'call-a' }),
    );

  it('how it stands, how long, Run in background, and what it printed so far', async () => {
    const does = vi.fn(async (): Promise<Told> => ({ ok: true }));
    const page = await show(card(), {
      state: stateWith({ tasks: [task('a', { background: false })] }),
      act: does,
      ...asks(prints('ok 1')),
    });
    expect($('.wd-chat-call-task')!.textContent).toBe('1m 12sRun in background');
    expect($('.wd-chat-printed')!.textContent).toBe('ok 1');
    await click(button('Run in background: run a'));
    expect(does).toHaveBeenCalledWith({ do: 'background', toolId: 'call-a' });
    runs(page, task('a'));
    expect($('.wd-chat-call-task')!.textContent).toBe('in the background · 1m 12s');
    runs(page, over(task('a'), 'failed'));
    expect($('.wd-chat-call-task')!.textContent).toBe('failed · after 31s');
  });

  it('nothing where nothing is known of it, and no output of what isn’t a command', async () => {
    await show(card(), { state: stateWith() });
    expect(container.textContent).toBe('');
    await show(card(), { state: null });
    expect(container.textContent).toBe('');
    await show(card(), { state: stateWith({ tasks: [{ ...explore, toolId: 'call-a' }] }) });
    expect($('.wd-chat-output')).toBeNull();
  });
});

describe('ChatSubagent', () => {
  const subagent = (of: { tool: string } | { agent: string }) => createElement(ChatSubagent, { of, Items: ChatItems });

  it('is its own conversation, drawn as the session’s is: text as text, nothing fetched', async () => {
    const said = 'Two places.\n\n![x](https://example.com/x.png) <img src="https://example.com/y.png">';
    serves(() => pageOf({ kind: 'you', text: 'Find <b>it</b>' }, { kind: 'text', text: said }));
    await show(subagent({ tool: 'call-b' }), { state: stateWith({ tasks: [over({ ...explore, tokens: 24_300, toolUses: 6 })] }) });
    expect($('section')!.getAttribute('aria-label')).toBe('What this agent did');
    expect($('.wd-chat-subagent-head')!.textContent).toBe('Exploredone · 31s · 24k tokens · 6 tool uses');
    expect($('.wd-chat-text')!.textContent).toContain('Two places.');
    // What it was asked isn't yours, and is there when you want it.
    expect($('.wd-chat-you')).toBeNull();
    expect($('section')!.textContent).not.toContain('Find');
    await click($('.wd-chat-subagent-asked button'));
    expect($('.wd-chat-subagent-asked p')!.textContent).toBe('Find <b>it</b>');
    expect($('img')).toBeNull();
  });

  it('while it works: what it does now under what it did, which comes in by itself', async () => {
    const pages = [
      pageOf({ kind: 'text', text: 'First.' }),
      { ...pageOf(), messages: [{ at: 9, records: [{ kind: 'text', text: 'Then.' }] }] },
    ];
    serves(() => pages.shift() ?? pageOf());
    const page = await show(subagent({ tool: 'call-b' }), { state: stateWith({ tasks: [explore] }) });
    expect($('.wd-chat-subagent-head')!.textContent).toBe('Explorerunning · 1m 12s');
    expect($('.wd-chat-subagent-now')!.textContent).toBe('Reading a.ts');
    await pass(2000);
    expect($('.wd-chat-messages')!.textContent).toContain('Then.');
    runs(page, over(explore));
    expect($('.wd-chat-subagent-now')).toBeNull();
  });

  it('older steps come in above, without what it was asked until that is there', async () => {
    const asked = serves((url) =>
      url.includes('before=')
        ? { ...pageOf({ kind: 'you', text: 'Look' }, { kind: 'text', text: 'Old.' }) }
        : { ...pageOf(), before: 'b', messages: [{ at: 90, records: [{ kind: 'text', text: 'New.' }] }] },
    );
    await show(subagent({ agent: 'a7' }), { state: null });
    const older = $$('button').find((b) => b.textContent === 'Show older steps')!;
    expect($('.wd-chat-subagent-asked')).toBeNull();
    await click(older);
    expect(asked.at(-1)).toBe('/api/sessions/s1/chat/agent?agent=a7&before=b');
    expect($('.wd-chat-messages')!.textContent).toMatch(/Old\..*New\./s);
    expect($('.wd-chat-subagent-asked')).not.toBeNull();
  });

  it('one nothing is known of any more is still called what its call said, and what it was asked is there', async () => {
    serves(() => pageOf());
    const started = { type: 'Explore', prompt: 'Look for it' };
    await show(createElement(ChatSubagent, { of: { tool: 'call-b' }, Items: ChatItems, started }), { state: null });
    expect($('.wd-chat-subagent-head')!.textContent).toBe('Explore');
    expect($('section')!.textContent).toContain('Nothing is kept of what it did.');
    await click($('.wd-chat-subagent-asked button'));
    expect($('.wd-chat-subagent-asked p')!.textContent).toBe('Look for it');
  });

  it('what it answered is there once: in its conversation, else under it, as it came', async () => {
    const started = { type: 'Explore', answer: 'Two places.\n<usage>9</usage>' };
    const itself = createElement(ChatSubagent, { of: { tool: 'call-b' }, Items: ChatItems, started });
    const answers = [
      pageOf({ kind: 'text', text: `${started.answer}\n` }),
      pageOf({ kind: 'text', text: 'First.' }),
      pageOf(),
      new Error('Its file is gone'),
    ];
    let read = () => {};
    vi.stubGlobal('fetch', async () => {
      await new Promise<void>((r) => (read = r));
      const body = answers.shift();
      if (body instanceof Error) return { ok: false, status: 502, json: async () => ({ error: body.message }) };
      return { ok: true, status: 200, json: async () => body };
    });
    const under = () => $('.wd-chat-subagent > div > .wd-chat-pre')?.textContent;
    const seen: unknown[] = [];
    while (answers.length) {
      await act(async () => root.render(null));
      await show(itself, { state: null });
      // Until it was read nobody knows whether it is there.
      expect(under()).toBeUndefined();
      await act(async () => read());
      seen.push(under());
    }
    expect(seen).toEqual([undefined, started.answer, started.answer, started.answer]);
  });

  it('says that it wrote nothing yet, that nothing is kept, or why it can’t be read, and tries again when you say so', async () => {
    const answers: unknown[] = [new Error('Its file is gone'), pageOf()];
    serves(() => answers.shift() ?? pageOf());
    const page = await show(subagent({ tool: 'call-b' }), { state: stateWith({ tasks: [explore] }) });
    expect($('.wd-chat-bad')!.textContent).toContain('Its file is gone');
    await click($('.wd-chat-bad button'));
    expect($('.wd-chat-bad')).toBeNull();
    expect($('.wd-chat-subagent-steps')!.textContent).toBe('It has written nothing yet.Reading a.ts');
    runs(page);
    expect($('.wd-chat-subagent-steps')!.textContent).toBe('Nothing is kept of what it did.');
  });
});
