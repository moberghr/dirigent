import { describe, expect, it } from 'vitest';
import { chatItems, type ChatItem, type ChatMessage, type ChatRecord } from '../../src/core/chat/chat-view.js';
import {
  callAbout,
  callState,
  callWords,
  changesOf,
  dayInWords,
  itemsWith,
  lastSaid,
  linesOf,
  resultState,
  rowsOf,
  runWords,
  shortPath,
  whenSaid,
  type Call,
  type Row,
} from '../../src/web/src/state/chat-items.js';

/** A conversation's items as they are drawn (state/chat-items.ts). */

const itemsOf = (...records: ChatRecord[]) => chatItems(records.map((r, at) => ({ at, records: [r] })));
const call = (over: Partial<Call> = {}): Call => ({ kind: 'tool', key: 'k', id: 't1', name: 'Bash', input: {}, ...over }) as Call;
const gave = (over: Partial<NonNullable<Call['result']>> = {}) => ({ text: '', isError: false, ...over }) as NonNullable<Call['result']>;

describe('how a tool call goes', () => {
  it('by its result, once it has one; one you refused didn’t fail', () => {
    expect(callState(call({ result: gave() }), ['t1'], true)).toBe('done');
    expect(callState(call({ result: gave({ isError: true }) }), [], true)).toBe('failed');
    expect(resultState({ isError: true, denied: true })).toBe('denied');
  });
  it('without one: it waits for you, runs, or never got one', () => {
    expect(callState(call(), ['t0', 't1'], true)).toBe('waiting');
    expect(callState(call(), [], true)).toBe('running');
    expect(callState(call(), [], false)).toBe('none');
  });
  it('one in the background runs on after its result, until its end is said', () => {
    const background = gave({ background: true });
    expect(callState(call({ result: background }), [], false)).toBe('background');
    for (const ended of ['done', 'failed', 'stopped'] as const)
      expect(callState(call({ result: background, ended }), [], false)).toBe(ended);
  });
});

it('the calls before what was last said are over', () => {
  const [you, tool, text] = [
    { kind: 'you', text: 'go' },
    { kind: 'tool', id: 't', name: 'Bash', input: {} },
    { kind: 'text', text: 'done' },
  ] as ChatRecord[];
  expect(lastSaid(itemsOf(you, tool, text, tool))).toBe(2);
  expect(lastSaid(itemsOf(tool))).toBe(-1);
});

it('what a call is about: its file by the end of its path, its description, else its first words', () => {
  expect(callAbout({ file_path: '/home/x/api/src/webhooks/probe.ts' })).toBe('…/src/webhooks/probe.ts');
  expect(callAbout({ file_path: 'C:\\x\\a.ts' })).toBe('C:\\x\\a.ts');
  expect(callAbout({ command: 'npm test\nnpm run lint', description: 'Check it' })).toBe('Check it');
  expect(callAbout({ command: 'npm test\nnpm run lint' })).toBe('npm test');
  expect(callAbout({ limit: 3, query: ' where ' })).toBe('where');
  for (const nothing of [null, 'x', [], {}]) expect(callAbout(nothing)).toBe('');
});

