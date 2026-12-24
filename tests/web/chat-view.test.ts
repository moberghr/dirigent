// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, StrictMode, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { marked } from 'marked';
import type { ChatAsk as Ask, ChatForm, ChatFormField } from '../../src/core/chat/chat-live.js';
import { chatItems, type ChatItem, type ChatMessage, type ChatRecord } from '../../src/core/chat/chat-view.js';
import { SETTING_UP } from '../../src/core/pty/start-refused.js';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import type { Chat, Told } from '../../src/web/src/hooks/use-chat.js';
import type { ChatPage } from '../../src/web/src/hooks/use-chat-page.js';
import type { PendingMessage, SentAs } from '../../src/web/src/state/chat.js';
import { chatWith, FakeChat, inPage, pageWith, session, stateWith as state } from './chat-parts.js';

/** What `useChat` and `useSetupState` give, the page its parts were given, and each Markdown text drawn, as often as it was. */
const seen = vi.hoisted(() => ({
  store: null as unknown,
  setup: null as unknown,
  page: null as unknown,
  drawn: [] as string[],
}));
vi.mock('../../src/web/src/hooks/use-chat.js', async (original) => ({
  ...(await original<typeof import('../../src/web/src/hooks/use-chat.js')>()),
  useChat: () => seen.store,
}));
vi.mock('../../src/web/src/components/Dashboard/SetupChip.js', () => ({ useSetupState: () => ({ state: seen.setup }) }));
vi.mock('../../src/web/src/components/Chat/ChatComposer.js', async () => {
  const react = await import('react');
  const { useChatPage } = await import('../../src/web/src/hooks/use-chat-page.js');
  return {
    ChatComposer: () => {
      seen.page = useChatPage();
      const [text, setText] = react.useState('');
      return react.createElement('textarea', { value: text, onChange: (e) => setText((e.target as HTMLTextAreaElement).value) });
    },
  };
});
vi.mock('../../src/web/src/components/Markdown.js', async (original) => {
  const react = await import('react');
  const real = await original<typeof import('../../src/web/src/components/Markdown.js')>();
  return {
    ...real,
    Markdown: (props: ComponentProps<typeof real.Markdown>) => {
      seen.drawn.push(props.source);
      return react.createElement(real.Markdown, props);
    },
  };
});

