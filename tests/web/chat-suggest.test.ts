import { describe, expect, it } from 'vitest';
import type { ChatAbout, ChatCommand } from '../../src/core/chat/chat-live.js';
import type { ChatItem } from '../../src/core/chat/chat-view.js';
import {
  allCommands,
  fileList,
  findFiles,
  mentionAt,
  mentionOf,
  modeAfter,
  needsTerminal,
  panelOfCommand,
  slashed,
  suggestCommands,
  yourWords,
} from '../../src/web/src/state/chat-composer.js';
import { DICTATED_MARKER } from '../../src/web/src/state/dictation.js';

/** The rules of the message box (state/chat-composer.ts). The box itself: chat-composer.test.ts. */

describe('suggestCommands', () => {
  const commands: ChatCommand[] = [
    { name: 'recompact' },
    { name: 'clear', aliases: ['reset', 'new'] },
    { name: 'compact-all' },
    { name: 'compact' },
    { name: 'work:plan' },
  ];
  const names = (text: string) => suggestCommands(text, commands).map((c) => c.name);

  it('the whole name first, then names that start with it, then an alias that does, then names that contain it', () => {
    expect(names('/compact')).toEqual(['compact', 'compact-all', 'recompact']);
    expect(names('/re')).toEqual(['recompact', 'clear']);
    expect(names('/plan')).toEqual(['work:plan']);
    expect(names('/c')).toEqual(['clear', 'compact-all', 'compact', 'recompact']);
  });
  it('any case, and all of them for a lone slash', () => {
    expect(names('/CLEAR')).toEqual(['clear']);
    expect(names('/')).toEqual(commands.map((c) => c.name));
  });
  it('nothing for what is not the start of a command', () => {
    for (const text of ['', 'compact', '/zzz', '/compact ', '/compact now', ' /compact', '/etc/ho', 'say /compact', '/com\npact'])
      expect(names(text), text).toEqual([]);
  });
});

describe('needsTerminal', () => {
  const about: ChatAbout = {
    models: [],
    modes: [],
    commands: [{ name: 'compact' }, { name: 'clear', aliases: ['new'] }, { name: 'work:plan' }],
  };

  it('names a command that is not among those that work without a terminal', () => {
    expect(needsTerminal('/config', about)).toBe('config');
    expect(needsTerminal('/config theme dark', about)).toBe('config');
    expect(needsTerminal('/mcp\nmore', about)).toBe('mcp');
  });
  it('null for one that does, by its name or an alias, in any case', () => {
    for (const text of ['/compact', '/compact keep the plan', '/new', '/Clear', '/work:plan it'])
      expect(needsTerminal(text, about), text).toBeNull();
  });
  it('`!` for a shell command, which none runs without one, whatever is known', () => {
    for (const text of ['!git status', '! ls', '!npm test\nplease']) {
      expect(needsTerminal(text, about), text).toBe('!');
      expect(needsTerminal(text, null), text).toBe('!');
    }
    for (const text of ['!', '! ', ' !ls', 'no!', '']) expect(needsTerminal(text, about), text).toBeNull();
  });
  it('null for what is no command', () => {
    for (const text of ['/etc/hosts', '/etc/hosts is wrong', '/', '/ config', '//x', '/2 of them', 'see /config', '']) {
      expect(needsTerminal(text, about), text).toBeNull();
    }
  });
  it('while it is not known what works: only one that is a menu everywhere', () => {
    for (const heard of [null, { ...about, commands: [] }]) {
      expect(needsTerminal('/config', heard)).toBeNull();
      for (const menu of ['permissions', 'login', 'resume', 'theme']) expect(needsTerminal(`/${menu}`, heard)).toBe(menu);
      expect(needsTerminal('/Login now', heard)).toBe('Login');
      expect(needsTerminal('/login/x', heard)).toBeNull();
    }
    expect(needsTerminal('/resume', { ...about, commands: [{ name: 'resume' }] })).toBeNull();
  });
});

