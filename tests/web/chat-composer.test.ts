// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, StrictMode, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { RunsIn } from '../../src/core/api-types.js';
import type { ChatAbout, ChatState } from '../../src/core/chat/chat-live.js';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import type { Told } from '../../src/web/src/hooks/use-chat.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ upload: vi.fn(), discard: vi.fn(), switchRunsIn: vi.fn(), ask: vi.fn(), barDrawn: vi.fn() }));
vi.mock('../../src/web/src/api/panes.js', () => ({
  uploadPastedImage: h.upload,
  discardPastedImage: h.discard,
  fetchSetupState: async () => ({ configured: false, run: null }),
}));
vi.mock('../../src/web/src/api/events.js', () => ({ useSse: () => {} }));
vi.mock('../../src/web/src/state/ask.js', () => ({ ask: h.ask }));
vi.mock('../../src/web/src/api/chat-api.js', async (original) => ({
  ...(await original<typeof import('../../src/web/src/api/chat-api.js')>()),
  switchRunsIn: h.switchRunsIn,
}));
/** The real one, counted: it stands beside the box and isn't memoized, so whatever draws the Chat around the box draws it. */
vi.mock('../../src/web/src/components/Chat/ChatBar.js', async (original) => {
  const react = await import('react');
  const real = await original<typeof import('../../src/web/src/components/Chat/ChatBar.js')>();
  return {
    ...real,
    ChatBar: (props: ComponentProps<typeof real.ChatBar>) => {
      h.barDrawn();
      return react.createElement(real.ChatBar, props);
    },
  };
});

import { SETTING_UP } from '../../src/core/pty/start-refused.js';
import { MAX_PASTED_IMAGES } from '../../src/core/sessions/pasted-images.js';
import { AllowDenyButtons } from '../../src/web/src/components/Dashboard/PermissionAnswer.js';
import { ChatBar, STOP_AGAIN_MS } from '../../src/web/src/components/Chat/ChatBar.js';
import { ChatComposer, MOST_PICTURES } from '../../src/web/src/components/Chat/ChatComposer.js';
import { ChatView } from '../../src/web/src/components/Chat/ChatView.js';
import { RunsInSwitch } from '../../src/web/src/components/Chat/RunsInSwitch.js';
import { useRunsIn } from '../../src/web/src/hooks/use-runs-in.js';
import { draftOf, EMPTY_DRAFT, keepDraft } from '../../src/web/src/state/chat.js';
import { dispatchKey, registerKeyCommand, resetKeyboard, setKeyPlatform, takeKeysConfig } from '../../src/web/src/state/keyboard.js';

let container: HTMLDivElement;
let root: Root;
/** Object URLs handed out, and those given back. */
const urls = { made: 0, revoked: [] as string[] };
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  urls.made = 0;
  urls.revoked = [];
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => `blob:${++urls.made}`, revokeObjectURL: (url: string) => urls.revoked.push(url) }),
  );
  h.upload.mockReset().mockImplementation(() => Promise.resolve('kept.png'));
  h.discard.mockReset();
  h.switchRunsIn.mockReset();
  h.ask.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  for (const id of ['s1', 's2']) keepDraft(id, EMPTY_DRAFT);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const render = (el: ReactNode) => act(async () => root.render(el));
const $ = <E extends Element = HTMLElement>(selector: string) => container.querySelector<E>(selector);
const $$ = <E extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<E>(selector)];
const buttonNamed = (name: string): HTMLButtonElement => {
  const found = $$<HTMLButtonElement>('button').find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
  if (!found) throw new Error(`no button "${name}" in: ${container.textContent}`);
  return found;
};
const click = (el: Element) => act(async () => (el as HTMLElement).click());
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const sessionOf = (id: string, over: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id,
    target: 'api',
    branch: 'feat/x',
    paths: ['/wt'],
    isGroup: false,
    agent: { id: 'claude', name: 'Claude Code', can: { read: true, hooks: true, live: true, answer: true, chat: true } },
    ...over,
  }) as SessionSummary;
const ABOUT: ChatAbout = {
  models: [
    { value: 'default', resolved: 'claude-opus-5', name: 'Default (recommended)' },
    { value: 'sonnet', resolved: 'claude-sonnet-5', name: 'Sonnet', description: 'Fast' },
  ],
  modes: ['default', 'acceptEdits', 'plan'],
  commands: [
    { name: 'compact', description: 'Clear history but keep a summary', argumentHint: '[instructions]' },
    { name: 'context', description: 'Show <b>context</b> usage' },
    { name: 'review', aliases: ['cr'] },
  ],
};
const OK: Told = { ok: true };

// ---- The box you write in ----

type Composer = ComponentProps<typeof ChatComposer>;
const sent = vi.fn<Composer['onSend']>();
const stopped = vi.fn<Composer['onStop']>();
const switched = vi.fn<Composer['onSwitch']>();
beforeEach(() => {
  sent.mockReset();
  stopped.mockReset().mockResolvedValue(OK);
  switched.mockReset();
});
const composer = (over: Partial<Composer> = {}) => {
  const session = over.session ?? sessionOf('s1');
  return createElement(ChatComposer, {
    key: session.id,
    session,
    about: ABOUT,
    ownAbout: ABOUT,
    working: false,
    asked: false,
    closed: null,
    shown: true,
    onSend: sent,
    onStop: stopped,
    onSwitch: switched,
    ...over,
  });
};
const box = () => $<HTMLTextAreaElement>('textarea')!;
/** As the browser does it: the new value, then the event React listens to. */
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
const press = async (key: string, over: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over });
  await act(async () => void box().dispatchEvent(e));
  return e;
};
const paste = (files: File[], text = '') =>
  act(async () => {
    const items = files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f }));
    const e = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { items, getData: () => text } });
    box().dispatchEvent(e);
  });
const picture = () => new File(['x'], 'x.png', { type: 'image/png' });
const alerts = () => $$('[role="alert"]').map((el) => el.textContent);