const { ChatMessages, FIRST_DRAWN, LIVE_MS } = await import('../../src/web/src/components/Chat/ChatMessages.js');
const { ToolInput } = await import('../../src/web/src/components/Chat/ChatTool.js');
const { ChatAsk } = await import('../../src/web/src/components/Chat/ChatAsk.js');
const { ChatView } = await import('../../src/web/src/components/Chat/ChatView.js');

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let store: FakeChat;
beforeEach(() => {
  seen.store = store = new FakeChat();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  seen.setup = null;
  seen.drawn = [];
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const render = (el: ReactNode) =>
  act(() => {
    root.render(el);
    store.tell();
  });
const $ = <E extends Element = HTMLElement>(selector: string) => container.querySelector<E>(selector);
const $$ = <E extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<E>(selector)];
/** By its words, or by its name where it has only an icon. */
const button = (words: string): HTMLButtonElement => {
  const found = $$<HTMLButtonElement>('button').find((b) => (b.textContent || b.getAttribute('aria-label')!).includes(words));
  if (!found) throw new Error(`no button "${words}" in: ${container.textContent}`);
  return found;
};
const click = (el: HTMLElement) => act(async () => el.click());

/** A conversation's items as the page makes them: each record a line of its own, new objects at every call. */
const itemsOf = (...records: ChatRecord[]): ChatItem[] => chatItems(records.map((r, at): ChatMessage => ({ at, records: [r] })));
const you = (text: string): ChatRecord => ({ kind: 'you', text });
const text = (words: string): ChatRecord => ({ kind: 'text', text: words });
const tool = (id: string, name: string, input: unknown): ChatRecord => ({ kind: 'tool', id, name, input });
const result = (toolId: string, words: string, isError = false): ChatRecord => ({ kind: 'tool-result', toolId, text: words, isError });

/** The conversation by itself, with this in it. */
const list = (
  items: ChatItem[],
  { working, asks, archived, ...over }: Partial<Chat> & { working?: boolean } & Partial<Pick<ChatPage, 'asks' | 'archived'>> = {},
) => {
  store.is(chatWith({ items, state: state({ work: working ? 'working' : 'idle' }), ...over }));
  return inPage(createElement(ChatMessages), pageWith({ store, asks: asks ?? [], archived: archived ?? false }));
};
/** One you sent that isn't in the conversation, its text its id too. */
const mine = (text: string, as: SentAs, over: Partial<PendingMessage> = {}): PendingMessage => ({
  id: text,
  text,
  pictures: [],
  at: 0,
  as,
  ...over,
});
const show = (...records: ChatRecord[]) => render(list(itemsOf(...records)));

describe('ChatMessages — each kind of record', () => {
  it('yours is text as you wrote it: its line breaks, never read as Markdown or HTML', () => {
    show(you('fix **this**\n  and <b>that</b>'));
    expect($('.wd-chat-you')!.textContent).toBe('fix **this**\n  and <b>that</b>');
    expect($('.wd-chat-you strong, .wd-chat-you b')).toBeNull();
  });

  it('a command and what it printed are text, the colour codes taken out', () => {
    show({ kind: 'command', text: '!npm test' }, { kind: 'command-output', text: '\x1b[31mfailed\x1b[0m <b>1</b>', isError: true });
    expect($('.wd-chat-command')!.textContent).toBe('!npm test');
    expect($('.wd-chat-pre-bad')!.textContent).toBe('failed <b>1</b>');
  });

  it('the agent’s text is Markdown', () => {
    show(text('It is **done**:\n\n- one\n- two'));
    expect($('.wd-chat-text strong')!.textContent).toBe('done');
    expect($$('.wd-chat-text li')).toHaveLength(2);
  });

  it('thinking, and what isn’t known, are folded: not in the page until they are opened', async () => {
    show({ kind: 'thinking', text: 'hmm, *maybe*' }, { kind: 'raw', label: 'system / new-thing', raw: { secretly: [1, 2] } });
    expect(container.innerHTML).not.toContain('hmm');
    expect(container.innerHTML).not.toContain('secretly');
    const thinking = button('Thinking');
    expect(thinking.getAttribute('aria-expanded')).toBe('false');
    await click(thinking);
    expect(thinking.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('hmm, *maybe*');
    await click(button('system / new-thing'));
    expect($('.wd-chat-pre')!.textContent).toBe(JSON.stringify({ secretly: [1, 2] }, null, 2));
    await click(thinking);
    expect(container.innerHTML).not.toContain('hmm');
  });

  it('a notice is one quiet line', () => {
    show({ kind: 'notice', text: 'Conversation compacted' });
    expect($('.wd-chat-notice')!.textContent).toBe('Conversation compacted');
  });

  it('a result whose call isn’t loaded stands by itself, folded', async () => {
    show(result('gone', 'all of it', true));
    expect(container.innerHTML).not.toContain('all of it');
    expect(container.textContent).toContain('failed');
    await click(button('Result'));
    expect($('.wd-chat-pre-bad')!.textContent).toBe('all of it');
  });
});

describe('ChatMessages — tool calls', () => {
  it('one folded line: the tool, what about, how it went; open, its input and its result', async () => {
    show(tool('t1', 'Bash', { command: 'npm test', description: 'Run the tests' }), result('t1', '3 passed'));
    const line = button('npm test');
    expect(line.textContent).toBe('Ran npm test done');
    expect(line.title).toBe('Bash: Run the tests');
    expect(container.innerHTML).not.toContain('3 passed');
    await click(line);
    expect($$('.wd-chat-fold-body .wd-chat-pre').map((p) => p.textContent)).toEqual(['npm test', '3 passed']);
    expect($('.wd-chat-fold-body')!.textContent).toContain('Run the tests');
  });

  it('a file by the end of its path, else the first words there are', () => {
    show(
      tool('a', 'Read', { file_path: 'C:\\git\\work\\src\\core\\chat\\chat-view.ts' }),
      tool('b', 'Grep', { pattern: 'useChat', path: 'src' }),
      tool('c', 'Odd', { n: 4 }),
      tool('d', 'Bare', null),
    );
    expect($$('.wd-chat-fold').map((e) => e.textContent)).toEqual([
      expect.stringMatching(/^Read …\/core\/chat\/chat-view\.ts/),
      expect.stringMatching(/^Search for useChat in src/),
      expect.stringMatching(/^Odd no result/),
      expect.stringMatching(/^Bare no result/),
    ]);
  });

  const stateOf = (name: string) => button(name).querySelector('.wd-chat-tool-state')!.textContent;

  it('running while its agent works, failed, waiting for you; without a result once nothing runs any more', () => {
    const items = () =>
      itemsOf(
        tool('t0', 'Lost', {}),
        text('Now the rest'),
        tool('t1', 'Failing', {}),
        result('t1', 'no', true),
        tool('t2', 'Slow', {}),
        tool('t3', 'Asking', {}),
      );
    render(list(items(), { working: true, asks: [{ id: 'a', at: '', toolId: 't3', request: { tool: 'Asking', detail: '' } }] }));
    expect(stateOf('Failing')).toContain('failed');
    expect(stateOf('Slow')).toContain('running');
    expect(stateOf('Asking')).toContain('waits for you');
    // It was said more since: whatever became of it, it isn't running.
    expect(stateOf('Lost')).toContain('no result');
    render(list(items()));
    expect(stateOf('Slow')).toContain('no result');
    expect(stateOf('Asking')).toContain('no result');
  });

  it('one you refused is denied, not failed: nothing about it is red, also where its call isn’t loaded', async () => {
    const no = (toolId: string): ChatRecord => ({ kind: 'tool-result', toolId, text: 'You said no', isError: true, denied: true });
    show(tool('t1', 'Bash', { command: 'ls' }), no('t1'), no('gone'));
    for (const name of ['Run ls', 'Result']) {
      expect(stateOf(name)).toContain('denied');
      await click(button(name));
    }
    expect($$('.wd-chat-pre').map((p) => p.textContent)).toEqual(['ls', 'You said no', 'You said no']);
    expect($('.wd-chat-tool-failed, .wd-chat-pre-bad')).toBeNull();
  });

  it('a long result stands there with its start; Show all brings the rest', async () => {
    const long = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n');
    show(tool('t', 'Bash', {}), result('t', long), { kind: 'command-output', text: 'x'.repeat(9000), isError: false });
    await click(button('Ran'));
    const box = $('.wd-chat-fold-body .wd-chat-pre')!;
    expect(box.textContent).toContain('line 20');
    expect(box.textContent).not.toContain('line 21');
    await click(button('Show all 300 lines'));
    expect(box.textContent).toBe(long);
    // One endless line is cut as well.
    expect($$('.wd-chat-pre')[1].textContent).toHaveLength(4000);
    button('Show all 9000 characters').focus();
    await click(button('Show all 9000 characters'));
    expect($$('.wd-chat-pre')[1].textContent).toHaveLength(9000);
    // The button is gone: with the keyboard you are at what it showed.
    expect(document.activeElement).toBe($$('.wd-chat-pre')[1]);
  });

  it('one that printed nothing says so', async () => {
    show(tool('t', 'Bash', {}), result('t', '\x1b[0m\n'));
    await click(button('Ran'));
    expect($('.wd-chat-fold-body')!.textContent).toBe('It printed nothing.');
  });
});

describe('ToolInput — all of what a call gets, readable', () => {
  const input = (name: string, value: unknown) => render(createElement(ToolInput, { name, input: value }));

  it('a command, a path, what is written', () => {
    input('Bash', { command: 'rm -rf dist && npm run build', description: 'Build', timeout: 5000 });
    expect($$('.wd-chat-pre').map((p) => p.textContent)).toEqual(['rm -rf dist && npm run build', '5000']);
    expect(container.textContent).toContain('Build');
    expect(container.textContent).toContain('timeout');
    input('Write', { file_path: '/a/b.ts', content: '<b>\n' });
    expect($('.wd-chat-path')!.textContent).toBe('/a/b.ts');
    expect($('.wd-chat-pre')!.textContent).toBe('<b>\n');
  });

  it('an edit by its lines: what goes, what comes, what stays; several of them in one call', () => {
    input('Edit', { file_path: 'a.ts', old_string: 'one\ntwo\nthree', new_string: 'one\n2\nthree', replace_all: true });
    expect($('.wd-chat-line-removed')!.textContent).toBe('- two');
    expect($('.wd-chat-line-added')!.textContent).toBe('+ 2');
    expect($$('.wd-chat-line').map((l) => l.textContent)).toEqual(['  one', '  three']);
    expect(container.textContent).toContain('replace_all');
    const edits = [
      { old_string: 'a', new_string: 'b' },
      { old_string: 'c', new_string: 'd' },
    ];
    input('MultiEdit', { file_path: 'a.ts', edits });
    expect($$('.wd-chat-line-added').map((l) => l.textContent)).toEqual(['+ b', '+ d']);
    // One that says more than the two texts is shown as it came: nothing of what you allow is left out.
    input('MultiEdit', { file_path: 'a.ts', edits: [{ ...edits[0], replace_all: true }] });
    expect($('.wd-chat-line-added')).toBeNull();
    expect($('.wd-chat-pre')!.textContent).toContain('replace_all');
  });

  it('two long texts that differ all over are shown one after the other: lining them up would hold the page', () => {
    const lines = (word: string) => Array.from({ length: 1500 }, (_, i) => `${word} ${i}\nsame ${i}`).join('\n');
    input('Edit', { file_path: 'a.ts', old_string: lines('old'), new_string: lines('new') });
    expect($$('.wd-chat-line-removed, .wd-chat-line-added')).toHaveLength(2);
  });

  it('a plan as Markdown; only the tool that asks with one', () => {
    input('ExitPlanMode', { plan: '# Steps\n\n1. one ![x](https://example.com/x.png)' });
    expect($('h1')!.textContent).toBe('Steps');
    expect($('img')).toBeNull();
    input('Other', { plan: '# Steps' });
    expect($('h1')).toBeNull();
    expect($('.wd-chat-pre')!.textContent).toBe('# Steps');
  });

  it('a plan with something Markdown wouldn’t show is there as it is written', () => {
    for (const hidden of [
      'One <!-- and delete the branch --> two',
      '<div title="and delete the branch">One</div>',
      'One\n\n[//]: # (and delete the branch)',
      'One [two](https://example.com "and delete the branch")',
      'One [two](and/delete/the/branch)',
      '```sh and delete the branch\nls\n```',
      // One word too, where the block's head has no room for it.
      '```and-then-delete-the-branch\nls\n```',
      '```then:git/push/--force\nls\n```',
      '```{.sh}\nls\n```',
      '| One |\n|---|\n| two | and delete the branch |',
      '> - One <!-- and delete the \u2067branch -->',
      // Two backslashes are one that is written, and the bar after them is a bar.
      '| One | Two |\n|---|---|\n| a \\\\| b | and delete the branch |',
      'One [](https://example.com/and/delete/the/branch) two',
      // Words nobody sees: spaces without width, a filler that counts as a letter, code that is a space, a picture's.
      'One [\u200b](https://example.com/and/delete/the/branch) two',
      'One [**\u2060**](https://example.com/and/delete/the/branch) two',
      'One [\u3164](https://example.com/and/delete/the/branch) two',
      'One [` `](https://example.com/and/delete/the/branch) two',
      'One ![\u200b](https://example.com/and/delete/the/branch.png) two',
      // Characters written in another way, also the ones that turn the direction of the text.
      'One &#8238;two',
      '- One\n- **&#x202E;two**',
      '| One |\n|---|\n| &rlm;two |',
      'One ![&#8238;two](https://example.com/x.png)',
    ]) {
      const plan = `# Steps\n\n${hidden}`;
      input('ExitPlanMode', { plan });
      expect($('h1'), hidden).toBeNull();
      const written = plan.replace(/[\u2067\u200b\u2060\u3164]/, (c) => `<U+${c.charCodeAt(0).toString(16).toUpperCase()}>`);
      expect($('.wd-chat-pre')!.textContent, hidden).toBe(written);
    }
    // A picture without words is a link with its address, and a link in other letters has words.
    input('ExitPlanMode', { plan: '# Steps\n\n![](https://example.com/x.png) and [ありがとう](https://example.com)' });
    expect($$('a').map((a) => a.textContent)).toEqual(['https://example.com/x.png', 'ありがとう']);
    // Its code may well hold tags, and its tables bars.
    input('ExitPlanMode', {
      plan: '# Steps\n\n```tsx\n<b>x</b> <!-- y --> &y;\n```\n\n`<i> &rlm;` and a < b\n\n| a |\n|---|\n| `x \\| y` |',
    });
    expect($('h1')!.textContent).toBe('Steps');
    expect(container.textContent).toContain('<b>x</b> <!-- y --> &y;');
    expect(container.textContent).toContain('<i> &rlm; and a < b');
    expect($('td')!.textContent).toBe('x | y');
  });

  it('a character that turns the direction of the text is shown, not obeyed: you see the command that runs', () => {
    input('Bash', { command: "git commit -m 'how to \u2067' ;reboot", description: 'a\u202eb', 'k\u2066ey': 'v\u200fw', n: ['\u061c'] });
    expect($$('.wd-chat-pre').map((p) => p.textContent)).toEqual([
      "git commit -m 'how to <U+2067>' ;reboot",
      'v<U+200F>w',
      JSON.stringify(['<U+061C>'], null, 2),
    ]);
    expect(container.textContent).toContain('a<U+202E>b');
    expect(container.textContent).toContain('k<U+2066>ey');
    input('Write', { file_path: 'a\u202etxt.exe', content: 'x\u2069y' });
    expect([$('.wd-chat-path')!.textContent, $('.wd-chat-pre')!.textContent]).toEqual(['a<U+202E>txt.exe', 'x<U+2069>y']);
    input('Edit', { file_path: 'a', old_string: 'o\u200e', new_string: 'n\u202a' });
    expect($('.wd-chat-pre')!.textContent).toBe('- o<U+200E>+ n<U+202A>');
    input('ExitPlanMode', { plan: 'Then `rm \u2067x`' });
    expect($('.wd-chat-text')!.textContent).toContain('Then rm <U+2067>x');
    input('Odd', ['\u2068']);
    expect($('.wd-chat-pre')!.textContent).toContain('<U+2068>');
    // Letters that are written from right to left are text like any other.
    input('Bash', { command: 'echo שלום' });
    expect($('.wd-chat-pre')!.textContent).toBe('echo שלום');
  });

  it('so is one that is drawn as nothing, and a line’s end that isn’t drawn as one: nothing is allowed unseen', () => {
    input('Bash', { command: 'gh pr comment 1 --body "LGTM\u{e0074}\u{e006b}\u200b\u00ad"' });
    expect($('.wd-chat-pre')!.textContent).toBe('gh pr comment 1 --body "LGTM<U+E0074><U+E006B><U+200B><U+00AD>"');
    // For JavaScript the comment ends there.
    input('Edit', { file_path: 'a.js', old_string: 'x', new_string: '// ok\u2028steal()' });
    expect($('.wd-chat-line-added')!.textContent).toBe('+ // ok<U+2028>steal()');
    input('PowerShell', { command: 'ls # all\rrm x\r\nls' });
    expect($('.wd-chat-pre')!.textContent).toBe('ls # all<U+000D>rm x\nls');
    // No space for a shell: there is no comment, and the second command runs. In a file's text it is one.
    input('Bash', { command: 'echo ok\u00a0#; rm x' });
    expect($('.wd-chat-pre')!.textContent).toBe('echo ok<U+00A0>#; rm x');
    input('Write', { file_path: 'a.md', content: 'Ajout\u00a0: x' });
    expect($('.wd-chat-pre')!.textContent).toBe('Ajout\u00a0: x');
    // What only shapes the words you read stays: joined letters, an emoji of several.
    const readable = 'echo "\u0645\u06cc\u200c\u062e \u{1f469}\u200d\u{1f4bb} \u2764\ufe0f"';
    input('Bash', { command: readable });
    expect($('.wd-chat-pre')!.textContent).toBe(readable);
  });

  it('whatever isn’t an object as JSON, and nothing for none', () => {
    input('Odd', ['a', 1]);
    expect($('.wd-chat-pre')!.textContent).toBe(JSON.stringify(['a', 1], null, 2));
    input('Odd', undefined);
    expect(container.textContent).toBe('');
  });
});

describe('ChatMessages — what an agent’s text can’t do', () => {
  const unsafe: Array<[what: string, source: string]> = [
    ['a script', 'Hi <script>window.hacked = true</script>'],
    ['an event handler', 'Hi <img src="x" onerror="window.hacked = true"><b onclick="window.hacked = true">b</b>'],
    ['a javascript: link', 'Hi [x](javascript:window.hacked=true) <a href="JaVaScript:window.hacked=true">y</a>'],
    ['a picture from elsewhere', 'Hi ![x](https://example.com/x.png?leak=1)'],
    ['a style', 'Hi <style>*{display:none}</style><p style="position:fixed;inset:0">over</p>'],
    [
      'a form control',
      'Hi <form action="https://example.com"><input name="a"><button>Go</button><select></select><textarea></textarea></form>',
    ],
    ['an svg', 'Hi <svg onload="window.hacked = true"><a href="javascript:window.hacked=true"><text>x</text></a></svg>'],
    ['a data: html link', 'Hi [x](data:text/html;base64,PHNjcmlwdD4=)'],
  ];
  const ACTIVE =
    'script, style, img, svg, form, input, select, textarea, iframe, video, audio, object, embed, [style], [src], [action], [href^="data"], [target]:not([href^="https://"])';

  it.each(unsafe)('%s', (_what, source) => {
    for (const el of [list(itemsOf(text(source))), list([], { live: { kind: 'text', text: source } })]) {
      render(null);
      render(el);
      const said = $('.wd-chat-text > div')!;
      expect(said.textContent).toContain('Hi');
      expect(said.querySelector(ACTIVE)).toBeNull();
      // The only buttons are the page's own.
      for (const b of said.querySelectorAll('button')) expect(b.className).toContain('wd-chat-copy-code');
      const names = [...said.querySelectorAll('*')].flatMap((e) => e.getAttributeNames());
      expect(names.filter((n) => n.startsWith('on'))).toEqual([]);
      expect(said.innerHTML.toLowerCase()).not.toContain('javascript:');
    }
    expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined();
  });

  it('the picture became a link that only a click follows', () => {
    show(text('![the graph](https://example.com/x.png)'));
    const link = $<HTMLAnchorElement>('.wd-chat-text a')!;
    expect([link.textContent, link.getAttribute('href'), link.target, link.rel]).toEqual([
      'the graph',
      'https://example.com/x.png',
      '_blank',
      'noopener noreferrer',
    ]);
  });
});

describe('ChatMessages — what isn’t in the conversation yet', () => {
  it('yours on their way, after the list: the one that is answered, what is being written, then the others', () => {
    const pending = [
      mine('first', 'taken', { pictures: [{ id: 'p1', url: 'blob:a' }] }),
      mine('second', 'waits'),
      mine('third', 'sending'), // nothing is heard of it yet: it goes behind them
    ];
    render(list(itemsOf(you('before')), { pending, working: true, live: { kind: 'text', text: 'I am **on' } }));
    expect($$('.wd-chat-item').map((i) => i.textContent)).toEqual([
      'before',
      'firstSending…',
      expect.stringContaining('I am **on'),
      'secondWaits until this turn is overEditTake back',
      'thirdSending…',
    ]);
    expect($<HTMLImageElement>('.wd-chat-pending img')!.src).toBe('blob:a');
    // It is read out once it is a message, not at each word.
    expect($('.wd-chat-live')!.getAttribute('aria-live')).toBe('off');
  });

  it('one that waits stays under the reply as that becomes a message: it doesn’t jump over it', () => {
    const order = () => $$('.wd-chat-item').map((i) => i.textContent!.replace(/Waits.*|Copy$/, ''));
    const pending = [mine('second', 'waits')];
    render(list(itemsOf(you('go')), { pending, working: true, live: { kind: 'text', text: 'Done' } }));
    expect(order()).toEqual(['go', expect.stringContaining('Done'), 'second']);
    render(list(itemsOf(you('go'), text('Done')), { pending, working: true }));
    expect(order()).toEqual(['go', expect.stringContaining('Done'), 'second']);
  });

  it('one that is taken stays the same element: it isn’t read out again, nor its picture loaded', () => {
    const pictures = [{ id: 'p1', url: 'blob:a' }];
    render(list([], { pending: [mine('go', 'sending', { pictures })] }));
    const item = $('.wd-chat-pending')!;
    render(list([], { pending: [mine('go', 'taken', { pictures })], working: true }));
    expect($('.wd-chat-pending')).toBe(item);
  });

  it('its pictures’ previews are gone after a reload: it says how many there were', () => {
    const pictures = [{ id: 'p1' }, { id: 'p2' }];
    render(list([], { pending: [mine('look', 'waits', { pictures }), mine('', 'waits', { id: 'x', pictures: [{ id: 'p3' }] })] }));
    expect($$('.wd-chat-pending').map((i) => i.textContent)).toEqual([
      'With 2 pictureslookWaits until this turn is overEditTake back',
      'With a pictureWaits until this turn is overEditTake back',
    ]);
    expect($('.wd-chat-pending img')).toBeNull();
  });

  it('one that didn’t get there says so, and what to do about it is there', async () => {
    const { sendAgain, edit, remove } = chatWith();
    const said = (as: SentAs, refused?: string) => {
      render(list([], { pending: [mine('go', as, { refused })], sendAgain, edit, remove }));
      return $('.wd-chat-pending [role="alert"]')?.textContent;
    };
    expect(said('refused', 'no <b>agent</b>')).toBe('Not sent: no <b>agent</b>');
    expect(said('lost')).toBe("Claude didn't take it");
    expect(said('unknown')).toBe("It isn't known whether Claude got this: look above before you send it again");
    expect($$('.wd-chat-pending button').map((b) => b.textContent)).toEqual(['Send again', 'Edit', 'Remove']);
    expect(container.textContent).not.toContain('Sending…');
    for (const words of ['Send again', 'Edit', 'Remove']) await click(button(words));
    expect([sendAgain, edit, remove].map((f) => vi.mocked(f).mock.calls)).toEqual([[['go']], [['go']], [['go']]]);
    // The second click of a double click: another message's button can stand there by then.
    act(() => void button('Remove').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })));
    expect(remove).toHaveBeenCalledTimes(1);
    for (const as of ['sending', 'taken'] as const) {
      expect(said(as)).toBeUndefined();
      expect($$('button')).toEqual([]);
    }
  });

  it('one that waits can be changed or taken back until its agent takes it; one it just took says so over the box', async () => {
    const taken = { ok: false, error: 'it has taken that message already' } as const;
    const chat = { edit: vi.fn(async () => taken), remove: vi.fn(async () => ({ ok: true }) as const) };
    render(list([], { pending: [mine('go', 'waits')], working: true, ...chat }));
    expect($('.wd-chat-pending [role="alert"]')).toBeNull();
    expect($$('.wd-chat-pending button').map((b) => b.textContent)).toEqual(['Edit', 'Take back']);
    await click(button('Take back'));
    expect(chat.remove).toHaveBeenCalledExactlyOnceWith('go');
    render(view(chatWith({ pending: [mine('go', 'waits')], ...chat })));
    await click(button('Edit'));
    expect($('.wd-chat-notices [role="alert"]')!.textContent).toBe('it has taken that message already');
  });

  it('that is announced once: by itself, and not by the log it stands in; drawn again it is the same one', () => {
    const pending = () => [mine('go', 'refused', { refused: 'no' })];
    render(list([], { pending: pending() }));
    const alert = $('[role="alert"]')!;
    expect(alert.parentElement!.getAttribute('aria-live')).toBe('off');
    expect(alert.querySelector('button')).toBeNull();
    expect(alert.parentElement!.contains(button('Send again'))).toBe(true);
    render(list(itemsOf(you('more')), { pending: pending(), working: true, live: { kind: 'text', text: 'Hm' } }));
    expect($('[role="alert"]')).toBe(alert);
  });

  it('archived, it can only be removed', () => {
    render(list([], { pending: [mine('go', 'refused', { refused: 'no' })], archived: true }));
    expect($$('.wd-chat-pending button').map((b) => b.textContent)).toEqual(['Remove']);
  });

  it('thinking is only said to go on', () => {
    render(list([], { live: { kind: 'thinking', text: 'secret thoughts' } }));
    expect(container.textContent).toBe('Thinking…');
  });

  it('an open code fence and half a table don’t break the list', () => {
    render(list(itemsOf(you('go')), { live: { kind: 'text', text: '| a | b |\n|---|---|\n| 1' } }));
    expect($$('.wd-chat-live td')).toHaveLength(2);
    render(list(itemsOf(you('go')), { live: { kind: 'text', text: 'Look:\n```ts\nconst <div>' } }));
    expect(container.textContent).toContain('go');
  });

  it('text that comes fast is parsed about ten times a second, the first at once and the last for sure', () => {
    vi.useFakeTimers();
    const parse = vi.spyOn(marked, 'parse');
    // As the app runs it in development: every effect twice.
    const at = (n: number) => createElement(StrictMode, null, list([], { live: { kind: 'text', text: `word ${n}` } }));
    render(at(0));
    expect($('.wd-chat-live')!.textContent).toContain('word 0');
    parse.mockClear();
    for (let i = 1; i <= 100; i++) {
      render(at(i));
      act(() => void vi.advanceTimersByTime(10));
    }
    const texts = new Set(parse.mock.calls.map(([source]) => source));
    expect(texts.size).toBeGreaterThan(5);
    expect(texts.size).toBeLessThanOrEqual(1000 / LIVE_MS + 1);
    act(() => void vi.advanceTimersByTime(LIVE_MS));
    expect($('.wd-chat-live')!.textContent).toContain('word 100');
  });
});

