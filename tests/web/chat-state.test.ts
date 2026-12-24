// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatAbout, ChatAsk, ChatCommand, ChatModel, ChatSentState, ChatState } from '../../src/core/chat/chat-live.js';
import type { ChatMessage, ChatRecord } from '../../src/core/chat/chat-view.js';
import type { ChatPageWire } from '../../src/core/chat/chat-wire.js';
import {
  currentModel,
  draftOf,
  dueIn,
  EMPTY_DRAFT,
  keepDraft,
  keepSent,
  liveText,
  modeName,
  needsTerminal,
  NOTHING_KNOWN,
  openAsks,
  pendingOf,
  storedSent,
  suggestCommands,
  UNKNOWN_AFTER_MS,
  withAnswered,
  withChecked,
  withKept,
  withNews,
  withOlder,
  withoutAgent,
  withoutAnswered,
  withoutSent,
  withoutWaitingText,
  withRefusal,
  withSent,
  withState,
  withText,
  wordsNow,
  type Known,
  type SentMessage,
} from '../../src/web/src/state/chat.js';

/** What a session's Chat knows, put together from the pages of its conversation and the frames of its agent. */

const message = (at: number, records: ChatRecord[] = [], id?: string): ChatMessage => ({ at, records, ...(id ? { id } : {}) });
const says = (at: number, text: string): ChatMessage => message(at, [{ kind: 'text', text }]);
const page = (messages: ChatMessage[], over: Partial<ChatPageWire> = {}): ChatPageWire => ({
  conversation: 'c1',
  messages,
  before: null,
  after: `c1:${messages.at(-1)?.at ?? 0}`,
  more: false,
  reset: false,
  runs: 'chat',
  ...over,
});
const state = (over: Partial<ChatState> = {}): ChatState => ({
  work: 'working',
  conversation: 'c1',
  live: null,
  asks: [],
  queued: 0,
  sent: [],
  model: null,
  mode: null,
  ...over,
});
const ask = (id: string): ChatAsk => ({ id, at: '2026-12-23T10:00:00.000Z' }) as ChatAsk;
const ats = (known: Known) => known.read?.messages.map((m) => m.at);
const writing = (known: Known, text: string, kind: 'text' | 'thinking' = 'text') => withState(known, state({ live: { kind, text } }));
const READ = withNews(NOTHING_KNOWN, page([says(1, 'one'), says(2, 'two')], { before: 'c1:1' }));

describe('a draft', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    for (const id of ['s1', 's2']) keepDraft(id, EMPTY_DRAFT);
    vi.restoreAllMocks();
    vi.resetModules();
  });
  const picture = { n: 1, url: 'blob:1', id: 'p1' };
  /** The page after a reload: nothing in its memory. */
  const reloaded = async () => {
    vi.resetModules();
    return await import('../../src/web/src/state/chat.js');
  };

  it('is kept per session, with its pictures', () => {
    expect(draftOf('s1')).toBe(EMPTY_DRAFT);
    keepDraft('s1', { text: 'half a sentence', pictures: [picture] });
    expect(draftOf('s1')).toEqual({ text: 'half a sentence', pictures: [picture] });
    expect(draftOf('s2')).toBe(EMPTY_DRAFT);
  });

  it('keeps its text across a reload, and not its pictures', async () => {
    keepDraft('s1', { text: 'half a sentence', pictures: [picture] });
    const chat = await reloaded();
    expect(chat.draftOf('s1')).toEqual({ text: 'half a sentence', pictures: [] });
  });

  it('is removed once it is emptied', async () => {
    keepDraft('s1', { text: 'half', pictures: [] });
    keepDraft('s1', { text: '', pictures: [] });
    expect(draftOf('s1')).toBe(EMPTY_DRAFT);
    expect(sessionStorage.length).toBe(0);
    expect((await reloaded()).draftOf('s1')).toEqual(EMPTY_DRAFT);
  });

  it('of pictures only leaves no text behind', () => {
    keepDraft('s1', { text: 'look', pictures: [picture] });
    keepDraft('s1', { text: '', pictures: [picture] });
    expect(draftOf('s1')).toEqual({ text: '', pictures: [picture] });
    expect(sessionStorage.length).toBe(0);
  });

  it('is kept while the page is open when the browser stores nothing', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    keepDraft('s1', { text: 'half', pictures: [] });
    expect(draftOf('s1').text).toBe('half');
    expect(draftOf('s2')).toBe(EMPTY_DRAFT);
  });
});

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

