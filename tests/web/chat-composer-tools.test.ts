// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatAbout, ChatQuery } from '../../src/core/chat/chat-live.js';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import type { Chat } from '../../src/web/src/hooks/use-chat.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ upload: vi.fn(), codeFiles: vi.fn(), marker: true }));
vi.mock('../../src/web/src/api/panes.js', () => ({ uploadPastedImage: h.upload, discardPastedImage: vi.fn() }));
vi.mock('../../src/web/src/api/client.js', async (original) => ({
  ...(await original<typeof import('../../src/web/src/api/client.js')>()),
  fetchCodeFiles: h.codeFiles,
}));
vi.mock('../../src/web/src/state/appearance.js', async (original) => ({
  ...(await original<typeof import('../../src/web/src/state/appearance.js')>()),
  dictationMarkerOn: () => h.marker,
}));

import { ChatComposer } from '../../src/web/src/components/Chat/ChatComposer.js';
import { SILENCE_MS } from '../../src/web/src/components/Terminal/DictationBox.js';
import { forgetSpoken } from '../../src/web/src/hooks/use-chat-dictation.js';
import { changeDraft, draftOf, EMPTY_DRAFT, keepDraft } from '../../src/web/src/state/chat.js';
import { DICTATED_MARKER } from '../../src/web/src/state/dictation.js';
import { DESTINATIONS } from '../../src/web/src/state/dictation-engine.js';
import { chatWith, FakeChat, inPage, pageWith, stateWith, type TestPage } from './chat-parts.js';
import { FakeRecognition } from './dictation-fake.js';

