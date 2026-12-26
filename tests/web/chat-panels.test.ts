// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatAbout, ChatCommand, ChatQuery, ChatQueryAnswers } from '../../src/core/chat/chat-live.js';
import type { ChatConversation } from '../../src/core/chat/chat-wire.js';
import type { Chat, YourMessage } from '../../src/web/src/hooks/use-chat.js';
import {
  awayInWords,
  isFound,
  linesBack,
  panelOf,
  panelTitle,
  rulesByEffect,
  serverInWords,
  whenInWords,
  type ChatPanel,
  type ChatPanelName,
} from '../../src/web/src/state/chat-panels.js';
import { chatWith, FakeChat, inPage, pageWith, session, stateWith, type TestPage } from './chat-parts.js';

/** The terminal's menus, as panels over the message box. */

const h = vi.hoisted(() => ({ confirm: vi.fn(), setTheme: vi.fn() }));
vi.mock('../../src/web/src/state/ask.js', () => ({ ask: h.confirm }));
vi.mock('../../src/web/src/state/appearance.js', () => ({
  useAppTheme: () => ({ choice: 'dark', app: { id: 'dark', base: 'dark', terminal: 'default' }, setting: true }),
  setAppTheme: h.setTheme,
}));

const { ChatPanels } = await import('../../src/web/src/components/Chat/ChatPanels.js');

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const command = (name: string): ChatCommand => ({ name });

describe('panelOf', () => {
  it('a menu of the terminal by its name or another one it has, alone', () => {
    const panels: Array<[string, ChatPanelName]> = [
      ['/model', 'model'],
      ['/Context', 'context'],
      ['/cost', 'usage'],
      ['/stats', 'usage'],
      ['/usage ', 'usage'],
      ['/settings', 'config'],
      ['/checkpoint', 'rewind'],
      ['/undo', 'rewind'],
      ['/resume\n', 'resume'],
      ['/continue', 'resume'],
      ['/allowed-tools', 'permissions'],
      ['/logout', 'login'],
    ];
    for (const [text, is] of panels) expect(panelOf(text), text).toEqual({ is });
    expect(panelTitle({ is: 'mcp' })).toBe('MCP servers');
  });

  it('words after it are what to look for, where its agent has no such command; else they are the agent’s', () => {
    expect(panelOf('/resume  four seconds ')).toEqual({ is: 'resume', words: 'four seconds' });
    expect(panelOf('/theme dracula')).toEqual({ is: 'theme', words: 'dracula' });
    expect(panelOf('/permissions Bash(npm test:*)')).toEqual({ is: 'permissions', words: 'Bash(npm test:*)' });
    for (const text of ['/model opus', '/effort high', '/config theme=dark', '/mcp reconnect github', '/usage x', '/login me'])
      expect(panelOf(text), text).toBeNull();
  });

  it('null for any other command, and for what is none', () => {
    const others = ['/compact', '/', 'model', ' /model', '/model/x', '/toString', '/constructor', 'see /model', '', '/resume\nand then'];
    for (const text of others) expect(panelOf(text), text).toBeNull();
  });

  it('a command of your own is that command, whatever panel has its name; one of its agent’s own opens the panel', () => {
    const yours = (name: string): ChatCommand => ({ name, yours: true });
    const own = [yours('theme'), yours('Resume'), yours('cost'), command('usage'), yours('model'), command('model')];
    for (const text of ['/theme', '/theme for the shop', '/resume', '/cost']) expect(panelOf(text, own), text).toBeNull();
    expect(panelOf('/usage', own)).toEqual({ is: 'usage' });
    // Named twice, its agent runs its own.
    expect(panelOf('/model', own)).toEqual({ is: 'model' });
  });

  it('where it doesn’t say whose they are, one with another name of a panel’s is that command; the menu’s first name stays its own', () => {
    const own = ['checkpoint', 'Stats', 'cost', 'resume'].map(command);
    expect(panelOf('/checkpoint', own)).toBeNull();
    expect(panelOf('/stats', own)).toBeNull();
    expect(panelOf('/undo', own)).toEqual({ is: 'rewind' });
    expect(panelOf('/cost', own)).toEqual({ is: 'usage' });
    expect(panelOf('/resume', own)).toEqual({ is: 'resume' });
  });
});