describe('ChatComposer — typing and sending', () => {
  it('typing asks the server nothing and renders nothing outside the box; Enter sends one message (SC11)', async () => {
    const asked = vi.fn((url: string, _init?: RequestInit) => {
      if (url.endsWith('/chat/ticket')) return { none: true };
      if (url.endsWith('/chat/message')) return { how: 'started' };
      return { conversation: null, messages: [], before: null, after: null, reset: false, more: false, runs: null };
    });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => ({ ok: true, status: 200, json: async () => asked(url, init) }));
    const session = sessionOf('s1', { runsIn: 'chat' });
    await render(createElement(ChatView, { session, shown: true, switching: null, onSwitch: () => {} }));
    const list = $('.wd-chat-messages');
    const listDraws = vi.fn();
    const watching = new MutationObserver(listDraws);
    watching.observe($('.wd-chat-frame')!, { childList: true, subtree: true, characterData: true, attributes: true });
    asked.mockClear();
    h.barDrawn.mockClear();

    for (const text of ['f', 'fi', 'fix', 'fix ', 'fix i', 'fix it']) await type(text);
    expect(asked).not.toHaveBeenCalled();
    expect(h.barDrawn).not.toHaveBeenCalled();
    expect(listDraws).not.toHaveBeenCalled();
    expect($('.wd-chat-messages')).toBe(list);

    await press('Enter');
    // What does reach the Chat around the box is counted.
    expect(h.barDrawn).toHaveBeenCalled();
    const posts = asked.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([url, init]) => [url, JSON.parse(String(init?.body))]);
    expect(posts.filter(([url]) => String(url).endsWith('/chat/message'))).toEqual([
      ['/api/sessions/s1/chat/message', { text: 'fix it', id: expect.any(String) as string }],
    ]);
    expect(box().value).toBe('');
    watching.disconnect();
  });

  it('Enter sends the text as it is written, clears the box at once and leaves the keyboard in it', async () => {
    await render(composer());
    await type('  two\n  lines ');
    expect((await press('Enter')).defaultPrevented).toBe(true);
    expect(sent).toHaveBeenCalledExactlyOnceWith({ text: '  two\n  lines ', pictures: [] });
    expect(box().value).toBe('');
    expect(document.activeElement).toBe(box());
    expect(draftOf('s1')).toEqual(EMPTY_DRAFT);
  });

  it('Shift+Enter is a new line, and an input method’s Enter is its own', async () => {
    await render(composer());
    await type('にほん');
    expect((await press('Enter', { shiftKey: true })).defaultPrevented).toBe(false);
    expect((await press('Enter', { isComposing: true })).defaultPrevented).toBe(false);
    // Safari's: the composition is over by then, only the key code tells.
    expect((await press('Enter', { keyCode: 229 })).defaultPrevented).toBe(false);
    expect(sent).not.toHaveBeenCalled();
    await press('Enter');
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('with nothing to send, or while closed, nothing is sent; the button is off then', async () => {
    await render(composer());
    expect((await press('Enter')).defaultPrevented).toBe(true); // no empty line either
    await type(' \n ');
    await press('Enter');
    expect(buttonNamed('Send').disabled).toBe(true);
    await type('go');
    expect(buttonNamed('Send').disabled).toBe(false);
    await render(composer({ closed: 'Switching to Terminal…' }));
    expect(box().readOnly).toBe(true);
    expect(box().placeholder).toBe('Switching to Terminal…');
    // What you wrote hides the placeholder: it is said beside it.
    expect(container.textContent).toContain('Switching to Terminal…');
    expect(buttonNamed('Send').disabled).toBe(true);
    await press('Enter');
    expect(sent).not.toHaveBeenCalled();
    await render(composer());
    await click(buttonNamed('Send'));
    expect(sent).toHaveBeenCalledExactlyOnceWith({ text: 'go', pictures: [] });
    expect(document.activeElement).toBe(box());
  });

  it('says what happens with what you write', async () => {
    await render(composer());
    expect(box().placeholder).toBe('Write to Claude Code…');
    await render(composer({ working: true }));
    expect(box().placeholder).toContain('waits for its turn to end');
    // It isn't at work while it asks: the turn goes on once you answered.
    await render(composer({ working: true, asked: true }));
    expect(box().placeholder).toBe('Claude Code waits for your answer above: what you send here waits for its turn to end');
  });
});

describe('a message that is refused, in the whole Chat', () => {
  const REASON = 'it could not be started';
  let refuses = true;
  let posts: Array<{ text: string; images?: string[] }> = [];
  beforeEach(() => {
    refuses = true;
    posts = [];
    const live = { state: STATE, about: ABOUT };
    const page = { conversation: null, messages: [], before: null, after: null, reset: false, more: false, runs: 'chat', live };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const message = url.endsWith('/chat/message');
      if (message) posts.push(JSON.parse(String(init?.body)) as (typeof posts)[number]);
      const ok = !message || !refuses;
      const body = message ? (ok ? { how: 'sent' } : { error: REASON }) : url.endsWith('/chat/ticket') ? { fallback: true } : page;
      return { ok, status: ok ? 200 : 502, json: async () => body };
    });
  });
  afterEach(() => localStorage.clear());
  const open = (id: string, View = ChatView) =>
    render(createElement(View, { session: sessionOf(id, { runsIn: 'chat' }), shown: true, switching: null, onSwitch: () => {} }));
  const mine = () => $$('.wd-chat-pending .wd-chat-you').map((el) => el.textContent);
  const thumbs = () => $$<HTMLImageElement>('.wd-chat-composer-pictures img').map((i) => i.getAttribute('src'));

  it('stays in the conversation with the reason, and the box is yours; Edit brings it there, in front of what you wrote', async () => {
    await open('refused-1');
    for (const text of ['first', 'second']) {
      await type(text);
      await press('Enter');
    }
    await type('since');
    expect(mine()).toEqual(['first', 'second']);
    expect(alerts()).toEqual([`Not sent: ${REASON}`, `Not sent: ${REASON}`]);
    expect(box().value).toBe('since');
    refuses = false;
    await click(buttonNamed('Edit'));
    expect(box().value).toBe('first\n\nsince');
    expect(document.activeElement).toBe(box());
    expect(mine()).toEqual(['second']);
    await press('Enter');
    expect(posts.map((p) => p.text)).toEqual(['first', 'second', 'first\n\nsince']);
    expect([mine(), box().value]).toEqual([['second', 'first\n\nsince'], '']);
    await click(buttonNamed('Remove'));
    expect([mine(), alerts()]).toEqual([['first\n\nsince'], []]);
  });

  it('has its pictures with it: sent again they go too, and edited they are in the box', async () => {
    await open('refused-2');
    await type('look');
    await paste([picture()]);
    await press('Enter');
    expect([thumbs(), $$('.wd-chat-pending img').length]).toEqual([[], 1]);
    await click(buttonNamed('Send again'));
    expect(posts.map((p) => p.images)).toEqual([['kept.png'], ['kept.png']]);
    await click(buttonNamed('Edit'));
    expect([box().value, thumbs(), alerts()]).toEqual(['look', ['blob:1'], []]);
    expect(urls.revoked).toEqual([]);
    await press('Enter');
    expect(posts.at(-1)).toMatchObject({ text: 'look', images: ['kept.png'] });
  });

  it('loaded again since, its previews are gone: Edit says to paste its pictures again', async () => {
    await open('refused-3');
    await type('look');
    await paste([picture()]);
    await press('Enter');
    await render(null);
    vi.resetModules();
    await open('refused-3', (await import('../../src/web/src/components/Chat/ChatView.js')).ChatView);
    expect($('.wd-chat-pending')!.textContent).toContain('With a picture');
    await click(buttonNamed('Edit'));
    expect([box().value, thumbs()]).toEqual(['look', []]);
    expect(alerts()).toEqual(['Its pictures are gone since the page was loaded again: paste them again.']);
  });

  it('removed with the keyboard, the box has it, and knows: its commands are suggested', async () => {
    await open('refused-4');
    await type('go');
    await press('Enter');
    act(() => buttonNamed('Remove').focus());
    expect(document.activeElement).not.toBe(box());
    await click(buttonNamed('Remove'));
    expect(document.activeElement).toBe(box());
    await type('/');
    expect($$('[role="option"]')).toHaveLength(ABOUT.commands.length);
  });
});