describe('a call in words', () => {
  const said = (name: string, input: unknown, state: Parameters<typeof callWords>[2] = 'done', roots = ['/work/api']) => {
    const { verb, object, where } = callWords(name, input, state, roots);
    return [verb, object, where && `in ${where}`].filter(Boolean).join(' ');
  };

  it('what it did, and what to', () => {
    expect(said('Edit', { file_path: '/work/api/src/a.ts' })).toBe('Edited src/a.ts');
    expect(said('Bash', { command: 'npm test', description: 'Run the tests' })).toBe('Ran npm test');
    expect(said('Bash', { command: 'npm ci\nnpm test' })).toBe('Ran npm ci …');
    expect(said('Grep', { pattern: 'deliver(', path: '/work/api/src' })).toBe('Searched for deliver( in src');
    expect(said('WebFetch', { url: 'https://example.com' })).toBe('Read https://example.com');
    expect(said('TodoWrite', { todos: [] })).toBe('Updated its to-do list');
    expect(said('AskUserQuestion', { questions: [{ question: 'Which one?' }] })).toBe('Asked you Which one?');
  });

  it('tools that are looked for by their names, or by words', () => {
    expect(said('ToolSearch', { query: 'select:mcp__tiny__ask_form, WebFetch', max_results: 5 })).toBe(
      'Looked for tools ask_form, WebFetch',
    );
    expect(said('ToolSearch', { query: '+slack send' })).toBe('Looked for tools slack send');
    expect(said('ToolSearch', {})).toBe('Looked for tools');
  });

  it('what it does while it runs; what it was to do while it waits, or when it never did', () => {
    const command = { command: 'npm test' };
    expect(said('Bash', command, 'running')).toBe('Running npm test');
    expect(said('Bash', command, 'background')).toBe('Running npm test');
    expect(said('Bash', command, 'waiting')).toBe('Run npm test');
    expect(said('Bash', command, 'denied')).toBe('Run npm test');
    // A command that ended with an error did run; a file that couldn't be edited wasn't.
    expect(said('Bash', command, 'failed')).toBe('Ran npm test');
    expect(said('Edit', { file_path: 'a.ts' }, 'failed')).toBe('Edit a.ts');
    // Before "waits for you".
    expect(said('ExitPlanMode', { plan: '# Steps' }, 'waiting')).toBe('Its plan');
    expect(said('AskUserQuestion', { questions: [{ question: 'Which one?' }] }, 'waiting')).toBe('Asks you Which one?');
  });

  it('a server’s tool by its name and whose it is; one that isn’t known by its own name', () => {
    expect(said('mcp__linear__create_issue', { title: 'x' })).toBe('Used create_issue in linear');
    expect(said('NewTool', { target: 'the moon' })).toBe('NewTool the moon');
    // Not one of ours by accident of its name.
    expect(said('constructor', {})).toBe('constructor');
  });

  it('whatever it was given: nothing to say is nothing said, and no text is turned around', () => {
    for (const input of [null, undefined, 'x', [], {}, { command: 3, file_path: ['a'] }]) {
      expect(said('Bash', input)).toBe('Ran');
      expect(said('Read', input)).toBe('Read');
    }
    expect(said('Bash', { command: 'echo \u202ehi' })).toBe('Ran echo <U+202E>hi');
  });

  it('its file as it was given, for its link', () => {
    expect(callWords('Read', { file_path: 'C:\\work\\api\\a.ts' }, 'done', ['C:\\work\\api']).file).toBe('C:\\work\\api\\a.ts');
    expect(callWords('Bash', { command: 'cat a.ts' }, 'done').file).toBeNull();
  });
});

describe('a path, short', () => {
  it('from the session’s folder; with that folder’s name where there are several', () => {
    expect(shortPath('/work/api/src/a.ts', ['/work/api'])).toBe('src/a.ts');
    expect(shortPath('/work/web/src/a.ts', ['/work/api', '/work/web'])).toBe('web/src/a.ts');
    expect(shortPath('c:\\Work\\api\\src\\a.ts', ['C:\\work\\api'])).toBe('src/a.ts');
  });
  it('one that isn’t in it by its end, also where only the name begins alike', () => {
    expect(shortPath('/work/api-old/src/deep/a.ts', ['/work/api'])).toBe('…/src/deep/a.ts');
    expect(shortPath('/WORK/api/src/a.ts', ['/work/api'])).toBe('…/api/src/a.ts');
    expect(shortPath('src/a.ts', ['/work/api'])).toBe('src/a.ts');
  });
});

describe('how many lines a call changes', () => {
  it('an edit’s, several of them, a file that is written', () => {
    expect(changesOf('Edit', { file_path: 'a', old_string: 'one\ntwo\nthree', new_string: 'one\n2\n2b\nthree' })).toEqual({
      added: 2,
      removed: 1,
    });
    const edits = [
      { old_string: 'a', new_string: 'b' },
      { old_string: 'c', new_string: '' },
    ];
    expect(changesOf('MultiEdit', { file_path: 'a', edits })).toEqual({ added: 1, removed: 2 });
    expect(changesOf('Write', { file_path: 'a', content: 'one\ntwo\n' })).toEqual({ added: 2, removed: 0 });
  });
  it('nothing where it can’t be told', () => {
    expect(changesOf('Edit', { file_path: 'a', old_string: 'a', new_string: 'b', replace_all: true })).toBeNull();
    expect(changesOf('Edit', { file_path: 'a' })).toBeNull();
    expect(changesOf('Bash', { command: 'rm a' })).toBeNull();
    expect(changesOf('Write', null)).toBeNull();
  });
  it('a last line that only gets a line after it stays the same one', () => {
    expect(linesOf({ before: 'one', after: 'one\ntwo' })).toEqual([
      { is: 'same', lines: ['one'] },
      { is: 'added', lines: ['two'] },
    ]);
  });
});

