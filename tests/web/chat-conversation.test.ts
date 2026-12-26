// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { TerminalPathWire } from '../../src/core/api-types.js';
import type { ChatAsk as Ask, ChatTask } from '../../src/core/chat/chat-live.js';
import { chatItems, type ChatItem, type ChatMessage, type ChatRecord } from '../../src/core/chat/chat-view.js';
import { ChatAsk } from '../../src/web/src/components/Chat/ChatAsk.js';
import { ChatFind } from '../../src/web/src/components/Chat/ChatFind.js';
import { ChatItems, ChatMessages } from '../../src/web/src/components/Chat/ChatMessages.js';
import type { Chat } from '../../src/web/src/hooks/use-chat.js';
import { GATHER_MS } from '../../src/web/src/state/chat-files.js';
import { itemsWith } from '../../src/web/src/state/chat-items.js';
import { DICTATED_MARKER } from '../../src/web/src/state/dictation.js';
import { CODE_SEARCH_EVENT } from '../../src/web/src/state/terminal-links.js';
import { chatWith, FakeChat, inPage, pageWith, stateWith, type TestPage } from './chat-parts.js';

/** The conversation as you see it and what you can press in it (ChatMessages, ChatTool, ChatText, ChatFile, ChatFind, a plan's prompt). */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
/** What was asked of dirigent web, and what it says: which files are there, and what it refuses. */
const web = { asked: [] as Array<[path: string, body: unknown]>, there: {} as Record<string, Partial<TerminalPathWire>>, refuses: '' };
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  Object.assign(web, { asked: [], there: {}, refuses: '' });
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { paths?: string[]; view?: string };
    web.asked.push([path.replace('/api/sessions/s1/', ''), body]);
    const results = body.paths?.map((raw) => ({ raw, path: null, kind: 'missing', opens: null, ...web.there[raw] }));
    const no = !results && web.refuses.split(' ').some((r) => r && (path.endsWith(r) || body.view === r));
    return new Response(JSON.stringify(no ? { error: `no ${body.view ?? path.split('/').at(-1)}` } : { results, ok: true }), {
      status: no ? 404 : 200,
    });
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const $ = <E extends Element = HTMLElement>(selector: string) => container.querySelector<E>(selector);
const $$ = <E extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<E>(selector)];
/** By its accessible name, as a person or a screen reader has it. */
const button = (name: string, nth = 0) => {
  const found = $$('button').filter((b) => (b.getAttribute('aria-label') ?? b.textContent!).includes(name));
  if (!found[nth]) throw new Error(`no button "${name}" in: ${container.innerHTML}`);
  return found[nth];
};
const click = (el: Element, how: MouseEventInit = {}) =>
  act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...how })));
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
/** Until dirigent web said which files are there. */
const filesKnown = () => wait(GATHER_MS + 30);

let id = 0;
const you = (text: string): ChatRecord => ({ kind: 'you', text });
const text = (words: string): ChatRecord => ({ kind: 'text', text: words });
const call = (name: string, input: unknown, over: Partial<Extract<ChatRecord, { kind: 'tool-result' }>> | null = {}): ChatRecord[] => {
  const toolId = `t${id++}`;
  const result: ChatRecord = { kind: 'tool-result', toolId, text: 'ok', isError: false, ...over };
  return [{ kind: 'tool', id: toolId, name, input }, ...(over ? [result] : [])];
};
const itemsOf = (...records: ChatRecord[]): ChatItem[] => chatItems(records.map((r, at): ChatMessage => ({ at, records: [r] })));

/** The conversation, on a page of its own. */
function show(chat: Partial<Chat>, over: Partial<TestPage> = {}, beside?: ReactNode) {
  const store = new FakeChat(chatWith(chat));
  const page = pageWith({ store, ...over });
  const draw = () =>
    act(() => root.render(inPage(createElement('div', { className: 'wd-chat' }, createElement(ChatMessages), beside), page)));
  draw();
  return { store, page, draw };
}
/** Its lines, as they are read. */
const lines = () =>
  $$('.wd-chat-messages > .wd-chat-item').map((i) => i.querySelector('.wd-chat-fold')?.textContent ?? i.textContent!.trim());