describe('ChatComposer — as tall as its text, where the browser doesn’t do that by itself', () => {
  it('is measured with its row held at its height: the list over it doesn’t grow for a moment, which would move it', async () => {
    /** A layout, which jsdom has none of: 20 px a line, two lines at least while the box has no height of its own. */
    const lines = (el: HTMLTextAreaElement) => Math.max(2, el.value.split('\n').length) * 20;
    const heightOf = (el: Element): number => {
      if (el instanceof HTMLTextAreaElement) return el.style.height === 'auto' ? 40 : parseFloat(el.style.height) || 40;
      const box = el.querySelector('textarea');
      return box ? Math.max(parseFloat((el as HTMLElement).style.minHeight) || 0, heightOf(box)) : 0;
    };
    /** How high the row was each time something of it was measured, which is when a browser lays the page out. */
    const rows: number[] = [];
    const measured = <T>(value: T): T => {
      rows.push(heightOf($('.wd-chat-composer-row')!));
      return value;
    };
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return measured(heightOf(this));
    });
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return measured(heightOf(this));
    });
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return measured(this instanceof HTMLTextAreaElement ? lines(this) : 0);
    });
    await render(composer());
    await type('1\n2\n3\n4');
    expect(box().style.height).toBe('80px');
    rows.length = 0;
    await type('1\n2\n3\n4!');
    expect(new Set(rows)).toEqual(new Set([80]));
    expect(box().style.height).toBe('80px');
    // Held only meanwhile: a shorter text gives the room back.
    await type('1');
    expect([box().style.height, heightOf($('.wd-chat-composer-row')!)]).toEqual(['40px', 40]);
  });
});

describe('ChatComposer — the draft', () => {
  it('each session has its own, and it is there again when you come back, also under React’s strict mode', async () => {
    const show = (id: string) => render(createElement(StrictMode, null, composer({ session: sessionOf(id) })));
    await show('s1');
    await type('half a th');
    await show('s2');
    expect(box().value).toBe('');
    await type('another');
    await show('s1');
    expect(box().value).toBe('half a th');
    await show('s2');
    expect(box().value).toBe('another');
  });

  it('is kept a few times a second at most while you type, the last of it always', async () => {
    vi.useFakeTimers();
    await render(composer());
    const kept = vi.spyOn(Storage.prototype, 'setItem');
    for (let i = 1; i <= 20; i++) {
      await type('x'.repeat(i));
      await act(async () => vi.advanceTimersByTime(20));
    }
    expect(kept.mock.calls.length).toBeLessThanOrEqual(2);
    await act(async () => vi.advanceTimersByTime(400));
    expect(draftOf('s1').text).toBe('x'.repeat(20));
  });

  it('what was sent is gone from it at once: a reload doesn’t bring it back', async () => {
    vi.useFakeTimers();
    await render(composer());
    await type('go');
    await act(async () => vi.advanceTimersByTime(400));
    expect(draftOf('s1').text).toBe('go');
    await press('Enter');
    expect(draftOf('s1').text).toBe('');
  });
});