describe('several calls in one line', () => {
  const at = (key: string, item: Partial<Call> | { kind: string; text: string }) => ({ key, ...item }) as ChatItem;
  const done = (key: string, name = 'Read', input: unknown = { file_path: `${key}.ts` }, over: Partial<Call> = {}) =>
    at(key, { ...call({ key, name, input, result: gave(), ...over }) });
  const said = (key: string, kind = 'text') => at(key, { kind, text: key });
  const rows = (items: ChatItem[], over: Partial<Parameters<typeof rowsOf>[1]> = {}) =>
    rowsOf(items, { stateOf: (c) => callState(c, [], true), kept: new Set(), more: false, now: 0, ...over });
  const shape = (all: Row[]) => all.map((r) => r.steps.map((s) => s.item.key).join('+'));

  it('two or more that are done, one after the other; what was thought between them goes with them', () => {
    const items = [said('hi', 'you'), done('a'), done('b'), said('hm', 'thinking'), done('c'), said('hm2', 'thinking'), said('so')];
    expect(shape(rows(items))).toEqual(['hi', 'a+b+hm+c', 'hm2', 'so']);
    // One alone is itself, and thinking that no call was before.
    expect(shape(rows([said('hm', 'thinking'), done('a'), said('so')]))).toEqual(['hm', 'a', 'so']);
    expect(shape(rows([done('a'), said('hm', 'thinking'), said('so')]))).toEqual(['a', 'hm', 'so']);
  });

  it('the last one stands by itself until something comes after it, so the list doesn’t grow and shrink with each', () => {
    const items = [done('a'), done('b'), done('c')];
    expect(shape(rows(items))).toEqual(['a+b', 'c']);
    expect(shape(rows(items, { more: true }))).toEqual(['a+b+c']);
    // The run is the same one as it grows.
    expect(rows(items)[0].key).toBe(rows([...items, done('d')])[0].key);
  });

  it('never one that failed, was refused, runs, or has more to it than that it was done', () => {
    for (const odd of [
      done('x', 'Bash', {}, { result: gave({ isError: true }) }),
      done('x', 'Bash', {}, { result: gave({ isError: true, denied: true }) }),
      done('x', 'Bash', {}, { result: null }),
      done('x', 'Bash', {}, { result: gave({ background: true }), ended: 'done' }),
      done('x', 'Agent'),
      done('x', 'ExitPlanMode'),
      done('x', 'AskUserQuestion'),
    ])
      expect(shape(rows([done('a'), done('b'), odd, done('c'), done('d'), said('so')]))).toEqual(['a+b', 'x', 'c+d', 'so']);
  });

  it('nor one you opened: it stays where you read it', () => {
    const items = [done('a'), done('b'), done('c'), done('d'), done('e'), said('so')];
    expect(shape(rows(items, { kept: new Set(['c']) }))).toEqual(['a+b', 'c', 'd+e', 'so']);
  });

  it('says where its last one is among the items', () => {
    const items = [said('hi'), done('a'), done('b'), said('hm', 'thinking'), said('so')];
    expect(rows(items).map((r) => r.last)).toEqual([0, 2, 3, 4]);
  });

  it('in words: each kind once, a single one with what it was about', () => {
    const inWords = (...items: ChatItem[]) =>
      runWords(
        items.map((item) => ({ item, state: 'done' })),
        ['/work/api'],
      )
        .map((d) => [d.words, d.object, d.changes && `+${d.changes.added} −${d.changes.removed}`].filter(Boolean).join(' '))
        .join(', ');
    expect(inWords(done('a'), done('b'), done('c', 'Grep', { pattern: 'x' }), done('d', 'Glob', { pattern: '*' }), done('a'))).toBe(
      'Read 2 files, searched 2 times',
    );
    const edit = (key: string) => done(key, 'Edit', { file_path: `/work/api/${key}.ts`, old_string: 'a', new_string: 'b' });
    expect(inWords(done('r'), edit('a'), done('c', 'Bash', { command: 'npm test' }))).toBe('Read r.ts, edited a.ts +1 −1, ran npm test');
    expect(inWords(edit('a'), edit('b'), done('c', 'Bash'), done('d', 'PowerShell'))).toBe('Edited 2 files +2 −2, ran 2 commands');
    // Not a sum of some of them.
    expect(inWords(edit('a'), done('b', 'Edit', { file_path: 'b', old_string: 'a', new_string: 'b', replace_all: true }))).toBe(
      'Edited 2 files',
    );
    expect(inWords(done('a', 'mcp__x__find', {}), done('b', 'Odd', {}), said('hm', 'thinking'))).toBe('Used 2 other tools');
    expect(inWords(done('a'), done('b', 'Odd', { x: 'y' }))).toBe('Read a.ts, Odd y');
  });
});