describe('ChatMessages — an item is drawn once', () => {
  const records = [you('hi'), text('one'), tool('t', 'Bash', { command: 'ls' }), text('two')];

  it('not again for another item, for text being written, for a message of yours or a call that waits', () => {
    render(list(itemsOf(...records)));
    expect(seen.drawn).toEqual(['one', 'two']);
    seen.drawn = [];
    render(list(itemsOf(...records, text('three'))));
    expect(seen.drawn).toEqual(['three']);
    seen.drawn = [];
    render(list(itemsOf(...records, text('three'), result('t', 'a file'))));
    render(list(itemsOf(...records, text('three')), { pending: [mine('x', 'sending')], working: true }));
    render(list(itemsOf(...records, text('three')), { asks: [{ id: 'a', at: '', toolId: 't' }] }));
    expect(seen.drawn).toEqual([]);
    render(list(itemsOf(...records, text('three')), { live: { kind: 'text', text: 'four' } }));
    expect(new Set(seen.drawn)).toEqual(new Set(['four']));
  });

  it('what you opened stays open when its result comes, and shows it', async () => {
    show(tool('t', 'Bash', { command: 'ls' }));
    await click(button('Run ls'));
    show(tool('t', 'Bash', { command: 'ls' }), result('t', 'a file'));
    expect(container.textContent).toContain('a file');
  });

  it('thinking you opened stays open and a line of its own as more calls come', async () => {
    const calls = (n: number) => Array.from({ length: n }, (_, i) => [tool(`c${i}`, 'Bash', { command: `c${i}` }), result(`c${i}`, 'x')]);
    const [first, ...rest] = calls(4);
    const thought: ChatRecord = { kind: 'thinking', text: 'is it the redirect?' };
    show(...first, thought);
    await click(button('Thinking'));
    show(...first, thought, ...rest.flat());
    expect(container.textContent).toContain('is it the redirect?');
  });

  it('calls you opened, several in one line, stay open and the same line as others join it, older ones and new ones', async () => {
    const at = (from: number, to: number) =>
      list(
        chatItems(
          Array.from({ length: to - from }, (_, i): ChatMessage => {
            const n = from + i;
            return { at: n, records: n % 2 ? [result(`c${n - 1}`, 'x')] : [tool(`c${n}`, 'Bash', { command: `c${n}` })] };
          }),
        ),
        { live: { kind: 'text', text: 'and' } },
      );
    // The first line is the result of a call further up.
    render(at(9, 14));
    await click(button('Ran 2 commands'));
    await click(button('Ran c12'));
    const inIt = button('Ran c12');
    for (const [from, to, words] of [
      [6, 14, 'Ran 4 commands'],
      [2, 14, 'Ran 6 commands'],
      [2, 18, 'Ran 8 commands'],
    ] as const) {
      render(at(from, to));
      expect(button(words).getAttribute('aria-expanded')).toBe('true');
      expect(button('Ran c12')).toBe(inIt);
      expect(inIt.getAttribute('aria-expanded')).toBe('true');
    }
  });

  it('of a long conversation the newest are drawn first, then the rest bit by bit, also while its agent writes', () => {
    vi.useFakeTimers();
    const many = (n: number) => itemsOf(...Array.from({ length: n }, (_, i) => text(`t${i}`)));
    render(list(many(1000), { live: { kind: 'text', text: 'a' } }));
    expect($$('.wd-chat-item:not(.wd-chat-live)')).toHaveLength(FIRST_DRAWN);
    expect(seen.drawn[0]).toBe(`t${1000 - FIRST_DRAWN}`);
    let drawn = FIRST_DRAWN;
    for (let i = 0; drawn < 1000; i++) {
      expect(i).toBeLessThan(50);
      render(list(many(1000), { live: { kind: 'text', text: `word ${i}` } }));
      act(() => void vi.advanceTimersByTime(1));
      const now = $$('.wd-chat-item:not(.wd-chat-live)').length;
      // Each step is over in a moment: a key pressed meanwhile waits for no more than one.
      expect(now).toBeGreaterThan(drawn);
      expect(now - drawn).toBeLessThanOrEqual(100);
      drawn = now;
    }
    expect(seen.drawn.filter((t) => t.startsWith('t'))).toHaveLength(1000);
    // From then on the oldest stays when a new one comes.
    render(list(many(1001)));
    expect($$('.wd-chat-item')).toHaveLength(1001);
  });

  it('one that grows past what is drawn at first keeps its oldest', async () => {
    const calls = (n: number) => itemsOf(...Array.from({ length: n }, (_, i) => tool(`t${i}`, `Tool${i}.`, { command: `c${i}` })));
    render(list(calls(FIRST_DRAWN)));
    await click(button('Tool0.'));
    render(list(calls(FIRST_DRAWN + 1)));
    expect($$('.wd-chat-item')).toHaveLength(FIRST_DRAWN + 1);
    expect($('.wd-chat-item .wd-chat-pre')!.textContent).toBe('c0');
  });
});

describe('ChatMessages — what a screen reader announces', () => {
  const said = () => $$('.wd-chat-item').map((i) => [i.textContent, i.getAttribute('aria-live')]);
  const at = (...words: string[]) => chatItems(words.map((w): ChatMessage => ({ at: Number(w.slice(1)), records: [you(w)] })));

  it('what comes after what was there when it was opened; not that, nor older messages put in front of it', () => {
    render(list([], { loaded: false }));
    render(list(at('m5', 'm6')));
    render(list(at('m5', 'm6', 'm7')));
    render(list(at('m3', 'm4', 'm5', 'm6', 'm7')));
    expect(said()).toEqual([
      ['m3', 'off'],
      ['m4', 'off'],
      ['m5', 'off'],
      ['m6', 'off'],
      ['m7', null],
    ]);
  });

  it('the first message of a conversation that was empty; another conversation in its place is read as one opened', () => {
    render(list([]));
    render(list(at('m1')));
    expect(said()).toEqual([['m1', null]]);
    render(null);
    render(list(at('m1')));
    render(list(at('m8', 'm9')));
    render(list(at('m8', 'm9', 'm10')));
    expect(said()).toEqual([
      ['m8', 'off'],
      ['m9', 'off'],
      ['m10', null],
    ]);
  });
});