it('a mode has its words, one not known here its own name', () => {
  expect(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'].map(modeName)).toEqual([
    'Ask before edits',
    'Accept edits',
    'Plan',
    'Auto',
    'dontAsk',
  ]);
});

describe('the pages of its conversation', () => {
  it('news go behind what is there, each message once, and the older ones stay reachable', () => {
    const known = withNews(READ, page([says(2, 'two'), says(3, 'three')], { before: 'c1:2' }));
    expect(ats(known)).toEqual([1, 2, 3]);
    expect(known.read).toMatchObject({ before: 'c1:1', after: 'c1:3' });
  });
  it('news with nothing in them leave the same list', () => {
    const known = withNews(READ, page([], { after: 'c1:9', runs: null }));
    expect(known.read?.messages).toBe(READ.read?.messages);
    expect(known.read?.after).toBe('c1:9');
    expect(known.runs).toBeNull();
  });
  it('another conversation takes the place of the one that was there, and so does a reset', () => {
    expect(ats(withNews(READ, page([says(1, 'new')], { conversation: 'c2' })))).toEqual([1]);
    const known = withNews(READ, page([says(7, 'new')], { reset: true, before: 'c1:7' }));
    expect(ats(known)).toEqual([7]);
    expect(known.read?.before).toBe('c1:7');
    expect(ats(withNews(READ, page([], { conversation: null, after: null })))).toEqual([]);
  });

  it('an older page goes in front', () => {
    const known = withOlder(READ, page([says(-1, 'a'), says(0, 'b'), says(1, 'one')], { before: 'c1:-1' }), 'c1:1');
    expect(ats(known)).toEqual([-1, 0, 1, 2]);
    expect(known.read).toMatchObject({ before: 'c1:-1', after: 'c1:2' });
    expect(withOlder(READ, page([], { before: null }), 'c1:1').read?.before).toBeNull();
  });
  it('an older page is thrown away once the conversation is another, or was read further back', () => {
    const older = page([says(0, 'b')]);
    expect(withOlder(READ, { ...older, reset: true }, 'c1:1')).toBe(READ);
    expect(withOlder(READ, { ...older, conversation: 'c2' }, 'c1:1')).toBe(READ);
    expect(withOlder(READ, older, 'c1:2')).toBe(READ);
    expect(withOlder(NOTHING_KNOWN, older, 'c1:1')).toBe(NOTHING_KNOWN);
  });
});

