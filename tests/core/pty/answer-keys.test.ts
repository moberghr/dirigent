import { describe, it, expect } from 'vitest';
import type { SessionQuestion } from '../../../src/core/api-types.js';
import type { ChatAnswer, ChatAsk, ChatOutcome } from '../../../src/core/chat/chat-live.js';
import {
  answerChat,
  answerSpecFrom,
  chatAnswerFrom,
  checkAnswerScreen,
  isAnswerRefusal,
  type AnswerSpec,
} from '../../../src/core/pty/answer-keys.js';

const input = {
  permissionDialog: {
    check: (screen: string) => (screen.includes('Do you want') ? ({ ok: true } as const) : ({ ok: false, reason: 'no-dialog' } as const)),
    keys: { allow: '\r', deny: '\x1b' },
  },
};

describe('answer-keys: an answer checked on the screen, and read off the wire', () => {
  it('the agent’s own check decides; an agent that has none, or a request it can’t read, is refused', () => {
    const request = { tool: 'Bash', detail: 'npm test' };
    expect(checkAnswerScreen(input, ' Do you want to proceed?', { request })).toEqual({ answered: true });
    expect(checkAnswerScreen(input, '❯ ', { request })).toEqual({ answered: false, why: 'no-dialog' });
    expect(checkAnswerScreen(input, '', { questions: [] })).toEqual({ answered: false, why: 'no-reader' });
    const throwing = {
      questionMenu: {
        check: () => {
          throw new Error('bad');
        },
        keys: () => [],
      },
    };
    expect(checkAnswerScreen(throwing, '', { questions: [] })).toEqual({ answered: false, why: 'other-menu' });
  });

  it('a spec has keys and a request or questions; a sane pause', () => {
    expect(answerSpecFrom({ keys: ['\r'], request: { tool: 'Bash', detail: 'x' } })).toEqual({
      keys: ['\r'],
      request: { tool: 'Bash', detail: 'x' },
    });
    expect(answerSpecFrom({ keys: ['1', '\r'], questions: [], gapMs: 300 })).toEqual({ keys: ['1', '\r'], questions: [], gapMs: 300 });
    expect(answerSpecFrom({ keys: ['1'], questions: [], gapMs: 99_999 })).toEqual({ keys: ['1'], questions: [] });
    expect(answerSpecFrom({ keys: [], request: { tool: 'Bash' } })).toBeNull();
    expect(answerSpecFrom({ keys: [1], request: { tool: 'Bash' } })).toBeNull();
    expect(answerSpecFrom({ keys: ['\r'] })).toBeNull();
    expect(answerSpecFrom(null)).toBeNull();
    expect(isAnswerRefusal('draft')).toBe(true);
    expect(isAnswerRefusal('nope')).toBe(false);
  });

  it('a spec may carry the decision itself: allow or deny for a prompt, answers for questions, and nothing else', () => {
    const request = { tool: 'Bash', detail: 'x' };
    expect(answerSpecFrom({ keys: ['\r'], request, decision: 'allow' })).toEqual({ keys: ['\r'], request, decision: 'allow' });
    expect(answerSpecFrom({ keys: ['\r'], request, decision: 'deny' })?.decision).toBe('deny');
    // `always` is a Chat page's own button, by the ask's id: no prompt on a screen has it.
    for (const decision of ['always', 'yes', true, null, { answers: [] }])
      expect(answerSpecFrom({ keys: ['\r'], request, decision })).toBeNull();

    const questions = [{ question: 'Which?', options: [] }];
    const answers = [{ picks: [1, 3] }, { text: 'mine' }, { picks: [2], text: 'and mine' }];
    expect(answerSpecFrom({ keys: ['1'], questions, decision: { answers } })).toEqual({ keys: ['1'], questions, decision: { answers } });
    for (const decision of [
      'allow',
      null,
      {},
      { answers: 'x' },
      { answers: [null] },
      { answers: [{}] },
      { answers: [{ picks: [0] }] },
      { answers: [{ picks: ['1'] }] },
      { answers: [{ text: 1 }] },
    ])
      expect(answerSpecFrom({ keys: ['1'], questions, decision })).toBeNull();
  });

  it('no keys at all: an answer only an agent in Chat can take, never one typed as nothing in a terminal', () => {
    const request = { tool: 'Bash', detail: 'x' };
    expect(answerSpecFrom({ keys: [], request, decision: 'allow' })).toEqual({ keys: [], request, decision: 'allow' });
    expect(answerSpecFrom({ keys: [], request })).toBeNull();
    const screen = ' Do you want to proceed?';
    expect(checkAnswerScreen(input, screen, { request, keys: ['\r'] })).toEqual({ answered: true });
    expect(checkAnswerScreen(input, screen, { request, keys: [] })).toEqual({ answered: false, why: 'no-reader' });
  });

  it("a Chat page's own answer: an ask's id, and one answer to it", () => {
    expect(chatAnswerFrom({ askId: 'a', answer: 'always' })).toEqual({ askId: 'a', answer: 'always' });
    expect(chatAnswerFrom({ askId: 'a', answers: [{ picks: [1] }], more: 1 })).toEqual({ askId: 'a', answers: [{ picks: [1] }] });
    // A no with what to do instead; a form's values, or that you don't fill it in.
    expect(chatAnswerFrom({ askId: 'a', answer: 'deny', words: 'not there' })).toEqual({ askId: 'a', answer: 'deny', words: 'not there' });
    expect(chatAnswerFrom({ askId: 'a', answer: 'deny', words: ' ' })).toEqual({ askId: 'a', answer: 'deny' });
    expect(chatAnswerFrom({ askId: 'a', form: { x: 1, y: ['z'] } })).toEqual({ askId: 'a', form: { x: 1, y: ['z'] } });
    expect(chatAnswerFrom({ askId: 'a', decline: true })).toEqual({ askId: 'a', decline: true });
    for (const wrong of [
      null,
      {},
      { askId: 'a', answer: 'allow', words: 'but not there' },
      { askId: 'a', answer: 'deny', words: 7 },
      { askId: 'a', words: 'x' },
      { askId: 'a', form: { x: null } },
      { askId: 'a', form: 'x' },
      { askId: 'a', form: {}, decline: true },
      { askId: 'a', decline: false },
      { askId: 'a', answer: 'deny', decline: true },
      { answer: 'allow' },
      { askId: '', answer: 'allow' },
      { askId: 'a' },
      { askId: 'a', answer: 'maybe' },
      { askId: 'a', answers: [{ picks: [-1] }] },
      { askId: 'a', answer: 'allow', answers: [] },
    ])
      expect(chatAnswerFrom(wrong)).toBeNull();
  });
});