describe('ChatComposer — the keyboard', () => {
  const elsewhere = (html: string, selector: string) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    document.body.appendChild(div);
    div.querySelector<HTMLElement>(selector)?.focus();
    return div;
  };

  it('goes to the box when the session is opened', async () => {
    await render(composer());
    expect(document.activeElement).toBe(box());
  });

  it('stays in a dialog, or in a field you are writing in; a terminal that was shown until now is no such field', async () => {
    const field = elsewhere('<input>', 'input');
    await render(composer());
    expect(document.activeElement).toBe(field.firstElementChild);
    field.remove();
    const dialog = elsewhere('<div role="dialog"><button>x</button></div>', 'button');
    await render(composer({ session: sessionOf('s2') }));
    expect(document.activeElement).toBe(dialog.querySelector('button'));
    dialog.remove();
    const deck = elsewhere('<div class="wd-term-deck"><textarea></textarea></div>', 'textarea');
    await render(composer());
    expect(document.activeElement).toBe(box());
    deck.remove();
  });

  it('is not taken by an archived session, where nothing can be written', async () => {
    await render(composer({ closed: 'This session is archived' }));
    expect(document.activeElement).toBe(document.body);
  });

  it('goes to the box once the switch to Chat is done, though that opened it; a later one that fails takes it from nowhere', async () => {
    const button = elsewhere('<button>Chat</button>', 'button');
    await render(composer({ closed: 'Switching to Chat…' }));
    expect(document.activeElement).toBe(button.firstElementChild);
    await render(composer());
    expect(document.activeElement).toBe(box());
    act(() => (button.firstElementChild as HTMLElement).focus());
    await render(composer({ closed: 'Switching to Terminal…' }));
    await render(composer());
    expect(document.activeElement).toBe(button.firstElementChild);
    button.remove();
  });

  it('goes to the box again when its tab is shown again, and not while another tab is', async () => {
    const button = elsewhere('<button>Diff</button>', 'button');
    await render(composer({ shown: false }));
    expect(document.activeElement).toBe(button.firstElementChild);
    await render(composer());
    expect(document.activeElement).toBe(box());
    act(() => (button.firstElementChild as HTMLElement).focus());
    await render(composer({ shown: false }));
    expect(document.activeElement).toBe(button.firstElementChild);
    await render(composer());
    expect(document.activeElement).toBe(box());
    button.remove();
  });

  it('Esc stops the turn, and does nothing while none runs; a stop that is refused says why', async () => {
    await render(composer());
    await type('later');
    expect((await press('Escape')).defaultPrevented).toBe(false);
    expect(stopped).not.toHaveBeenCalled();
    stopped.mockResolvedValue({ ok: false, error: 'nothing runs' });
    await render(composer({ working: true }));
    await press('Escape');
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(box().value).toBe('later');
    expect(alerts()).toEqual(['nothing runs']);
    await type('later on'); // said until you go on
    expect(alerts()).toEqual([]);
  });

  it('a key held down does it once: pressed on Allow, Enter sends no draft here, nor does Esc stop the turn after the one it was for', async () => {
    await render(composer({ working: true }));
    await type('half a sent');
    expect((await press('Enter', { repeat: true })).defaultPrevented).toBe(true); // no empty line either
    expect([sent.mock.calls, box().value]).toEqual([[], 'half a sent']);
    await press('Escape');
    expect((await press('Escape', { repeat: true })).defaultPrevented).toBe(true);
    expect(stopped).toHaveBeenCalledTimes(1);
    // Shift+Enter writes, as any letter does.
    expect((await press('Enter', { repeat: true, shiftKey: true })).defaultPrevented).toBe(false);
  });

  it('nor does a held Enter send the command it just took', async () => {
    await render(composer());
    await type('/cont');
    await press('Enter');
    await press('Enter', { repeat: true });
    expect([sent.mock.calls, box().value]).toEqual([[], '/context ']);
  });

  it('the dashboard’s chords work from it, as from a terminal, and its single keys are typing', async () => {
    window.addEventListener('keydown', dispatchKey, true);
    const next = vi.fn();
    const off = registerKeyCommand('nav.next', { handler: { current: next }, opts: { current: {} } });
    try {
      await render(composer());
      expect((await press('j', { code: 'KeyJ', altKey: true })).defaultPrevented).toBe(true);
      expect(next).toHaveBeenCalledTimes(1);
      expect((await press('j', { code: 'KeyJ' })).defaultPrevented).toBe(false);
      expect(next).toHaveBeenCalledTimes(1);
    } finally {
      off();
      window.removeEventListener('keydown', dispatchKey, true);
      resetKeyboard();
    }
  });

  it('on a Mac what Option types is typed; ⌘ chords work, and a key with Option that types nothing', async () => {
    window.addEventListener('keydown', dispatchKey, true);
    setKeyPlatform(true);
    takeKeysConfig({ leader: null, labels: 'auto', bind: { 'nav.prev': ['Alt+ArrowUp'] } });
    const [next, prev, palette] = [vi.fn(), vi.fn(), vi.fn()];
    const offs = Object.entries({ 'nav.next': next, 'nav.prev': prev, 'palette.sessions': palette }).map(([id, run]) =>
      registerKeyCommand(id, { handler: { current: run }, opts: { current: {} } }),
    );
    try {
      await render(composer());
      // ∆ on US, and a dead key, which the next letter goes on with.
      for (const key of ['∆', 'Dead']) expect((await press(key, { code: 'KeyJ', altKey: true })).defaultPrevented, key).toBe(false);
      expect(next).not.toHaveBeenCalled();
      expect((await press('ArrowUp', { code: 'ArrowUp', altKey: true })).defaultPrevented).toBe(true);
      expect((await press('p', { code: 'KeyP', metaKey: true })).defaultPrevented).toBe(true);
      expect([prev, palette].map((run) => run.mock.calls.length)).toEqual([1, 1]);
      // A terminal's own box is as it was.
      let terminal!: HTMLElement;
      act(() => void (terminal = elsewhere('<textarea class="xterm-helper-textarea"></textarea>', 'textarea')));
      terminal.firstElementChild!.dispatchEvent(
        new KeyboardEvent('keydown', { key: '∆', code: 'KeyJ', altKey: true, bubbles: true, cancelable: true }),
      );
      expect(next).toHaveBeenCalledTimes(1);
      terminal.remove();
    } finally {
      for (const off of offs) off();
      window.removeEventListener('keydown', dispatchKey, true);
      setKeyPlatform(false);
      resetKeyboard();
    }
  });
});