describe('a run of calls', () => {
  const read = (file: string) => call('Read', { file_path: `/work/api/src/${file}` });

  it('is one line that says what they did; open, each is there with its own', async () => {
    show({ items: itemsOf(...read('a.ts'), ...read('b.ts'), ...call('Grep', { pattern: 'deliver' }), text('So')) });
    expect(lines()).toEqual(['Read 2 files, searched for deliver', 'So']);
    expect(container.innerHTML).not.toContain('a.ts');
    await click(button('Read 2 files'));
    expect($$('.wd-chat-run [data-key] .wd-chat-fold').map((b) => b.textContent)).toEqual([
      'Read src/a.ts',
      'Read src/b.ts',
      'Searched for deliver done',
    ]);
    await click(button('Read src/b.ts'));
    expect($('.wd-chat-run .wd-chat-pre')!.textContent).toBe('ok');
  });

  it('leaves out what failed, what you refused and what waits for you: those are seen', () => {
    show(
      {
        items: itemsOf(
          ...read('a.ts'),
          ...read('b.ts'),
          ...call('Bash', { command: 'npm test' }, { isError: true }),
          ...call('Bash', { command: 'git push' }, { isError: true, denied: true }),
          ...call('Bash', { command: 'npm ci' }, null),
        ),
        state: stateWith({ work: 'working' }),
      },
      { asks: [{ id: 'a', at: '', toolId: `t${id - 1}` }] },
    );
    expect(lines()).toEqual(['Read 2 files', 'Ran npm test failed', 'Run git push denied', 'Run npm ci waits for you']);
    expect($$('.wd-chat-tool-failed, .wd-chat-tool-denied, .wd-chat-tool-waiting')).toHaveLength(3);
  });

  it('a call you opened, or came to with the keyboard, isn’t taken into one while you read it', async () => {
    const [a, b, c] = [read('a.ts'), read('b.ts'), read('c.ts')];
    const { store } = show({ items: itemsOf(...a) });
    await click(button('Read src/a.ts'));
    store.say({ items: itemsOf(...a, ...b) });
    act(() => button('Read src/b.ts').focus());
    const focused = document.activeElement;
    store.say({ items: itemsOf(...a, ...b, ...c, text('So')) });
    expect(lines()).toEqual(['Read src/a.ts', 'Read src/b.ts', 'Read src/c.ts', 'So']);
    expect($('.wd-chat-fold-body')).not.toBeNull();
    expect(document.activeElement).toBe(focused);
  });

  it('one that is open stays open as more calls come to it', async () => {
    const [a, b, c] = [read('a.ts'), read('b.ts'), read('c.ts')];
    const { store } = show({ items: itemsOf(...a, ...b, text('So')) });
    await click(button('Read 2 files'));
    store.say({ items: itemsOf(...a, ...b, ...c, text('So')) });
    expect($$('.wd-chat-run [data-key]')).toHaveLength(3);
  });

  it('isn’t read out: its calls were as they came', () => {
    const { store } = show({ items: [], loaded: true });
    store.say({ items: itemsOf(...read('a.ts')) });
    expect($('.wd-chat-item')!.getAttribute('aria-live')).toBeNull();
    store.say({ items: itemsOf(...read('a.ts'), ...read('b.ts'), text('So')) });
    expect($$('.wd-chat-item').map((i) => i.getAttribute('aria-live'))).toEqual(['off', null]);
  });
});