describe('answerChat: what you were shown, found among the asks an agent in Chat holds', () => {
  const prompt = (id: string, tool: string, detail: string): ChatAsk => ({ id, at: '', request: { tool, detail } });
  const menu = (id: string, ...questions: string[]): ChatAsk => ({
    id,
    at: '',
    questions: questions.map((question) => ({ question, options: [] })) as unknown as ChatAsk['questions'],
  });
  const chat = (asks: ChatAsk[], outcome: ChatOutcome = { ok: true }) => {
    const answered: ChatAnswer[] = [];
    return { answered, asks: () => asks, answer: (a: ChatAnswer) => (answered.push(a), outcome) };
  };
  const shown = (detail: string, decision?: 'allow' | 'deny'): AnswerSpec => ({
    keys: ['\r'],
    request: { tool: 'Bash', detail },
    ...(decision ? { decision } : {}),
  });
  const asked = (...questions: string[]): AnswerSpec =>
    ({
      keys: ['1'],
      questions: questions.map((question) => ({ question, options: [] })),
      decision: { answers: questions.map(() => ({ picks: [2] })) },
    }) as unknown as AnswerSpec;

  it('exactly one is it: answered, by its id', () => {
    const c = chat([prompt('1', 'Bash', 'npm test'), prompt('2', 'Bash', 'rm x'), menu('3', 'Which?')]);
    expect(answerChat(c, shown('rm x', 'deny'))).toEqual({ answered: true });
    expect(answerChat(c, asked('Which?'))).toEqual({ answered: true });
    expect(c.answered).toEqual([
      { askId: '2', answer: 'deny' },
      { askId: '3', answers: [{ picks: [2] }] },
    ]);
  });

  it('none, another, or two that read the same: refused, and nothing answered', () => {
    const none = chat([menu('3', 'Which?')]);
    expect(answerChat(none, shown('rm x', 'allow'))).toEqual({ answered: false, why: 'no-dialog' });
    expect(answerChat(chat([prompt('1', 'Bash', 'x')]), asked('Which?'))).toEqual({ answered: false, why: 'no-menu' });

    const other = chat([prompt('1', 'Bash', 'npm test'), prompt('2', 'Write', 'rm x'), menu('3', 'Which?', 'And?')]);
    expect(answerChat(other, shown('rm x', 'allow'))).toEqual({ answered: false, why: 'other-request' });
    expect(answerChat(other, asked('Which?'))).toEqual({ answered: false, why: 'other-menu' });
    expect(answerChat(other, asked('And?', 'Which?'))).toEqual({ answered: false, why: 'other-menu' });

    const twice = chat([prompt('1', 'Bash', 'rm x'), prompt('2', 'Bash', 'rm x'), menu('3', 'Which?'), menu('4', 'Which?')]);
    expect(answerChat(twice, shown('rm x', 'allow'))).toEqual({ answered: false, why: 'other-request' });
    expect(answerChat(twice, asked('Which?'))).toEqual({ answered: false, why: 'other-menu' });
    expect([...none.answered, ...other.answered, ...twice.answered]).toEqual([]);
  });

  it("a form is the page's alone: no prompt or menu shown elsewhere is ever taken for it", () => {
    const c = chat([{ id: '1', at: '', form: { server: 'tiny', message: 'rm x', fields: [] } }]);
    expect(answerChat(c, shown('rm x', 'allow'))).toEqual({ answered: false, why: 'no-dialog' });
    expect(answerChat(c, asked('rm x'))).toEqual({ answered: false, why: 'no-menu' });
    expect(c.answered).toEqual([]);
  });

  it('a menu of the same words with other options, or in another order, isn’t the one you saw: your pick is a number', () => {
    const menuOf = (labels: string[], multiSelect = false): SessionQuestion[] => [
      { question: 'Delete the old table?', multiSelect, options: labels.map((label) => ({ label })) },
    ];
    const first = (questions: SessionQuestion[]): AnswerSpec => ({ keys: ['1'], questions, decision: { answers: [{ picks: [1] }] } });
    const seen = first(menuOf(['Keep it', 'Delete it']));
    const holds = (questions: SessionQuestion[]) => chat([{ id: '3', at: '', questions }]);

    const same = holds(menuOf(['Keep it', 'Delete it']));
    expect(answerChat(same, seen)).toEqual({ answered: true });
    expect(same.answered).toHaveLength(1);
    for (const now of [
      menuOf(['Delete it', 'Keep it']),
      menuOf(['Rename it', 'Delete it']),
      menuOf(['Keep it', 'Delete it', 'Ask me later']),
      menuOf(['Keep it']),
      menuOf(['Keep it', 'Delete it'], true),
    ]) {
      const c = holds(now);
      expect(answerChat(c, seen), JSON.stringify(now)).toEqual({ answered: false, why: 'other-menu' });
      expect(c.answered).toEqual([]);
    }
    // Off the wire it may hold no options at all.
    expect(answerChat(same, first([{ question: 'Delete the old table?' }] as SessionQuestion[]))).toEqual({
      answered: false,
      why: 'other-menu',
    });
  });

  it('a spec with keys alone (a caller from before) answers nothing here: an agent in Chat reads no keys', () => {
    const c = chat([prompt('1', 'Bash', 'rm x')]);
    expect(answerChat(c, shown('rm x'))).toEqual({ answered: false, why: 'no-reader' });
    expect(c.answered).toEqual([]);
  });

  it('what the agent’s own refusal means to a caller of an answer', () => {
    const one = [prompt('1', 'Bash', 'rm x')];
    const why = (o: ChatOutcome) => answerChat(chat(one, o), shown('rm x', 'allow'));
    expect(why({ ok: false, why: 'gone' })).toEqual({ answered: false, why: 'gone' });
    expect(why({ ok: false, why: 'no-ask' })).toEqual({ answered: false, why: 'no-dialog' }); // answered meanwhile
    expect(answerChat(chat([menu('3', 'Which?')], { ok: false, why: 'bad-answer' }), asked('Which?'))).toEqual({
      answered: false,
      why: 'other-menu',
    });
  });
});
