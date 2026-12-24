import { describe, expect, it, vi } from 'vitest';
import {
  answersFromChoices,
  chatAnswersFromChoices,
  checkAnswers,
  checkChatAnswers,
  parseDuration,
  pendingQuestions,
  questionsText,
  pendingRequest,
  sendHowText,
  sendToSession,
  waitForTurn,
  MAX_ANSWER_CHARS,
  MAX_SEND_CHARS,
  type SendDeps,
  type TurnStatus,
} from '../../../src/core/sessions/session-control.js';
import { stillUnsafeMessage } from '../../../src/core/sessions/legacy-unsafe.js';

/** Driving a session from outside its terminal: the policy (session-control.ts), with its I/O faked. */

const deps = (over: Partial<SendDeps> = {}, delivered: 'typed' | 'next-turn' | null = null): SendDeps & { posted: string[] } => {
  const posted: string[] = [];
  return {
    posted,
    post: vi.fn(async (_id: string, body: string) => (posted.push(body), { delivery: delivered })),
    hostRuns: () => false,
    runningOutside: () => false,
    start: vi.fn(async () => true),
    state: () => 'idle',
    archived: () => null,
    ...over,
  };
};
const NOW = () => new Date('2026-10-02T09:00:00Z');

describe('sendToSession', () => {
  it('in the PTY host: says what the comment route did — typed in, or left for the end of the turn (reviewed: not a second look at the state)', async () => {
    const d = deps({ hostRuns: () => true, state: () => 'working' }, 'typed'); // the route typed it; the state read after says otherwise
    expect(await sendToSession('s', '  Run the tests  ', d, { now: NOW })).toEqual({
      ok: true,
      how: 'typed',
      sentAt: '2026-10-02T09:00:00.000Z',
    });
    expect(d.posted).toEqual(['Run the tests']);
    expect(await sendToSession('s', 'x', deps({ hostRuns: () => true }, 'next-turn'))).toMatchObject({ how: 'next-turn' });
    // The host runs it but the route typed nothing (it had nothing pending to nudge): its next turn.
    expect(await sendToSession('s', 'x', deps({ hostRuns: () => true }, null))).toMatchObject({ how: 'next-turn' });
  });

  it('an agent still running as started --unsafe before the retirement is refused, nothing posted (remove next release)', async () => {
    const d = deps({ stillUnsafe: (id) => (id === 's' ? 'old-host' : null), hostRuns: () => true });
    expect(await sendToSession('s', 'Run the tests', d)).toEqual({ ok: false, status: 409, error: stillUnsafeMessage('old-host') });
    expect(stillUnsafeMessage('old-host')).toContain('run `dirigent pty-host --restart`');
    expect(d.posted).toEqual([]);
    expect(d.start).not.toHaveBeenCalled();
    expect(await sendToSession('t', 'x', d)).toMatchObject({ ok: true });
  });

  it('running in a terminal outside work: queued for its next turn there, nothing started', async () => {
    const d = deps({ runningOutside: () => true });
    expect(await sendToSession('s', 'x', d)).toMatchObject({ ok: true, how: 'outside' });
    expect(d.start).not.toHaveBeenCalled();
  });

  it('not running anywhere: its Claude is started for it; a start that fails says the note waits', async () => {
    const d = deps();
    expect(await sendToSession('s', 'x', d)).toMatchObject({ ok: true, how: 'started' });
    expect(d.start).toHaveBeenCalledWith('s');
    expect(await sendToSession('s', 'x', deps({ start: async () => false }))).toMatchObject({
      ok: false,
      status: 502,
      error: expect.stringContaining('queued'),
    });
  });

  it('a start that says why it can’t (for a session in Chat: what to do about it) is said', async () => {
    const start = async () => ({ error: 'restart the PTY host' });
    const d = deps({ start });
    const r = await sendToSession('s', 'x', d);
    expect(r).toEqual({
      ok: false,
      status: 502,
      error: 'queued for when it runs, but its Claude could not be started: restart the PTY host',
      queued: true,
    });
    expect(d.posted).toEqual(['x']);
  });

  it('refused: empty, too long, archived', async () => {
    expect(await sendToSession('s', '   ', deps())).toMatchObject({ ok: false, status: 400 });
    expect(await sendToSession('s', 'x'.repeat(MAX_SEND_CHARS + 1), deps())).toMatchObject({ ok: false, status: 400 });
    // Saying how to bring it back: there is no `work restore` (an agent tried commands until `dirigent tree` worked; `dirigent start` restores it).
    expect(
      await sendToSession('s', 'x', deps({ archived: () => ({ target: 'straumur-backend', branch: 'deploy-monitor' }) })),
    ).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining('`dirigent start straumur-backend deploy-monitor`'),
    });
  });

  it('says how in a line', () => {
    expect(sendHowText('typed')).toContain('typed into its terminal');
    expect(sendHowText('typed', undefined, { inChat: true })).toBe('sent: its agent has it now, in its Chat');
    expect(sendHowText('started')).toContain('started');
    expect(sendHowText('outside')).toContain('outside Dirigent');
    expect(sendHowText('next-turn')).toContain('when the turn ends');
    expect(sendHowText('loop-held')).toMatch(/NOT delivered.*Do not send it again/);
  });

  describe("from another session's agent (message-threads.ts)", () => {
    it('yours (no sender), or one "from" the session itself, never reaches the gate', async () => {
      const gate = vi.fn(() => ({ kind: 'held' as const }));
      expect(await sendToSession('s1', 'go', deps({ gate }, 'typed'), { now: NOW })).toMatchObject({ ok: true, how: 'typed' });
      expect(await sendToSession('s1', 'go', deps({ gate }, 'typed'), { now: NOW, from: 's1' })).toMatchObject({ ok: true, how: 'typed' });
      expect(gate).not.toHaveBeenCalled();
    });

    it('let through: sent as ever, and how it went is noted for a repeat', async () => {
      const gate = vi.fn(() => ({ kind: 'deliver' as const }));
      const delivered = vi.fn();
      const d = deps({ gate, delivered }, 'typed');
      expect(await sendToSession('s1', ' go ', d, { now: NOW, from: 's2' })).toMatchObject({ ok: true, how: 'typed' });
      expect(gate).toHaveBeenCalledWith('s2', 's1', 'go', NOW());
      expect(delivered).toHaveBeenCalledWith('s2', 's1', 'go', 'typed');
      expect(d.posted).toEqual(['go']);
    });

    it('held: says so, posts nothing, starts nothing', async () => {
      const d = deps({ gate: () => ({ kind: 'held' }) });
      expect(await sendToSession('s1', 'go', d, { now: NOW, from: 's2' })).toEqual({
        ok: true,
        how: 'loop-held',
        sentAt: NOW().toISOString(),
      });
      expect(d.posted).toEqual([]);
      expect(d.start).not.toHaveBeenCalled();
    });

    it("a repeat is not sent again and says so, with the first one's time; too many held is a refusal (409)", async () => {
      const first = '2026-10-02T08:59:40.000Z';
      const d = deps({ gate: () => ({ kind: 'duplicate', how: 'started', at: first }) });
      expect(await sendToSession('s1', 'go', d, { now: NOW, from: 's2' })).toEqual({
        ok: true,
        how: 'started',
        sentAt: first,
        repeat: true,
      });
      expect(sendHowText('started', undefined, { repeat: true })).toMatch(/^not sent again: this same message was sent moments ago/);
      expect(sendHowText('loop-held', undefined, { repeat: true })).toMatch(/^held, NOT delivered/);
      const full = deps({ gate: () => ({ kind: 'full' }) });
      expect(await sendToSession('s1', 'go', full, { now: NOW, from: 's2' })).toMatchObject({
        ok: false,
        status: 409,
        error: expect.stringContaining('Do not send it again'),
      });
      expect([...d.posted, ...full.posted]).toEqual([]);
    });

    it('queueing fails: the gate is told, so the retry is neither a repeat nor counted', async () => {
      const failed = vi.fn();
      const delivered = vi.fn();
      const d = deps({
        gate: () => ({ kind: 'deliver' }),
        failed,
        delivered,
        post: vi.fn(async () => Promise.reject(new Error('host away'))),
      });
      await expect(sendToSession('s1', 'go', d, { now: NOW, from: 's2' })).rejects.toThrow('host away');
      expect(failed).toHaveBeenCalledWith('s2', 's1', 'go');
      expect(delivered).not.toHaveBeenCalled();
    });

    it('queued, but its agent could not be started: it IS queued — said so, and a retry would be a repeat', async () => {
      const failed = vi.fn();
      const delivered = vi.fn();
      const d = deps({ gate: () => ({ kind: 'deliver' }), failed, delivered, start: vi.fn(async () => false) });
      expect(await sendToSession('s1', 'go', d, { now: NOW, from: 's2' })).toMatchObject({ ok: false, status: 502, queued: true });
      expect(delivered).toHaveBeenCalledWith('s2', 's1', 'go', 'next-turn');
      expect(failed).not.toHaveBeenCalled();
    });

    it('an archived session refuses before anything is counted', async () => {
      const gate = vi.fn(() => ({ kind: 'deliver' as const }));
      const d = deps({ gate, archived: () => ({ target: 'api', branch: 'x' }) });
      expect(await sendToSession('s1', 'go', d, { now: NOW, from: 's2' })).toMatchObject({ ok: false, status: 409 });
      expect(gate).not.toHaveBeenCalled();
    });
  });
});