/** What the box's tools and keys bring into it. Typing, sending and `/` commands: chat-composer.test.ts. */

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  let made = 0;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${++made}`, revokeObjectURL: () => {} }));
  h.upload.mockReset().mockResolvedValue('kept.png');
  h.codeFiles.mockReset();
  h.marker = true;
  FakeRecognition.reset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  for (const id of ['s1', 's2']) {
    keepDraft(id, EMPTY_DRAFT);
    forgetSpoken(id);
  }
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ABOUT: ChatAbout = { models: [], modes: ['default', 'acceptEdits', 'plan'], commands: [{ name: 'compact' }] };
const sessionOf = (id: string, over: Partial<SessionSummary> = {}) =>
  ({ id, target: 'api', branch: 'feat/x', paths: ['/wt'], isGroup: false, ...over }) as SessionSummary;

const render = (el: ReactNode) => act(async () => root.render(el));
/** The box on a page, in the part of it that is the Chat. */
const show = async (chat: Partial<Chat> = {}, over: Partial<TestPage> = {}) => {
  const store = new FakeChat(chatWith({ about: ABOUT, ownAbout: ABOUT, ...chat }));
  const page = pageWith({ store, session: sessionOf('s1'), name: 'Claude Code', ...over });
  const draw = (now: Partial<TestPage> = {}) =>
    render(
      createElement('div', { className: 'wd-chat' }, inPage(createElement(ChatComposer, { key: page.session.id }), { ...page, ...now })),
    );
  await draw();
  return { store, page, draw, chat: () => store.view() };
};
const box = () => container.querySelector('textarea')!;
const $$ = <E extends Element = HTMLElement>(selector: string) => [...document.querySelectorAll<E>(selector)];
const buttonNamed = (name: string): HTMLButtonElement => {
  const found = $$<HTMLButtonElement>('button').find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
  if (!found) throw new Error(`no button "${name}" in: ${document.body.textContent}`);
  return found;
};
const click = (el: Element) => act(async () => (el as HTMLElement).click());
/** As a browser does it: the new value with the caret after it (`caret`: elsewhere), then its events. */
const type = (text: string, caret = text.length) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text);
    box().setSelectionRange(caret, caret);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
const press = async (key: string, over: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over });
  await act(async () => void box().dispatchEvent(e));
  return e;
};
const wait = (ms = 0) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const said = () => $$('.wd-chat-composer [role="alert"], .wd-chat-composer > .wd-chat-quiet').map((el) => el.textContent!.trim());

describe('`@` files', () => {
  const options = () => $$('[role="option"]').map((o) => o.title);
  const wire = (files: string[]) => ({ group: false, rootFiles: [], repos: [{ name: 'api', files, changed: [] }] });
  /** An agent that answers with those that contain what was typed. */
  const agentWith = (files: string[]) =>
    vi.fn(async (q: ChatQuery) => ({
      ok: true as const,
      answer: { files: files.filter((f) => q.ask === 'files' && f.includes(q.query)) },
    }));

  it('are what its agent suggests for what is typed; the one you take is written with a space after it', async () => {
    const ask = agentWith(['src/a.ts', 'src/b.ts']);
    await show({ ask: ask as unknown as Chat['ask'] });
    await type('see @');
    expect(ask).toHaveBeenLastCalledWith({ ask: 'files', query: '' });
    expect(options()).toEqual(['src/a.ts', 'src/b.ts']);
    await type('see @b');
    expect(options()).toEqual(['src/b.ts']);
    expect((await press('Enter')).defaultPrevented).toBe(true);
    expect([box().value, options()]).toEqual(['see @src/b.ts ', []]);
    expect(h.codeFiles).not.toHaveBeenCalled();
  });

  it('in the middle of a text only the name is replaced, and the caret is behind it', async () => {
    await show({ ask: agentWith(['src/a.ts']) as unknown as Chat['ask'] });
    await type('see @a and more', 6);
    await press('Tab');
    expect(box().value).toBe('see @src/a.ts and more');
    expect(box().selectionStart).toBe('see @src/a.ts '.length);
  });

  it('a folder goes on with what is in it, and there Enter sends; a name with spaces is quoted', async () => {
    const { chat } = await show({ ask: agentWith(['my docs\\', 'my docs/a b.md']) as unknown as Chat['ask'] });
    await type('@my');
    expect(options()).toEqual(['my docs/', 'my docs/a b.md']);
    await press('Tab');
    expect(box().value).toBe('@"my docs/');
    expect(options()).toEqual(['my docs/a b.md']);
    expect(box().getAttribute('aria-activedescendant')).toBeNull();
    await press('ArrowDown');
    await press('Enter');
    expect(box().value).toBe('@"my docs/a b.md" ');
    expect(chat().send).not.toHaveBeenCalled();
    await type('@"my docs/');
    await press('Enter');
    expect(chat().send).toHaveBeenCalledTimes(1);
  });

  it('while its agent sleeps they come from the session’s own files, folders too', async () => {
    h.codeFiles.mockResolvedValue(wire(['README.md', 'src/web/app.ts']));
    const ask = vi.fn();
    await show({ ask, state: null });
    await type('@');
    await wait();
    expect(options()).toEqual(['src/', 'README.md']);
    await type('@app');
    await wait();
    expect(options()).toEqual(['src/web/app.ts']);
    expect(ask).not.toHaveBeenCalled();
  });

  it('so they do when it refuses, and it isn’t asked again until the next `@`', async () => {
    h.codeFiles.mockResolvedValue(wire(['src/a.ts']));
    const ask = vi.fn(async () => ({ ok: false as const, error: 'an older host' }));
    await show({ ask });
    await type('@a');
    await wait();
    expect(options()).toEqual(['src/a.ts']);
    await type('@a.');
    await wait();
    expect(ask).toHaveBeenCalledTimes(1);
    await type('');
    await type('@');
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('so they do when it names none: just started, it has no list of its own yet; for the next letter it is asked again', async () => {
    h.codeFiles.mockResolvedValue(wire(['src/a.ts']));
    const ask = vi.fn(async () => ({ ok: true as const, answer: { files: [] as string[] } }));
    await show({ ask: ask as unknown as Chat['ask'] });
    await type('@');
    await wait();
    expect(options()).toEqual(['src/']);
    ask.mockResolvedValue({ ok: true, answer: { files: ['src/a.ts', 'src/again.ts'] } });
    await type('@a');
    await wait();
    expect(options()).toEqual(['src/a.ts', 'src/again.ts']);
  });

  it('one question at a time and then the newest, however fast you type; the last answer stands in meanwhile', async () => {
    const answers: Array<(files: string[]) => void> = [];
    const ask = vi.fn((_q: ChatQuery) => new Promise((done) => answers.push((files) => done({ ok: true, answer: { files } }))));
    await show({ ask: ask as unknown as Chat['ask'] });
    for (const text of ['@', '@p', '@pr', '@pro']) await type(text);
    expect(ask).toHaveBeenCalledTimes(1);
    await act(async () => answers[0](['probe.ts', 'queue.ts']));
    expect(ask.mock.calls.map(([q]) => q)).toEqual([
      { ask: 'files', query: '' },
      { ask: 'files', query: 'pro' },
    ]);
    expect(options()).toEqual(['probe.ts']);
    await act(async () => answers[1](['src/probe.ts', 'probe.ts']));
    expect(options()).toEqual(['src/probe.ts', 'probe.ts']);
  });

  it('can’t be listed: said for the `@` alone, which can as well be somebody’s name; what you write is sent as ever', async () => {
    h.codeFiles.mockRejectedValue(new Error('down'));
    const { chat } = await show({ state: null });
    await type('ask @');
    await wait();
    expect(container.textContent).toContain("The files can't be listed now.");
    await type('ask @anna');
    await wait();
    expect(container.textContent).not.toContain("can't be listed");
    await press('Enter');
    expect(chat().send).toHaveBeenCalledExactlyOnceWith({ text: 'ask @anna', pictures: [] });
  });

  it('the button writes the `@` where you are, and the box has the keyboard', async () => {
    await show({ ask: agentWith(['a.ts']) as unknown as Chat['ask'] });
    await type('look at');
    await click(buttonNamed('Name a file'));
    expect([box().value, options(), document.activeElement === box()]).toEqual(['look at @', ['a.ts'], true]);
    expect(buttonNamed('Name a file').getAttribute('aria-expanded')).toBe('true');
    // Pressed again it writes no second one.
    await click(buttonNamed('Name a file'));
    expect(box().value).toBe('look at @');
  });

  it('Esc closes them and stops no turn', async () => {
    const { chat } = await show({ ask: agentWith(['a.ts']) as unknown as Chat['ask'], state: stateWith({ work: 'working' }) });
    await type('@');
    await press('Escape');
    expect(options()).toEqual([]);
    expect(chat().stop).not.toHaveBeenCalled();
  });

  it('are no taller than the room over the box: above the Chat the first ones would not show', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return (this.getAttribute('role') === 'listbox' ? { top: 240, bottom: 498 } : { top: 274, bottom: 640 }) as DOMRect;
    });
    await show({ ask: agentWith(['a.ts']) as unknown as Chat['ask'] });
    await type('@');
    expect($$('[role="listbox"]')[0].style.getPropertyValue('--wd-chat-commands-room')).toBe('220px');
  });
});

describe('your last messages', () => {
  const items = [
    { key: '1', kind: 'you', text: 'first' },
    { key: '2', kind: 'text', text: 'an answer' },
    { key: '3', kind: 'you', text: 'second\nline' },
  ] as Chat['items'];

  it('↑ in an empty box brings the last, and the one before; ↓ goes back to the empty box', async () => {
    await show({ items });
    expect((await press('ArrowUp')).defaultPrevented).toBe(true);
    expect(box().value).toBe('second\nline');
    await press('ArrowUp');
    expect(box().value).toBe('first');
    await press('ArrowUp'); // there is none before it
    expect(box().value).toBe('first');
    await press('ArrowDown');
    expect(box().value).toBe('second\nline');
    await press('ArrowDown');
    expect(box().value).toBe('');
    expect((await press('ArrowDown')).defaultPrevented).toBe(false);
  });

  it('what you wrote, or changed of one, is never replaced: the arrows are the text’s', async () => {
    await show({ items });
    await type('mine');
    expect((await press('ArrowUp')).defaultPrevented).toBe(false);
    await type('');
    await press('ArrowUp');
    await type('second\nline!');
    expect((await press('ArrowUp')).defaultPrevented).toBe(false);
    expect(box().value).toBe('second\nline!');
  });

  it('with the caret moved into it the arrows move in it', async () => {
    await show({ items });
    await press('ArrowUp');
    box().setSelectionRange(2, 2);
    expect((await press('ArrowUp')).defaultPrevented).toBe(false);
    expect(box().value).toBe('second\nline');
  });

  it('↑ goes on over a command and a file’s name; changed, or typed by hand, they are suggested for as ever', async () => {
    const files = async () => ({ ok: true, answer: { files: ['src/a.ts'] } });
    const yours = ['first', 'see @src/a.ts', '/compact'].map((text, i) => ({ key: `${i}`, kind: 'you', text })) as Chat['items'];
    const { chat } = await show({ items: yours, ask: files as unknown as Chat['ask'] });
    const listed = () => $$('[role="option"]').length;
    const seen: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      await press('ArrowUp');
      await wait();
      seen.push([box().value, listed()]);
    }
    expect(seen).toEqual([
      ['/compact', 0],
      ['see @src/a.ts', 0],
      ['first', 0],
    ]);
    for (let i = 0; i < 2; i++) await press('ArrowDown');
    await type('/compac');
    expect(listed()).toBe(1);
    await type('/compact');
    expect(listed()).toBe(1);
    // The same words by hand, once those that were brought back are sent.
    await type('');
    await press('ArrowUp');
    await press('Enter');
    expect(chat().send).toHaveBeenCalledExactlyOnceWith({ text: '/compact', pictures: [] });
    await type('/compact');
    expect(listed()).toBe(1);
  });

  it('at the oldest one that is loaded the ones before are loaded', async () => {
    const { chat, store } = await show({ items, hasOlder: true });
    for (let i = 0; i < 3; i++) await press('ArrowUp');
    expect(chat().loadOlder).toHaveBeenCalledTimes(1);
    expect(box().value).toBe('first');
    store.say({ items: [{ key: '0', kind: 'you', text: 'the oldest' }, ...items] as Chat['items'], hasOlder: false });
    await press('ArrowUp');
    expect(box().value).toBe('the oldest');
  });

  it('one that still waits is taken back, not written a second time; taken meanwhile, it is a copy', async () => {
    const pending = [{ id: 'm1', text: 'and then this', at: 1, pictures: 0, as: 'waits' }] as unknown as Chat['pending'];
    const { chat, store } = await show({ items, pending });
    await press('ArrowUp');
    expect(chat().edit).toHaveBeenCalledExactlyOnceWith('m1');
    expect(box().value).toBe(''); // `edit` writes it, with its pictures
    vi.mocked(chat().edit).mockImplementation(async () => {
      store.say({ pending: pending.map((m) => ({ ...m, as: 'taken' as const })) });
      return { ok: false, error: 'it has it' };
    });
    await press('ArrowUp');
    expect(box().value).toBe('and then this');
  });

  it('one that couldn’t be taken back and still waits isn’t written a second time: why is said', async () => {
    const pending = [{ id: 'm1', text: 'and then this', at: 1, pictures: [], as: 'waits' }] as Chat['pending'];
    const { page } = await show({ items, pending, edit: vi.fn(async () => ({ ok: false as const, error: 'the host did not answer' })) });
    await press('ArrowUp');
    expect(box().value).toBe('');
    expect(page.say).toHaveBeenLastCalledWith('the host did not answer');
  });

  it('that copy is in your words too: the mark of a dictated one is for its agent', async () => {
    const pending = [{ id: 'm1', text: `${DICTATED_MARKER}and then this`, at: 1, pictures: [], as: 'waits' }] as Chat['pending'];
    const { chat, store } = await show({ pending });
    vi.mocked(chat().edit).mockImplementation(async () => {
      store.say({ pending: [] });
      return { ok: false, error: 'it has it' };
    });
    await press('ArrowUp');
    expect(box().value).toBe('and then this');
  });
});

describe('saved prompts', () => {
  const answers = (prompts: unknown[] | null) =>
    vi.stubGlobal('fetch', async () => ({ ok: prompts !== null, status: prompts ? 200 : 500, json: async () => ({ prompts }) }));
  const items = () => $$('[role="menuitem"]');

  it('the one you pick is written after what you wrote, for you to send', async () => {
    answers([
      { label: 'Add tests', prompt: 'Add tests for it.' },
      { label: 'Elsewhere', prompt: 'x', repos: ['web'] },
    ]);
    const { chat, page } = await show();
    await type('First this. ');
    await click(buttonNamed('Saved prompts'));
    expect(items().map((i) => i.textContent)).toEqual(['Add testsAdd tests for it.']);
    await click(items()[0]);
    expect(box().value).toBe('First this.\n\nAdd tests for it.');
    expect(items()).toEqual([]);
    expect(page.toBox).toHaveBeenCalled();
    expect(chat().send).not.toHaveBeenCalled();
  });

  it('none, or they can’t be read: says so until you go on', async () => {
    answers([]);
    await show();
    await click(buttonNamed('Saved prompts'));
    expect(said()[0]).toContain('No saved prompts for this repo');
    answers(null);
    await click(buttonNamed('Saved prompts'));
    expect(said()).toEqual(["Your saved prompts can't be read now."]);
    await type('on');
    expect(said()).toEqual([]);
  });
});

describe('dictation', () => {
  const hear = (text: string, final = true) => act(async () => FakeRecognition.last.hear(text, final));
  const dictate = () => click(buttonNamed('Dictate'));
  const listens = () => $$('button').some((b) => b.getAttribute('aria-label') === 'Stop listening');
  const hearing = () => document.querySelector('.wd-chat-hearing-words')?.textContent;
  beforeEach(() => vi.stubGlobal('webkitSpeechRecognition', FakeRecognition));

  it('what you say goes after what is written; what it is still hearing is shown apart, and kept when the mic goes off', async () => {
    await show();
    await type('About it:');
    await dictate();
    expect(hearing()).toBe('Starting…');
    act(() => FakeRecognition.last.onstart?.());
    expect(hearing()).toContain('Listening');
    await hear('make them wait', false);
    expect([box().value, hearing()]).toEqual(['About it:', 'make them wait']);
    await hear('make them wait longer');
    expect(box().value).toBe('About it: make them wait longer');
    await hear('and say so', false);
    expect((await press('Escape')).defaultPrevented).toBe(true);
    expect([box().value, listens(), hearing()]).toEqual(['About it: make them wait longer and say so', false, undefined]);
    expect(FakeRecognition.last.aborted).toBe(true);
  });

  it('“send it” sends, marked as dictated if the setting says so; “new line” starts one', async () => {
    const { chat } = await show();
    await dictate();
    await hear('fix the build new line');
    await hear('then lint send it');
    expect(chat().send).toHaveBeenLastCalledWith({ text: `${DICTATED_MARKER}fix the build\nthen lint`, pictures: [] });
    expect([box().value, listens()]).toEqual(['', false]);
    h.marker = false;
    await dictate();
    await hear('again send it');
    expect(chat().send).toHaveBeenLastCalledWith({ text: 'again', pictures: [] });
    // Typed, it is none.
    h.marker = true;
    await type('typed');
    await press('Enter');
    expect(chat().send).toHaveBeenLastCalledWith({ text: 'typed', pictures: [] });
  });

  it('Enter sends what it is still hearing too', async () => {
    const { chat } = await show();
    await dictate();
    await hear('half heard', false);
    await press('Enter');
    expect(chat().send).toHaveBeenCalledExactlyOnceWith({ text: `${DICTATED_MARKER}half heard`, pictures: [] });
    expect(box().value).toBe('');
  });

  it('a command you dictate a word of stays a command', async () => {
    const { chat } = await show();
    await type('/compact');
    await dictate();
    await hear('keep the plan send it');
    expect(chat().send).toHaveBeenCalledExactlyOnceWith({ text: '/compact keep the plan', pictures: [] });
  });

  it('“cancel” takes out what you said, never what you wrote, and it can be put back', async () => {
    await show();
    await type('Written.');
    await dictate();
    await hear('one');
    await hear('two cancel');
    expect([box().value, listens()]).toEqual(['Written.', false]);
    await click(buttonNamed('Put it back'));
    expect(box().value).toBe('Written. one two');
    expect(said()).toEqual([]);
  });

  it('a message that came back into the box meanwhile stays, whatever you cancel', async () => {
    await show();
    await dictate();
    await hear('one');
    await act(async () => changeDraft('s1', (d) => ({ ...d, text: `came back\n\n${d.text}` })));
    await hear('two cancel');
    expect(box().value).toBe('came back\n\none');
  });

  it('put back, what you said goes after what is in the box by then: a message that came back for it is not lost', async () => {
    await show();
    await type('Written.');
    await dictate();
    await hear('no wait cancel');
    await act(async () => changeDraft('s1', (d) => ({ ...d, text: `a long message I wrote\n\n${d.text}` })));
    await click(buttonNamed('Put it back'));
    expect(box().value).toBe('a long message I wrote\n\nWritten. no wait');
  });

  it('put back into the box as it was, it is as it was, with the line it ended in', async () => {
    await show();
    await dictate();
    await hear('one new line');
    await hear('cancel');
    expect(box().value).toBe('');
    await click(buttonNamed('Put it back'));
    expect(box().value).toBe('one\n');
  });

  it('cancelled, what you write by hand isn’t sent as dictated; put back it is, and what you said before stays so', async () => {
    const { chat } = await show();
    const goesAs = async (text: string) => {
      await press('Enter');
      expect(chat().send).toHaveBeenLastCalledWith({ text, pictures: [] });
    };
    await dictate();
    await hear('no wait cancel');
    await type('typed by hand');
    await goesAs('typed by hand');

    await type('Written.');
    await dictate();
    await hear('one cancel');
    await type('Written. And more.');
    await goesAs('Written. And more.');

    await dictate();
    await hear('no wait cancel');
    await click(buttonNamed('Put it back'));
    await goesAs(`${DICTATED_MARKER}no wait`);

    await dictate();
    await hear('said before');
    await press('Escape');
    await dictate();
    await hear('no wait cancel');
    await goesAs(`${DICTATED_MARKER}said before`);
  });

  it('typing turns it off, and so does another tab, a minute of silence and a session you leave; no word is lost', async () => {
    vi.useFakeTimers();
    const { draw } = await show();
    await dictate();
    await hear('one', false);
    await type('two');
    expect([box().value, listens()]).toEqual(['two one', false]);

    await dictate();
    await act(async () => vi.advanceTimersByTime(SILENCE_MS - 1));
    expect(listens()).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(listens()).toBe(false);
    expect(said()).toEqual(['Stopped listening after a minute of silence.']);

    await dictate();
    await hear('three', false);
    await draw({ shown: false });
    expect([box().value, listens()]).toEqual(['two one three', false]);
    await draw();
    await dictate();
    await hear('four', false);
    await render(null);
    expect(draftOf('s1').text).toBe('two one three four');
  });

  it('the page hidden turns it off, with what it was still hearing', async () => {
    await show();
    await dictate();
    await hear('one', false);
    const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const changes = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await changes();
    expect(listens()).toBe(true);
    seen.mockReturnValue('hidden');
    await changes();
    expect([box().value, listens(), FakeRecognition.last.aborted]).toEqual(['one', false, true]);
  });

  it('says who recognizes your speech while it listens, and the first time all of what that means', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36');
    await show();
    const where = () => document.querySelector('.wd-chat-hearing > .wd-chat-quiet')?.textContent;
    await dictate();
    expect(where()).toBe(DESTINATIONS.google.notice);
    await press('Escape');
    expect(where()).toBeUndefined();
    await dictate();
    expect(where()).toBe(DESTINATIONS.google.label);
  });

  it('its key works from anywhere on the page, not in a dialog', async () => {
    await show();
    const key = () =>
      act(
        async () =>
          void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: "'", code: 'Quote', ctrlKey: true, bubbles: true })),
      );
    await key();
    expect(listens()).toBe(true);
    await key();
    expect(listens()).toBe(false);
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('role', 'dialog');
    await key();
    expect(listens()).toBe(false);
    dialog.remove();
  });

  it('where it can’t be done it says why, and what you wrote is as it was', async () => {
    await show();
    await type('mine');
    await dictate();
    await act(async () => FakeRecognition.last.fail('not-allowed'));
    expect(listens()).toBe(false);
    expect(said()[0]).toContain('not allowed for this page');
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    act(() => root.unmount());
    root = createRoot(container);
    await show();
    await dictate();
    expect(said()[0]).toContain("can't turn speech into text");
    expect(box().value).toBe('mine');
  });
});

describe('Shift+Tab', () => {
  const next = () => press('Tab', { shiftKey: true });
  const status = () => container.querySelector('.wd-visually-hidden[role="status"]')!.textContent;

  it('is the next permission mode, also from the one that is on its way', async () => {
    const { chat, store } = await show({ state: stateWith({ mode: 'default' }) });
    expect((await next()).defaultPrevented).toBe(true);
    await next();
    expect(vi.mocked(chat().set).mock.calls).toEqual([[{ mode: 'acceptEdits' }], [{ mode: 'plan' }]]);
    expect(status()).toContain('Permission mode: ');
    store.say({ state: stateWith({ mode: 'plan' }) });
    await next();
    expect(chat().set).toHaveBeenLastCalledWith({ mode: 'default' });
  });

  it('is the one after the mode it is in, also when that came back another way than by this key', async () => {
    const { chat, store } = await show({ state: stateWith({ mode: 'default' }) });
    await next();
    for (const mode of ['acceptEdits', 'default']) store.say({ state: stateWith({ mode }) });
    await next();
    expect(vi.mocked(chat().set).mock.calls).toEqual([[{ mode: 'acceptEdits' }], [{ mode: 'acceptEdits' }]]);
    // Its agent ended before it said so, and runs again in the mode it had.
    store.say({ state: null });
    store.say({ state: stateWith({ mode: 'default' }) });
    await next();
    expect(chat().set).toHaveBeenLastCalledWith({ mode: 'acceptEdits' });
  });

  it('refused, it says why, and the next one is from the mode it is in', async () => {
    const { chat, page } = await show({ state: stateWith({ mode: 'default' }) });
    vi.mocked(chat().set).mockResolvedValueOnce({ ok: false, error: 'not now' });
    await next();
    expect(page.say).toHaveBeenLastCalledWith('not now');
    await next();
    expect(chat().set).toHaveBeenLastCalledWith({ mode: 'acceptEdits' });
  });

  it('asleep it has none to set, and says so', async () => {
    const { chat } = await show({ state: null });
    await next();
    expect(chat().set).not.toHaveBeenCalled();
    expect(said()).toEqual(['Its permission mode can be set once its agent runs.']);
  });
});

describe('files dropped on it', () => {
  const picture = new File(['x'], 'x.png', { type: 'image/png' });
  const other = new File(['x'], 'x.txt', { type: 'text/plain' });
  const drag = async (kind: 'dragover' | 'drop', files: File[], on: Element = container.querySelector('.wd-chat')!) => {
    const e = new Event(kind, { bubbles: true, cancelable: true });
    Object.assign(e, { dataTransfer: { types: files.length ? ['Files'] : ['text/plain'], files } });
    await act(async () => void on.dispatchEvent(e));
    return e.defaultPrevented;
  };
  const thumbs = () => $$('.wd-chat-composer-pictures img').length;
  const offered = () => document.querySelector('.wd-chat-composer-drop') !== null;

  it('anywhere on the Chat: a picture is attached, and the box says where it goes', async () => {
    const { page } = await show();
    expect(await drag('dragover', [picture])).toBe(true);
    expect(offered()).toBe(true);
    expect(await drag('drop', [picture, other])).toBe(true);
    expect([thumbs(), offered()]).toEqual([1, false]);
    expect(said()[0]).toContain('Only pictures can be attached');
    expect(document.activeElement).toBe(box());
    await click($$('.wd-chat-composer-pictures img')[0].closest('button')!);
    expect(page.showPicture).toHaveBeenCalledTimes(1);
  });

  it('beside it, or while nothing can be written, it isn’t taken, nor is it the browser’s: that would leave the page', async () => {
    const { draw } = await show();
    expect(await drag('dragover', [picture], document.body)).toBe(true);
    expect(offered()).toBe(false);
    expect(await drag('drop', [picture], document.body)).toBe(true);
    await draw({ closed: 'Switching to Terminal…' });
    expect(await drag('drop', [picture])).toBe(true);
    expect(thumbs()).toBe(0);
    // Under another tab it is that tab's.
    await draw({ shown: false });
    expect(await drag('drop', [picture])).toBe(false);
  });

  it('dragged text is the text box’s own', async () => {
    await show();
    expect([await drag('dragover', []), await drag('drop', []), offered()]).toEqual([false, false, false]);
  });
});

describe('what floats in the window’s corner', () => {
  it('is told what the box has, as long as it is the one you see', async () => {
    const { draw } = await show();
    expect(document.body.dataset.chatBox).toBe('');
    await act(async () => changeDraft('s1', (d) => ({ ...d, pictures: [{ n: 1, url: 'blob:x', id: 'x.png' }] })));
    expect(document.body.dataset.chatBox).toBe('pictures');
    await draw({ shown: false });
    expect(document.body.dataset.chatBox).toBeUndefined();
  });
});
