// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatAsk as Ask, ChatForm } from '../../src/core/chat/chat-live.js';
import { ChatAsk } from '../../src/web/src/components/Chat/ChatAsk.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What an agent asks (components/Chat/ChatAsk.tsx): what it says before you answer, and which click is an answer. The rest: chat-view.test.ts. */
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
});
const $ = <E extends Element = HTMLElement>(selector: string) => container.querySelector<E>(selector);
const button = (words: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === words)!;

const ask = (over: Partial<Ask>) => {
  const onAnswer = vi.fn(async () => ({ ok: true }) as const);
  const it: Ask = { id: 'a', at: '2026-12-01T10:00:00Z', ...over };
  act(() => root.render(createElement(ChatAsk, { ask: it, onAnswer })));
  return onAnswer;
};
/** As a browser counts them: 2 for the second of a double click, 0 for a key. True: the browser goes on with it (it sends the form, follows the link). */
const nthClick = async (el: Element, detail: number): Promise<boolean> => {
  let goesOn = true;
  await act(async () => {
    goesOn = el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));
  });
  return goesOn;
};

describe('ChatAsk — which tool, and why it asks', () => {
  const titleOf = (tool: string, more: Partial<Ask> = {}) => {
    ask({ request: { tool, detail: '' }, input: {}, ...more });
    return $('.wd-chat-ask-title')!;
  };

  it('a tool of an MCP server by its name and the server’s, its whole id where you point at it', () => {
    expect(titleOf('mcp__linear__create_issue').textContent).toContain('Allow create_issue of the MCP server linear?');
    expect($('.wd-chat-ask-title [title]')!.title).toBe('mcp__linear__create_issue');
    expect(titleOf('Bash').textContent).toContain('Allow Bash?');
    // Both are the server's own words.
    expect(titleOf('mcp__a\u202eb__c\u202ed').textContent).toContain('Allow c<U+202E>d of the MCP server a<U+202E>b?');
  });

  it('why it asks, where it says so: announced with the rest, as text; nothing there without', () => {
    const why = 'src/a.ts is a **sensitive** <b>file</b>\u202e';
    expect(titleOf('Edit', { why }).querySelector('.wd-chat-ask-why')!.textContent).toBe('src/a.ts is a **sensitive** <b>file</b><U+202E>');
    expect(titleOf('Edit').getAttribute('role')).toBe('alert');
    expect($('.wd-chat-ask-why')).toBeNull();
    expect(titleOf('ExitPlanMode', { why: 'It is on your list' }).textContent).toBe('Go ahead with this plan?It is on your list');
  });
});

it('a question, its options and what they are about are shown with what you wouldn’t see in them written out', () => {
  const options = [{ label: 'Keep\u202eit', description: 'as\u200bis' }, { label: 'Drop' }];
  ask({ questions: [{ question: 'Keep\u2067 or drop?', multiSelect: false, options }] });
  expect($('legend')!.textContent).toBe('Keep<U+2067> or drop?');
  expect([...container.querySelectorAll('.wd-chat-option')].map((o) => o.textContent)).toEqual(['Keep<U+202E>itas<U+200B>is', 'Drop']);
});

describe('ChatAsk — the second click of a double click', () => {
  // The next form of a server stands where this one was, and this one can be sent as it is.
  const form: ChatForm = { server: 'tracker', message: 'Drop it?', fields: [{ key: 'sure', label: 'Sure', is: 'yes-no', first: true }] };
  const link: ChatForm = { server: 'tracker', message: 'Sign in', url: 'https://example.com/' };

  it.each([
    ['Send', form, { form: { sure: true } }],
    ['Decline', form, { decline: true }],
    ['Done there', link, { form: {} }],
    ['Decline', link, { decline: true }],
  ] as const)('%s doesn’t answer a form you haven’t read; a click of its own and a key do', async (words, shown, answer) => {
    for (const detail of [0, 1]) {
      const onAnswer = ask({ form: shown });
      await nthClick(button(words), 2);
      expect(onAnswer).not.toHaveBeenCalled();
      await nthClick(button(words), detail);
      expect(onAnswer.mock.calls).toEqual([[{ askId: 'a', ...answer }]]);
      act(() => root.render(null));
    }
  });

  it('nor does it open a page', async () => {
    ask({ form: link });
    expect(await nthClick($('a')!, 1)).toBe(true);
    expect(await nthClick($('a')!, 2)).toBe(false);
  });
});