describe('waitForTurn', () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  };

  it('without `after`: returns as soon as it isn’t working', async () => {
    const statuses: TurnStatus[] = [
      { state: 'working', since: 'x' },
      { state: 'working', since: 'x' },
      { state: 'idle', since: '2026-10-02T09:01:00Z', summary: 'Done.' },
    ];
    const c = clock();
    const r = await waitForTurn('s', { ...c, status: () => statuses.shift() ?? null }, { timeoutMs: 60_000 });
    expect(r).toEqual({ ok: true, status: { state: 'idle', since: '2026-10-02T09:01:00Z', summary: 'Done.' } });
    expect(c.now()).toBe(2000); // two polls
  });

  it('with `after`: the turn before the message doesn’t count; asking you does', async () => {
    const statuses: TurnStatus[] = [
      { state: 'idle', since: '2026-10-02T08:00:00Z' }, // the old turn
      { state: 'working', since: '2026-10-02T09:00:01Z' },
      { state: 'needs_input', since: '2026-10-02T09:00:30Z', summary: 'Bash npm test' },
    ];
    const r = await waitForTurn(
      's',
      { ...clock(), status: () => statuses.shift() ?? null },
      { after: '2026-10-02T09:00:00Z', timeoutMs: 60_000 },
    );
    expect(r).toMatchObject({ ok: true, status: { state: 'needs_input' } });
  });

  it('gives up at the timeout, with the state it saw', async () => {
    const r = await waitForTurn('s', { ...clock(), status: () => ({ state: 'working', since: 'x' }) }, { timeoutMs: 5000 });
    expect(r).toEqual({ ok: false, reason: 'timeout', status: { state: 'working', since: 'x' } });
  });
});