describe('a message you sent', () => {
  const T0 = Date.parse('2026-12-23T10:00:00Z');
  const LATE = T0 + UNKNOWN_AFTER_MS;
  const mine = (id: string, text = id, over: Partial<SentMessage> = {}): SentMessage => ({ id, text, pictures: [], at: T0, ...over });
  const sent = withSent(READ, mine('m1', 'hello'));
  const said = (is: ChatSentState, over: Partial<ChatState> = {}) => state({ sent: [{ id: 'm1', is }], ...over });
  const shown = (known: Known) => pendingOf(known).map((m) => `${m.text}: ${m.as}`);
  /** The news were read to their end, and don't have it. `began`: what was known as that read began. */
  const read = (known: Known, began = known, now = T0) => withChecked(known, wordsNow(began, now));
  const news = (id: string, text = 'hello') => page([message(3, [{ kind: 'you', text }], id)]);

  describe('is shown by what is known of it now', () => {
    it('the conversation has it: it is gone, whatever else is said of it', () => {
      for (const known of [
        sent,
        withState(sent, said('waits')),
        read(withState(sent, said('lost'))),
        read(sent, sent, LATE),
        withRefusal(sent, 'm1', 'no'),
      ])
        expect(shown(withNews(known, news('m1')))).toEqual([]);
      expect(shown(withNews(sent, news('another')))).toEqual(['hello: sending']);
    });
    it('dirigent web refused it: not sent, and why, whatever was read since', () => {
      const refused = withRefusal(sent, 'm1', 'the message is too long');
      expect(pendingOf(refused)).toMatchObject([{ as: 'refused', refused: 'the message is too long' }]);
      expect(shown(read(withState(refused, state()), refused, LATE))).toEqual(['hello: refused']);
      expect(withRefusal(sent, 'gone', 'no')).toBe(sent);
    });
    it('refused, and its agent has it: the call only failed on the way, so what its agent says counts', () => {
      const refused = withRefusal(sent, 'm1', 'sending failed, but the message may have arrived');
      for (const is of ['waits', 'taken'] as const) expect(shown(withState(refused, said(is)))).toEqual([`hello: ${is}`]);
      const done = withState(refused, said('done'));
      expect(dueIn(done, T0)).toBe(0);
      expect(read(done).sent).toEqual([]);
      expect(shown(withoutAgent(withState(refused, said('waits')), null))).toEqual(['hello: refused']);
    });
    it('its agent holds it: it waits, however long', () => {
      const waits = withState(sent, said('waits'));
      expect(shown(read(waits, waits, LATE))).toEqual(['hello: waits']);
    });
    it('its agent took it: it is on its way, however long', () => {
      const taken = withState(sent, said('taken'));
      expect(shown(read(taken, taken, LATE))).toEqual(['hello: taken']);
    });
    it('done: it goes once the news were read since without it (a command that leaves no line)', () => {
      const taken = withState(sent, said('taken'));
      const done = withState(taken, said('done'));
      expect(shown(done)).toEqual(['hello: taken']);
      // That read began before it was known: the end of it may not have been in the file.
      expect(shown(read(done, taken))).toEqual(['hello: taken']);
      expect(read(done).sent).toEqual([]);
    });
    it('lost: said once the news were read since without it', () => {
      const waits = withState(sent, said('waits'));
      const lost = withState(waits, said('lost'));
      expect(shown(lost)).toEqual(['hello: sending']);
      expect(shown(read(lost, waits))).toEqual(['hello: sending']);
      expect(shown(read(lost))).toEqual(['hello: lost']);
    });
    it('nothing is known, for less than 30 s: it is on its way', () => {
      expect(UNKNOWN_AFTER_MS).toBe(30_000);
      expect(shown(read(sent, sent, LATE - 1))).toEqual(['hello: sending']);
    });
    it('nothing is known, for longer: that is said once the news were read since without it', () => {
      expect(shown(sent)).toEqual(['hello: sending']);
      expect(shown(read(sent, sent, LATE))).toEqual(['hello: unknown']);
    });
  });

  describe('and its agent', () => {
    const [waits, taken] = [withState(sent, said('waits')), withState(sent, said('taken'))];

    it('which ends says in its last state that it lost it: that stays so, whatever runs later', () => {
      const ended = withState(waits, said('lost', { work: 'ended', reason: 'It crashed' }));
      expect(ended).toMatchObject({ state: null, ended: 'It crashed' });
      const lost = read(ended);
      for (const later of [lost, withoutAgent(lost, null), withState(lost, state()), withState(withState(lost, state()), state())])
        expect(shown(later)).toEqual(['hello: lost']);
    });
    it('leaves out one that is over once there are many: it is over all the same', () => {
      expect(read(withState(withState(taken, said('done')), state())).sent).toEqual([]);
    });
    it('that is another one, or gone with nobody hearing of its end, says nothing of it: only the time does', () => {
      for (const known of [waits, taken])
        for (const later of [withState(known, state({ work: 'starting', conversation: null })), withoutAgent(known, null)]) {
          expect(shown(read(later))).toEqual(['hello: sending']);
          expect(shown(read(later, later, LATE))).toEqual(['hello: unknown']);
        }
    });
    it('names it after all: what was said for lack of news goes, and is said again only after another read', () => {
      const unknown = read(sent, sent, LATE);
      const heard = withState(unknown, said('waits'));
      expect(shown(heard)).toEqual(['hello: waits']);
      const gone = withoutAgent(heard, null);
      expect(shown(gone)).toEqual(['hello: sending']);
      expect(shown(read(gone, gone, LATE))).toEqual(['hello: unknown']);
    });
    it('is in another conversation (a /clear): what is said of each counts, not where it stands', () => {
      const all = ['commit it', '/clear', 'now do Y', 'then the tests'].reduce((known, text) => withSent(known, mine(text)), READ);
      const inNew = withState(
        all,
        state({
          conversation: 'c2',
          sent: [
            { id: 'commit it', is: 'done' },
            { id: '/clear', is: 'done' },
            { id: 'now do Y', is: 'taken' },
            { id: 'then the tests', is: 'waits' },
          ],
        }),
      );
      const cleared = withNews(
        inNew,
        page([message(1, [{ kind: 'you', text: 'now do Y' }], 'now do Y')], { conversation: 'c2', reset: true }),
      );
      expect(shown(read(cleared))).toEqual(['then the tests: waits']);
    });
  });

  it('is looked for in the older pages too', () => {
    const late = read(sent, sent, LATE);
    const older = page([message(0, [{ kind: 'you', text: 'hello' }], 'm1')], { before: null });
    expect(shown(withOlder(late, older, 'c1:1'))).toEqual([]);
    expect(shown(withOlder(late, page([says(0, 'b')]), 'c1:1'))).toEqual(['hello: unknown']);
  });

  it('goes when you say so, and only that one', () => {
    expect(shown(withoutSent(withSent(sent, mine('m2')), 'm1'))).toEqual(['m2: sending']);
  });

  describe('that waited with others, which its agent takes together: one message, under the id of the last', () => {
    const button = mine('m1', 'rename the button\nand the menu ');
    const picture = mine('m2', '', { pictures: [{ id: 'p1' }] });
    const tests = mine('m3', 'and their tests');
    const you = (text: string): ChatRecord => ({ kind: 'you', text });
    const image: ChatRecord = { kind: 'picture', mediaType: 'image/png', data: 'AA==' };
    const waiting = (...messages: SentMessage[]) => messages.reduce(withSent, READ);
    const left = (known: Known, ...records: ChatRecord[]) => withNews(known, page([message(3, records, 'm3')])).sent.map((m) => m.id);

    it('goes with it, whether their texts are one or stay apart, and one that was only a picture too', () => {
      expect(left(waiting(button, tests), you(`${button.text}\n${tests.text}`))).toEqual([]);
      expect(left(waiting(button, tests), you(button.text), you(tests.text))).toEqual([]);
      expect(left(waiting(button, picture, tests), you(button.text), image, you(tests.text))).toEqual([]);
      expect(left(waiting(picture, button, tests), image, you(button.text), you(tests.text))).toEqual([]);
    });
    it('stays when that message doesn’t say it: it wasn’t taken with it', () => {
      expect(left(waiting(button, tests), you(tests.text))).toEqual(['m1']);
      expect(left(waiting(button, picture, tests), you(button.text), you(tests.text))).toEqual(['m2']);
      expect(left(waiting({ ...button, text: 'tests' }, tests), you(tests.text))).toEqual(['m1']);
      // Sent after it.
      expect(left(waiting(tests, button), you(button.text), you(tests.text))).toEqual(['m1']);
    });
    it('goes as often as that message says it, when you sent the same more than once: the newest first', () => {
      const again = [mine('m1', 'go on'), mine('m3', 'go on')];
      expect(left(waiting(...again), you('go on'))).toEqual(['m1']);
      expect(left(waiting(...again), you('go on\ngo on'))).toEqual([]);
      const before = [mine('m1', 'go on'), mine('m2', 'go on'), mine('m3', 'then push')];
      expect(left(waiting(...before), you('go on\nthen push'))).toEqual(['m1']);
      expect(left(waiting(...before), you('go on\ngo on\nthen push'))).toEqual([]);
    });
    it('stays when it was refused, though it says what another one says, or the end of it; not once its agent says that it has it', () => {
      const push = mine('m3', 'then push');
      for (const text of ['it', 'commit it']) {
        const known = waiting(mine('m1', 'commit it'), mine('m2', text, { refused: 'no' }), push);
        expect(left(known, you('commit it\nthen push')), text).toEqual(['m2']);
      }
      const arrived = withState(waiting(mine('m1', 'commit it', { refused: 'no answer' }), push), said('taken'));
      expect(left(arrived, you('commit it\nthen push'))).toEqual([]);
    });

    describe('with one from elsewhere too (another window, a note), which isn’t in this list', () => {
      const line = (...records: ChatRecord[]) => message(3, records, 'theirs');
      const leftBy = (known: Known, ...records: ChatRecord[]) => withNews(known, page([line(...records)])).sent.map((m) => m.id);

      it('goes, whether that one is the last, and the message has its id, or stands between', () => {
        expect(leftBy(waiting(button, tests), you(`${button.text}\n${tests.text}\na note`))).toEqual([]);
        expect(leftBy(waiting(button, picture), you(button.text), image, you('a note'))).toEqual([]);
        expect(left(waiting(button, tests), you(`${button.text}\na note\n${tests.text}`))).toEqual([]);
      });
      it('stays when only a part of a line says it, or the end does: that is the other one’s', () => {
        expect(leftBy(waiting(mine('m1', 'the button')), you('rename the button\nthen push'))).toEqual(['m1']);
        expect(leftBy(waiting(tests), you(tests.text))).toEqual(['m3']);
        expect(leftBy(waiting(tests), you(`${button.text}\n${tests.text}`))).toEqual(['m3']);
      });
      it('stays when that message isn’t new: you may have said the same long ago', () => {
        const old = page([{ ...line(you(`${tests.text}\na note`)), at: 0 }]);
        expect(withNews(withSent(NOTHING_KNOWN, tests), old).sent).toEqual([tests]);
        expect(withOlder(waiting(tests), old, 'c1:1').sent).toEqual([tests]);
        expect(withKept(withNews(NOTHING_KNOWN, old), [tests]).sent).toEqual([tests]);
      });
      it('goes in the conversation after a /clear too, all of which is new; not when the same one is read from its start again', () => {
        const all = page([{ ...line(you(`${tests.text}\na note`)), at: 0 }], { reset: true });
        expect(withNews(waiting(tests), { ...all, conversation: 'c2' }).sent).toEqual([]);
        expect(withNews(waiting(tests), all).sent).toEqual([tests]);
      });
      it('stays when it can’t be in that message: its agent says now that it waits, or it is shown as lost', () => {
        const theirs = page([line(you(`In api:\n${tests.text}\nthen report`))]);
        const leftOf = (known: Known, heard: boolean) => withNews(known, theirs, heard).sent.map((m) => m.id);
        const [waits, lost] = (['waits', 'lost'] as const).map((is) => withState(waiting(tests), state({ sent: [{ id: 'm3', is }] })));
        expect(leftOf(waits, true)).toEqual(['m3']);
        expect(leftOf(waits, false)).toEqual([]); // said before this was shown: it may have been taken since
        expect(leftOf(read(lost), true)).toEqual(['m3']);
        expect(leftOf(lost, true)).toEqual([]); // the news weren’t read since: these may have it
        // Your own next one ends that message, which then has its id.
        const push = mine('m4', 'and push');
        const withPush = page([message(3, [you(`In api:\n${tests.text}\nthen report\n${push.text}`)], 'm4')]);
        expect(withNews(withSent(read(lost), push), withPush, true).sent).toEqual([tests]);
        expect(withNews(withSent(lost, push), withPush, true).sent).toEqual([]);
      });
    });
  });

  describe('is looked for again', () => {
    it('once something is known that the news weren’t read since, and not after', () => {
      for (const is of ['done', 'lost'] as const) {
        const over = withState(sent, said(is));
        expect(dueIn(over, T0), is).toBe(0);
        expect(dueIn(read(over), T0), is).toBe(Infinity);
      }
    });
    it('30 s after it was sent, when nothing was heard of it by then', () => {
      const two = withSent(sent, mine('m2', 'm2', { at: T0 + 5000 }));
      expect(dueIn(two, T0 + 1000)).toBe(29_000);
      expect(dueIn(two, LATE + 60_000)).toBe(0);
      expect(dueIn(read(two, two, LATE), LATE)).toBe(5000);
    });
    it('never while its agent has it, when it was refused, or without one', () => {
      for (const known of [withState(sent, said('waits')), withState(sent, said('taken')), withRefusal(sent, 'm1', 'no'), READ])
        expect(dueIn(known, LATE)).toBe(Infinity);
    });
  });

  describe('is kept by the browser', () => {
    beforeEach(() => {
      localStorage.clear();
      vi.useFakeTimers({ now: LATE });
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });
    const look = mine('m1', 'look', { pictures: [{ id: 'p1', url: 'blob:1' }] });
    const no = mine('m2', 'then', { refused: 'no' });

    it('per session, without the previews, which don’t outlive the page', () => {
      keepSent('s1', [], [look, no]);
      expect(storedSent('s1')).toEqual([{ ...look, pictures: [{ id: 'p1' }] }, no]);
      expect(storedSent('s2')).toEqual([]);
      keepSent('s1', [look, no], []);
      expect(localStorage.length).toBe(0);
    });
    it('and only what changed here is changed there: another window has its own', () => {
      keepSent('s1', [], [look]);
      const theirs = mine('m3', 'from another window');
      keepSent('s1', [], [theirs]);
      const refused = { ...look, refused: 'no' };
      keepSent('s1', [look], [refused]);
      expect(storedSent('s1').map((m) => [m.id, m.refused])).toEqual([
        ['m1', 'no'],
        ['m3', undefined],
      ]);
      keepSent('s1', [refused], []);
      expect(storedSent('s1')).toEqual([theirs]);
    });
    it('and one that was removed in another window isn’t written back with the next change here', () => {
      keepSent('s1', [], [look]);
      keepSent('s1', [look], []); // the other window
      keepSent('s1', [look], [look, no]);
      expect(storedSent('s1')).toEqual([no]);
    });
    it('and is there again beside what this page has, in the order they were sent, a preview that is still there with it', () => {
      const known = withSent(withSent(READ, look), mine('m4', 'only here', { at: T0 + 2 }));
      const kept = [mine('m3', 'theirs', { at: T0 + 1 }), { ...look, pictures: [{ id: 'p1' }], refused: 'no' }];
      expect(withKept(known, kept).sent).toEqual([{ ...look, refused: 'no' }, kept[0], known.sent[1]]);
      // One that is in the conversation already is not.
      expect(withKept(withNews(READ, news('m1')), [mine('m1', 'hello')]).sent).toEqual([]);
    });
    it('what else is stored there, or a browser that stores nothing, does no harm', () => {
      for (const wrong of ['', 'no json', 'null', '7', '{}', '[null, 7, "x", {}, {"id":"m1","text":"x","at":1,"pictures":[7]}]']) {
        localStorage.setItem('work-web:chat-sent:s1', wrong);
        expect(storedSent('s1'), wrong).toEqual([]);
      }
      keepSent('s1', [], [no]);
      expect(storedSent('s1')).toEqual([no]);
      // From a clock that was ahead: it would else be on its way until then.
      keepSent('s1', [no], [mine('m5', 'x', { at: LATE + 1e9 })]);
      expect(storedSent('s1')[0].at).toBe(LATE);
      for (const what of ['getItem', 'setItem', 'removeItem'] as const)
        vi.spyOn(Storage.prototype, what).mockImplementation(() => {
          throw new Error('blocked');
        });
      keepSent('s1', [], [look]);
      expect(storedSent('s1')).toEqual([]);
    });
  });
});