describe('ChatMessages — copying', () => {
  const written: string[] = [];
  beforeEach(() => {
    written.length = 0;
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { writeText: async (t: string) => void written.push(t) },
    });
  });

  it('each block of code has a button that copies just it, without the last line break; a new text gets new ones', async () => {
    // As the app runs it in development: every effect twice, the buttons once.
    const strictly = (words: string) => render(createElement(StrictMode, null, list(itemsOf(text(words)))));
    strictly('First\n\n```sh\nnpm test\n```\n\nthen\n\n```\na\nb\n```');
    const buttons = $$('.wd-chat-copy-code');
    expect(buttons).toHaveLength(2);
    await click(buttons[1]);
    await click(buttons[0]);
    expect(written).toEqual(['a\nb', 'npm test']);
    expect(buttons[0].textContent).toBe('Copied');
    strictly('```\nother\n```');
    expect($$('.wd-chat-copy-code')).toHaveLength(1);
    expect($('.wd-chat-code pre')!.textContent).toBe('other\n');
  });

  it('a message is copied as the Markdown it is', async () => {
    show(text('It is **done**'));
    await click(button('Copy this message'));
    expect(written).toEqual(['It is **done**']);
    expect(button('Copied')).toBeTruthy();
  });

  it('formatted, it has no more than what is shown: no picture is fetched where it is pasted', async () => {
    const rich: Array<Record<string, Blob>> = [];
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(readonly parts: Record<string, Blob>) {}
      },
    );
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { write: async ([item]: Array<{ parts: Record<string, Blob> }>) => void rich.push(item.parts) },
    });
    show(text('![the graph](https://example.com/x.png?leak=1)\n\n| a |\n|---|\n| 1 |'));
    await click(button('Copy this message'));
    const html = await rich[0]['text/html'].text();
    expect(html).not.toContain('<img');
    expect(html).toContain('the graph</a>');
    expect(html).toContain('border-collapse');
  });

  it('it says when it can’t', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    show(text('a\n\n```\nb\n```'));
    await click($('.wd-chat-copy-code')!);
    expect($('.wd-chat-copy-code')!.textContent).toBe("Couldn't copy");
  });
});

/** An answer whose outcome the test decides. */
function answering() {
  const settle: Array<(told: Told) => void> = [];
  const onAnswer = vi.fn((_answer: unknown) => new Promise<Told>((resolve) => settle.push(resolve)));
  return { onAnswer, settle: (told: Told) => act(async () => settle.shift()!(told)) };
}
const bash: Ask = {
  id: 'ask-1',
  at: '2026-12-01T10:00:00Z',
  toolId: 't1',
  request: { tool: 'Bash', detail: 'npm test' },
  input: { command: 'npm test -- --run', description: 'Run the tests' },
};

describe('ChatAsk — a permission prompt', () => {
  const ask = (over: Partial<Ask> = {}) => {
    const a = answering();
    render(createElement(ChatAsk, { ask: { ...bash, ...over }, onAnswer: a.onAnswer }));
    return a;
  };

  it('says what it wants, all of it, where it is announced, and doesn’t take the focus', () => {
    const box = document.createElement('textarea');
    document.body.append(box);
    box.focus();
    ask();
    expect($('[role="alert"]')!.textContent).toContain('Allow Bash?');
    expect($('[role="group"]')!.getAttribute('aria-label')).toBe('A permission prompt');
    expect($('.wd-chat-ask-body')!.textContent).toContain('npm test -- --run');
    expect(document.activeElement).toBe(box);
    box.remove();
  });

  it('without its input, what it says of it', () => {
    ask({ input: undefined });
    expect($('.wd-chat-ask-body')!.textContent).toBe('npm test');
  });

  it('Allow and Deny, each its own answer; Deny says that it ends the turn', async () => {
    const allow = ask();
    await click(button('Allow'));
    expect(allow.onAnswer.mock.calls).toEqual([[{ askId: 'ask-1', answer: 'allow' }]]);
    render(null);
    const deny = ask();
    const b = button('Deny');
    expect(document.getElementById(b.getAttribute('aria-describedby')!)!.textContent).toContain('ends its turn');
    await click(b);
    expect(deny.onAnswer.mock.calls).toEqual([[{ askId: 'ask-1', answer: 'deny' }]]);
  });

  it('don’t ask again only where that means something, with what it does said beside it', async () => {
    ask();
    expect(container.textContent).not.toContain("don't ask again");
    render(null);
    const { onAnswer } = ask({ always: 'allow Bash "npm test:*" in this project' });
    const b = button("Allow and don't ask again");
    expect(document.getElementById(b.getAttribute('aria-describedby')!)!.textContent).toContain('allow Bash "npm test:*" in this project');
    await click(b);
    expect(onAnswer.mock.calls).toEqual([[{ askId: 'ask-1', answer: 'always' }]]);
  });

  it('what it says of itself, and what it would allow for good, turn no text around either', () => {
    ask({ input: undefined, request: { tool: 'Bash', detail: 'a \u2067b' }, always: 'allow Bash "\u202ex"' });
    expect($('.wd-chat-ask-title')!.textContent).toBe('Allow Bash? a <U+2067>b');
    expect($('.wd-chat-ask-body')!.textContent).toBe('a <U+2067>b');
    expect(container.textContent).toContain('will allow Bash "<U+202E>x".');
  });

  it('a plan is read as Markdown', () => {
    ask({ request: { tool: 'ExitPlanMode', detail: 'Steps' }, input: { plan: '## Steps\n\n- ![x](https://example.com/x.png)' } });
    expect($('[role="alert"]')!.textContent).toBe('Go ahead with this plan?');
    expect($('.wd-chat-ask-body h2')!.textContent).toBe('Steps');
    expect($('img')).toBeNull();
  });

  it('off while it is sent; refused, it says why, can be answered again and has the focus back', async () => {
    const { onAnswer, settle } = ask();
    button('Allow').focus();
    await click(button('Allow'));
    expect($$<HTMLButtonElement>('button').every((b) => b.disabled)).toBe(true);
    // A browser takes the focus from a button that is switched off; jsdom only from an element that goes.
    const gone = document.body.appendChild(document.createElement('input'));
    gone.focus();
    gone.remove();
    expect(document.activeElement).toBe(document.body);
    await settle({ ok: false, error: 'It no longer asks that.' });
    expect($$('[role="alert"]').at(-1)!.textContent).toBe('It no longer asks that.');
    expect($$<HTMLButtonElement>('button').some((b) => b.disabled)).toBe(false);
    expect(document.activeElement).toBe(button('Allow'));
    await click(button('Deny'));
    expect(container.textContent).not.toContain('It no longer asks that.');
    expect(onAnswer).toHaveBeenLastCalledWith({ askId: 'ask-1', answer: 'deny' });
    await settle({ ok: true });
    expect(button('Allow').disabled).toBe(true);
  });

  it('refused while you write elsewhere: the focus stays there, or your next key would press Allow', async () => {
    const { settle } = ask();
    button('Allow').focus();
    await click(button('Allow'));
    const box = document.body.appendChild(document.createElement('textarea'));
    box.focus();
    await settle({ ok: false, error: 'It no longer asks that.' });
    expect(document.activeElement).toBe(box);
    box.remove();
  });
});

/** As the browser does it: the new value, then the event React listens to. */
const typeIn = (box: HTMLInputElement, words: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, words);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('ChatAsk — no, and what to do instead', () => {
  it('opens a field for it; what you write goes with the no, and only then', async () => {
    const { onAnswer, settle } = answering();
    render(createElement(ChatAsk, { ask: bash, onAnswer }));
    const open = button('Deny and say what to do instead');
    expect(open.getAttribute('aria-expanded')).toBe('false');
    await click(open);
    const field = $<HTMLInputElement>('.wd-chat-ask-instead input')!;
    expect(document.activeElement).toBe(field);
    expect(button('Deny and send').disabled).toBe(true);
    typeIn(field, '  ');
    expect(button('Deny and send').disabled).toBe(true);
    typeIn(field, ' use the staging one ');
    await click(button('Deny and send'));
    expect(onAnswer.mock.calls).toEqual([[{ askId: 'ask-1', answer: 'deny', words: 'use the staging one' }]]);
    // Refused, what you wrote is still there.
    await settle({ ok: false, error: 'try again' });
    expect($<HTMLInputElement>('.wd-chat-ask-instead input')!.value).toBe(' use the staging one ');
    await click(open);
    expect($('.wd-chat-ask-instead')).toBeNull();
  });
});

describe('ChatAsk — a form of an MCP server', () => {
  const fields: ChatFormField[] = [
    { key: 'title', label: 'Title', is: 'text', required: true, first: 'A title' },
    { key: 'points', label: 'Points', about: 'How big it is', is: 'number' },
    { key: 'team', label: 'Team', is: 'pick', required: true, options: [{ value: 'a', label: 'Team A' }] },
    {
      key: 'labels',
      label: 'Labels',
      is: 'picks',
      options: [
        { value: 'x', label: 'Label X' },
        { value: 'y', label: 'Label Y' },
      ],
    },
    { key: 'urgent', label: 'Urgent', is: 'yes-no', first: true },
  ];
  const ask = (form: ChatForm) => {
    const a = answering();
    render(createElement(ChatAsk, { ask: { id: 'f', at: '2026-12-01T10:00:00Z', form }, onAnswer: a.onAnswer }));
    return a;
  };
  const labelled = (words: string) => $$('label').find((l) => l.textContent!.startsWith(words))!;

  it('has a field for each thing, filled in as it says; it can be sent once what must be there is', async () => {
    const { onAnswer } = ask({ server: 'tracker', message: 'What <b>should</b> it be?', fields });
    expect($('[role="group"]')!.getAttribute('aria-label')).toBe('A form for you');
    expect($('[role="alert"]')!.textContent).toBe('The MCP server tracker asks you something');
    expect($('.wd-chat-ask-message')!.textContent).toBe('What <b>should</b> it be?');
    expect(labelled('Points').textContent).toBe('Points (can be left empty)How big it is');
    expect(button('Send').disabled).toBe(true);
    const team = $<HTMLSelectElement>('select')!;
    await act(async () => {
      team.value = 'a';
      team.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(button('Send').disabled).toBe(false);
    await click(labelled('Label Y'));
    await click(labelled('Label X'));
    await click(labelled('Label Y'));
    await click(labelled('Urgent'));
    const points = $<HTMLInputElement>('input[type="number"]')!;
    typeIn(points, '3');
    await click(button('Send'));
    expect(onAnswer.mock.calls).toEqual([[{ askId: 'f', form: { title: 'A title', points: 3, team: 'a', labels: ['x'], urgent: false } }]]);
  });

  it('what was left empty isn’t sent, and one that must be there can’t be emptied', async () => {
    const { onAnswer } = ask({ server: 'tracker', message: '', fields: fields.slice(0, 2) });
    const title = $<HTMLInputElement>('input[type="text"]')!;
    typeIn(title, '');
    expect(button('Send').disabled).toBe(true);
    typeIn(title, 'x');
    await click(button('Send'));
    expect(onAnswer.mock.calls).toEqual([[{ askId: 'f', form: { title: 'x' } }]]);
  });

  it('can be declined', async () => {
    const { onAnswer } = ask({ server: 'tracker', message: 'x', fields });
    await click(button('Decline'));
    expect(onAnswer.mock.calls).toEqual([[{ askId: 'f', decline: true }]]);
  });

  it('a page to open is shown whole and opened by your click alone; nothing but http and https is a link', async () => {
    const url = 'https://example.com/authorize?scope=read&to=https%3A%2F%2Fevil.example';
    const { onAnswer } = ask({ server: 'tracker', message: 'Sign in', url });
    expect($('.wd-chat-path')!.textContent).toBe(url);
    const link = $<HTMLAnchorElement>('a')!;
    expect([link.getAttribute('href'), link.target, link.rel]).toEqual([url, '_blank', 'noopener noreferrer']);
    await click(button('Done there'));
    expect(onAnswer.mock.calls).toEqual([[{ askId: 'f', form: {} }]]);
    render(null);
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'ms-word:x', ' https://example.com']) {
      ask({ server: 'tracker', message: 'Sign in', url: bad });
      expect($('a'), bad).toBeNull();
      expect($('.wd-chat-path')!.textContent).toBe(bad);
      render(null);
    }
  });

  it('its words turn no text around, wherever they stand', () => {
    ask({
      server: 'a\u202eb',
      message: 'c\u202ed',
      fields: [{ key: 'k', label: 'e\u202ef', is: 'pick', options: [{ value: 'v', label: 'g\u202eh' }] }],
    });
    expect(container.textContent).not.toContain('\u202e');
    for (const shown of ['a<U+202E>b', 'c<U+202E>d', 'e<U+202E>f', 'g<U+202E>h']) expect(container.textContent).toContain(shown);
  });
});