describe('the small helpers', () => {
  it('pendingRequest: only while waiting on a permission prompt', () => {
    const request = { tool: 'Bash', detail: 'npm test' };
    expect(pendingRequest({ state: 'needs_input', request })).toEqual(request);
    expect(pendingRequest({ state: 'needs_input' })).toBeNull(); // a question, not a tool call
    expect(pendingRequest({ state: 'idle', request })).toBeNull();
    expect(pendingRequest(null)).toBeNull();
  });

  it('parseDuration: s, m, h or plain seconds', () => {
    expect(parseDuration('90s')).toBe(90_000);
    expect(parseDuration('15m')).toBe(900_000);
    expect(parseDuration('1.5h')).toBe(5_400_000);
    expect(parseDuration('30')).toBe(30_000);
    expect(parseDuration('soon')).toBeNull();
  });
});

describe('answering a question menu', () => {
  const colour = {
    question: 'Pick a colour',
    multiSelect: false,
    options: [{ label: 'Red' }, { label: 'Green', description: 'the calm one' }],
  };
  const size = { question: 'Pick a size', multiSelect: false, options: [{ label: 'S' }, { label: 'L' }] };

  it('--choose: a number among its options picks it; anything else is your words; one per question', () => {
    expect(answersFromChoices([colour], ['2'])).toEqual({ ok: true, answers: [{ option: 2 }] });
    expect(answersFromChoices([colour], ['Purple'])).toEqual({ ok: true, answers: [{ text: 'Purple' }] });
    // Not one of its options: your words.
    expect(answersFromChoices([colour], ['7'])).toEqual({ ok: true, answers: [{ text: '7' }] });
    expect(answersFromChoices([colour, size], ['1', '2'])).toEqual({ ok: true, answers: [{ option: 1 }, { option: 2 }] });
    expect(answersFromChoices([colour, size], ['1'])).toEqual({
      ok: false,
      error: 'it asks 2 questions: give one answer for each, in order',
    });
  });

  it('as sent: an option it has, or words; several-option questions are the terminal’s', () => {
    expect(checkAnswers([colour], [{ option: 3 }])).toEqual({ ok: false, error: '"Pick a colour" has options 1 to 2' });
    expect(checkAnswers([colour], [{ text: '  ' }])).toEqual({ ok: false, error: 'no answer for "Pick a colour"' });
    expect(checkAnswers([colour], [{ text: 'a\nb' }])).toEqual({ ok: true, answers: [{ text: 'a b' }] });
    expect(checkAnswers([{ ...colour, multiSelect: true }], [{ option: 1 }]).ok).toBe(false);
    expect(checkAnswers([colour], 'nope').ok).toBe(false);
  });

  it('what it waits on, and how it is printed', () => {
    expect(pendingQuestions({ state: 'needs_input', questions: [colour] })).toEqual([colour]);
    expect(pendingQuestions({ state: 'working', questions: [colour] })).toBeNull();
    expect(questionsText([colour])).toBe('Pick a colour\n   1. Red\n   2. Green — the calm one\n   or your own words');
  });
});