describe('the text being written', () => {
  const text = (known: Known) => liveText(known)?.text ?? null;

  it('grows, and is without terminal codes as its message is', () => {
    const known = withText(withText(writing(READ, ''), 'Hel\x1b[1m'), 'lo\x1b[0m');
    expect(liveText(known)).toEqual({ kind: 'text', text: 'Hello' });
  });
  it('is nothing without a block of text, nor does text open one', () => {
    expect(liveText(READ)).toBeNull();
    expect(withText(READ, 'x')).toBe(READ);
  });
  it('a block that begins shows what it is before it has any text', () => {
    expect(liveText(writing(READ, '', 'thinking'))).toEqual({ kind: 'thinking', text: '' });
  });

  // The agent says "a message" (which has the page read the news) and "nothing is being written" in either order, and the
  // news come when they come.
  const news = (known: Known) => withNews(known, page([says(3, 'Hello there. ')]));
  const written = (known: Known) => withState(known, state());
  const start = writing(READ, 'Hello there.');
  it.each([
    ['the end, then the news', [written, news]],
    ['the news, then the end', [news, written]],
  ])('gives way to its message with neither a gap nor a double: %s', (_, steps) => {
    let known = start;
    for (const step of steps) {
      expect(text(known) === null).toBe(ats(known)?.includes(3)); // the one or the other, at every moment
      known = step(known);
    }
    expect(text(known)).toBeNull();
    expect(ats(known)).toContain(3);
  });
  it('gives way also while the last of its text has yet to be told', () => {
    const known = withNews(writing(READ, 'Hello'), page([says(3, 'Hello there.')]));
    expect(text(known)).toBeNull();
    expect(text(withText(known, ' there.'))).toBeNull();
  });
  it('stays when the news have something else, such as the one before it', () => {
    expect(text(withNews(written(start), page([says(3, 'Before.')])))).toBe('Hello there.');
    expect(text(withNews(start, page([message(3, [{ kind: 'thinking', text: 'Hello there.' }])])))).toBe('Hello there.');
  });
  it('is not taken for an earlier message that says the same', () => {
    expect(text(writing(READ, 'two'))).toBe('two');
  });
  it('nor by a page opened in the middle of a reply: only what stands after your message, or a tool’s result, can be it', () => {
    const opened = writing(NOTHING_KNOWN, 'Done');
    const yours = message(4, [{ kind: 'you', text: 'again' }]);
    const result = message(4, [{ kind: 'tool-result', toolId: 't1', text: 'ok', isError: false }]);
    for (const last of [yours, result]) {
      expect(text(withNews(opened, page([says(3, 'Done.'), last])))).toBe('Done');
      expect(text(withNews(opened, page([says(3, 'Done.'), last, says(5, 'Done.')])))).toBeNull();
    }
    // Over by then: its message is there already, or comes.
    expect(text(withNews(written(opened), page([yours, says(5, 'Done.')])))).toBeNull();
  });
  it('does not stand beside the next block', () => {
    expect(text(writing(written(start), ''))).toBe('');
    expect(text(writing(start, 'Another'))).toBe('Another');
    expect(liveText(writing(start, 'Hello there.', 'thinking'))?.kind).toBe('thinking');
  });
  it('the next block is not the one whose message was read, though it says the same', () => {
    expect(text(writing(news(written(start)), 'Hello there.'))).toBe('Hello there.');
  });
  it('a state in the middle of it goes on with it: its message may have been read before', () => {
    expect(text(writing(news(writing(READ, 'Hello')), 'Hello there.'))).toBeNull();
  });
  it('thinking that had no text leaves nothing to wait for', () => {
    expect(liveText(written(writing(READ, '', 'thinking')))).toBeNull();
  });
  it('goes without its message when that does not come, but not while it is written', () => {
    expect(text(withoutWaitingText(written(start)))).toBeNull();
    expect(withoutWaitingText(start)).toBe(start);
  });
  it('stays for its message when its agent ends in the middle, and is no longer written to', () => {
    const ended = withoutAgent(start, 'It crashed');
    expect(text(ended)).toBe('Hello there.');
    expect(withText(ended, ' More')).toBe(ended);
    expect(text(news(ended))).toBeNull();
  });
  const cleared = (...messages: ChatMessage[]) => page(messages, { conversation: 'c2', reset: true });
  it('that began in the next conversation gives way too, whose messages count from their own start', () => {
    // Its agent is in it before the page is, also when what was told last is text of the one before.
    for (const known of [READ, writing(READ, '')]) {
      const next = withState(known, state({ conversation: 'c2', live: { kind: 'text', text: 'Hello there.' } }));
      expect(text(withNews(next, cleared()))).toBe('Hello there.');
      expect(text(withNews(next, cleared(says(0, 'Hello there.'))))).toBeNull();
    }
  });
  it('stays as a new session gets its first conversation, whether its agent named that yet or not', () => {
    const empty = withNews(NOTHING_KNOWN, page([], { conversation: null, after: null }));
    for (const conversation of ['c1', null]) {
      const first = withState(empty, state({ conversation, live: { kind: 'text', text: 'Hello there.' } }));
      expect(text(withNews(first, page([message(0, [{ kind: 'you', text: 'hi' }])], { reset: true })))).toBe('Hello there.');
    }
  });
  it('goes with its conversation (a /clear right behind the reply): written to the end or not, its message read or not', () => {
    const yours = message(0, [{ kind: 'you', text: '/clear' }], 'm9');
    for (const known of [news(written(start)), written(start), start, withoutAgent(start, null)])
      expect(text(withNews(known, cleared(yours)))).toBeNull();
    // Read from its start again it is the same one: the message comes.
    expect(text(withNews(written(start), page([], { reset: true })))).toBe('Hello there.');
  });
});