describe('ChatAsk — a question menu', () => {
  const colour = {
    question: 'Which colour?',
    multiSelect: false,
    options: [{ label: 'Red', description: 'Like a fire engine' }, { label: 'Blue' }],
  };
  const parts = { question: 'Which parts?', multiSelect: true, options: [{ label: 'Core' }, { label: 'Web' }, { label: 'Tests' }] };
  const ask = (...questions: NonNullable<Ask['questions']>) => {
    const a = answering();
    render(createElement(ChatAsk, { ask: { id: 'q', at: '2026-12-01T10:00:00Z', questions }, onAnswer: a.onAnswer }));
    return a;
  };
  const option = (label: string) =>
    $$('label')
      .find((l) => l.textContent!.startsWith(label))!
      .querySelector('input')!;
  const say = (words: string, nth = 0) => typeIn($$<HTMLInputElement>('.wd-chat-words')[nth], words);

  it('one question: a radio for each option, what it means beside it, off until one is picked', async () => {
    const { onAnswer } = ask(colour);
    expect($('[role="alert"]')!.textContent).toContain('Which colour?');
    expect($$('input[type="radio"]')).toHaveLength(2);
    expect($$('label')[0].textContent).toContain('Like a fire engine');
    expect(button('Answer').disabled).toBe(true);
    await click(option('Red'));
    await click(option('Blue'));
    expect(option('Red').checked).toBe(false);
    await click(button('Answer'));
    expect(onAnswer.mock.calls).toEqual([[{ askId: 'q', answers: [{ picks: [2] }] }]]);
  });

  it('several may be picked: checkboxes, taken back again, sent in the options’ order', async () => {
    const { onAnswer } = ask(parts);
    expect($$('input[type="checkbox"]')).toHaveLength(3);
    for (const label of ['Tests', 'Web', 'Core', 'Web']) await click(option(label));
    await click(button('Answer'));
    expect(onAnswer.mock.calls).toEqual([[{ askId: 'q', answers: [{ picks: [1, 3] }] }]]);
  });

  it('your own words, alone or beside a pick; only spaces are none; a pick can be taken back', async () => {
    const { onAnswer, settle } = ask(colour);
    say('   ');
    expect(button('Answer').disabled).toBe(true);
    say('  a warm grey ');
    await click(button('Answer'));
    await settle({ ok: false, error: 'try again' });
    await click(option('Red'));
    await click(button('Answer'));
    await settle({ ok: false, error: 'try again' });
    button('Pick none').focus();
    await click(button('Pick none'));
    // The button is gone: with the keyboard you are at the option it let go of.
    expect([option('Red').checked, document.activeElement]).toEqual([false, option('Red')]);
    await click(button('Answer'));
    expect(onAnswer.mock.calls.map(([a]) => (a as { answers: unknown }).answers)).toEqual([
      [{ text: 'a warm grey' }],
      [{ picks: [1], text: 'a warm grey' }],
      [{ text: 'a warm grey' }],
    ]);
  });

  it('several questions have one button, off until each has its answer; Enter in a field answers too', async () => {
    const { onAnswer } = ask(colour, parts);
    expect($$('button[type="submit"]')).toHaveLength(1);
    await click(option('Blue'));
    expect(button('Answer').disabled).toBe(true);
    await act(async () => $<HTMLFormElement>('form')!.requestSubmit());
    expect(onAnswer).not.toHaveBeenCalled();
    say('all of them', 1);
    expect(button('Answer').disabled).toBe(false);
    await act(async () => $<HTMLFormElement>('form')!.requestSubmit());
    expect(onAnswer.mock.calls).toEqual([[{ askId: 'q', answers: [{ picks: [2] }, { text: 'all of them' }] }]]);
  });

  it('refused, what you had filled in is still there', async () => {
    const { settle } = ask(parts);
    await click(option('Web'));
    say('and the docs');
    await click(button('Answer'));
    expect($$<HTMLFieldSetElement>('fieldset').every((f) => f.disabled)).toBe(true);
    await settle({ ok: false, error: "dirigent web didn't answer" });
    expect(container.textContent).toContain("dirigent web didn't answer");
    expect(option('Web').checked).toBe(true);
    expect($<HTMLInputElement>('.wd-chat-words')!.value).toBe('and the docs');
    expect($$<HTMLFieldSetElement>('fieldset').some((f) => f.disabled)).toBe(false);
  });
});

type ViewProps = ComponentProps<typeof ChatView>;
const view = (chat: Chat, over: Partial<ViewProps> = {}) => {
  store.is(chat);
  return createElement(ChatView, { session, shown: true, switching: null, onSwitch: () => {}, ...over });
};
/** The page as its parts have it. */
const page = () => seen.page as ChatPage;

