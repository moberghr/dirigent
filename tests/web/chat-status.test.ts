// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatAbout, ChatLimit, ChatModel, ChatQuery, ChatQueryAnswers, ChatState } from '../../src/core/chat/chat-live.js';
import { SETTING_UP } from '../../src/core/pty/start-refused.js';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import { ChatContextRing, ChatLimitLine } from '../../src/web/src/components/Chat/ChatContext.js';
import { ContextPanel } from '../../src/web/src/components/Chat/panels/ContextPanel.js';
import { ChatPicks } from '../../src/web/src/components/Chat/ChatPicks.js';
import { ChatStatus } from '../../src/web/src/components/Chat/ChatStatus.js';
import { ChatWhere } from '../../src/web/src/components/Chat/ChatWhere.js';
import type { Chat, Told } from '../../src/web/src/hooks/use-chat.js';
import {
  changedInWords,
  contextOf,
  countsOn,
  currentModel,
  doingInWords,
  effortAbout,
  effortName,
  folderOf,
  lasted,
  limitInWords,
  limitRows,
  limitsNow,
  modeName,
  partsInWords,
  tokensInWords,
} from '../../src/web/src/state/chat-status.js';
import { chatWith, FakeChat, inPage, pageWith, session, stateWith, type TestPage } from './chat-parts.js';