describe('allCommands', () => {
  it('has the menus that open here besides what its agent names, by name, each once', () => {
    const own: ChatCommand[] = [{ name: 'review' }, { name: 'model', description: 'Its own words' }, { name: 'cost', aliases: ['usage'] }];
    const names = allCommands(own).map((c) => c.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(names.filter((n) => n === 'model')).toHaveLength(1);
    expect(names).not.toContain('usage');
    expect(names).toContain('login');
    expect(allCommands(own).find((c) => c.name === 'model')?.description).toBe('Its own words');
  });
  it('each menu it adds opens its panel, and says what for', () => {
    for (const menu of allCommands([])) {
      expect(panelOfCommand(menu), menu.name).not.toBeNull();
      expect(menu.description, menu.name).toBeTruthy();
    }
  });
  it('one of your own by another name of a menu’s opens none', () => {
    const own = [{ name: 'undo', description: 'Yours' }];
    expect(panelOfCommand(own[0], own)).toBeNull();
    expect(panelOfCommand(own[0])).toEqual({ is: 'rewind' });
  });
});

describe('the file that is being named', () => {
  /** `|` is the caret. */
  const at = (written: string) => mentionAt(written.replace('|', ''), written.indexOf('|'));

  it('is what follows an `@` at the start of a word, up to the caret; what is left of the word goes with it', () => {
    expect(at('@|')).toEqual({ start: 0, end: 1, query: '' });
    expect(at('see @src/a|')).toEqual({ start: 4, end: 10, query: 'src/a' });
    expect(at('see @src/|a.ts now')).toEqual({ start: 4, end: 13, query: 'src/' });
    expect(at('two\n@b|')).toEqual({ start: 4, end: 6, query: 'b' });
  });
  it('may have spaces in quotes, which are its own up to the one that closes them', () => {
    expect(at('see @"my no|')).toEqual({ start: 4, end: 11, query: 'my no' });
    expect(at('see @"my |notes.md" now')).toEqual({ start: 4, end: 18, query: 'my ' });
    expect(at('see @"my notes.md"|')).toBeNull();
  });
  it('is none in a mail address, after a space, or before the `@`', () => {
    for (const text of ['me@example|', '@a.ts |', '|@a', 'no |', '@a@b|']) expect(at(text), text).toBeNull();
  });
  it('is looked for close to the caret only, and not taken from the middle of a word', () => {
    expect(at(`@${'a'.repeat(1000)}|`)).toBeNull();
    // 400 letters back stands the `@` of a mail address.
    expect(at(`me@${'a'.repeat(399)}|`)).toBeNull();
    expect(at(`${'long '.repeat(5000)}@a|`)?.query).toBe('a');
  });

  it('is written with a space after it, a folder without: its files come next; one with spaces is quoted', () => {
    expect(mentionOf('src/a.ts')).toBe('@src/a.ts ');
    expect(mentionOf('src/')).toBe('@src/');
    expect(mentionOf('my notes.md')).toBe('@"my notes.md" ');
    expect(mentionOf('my docs/')).toBe('@"my docs/');
    // What was written goes on being named.
    for (const folder of ['src/', 'my docs/']) expect(at(`${mentionOf(folder)}|`)?.query).toBe(folder);
  });
  it('is shown with `/`, also a folder that an agent on Windows says; a file name may have a `\\` elsewhere', () => {
    expect(['src\\web\\', 'src/a.ts', 'odd\\name'].map(slashed)).toEqual(['src/web/', 'src/a.ts', 'odd\\name']);
  });
});

describe('findFiles', () => {
  const list = fileList(['README.md', 'package.json', 'src/index.ts', 'src/web/Index.tsx', 'src/web/app.css', 'docs/main-index.md']);
  const find = (query: string, limit = 20) => findFiles(list, query, limit);

  it('for the `@` alone, and in a folder, what is in it: folders first', () => {
    expect(find('')).toEqual(['docs/', 'src/', 'package.json', 'README.md']);
    expect(find('src/')).toEqual(['src/web/', 'src/index.ts']);
    expect(find('SRC\\web\\')).toEqual(['src/web/app.css', 'src/web/Index.tsx']);
  });
  it('names that start with it, then names that have it, then paths, then its letters in that order', () => {
    expect(find('index')).toEqual(['src/index.ts', 'src/web/Index.tsx', 'docs/main-index.md']);
    expect(find('web')).toEqual(['src/web/', 'src/web/app.css', 'src/web/Index.tsx']);
    expect(find('srcapp')).toEqual(['src/web/app.css']);
    expect(find('nothing like it')).toEqual([]);
  });
  it('as many as asked for, the best of them', () => {
    expect(find('index', 1)).toEqual(['src/index.ts']);
    expect(find('', 2)).toEqual(['docs/', 'src/']);
  });
});

describe('yourWords', () => {
  const items = [
    { key: '1', kind: 'you', text: 'first' },
    { key: '2', kind: 'text', text: 'its answer' },
    { key: '3', kind: 'command', text: '/compact' },
    { key: '4', kind: 'command', text: '!npm test' },
    { key: '5', kind: 'you', text: `${DICTATED_MARKER}spoken` },
    { key: '6', kind: 'you', text: ' ' },
  ] as ChatItem[];

  it('are your messages and commands as you wrote them, then what is on its way', () => {
    expect(yourWords(items, [{ text: 'spoken' }, { text: 'last' }])).toEqual(['first', '/compact', 'spoken', 'last']);
  });
});

describe('modeAfter', () => {
  it('goes through them and starts over; one it doesn’t know comes before the first', () => {
    const modes = ['default', 'acceptEdits', 'plan'];
    expect(['default', 'acceptEdits', 'plan', 'other', null].map((m) => modeAfter(modes, m))).toEqual([
      'acceptEdits',
      'plan',
      'default',
      'default',
      'default',
    ]);
  });
  it('is none without another', () => {
    expect([modeAfter([], 'default'), modeAfter(['default'], 'default')]).toEqual([null, null]);
  });
});