describe('answering a question of a session in Chat', () => {
  const colour = { question: 'Pick a colour', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }] };
  const sizes = { question: 'Which sizes', multiSelect: true, options: [{ label: 'S' }, { label: 'M' }, { label: 'L' }] };

  it('as sent: several options where the question takes them, your own words beside them, in either shape', () => {
    expect(checkChatAnswers([colour, sizes], [{ picks: [2] }, { picks: [3, 1], text: 'and XL' }])).toEqual({
      ok: true,
      answers: [{ picks: [2] }, { picks: [3, 1], text: 'and XL' }],
    });
    // The Inbox's and `dirigent answer`'s shape.
    expect(checkChatAnswers([colour, sizes], [{ option: 1 }, { text: 'none' }])).toEqual({
      ok: true,
      answers: [{ picks: [1] }, { text: 'none' }],
    });
    // Words as they were written: no prompt is typed into. One picked twice is picked.
    expect(checkChatAnswers([colour], [{ text: ' a\nb ' }])).toEqual({ ok: true, answers: [{ text: ' a\nb ' }] });
    expect(checkChatAnswers([colour], [{ picks: [1, 1], text: ' ' }])).toEqual({ ok: true, answers: [{ picks: [1] }] });
  });

  it('refused: two options for a question that takes one, an option it hasn’t, no answer, too long, not one each', () => {
    const error = (answers: unknown, questions = [colour]) => {
      const r = checkChatAnswers(questions, answers);
      return r.ok ? null : r.error;
    };
    expect(error([{ picks: [1, 2] }])).toBe('"Pick a colour" takes one option');
    for (const bad of [{ picks: [3] }, { picks: [0] }, { picks: [1.5] }, { picks: ['1'] }, { picks: 1 }, { option: 3 }, { option: 'x' }])
      expect(error([bad])).toBe('"Pick a colour" has options 1 to 2');
    for (const none of [{}, null, 'Red', { text: ' \n' }, { picks: [] }, { text: 5 }])
      expect(error([none])).toBe('no answer for "Pick a colour"');
    expect(error([{ text: 'x'.repeat(MAX_ANSWER_CHARS + 1) }])).toContain(`over ${MAX_ANSWER_CHARS} characters`);
    expect(error('nope')).toBe('it asks 1 question: give one answer for each, in order');
    expect(error([{ picks: [1] }], [colour, sizes])).toBe('it asks 2 questions: give one answer for each, in order');
  });

  it('--choose: a number or several pick options, anything else is your words', () => {
    expect(chatAnswersFromChoices([colour, sizes], ['2', '1, 3'])).toEqual({ ok: true, answers: [{ picks: [2] }, { picks: [1, 3] }] });
    expect(chatAnswersFromChoices([colour, sizes], ['Purple', '2'])).toEqual({ ok: true, answers: [{ text: 'Purple' }, { picks: [2] }] });
    // Not all options of it: your words.
    expect(chatAnswersFromChoices([colour], ['7'])).toEqual({ ok: true, answers: [{ text: '7' }] });
    expect(chatAnswersFromChoices([sizes], ['10,000'])).toEqual({ ok: true, answers: [{ text: '10,000' }] });
    expect(chatAnswersFromChoices([colour], ['1,2'])).toEqual({ ok: false, error: '"Pick a colour" takes one option' });
    expect(chatAnswersFromChoices([colour, sizes], ['1'])).toMatchObject({ ok: false });
    expect(chatAnswersFromChoices([colour], ['1', '2'])).toMatchObject({ ok: false });
  });

  it('printed: how to give several, where a terminal is needed otherwise', () => {
    expect(questionsText([sizes])).toContain('Which sizes (several may be picked: answer it in its terminal)');
    const inChat = questionsText([colour, sizes], { inChat: true });
    expect(inChat).toContain('2. Which sizes (several may be picked: `--choose 1,3`)');
    expect(inChat).not.toContain('terminal');
    expect(inChat).toContain('1. Pick a colour\n'); // one option: nothing to add
  });
});