describe('a call’s line', () => {
  it('says how many lines it changes, and leads to them', async () => {
    show({ items: itemsOf(...call('Edit', { file_path: '/work/api/src/a.ts', old_string: 'one\ntwo', new_string: 'one\n2\n3' })) });
    expect($('.wd-chat-changed')!.textContent).toBe('+2−1');
    await click(button('Edited src/a.ts'));
    expect($$('.wd-chat-fold-body a').map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['See all changes in the Diff tab', '#/s/s1/diff'],
    ]);
    // In the colours of its language, and what it says is what it was given.
    expect($('.wd-chat-line-added')!.textContent).toBe('+ 2\n+ 3');
    expect($('.wd-chat-line-added .hljs-number')).not.toBeNull();
  });

  it('of one that runs on beside the turn, how that stands, said once; and how it ended', async () => {
    const [tool, result] = call('Bash', { command: 'npm run dev' }, { text: 'Command running in background', background: true });
    const toolId = (tool as { id: string }).id;
    const task = {
      id: 'b1',
      toolId,
      kind: 'shell',
      name: 'npm run dev',
      is: 'running',
      background: true,
      startedAt: '2026-12-24T10:00:00Z',
    };
    const { store } = show({ items: itemsOf(tool, result), state: stateWith({ tasks: [task as ChatTask] }) });
    expect($('.wd-chat-call-task')!.textContent).toContain('in the background');
    expect($('.wd-chat-tool-background')!.getAttribute('aria-hidden')).toBe('true');
    const ended: ChatRecord = { kind: 'notice', text: 'Ended', ended: { toolId, is: 'failed' } };
    store.say({ items: itemsOf(tool, result, ended), state: stateWith() });
    expect(lines()[0]).toBe('Ran npm run dev failed');
  });

  it('of one that was cut off with its agent, that it was stopped: nothing runs it any more, and nothing says so there', async () => {
    const items = itemsOf(...call('Bash', { command: 'npm run dev' }, { text: 'Command running in background', background: true }));
    const { store } = show({ items, state: null, runs: null, heard: false });
    const dot = () => $('.wd-chat-tool-dot');
    // Not known yet; or it was moved to a terminal, whose agent may have it.
    expect([lines()[0], !!dot()]).toEqual(['Running npm run dev in the background', true]);
    await click(button('npm run dev'));
    store.say({ heard: true, runs: 'terminal' });
    expect(lines()[0]).toBe('Running npm run dev in the background');
    // Asleep, or another agent in its place.
    store.say({ runs: null });
    expect([lines()[0], dot()]).toEqual(['Ran npm run dev stopped', null]);
    store.say({ state: stateWith(), runs: 'chat' });
    expect([lines()[0], dot()]).toEqual(['Ran npm run dev stopped', null]);
    // What you opened stays open.
    expect($('.wd-chat-fold-body')).not.toBeNull();
    // An archived session's agent isn't heard, and nothing runs there.
    act(() => root.render(null));
    show({ items, state: null, runs: null, heard: false }, { archived: true });
    expect(lines()[0]).toBe('Ran npm run dev stopped');
  });

  it('open, leaves out what it was given that is so anyway; not what decides how long it may run', async () => {
    const given = async (name: string, input: object) => {
      act(() => root.render(null));
      show({ items: itemsOf(...call(name, input)) });
      await click($('.wd-chat-fold')!);
      return $$('.wd-chat-input > div > .wd-chat-quiet').map((k) => k.textContent);
    };
    const command = { command: 'npm test' };
    expect(await given('Bash', { ...command, run_in_background: false, timeout: 120_000, dangerouslyDisableSandbox: false })).toEqual([]);
    expect(await given('Bash', { ...command, timeout: 5000, dangerouslyDisableSandbox: true })).toEqual([
      'timeout',
      'dangerouslyDisableSandbox',
    ]);
    // In the background it would else run for longer.
    expect(await given('PowerShell', { ...command, run_in_background: true, timeout: 120_000 })).toEqual(['run_in_background', 'timeout']);
    const edit = { file_path: 'a.ts', old_string: 'a', new_string: 'b' };
    expect(await given('Edit', { ...edit, replace_all: false })).toEqual([]);
    expect(await given('Edit', { ...edit, replace_all: true })).toEqual(['replace_all']);
    // Of a tool that isn't known nothing is.
    expect(await given('mcp__x__wait', { timeout: 120_000, replace_all: false })).toEqual(['timeout', 'replace_all']);
  });
});