describe('what it asks', () => {
  const ids = (known: Known) => openAsks(known).map((a) => a.id);
  const asking = withState(READ, state({ asks: [ask('a1'), ask('a2')] }));

  it('one you answered is hidden at once, and asked again when the answer was refused', () => {
    expect(ids(asking)).toEqual(['a1', 'a2']);
    const answered = withAnswered(asking, 'a1');
    expect(ids(answered)).toEqual(['a2']);
    expect(ids(withState(answered, state({ asks: [ask('a1'), ask('a2')] })))).toEqual(['a2']);
    expect(ids(withoutAnswered(answered, 'a1'))).toEqual(['a1', 'a2']);
  });
  it('one it took back stays gone, whatever became of the answer', () => {
    const gone = withState(withAnswered(asking, 'a1'), state({ asks: [ask('a2')] }));
    expect(gone.answered).toEqual([]);
    expect(ids(withoutAnswered(gone, 'a1'))).toEqual(['a2']);
  });
  it('nothing without an agent', () => {
    expect(ids(withoutAgent(asking, null))).toEqual([]);
  });
});

describe('an agent that ends', () => {
  it('by itself says why, until one runs again', () => {
    const ended = withState(withState(READ, state()), state({ work: 'ended', reason: 'It crashed' }));
    expect(ended).toMatchObject({ state: null, ended: 'It crashed', runs: null });
    expect(withState(ended, state({ work: 'starting' }))).toMatchObject({ state: { work: 'starting' }, ended: null });
  });
  it('that was stopped says nothing', () => {
    expect(withState(READ, state({ work: 'ended' })).ended).toBeNull();
  });
  it('says nothing about one in a terminal', () => {
    expect(withoutAgent(withNews(READ, page([], { runs: 'terminal' })), null).runs).toBe('terminal');
  });
});