describe('ChatComposer — pictures', () => {
  const thumbs = () => $$<HTMLImageElement>('.wd-chat-composer-pictures img').map((i) => i.getAttribute('src'));

  it('a pasted one is shown at once and sent once it is kept, with nothing of it in the text', async () => {
    const kept = deferred<string>();
    h.upload.mockReturnValue(kept.promise);
    await render(composer());
    await paste([picture()]);
    expect(thumbs()).toEqual(['blob:1']);
    expect(container.textContent).toContain('On its way');
    await press('Enter');
    expect(sent).not.toHaveBeenCalled();
    expect(alerts()[0]).toContain('still on its way');
    await act(async () => kept.resolve('a.png'));
    expect(alerts()).toEqual([]);
    await press('Enter');
    expect(sent).toHaveBeenCalledExactlyOnceWith({ text: '', pictures: [{ n: 1, url: 'blob:1', id: 'a.png' }] });
    expect(thumbs()).toEqual([]);
    // From here on the preview is the message's (use-chat.ts).
    expect(urls.revoked).toEqual([]);
    expect(h.discard).not.toHaveBeenCalled();
  });

  it('a paste that has text is text', async () => {
    await render(composer());
    await paste([picture()], 'some text');
    expect(thumbs()).toEqual([]);
    expect(h.upload).not.toHaveBeenCalled();
  });

  it('one taken out is forgotten, also when it was still on its way', async () => {
    const late = deferred<string>();
    h.upload.mockReturnValueOnce(Promise.resolve('a.png')).mockReturnValueOnce(late.promise);
    await render(composer());
    await paste([picture(), picture()]);
    await click(buttonNamed('Remove picture 2'));
    await click(buttonNamed('Remove picture 1'));
    expect(thumbs()).toEqual([]);
    expect(urls.revoked).toEqual(['blob:2', 'blob:1']);
    expect(h.discard.mock.calls).toEqual([['a.png']]);
    await act(async () => late.resolve('b.png'));
    expect(h.discard).toHaveBeenLastCalledWith('b.png');
    expect(thumbs()).toEqual([]);
    expect(document.activeElement).toBe(box());
  });

  it('one that couldn’t be kept says why, and holds the message until it is taken out', async () => {
    h.upload.mockRejectedValue(new Error('over 10 MB'));
    await render(composer());
    await type('look');
    await paste([picture()]);
    expect($('.wd-chat-composer-pictures')!.textContent).toContain('over 10 MB');
    await press('Enter');
    expect(sent).not.toHaveBeenCalled();
    expect(alerts()[0]).toContain("couldn't be kept");
    await click(buttonNamed('Remove picture 1'));
    await press('Enter');
    expect(sent).toHaveBeenCalledExactlyOnceWith({ text: 'look', pictures: [] });
  });

  it('at most as many as dirigent web takes', async () => {
    expect(MOST_PICTURES).toBe(MAX_PASTED_IMAGES);
    await render(composer());
    await paste(Array.from({ length: MOST_PICTURES - 1 }, picture));
    expect(alerts()).toEqual([]);
    await paste([picture(), picture()]);
    expect(thumbs()).toHaveLength(MOST_PICTURES);
    expect(alerts()[0]).toContain(`${MOST_PICTURES} pictures at most`);
    expect(h.upload).toHaveBeenCalledTimes(MOST_PICTURES);
    await click(buttonNamed('Remove picture 1'));
    expect(alerts()).toEqual([]);
  });

  it('kept while you were in another session, it is ready when you are back', async () => {
    const kept = deferred<string>();
    h.upload.mockReturnValue(kept.promise);
    await render(composer());
    await paste([picture()]);
    await render(composer({ session: sessionOf('s2') }));
    expect(thumbs()).toEqual([]);
    await act(async () => kept.resolve('a.png'));
    await render(composer());
    expect(thumbs()).toEqual(['blob:1']);
    await press('Enter');
    expect(sent).toHaveBeenCalledExactlyOnceWith({ text: '', pictures: [{ n: 1, url: 'blob:1', id: 'a.png' }] });
  });
});

describe('ChatComposer — `/` commands', () => {
  const options = () => $$('[role="option"]').map((o) => o.querySelector('.wd-chat-commands-name')!.textContent);
  const active = () => {
    const id = box().getAttribute('aria-activedescendant');
    return id ? document.getElementById(id)?.querySelector('.wd-chat-commands-name')?.textContent : null;
  };

  it('are suggested from the first `/`, with what they do and take, as text', async () => {
    await render(composer());
    expect($('[role="listbox"]')).toBeNull();
    await type('/');
    expect(options()).toEqual(['/compact', '/context', '/review']);
    expect(box().getAttribute('aria-controls')).toBe($('[role="listbox"]')!.id);
    const [compact, context] = $$('[role="option"]');
    expect(compact.textContent).toContain('[instructions]');
    expect(context.textContent).toContain('Show <b>context</b> usage');
    await type('/cont');
    expect(options()).toEqual(['/context']);
    await type('/cont x');
    expect($('[role="listbox"]')).toBeNull();
    expect(box().getAttribute('aria-activedescendant')).toBeNull();
  });

  it('↑ and ↓ move, Enter takes one, and only the next Enter sends it', async () => {
    await render(composer());
    await type('/');
    expect(active()).toBe('/compact');
    expect((await press('ArrowDown')).defaultPrevented).toBe(true);
    expect(active()).toBe('/context');
    await press('ArrowUp');
    await press('ArrowUp');
    expect(active()).toBe('/compact');
    await press('ArrowDown');
    await press('Enter');
    expect(box().value).toBe('/context ');
    expect($('[role="listbox"]')).toBeNull();
    expect(sent).not.toHaveBeenCalled();
    // The arrows are the text's again.
    expect((await press('ArrowDown')).defaultPrevented).toBe(false);
    await press('Enter');
    expect(sent).toHaveBeenCalledExactlyOnceWith({ text: '/context ', pictures: [] });
  });

  it('one typed in full is sent by the first Enter; Tab still takes it', async () => {
    await render(composer());
    await type('/context');
    expect(active()).toBe('/context');
    await press('Tab');
    expect(box().value).toBe('/context ');
    await type('');
    await type('/context');
    expect((await press('Enter')).defaultPrevented).toBe(true);
    expect(sent).toHaveBeenCalledExactlyOnceWith({ text: '/context', pictures: [] });
    expect(box().value).toBe('');
  });

  it('Tab takes one too, and a click; without a list Tab goes on as ever', async () => {
    await render(composer());
    await type('/rev');
    expect((await press('Tab')).defaultPrevented).toBe(true);
    expect(box().value).toBe('/review ');
    expect((await press('Tab')).defaultPrevented).toBe(false);
    await type('/');
    const option = $$('[role="option"]')[1];
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => void option.dispatchEvent(down));
    expect(down.defaultPrevented).toBe(true); // the box keeps the keyboard
    await click(option);
    expect(box().value).toBe('/context ');
  });

  it('with Shift neither key takes one: Enter is a new line there too, and Tab goes back', async () => {
    await render(composer());
    await type('/rev');
    for (const key of ['Enter', 'Tab']) expect((await press(key, { shiftKey: true })).defaultPrevented, key).toBe(false);
    expect([box().value, active(), sent.mock.calls]).toEqual(['/rev', '/review', []]);
  });

  it('the pointer picks one when it moves, not when the list opens or scrolls under it', async () => {
    await render(composer());
    await type('/');
    const last = $$('[role="option"]')[2];
    act(() => void last.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(active()).toBe('/compact');
    act(() => void last.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })));
    expect(active()).toBe('/review');
  });

  it('Esc closes them and stops nothing; they are back with the next `/`', async () => {
    await render(composer({ working: true }));
    await type('/c');
    await press('Escape');
    expect($('[role="listbox"]')).toBeNull();
    expect(stopped).not.toHaveBeenCalled();
    await type('/co');
    expect($('[role="listbox"]')).toBeNull();
    await press('Escape');
    expect(stopped).toHaveBeenCalledTimes(1);
    await type('');
    await type('/');
    expect(options()).toHaveLength(3);
  });

  it('are only there while you are in the box', async () => {
    await render(composer());
    await type('/');
    act(() => box().blur());
    expect($('[role="listbox"]')).toBeNull();
    act(() => box().focus());
    expect(options()).toHaveLength(3);
  });

  it('one that needs a terminal isn’t sent: it says so, with the switch and a way to send it all the same', async () => {
    await render(composer());
    await type('/login now');
    await press('Enter');
    expect(sent).not.toHaveBeenCalled();
    expect(alerts()[0]).toContain('/login');
    act(() => buttonNamed('Switch to Terminal').focus());
    await click(buttonNamed('Switch to Terminal'));
    expect(switched).toHaveBeenCalledExactlyOnceWith('terminal');
    expect(box().value).toBe('/login now');
    // The button is off while it is switched. Cancelled or refused, you are still somewhere.
    expect(document.activeElement).toBe(box());
    // Another text is another question.
    await type('/login');
    expect(alerts()).toEqual([]);
    await press('Enter');
    await click(buttonNamed('Send anyway'));
    expect(sent).toHaveBeenCalledExactlyOnceWith({ text: '/login', pictures: [] });
    expect(alerts()).toEqual([]);
  });

  it('another session’s agent doesn’t judge them: asleep, its own command is sent, and only a menu every agent has is not', async () => {
    await render(composer({ ownAbout: null }));
    await type('/our-own thing');
    await press('Enter');
    expect(sent).toHaveBeenCalledExactlyOnceWith({ text: '/our-own thing', pictures: [] });
    await type('/login');
    await press('Enter');
    expect(sent).toHaveBeenCalledTimes(1);
    expect(alerts()[0]).toContain('/login');
  });
});