describe('a call that started a subagent', () => {
  it('open, says what it was asked once: over what it did, not as its input too; anything else it was given is there', async () => {
    const input = { description: 'Look around', subagent_type: 'Explore', prompt: 'Look for it', model: 'small' };
    show({ items: itemsOf(...call('Agent', input)) });
    await click(button('Look around'));
    expect($$('.wd-chat-input .wd-chat-quiet').map((p) => p.textContent)).toEqual(['model']);
    expect($('.wd-chat-fold-body')!.textContent).not.toContain('Look for it');
    await click(button('Show what it was asked'));
    expect($('.wd-chat-subagent-asked')!.textContent).toContain('Look for it');
  });

  it('what it answered is in what it did, and not under it again; why it failed, or that you refused it, is', async () => {
    const input = { description: 'Look around', subagent_type: 'Explore', run_in_background: false };
    const page = { messages: [{ at: 0, records: [text('Two places.')] }], before: null, after: 'x', more: false, reset: false };
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(page)));
    const opened = async (over: Parameters<typeof call>[2]) => {
      act(() => root.render(null));
      show({ items: itemsOf(...call('Agent', input, over)) });
      await click(button('Look around'));
      await wait(10);
      return $('.wd-chat-fold-body')!.textContent;
    };
    expect((await opened({ text: 'Two places.' }))!.split('Two places.')).toHaveLength(2);
    expect($('.wd-chat-fold-body .wd-chat-pre, .wd-chat-input > *')).toBeNull();
    // It only began: nothing to say of that but what it does.
    expect(await opened({ text: '', background: true })).not.toContain('printed nothing');
    for (const over of [{ isError: true }, { isError: true, denied: true as const }]) {
      expect(await opened({ text: 'It ran out of turns', ...over })).toContain('It ran out of turns');
    }
  });
});

describe('a message', () => {
  const messages: ChatMessage[] = [
    { at: 1, id: 'm-1', time: new Date(2026, 0, 5, 10, 7).toISOString(), records: [you('Fix it')] },
    { at: 2, time: new Date(2026, 0, 6, 11, 8).toISOString(), records: [text('It is **done**')] },
    { at: 3, records: [{ kind: 'command', text: '/compact' }] },
  ];
  const yours = [{ id: 'm-1', key: '1:0', text: 'Fix it' }];

  it('says when it was said, and where a day begins', () => {
    show({ items: chatItems(messages), yours });
    expect($$('time').map((t) => t.textContent)).toEqual([expect.stringMatching(/07/), expect.stringMatching(/08/)]);
    expect($$('.wd-chat-day').map((d) => d.textContent)).toEqual([expect.stringMatching(/5/), expect.stringMatching(/6/)]);
  });

  it('is copied as it was written, yours too', async () => {
    const written: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => void written.push(t) } });
    show({ items: chatItems(messages), yours });
    for (const name of ['Copy your message', 'Copy this message', 'Copy your command']) await click(button(name));
    expect(written).toEqual(['Fix it', 'It is **done**', '/compact']);
    expect(button('Copied')).toBeTruthy();
  });

  it('of yours that was dictated is in your words, on its way and then: the mark is for its agent', () => {
    const items = itemsOf(you(DICTATED_MARKER + 'Fix it'));
    const pending = [{ id: 'm-2', text: DICTATED_MARKER + 'And this', at: 1, pictures: [], as: 'waits' }] as Chat['pending'];
    show({ items, pending });
    expect($$('.wd-chat-you').map((m) => m.textContent)).toEqual(['Fix it', 'And this']);
    expect([itemsWith(items, 'fix it').length, itemsWith(items, 'dictated').length]).toEqual([1, 0]);
  });

  it('that couldn’t be copied says so over the box', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    const { page } = show({ items: chatItems(messages), yours });
    await click(button('Copy this message'));
    expect(page.say).toHaveBeenLastCalledWith("The message couldn't be copied.");
  });

  it('of yours leads back to its files, by asking first: only one its agent knows, and only while something can be done here', async () => {
    const { page } = show({ items: chatItems(messages), yours });
    await click(button('Rewind files to here'));
    expect(page.openPanel).toHaveBeenCalledExactlyOnceWith({ is: 'rewind', messageId: 'm-1' });
    for (const over of [{ archived: true }, { closed: 'Switching…' }]) {
      act(() => root.render(null));
      show({ items: chatItems(messages), yours }, over);
      expect($('[aria-label^="Rewind"]')).toBeNull();
    }
    act(() => root.render(null));
    show({ items: chatItems(messages), yours: [] });
    expect($('[aria-label^="Rewind"]')).toBeNull();
  });

  it('in a subagent’s conversation isn’t yours', () => {
    act(() => root.render(inPage(createElement(ChatItems, { items: chatItems(messages), loaded: true, working: false }), pageWith())));
    expect($('.wd-chat-you')!.getAttribute('aria-label')).toBe('What it was told');
    expect($('[aria-label="Copy your message"], .wd-chat-day')).toBeNull();
  });
});