describe('what the panels say', () => {
  it('why its agent can’t be asked, and what to do; nothing while that isn’t known', () => {
    const at = { name: 'Claude', state: null, runs: null, heard: true, settingUp: false };
    expect(awayInWords({ ...at, state: { work: 'idle' } })).toBeNull();
    expect(awayInWords({ ...at, state: { work: 'working' } })).toBeNull();
    expect(awayInWords({ ...at, heard: false })).toBeNull();
    expect(awayInWords(at)).toBe('Claude is asleep. Your next message starts it, then this works.');
    expect(awayInWords({ ...at, state: { work: 'ended' } })).toBe(awayInWords(at));
    expect(awayInWords({ ...at, state: { work: 'starting' } })).toMatch(/^Claude is starting/);
    expect(awayInWords({ ...at, runs: 'terminal', heard: false })).toMatch(/still runs in this session's terminal/);
    expect(awayInWords({ ...at, settingUp: true })).toMatch(/^Setting up/);
  });

  it('a server’s state in words, one not known here in its own', () => {
    expect(serverInWords({ is: 'needs-auth' })).toEqual({ words: 'needs you to sign in', tone: 'warn' });
    expect(serverInWords({ is: 'resting' })).toEqual({ words: 'resting', tone: 'neutral' });
  });

  it('the rules by what they do, a no first; a kind with none isn’t there', () => {
    const rule = (does: 'allow' | 'ask' | 'deny', name: string) => ({ rule: name, does, where: 'here' });
    const groups = rulesByEffect([rule('allow', 'a'), rule('deny', 'b'), rule('allow', 'c')]);
    expect(groups.map((g) => [g.title, g.rules.map((r) => r.rule)])).toEqual([
      ['Never', ['b']],
      ['Without asking', ['a', 'c']],
    ]);
  });

  it('finds each word, whatever its case and in whichever text', () => {
    expect(isFound('LIST four', 'Why does the list take', 'four seconds')).toBe(true);
    expect(isFound('list five', 'Why does the list take', 'four seconds')).toBe(false);
  });

  it('the lines that come back and go, one or many; nothing where none does', () => {
    expect(linesBack({ added: 1, removed: 4 })).toBe(': 1 line comes back, 4 go');
    expect(linesBack({ added: 2, removed: 1 })).toBe(': 2 lines come back, 1 goes');
    expect(linesBack({ added: 0, removed: 1 })).toBe(': 1 line goes');
    expect(linesBack({ added: 0, removed: 0 })).toBe('');
  });

  it('when something was: how long ago, and the time; nothing for no time', () => {
    const now = Date.parse('2026-12-24T12:00:00Z');
    expect(whenInWords('2026-12-24T09:00:00Z', now)).toMatch(/^3h ago, .*24/);
    expect(whenInWords(undefined, now)).toBe('');
    expect(whenInWords('no time', now)).toBe('');
  });
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  h.confirm.mockReset();
  h.setTheme.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});
const $ = <E extends Element = HTMLElement>(selector: string) => container.querySelector<E>(selector);
const $$ = <E extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<E>(selector)];
const nameOf = (b: Element) => b.getAttribute('aria-label') ?? b.textContent!;
const button = (words: string) => {
  const found = $$<HTMLButtonElement>('button').find((b) => nameOf(b).startsWith(words));
  if (!found) throw new Error(`no button "${words}" in: ${container.textContent}`);
  return found;
};
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const press = (key: string, more: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more });
  act(() => void document.activeElement!.dispatchEvent(e));
  return e;
};
const type = (words: string) =>
  act(() => {
    const field = $<HTMLInputElement>('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const said = () => $('.wd-popover-body')!.textContent;
const rows = () => $$('.wd-chat-rows li').map((li) => li.textContent);
const picks = () => $$('.wd-list-row').map((r) => r.textContent);
const focused = () => document.activeElement?.textContent;

const NOT_ASKED = 'not in this test';
/** An `ask` that answers these questions. */
const answers = (given: Partial<ChatQueryAnswers>) =>
  vi.fn(async (query: ChatQuery) => {
    const answer = given[query.ask];
    return answer ? { ok: true, answer: structuredClone(answer) } : { ok: false, error: NOT_ASKED };
  }) as unknown as Chat['ask'];
const show = (page: TestPage) => act(async () => root.render(inPage(createElement(ChatPanels), page)));
const open = async (panel: ChatPanel, chat: Partial<Chat> = {}, over: Partial<TestPage> = {}) => {
  await act(async () => root.render(null));
  const page = pageWith({ store: new FakeChat(chatWith(chat)), panel, ...over });
  await show(page);
  return page;
};
const ASLEEP: Partial<Chat> = { state: null, runs: null };

const about: ChatAbout = {
  models: [
    { value: 'default', resolved: 'large-1', name: 'Default', efforts: ['low', 'high'] },
    { value: 'small', resolved: 'small-1', name: 'Small', description: 'Fast' },
  ],
  modes: [],
  commands: [],
};

describe('ChatPanels', () => {
  const NAMES: ChatPanelName[] = [
    ...(['model', 'effort', 'context', 'usage', 'permissions', 'mcp'] as const),
    ...(['resume', 'rewind', 'config', 'theme', 'login'] as const),
  ];

  it('has one for each menu, with its name, and none while none is open or the session is archived', async () => {
    for (const is of NAMES) {
      const page = await open({ is });
      expect($('[role="dialog"]')!.getAttribute('aria-label'), is).toBe(panelTitle({ is }));
      await click($('[aria-label="Close"]')!);
      expect(page.openPanel, is).toHaveBeenLastCalledWith(null);
    }
    await open({ is: 'model' }, {}, { archived: true });
    expect(container.innerHTML).toBe('');
    await open({ is: 'model' }, {}, { panel: null });
    expect(container.innerHTML).toBe('');
  });

  it('each has the keyboard from the start: Esc closes it, and the focus is back in the box', async () => {
    for (const is of NAMES) {
      const box = document.createElement('textarea');
      document.body.appendChild(box);
      box.focus();
      const page = await open({ is }, { about });
      expect($('.wd-popover')!.contains(document.activeElement), is).toBe(true);
      press('Escape');
      expect(page.openPanel, is).toHaveBeenLastCalledWith(null);
      await show({ ...page, panel: null });
      expect(document.activeElement, is).toBe(box);
      box.remove();
    }
  });

  it('says why its agent doesn’t answer, and asks once more when told to', async () => {
    for (const is of ['usage', 'permissions', 'mcp'] as const) {
      const ask = answers({});
      await open({ is }, { ask });
      expect($('[role="alert"]')!.textContent, is).toBe(NOT_ASKED);
      await click(button('Try again'));
      expect(ask, is).toHaveBeenCalledTimes(2);
    }
  });

  it('while it is asked that is said; asleep it isn’t asked at all, only once it runs', async () => {
    await open({ is: 'mcp' }, { ask: vi.fn(() => new Promise(() => {})) as unknown as Chat['ask'] });
    expect(said()).toBe('Asking Claude…');
    for (const is of ['usage', 'permissions', 'mcp'] as const) {
      const ask = answers({ usage: { limits: [], models: [] }, rules: { rules: [] }, mcp: { servers: [] } });
      const page = await open({ is }, { ...ASLEEP, ask });
      expect(said(), is).toMatch(/^Claude is asleep\. Your next message starts it/);
      expect(ask, is).not.toHaveBeenCalled();
      await act(async () => page.store.say({ state: stateWith() }));
      expect(ask, is).toHaveBeenCalledTimes(1);
      expect(said(), is).not.toContain('asleep');
    }
  });

  describe('a list to pick from', () => {
    it('opens on the one that is on; the arrows go round, Home and End to its ends', async () => {
      await open({ is: 'theme' });
      expect(focused()).toBe('Dark');
      press('ArrowDown');
      expect(focused()).toBe('Midnight');
      press('End');
      press('ArrowDown');
      expect(focused()).toBe('As this computer');
      press('ArrowUp');
      expect(focused()).toBe('Kanagawa');
      press('Home');
      expect(focused()).toBe('As this computer');
      // A shortcut is the page's.
      expect(press('ArrowDown', { altKey: true }).defaultPrevented).toBe(false);
      expect(focused()).toBe('As this computer');
    });

    it('the Enter that opened it, still down, picks nothing', async () => {
      await open({ is: 'theme' });
      expect(press('Enter', { repeat: true }).defaultPrevented).toBe(true);
      expect(press('Enter').defaultPrevented).toBe(false);
    });

    it('a long one is searched; Enter takes the first found, and none found is said', async () => {
      const yours = Array.from({ length: 12 }, (_, i): YourMessage => ({ id: `m${i}`, key: `${i}:0`, text: `message ${i}` }));
      const ask = answers({});
      await open({ is: 'rewind' }, { yours, ask });
      expect(document.activeElement).toBe($('input'));
      press('ArrowDown');
      expect(focused()).toBe('message 11');
      press('ArrowUp');
      expect(document.activeElement).toBe($('input'));
      type('nothing like it');
      expect(picks()).toEqual([]);
      expect(said()).toContain('Nothing here has “nothing like it”.');
      type('Message 3');
      expect(picks()).toEqual(['message 3']);
      await act(async () => void press('Enter'));
      expect(ask).toHaveBeenCalledExactlyOnceWith({ ask: 'rewind', messageId: 'm3' });
    });

    it('opened with words, they are looked for, however short it is', async () => {
      await open({ is: 'theme', words: 'dra' });
      expect($<HTMLInputElement>('input')!.value).toBe('dra');
      expect(picks()).toEqual(['Dracula']);
      press('Enter');
      expect(h.setTheme).toHaveBeenCalledExactlyOnceWith('dracula');
    });
  });

  describe('model and effort', () => {
    it('picked, the panel goes; refused, that is said over the box', async () => {
      const set = vi.fn<Chat['set']>(async () => ({ ok: false, error: 'not now' }));
      const chat = { about, set, state: stateWith({ model: 'large-1', effort: 'low' }) };
      const page = await open({ is: 'model' }, chat);
      expect($('[aria-current="true"]')!.textContent).toBe('Default');
      expect(said()).toContain('The conversation stays: Claude goes on in it with the model you pick.');
      await click(button('Small'));
      expect(set).toHaveBeenLastCalledWith({ model: 'small' });
      expect(page.openPanel).toHaveBeenLastCalledWith(null);
      expect(page.say.mock.calls).toEqual([[null], ['not now']]);
      await open({ is: 'effort' }, chat);
      expect($('[aria-current="true"]')!.textContent).toMatch(/^Low/);
      await click(button('High'));
      expect(set).toHaveBeenLastCalledWith({ effort: 'high' });
      expect(set).toHaveBeenCalledTimes(2);
    });

    it('the one that is on is only closed', async () => {
      const page = await open({ is: 'model' }, { about, state: stateWith({ model: 'large-1' }) });
      await click(button('Default'));
      expect(page.store.view().set).not.toHaveBeenCalled();
      expect(page.openPanel).toHaveBeenLastCalledWith(null);
    });

    it('a model that can’t be told how hard to think: another one is offered', async () => {
      const page = await open({ is: 'effort' }, { about, state: stateWith({ model: 'small-1' }) });
      expect(said()).toBe("Small can't be told how hard to think.");
      await click(button('Pick another model'));
      expect(page.openPanel).toHaveBeenLastCalledWith({ is: 'model' });
    });

    it('asleep, the models are seen but not picked, and why; the same while it is switched', async () => {
      await open({ is: 'model' }, { ...ASLEEP, about });
      expect(said()).toContain('Claude is asleep.');
      expect($$<HTMLButtonElement>('.wd-list-row').every((r) => r.disabled)).toBe(true);
      await open({ is: 'effort' }, { ...ASLEEP, about });
      expect(said()).toMatch(/^Claude is asleep\./);
      await open({ is: 'model' }, { about }, { closed: 'Switching to Terminal…' });
      expect($$<HTMLButtonElement>('.wd-list-row').every((r) => r.disabled)).toBe(true);
    });

    it('it didn’t say which models there are', async () => {
      await open({ is: 'model' });
      expect(said()).toBe("Claude hasn't said which models there are.");
    });
  });

  describe('usage', () => {
    const used = () => $$('.wd-chat-panel-table tr').map((tr) => [...tr.children].map((c) => c.textContent));

    it('the limits with when they reset, and what each model used since it started', async () => {
      const usage: ChatQueryAnswers['usage'] = {
        limits: [
          { window: 'five_hour', used: 0.414, resetsAt: new Date(Date.now() + 3_600_000).toISOString() },
          { window: 'seven_day', used: 1, resetsAt: null, reached: true },
        ],
        models: [
          { name: 'Sonnet', input: 412_000, output: 21_400, costUsd: 1.71 },
          { name: 'Haiku', input: 900, output: 20 },
        ],
        costUsd: 1.8,
        ms: 125_000,
      };
      await open({ is: 'usage' }, { ask: answers({ usage }) });
      const limits = $$('.wd-chat-fill').map((l) => l.textContent);
      expect(limits[0]).toMatch(/^5-hour limit41% used, resets /);
      expect(limits[1]).toBe('Weekly limitreached');
      expect($$('.wd-usage-fill').map((f) => [f.className.split('-').at(-1), f.style.width])).toEqual([
        ['ok', '41%'],
        ['full', '100%'],
      ]);
      expect(said()).toContain('Since Claude started here, 2m ago');
      expect(used().slice(1)).toEqual([
        ['Sonnet', '412k', '21k', '$1.71'],
        ['Haiku', '900', '20', ''],
        ['Together', '$1.80'],
      ]);
    });

    it('names a model as the rest of the page does, not as “Default”; one it has no name for by its id', async () => {
      const models = [
        { value: 'default', resolved: 'claude-large-5', name: 'Default (recommended)' },
        { value: 'large', resolved: 'claude-large-5', name: 'Large 5' },
        { value: 'claude-small-5', name: 'Small 5' },
      ];
      const usage = {
        limits: [],
        models: ['claude-large-5', 'claude-small-5', 'claude-old-3'].map((name) => ({ name, input: 1, output: 1 })),
      };
      await open({ is: 'usage' }, { ask: answers({ usage }), about: { ...about, models } });
      const names = used().map(([name]) => name);
      expect(names.slice(1)).toEqual(['Large 5', 'Small 5', 'claude-old-3']);
    });

    it('nothing used yet, and no limits: both are said; asleep it says where the limits are', async () => {
      await open({ is: 'usage' }, { ask: answers({ usage: { limits: [], models: [] } }) });
      expect(said()).toContain("Its limits aren't known yet, or it has none");
      expect(said()).toContain('Nothing was used yet.');
      await open({ is: 'usage' }, ASLEEP);
      expect(said()).toContain('The meter in the top bar');
    });
  });

  describe('permission rules', () => {
    const rules: ChatQueryAnswers['rules']['rules'] = [
      { rule: 'Bash(npm test:*)', does: 'allow', where: 'your own settings' },
      { rule: 'Read(.env)', does: 'deny', where: 'this project' },
    ];

    it('to read, by what they do; they are changed in Terminal, and what switching does is said', async () => {
      const page = await open({ is: 'permissions' }, { ask: answers({ rules: { rules } }), state: stateWith({ mode: 'plan' }) });
      expect($$('h3').map((t) => t.textContent)).toEqual(['Never', 'Without asking']);
      expect(rows()).toEqual(['Read(.env)this project', 'Bash(npm test:*)your own settings']);
      expect(said()).toContain('For anything else its permission mode decides (now “Plan”)');
      expect(said()).toContain('Switching stops Claude here and starts it there, in the same conversation.');
      await click(button('Switch to Terminal'));
      expect(page.onSwitch).toHaveBeenCalledExactlyOnceWith('terminal');
      expect(page.openPanel).toHaveBeenLastCalledWith(null);
    });

    it('none, and one looked for', async () => {
      await open({ is: 'permissions' }, { ask: answers({ rules: { rules: [] } }) });
      expect(said()).toContain('There are no rules, so its permission mode decides');
      await open({ is: 'permissions', words: 'npm' }, { ask: answers({ rules: { rules } }) });
      expect(rows()).toEqual(['Bash(npm test:*)your own settings']);
      type('docker');
      expect(rows()).toEqual([]);
      expect(said()).toContain('Nothing here has “docker”.');
    });
  });

  describe('MCP servers', () => {
    const servers = [
      { name: 'github', is: 'connected', tools: 26 },
      { name: 'db', is: 'failed', error: 'refused' },
      { name: 'old', is: 'disabled' },
    ];
    const buttons = () => $$('.wd-chat-rows button').map(nameOf);

    it('how each is, and what can be done; it is asked for once more after that, and a refusal stands at its server', async () => {
      const ask = answers({ mcp: { servers } });
      const does = vi.fn<Chat['act']>(async (a) => (a.do === 'mcp-reconnect' ? { ok: false, error: 'sign in first' } : { ok: true }));
      await open({ is: 'mcp' }, { ask, act: does });
      expect($$('.wd-chat-panel-server').map((s) => s.textContent)).toEqual([
        'github connected26 tools',
        'db failedrefused',
        'old turned off',
      ]);
      expect(buttons()).toEqual(['Reconnect github', 'Turn off github', 'Reconnect db', 'Turn off db', 'Turn on old']);
      await click(button('Reconnect db'));
      expect($$('.wd-chat-rows li').map((li) => li.querySelector('[role="alert"]')?.textContent)).toEqual([
        undefined,
        'sign in first',
        undefined,
      ]);
      await click(button('Turn off github'));
      expect($('.wd-chat-bad')).toBeNull();
      await click(button('Turn on old'));
      expect(does.mock.calls).toEqual([
        [{ do: 'mcp-reconnect', server: 'db' }],
        [{ do: 'mcp-toggle', server: 'github', on: false }],
        [{ do: 'mcp-toggle', server: 'old', on: true }],
      ]);
      expect(ask).toHaveBeenCalledTimes(4);
    });

    it('one at a time, and its button says so, without losing the keyboard', async () => {
      let answer = (_: { ok: true }) => {};
      const does = vi.fn<Chat['act']>(() => new Promise((resolve) => (answer = resolve)));
      await open({ is: 'mcp' }, { ask: answers({ mcp: { servers } }), act: does });
      const off = button('Turn off github');
      off.focus();
      await click(off);
      expect(off.textContent).toBe('Turning off…');
      await click(off);
      await click(button('Reconnect db'));
      expect(does).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(off);
      await act(async () => answer({ ok: true }));
      expect(off.textContent).toBe('Turn off');
    });

    it('closed before it was answered, what went wrong is said over the box', async () => {
      let answer = (_: { ok: false; error: string }) => {};
      const does = vi.fn<Chat['act']>(() => new Promise((resolve) => (answer = resolve)));
      const page = await open({ is: 'mcp' }, { ask: answers({ mcp: { servers } }), act: does });
      await click(button('Reconnect db'));
      await act(async () => root.render(null));
      await act(async () => answer({ ok: false, error: 'no such host' }));
      expect(page.say).toHaveBeenLastCalledWith('no such host');
    });

    it('one you have to sign in to says where that is; none at all says what they are', async () => {
      await open({ is: 'mcp' }, { ask: answers({ mcp: { servers: [{ name: 'linear', is: 'needs-auth' }] } }) });
      expect(said()).toContain('You sign in to linear with /mcp in Terminal.');
      expect(button('Switch to Terminal')).toBeTruthy();
      await open({ is: 'mcp' }, { ask: answers({ mcp: { servers: [] } }) });
      expect(said()).toContain('Claude has no MCP servers here.');
    });

    it('while one is connecting it looks again by itself, and not for ever', async () => {
      vi.useFakeTimers();
      const ask = answers({ mcp: { servers: [{ name: 'slow', is: 'pending' }] } });
      await open({ is: 'mcp' }, { ask });
      expect(ask).toHaveBeenCalledTimes(1);
      expect(buttons()).toEqual(['Turn off slow']);
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      expect(ask).toHaveBeenCalledTimes(2);
      for (let i = 0; i < 30; i++) await act(async () => vi.advanceTimersByTimeAsync(2000));
      expect(ask).toHaveBeenCalledTimes(16);
    });
  });

  it('what a server, a rule or a conversation is called turns no text around', async () => {
    const mcp = { servers: [{ name: 'git\u202ehub', is: 'failed', error: 'no\u202eway' }] };
    await open({ is: 'mcp' }, { ask: answers({ mcp }) });
    expect(rows()[0]).toContain('git<U+202E>hub failedno<U+202E>way');
    expect(button('Reconnect git<U+202E>hub')).toBeTruthy();
    const rules: ChatQueryAnswers['rules']['rules'] = [{ rule: 'Bash(a\u202eb)', does: 'deny', where: 'your own settings' }];
    await open({ is: 'permissions' }, { ask: answers({ rules: { rules } }) });
    expect(rows()[0]).toContain('Bash(a<U+202E>b)');
    await open({ is: 'rewind' }, { yours: [{ id: 'm1', key: '1:0', text: 'a\u202eb' }] });
    expect(picks()).toEqual(['a<U+202E>b']);
  });

  describe('another conversation', () => {
    const answer: ChatConversation[] = [
      { id: 'c1', title: 'This one', at: '2026-12-24T10:00:00Z', bytes: 1, current: true },
      { id: 'c0', title: 'The one before', at: '2026-12-23T10:00:00Z', bytes: 1 },
    ];
    const conversations = async () => ({ ok: true as const, answer });

    it('says what going on there does; while its agent works it asks first, and a no leaves it as it is', async () => {
      const goOnIn = vi.fn<Chat['goOnIn']>(async (id, force) =>
        force ? { ok: true, wire: { id, how: 'restarted' } } : { ok: false, working: true, error: 'its agent is working' },
      );
      const page = await open({ is: 'resume' }, { conversations, goOnIn });
      expect(said()).toMatch(/^Claude stops here and goes on in the one you pick\. This one stays as it is/);
      expect(button('This one').disabled).toBe(true);
      expect(focused()).toMatch(/^The one before/);
      h.confirm.mockResolvedValueOnce(false);
      await click(button('The one before'));
      expect(h.confirm.mock.calls[0][0]).toBe('Its agent is working.');
      expect(goOnIn.mock.calls).toEqual([['c0']]);
      expect(page.openPanel).not.toHaveBeenCalled();
      expect(button('The one before').disabled).toBe(false);
      h.confirm.mockResolvedValueOnce(true);
      await click(button('The one before'));
      expect(goOnIn).toHaveBeenLastCalledWith('c0', true);
      expect(page.openPanel).toHaveBeenLastCalledWith(null);
      expect(page.toEnd).toHaveBeenCalledTimes(1);
    });

    it('on its way that is said, and nothing else can be picked; Esc still closes it', async () => {
      const page = await open({ is: 'resume' }, { conversations, goOnIn: () => new Promise(() => {}) });
      await click(button('The one before'));
      expect(said()).toMatch(/^Going on there…/);
      expect($$<HTMLButtonElement>('.wd-list-row').every((r) => r.disabled)).toBe(true);
      expect($('.wd-popover')!.contains(document.activeElement)).toBe(true);
      press('Escape');
      expect(page.openPanel).toHaveBeenLastCalledWith(null);
    });

    it('asleep it works too: the next message goes there', async () => {
      const page = await open({ is: 'resume' }, { ...ASLEEP, conversations });
      expect(said()).toMatch(/^Your next message goes to the one you pick\./);
      await click(button('The one before'));
      expect(page.store.view().goOnIn).toHaveBeenCalledExactlyOnceWith('c0');
    });

    it('refused, that is said there; not read, it is tried again; no other one, that is said', async () => {
      const goOnIn = vi.fn<Chat['goOnIn']>(async () => ({ ok: false, working: false, error: 'it is archived' }));
      await open({ is: 'resume' }, { conversations, goOnIn });
      await click(button('The one before'));
      expect(h.confirm).not.toHaveBeenCalled();
      expect($('.wd-chat-bad')!.textContent).toBe('it is archived');

      const twice = vi
        .fn<Chat['conversations']>()
        .mockResolvedValueOnce({ ok: false, error: 'no answer' })
        .mockResolvedValue(await conversations());
      await open({ is: 'resume' }, { conversations: twice });
      expect($('[role="alert"]')!.textContent).toBe('no answer');
      await click(button('Try again'));
      expect(picks()).toHaveLength(2);

      await open({ is: 'resume' }, { conversations: async () => ({ ok: true, answer: [answer[0]] }) });
      expect(said()).toBe('There is no other conversation in this folder.');
    });

    it('while its agent runs in a terminal none can be picked', async () => {
      await open({ is: 'resume' }, { conversations, state: null, runs: 'terminal' });
      expect(said()).toContain("still runs in this session's terminal");
      expect($$<HTMLButtonElement>('.wd-list-row').every((r) => r.disabled)).toBe(true);
    });
  });

  describe('files as they were', () => {
    const yours: YourMessage[] = [
      { id: 'm1', key: '1:0', text: 'first' },
      { id: 'm3', key: '3:0', text: 'then <b>this</b>' },
    ];
    const rewind: ChatQueryAnswers['rewind'] = { can: true, files: ['src/a.ts', 'src/b.ts'], added: 4, removed: 12 };
    const at: ChatPanel = { is: 'rewind', messageId: 'm1' };

    it('you pick a message, the newest first, and see what changes before anything does', async () => {
      const ask = answers({ rewind });
      const page = await open({ is: 'rewind' }, { yours, ask });
      expect(picks()).toEqual(['then <b>this</b>', 'first']);
      expect(ask).not.toHaveBeenCalled();
      await click(button('then'));
      expect(ask).toHaveBeenCalledExactlyOnceWith({ ask: 'rewind', messageId: 'm3' });
      expect(said()).toContain('Before “then <b>this</b>”');
      expect(rows()).toEqual(['src/a.ts', 'src/b.ts']);
      expect(said()).toContain('These 2 files go back to how they were before that message: 4 lines come back, 12 go.');
      expect(said()).toContain('is lost, also what you changed yourself');
      const { act: does } = page.store.view();
      expect(does).not.toHaveBeenCalled();
      // The keyboard is in the panel, not on the button that throws work away.
      expect(document.activeElement).toBe($('.wd-chat-panel'));
      await click(button('Put these files back'));
      expect(does).toHaveBeenCalledExactlyOnceWith({ do: 'rewind', messageId: 'm3' });
      expect(page.openPanel).toHaveBeenLastCalledWith(null);
    });

    it('files it can’t put back are counted before; and what it left once it was done, over the box', async () => {
      const act = async () => ({ ok: true as const, but: '1 file was left as it is' });
      const page = await open(at, { yours, ask: answers({ rewind: { ...rewind, stay: 1 } }), act });
      expect(said()).toContain("1 file more can't go back: what was in it wasn't kept.");
      await click(button('Put these files back'));
      expect(page.say).toHaveBeenLastCalledWith('The files are back, but 1 file was left as it is.');
      await open(at, { yours, ask: answers({ rewind: { ...rewind, files: [], stay: 2 } }) });
      expect(said()).toContain("Nothing can be put back: what was in the 2 files it changed wasn't kept.");
      expect($('.wd-btn-danger')).toBeNull();
    });

    it('back to the list, the keyboard with it', async () => {
      await open(at, { yours, ask: answers({ rewind }) });
      await click(button('Pick another message'));
      expect(focused()).toBe('then <b>this</b>');
    });

    it('what can’t be put back, or has nothing to, says so; a refusal too', async () => {
      await open(at, { yours, ask: answers({ rewind: { ...rewind, can: false, why: 'There is no copy.' } }) });
      expect(said()).toContain("The files can't go back to there: There is no copy.");
      expect($('.wd-btn-danger')).toBeNull();
      await open(at, { yours, ask: answers({ rewind: { ...rewind, files: [] } }) });
      expect(said()).toContain('Claude changed no file since');
      expect($('.wd-btn-danger')).toBeNull();
      const page = await open(at, { yours, ask: answers({ rewind }), act: async () => ({ ok: false, error: 'a file is open elsewhere' }) });
      await click(button('Put these files back'));
      expect($('.wd-chat-bad')!.textContent).toBe('a file is open elsewhere');
      expect(page.openPanel).not.toHaveBeenCalled();
    });

    it('while its agent works nothing is put back; what would be is asked once its turn is over', async () => {
      const ask = answers({ rewind });
      const page = await open(at, { yours, ask, state: stateWith({ work: 'working' }) });
      expect(said()).toContain('Claude is working. Wait for its turn to end, or stop it');
      expect($('.wd-btn-danger')).toBeNull();
      expect(ask).not.toHaveBeenCalled();
      await act(async () => page.store.say({ state: stateWith() }));
      expect(ask).toHaveBeenCalledTimes(1);
      expect(button('Put these files back')).toBeTruthy();
      await act(async () => page.store.say({ state: stateWith({ work: 'working' }) }));
      expect($('.wd-btn-danger')).toBeNull();
    });

    it('after a turn only what is known since then is shown: never the files from before it, nor their button', async () => {
      const ask = vi.fn(async () => ({ ok: true, answer: structuredClone(rewind) }) as unknown);
      const page = await open(at, { yours, ask: ask as unknown as Chat['ask'] });
      expect(rows()).toEqual(['src/a.ts', 'src/b.ts']);
      const turn = async () => {
        await act(async () => page.store.say({ state: stateWith({ work: 'working' }) }));
        await act(async () => page.store.say({ state: stateWith() }));
      };
      let tell = (_: unknown): void => {};
      ask.mockReturnValueOnce(new Promise((resolve) => (tell = resolve)));
      await turn();
      expect([said().includes('Asking Claude'), rows(), $('.wd-btn-danger')]).toEqual([true, [], null]);
      await act(async () => tell({ ok: true, answer: { ...rewind, files: ['src/a.ts', 'src/b.ts', 'src/new.ts'] } }));
      expect(rows()).toEqual(['src/a.ts', 'src/b.ts', 'src/new.ts']);

      ask.mockResolvedValueOnce({ ok: false, error: 'it did not answer' });
      await turn();
      expect([$('.wd-chat-bad')!.textContent, rows(), $('.wd-btn-danger')]).toEqual(['it did not answer', [], null]);
      await click(button('Try again'));
      expect(button('Put these files back')).toBeTruthy();
    });

    it('other files than you were shown are never put back: you see them first', async () => {
      const now = { ...rewind, files: ['src/a.ts', 'src/mine.ts'] };
      const ask = vi.fn(async () => ({ ok: true, answer: structuredClone(now) }) as unknown);
      ask.mockResolvedValueOnce({ ok: true, answer: rewind });
      const page = await open(at, { yours, ask: ask as unknown as Chat['ask'] });
      await click(button('Put these files back'));
      expect(page.store.view().act).not.toHaveBeenCalled();
      expect($('.wd-chat-bad')!.textContent).toMatch(/^Nothing was put back: this has changed/);
      expect(rows()).toEqual(['src/a.ts', 'src/mine.ts']);
      ask.mockResolvedValueOnce({ ok: false, error: 'it did not answer' });
      await click(button('Put these files back'));
      expect(page.store.view().act).not.toHaveBeenCalled();
      expect($('.wd-chat-bad')!.textContent).toBe('it did not answer');
      await click(button('Put these files back'));
      expect(page.store.view().act).toHaveBeenCalledExactlyOnceWith({ do: 'rewind', messageId: 'm1' });
    });

    it('nor the same files with other lines in them, which you may have written since', async () => {
      const ask = vi.fn(async () => ({ ok: true, answer: { ...rewind, removed: 13 } }) as unknown);
      ask.mockResolvedValueOnce({ ok: true, answer: rewind });
      const page = await open(at, { yours, ask: ask as unknown as Chat['ask'] });
      await click(button('Put these files back'));
      expect(page.store.view().act).not.toHaveBeenCalled();
      expect(said()).toContain('4 lines come back, 13 go.');
    });

    it('the second click of a double click puts nothing back: what stands there by then you haven’t read', async () => {
      const ask = vi.fn(async () => ({ ok: true, answer: { ...rewind, files: ['src/mine.ts'] } }) as unknown);
      ask.mockResolvedValueOnce({ ok: true, answer: rewind });
      const page = await open(at, { yours, ask: ask as unknown as Chat['ask'] });
      await click(button('Put these files back'));
      expect(rows()).toEqual(['src/mine.ts']);
      const put = button('Put this file back');
      await act(async () => void put.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 })));
      expect(page.store.view().act).not.toHaveBeenCalled();
      await click(put);
      expect(page.store.view().act).toHaveBeenCalledTimes(1);
    });

    it('pressed again while it asks once more, it is done once', async () => {
      const ask = vi.fn(async () => ({ ok: true, answer: rewind }) as unknown);
      const page = await open(at, { yours, ask: ask as unknown as Chat['ask'] });
      let tell = (_: unknown): void => {};
      ask.mockReturnValueOnce(new Promise((resolve) => (tell = resolve)));
      const put = button('Put these files back');
      await click(put);
      await click(put);
      expect(ask).toHaveBeenCalledTimes(2);
      await act(async () => tell({ ok: true, answer: rewind }));
      expect(page.store.view().act).toHaveBeenCalledTimes(1);
    });

    it('changed, and it doesn’t say what it is now: the old files are gone with their button, and why is said', async () => {
      const ask = vi.fn(async () => ({ ok: true, answer: { ...rewind, files: ['src/mine.ts'] } }) as unknown);
      ask.mockResolvedValueOnce({ ok: true, answer: rewind });
      const page = await open(at, { yours, ask: ask as unknown as Chat['ask'] });
      ask.mockResolvedValueOnce({ ok: true, answer: { ...rewind, files: ['src/mine.ts'] } });
      ask.mockResolvedValueOnce({ ok: false, error: 'it did not answer' });
      await click(button('Put these files back'));
      expect([rows(), $('.wd-btn-danger')]).toEqual([[], null]);
      expect(said()).toContain('it did not answer');
      expect(said()).toContain('Nothing was put back');
      let tell = (_: unknown): void => {};
      ask.mockReturnValueOnce(new Promise((resolve) => (tell = resolve)));
      await click(button('Try again'));
      expect([said().includes('Asking Claude'), rows(), $('.wd-btn-danger')]).toEqual([true, [], null]);
      await act(async () => tell({ ok: true, answer: { ...rewind, files: ['src/mine.ts'] } }));
      expect(rows()).toEqual(['src/mine.ts']);
      expect(page.store.view().act).not.toHaveBeenCalled();
    });

    it('nor while a subagent or a workflow runs on in the background: it is named, and has a Stop of its own; a command isn’t in the way', async () => {
      const ask = answers({ rewind });
      const task = { id: 't1', name: 'Tidy <b>up</b>', background: true, is: 'running' as const, startedAt: '2026-12-24T10:00:00Z' };
      const page = await open(at, { yours, ask, state: stateWith({ tasks: [{ ...task, kind: 'agent', agentType: 'Explore' }] }) });
      expect(said()).toContain('“Tidy <b>up</b>” still runs in the background');
      // The strip with its Stop isn't there while a panel is open.
      expect(said()).toContain('or close this and stop it in its line above the message box');
      expect(said()).not.toContain('Claude is working');
      expect($('.wd-btn-danger')).toBeNull();
      expect(ask).not.toHaveBeenCalled();
      await act(async () => page.store.say({ state: stateWith({ tasks: [{ ...task, kind: 'workflow' }] }) }));
      expect($('.wd-btn-danger')).toBeNull();
      await act(async () => page.store.say({ state: stateWith({ tasks: [{ ...task, kind: 'shell' }] }) }));
      expect(button('Put these files back')).toBeTruthy();
    });

    it('no message of yours here, but older ones to look in; asleep none is picked', async () => {
      const page = await open({ is: 'rewind' }, { yours: [], hasOlder: true });
      expect(said()).toContain('There is no message of yours here to go back to.');
      await click(button('Look further back'));
      expect(page.store.view().loadOlder).toHaveBeenCalledTimes(1);
      page.store.say({ loadingOlder: true });
      await click(button('Loading older messages…'));
      expect(page.store.view().loadOlder).toHaveBeenCalledTimes(1);
      await open({ is: 'rewind' }, { ...ASLEEP, yours });
      expect(said()).toContain('Claude is asleep.');
      expect(button('first').disabled).toBe(true);
    });
  });

  it('Dirigent’s own: a theme is picked there and the panel stays; the settings lead on to the other panels', async () => {
    const themes = await open({ is: 'theme' });
    await click(button('Light'));
    expect(h.setTheme).toHaveBeenCalledExactlyOnceWith('light');
    expect(themes.openPanel).not.toHaveBeenCalled();

    const page = await open({ is: 'config' }, { about, state: stateWith({ model: 'large-1', effort: 'high' }) });
    expect(picks()).toEqual([
      'ModelNow: Default',
      'EffortNow: High',
      'Permission rulesWhat it may do without asking you',
      'MCP serversPrograms that give it more tools',
      "ThemeDirigent's own. Now: Dark",
    ]);
    await click(button('MCP servers'));
    expect(page.openPanel).toHaveBeenLastCalledWith({ is: 'mcp' });
    expect($('a')!.getAttribute('href')).toBe('#/settings');
    await open({ is: 'config' }, { about, state: stateWith({ model: 'small-1' }) });
    expect(picks()[1]).toMatch(/^Permission rules/);
  });

  it('nobody signs in here: which account it is, and where each thing is done', async () => {
    const page = await open({ is: 'login' }, {}, { session: { ...session, account: 'work' } });
    expect(said()).toContain('This session runs on the account work.');
    expect($('a')!.getAttribute('href')).toBe('#/accounts');
    expect($('input')).toBeNull();
    await click(button('Switch to Terminal'));
    expect(page.onSwitch).toHaveBeenCalledExactlyOnceWith('terminal');
  });
});
