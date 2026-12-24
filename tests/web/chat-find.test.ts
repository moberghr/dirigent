// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { chatItems, type ChatItem, type ChatMessage, type ChatRecord } from '../../src/core/chat/chat-view.js';
import { ChatFind } from '../../src/web/src/components/Chat/ChatFind.js';
import { ChatMessages } from '../../src/web/src/components/Chat/ChatMessages.js';
import { chatWith, inPage, pageWith, stateWith, type TestPage } from './chat-parts.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let page: TestPage;
beforeEach(() => {
  vi.useFakeTimers();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  page = pageWith();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const $ = <E extends Element = HTMLElement>(selector: string) => container.querySelector<E>(selector);
const lines = () =>
  [...container.querySelectorAll('.wd-chat-item')].map((i) => i.querySelector('.wd-chat-fold')?.textContent ?? i.textContent!);
const said = () => $('[role="status"]')!.textContent;
const wentTo = () => page.toItem.mock.calls.map(([key]) => key);

const text = (words: string): ChatRecord => ({ kind: 'text', text: words });
/** A call that is done. */
const ran = (command: string): ChatRecord[] => [
  { kind: 'tool', id: command, name: 'Bash', input: { command } },
  { kind: 'tool-result', toolId: command, text: 'ok', isError: false },
];
/** Each record a message of its own, the first of them at `from`. */
const itemsOf = (records: ChatRecord[], from = 100): ChatItem[] =>
  chatItems(records.map((r, i): ChatMessage => ({ at: from + i, records: [r] })));

/** The conversation as ChatView has it around the find, and this looked for in it. */
const find = (words: string, records: ChatRecord[]) => {
  page.store.is(chatWith({ items: itemsOf(records), state: stateWith({ work: 'working' }) }));
  const list = createElement('div', { className: 'wd-chat-list' }, createElement(ChatMessages));
  act(() => root.render(inPage(createElement('div', { className: 'wd-chat' }, createElement(ChatFind, { onClose: vi.fn() }), list), page)));
  look(words);
};
const settled = () => act(() => void vi.advanceTimersByTime(500));
const look = (words: string) => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($('input'), words);
    $('input')!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  settled();
};
const enter = (shiftKey = false) => {
  act(() => void $('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey, bubbles: true })));
  settled();
};
const comes = (records: ChatRecord[], from?: number) => {
  page.store.say({ items: itemsOf(records, from) });
  settled();
};

describe('ChatFind — the place you are at', () => {
  const three = [text('one probe'), text('two probe'), text('three probe')];

  it('stays the one you went to as more of them come: only how many there are changes', () => {
    find('probe', three);
    enter();
    expect([said(), wentTo().at(-1)]).toEqual(['2 of 3', '101:0']);
    page.toItem.mockClear();
    comes([...three, text('four probe')]);
    expect([said(), wentTo()]).toEqual(['2 of 4', []]);
    // On from there, not from the newest.
    enter();
    expect([said(), wentTo()]).toEqual(['1 of 4', ['100:0']]);
    enter(true);
    enter(true);
    expect([said(), wentTo().at(-1)]).toEqual(['3 of 4', '102:0']);
  });

  it('nor does the newest one move on by itself; other words begin at the newest again', () => {
    find('probe', three);
    page.toItem.mockClear();
    comes([...three, text('four probe')]);
    expect([said(), wentTo()]).toEqual(['3 of 4', []]);
    look('prob');
    expect([said(), wentTo()]).toEqual(['4 of 4', ['103:0']]);
  });

  it('round at both ends', () => {
    find('probe', three);
    enter(true);
    expect(said()).toBe('1 of 3');
    enter();
    expect(said()).toBe('3 of 3');
  });

  it('nothing that comes takes you there by itself: not the first there is, nor another once yours is gone', () => {
    find('probe', [text('none of it')]);
    expect(said()).toBe('Not found');
    enter();
    comes(three);
    expect([said(), wentTo()]).toEqual(['3 found', []]);
    enter();
    expect([said(), wentTo()]).toEqual(['3 of 3', ['102:0']]);
    page.toItem.mockClear();
    comes(three.slice(0, 2));
    expect([said(), wentTo()]).toEqual(['2 found', []]);
    enter(true);
    expect([said(), wentTo()]).toEqual(['1 of 2', ['100:0']]);
  });

  it('Enter goes back to the only one there is, wherever you have scrolled since', () => {
    find('two', three);
    page.toItem.mockClear();
    enter();
    expect([said(), wentTo()]).toEqual(['1 of 1', ['101:0']]);
  });
});

describe('ChatFind — what it went to can be seen', () => {
  it('in an answer higher than the window, the list goes on to the words; not for what comes later', () => {
    const list = () => $('.wd-chat-list')!;
    let top = 0;
    /** Where the word stands in the content: the window shows 400 px of it. */
    let at = 1000;
    const place = (from: number, height: number) => ({ top: from, bottom: from + height }) as DOMRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => place(0, 400));
    Object.assign(Range.prototype, { getBoundingClientRect: () => place(at - top, 20) });
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(() => top);
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, to: number) {
      if (this === list()) top = to;
    });
    page.toItem.mockImplementation((_key, on) => (on?.(), true));
    find('probe', [text(`the probe\n\n${'more of it\n\n'.repeat(40)}`)]);
    expect(top).toBe(1000 + 10 - 200);
    // It is in view: nothing moves for it.
    at = 900;
    look('prob');
    expect(top).toBe(810);
    at = 5000;
    comes([text(`the probe\n\n${'more of it\n\n'.repeat(40)}`), text('and more')]);
    expect(top).toBe(810);
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  });

  it('a call it went to stays a line of its own as its agent goes on', () => {
    const first = [...ran('npm run lint'), ...ran('npm test')];
    find('npm test', first);
    expect(lines()).toEqual(['Ran npm run lint done', 'Ran npm test done']);
    comes([...first, ...ran('git status'), ...ran('git diff')]);
    expect(lines()).toEqual(['Ran npm run lint done', 'Ran npm test done', 'Ran git status done', 'Ran git diff done']);
    expect(said()).toBe('1 of 1');
  });

  it('one in a line with others: that unfolds, and stays so as older calls join it', () => {
    const calls = [...ran('npm run lint'), ...ran('npm test'), text('done')];
    find('npm test', calls);
    const run = $('.wd-chat-run .wd-chat-fold')!;
    expect(run.getAttribute('aria-expanded')).toBe('true');
    comes([...ran('git status'), ...calls], 98);
    expect($('.wd-chat-run .wd-chat-fold')).toBe(run);
    expect(run.getAttribute('aria-expanded')).toBe('true');
    expect($('.wd-chat-run [data-key="102:0"]')!.textContent).toContain('npm test');
  });
});