describe('code in a text', () => {
  it('has a head with its language, and its colours; without a language no head', () => {
    show({ items: itemsOf(text('One\n\n```ts\nconst a = "<b>";\n```\n\n```\nplain\n```')) });
    const [ts, plain] = $$('.wd-chat-code');
    expect(ts.querySelector('.wd-chat-code-lang')!.textContent).toBe('ts');
    expect(ts.querySelector('pre')!.textContent).toBe('const a = "<b>";\n');
    expect(ts.querySelector('.hljs-keyword')!.textContent).toBe('const');
    expect(ts.querySelector('b')).toBeNull();
    expect([plain.querySelector('.wd-chat-code-head'), plain.querySelector('[class^="hljs"]')]).toEqual([null, null]);
    expect($$('.wd-chat-copy-code')).toHaveLength(2);
  });

  it('while it is written has the same head and colours, but nothing to press: it is a new one at each word', () => {
    show({ live: { kind: 'text', text: '```ts\nconst a = 1;' }, state: stateWith({ work: 'working' }) });
    expect($('.wd-chat-live .wd-chat-code-lang')!.textContent).toBe('ts');
    expect($('.wd-chat-live .hljs-keyword')).not.toBeNull();
    expect($('.wd-chat-live button')).toBeNull();
  });

  it('a name no language has is a name, whatever it is', () => {
    show({ items: itemsOf(text('```constructor\nx\n```\n\n```klingon\ny\n```')) });
    expect($$('.wd-chat-code-lang').map((l) => l.textContent)).toEqual(['constructor', 'klingon']);
  });
});