/** What stands around the box: what its agent does, what it is set to, how full its context is, where you are. */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.parse('2026-12-24T10:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const ASK = { id: 'a', at: ago(0) };

describe('currentModel', () => {
  const models: ChatModel[] = [
    { value: 'default', resolved: 'large-1', name: 'Default' },
    { value: 'large', resolved: 'large-1', name: 'Large' },
    { value: 'small', resolved: 'small-1', name: 'Small' },
  ];
  it('by what it stands for, or by its value', () => {
    expect(currentModel(models, 'small-1')).toBe('small');
    expect(currentModel(models, 'large')).toBe('large');
  });
  it('the one you chose, where two stand for the same model', () => {
    expect(currentModel(models, 'large-1')).toBe('default');
    expect(currentModel(models, 'large-1', 'large')).toBe('large');
    expect(currentModel(models, 'small-1', 'large')).toBe('small');
  });
  it('null for one that is not in the list, and for none', () => {
    expect(currentModel(models, 'other-1', 'large')).toBeNull();
    expect(currentModel([{ value: 'default', name: 'Default' }], null)).toBeNull();
  });
});

describe('in words', () => {
  it('a mode and an effort have theirs, one not known here its own name', () => {
    expect(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'].map(modeName)).toEqual([
      'Ask before edits',
      'Accept edits',
      'Plan',
      'Auto',
      'dontAsk',
    ]);
    expect(['low', 'xhigh', 'max', 'ultra'].map(effortName)).toEqual(['Low', 'Extra high', 'Max', 'Ultra']);
    expect([effortAbout('medium'), effortAbout('ultra')]).toEqual(['Thinks where it helps', undefined]);
  });

  it('a time and tokens are short, and right where they go over', () => {
    expect([-5, 0, 45_400, 59_600, 72_000, 3_599_000, 3_780_000].map(lasted)).toEqual([
      '0s',
      '0s',
      '45s',
      '1m 0s',
      '1m 12s',
      '59m 59s',
      '1h 3m',
    ]);
    expect([0, 950, 1000, 2_140, 48_300, 200_000, 1_000_000, 1_240_000].map(tokensInWords)).toEqual([
      ...['0', '950', '1k', '2.1k', '48k', '200k', '1M', '1.2M'],
    ]);
  });

  it('what it does: the first of these that is so', () => {
    const doing = (state: Partial<ChatState> | null, over: Partial<Parameters<typeof doingInWords>[0]> = {}) => {
      const { is, counts } = doingInWords({
        ...{ state: state && stateWith(state), runs: state && 'chat', heard: true, settingUp: false, now: NOW },
        ...over,
      });
      return counts ? `${is} · ${counts}` : is;
    };
    expect(doing(null)).toBe('Asleep: starts with your next message');
    expect(doing({ work: 'ended' })).toBe('Asleep: starts with your next message');
    expect(doing({ work: 'starting' })).toBe('Starting…');
    expect(doing({})).toBe('Idle');
    expect(doing({ lastTurnMs: 72_000 })).toBe('Idle · the last turn took 1m 12s');
    expect(doing({ work: 'working' })).toBe('Working…');
    const turn = { work: 'working', turnSince: ago(65_000) } as const;
    expect(doing(turn)).toBe('Working · 1m 5s');
    expect(doing({ ...turn, thinkingTokens: 2_140 })).toBe('Thinking · 2.1k tokens · 1m 5s');
    expect(doing({ ...turn, thinkingTokens: 5, doing: { is: 'compacting' } })).toBe('Compacting the conversation · 1m 5s');
    expect(doing({ work: 'working', doing: { is: 'compacting' } })).toBe('Compacting the conversation…');
    const retrying = { is: 'retrying', attempt: 2, of: 10, until: ago(-8_000), why: 'Claude’s API is busy' } as const;
    expect(doing({ ...turn, doing: retrying })).toBe('Claude’s API is busy · trying again in 8s (2 of 10)');
    expect(doing({ ...turn, doing: { ...retrying, until: ago(300) } })).toBe('Claude’s API is busy · trying again now (2 of 10)');
    expect(doing({ ...turn, doing: retrying, asks: [ASK] })).toBe('Waits for you');
    // It has yet to be moved here: it isn't asleep, and a message wouldn't start it.
    expect(doing(null, { runs: 'terminal' })).toBe('Runs in its terminal');
    // Its setup script runs: a message doesn't start it either, its end does. Run again, it says nothing of an agent that runs.
    expect(doing(null, { settingUp: true })).toBe(SETTING_UP);
    expect(doing({}, { settingUp: true })).toBe('Idle');
    // Loaded again, it may well be at work: nothing is said before that is known.
    expect(doing(null, { heard: false })).toBe('');
    expect(doing(null, { heard: false, settingUp: true })).toBe(SETTING_UP);
  });

  it('its words change with the time alone only while a turn or a wait for the next try goes on', () => {
    const turn = { work: 'working', turnSince: ago(0) } as const;
    const retrying = { is: 'retrying', attempt: 1, of: 10, until: ago(0), why: 'busy' } as const;
    const counts = (state: Partial<ChatState>) => countsOn(stateWith(state));
    expect([counts(turn), counts({ work: 'working', doing: retrying })]).toEqual([true, true]);
    expect([countsOn(null), counts({ lastTurnMs: 5 }), counts({ work: 'working' }), counts({ ...turn, asks: [ASK] })]).toEqual(
      Array(4).fill(false),
    );
  });

  describe('a limit of your plan', () => {
    // Its reset is said in local time.
    const noon = new Date(2026, 11, 24, 12, 0).getTime();
    const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
    const five = (used: number, over: Partial<ChatLimit> = {}): ChatLimit => ({ window: 'five_hour', used, resetsAt: null, ...over });
    const seven = (used: number, over: Partial<ChatLimit> = {}): ChatLimit => ({ window: 'seven_day', used, resetsAt: null, ...over });
    const said = (...limits: ChatLimit[]) => limitInWords(limits, noon);

    it('is said from 90% on: the fullest, with when it starts over', () => {
      expect(said()).toBeNull();
      expect(said(five(0.89), seven(0.2))).toBeNull();
      expect(said(five(0.921), seven(0.2))).toBe('Your 5-hour limit: 92% used');
      expect(said(five(0.92), seven(0.97, { resetsAt: at(28, 9) }))).toBe('Your weekly limit: 97% used, resets Mon 09:00');
    });

    it('reached goes before nearly, and of two that are reached the one that holds you longer', () => {
      const reached = { reached: true } as const;
      expect(said(five(1, { ...reached, resetsAt: at(24, 14, 20) }), seven(0.99))).toBe('Your 5-hour limit: reached, resets 14:20');
      expect(said(five(1, { ...reached, resetsAt: at(24, 14) }), seven(1, { ...reached, resetsAt: at(28, 9) }))).toBe(
        'Your weekly limit: reached, resets Mon 09:00',
      );
    });

    it('that started over since says nothing any more', () => {
      const over = five(1, { reached: true, resetsAt: at(24, 11, 59) });
      expect(said(over)).toBeNull();
      expect(said(over, seven(0.95))).toBe('Your weekly limit: 95% used');
      expect(limitsNow([over], noon)).toEqual([]);
    });

    it('is a row of the panel, at the level of the top bar’s meter', () => {
      const rows = limitRows([five(0.42, { resetsAt: at(24, 14) }), seven(0.71), five(1, { reached: true })], noon);
      expect(rows.map(({ name, words, level }) => [name, words, level])).toEqual([
        ['5-hour limit', '42% used, resets 14:00', 'ok'],
        ['Weekly limit', '71% used', 'warn'],
        ['5-hour limit', 'reached', 'full'],
      ]);
    });
  });

  it('its context: as its agent says, else as its last reply had it', () => {
    const last = { used: 50_000, window: 200_000, model: 'large-1' };
    const said = { used: 60_000, window: 200_000 };
    expect(contextOf(stateWith({ context: said }), last)).toEqual(said);
    expect(contextOf(stateWith(), last)).toEqual({ used: 50_000, window: 200_000 });
    expect(contextOf(null, last)).toEqual({ used: 50_000, window: 200_000 });
    expect([contextOf(null, null), contextOf(null, undefined), contextOf(null, { used: 5, window: 0 })]).toEqual([null, null, null]);
  });

  it('what fills it: the most first, then the room, and nothing that isn’t in it', () => {
    const parts: ChatQueryAnswers['context']['parts'] = [
      { name: 'System prompt', tokens: 3_471, kind: 'used' },
      { name: 'System tools (deferred)', tokens: 18_138, kind: 'deferred' },
      { name: 'Memory files', tokens: 853, kind: 'used' },
      { name: 'Free space', tokens: 142_000, kind: 'free' },
      { name: 'Autocompact buffer', tokens: 33_000, kind: 'buffer' },
      { name: 'Messages', tokens: 20_676, kind: 'used' },
      { name: 'Skills', tokens: 0, kind: 'used' },
    ];
    expect(partsInWords(parts, 200_000).map(({ name, tokens, share, room }) => [name, tokens, share, room])).toEqual([
      ['Messages', '21k', '10%', false],
      ['System prompt', '3.5k', '2%', false],
      ['Memory files', '853', '<1%', false],
      ['Kept free to compact', '33k', '17%', true],
      ['Free', '142k', '71%', true],
    ]);
  });

  it('its folder: a group’s is the one its repos are in', () => {
    const of = (isGroup: boolean, ...paths: string[]) => folderOf({ isGroup, paths });
    expect(of(false, '/work/api')).toBe('/work/api');
    expect(of(true, '/work/shop/api', '/work/shop/web')).toBe('/work/shop');
    expect(of(true, 'C:\\work\\shop\\api')).toBe('C:\\work\\shop');
    expect(of(true, '/api')).toBe('/api');
    expect(of(false)).toBeNull();
  });

  it('what changed, whole', () => {
    expect(changedInWords({ files: 1, added: 1, deleted: 0 })).toBe('1 file changed: 1 line added, 0 removed');
    expect(changedInWords({ files: 3, added: 12, deleted: 4 })).toBe('3 files changed: 12 lines added, 4 removed');
  });
});