describe('when', () => {
  const now = new Date(2026, 11, 24, 9, 30).getTime();
  const on = (month: number, day: number, year = 2026) => new Date(year, month, day, 23, 50).toISOString();

  it('a day in words, from where you are', () => {
    expect(dayInWords(on(11, 24), now)).toBe('Today');
    expect(dayInWords(on(11, 23), now)).toBe('Yesterday');
    expect(dayInWords(on(11, 21), now)).toMatch(/21/);
    expect(dayInWords(on(11, 21), now)).not.toContain('2026');
    expect(dayInWords(on(5, 1, 2025), now)).toContain('2025');
  });

  it('a line where another day begins, and over the first when that isn’t today', () => {
    const messages = (...times: Array<string | undefined>): ChatItem[] =>
      chatItems(times.map((time, at): ChatMessage => ({ at, ...(time && { time }), records: [{ kind: 'text', text: 'x' }] })));
    const days = (...times: Array<string | undefined>) =>
      rowsOf(messages(...times), { stateOf: () => 'done', kept: new Set(), more: false, now }).map((r) => r.day);
    expect(days(on(11, 23), undefined, on(11, 23), on(11, 24), on(11, 24))).toEqual([
      'Yesterday',
      undefined,
      undefined,
      'Today',
      undefined,
    ]);
    expect(days(on(11, 24), on(11, 24))).toEqual([undefined, undefined]);
    expect(days(undefined, on(11, 24), 'no time')).toEqual([undefined, undefined, undefined]);
  });

  it('its clock, and nothing for none', () => {
    expect(whenSaid(new Date(2026, 11, 24, 14, 2).toISOString())!.clock).toMatch(/02/);
    for (const none of [undefined, '', 'soon']) expect(whenSaid(none)).toBeNull();
  });
});

describe('the items with these words', () => {
  it('what was said, in any case, and the line of a call; not what it was given or gave, which is folded', () => {
    const items = itemsOf(
      { kind: 'you', text: 'Fix the Probe' },
      { kind: 'tool', id: 't', name: 'Bash', input: { command: 'npm test', description: 'probe' } },
      { kind: 'tool-result', toolId: 't', text: 'probe', isError: false },
      { kind: 'tool-result', toolId: 'gone', text: 'probe', isError: false },
      { kind: 'text', text: 'pro\x1b[1mbe\x1b[0m is fixed' },
      { kind: 'tool', id: 'u', name: 'Read', input: { file_path: '/work/api/src/probe.ts' } },
    );
    const [first, command, , text, file] = items;
    expect(itemsWith(items, ' probe ')).toEqual([first.key, text.key, file.key]);
    expect(itemsWith(items, 'npm test')).toEqual([command.key]);
    // As its line says it: from the session's folder.
    expect(itemsWith(items, 'work/api', ['/work/api'])).toEqual([]);
    expect(itemsWith(items, '  ')).toEqual([]);
    expect(itemsWith(items, 'nowhere')).toEqual([]);
  });

  it('a call’s line as it reads: what was done with it too, by how that went', () => {
    const items = itemsOf(
      { kind: 'tool', id: 'e', name: 'Edit', input: { file_path: '/work/api/src/a.ts' } },
      { kind: 'tool-result', toolId: 'e', text: '', isError: false },
      { kind: 'tool', id: 'f', name: 'Edit', input: { file_path: '/work/api/src/b.ts' } },
      { kind: 'tool-result', toolId: 'f', text: '', isError: true },
      { kind: 'tool', id: 'g', name: 'Grep', input: { pattern: 'deliver(', path: '/work/api/src' } },
      { kind: 'tool-result', toolId: 'g', text: '', isError: false },
      { kind: 'tool', id: 'd', name: 'Bash', input: { command: 'npm run dev' } },
      { kind: 'tool-result', toolId: 'd', text: '', isError: false, background: true },
      { kind: 'tool', id: 'l', name: 'Bash', input: { command: 'npm test' } },
    );
    const [edited, failed, searched, dev, last] = items.map((i) => i.key);
    const found = (words: string) => itemsWith(items, words, ['/work/api']);
    expect(found('Edited src/')).toEqual([edited]);
    expect(found('edit src/b.ts')).toEqual([failed]);
    expect(found('Searched for deliver( in src')).toEqual([searched]);
    // The conversation doesn't say whether these still run: either way.
    expect([found('Running npm'), found('Ran npm run'), found('Run npm test')]).toEqual([[dev, last], [dev], [last]]);
    // The tool's own name, which its line says when you point at it.
    expect(found('Bash')).toEqual([dev, last]);
  });

  it('as you read it, without the signs that only shape it', () => {
    const items = itemsOf({ kind: 'text', text: 'It is **done** in `src/a.ts`' });
    expect(itemsWith(items, 'is done in src/a.ts')).toEqual([items[0].key]);
    expect(itemsWith(items, '`src/a.ts`')).toEqual([items[0].key]);
    expect(itemsWith(items, '**')).toEqual([]);
  });
});