describe('the files it names', () => {
  const file = (path: string, over: Partial<TerminalPathWire> = {}): Partial<TerminalPathWire> => ({
    kind: 'file',
    path,
    opens: 'editor',
    ...over,
  });
  const asked = (to: string) => web.asked.filter(([path]) => path === to).map(([, body]) => body);

  it('are links once dirigent web says they are there, asked for all at once; not in a block of code, nor other words', async () => {
    web.there = {
      'src/a.ts:12': file('/work/api/src/a.ts', { line: 12 }),
      '/work/api/src/b.ts': file('/work/api/src/b.ts'),
      'notes.md': file('/x'),
    };
    show({
      items: itemsOf(
        text(
          'See `src/a.ts:12`, [notes.md](notes.md), `gone.ts`, `npm test`, src/a.ts and [out](https://example.com)\n\n```\nsrc/a.ts:12\n```',
        ),
        ...call('Read', { file_path: '/work/api/src/b.ts' }),
      ),
    });
    expect($('.wd-chat-file')).toBeNull();
    await filesKnown();
    expect($$('.wd-chat-file').map((a) => a.textContent)).toEqual(['src/a.ts:12', 'notes.md', 'src/b.ts']);
    expect(asked('terminal-paths/resolve')).toEqual([
      { paths: expect.arrayContaining(['src/a.ts:12', 'notes.md', 'gone.ts', '/work/api/src/b.ts']) },
    ]);
    for (const a of $$('.wd-chat-file')) expect(a.getAttribute('href')).toBe('#/s/s1/code');
    // One that leads outside is as it was.
    expect($('.wd-chat-text a[href^="https"]')!.getAttribute('target')).toBe('_blank');
  });

  it('a call’s only once it is over: the file may not be written before', async () => {
    const [tool, result] = call('Write', { file_path: '/work/api/new.ts', content: 'x' });
    web.there = { '/work/api/new.ts': file('/work/api/new.ts') };
    const { store } = show({ items: itemsOf(tool), state: stateWith({ work: 'working' }) });
    await filesKnown();
    expect(web.asked).toEqual([]);
    store.say({ items: itemsOf(tool, result) });
    await filesKnown();
    expect($('.wd-chat-file')!.textContent).toBe('new.ts');
  });

  it('one that isn’t there is none, also when its line is drawn again', async () => {
    const read = () => call('Read', { file_path: '/work/api/gone.ts' });
    show({ items: itemsOf(...read(), ...read(), text('So')) });
    for (const drawn of [1, 2]) {
      await click(button('Read gone.ts'));
      expect($('.wd-chat-file'), `${drawn}`).toBeNull();
      await filesKnown();
      expect($$('.wd-chat-tool-file').map((f) => f.textContent)).toEqual(['gone.ts', 'gone.ts']);
      expect($('.wd-chat-file'), `${drawn}`).toBeNull();
      await click(button('Read gone.ts'));
    }
  });

  it('none of an archived session, whose folder may be gone', async () => {
    show({ items: itemsOf(text('`src/a.ts`'), ...call('Read', { file_path: '/work/api/a.ts' })) }, { archived: true });
    await filesKnown();
    expect(web.asked).toEqual([]);
  });

  /** One that is there, clicked. */
  const clicked = async (raw: string, is: Partial<TerminalPathWire>, how: MouseEventInit = {}) => {
    web.there = { [raw]: is };
    act(() => root.render(null));
    const { page } = show({ items: itemsOf(text(`\`${raw}\``)) });
    await filesKnown();
    web.asked.length = 0;
    await click($('.wd-chat-file code')!, how);
    await wait(10);
    return page;
  };

  it('open beside the conversation in the Code tab, at the line', async () => {
    const page = await clicked('src/a.ts:12', file('/work/api/src/a.ts', { line: 12 }));
    expect(web.asked).toEqual([['show', { view: 'code', file: '/work/api/src/a.ts', line: 12 }]]);
    expect(page.say).toHaveBeenCalledExactlyOnceWith(null);
    // With a key held the browser opens the link itself.
    await clicked('src/a.ts', file('/work/api/src/a.ts'), { ctrlKey: true });
    expect(web.asked).toEqual([]);
  });

  it('one the Code tab doesn’t have is shown, or opened as the terminal opens it: by its name, which the server looks up again', async () => {
    web.refuses = 'code';
    await clicked('notes.md', file('/tmp/x/notes.md'));
    expect(web.asked.at(-1)).toEqual(['show', { file: '/tmp/x/notes.md' }]);
    await clicked('dist/a.js', file('/work/api/dist/a.js'));
    expect(web.asked.at(-1)).toEqual(['terminal-paths/open', { path: 'dist/a.js', how: 'default' }]);
    await clicked('src/web/ui', { kind: 'dir', path: '/work/api/src/web/ui' });
    expect(web.asked).toEqual([['terminal-paths/open', { path: 'src/web/ui', how: 'default' }]]);
  });

  it('one that can’t be opened says why', async () => {
    web.refuses = 'code open';
    const page = await clicked('dist/a.js', file('/work/api/dist/a.js'));
    expect(page.say).toHaveBeenLastCalledWith('Couldn’t open dist/a.js: no open');
  });

  it('a name that several have, and any where there is no room beside, is looked for in the code', async () => {
    const searched: unknown[] = [];
    const heard = (e: Event) => searched.push((e as CustomEvent).detail);
    window.addEventListener(CODE_SEARCH_EVENT, heard);
    await clicked('main.ts:3', { kind: 'ambiguous' });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await clicked('src/b.ts', file('/work/api/src/b.ts'));
    window.removeEventListener(CODE_SEARCH_EVENT, heard);
    expect(searched).toEqual([
      { sessionId: 's1', query: 'main.ts' },
      { sessionId: 's1', query: 'b.ts' },
    ]);
    expect(web.asked).toEqual([]);
  });
});