// ---- The line over it ----

type Bar = ComponentProps<typeof ChatBar>;
const STATE: ChatState = {
  work: 'idle',
  conversation: 'c',
  live: null,
  asks: [],
  queued: 0,
  sent: [],
  model: 'claude-opus-5',
  mode: 'default',
};
const set = vi.fn<Bar['onSet']>();
beforeEach(() => {
  set.mockReset().mockResolvedValue(OK);
});
const bar = (state: Partial<ChatState> | null, over: Partial<Bar> = {}) =>
  createElement(ChatBar, {
    state: state && { ...STATE, ...state },
    runs: state && 'chat',
    heard: true,
    about: ABOUT,
    settingUp: false,
    closed: null,
    onStop: stopped,
    onStopped: () => {},
    onSet: set,
    ...over,
  });
const words = () => $('.wd-chat-bar-now')?.textContent;
const pick = (label: string) => $<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
const shownIn = (label: string) => pick(label).selectedOptions[0]?.textContent;
const choose = (label: string, value: string) =>
  act(async () => {
    pick(label).value = value;
    pick(label).dispatchEvent(new Event('change', { bubbles: true }));
  });
const ASK = { id: 'a', at: '2026-12-22T00:00:00Z' };

describe('ChatBar', () => {
  it('says what its agent does', async () => {
    for (const [state, said] of [
      [null, 'Asleep: starts with your next message'],
      [{ work: 'starting' }, 'Starting…'],
      [{ work: 'working' }, 'Working…'],
      [{ work: 'working', asks: [ASK] }, 'Waits for you'],
      [{ work: 'idle' }, 'Idle'],
      [{ work: 'working', queued: 1 }, 'Working… · 1 message waits'],
      [{ work: 'working', queued: 2 }, 'Working… · 2 messages wait'],
    ] satisfies Array<[Partial<ChatState> | null, string]>) {
      await render(bar(state));
      expect(words()).toBe(said);
      // In the cue's colour only what waits for you.
      expect(!!$('.wd-chat-bar-waits')).toBe(said === 'Waits for you');
    }
    // It has yet to be moved here: it isn't asleep, and a message wouldn't start it.
    await render(bar(null, { runs: 'terminal' }));
    expect(words()).toBe('Runs in its terminal');
    // Its setup script runs: a message doesn't start it either, its end does. Run again, it says nothing of an agent that runs.
    await render(bar(null, { settingUp: true }));
    expect(words()).toBe(SETTING_UP);
    await render(bar({ work: 'idle' }, { settingUp: true }));
    expect(words()).toBe('Idle');
  });

  it('does not say that it sleeps before that is known: loaded again, it may well be at work', async () => {
    await render(bar(null, { runs: 'chat', heard: false }));
    expect(words()).toBe('');
    await render(bar(null, { heard: false, settingUp: true }));
    expect(words()).toBe(SETTING_UP);
    // Shown before, and what it did then is known.
    await render(bar({ work: 'working' }, { heard: false }));
    expect(words()).toBe('Working…');
  });

  it('shows the model and the mode by their names, one that isn’t among them as itself', async () => {
    await render(bar({ mode: 'acceptEdits' }));
    expect(shownIn('Model')).toBe('Default (recommended)');
    expect(shownIn('Permission mode')).toBe('Accept edits');
    expect([...pick('Permission mode').options].map((o) => o.textContent)).toEqual(['Ask before edits', 'Accept edits', 'Plan']);
    await render(bar({ model: 'claude-old-1', mode: 'brandNew' }));
    expect(shownIn('Model')).toBe('claude-old-1');
    expect(shownIn('Permission mode')).toBe('brandNew');
  });

  it('while no agent runs neither can be set, and it says when it can', async () => {
    for (const state of [null, { work: 'starting' } as const]) {
      await render(bar(state));
      for (const label of ['Model', 'Permission mode']) {
        expect(pick(label).disabled).toBe(true);
        expect(pick(label).title).toBe(`${label}: can be set once its agent runs`);
      }
    }
    await render(bar({}));
    expect(pick('Model').disabled).toBe(false);
  });

  it('an archived one has nothing to say or to set', async () => {
    await render(bar(null, { closed: 'This session is archived' }));
    expect(container.textContent).toBe('');
    // One that is being switched while it runs keeps its line, with everything off.
    await render(bar({ work: 'working' }, { closed: 'Switching to Terminal…' }));
    expect(pick('Model').disabled).toBe(true);
    expect(buttonNamed('Stop').disabled).toBe(true);
  });

  it('what you pick is shown at once, and what its agent says after it counts', async () => {
    const answer = deferred<Told>();
    set.mockReturnValue(answer.promise);
    await render(bar({}));
    await choose('Model', 'sonnet');
    expect(set).toHaveBeenCalledExactlyOnceWith({ model: 'sonnet' });
    expect(shownIn('Model')).toBe('Sonnet');
    await act(async () => answer.resolve(OK));
    // Told that it went, not yet what it runs on: no way back for a moment.
    expect(shownIn('Model')).toBe('Sonnet');
    await render(bar({ model: 'claude-sonnet-5' }));
    expect(shownIn('Model')).toBe('Sonnet');
    // Set elsewhere since, to what it was before.
    await render(bar({ model: 'claude-opus-5' }));
    expect(shownIn('Model')).toBe('Default (recommended)');
  });

  it('refused, the one before is back, with the reason', async () => {
    const answer = deferred<Told>();
    set.mockReturnValue(answer.promise);
    await render(bar({}));
    await choose('Permission mode', 'plan');
    expect(set).toHaveBeenCalledExactlyOnceWith({ mode: 'plan' });
    expect(shownIn('Permission mode')).toBe('Plan');
    await act(async () => answer.resolve({ ok: false, error: 'not with this model' }));
    expect(shownIn('Permission mode')).toBe('Ask before edits');
    expect(alerts()).toEqual(['not with this model']);
    set.mockResolvedValue(OK);
    await choose('Permission mode', 'acceptEdits');
    expect(alerts()).toEqual([]);
  });

  it('two picked one after the other: what is shown is the last one that wasn’t refused, whichever answer comes first', async () => {
    const NO: Told = { ok: false, error: 'no' };
    for (const [label, first, second, before, afterFirst] of [
      ['Permission mode', 'plan', 'acceptEdits', 'Ask before edits', 'Plan'],
      ['Model', 'sonnet', 'claude-old-1', 'Default (recommended)', 'Sonnet'],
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
        await render(null);
        await render(bar({}, { about }));
        await choose(label, first);
        await choose(label, second);
        for (const n of order) await act(async () => answers[n].resolve(told[n]));
        expect([label, told, order, shownIn(label)]).toEqual([label, told, order, shown]);
      }
    }
  });

  it('Stop is there while a turn runs, says that it stops, and can be pressed again when that didn’t help', async () => {
    vi.useFakeTimers();
    await render(bar({}));
    expect($$('button')).toHaveLength(0);
    await render(bar({ work: 'working' }));
    expect(buttonNamed('Stop').title).toContain('Esc');
    await click(buttonNamed('Stop'));
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(buttonNamed('Stopping…').disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(STOP_AGAIN_MS));
    expect(buttonNamed('Stop').disabled).toBe(false);
    stopped.mockResolvedValue({ ok: false, error: 'it is being restarted' });
    await click(buttonNamed('Stop'));
    expect(buttonNamed('Stop').disabled).toBe(false);
    expect(alerts()).toEqual(['it is being restarted']);
    await render(bar({ work: 'idle' }));
    expect($$('button')).toHaveLength(0);
  });

  it('a turn that a waiting message starts right after it can be stopped at once', async () => {
    await render(bar({ work: 'working', queued: 2 }));
    await click(buttonNamed('Stop'));
    // Another one waits: the turn it stops still runs.
    await render(bar({ work: 'working', queued: 3 }));
    expect(buttonNamed('Stopping…').disabled).toBe(true);
    await render(bar({ work: 'working', queued: 2 }));
    expect(buttonNamed('Stop').disabled).toBe(false);
  });

  it('once Stop was heard the keyboard is in the message box, unless you went elsewhere or it was refused', async () => {
    let answer = deferred<{ status: number; body: unknown }>();
    const live = { state: { ...STATE, work: 'working' }, about: ABOUT };
    const page = { conversation: null, messages: [], before: null, after: null, reset: false, more: false, runs: 'chat', live };
    vi.stubGlobal('fetch', async (url: string) => {
      const { status, body } = url.endsWith('/chat/stop')
        ? await answer.promise
        : { status: 200, body: url.endsWith('/chat/ticket') ? { fallback: true } : page };
      return { ok: status < 300, status, json: async () => body };
    });
    const session = sessionOf('s2', { runsIn: 'chat' });
    const show = () => render(createElement(ChatView, { session, shown: true, switching: null, onSwitch: () => {} }));
    /** Stop, pressed. Being switched off takes the focus from it in a browser; in jsdom only an element that goes loses it. */
    const pressStop = async () => {
      act(() => buttonNamed('Stop').focus());
      await click(buttonNamed('Stop'));
      const gone = document.body.appendChild(document.createElement('input'));
      gone.focus();
      gone.remove();
      expect(document.activeElement).toBe(document.body);
    };
    const says = (status: number, body: unknown) =>
      act(async () => {
        answer.resolve({ status, body });
        answer = deferred();
      });

    await show();
    await pressStop();
    await says(409, { error: 'nothing runs' });
    expect(document.activeElement).not.toBe(box());
    await pressStop();
    await says(200, { ok: true });
    expect(document.activeElement).toBe(box());

    await render(null);
    await show();
    await pressStop();
    act(() => $('.wd-chat-list')!.focus());
    await says(200, { ok: true });
    expect(document.activeElement).toBe($('.wd-chat-list'));
  });
});