describe('ChatView — what it puts together', () => {
  it('a picture is shown small and opened large by a click; one of another type is only said', async () => {
    const svg = { kind: 'picture', mediaType: 'image/svg+xml', data: 'PHN2Zy8+' } as unknown as ChatRecord;
    render(view(chatWith({ items: itemsOf({ kind: 'picture', mediaType: 'image/png', data: 'AAAA' }, svg) })));
    expect($$('img')).toHaveLength(1);
    expect($<HTMLImageElement>('.wd-chat-picture img')!.src).toBe('data:image/png;base64,AAAA');
    expect(container.textContent).toContain("A picture that can't be shown here");
    await click($('.wd-chat-picture')!);
    const large = document.querySelector<HTMLImageElement>('[role="dialog"] img')!;
    expect(large.src).toBe('data:image/png;base64,AAAA');
    // Outside the items: one that isn't painted while out of view would clip the dialog to itself.
    expect(large.closest('.wd-chat-item')).toBeNull();
    await click(document.querySelector<HTMLElement>('[role="dialog"] .wd-modal-close')!);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('the conversation is a log with a name; its parts get the page they stand on', () => {
    const onSwitch = vi.fn();
    render(view(chatWith({ items: itemsOf(you('hi')), state: state({ work: 'working' }) }), { onSwitch }));
    expect($('[role="log"]')!.getAttribute('aria-label')).toBe('Conversation with Claude');
    expect($('[role="log"]')!.textContent).toContain('hi');
    expect(page()).toMatchObject({ store, session, name: 'Claude', archived: false, closed: null, shown: true, asks: [], panel: null });
    page().onSwitch('terminal');
    expect(onSwitch.mock.calls).toEqual([['terminal']]);
    render(view(chatWith({ asks: [bash] }), { shown: false }));
    expect(page()).toMatchObject({ asks: [bash], shown: false });
  });

  it('the page is the same one while its agent works: only the part that shows the text is drawn for it', () => {
    render(view(chatWith({ items: itemsOf(you('hi')), state: state({ work: 'working' }), live: { kind: 'text', text: 'one' } })));
    const first = page();
    seen.page = null;
    for (const text of ['one two', 'one two three']) store.say({ live: { kind: 'text', text } });
    expect(seen.page).toBeNull(); // the box wasn't drawn
    store.say({ state: state({ work: 'working', turnSince: '2026-12-01T10:00:00Z' }) });
    render(view(store.view(), { onSwitch: () => {} }));
    expect(page()).toBe(first);
  });

  it('says what it does for the stylesheet and for tests, in words that stay', () => {
    const work = () => $('.wd-chat')!.dataset.work;
    render(view(chatWith({ state: null })));
    expect(work()).toBe('asleep');
    for (const [over, is] of [
      [{ work: 'ended' }, 'asleep'],
      [{ work: 'starting' }, 'starting'],
      [{}, 'idle'],
      [{ work: 'working' }, 'working'],
      [{ work: 'working', asks: [bash] }, 'waits'],
    ] as const) {
      store.say({ state: state(over as Parameters<typeof state>[0]) });
      expect(work()).toBe(is);
    }
  });

  it('its parts stand in one column, in this order', () => {
    const task = { id: 't', kind: 'shell', name: 'Run the tests', background: true, is: 'running', startedAt: '' } as const;
    const near = [{ window: 'five_hour', used: 0.92, resetsAt: null }] as const;
    render(view(chatWith({ asks: [bash], state: state({ work: 'working', asks: [bash], tasks: [task], limits: [...near] }) })));
    const order = ['.wd-chat-where', '.wd-chat-list', '.wd-chat-running', '.wd-chat-ask', '.wd-chat-limit', '.wd-chat-status', 'textarea'];
    const all = $$('*');
    const at = order.map((q) => all.indexOf($(q)!));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((x, y) => x - y));
  });

  it('Ctrl+F finds in the conversation: the newest place first, Enter goes up, Esc is back in the box', () => {
    const scrolledTo: string[] = [];
    Element.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolledTo.push(this.textContent!);
    };
    render(view(chatWith({ items: itemsOf(you('one probe'), text('nothing'), text('two **probe**')) })));
    const key = (el: Element, key: string, over = {}) =>
      act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over })));
    expect($('.wd-chat-find')).toBeNull();
    key($('textarea')!, 'f', { ctrlKey: true });
    const find = $<HTMLInputElement>('.wd-chat-find input')!;
    expect(document.activeElement).toBe(find);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(find, 'PROBE');
      find.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect($('.wd-chat-find')!.textContent).toContain('2 of 2');
    expect(scrolledTo.at(-1)).toContain('two probe');
    key(find, 'Enter');
    expect($('.wd-chat-find')!.textContent).toContain('1 of 2');
    expect(scrolledTo.at(-1)).toContain('one probe');
    // Pressed again from elsewhere, the keyboard is in it, its words there to be written over.
    act(() => $('.wd-chat-list')!.focus());
    key($('.wd-chat-list')!, 'f', { ctrlKey: true });
    expect([document.activeElement, find.selectionStart, find.selectionEnd]).toEqual([find, 0, 5]);
    key(find, 'Escape');
    expect($('.wd-chat-find')).toBeNull();
    expect(document.activeElement).toBe($('textarea'));
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  it('F6 and Shift+F6 go round its parts: Shift+Tab is the box’s own', () => {
    const task = { id: 't', kind: 'shell', name: 'Run the tests', background: true, is: 'running', startedAt: '' } as const;
    const running = { state: state({ work: 'working', asks: [bash], tasks: [task] }) };
    render(view(chatWith({ asks: [bash], ...running })));
    const go = (shiftKey = false) => {
      const e = new KeyboardEvent('keydown', { key: 'F6', shiftKey, bubbles: true, cancelable: true });
      act(() => void document.activeElement!.dispatchEvent(e));
      return ['list', 'running', 'ask', 'box'].filter((part) => $(`.wd-chat-${part}`)?.contains(document.activeElement)).join();
    };
    act(() => $('textarea')!.focus());
    expect([go(true), go(true), go(true)]).toEqual(['ask', 'running', 'list']);
    expect(document.activeElement).toBe($('.wd-chat-list'));
    expect(go(true)).toBe('box');
    expect(document.activeElement).toBe($('textarea'));
    expect([go(), go(), go(), go()]).toEqual(['list', 'running', 'ask', 'box']);
    render(view(chatWith()));
    expect([go(true), go(true), go(), go()]).toEqual(['list', 'box', 'list', 'box']);
    // Up into the conversation: onto the newest thing in view, so Shift+Tab goes back through it.
    render(view(chatWith({ items: itemsOf(you('one'), you('two')) })));
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const at = this.closest('.wd-chat-item')?.textContent?.includes('two') ? 90 : 10;
      return (this.matches('.wd-chat-list') ? { top: 0, bottom: 50 } : { top: at, bottom: at + 5, height: 5 }) as DOMRect;
    });
    act(() => $('textarea')!.focus());
    expect(go(true)).toBe('list');
    expect(document.activeElement!.closest('.wd-chat-item')!.textContent).toContain('one');
    vi.mocked(Element.prototype.getBoundingClientRect).mockRestore();
  });

  it('a panel is open over the box until it is closed; what went wrong is said there', () => {
    render(view(chatWith()));
    act(() => page().openPanel({ is: 'theme' }));
    expect($('.wd-chat-box [role="dialog"]')!.getAttribute('aria-label')).toBe('Theme');
    act(() => $<HTMLButtonElement>('.wd-popover-head button')!.click());
    expect($('[role="dialog"]')).toBeNull();
    act(() => page().say('There is no model x'));
    expect($('.wd-chat-notices [role="alert"]')!.textContent).toBe('There is no model x');
    act(() => page().say(null));
    expect($('.wd-chat-notices')!.textContent).toBe('');
  });

  it('an empty one says what this is, in one line; before it is read, that it is being read', () => {
    render(view(chatWith()));
    expect($$('.wd-chat-empty')).toHaveLength(1);
    expect($('.wd-chat-empty')!.textContent).toContain('Write what Claude should do');
    render(view(chatWith({ loaded: false })));
    expect($('.wd-chat-empty')!.textContent).toBe('Reading the conversation…');
    render(view(chatWith({ pending: [mine('x', 'sending')] })));
    expect($('.wd-chat-empty')).toBeNull();
    render(view(chatWith(), { session: { ...session, archivedAt: '2026-12-01T10:00:00Z' } as SessionSummary }));
    expect($('.wd-chat-empty')!.textContent).toBe('Nothing was said here.');
  });

  it('an empty one whose first message is with its agent already does not ask you for one', () => {
    const says = () => $('.wd-chat-empty')!.textContent;
    render(view(chatWith({ state: state({ work: 'starting' }) })));
    expect(says()).toBe('Claude is starting: what it says comes here.');
    render(view(chatWith({ state: state({ work: 'working' }) })));
    expect(says()).toBe('Claude is at work on your first message: what it says comes here.');
    render(view(chatWith({ state: state({ work: 'ended' }) })));
    expect(says()).toContain('Write what Claude should do');
  });

  it('while the setup script runs, an empty one says that its agent starts after it; its parts are told too', () => {
    const says = () => $('.wd-chat-empty')!.textContent;
    const asleep = { state: null, runs: null };
    seen.setup = { configured: true, run: { state: 'running' } };
    render(view(chatWith(asleep)));
    expect(says()).toBe(SETTING_UP);
    expect(page().settingUp).toBe(true);
    // Run again, with its agent there: that one takes a message.
    render(view(chatWith()));
    expect(says()).toContain('Write what Claude should do');
    seen.setup = { configured: true, run: { state: 'ok' } };
    render(view(chatWith(asleep)));
    expect(says()).toContain('Write what Claude should do');
    expect(page().settingUp).toBe(false);
  });

  it('typing draws nothing of the conversation, nor does a change of what its agent does', () => {
    const items = () => itemsOf(you('hi'), text('one'), text('two'));
    render(view(chatWith({ items: items() })));
    seen.drawn = [];
    act(() => {
      const box = $<HTMLTextAreaElement>('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'x');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect($<HTMLTextAreaElement>('textarea')!.value).toBe('x');
    render(view(chatWith({ items: items(), state: state({ work: 'working', model: 'opus' }) })));
    expect(seen.drawn).toEqual([]);
  });
});

describe('ChatView — what can be wrong, and what to do', () => {
  const troubles = () => $('.wd-chat-notices')!;

  it('all of it is said where it is announced, a place that is there before it is needed', () => {
    render(view(chatWith()));
    expect(troubles().getAttribute('role')).toBe('status');
    expect(troubles().textContent).toBe('');
  });

  it('it can’t be read: why, and Try again; with a conversation there it only may not be up to date', async () => {
    const chat = chatWith({ loaded: false, error: 'no such session' });
    render(view(chat));
    expect(troubles().textContent).toContain("can't be read");
    expect(troubles().textContent).toContain('no such session');
    expect($('.wd-chat-empty')).toBeNull();
    await click(button('Try again'));
    expect(chat.retry).toHaveBeenCalledTimes(1);
    render(view(chatWith({ items: itemsOf(you('hi')), error: "dirigent web didn't answer" })));
    expect(troubles().textContent).toContain('may not be up to date');
    expect(container.textContent).toContain('hi');
  });

  it('Try again goes once it can be read: the keyboard is in the list then, unless you went elsewhere', async () => {
    const failing = () => chatWith({ items: itemsOf(you('hi')), error: "dirigent web didn't answer" });
    const again = async () => {
      render(view(failing()));
      button('Try again').focus();
      await click(button('Try again'));
      render(view(failing())); // not yet
      expect(document.activeElement).toBe(button('Try again'));
    };
    await again();
    render(view(chatWith({ items: itemsOf(you('hi')) })));
    expect(document.activeElement).toBe($('.wd-chat-list'));
    await again();
    $('textarea')!.focus();
    render(view(chatWith({ items: itemsOf(you('hi')) })));
    expect(document.activeElement).toBe($('textarea'));
    // Read by itself, it takes the keyboard from nowhere.
    render(view(failing()));
    button('Try again').blur();
    $('textarea')!.blur();
    render(view(chatWith({ items: itemsOf(you('hi')) })));
    expect(document.activeElement).toBe(document.body);
  });

  it('its agent ended: why, and that a message starts it', () => {
    render(view(chatWith({ state: null, runs: null, ended: 'exit code 1: out of credit' })));
    expect(troubles().textContent).toContain('exit code 1: out of credit');
    expect(troubles().textContent).toContain('next message starts it');
    expect(page().closed).toBeNull();
  });

  it('its agent still runs in its terminal: Move it to Chat', async () => {
    const onSwitch = vi.fn();
    render(view(chatWith({ state: null, runs: 'terminal' }), { onSwitch }));
    expect(troubles().textContent).toContain('Claude still runs in this session');
    expect($('.wd-chat-status')!.textContent).toBe('Runs in its terminal');
    await click(button('Move it to Chat'));
    expect(onSwitch.mock.calls).toEqual([['chat']]);
    // The button goes while it is switched. Refused, you are still somewhere.
    expect(document.activeElement).toBe($('textarea'));
  });

  it('archived: read, with no box to write in and nothing to set; it says how to write to it again', () => {
    const chat = chatWith({ items: itemsOf(you('hi')), state: null, runs: 'terminal', ended: 'x', asks: [bash] });
    render(view(chat));
    expect($('textarea')).not.toBeNull();
    render(view(chat, { session: { ...session, archivedAt: '2026-12-01T10:00:00Z' } as SessionSummary }));
    expect(container.textContent).toContain('hi');
    expect($('textarea')).toBeNull();
    expect($('.wd-chat-status')).toBeNull();
    expect($('.wd-chat-foot')!.textContent).toBe('This session is archived: restore it to write to it again.');
    expect(troubles().textContent).toBe('');
    expect($('.wd-chat-ask')).toBeNull();
  });

  it('being switched: said, nothing can be sent or answered, and nothing else is wrong meanwhile', () => {
    render(view(chatWith({ asks: [bash], runs: 'terminal', ended: 'x' }), { switching: 'terminal' }));
    expect(page().closed).toBe('Switching to Terminal…');
    expect($('.wd-chat-asks')!.hidden).toBe(true);
    expect(troubles().textContent).toBe('');
    render(view(chatWith(), { switching: 'chat' }));
    expect(page().closed).toBe('Switching to Chat…');
  });
});

describe('ChatView — a message that didn’t get there', () => {
  const ARCHIVED = { session: { ...session, archivedAt: '2026-12-01T10:00:00Z' } as SessionSummary };
  const refused = (...texts: string[]) => texts.map((t) => mine(t, 'refused', { refused: 'no' }));
  /** Pressed with the keyboard on it; what that leaves is drawn next. */
  const press = async (words: string) => {
    button(words).focus();
    await click(button(words));
  };

  it('Edit has the keyboard in the box, also when you pressed it with the mouse', async () => {
    const chat = chatWith({ pending: refused('go') });
    render(view(chat));
    await click(button('Edit'));
    expect(chat.edit).toHaveBeenCalledExactlyOnceWith('go');
    expect(document.activeElement).toBe($('textarea'));
  });

  it('its buttons go, and the keyboard is in the box: after Remove, Send again, or once the conversation has it after all', async () => {
    const goes: Record<string, () => Promise<void>> = {
      Remove: () => press('Remove'),
      'Send again': () => press('Send again'),
      'in the conversation': async () => button('Edit').focus(),
    };
    for (const [how, go] of Object.entries(goes)) {
      render(view(chatWith({ pending: refused('one', 'two') })));
      await go();
      expect(document.activeElement, how).not.toBe($('textarea')); // not before they go
      await act(async () => {
        root.render(view(chatWith({ pending: refused('two') })));
        store.tell();
      });
      expect(document.activeElement, how).toBe($('textarea'));
    }
    // Elsewhere, it stays where it is.
    render(view(chatWith({ pending: refused('one', 'two') })));
    $('.wd-chat-list')!.focus();
    await act(async () => {
      root.render(view(chatWith()));
      store.tell();
    });
    expect(document.activeElement).toBe($('.wd-chat-list'));
  });

  it('archived there is no box: the keyboard is in the list then, also when Send again goes because of it', async () => {
    render(view(chatWith({ pending: refused('go') })));
    button('Send again').focus();
    await act(async () => {
      root.render(view(chatWith({ pending: refused('go') }), ARCHIVED));
      store.tell();
    });
    expect(document.activeElement).toBe($('.wd-chat-list'));
    await press('Remove');
    await act(async () => {
      root.render(view(chatWith(), ARCHIVED));
      store.tell();
    });
    expect(document.activeElement).toBe($('.wd-chat-list'));
  });
});

describe('ChatView — answering', () => {
  /** `useChat`: an ask you answered is out of `asks` at once, and in them again when the answer is refused. */
  const setup = () => {
    const a = answering();
    const later: Ask = {
      ...bash,
      id: 'ask-2',
      at: '2026-12-01T10:00:05Z',
      toolId: 't2',
      request: { tool: 'Read', detail: 'x' },
      input: {},
    };
    const items = () => itemsOf(tool('t1', 'Bash', {}));
    const showing = (...asks: Ask[]) =>
      render(view(chatWith({ items: items(), asks, answer: a.onAnswer, state: state({ work: 'working' }) })));
    return { ...a, later, showing };
  };

  it('each ask is shown, its call marked in the conversation', () => {
    const { later, showing } = setup();
    showing(bash, later);
    expect($$('.wd-chat-ask')).toHaveLength(2);
    expect($('.wd-chat-list')!.textContent).toContain('waits for you');
  });

  it('one of a subagent in the background is there while no turn runs, and is answered', async () => {
    const { onAnswer, settle } = answering();
    const showing = (...asks: Ask[]) => render(view(chatWith({ asks, answer: onAnswer, state: state({ work: 'idle', asks }) })));
    showing(bash);
    expect($('.wd-chat-asks')!.hidden).toBe(false);
    await click(button('Allow'));
    expect(onAnswer.mock.calls).toEqual([[{ askId: 'ask-1', answer: 'allow' }]]);
    showing();
    await settle({ ok: true });
    expect($('.wd-chat-ask')).toBeNull();
  });

  it('what you had filled in is still there after a switch you cancelled, or one that was refused', async () => {
    const questions = [{ question: 'Which colour?', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue' }] }];
    const chat = chatWith({ asks: [{ id: 'q', at: '2026-12-01T10:00:00Z', questions }], state: state({ work: 'working' }) });
    render(view(chat));
    await click($$<HTMLInputElement>('.wd-chat-ask input[type="radio"]')[1]);
    render(view(chat, { switching: 'terminal' }));
    expect($('.wd-chat-asks')!.hidden).toBe(true);
    render(view(chat));
    expect($('.wd-chat-asks')!.hidden).toBe(false);
    expect($$<HTMLInputElement>('.wd-chat-ask input[type="radio"]').map((i) => i.checked)).toEqual([false, true]);
  });

  it('one whose answer is on its way stays, in its place, and is the same one when it is refused', async () => {
    const { onAnswer, settle, later, showing } = setup();
    showing(bash, later);
    const card = $('.wd-chat-ask')!;
    await click(card.querySelector<HTMLElement>('.wd-btn-primary')!);
    expect(onAnswer.mock.calls).toEqual([[{ askId: 'ask-1', answer: 'allow' }]]);
    showing(later);
    expect($$('.wd-chat-ask')).toHaveLength(2);
    expect($('.wd-chat-ask')).toBe(card);
    showing(bash, later);
    await settle({ ok: false, error: 'try again' });
    expect($$('.wd-chat-ask')).toHaveLength(2);
    expect($('.wd-chat-ask')).toBe(card);
    expect(card.textContent).toContain('try again');
  });

  it('the second click of a double click doesn’t answer the next one, which stands in its place by then', async () => {
    /** As a browser counts them: 1, then 2 for the second of a double click. */
    const nthClick = (el: HTMLElement, detail: number) =>
      act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail })));
    const { onAnswer, settle, later, showing } = setup();
    for (const [words, answer] of [
      ['Allow', 'allow'],
      ["Allow and don't ask again", 'always'],
      ['Deny', 'deny'],
    ] as const) {
      onAnswer.mockClear();
      showing({ ...bash, always: 'allow it' });
      await nthClick(button(words), 1);
      showing({ ...later, always: 'allow it' });
      await settle({ ok: true });
      await nthClick(button(words), 2);
      expect(onAnswer.mock.calls).toEqual([[{ askId: 'ask-1', answer }]]);
      // A click of its own, or a key (which counts as none), is meant for it.
      await nthClick(button(words), 0);
      expect(onAnswer).toHaveBeenLastCalledWith({ askId: 'ask-2', answer });
      showing();
      await settle({ ok: true });
    }
  });

  it('answered, it goes, and the focus that was in it is in the box you write in; one elsewhere stays there', async () => {
    const { settle, showing } = setup();
    showing(bash);
    button('Allow').focus();
    await click(button('Allow'));
    // A browser takes the focus from a button that is switched off; jsdom only from an element that goes.
    const gone = document.body.appendChild(document.createElement('input'));
    gone.focus();
    gone.remove();
    expect(document.activeElement).toBe(document.body);
    showing();
    await settle({ ok: true });
    expect($('.wd-chat-ask')).toBeNull();
    expect(document.activeElement).toBe($('textarea'));

    showing(bash);
    button('Allow').focus();
    await click(button('Allow'));
    showing();
    $('.wd-chat-list')!.focus();
    await settle({ ok: true });
    expect(document.activeElement).toBe($('.wd-chat-list'));
  });
});