describe('ChatFind', () => {
  const type = (words: string) =>
    act(() => {
      const box = $<HTMLInputElement>('.wd-chat-find input')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, words);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const items = itemsOf(
    you('Where is the queue?'),
    ...call('Read', { file_path: '/work/api/src/queue.ts' }),
    ...call('Read', { file_path: '/work/api/src/b.ts' }),
    text('In `src`'),
    { kind: 'thinking', text: 'the queue, maybe' },
    text('It is there'),
  );

  it('goes to the newest first, then up; what is folded unfolds', async () => {
    const { page } = show({ items }, {}, createElement(ChatFind, { onClose: () => {} }));
    type('queue');
    await wait(10);
    expect($('[role="status"]')!.textContent).toBe('3 of 3');
    // What it thought: its line, open.
    expect(container.textContent).toContain('the queue, maybe');
    await click(button('The one before'));
    await wait(10);
    // The call is in a run: that is where it goes.
    expect(page.toItem).toHaveBeenLastCalledWith(items[1].key, expect.any(Function));
    expect(button('Read src/queue.ts')).toBeTruthy();
    await click(button('The one before'));
    await wait(10);
    expect(page.toItem).toHaveBeenLastCalledWith(items[0].key, expect.any(Function));
    expect($('[role="status"]')!.textContent).toBe('1 of 3');
  });

  it('a line that isn’t drawn yet is tried again', async () => {
    let drawn = false;
    const toItem = vi.fn(() => drawn);
    show({ items }, { toItem }, createElement(ChatFind, { onClose: () => {} }));
    type('it is there');
    expect(toItem).toHaveBeenCalledTimes(1);
    drawn = true;
    await wait(200);
    expect(toItem).toHaveBeenCalledTimes(2);
    await wait(200);
    expect(toItem).toHaveBeenCalledTimes(2);
  });

  it('says whether there is more to look in', () => {
    const { store } = show({ items, hasOlder: true }, {}, createElement(ChatFind, { onClose: () => {} }));
    type('nowhere');
    expect($('[role="status"]')!.textContent).toBe('Not in what is loaded');
    store.say({ hasOlder: false });
    expect($('[role="status"]')!.textContent).toBe('Not found');
  });

  it('marks the words where they stand, also over several elements', async () => {
    const marks = new Map<string, { ranges: Range[] }>();
    vi.stubGlobal('CSS', { highlights: marks });
    vi.stubGlobal(
      'Highlight',
      class {
        ranges: Range[];
        constructor(...ranges: Range[]) {
          this.ranges = ranges;
        }
      },
    );
    show({ items: itemsOf(text('Run **npm** test, then npm TEST')) }, {}, createElement(ChatFind, { onClose: () => {} }));
    type('npm test');
    await wait(10);
    expect(marks.get('wd-chat-found')!.ranges.map(String)).toEqual(['npm test', 'npm TEST']);

    // Of a call's line, what was done and what to.
    act(() => root.render(null));
    show({ items: itemsOf(...call('Bash', { command: 'npm test' })) }, {}, createElement(ChatFind, { onClose: () => {} }));
    type('ran npm');
    await wait(10);
    expect(marks.get('wd-chat-found')!.ranges.map(String)).toEqual(['Ran npm']);

    // A file's name becomes a link a moment later: the link is marked then.
    const file = '/work/api/src/npm-test.ts';
    web.there = { [file]: { kind: 'file', path: file, opens: 'editor' } };
    act(() => root.render(null));
    show({ items: itemsOf(...call('Read', { file_path: file })) }, {}, createElement(ChatFind, { onClose: () => {} }));
    type('npm-test');
    await filesKnown();
    expect($('.wd-chat-file')!.contains(marks.get('wd-chat-found')!.ranges.at(-1)!.startContainer)).toBe(true);
    type('');
    expect(marks.size).toBe(0);
  });
});

describe('a plan it asks to go ahead with', () => {
  const plan: Ask = {
    id: 'p',
    at: '2026-12-24T10:00:00Z',
    request: { tool: 'ExitPlanMode', detail: 'Steps' },
    input: { plan: '## Steps\n\n```ts\nconst a = 1;\n```' },
    always: 'let it edit files here without asking',
  };

  it('is drawn as Markdown, with answers in words of its own', async () => {
    const onAnswer = vi.fn(async () => ({ ok: true }) as const);
    const draw = () => act(() => root.render(createElement(ChatAsk, { key: onAnswer.mock.calls.length, ask: plan, onAnswer })));
    draw();
    expect($('.wd-chat-ask-body h2')!.textContent).toBe('Steps');
    expect($('.wd-chat-ask-body .hljs-keyword')).not.toBeNull();
    expect($$('.wd-chat-ask-actions button').map((b) => b.textContent)).toEqual([
      'Go ahead',
      "Go ahead and don't ask again",
      'Not yet',
      'Say what to change',
    ]);
    expect(container.textContent).toContain("“Go ahead and don't ask again” will let it edit files here without asking.");
    for (const nth of [0, 1, 2]) {
      await click($$('.wd-chat-ask-actions button')[nth]);
      draw();
    }
    expect(onAnswer.mock.calls).toEqual([
      [{ askId: 'p', answer: 'allow' }],
      [{ askId: 'p', answer: 'always' }],
      [{ askId: 'p', answer: 'deny' }],
    ]);
  });
});