// ---- Terminal | Chat ----

describe('the switch between Terminal and Chat', () => {
  /** What the page shows: the form, and the switch as SessionDetail puts it. */
  const Page = ({ session }: { session: SessionSummary }) => {
    const { form, switching, error, switchTo, dismiss } = useRunsIn(session);
    const onSwitch = (to: RunsIn) => void switchTo(to);
    return createElement(
      'div',
      null,
      createElement('i', null, form),
      createElement(RunsInSwitch, { form, switching, error, onSwitch, onDismiss: dismiss }),
    );
  };
  const show = (over: Partial<SessionSummary> = {}, id = 's1') => render(createElement(Page, { session: sessionOf(id, over) }));
  const form = () => $('i')!.textContent;
  const now = () => $('[role="status"]')!.textContent;
  const done = (to: RunsIn) => ({ ok: true, wire: { in: to, how: 'restarted' } });
  const WORKING = { ok: false, working: true, error: 'its agent is working: switching to Chat now cuts that turn off' };

  const segments = () => [buttonNamed('Terminal'), buttonNamed('Chat')];
  /** It looks off. Not `disabled`: a browser takes the focus from such a button, and what asks or refuses then has none to give back. */
  const looksOff = () => segments().every((b) => b.classList.contains('wd-segmented-btn-muted') && !b.disabled);

  it('while it is on its way neither does anything and it says to where; then the page is in the new form at once, before its row says so', async () => {
    const answer = deferred<ReturnType<typeof done>>();
    h.switchRunsIn.mockReturnValue(answer.promise);
    await show();
    expect(segments().map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    expect(looksOff()).toBe(false);
    await click(buttonNamed('Terminal')); // it is there already
    expect(h.switchRunsIn).not.toHaveBeenCalled();
    buttonNamed('Chat').focus();
    await click(buttonNamed('Chat'));
    expect(h.switchRunsIn).toHaveBeenCalledExactlyOnceWith('s1', 'chat', false);
    expect(now()).toBe('Switching to Chat…');
    expect(looksOff()).toBe(true);
    expect(document.activeElement).toBe(buttonNamed('Chat'));
    for (const b of segments()) await click(b);
    expect(h.switchRunsIn).toHaveBeenCalledTimes(1);
    expect(form()).toBe('terminal');
    await act(async () => answer.resolve(done('chat')));
    expect([form(), now()]).toEqual(['chat', '']);
    await show({ runsIn: 'chat' });
    expect(form()).toBe('chat');
    // Switched back in another window: from here on its row counts.
    await show();
    expect(form()).toBe('terminal');
  });

  it('a row that was there before the answer isn’t overruled by it', async () => {
    const answer = deferred<ReturnType<typeof done>>();
    h.switchRunsIn.mockReturnValue(answer.promise);
    await show();
    await click(buttonNamed('Chat'));
    await show({ runsIn: 'chat' });
    await act(async () => answer.resolve(done('chat')));
    expect(form()).toBe('chat');
    await show();
    expect(form()).toBe('terminal');
  });

  it('while its agent works it asks first, in the server’s words as a sentence, and a yes forces it', async () => {
    h.switchRunsIn.mockResolvedValueOnce(WORKING).mockResolvedValueOnce(done('chat'));
    h.ask.mockResolvedValue(true);
    await show();
    await click(buttonNamed('Chat'));
    expect(h.ask.mock.calls[0][0]).toBe('Its agent is working: switching to Chat now cuts that turn off.');
    expect(h.switchRunsIn.mock.calls).toEqual([
      ['s1', 'chat', false],
      ['s1', 'chat', true],
    ]);
    expect(form()).toBe('chat');
  });

  it('a no leaves it as it is', async () => {
    h.switchRunsIn.mockResolvedValue(WORKING);
    h.ask.mockResolvedValue(false);
    await show();
    await click(buttonNamed('Chat'));
    expect(h.switchRunsIn).toHaveBeenCalledTimes(1);
    expect([form(), now(), alerts().length]).toEqual(['terminal', '', 0]);
    expect(buttonNamed('Chat').disabled).toBe(false);
    expect(looksOff()).toBe(false);
  });

  it('any other refusal is said at the switch, until you close it or try again', async () => {
    h.switchRunsIn.mockResolvedValue({ ok: false, working: false, error: 'its agent is open in another terminal' });
    await show();
    await click(buttonNamed('Chat'));
    expect(h.ask).not.toHaveBeenCalled();
    expect(form()).toBe('terminal');
    expect($('[role="alert"] p')!.textContent).toBe('its agent is open in another terminal');
    buttonNamed('Close').focus();
    await click(buttonNamed('Close'));
    expect($('[role="alert"]')).toBeNull();
    // The × is gone: back to the switch, on the form it is in.
    expect(document.activeElement).toBe(buttonNamed('Terminal'));
    await click(buttonNamed('Chat'));
    expect($('[role="alert"]')).not.toBeNull();
    h.switchRunsIn.mockReturnValue(new Promise(() => {}));
    await show({}, 's2'); // another session's switch says nothing of it
    expect($('[role="alert"]')).toBeNull();
    await show();
    await click(buttonNamed('Close'));
  });

  it('one on its way is still on its way when you come back to the session, and is not started twice', async () => {
    const answer = deferred<ReturnType<typeof done>>();
    h.switchRunsIn.mockReturnValue(answer.promise);
    await show();
    await click(buttonNamed('Chat'));
    await show({}, 's2');
    expect([now(), looksOff()]).toEqual(['', false]);
    await show();
    expect([now(), looksOff()]).toEqual(['Switching to Chat…', true]);
    await click(buttonNamed('Chat'));
    expect(h.switchRunsIn).toHaveBeenCalledTimes(1);
    await act(async () => answer.resolve(done('chat')));
    expect([form(), now()]).toEqual(['chat', '']);
    // What it was made is this session's only, though its own row doesn't say so yet.
    await show({}, 's2');
    expect(form()).toBe('terminal');
  });

  it('a session whose agent can’t Chat stays in its terminal, whatever is recorded', async () => {
    const agent = { id: 'other', name: 'Other', can: { read: true, hooks: false, live: false, answer: false, chat: false } };
    await show({ runsIn: 'chat', agent });
    expect(form()).toBe('terminal');
  });
});

describe('Allow, for one in Chat', () => {
  it('says that it answers, not that it presses a key in a terminal', async () => {
    const buttons = (over: Partial<SessionSummary>) =>
      render(createElement(AllowDenyButtons, { session: sessionOf('s1', over), answering: undefined, onAnswer: () => {} }));
    await buttons({});
    expect(buttonNamed('Allow').title).toContain('in its terminal');
    await buttons({ runsIn: 'chat' });
    expect(buttonNamed('Allow').title).not.toContain('terminal');
    expect(buttonNamed('Allow').title).toContain('only if it still asks');
  });
});