// ---- On the page ----

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const $ = <E extends Element = HTMLElement>(selector: string) => container.querySelector<E>(selector);
const $$ = <E extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<E>(selector)];
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const named = (name: string) => {
  const found = $$<HTMLButtonElement>('button').find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
  if (!found) throw new Error(`no button "${name}" in: ${container.textContent}`);
  return found;
};
/** A part with this of its session's Chat, and this of its page. */
const show = async (part: ReactNode, chat: Partial<Chat> = {}, over: Partial<TestPage> = {}) => {
  const page = pageWith({ store: new FakeChat(chatWith(chat)), ...over });
  await act(async () => root.render(inPage(part, page)));
  return page;
};
const OK: Told = { ok: true };
const refusal = (error: string): Told => ({ ok: false, error });
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('ChatStatus', () => {
  const words = () => $('.wd-chat-status')!.textContent;

  it('says what its agent does, and how many of your messages wait; in the cue’s colour only what waits for you', async () => {
    for (const [state, asks, said, waits] of [
      [{}, [], 'Idle', false],
      [{ work: 'working', queued: 1 }, [], 'Working…1 message waits', false],
      [{ work: 'working', queued: 2 }, [], 'Working…2 messages wait', false],
      [{ work: 'working', asks: [ASK] }, [ASK], 'Waits for you', true],
    ] satisfies Array<[Partial<ChatState>, unknown[], string, boolean]>) {
      await show(createElement(ChatStatus), { state: stateWith(state) }, { asks: asks as TestPage['asks'] });
      expect([words(), !!$('.wd-chat-status-waits')]).toEqual([said, waits]);
    }
  });

  it('counts the seconds by itself, and none of that is read out', async () => {
    vi.useFakeTimers({ now: NOW });
    await show(createElement(ChatStatus), { state: stateWith({ work: 'working', turnSince: ago(3_000) }) });
    expect(words()).toBe('Working · 3s');
    await act(async () => vi.advanceTimersByTime(2000));
    expect(words()).toBe('Working · 5s');
    expect($('[role="status"]')!.textContent).toBe('Working');
  });

  it('no timer runs while the page or its tab isn’t seen, nor while nothing goes on; seen again it is right at once', async () => {
    vi.useFakeTimers({ now: NOW });
    const chat = { state: stateWith({ work: 'working', turnSince: ago(3_000) }) };
    let hidden = false;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    const seen = (is: boolean) => {
      hidden = !is;
      return act(async () => document.dispatchEvent(new Event('visibilitychange')));
    };
    await show(createElement(ChatStatus), chat);
    expect(vi.getTimerCount()).toBe(1);
    await seen(false);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => vi.advanceTimersByTime(60_000));
    await seen(true);
    expect([words(), vi.getTimerCount()]).toEqual(['Working · 1m 3s', 1]);
    await show(createElement(ChatStatus), chat, { shown: false });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => vi.advanceTimersByTime(10_000));
    await show(createElement(ChatStatus), chat);
    expect(words()).toBe('Working · 1m 13s');
    for (const state of [{ lastTurnMs: 5_000 }, { work: 'working', turnSince: ago(0), asks: [ASK] }] satisfies Array<Partial<ChatState>>) {
      await show(createElement(ChatStatus), { state: stateWith(state) });
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it('what begins between two ticks is counted from then on', async () => {
    vi.useFakeTimers({ now: NOW });
    const turn = { work: 'working', turnSince: ago(0) } as const;
    const page = await show(createElement(ChatStatus), { state: stateWith(turn) });
    await act(async () => vi.advanceTimersByTime(900));
    page.store.say({ state: stateWith({ ...turn, doing: { is: 'retrying', attempt: 1, of: 10, until: ago(-5_900), why: 'It is busy' } }) });
    expect(words()).toBe('It is busy · trying again in 5s (1 of 10)');
  });

  it('that it thinks now and then in a turn is seen, not read out each time', async () => {
    vi.useFakeTimers({ now: NOW });
    const turn = { work: 'working', turnSince: ago(3_000) } as const;
    const page = await show(createElement(ChatStatus), { state: stateWith(turn) });
    const aloud = $('[role="status"]')!;
    page.store.say({ state: stateWith({ ...turn, thinkingTokens: 2_140 }) });
    expect($('.wd-chat-status-is')!.textContent).toBe('Thinking');
    expect($('.wd-chat-status-counts')!.textContent).toBe(' · 2.1k tokens · 3s');
    expect([$('[role="status"]') === aloud, aloud.textContent]).toEqual([true, 'Working']);
  });

  it('asleep and being switched there is nothing to say', async () => {
    await show(createElement(ChatStatus), { state: null }, { closed: 'Switching to Terminal…' });
    expect(words()).toBe('');
  });
});

describe('ChatPicks', () => {
  const ABOUT: ChatAbout = {
    models: [
      { value: 'default', resolved: 'claude-opus-5', name: 'Default (recommended)', description: 'Your plan’s', efforts: ['low', 'high'] },
      { value: 'sonnet', resolved: 'claude-sonnet-5', name: 'Sonnet', description: 'Fast' },
    ],
    modes: ['default', 'acceptEdits', 'plan'],
    commands: [],
  };
  const set = vi.fn<Chat['set']>();
  const say = vi.fn();
  beforeEach(() => {
    set.mockReset().mockResolvedValue(OK);
    say.mockReset();
  });
  const running = { model: 'claude-opus-5', mode: 'default', effort: 'low' };
  /** The one page they stand on, whose agent says something else then. */
  let store: FakeChat;
  const picks = async (state: Partial<ChatState> | null, about = ABOUT, over: Partial<TestPage> = {}) => {
    store = new FakeChat(chatWith({ about, set, state: state && stateWith({ ...running, ...state }) }));
    await show(createElement(ChatPicks), {}, { say, ...over, store });
  };
  const says = (state: Partial<ChatState>) => store.say({ state: stateWith({ ...running, ...state }) });
  const pill = (label: string) => $$<HTMLButtonElement>('.wd-pill').find((b) => b.getAttribute('aria-label')!.startsWith(label))!;
  const shownIn = (label: string) => pill(label).textContent;
  const options = () => $$('[role="menuitemradio"]').map((o) => o.textContent);
  const choose = async (label: string, option: string) => {
    await click(pill(label));
    await click($$('[role="menuitemradio"]').find((o) => o.textContent!.startsWith(option))!);
  };

  it('shows the model, the effort and the mode by their names, one that isn’t among them as itself', async () => {
    await picks({ mode: 'acceptEdits' });
    expect(['Model', 'Effort', 'Permission mode'].map(shownIn)).toEqual(['Default (recommended)', 'Low', 'Accept edits']);
    expect(pill('Model').getAttribute('aria-label')).toBe('Model: Default (recommended)');
    await click(pill('Permission mode'));
    // Each with what it means.
    expect(options()).toEqual([
      expect.stringMatching(/^Ask before edits.*Asks you before/),
      expect.stringMatching(/^Accept edits.*without asking.*✓$/),
      expect.stringMatching(/^Plan.*changes nothing/),
    ]);
    await picks({ model: 'claude-old-1', mode: 'brandNew' });
    expect([shownIn('Model'), shownIn('Permission mode')]).toEqual(['claude-old-1', 'brandNew']);
  });

  it('the effort is there only for a model that takes one, each model with what it is for', async () => {
    await picks({ model: 'claude-sonnet-5' });
    expect(pill('Effort')).toBeUndefined();
    await click(pill('Model'));
    expect(options()[1]).toContain('Fast');
    await picks({});
    await choose('Effort', 'High');
    expect(set).toHaveBeenCalledExactlyOnceWith({ effort: 'high' });
    expect(shownIn('Effort')).toBe('High');
  });

  it('while no agent runs none can be set, and it says when it can; while it is switched neither, and why', async () => {
    for (const state of [null, { work: 'starting' } as const]) {
      await picks(state);
      for (const label of ['Model', 'Permission mode']) {
        expect(pill(label).disabled).toBe(true);
        expect(pill(label).title).toBe(`${label}: can be set once its agent runs`);
      }
    }
    await picks({ work: 'working' }, ABOUT, { closed: 'Switching to Terminal…' });
    expect([pill('Model').disabled, pill('Model').title]).toEqual([true, 'Model: Switching to Terminal…']);
    await picks(null, ABOUT, { closed: 'Switching to Chat…' });
    expect($$('.wd-pill')).toEqual([]);
  });

  it('what you pick is shown at once, and what its agent says after it counts', async () => {
    const answer = deferred<Told>();
    set.mockReturnValue(answer.promise);
    await picks({});
    await choose('Model', 'Sonnet');
    expect(set).toHaveBeenCalledExactlyOnceWith({ model: 'sonnet' });
    expect(shownIn('Model')).toBe('Sonnet');
    await act(async () => answer.resolve(OK));
    // Told that it went, not yet what it runs on: no way back for a moment.
    expect(shownIn('Model')).toBe('Sonnet');
    says({ model: 'claude-sonnet-5' });
    expect(shownIn('Model')).toBe('Sonnet');
    // Set elsewhere since, to what it was before.
    says({ model: 'claude-opus-5' });
    expect(shownIn('Model')).toBe('Default (recommended)');
  });

  it('refused, the one before is back, and why is said over the box', async () => {
    const answer = deferred<Told>();
    set.mockReturnValue(answer.promise);
    await picks({});
    await choose('Permission mode', 'Plan');
    expect(set).toHaveBeenCalledExactlyOnceWith({ mode: 'plan' });
    expect(shownIn('Permission mode')).toBe('Plan');
    expect(say.mock.calls).toEqual([[null]]);
    await act(async () => answer.resolve(refusal('not with this model')));
    expect(shownIn('Permission mode')).toBe('Ask before edits');
    expect(say).toHaveBeenLastCalledWith('not with this model');
  });

  it('two picked one after the other: what is shown is the last one that wasn’t refused, whichever answer comes first', async () => {
    const NO = refusal('no');
    for (const [label, first, second, before, afterFirst] of [
      ['Permission mode', 'Plan', 'Accept edits', 'Ask before edits', 'Plan'],
      ['Model', 'Sonnet', 'Old', 'Default (recommended)', 'Sonnet'],
    ] as const) {
      const about = { ...ABOUT, models: [...ABOUT.models, { value: 'claude-old-1', name: 'Old' }] };
      for (const [told, order, shown] of [
        [[NO, NO], [0, 1], before],
        [[NO, NO], [1, 0], before],
        [[OK, NO], [0, 1], afterFirst],
        [[OK, NO], [1, 0], afterFirst],
      ] as const) {
        const answers = [deferred<Told>(), deferred<Told>()];
        set.mockReset().mockReturnValueOnce(answers[0].promise).mockReturnValueOnce(answers[1].promise);
        await act(async () => root.render(null));
        await picks({}, about);
        await choose(label, first);
        await choose(label, second);
        for (const n of order) await act(async () => answers[n].resolve(told[n]));
        expect([label, told, order, shownIn(label)]).toEqual([label, told, order, shown]);
      }
    }
  });
});

describe('how full its context is', () => {
  const context = { used: 164_000, window: 200_000 };

  it('stands in the box’s foot once it is known, amber when it fills; a click opens what fills it, another closes that', async () => {
    await show(createElement(ChatContextRing));
    expect(container.innerHTML).toBe('');
    const page = await show(createElement(ChatContextRing), { state: stateWith({ context }) });
    const ring = named('Context 82% full');
    expect([ring.textContent, ring.title]).toEqual(['82%', 'Context: 164k of 200k tokens']);
    expect($('.wd-ring-warn')).not.toBeNull();
    await click(ring);
    expect(page.openPanel).toHaveBeenLastCalledWith({ is: 'context' });
    const half = { state: stateWith({ context: { ...context, used: 20_000 } }) };
    const open = await show(createElement(ChatContextRing), half, { panel: { is: 'context' } });
    expect($('.wd-ring-warn')).toBeNull();
    expect(named('Context 10% full').getAttribute('aria-expanded')).toBe('true');
    await click(named('Context 10% full'));
    expect(open.openPanel).toHaveBeenLastCalledWith(null);
  });

  it('asleep it is as full as its last reply left it', async () => {
    await show(createElement(ChatContextRing), { state: null }, { session: { ...session, context } as SessionSummary });
    expect(named('Context 82% full').textContent).toBe('82%');
  });

  describe('its panel', () => {
    const parts: ChatQueryAnswers['context']['parts'] = [
      { name: 'Messages', tokens: 120_000, kind: 'used' },
      { name: 'Free space', tokens: 36_000, kind: 'free' },
    ];
    const LIMITS: ChatState['limits'] = [{ window: 'five_hour', used: 0.42, resetsAt: null }];
    const answers = (over: Partial<ChatQueryAnswers['context']> = {}, limits: ChatState['limits'] = []) =>
      vi.fn(async ({ ask }: ChatQuery) =>
        ask === 'context' ? { ok: true, answer: { ...context, parts, ...over } } : { ok: true, answer: { limits, models: [] } },
      );
    const asked = (ask: ReturnType<typeof answers>) => ask.mock.calls.map(([q]) => q.ask);
    const panel = async (ask: ReturnType<typeof answers>, state: Partial<ChatState> | null, over: Partial<TestPage> = {}) => {
      const send = vi.fn();
      const page = await show(
        createElement(ContextPanel),
        { ask: ask as unknown as Chat['ask'], send, state: state && stateWith(state) },
        { panel: { is: 'context' }, ...over },
      );
      return { page, send };
    };
    const rows = () => $$('tr').map((tr) => [...tr.children].map((cell) => cell.textContent));

    it('says how full it is and what fills it, and asks again when a reply made that another', async () => {
      const ask = answers({ compactAt: 167_000 });
      const { page } = await panel(ask, { context, limits: LIMITS });
      expect($('.wd-chat-fill p')!.textContent).toBe('164k of 200k tokens82% full');
      expect(rows()).toEqual([
        ['Messages', '120k', '60%'],
        ['Free', '36k', '18%'],
      ]);
      expect(container.textContent).toContain('by itself at 167k tokens.');
      expect(asked(ask)).toEqual(['context']);
      await act(async () => page.store.say({ state: stateWith({ context, limits: LIMITS, lastTurnMs: 5 }) }));
      expect(asked(ask)).toEqual(['context']);
      await act(async () => page.store.say({ state: stateWith({ context: { ...context, used: 170_000 }, limits: LIMITS }) }));
      expect(asked(ask)).toEqual(['context', 'context']);
    });

    it('compacts by a message, and goes back to the box', async () => {
      const { page, send } = await panel(answers(), { context });
      await click(named('Compact now'));
      expect(send).toHaveBeenCalledExactlyOnceWith({ text: '/compact', pictures: [] });
      expect(page.openPanel).toHaveBeenCalledWith(null);
      expect([page.toBox, page.toEnd].map((f) => f.mock.calls.length)).toEqual([1, 1]);
    });

    it('while a turn goes on that waits for its end, and there is nothing to press while it compacts or is switched', async () => {
      await panel(answers(), { context, work: 'working' });
      expect(named('Compact after this turn').disabled).toBe(false);
      await panel(answers(), { context, work: 'working', doing: { is: 'compacting' } });
      expect(named('Compacting…').disabled).toBe(true);
      await panel(answers(), { context }, { closed: 'Switching to Terminal…' });
      expect(named('Compact now').disabled).toBe(true);
    });

    it('asleep nothing is asked: it says how full it is, and when the rest can be seen', async () => {
      const ask = answers();
      const { send } = await panel(ask, null, { session: { ...session, context } as SessionSummary });
      expect(ask).not.toHaveBeenCalled();
      expect($('.wd-chat-fill p')!.textContent).toContain('164k of 200k tokens');
      expect(container.textContent).toContain('asleep');
      expect($('[role="alert"]')).toBeNull();
      await click(named('Compact now'));
      expect(send).toHaveBeenCalledOnce();
    });

    it('says why its agent didn’t say what fills it', async () => {
      const ask = vi.fn(async () => refusal('it took too long')) as unknown as ReturnType<typeof answers>;
      await panel(ask, { context });
      expect($('[role="alert"]')!.textContent).toBe('it took too long');
    });

    it('has your plan’s limits, asked for only when its agent hasn’t said them; without a plan there are none', async () => {
      const plan = () => $('.wd-chat-plan')?.textContent;
      await panel(answers(), { context, limits: LIMITS });
      expect(plan()).toBe('Your plan5-hour limit42% used');
      await act(async () => root.render(null));
      const ask = answers({}, [{ window: 'seven_day', used: 0.71, resetsAt: null }]);
      await panel(ask, { context });
      expect(asked(ask).sort()).toEqual(['context', 'usage']);
      expect(plan()).toBe('Your planWeekly limit71% used');
      expect($('.wd-chat-plan .wd-usage-fill-warn')).not.toBeNull();
      await act(async () => root.render(null));
      await panel(answers(), { context });
      expect(plan()).toBeUndefined();
    });
  });
});

it('a limit that runs out is said over the box, with the way to what was used', async () => {
  await show(createElement(ChatLimitLine), { state: stateWith() });
  expect(container.textContent).toBe('');
  const limits: ChatState['limits'] = [{ window: 'five_hour', used: 0.92, resetsAt: null }];
  const page = await show(createElement(ChatLimitLine), { state: stateWith({ limits }) });
  expect($('p')!.textContent).toBe('Your 5-hour limit: 92% used');
  await click(named('See usage'));
  expect(page.openPanel).toHaveBeenCalledWith({ is: 'usage' });
});

it('once the limit starts over the line goes by itself', async () => {
  vi.useFakeTimers({ now: NOW });
  const limits: ChatState['limits'] = [{ window: 'five_hour', used: 1, reached: true, resetsAt: ago(-90_000) }];
  await show(createElement(ChatLimitLine), { state: stateWith({ limits }) });
  expect($('p')!.textContent).toMatch(/^Your 5-hour limit: reached, resets \d\d:\d\d$/);
  await act(async () => vi.advanceTimersByTime(120_000));
  expect(container.textContent).toBe('');
});

describe('ChatWhere', () => {
  const changed = { ...session, diffStat: { files: 3, added: 12, deleted: 4 } } as SessionSummary;

  it('says its folder, which a click copies, and what changed in it, which leads to its diff', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    vi.useFakeTimers();
    await show(createElement(ChatWhere), {}, { session: changed });
    expect($('a')!.textContent).toBe('Changes +12 −4');
    expect($('a')!.title).toBe('3 files changed: 12 lines added, 4 removed. Open the diff');
    expect($('a')!.getAttribute('href')).toContain('diff');
    await click($('.wd-chat-where-folder')!);
    expect(writeText).toHaveBeenCalledExactlyOnceWith('/work/api');
    expect($('.wd-chat-where-folder')!.textContent).toBe('Copied');
    await act(async () => vi.advanceTimersByTime(1500));
    expect($('.wd-chat-where-folder')!.textContent).toBe('/work/api');
  });

  it('says when it can’t be copied, and nothing of changes there are none of', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async () => Promise.reject(new Error('blocked')) } });
    const page = await show(createElement(ChatWhere));
    expect($('a')).toBeNull();
    await click($('.wd-chat-where-folder')!);
    expect(page.say).toHaveBeenCalledWith("The folder's path couldn't be copied.");
  });

  it('shows the folder in the file manager through the server’s own route, and says when it can’t', async () => {
    const post = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true, opened: '/work/shop' }));
    vi.stubGlobal('fetch', post);
    const group = { ...session, isGroup: true, paths: ['/work/shop/api', '/work/shop/web'] } as SessionSummary;
    const page = await show(createElement(ChatWhere), {}, { session: group });
    const open = $$<HTMLButtonElement>('button').find((b) =>
      /^(Reveal in Finder|Show in Explorer|Show in file manager)$/.test(b.ariaLabel ?? ''),
    )!;
    await click(open);
    expect(post.mock.calls.map(([url, init]) => [url, init.method, JSON.parse(init.body as string)])).toEqual([
      ['/api/sessions/s1/terminal-paths/open', 'POST', { path: '/work/shop', how: 'reveal' }],
    ]);
    expect(page.say.mock.calls).toEqual([[null]]);
    post.mockResolvedValue(Response.json({ error: 'it is gone' }, { status: 404 }));
    await click(open);
    expect(page.say).toHaveBeenLastCalledWith("The folder couldn't be shown: it is gone");
  });
});