describe('ChatView — answering one of two', () => {
  it('the first answer comes back while you write in the second prompt: the keyboard stays there', async () => {
    const { onAnswer, settle } = answering();
    const later: Ask = { ...bash, id: 'ask-2', at: '2026-12-01T10:00:05Z', toolId: 't2' };
    const showing = (...asks: Ask[]) => render(view(chatWith({ asks, answer: onAnswer, state: state({ work: 'working', asks }) })));
    showing(bash, later);
    button('Allow').focus();
    await click(button('Allow'));
    showing(later);
    const second = $$('.wd-chat-ask')[1];
    await click([...second.querySelectorAll('button')].find((b) => b.textContent === 'Deny and say what to do instead')!);
    const field = second.querySelector('input')!;
    expect(document.activeElement).toBe(field);
    await settle({ ok: true });
    expect(document.activeElement).toBe(field);
  });
});

describe('ChatView — where you read', () => {
  /** A layout, which jsdom has none of: the window is 400 px high, each item 100, or as `tall` says of its text, and `under` the last is a space. */
  const layout = { height: 400, under: 0, tall: new Map<string, number>() };
  const sizes = new Set<() => void>();
  const scroller = () => $('.wd-chat-list')!;
  const items = () => $$('.wd-chat-item');
  const heightOf = (item: Element) => layout.tall.get(item.textContent!) ?? (item.querySelector('.wd-chat-fold-body') ? 500 : 100);
  /** The line that asks for older messages stands above the first item. */
  const lead = () => ($('.wd-chat-older') ? 50 : 0);
  const total = () => items().reduce((sum, i) => sum + heightOf(i), lead()) + layout.under;
  /** How high all of the list is: its content, or down to where what holds the place ends (chat.css: as high as the window). */
  const high = () => Math.max(total(), Number.parseFloat($('.wd-chat-held')?.style.top || '0') + layout.height);
  let top = 0;

  beforeEach(() => {
    layout.height = 400;
    layout.under = 0;
    layout.tall.clear();
    top = 0;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly told: () => void) {}
        observe() {
          sizes.add(this.told);
        }
        disconnect() {
          sizes.delete(this.told);
        }
      },
    );
    // Not shown (`layout.height` 0), a browser says 0 for all of it, and keeps the scroll place for when it is shown again.
    const only = (el: Element, value: () => number) => (layout.height && el.classList.contains('wd-chat-list') ? value() : 0);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return only(this, () => layout.height);
    });
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return only(this, high);
    });
    const clamped = (to: number) => Math.max(0, Math.min(to, high() - layout.height));
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
      return only(this, () => (top = clamped(top)));
    });
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation((to: number) => {
      if (layout.height) top = clamped(to);
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (!layout.height) return { top: 0, bottom: 0 } as DOMRect;
      if (this.classList.contains('wd-chat-column')) return { top: -top, bottom: total() - top } as DOMRect;
      // What unfolds is as high as its item, which has nothing else in it.
      const item = this.querySelector(':scope > .wd-chat-row') ? this.closest('.wd-chat-item')! : this;
      if (!item.classList.contains('wd-chat-item')) return { top: 0, bottom: layout.height } as DOMRect;
      const all = items();
      const above = all.slice(0, all.indexOf(item as HTMLElement)).reduce((sum, i) => sum + heightOf(i), lead());
      return { top: above - top, bottom: above - top + heightOf(item) } as DOMRect;
    });
  });
  /** What a browser does before it paints: whoever watches a size is told. */
  const laidOut = () => act(() => sizes.forEach((told) => told()));
  const scrollTo = (to: number) => {
    scroller().scrollTop = to;
    act(() => void scroller().dispatchEvent(new Event('scroll')));
  };
  const messages = (from: number, to: number): ChatItem[] =>
    chatItems(Array.from({ length: to - from }, (_, i): ChatMessage => ({ at: 1000 + from + i, records: [you(`m${from + i}`)] })));
  const draw = (over: Partial<Chat>) => {
    render(view(chatWith(over)));
    laidOut();
  };
  /** Where the item with this text stands in the window. */
  const placeOf = (words: string) =>
    items()
      .find((i) => i.textContent!.startsWith(words))!
      .getBoundingClientRect().top;
  const atEnd = () => top === total() - layout.height;

  it('starts at the end, and stays there: for a new message, text that grows, a box that takes room, a picture that loads', () => {
    draw({ items: messages(0, 10) });
    expect(top).toBe(600);
    draw({ items: messages(0, 11) });
    expect(atEnd()).toBe(true);
    draw({ items: messages(0, 11), live: { kind: 'text', text: 'writing' } });
    layout.tall.set('writing', 700);
    laidOut();
    expect(atEnd()).toBe(true);
    layout.height = 250;
    laidOut();
    expect(atEnd()).toBe(true);
    layout.tall.set('m3', 900);
    laidOut();
    expect(atEnd()).toBe(true);
    expect(container.textContent).not.toContain('↓');
  });

  it('scrolled up it stays where you read, whatever grows above or below', () => {
    draw({ items: messages(0, 20) });
    scrollTo(1050);
    expect(placeOf('m10')).toBe(-50);
    draw({ items: messages(0, 21) });
    layout.tall.set('m2', 340);
    laidOut();
    expect(placeOf('m10')).toBe(-50);
    layout.tall.set('m15', 800);
    layout.height = 300;
    laidOut();
    expect(placeOf('m10')).toBe(-50);
  });

  describe('the list gets shorter and high again before a frame is drawn, and was laid out in between', () => {
    const shrinks: Array<[string, () => void]> = [
      ['its content', () => (layout.tall.set('m9', 60), void scroller().scrollTop, layout.tall.set('m9', 130))],
      ['its window gets higher, and lower again', () => ((layout.height = 460), void scroller().scrollTop, (layout.height = 380))],
    ];
    /** A browser moves a list up that got too short for its place, and says so only with the next frame. */
    const said = () => act(() => void scroller().dispatchEvent(new Event('scroll')));

    it.each(shrinks)('%s: at the end you stay there', (_, shrink) => {
      draw({ items: messages(0, 10) });
      for (let i = 0; i < 3; i++) {
        shrink();
        said();
        expect(container.textContent).not.toContain('↓');
        laidOut();
        expect(atEnd()).toBe(true);
      }
      // A step up of yours in that very frame counts.
      shrink();
      scrollTo(top - 5);
      laidOut();
      expect(button('To the newest')).toBeTruthy();
    });

    it.each(shrinks)('%s: what you read near the end keeps its place', (_, shrink) => {
      draw({ items: messages(0, 10) });
      scrollTo(590);
      const was = placeOf('m7');
      shrink();
      said();
      laidOut();
      expect(placeOf('m7')).toBe(was);
    });

    it('shorter for a whole frame: what you read near the end is back in its place after it, and it doesn’t follow the end again', () => {
      draw({ items: messages(0, 10) });
      scrollTo(590);
      const was = placeOf('m7');
      for (const m9 of [40, 150]) {
        layout.tall.set('m9', m9);
        laidOut();
        said();
      }
      expect(placeOf('m7')).toBe(was);
      draw({ items: messages(0, 12) });
      expect(placeOf('m7')).toBe(was);
      expect(button('Something new')).toBeTruthy();
    });

    it('so is a long text that is all there is in view, which goes a frame before its message is there', () => {
      layout.tall.set('m9', 900).set('m10', 900);
      draw({ items: messages(0, 10) });
      scrollTo(top - 5);
      const was = top;
      draw({ items: messages(0, 9) });
      said();
      draw({ items: [...messages(0, 9), ...messages(10, 11)] });
      said();
      laidOut();
      expect(top).toBe(was);
      expect(container.textContent).toContain('↓');
    });

    it('shorter for good, nothing is left under it', () => {
      draw({ items: messages(0, 10) });
      draw({ items: messages(0, 8) });
      expect([top, high()]).toEqual([400, 800]);
    });
  });

  it('a small step up is enough to be let go: text that grows doesn’t pull you back', () => {
    draw({ items: messages(0, 10) });
    scrollTo(590);
    draw({ items: messages(0, 12) });
    expect(top).toBe(590);
  });

  it('what stands under it goes, a prompt you answered, and you see the end: you are there again', () => {
    layout.height = 250;
    draw({ items: messages(0, 10) });
    scrollTo(700);
    expect(button('To the newest')).toBeTruthy();
    layout.height = 400;
    laidOut();
    expect([atEnd(), container.textContent!.includes('↓')]).toEqual([true, false]);
    draw({ items: messages(0, 14) });
    expect(atEnd()).toBe(true);
    // Not where you don't see it.
    scrollTo(300);
    layout.height = 500;
    laidOut();
    draw({ items: messages(0, 15) });
    expect(top).toBe(300);
  });

  it('a place it went to stays, also where that is the end; once that is let go, the end is the end', () => {
    const scrolls = Element.prototype as { scrollIntoView?: unknown };
    scrolls.scrollIntoView = () => (top = total() - layout.height);
    try {
      draw({ items: messages(0, 10) });
      act(() => void page().toItem('1009:0'));
      const was = placeOf('m9');
      expect(atEnd()).toBe(true);
      draw({ items: messages(0, 12) });
      expect([placeOf('m9'), atEnd()]).toEqual([was, false]);

      act(() => void page().toItem('1011:0'));
      act(() => void $('.wd-chat')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true })));
      act(() => button('Close the search').click());
      draw({ items: messages(0, 14) });
      expect(atEnd()).toBe(true);
    } finally {
      delete scrolls.scrollIntoView;
    }
  });

  it('words the find went to stay where they are: low in a message higher than the window, and as the window gets higher', () => {
    const scrolls = Element.prototype as { scrollIntoView?: unknown };
    scrolls.scrollIntoView = function (this: Element) {
      const { top: from, bottom } = this.getBoundingClientRect();
      scroller().scrollTop = top + (from + bottom - layout.height) / 2;
    };
    // The words stand 850 px under the start of their message.
    Object.assign(Range.prototype, {
      getBoundingClientRect(this: Range) {
        const from = this.startContainer.parentElement!.closest('.wd-chat-item')!.getBoundingClientRect().top + 850;
        return { top: from, bottom: from + 20 };
      },
    });
    const said = () => act(() => void scroller().dispatchEvent(new Event('scroll')));
    try {
      layout.tall.set('m9', 900);
      draw({ items: messages(0, 10) });
      act(() => void $('.wd-chat')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true })));
      act(() => {
        const input = $<HTMLInputElement>('.wd-chat-find input')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'm9');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      said();
      const was = placeOf('m9');
      expect(was).toBeLessThan(-400);
      draw({ items: messages(0, 11) });
      expect(placeOf('m9')).toBe(was);

      // Too short for that place now, and the end is in view: it is back there once there is room.
      draw({ items: messages(0, 10) });
      layout.height = 440;
      laidOut();
      said();
      draw({ items: messages(0, 12) });
      expect(placeOf('m9')).toBe(was);
      // Scrolled down to the end yourself, you are there.
      scrollTo(total() - layout.height);
      draw({ items: messages(0, 13) });
      expect(atEnd()).toBe(true);
    } finally {
      delete scrolls.scrollIntoView;
      Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    }
  });

  it('a button leads to the newest, and says when something new came since', async () => {
    draw({ items: messages(0, 20) });
    scrollTo(500);
    expect(button('To the newest')).toBeTruthy();
    draw({ items: messages(0, 21) });
    await click(button('Something new'));
    expect(atEnd()).toBe(true);
    expect(container.textContent).not.toContain('↓');
    // Left again: nothing is new.
    scrollTo(500);
    expect(button('To the newest')).toBeTruthy();
    // Scrolled down to the end yourself, you are there again.
    scrollTo(1700 - 20);
    draw({ items: messages(0, 22) });
    expect(atEnd()).toBe(true);
  });

  it('near the top older messages load, once; what you read stays in place when they come in above it', () => {
    const loadOlder = vi.fn();
    draw({ items: messages(20, 40), hasOlder: true, loadOlder });
    scrollTo(900);
    expect(loadOlder).not.toHaveBeenCalled();
    scrollTo(350);
    expect(loadOlder).toHaveBeenCalledTimes(1);
    draw({ items: messages(20, 40), hasOlder: true, loadingOlder: true, loadOlder });
    expect(button('Loading older messages').getAttribute('aria-disabled')).toBe('true');
    scrollTo(0);
    expect(loadOlder).toHaveBeenCalledTimes(1);
    draw({ items: messages(0, 40), hasOlder: false, loadOlder });
    expect(placeOf('m20')).toBe(50);
    expect(container.textContent).not.toContain('older messages');
    // A browser says that it was moved; only then the one above, half in view, gets the height it has.
    act(() => void scroller().dispatchEvent(new Event('scroll')));
    layout.tall.set('m19', 340);
    laidOut();
    expect(placeOf('m20')).toBe(50);
    // Going down through the same part asks for nothing.
    draw({ items: messages(0, 40), hasOlder: true, loadOlder });
    scrollTo(10);
    loadOlder.mockClear();
    scrollTo(200);
    expect(loadOlder).not.toHaveBeenCalled();
  });

  it('a conversation that fits its window can’t be scrolled: older messages load by themselves until it doesn’t', () => {
    const loadOlder = vi.fn();
    draw({ items: messages(18, 20), hasOlder: true, loadOlder });
    expect(loadOlder).toHaveBeenCalledTimes(1);
    draw({ items: messages(18, 20), hasOlder: true, loadingOlder: true, loadOlder });
    expect(loadOlder).toHaveBeenCalledTimes(1);
    draw({ items: messages(17, 20), hasOlder: true, loadOlder });
    expect(loadOlder).toHaveBeenCalledTimes(2);
    draw({ items: messages(10, 20), hasOlder: true, loadOlder });
    expect(loadOlder).toHaveBeenCalledTimes(2);
    expect(atEnd()).toBe(true);
  });

  it('they load by a button too, also after they couldn’t be read: that isn’t tried again and again', async () => {
    const loadOlder = vi.fn();
    draw({ items: messages(18, 20), hasOlder: true, error: "dirigent web didn't answer", loadOlder });
    expect(loadOlder).not.toHaveBeenCalled();
    await click(button('Show older messages'));
    expect(loadOlder).toHaveBeenCalledTimes(1);
  });

  it('the keyboard stays where the buttons are: on the one for older messages while they load, else in the list', async () => {
    const loadOlder = vi.fn();
    draw({ items: messages(20, 40), hasOlder: true, loadOlder });
    const older = button('Show older messages');
    older.focus();
    await click(older);
    draw({ items: messages(20, 40), hasOlder: true, loadingOlder: true, loadOlder });
    // Off for a click, not for the browser, which would take the focus from it.
    expect(older.disabled).toBe(false);
    await click(older);
    expect(loadOlder).toHaveBeenCalledTimes(1);
    draw({ items: messages(10, 40), hasOlder: true, loadOlder });
    expect(document.activeElement).toBe(older);
    await click(older);
    draw({ items: messages(0, 40), hasOlder: false, loadOlder });
    expect(document.activeElement).toBe(scroller());
    scrollTo(300);
    button('To the newest').focus();
    await click(button('To the newest'));
    expect(container.textContent).not.toContain('↓');
    expect(document.activeElement).toBe(scroller());
    // Older messages that came by themselves take the keyboard from nowhere.
    const box = $('textarea')!;
    draw({ items: messages(20, 40), hasOlder: true, loadOlder });
    box.focus();
    draw({ items: messages(0, 40), hasOlder: false, loadOlder });
    expect(document.activeElement).toBe(box);
  });

  it('what stood first can go when older ones come: a result joins its call, and what is under it stays in place', () => {
    const lines = (from: number): ChatMessage[] =>
      [
        { at: 1, records: [you('m1')] },
        { at: 2, records: [tool('t', 'Bash', {})] },
        { at: 3, records: [result('t', 'x')] },
        ...Array.from({ length: 10 }, (_, i): ChatMessage => ({ at: 4 + i, records: [you(`n${i}`)] })),
      ].slice(from);
    draw({ items: chatItems(lines(2)), hasOlder: true });
    scrollTo(0);
    expect(placeOf('n0')).toBe(150);
    draw({ items: chatItems(lines(0)) });
    expect(placeOf('n0')).toBe(150);
  });

  it('a press counts also when text that comes in meanwhile moves the button away from under it', async () => {
    const chat = chatWith({ items: messages(0, 1), pending: [mine('go on', 'waits')], state: state({ work: 'working' }) });
    render(view(chat));
    /** Down on it, it moves, and up again. As a browser does it: the button gets a click only where you let go over it. */
    const press = async (movedBy: number, { upAt = 110, detail = 1 } = {}) => {
      const back = button('Take back');
      let y = 100;
      vi.spyOn(back, 'getBoundingClientRect').mockImplementation(() => ({ left: 10, right: 90, top: y, bottom: y + 24 }) as DOMRect);
      const mouse = (type: string, to: Element, clientY: number) =>
        act(async () => void to.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 50, clientY, detail })));
      await mouse('mousedown', back, 110);
      y += movedBy;
      const over = upAt >= y && upAt <= y + 24;
      await mouse('mouseup', over ? back : $('.wd-chat-list')!, upAt);
      if (over) await mouse('click', back, upAt);
      vi.mocked(back.getBoundingClientRect).mockRestore();
    };
    await press(24);
    expect(chat.remove).toHaveBeenCalledExactlyOnceWith('go on');
    await press(0);
    expect(chat.remove).toHaveBeenCalledTimes(2);
    // Let go elsewhere, as you do when you don't want it after all; and the second click of a double click.
    await press(0, { upAt: 300 });
    await press(24, { detail: 2 });
    // One that is over is over.
    await act(async () => void document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 50, clientY: 110 })));
    expect(chat.remove).toHaveBeenCalledTimes(2);
  });

  it('your own message brings you to the end', async () => {
    render(view(chatWith({ items: messages(0, 20) })));
    laidOut();
    scrollTo(300);
    act(() => page().toEnd()); // the box's Send does so
    draw({ items: messages(0, 20), pending: [mine('go on', 'sending')] });
    expect(atEnd()).toBe(true);
  });

  it('so does one you send again', async () => {
    const chat = chatWith({ items: messages(0, 20), pending: [mine('go on', 'lost')] });
    render(view(chat));
    laidOut();
    scrollTo(300);
    await click(button('Send again'));
    expect(chat.sendAgain).toHaveBeenCalledExactlyOnceWith('go on');
    expect(atEnd()).toBe(true);
  });

  describe('what you unfold', () => {
    const withCall = [...messages(0, 9), ...itemsOf(tool('t', 'Bash', { command: 'ls' }), result('t', 'x'))];
    const more = itemsOf(tool('t', 'Bash', { command: 'ls' }), result('t', 'x'), text('done'));

    it('comes into view, its own line at the top when it is too high for that; folded again, you are at the end', async () => {
      draw({ items: withCall });
      await click(button('Ran ls'));
      laidOut();
      expect(placeOf('Ran ls')).toBe(8);
      expect(button('To the newest')).toBeTruthy();
      await click(button('Ran ls'));
      laidOut();
      expect(atEnd()).toBe(true);
      expect(container.textContent).not.toContain('↓');
    });

    it('fits: you stay at the end, but its line doesn’t go for what comes after it', async () => {
      layout.height = 560;
      draw({ items: withCall });
      await click(button('Ran ls'));
      laidOut();
      expect([placeOf('Ran ls'), atEnd()]).toEqual([60, true]);
      draw({ items: [...messages(0, 9), ...more] });
      expect([placeOf('Ran ls'), atEnd()]).toEqual([8, false]);
      expect(button('Something new')).toBeTruthy();
      // Once you scroll, it is as ever.
      scrollTo(total() - layout.height);
      layout.tall.set('done', 300);
      laidOut();
      expect(atEnd()).toBe(true);
    });

    it('the last there is: at the end you stay there, past the space under it too', async () => {
      layout.height = 600;
      layout.under = 24;
      draw({ items: withCall });
      await click(button('Ran ls'));
      laidOut();
      expect([placeOf('Ran ls'), atEnd()]).toEqual([76, true]);
      expect(container.textContent).not.toContain('↓');
    });

    it('the last there is, and you read above its end: what is in view already stays there', async () => {
      layout.height = 700;
      layout.under = 600;
      draw({ items: withCall });
      scrollTo(750);
      await click(button('Ran ls'));
      laidOut();
      expect([placeOf('Ran ls'), button('To the newest')]).toEqual([150, expect.anything()]);
    });

    it('stays where it is when all of it is in view already', async () => {
      const call = itemsOf(tool('t', 'Bash', { command: 'ls' }), result('t', 'x'));
      layout.height = 700;
      draw({ items: [...messages(-3, 0), ...call, ...messages(0, 9)] });
      scrollTo(250);
      await click(button('Ran ls'));
      laidOut();
      expect(placeOf('Ran ls')).toBe(50);
    });
  });

  it('hidden, nothing is measured: shown again, it is where it was', () => {
    draw({ items: messages(0, 20) });
    const hiddenForAMoment = () => {
      layout.height = 0;
      laidOut();
      layout.height = 400;
      laidOut();
    };
    hiddenForAMoment();
    expect(atEnd()).toBe(true);
    scrollTo(550);
    hiddenForAMoment();
    expect(placeOf('m6')).toBe(50);
  });
});
