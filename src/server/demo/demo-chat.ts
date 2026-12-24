import type { Context, Hono } from 'hono';
import type { ChatQuestionAnswer, RunsIn, SessionQuestion } from '../../core/api-types.js';
import type { ChatAbout, ChatAsk, ChatSentMessage, ChatSentState, ChatState } from '../../core/chat/chat-live.js';
import type { ChatPage, ChatRecord } from '../../core/chat/chat-view.js';
import type { ChatPageWire, ChatSentWire, ChatTicketWire, RunsInRefusedWire, RunsInWire } from '../../core/chat/chat-wire.js';
import { demoUuid, type DemoConversation, type DemoScenario } from './scenario.js';

/**
 * The demo's Chat: the routes of a session in Chat (core/chat/chat-wire.ts) over the scenario's conversations, with an
 * agent that is played. No agent runs and there is no PTY host to follow, so a page carries what a follower would have been
 * told (`live`), and is read again at every `sessions-changed`.
 *
 * What you write decides what it does: the word "permission" makes it ask to run something, "question" makes it open a
 * menu, anything else gets an answer, written a few words at a time. All of it in the scenario's own time. A message with
 * the word "refuse" is refused and reaches nobody.
 */

/** A page of a conversation, in messages (a real one is cut by bytes). */
const PAGE = 15;
/** The played agent's pace: before it says anything, between two pieces of its text, and for a command it runs. */
const THINK_MS = 1000;
const WRITE_MS = 500;
const RUN_MS = 2000;
const WORDS_AT_ONCE = 8;

const ABOUT: ChatAbout = {
  models: [
    { value: 'default', resolved: 'claude-sonnet', name: 'Default (recommended)', description: 'The model your plan suggests' },
    { value: 'opus', resolved: 'claude-opus', name: 'Opus', description: 'Most capable, for complex work' },
    { value: 'sonnet', resolved: 'claude-sonnet', name: 'Sonnet', description: 'Best for everyday tasks' },
    { value: 'haiku', resolved: 'claude-haiku', name: 'Haiku', description: 'Fastest, for quick answers' },
  ],
  modes: ['default', 'acceptEdits', 'plan', 'auto'],
  commands: [
    { name: 'clear', description: 'Start a new conversation with an empty context', aliases: ['reset', 'new'] },
    { name: 'code-review', description: 'Review the current diff for bugs', argumentHint: '[level] [target]' },
    { name: 'compact', description: 'Summarize the conversation to free up context', argumentHint: '[what to keep]' },
    { name: 'context', description: 'Show what fills the context' },
    { name: 'cost', description: 'Show what this session used' },
    { name: 'init', description: 'Write a CLAUDE.md for this codebase' },
    { name: 'model', description: 'Set the model', argumentHint: '[model]' },
    { name: 'pr-comments', description: 'Get the comments of a pull request', argumentHint: '[number]' },
    { name: 'release-notes', description: 'Show what is new in Claude Code' },
    { name: 'review', description: 'Review a pull request', argumentHint: '[number]' },
    { name: 'security-review', description: 'Look for security problems in the changes of this branch' },
    { name: 'simplify', description: 'Look for changed code that could be simpler, and fix it' },
  ],
};

const TESTS = { command: 'npm test', description: 'Run the tests' };
const CHECKS: SessionQuestion[] = [
  {
    question: 'Which checks should run before I push?',
    header: 'Checks',
    multiSelect: true,
    options: [
      { label: 'Unit tests', description: 'About a minute' },
      { label: 'Lint and types', description: 'Half a minute' },
      { label: 'Browser tests', description: 'Six minutes' },
    ],
  },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ARCHIVED = 'it is archived: restore it first';
const ASK_GONE = "Claude Code doesn't ask that any more: it was answered, or its turn ended";
const NO_ANSWER = "that isn't an answer to what it asks";

type Session = NonNullable<ReturnType<DemoScenario['sessions']['get']>>;
export type DemoPicture = Extract<ChatRecord, { kind: 'picture' }>;
/** A message of yours: what it says, and its id (the one its page gave it, if it did). */
interface Message {
  records: ChatRecord[];
  text: string;
  id: string;
}

/** What the played agent does in one session. */
interface Agent {
  /** Moves on when a turn ends or is cut: what was planned for the one before does nothing then. */
  turn: number;
  live: ChatState['live'];
  ask: ChatAsk | null;
  /** Sent while it works: taken one by one once its turn ends. */
  queue: Message[];
  /** What became of each message it was sent. */
  sent: ChatSentMessage[];
  model: string;
  mode: string;
}

export interface DemoChat {
  /** A session just made runs in Chat (the setting `chat.newSessions`): its agent starts with the prompt, or waits for your first message. */
  begin: (id: string, prompt?: string) => void;
  /** `dirigent send`'s message to a session in Chat. */
  send: (id: string, text: string) => void;
  /** Allow / Deny from the Inbox, as `DemoScenario.answer` for a session in its terminal: why it can't be, or null. */
  answer: DemoScenario['answer'];
}

/** `picture`: one pasted in this demo, by its id; null: there is none. */
export function mountDemoChat(app: Hono, scenario: DemoScenario, picture: (id: string) => DemoPicture | null): DemoChat {
  const agents = new Map<string, Agent>();
  let asked = 0;
  let named = 0;
  /** The id of a message that comes without one. */
  const newId = () => demoUuid(`message:${++named}`);

  const agentOf = (id: string): Agent => {
    const known = agents.get(id);
    if (known) return known;
    const agent: Agent = { turn: 0, live: null, ask: null, queue: [], sent: [], model: 'sonnet', mode: 'default' };
    agents.set(id, agent);
    return agent;
  };
  /** How its agent runs; null: it doesn't (nothing was asked of it yet, or it sleeps). */
  const runsOf = (s: Session): RunsIn | null => (s.archivedAt || !s.attention || scenario.wire(s).asleep ? null : (s.runsIn ?? 'terminal'));
  const isBusy = (s: Session): boolean => !!s.attention && s.attention.state !== 'idle';

  const stateOf = (s: Session): ChatState => {
    const { live, ask, queue, sent, model, mode } = agentOf(s.id);
    return {
      work: isBusy(s) ? 'working' : 'idle',
      conversation: s.conversation.messages.length ? s.conversation.id : null,
      live,
      asks: ask ? [ask] : [],
      queued: queue.length,
      sent,
      model,
      mode,
    };
  };

  // -- the played agent ---------------------------------------------------------

  /** The turn's next step; none once that turn ended or was cut. */
  const next = (s: Session, ms: number, step: () => void): void => {
    const { turn } = agentOf(s.id);
    scenario.after(ms, () => {
      if (agentOf(s.id).turn === turn && !s.archivedAt) step();
    });
  };

  /** These messages are that now. */
  const settleSent = (s: Session, which: (m: ChatSentMessage) => boolean, is: ChatSentState): void => {
    const agent = agentOf(s.id);
    agent.sent = agent.sent.map((m) => (which(m) ? { ...m, is } : m));
  };

  /** Its turn starts with your message. */
  const take = (s: Session, m: Message): void => {
    settleSent(s, ({ id }) => id === m.id, 'taken');
    scenario.say(s.id, m.records, m.id);
    scenario.setState(s.id, 'working', firstLine(m.text) || 'A picture');
    next(s, THINK_MS, () => {
      if (/permission/i.test(m.text)) askToRun(s);
      else if (/question/i.test(m.text)) askWhich(s);
      else write(s, replyTo(m.text));
    });
  };

  /** Your message reaches it: at once, or once the turn it is in ends. */
  const deliver = (s: Session, m: Message): void => {
    const agent = agentOf(s.id);
    agent.sent = [...agent.sent, { id: m.id, is: 'waits' }];
    if (!isBusy(s)) return take(s, m);
    agent.queue.push(m);
    scenario.changed();
  };

  /** `text` written a few words at a time, then as a message: with that its turn ends. */
  const write = (s: Session, text: string): void => {
    const agent = agentOf(s.id);
    const words = text.split(/(?<=\s)/);
    const upTo = (n: number): void => {
      if (n >= words.length) {
        agent.live = null;
        scenario.say(s.id, [{ kind: 'text', text }]);
        return end(s, text);
      }
      agent.live = { kind: 'text', text: words.slice(0, n).join('') };
      scenario.changed();
      next(s, WRITE_MS, () => upTo(n + WORDS_AT_ONCE));
    };
    upTo(WORDS_AT_ONCE);
  };

  const end = (s: Session, summary: string): void => {
    const agent = agentOf(s.id);
    agent.turn++;
    agent.live = null;
    agent.ask = null;
    settleSent(s, (m) => m.is === 'taken', 'done');
    const waiting = agent.queue.shift();
    if (waiting) take(s, waiting);
    else scenario.setState(s.id, 'idle', firstLine(summary));
  };

  /** A tool call it needs you for: the call is in the conversation, the ask beside it. */
  const ask = (s: Session, tool: string, input: object, what: Pick<ChatAsk, 'request' | 'input' | 'always' | 'questions'>): void => {
    const id = `demo-ask-${++asked}`;
    const toolId = `toolu_${id}`;
    scenario.say(s.id, [{ kind: 'tool', id: toolId, name: tool, input }]);
    agentOf(s.id).ask = { id, at: new Date(scenario.clockMs()).toISOString(), toolId, ...what };
    scenario.setState(s.id, 'needs_input', what.questions?.[0].question ?? `Claude needs your permission to use ${tool}`, what.request);
  };
  const askToRun = (s: Session): void => {
    scenario.say(s.id, [{ kind: 'text', text: 'I will run the tests before I say more.' }]);
    ask(s, 'Bash', TESTS, {
      request: { tool: 'Bash', detail: TESTS.command },
      input: TESTS,
      always: 'allow Bash "npm test:*" in this project, for you alone (.claude/settings.local.json)',
    });
  };
  const askWhich = (s: Session): void => ask(s, 'AskUserQuestion', { questions: CHECKS }, { questions: CHECKS });

  /** Its turn is cut off, and with it the call it asked about. */
  const refused = (s: Session, a: ChatAsk | null): void => {
    if (a?.toolId) scenario.say(s.id, [{ kind: 'tool-result', toolId: a.toolId, text: 'The user said no.', isError: true, denied: true }]);
    scenario.say(s.id, [{ kind: 'notice', text: 'Interrupted' }]);
  };

  /** What it asked gets your answer; false: that isn't one. */
  const settle = (s: Session, a: ChatAsk, given: { answer?: unknown; answers?: unknown }): boolean => {
    const result = (text: string) => scenario.say(s.id, [{ kind: 'tool-result', toolId: a.toolId ?? '', text, isError: false }]);
    if (a.questions) {
      const words = answerWords(a.questions, given.answers);
      if (!words) return false;
      agentOf(s.id).ask = null;
      result(a.questions.map((q, i) => `${q.question} ${words[i]}`).join('\n'));
      scenario.setState(s.id, 'working', `Answered: ${a.questions[0].question}`);
      next(s, THINK_MS, () => write(s, `Then before each push: **${words.join(', ')}**.\n\n${DEMO_ONLY}`));
      return true;
    }
    const what = `${a.request?.tool}: ${a.request?.detail}`;
    if (given.answer === 'deny') {
      refused(s, a);
      end(s, `Denied ${what} — tell Claude what to do instead`);
      return true;
    }
    if (given.answer !== 'allow' && given.answer !== 'always') return false;
    agentOf(s.id).ask = null;
    scenario.setState(s.id, 'working', `Allowed ${what}`);
    next(s, RUN_MS, () => {
      result(' Test Files  12 passed (12)\n      Tests  84 passed (84)');
      write(s, `All 84 tests pass.\n\n${DEMO_ONLY}`);
    });
    return true;
  };

  /** End its turn, as Esc does in a terminal. */
  const cut = (s: Session): void => {
    refused(s, agentOf(s.id).ask);
    end(s, 'Interrupted — tell Claude what to do instead');
  };

  // -- routes ---------------------------------------------------------------------

  const withSession = (handle: (c: Context, s: Session) => Response | Promise<Response>) => (c: Context) => {
    const s = scenario.sessions.get(c.req.param('id') ?? '');
    return s ? handle(c, s) : c.json({ error: 'unknown session' }, 404);
  };
  const bodyOf = async (c: Context) => ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;

  app.get(
    '/api/sessions/:id/chat',
    withSession((c, s) => {
      const before = c.req.query('before');
      const after = c.req.query('after');
      if (before !== undefined && after !== undefined) return c.json({ error: 'before or after, not both' }, 400);
      const runs = runsOf(s);
      const live = runs === 'chat' ? { live: { state: stateOf(s), about: ABOUT } } : {};
      if (!s.conversation.messages.length) {
        const reset = before !== undefined || after !== undefined;
        const none = { conversation: null, messages: [], before: null, after: null, more: false, reset };
        return c.json({ ...none, runs, ...live } satisfies ChatPageWire);
      }
      return c.json({
        ...pageOf(s.conversation, { before, after }),
        conversation: s.conversation.id,
        runs,
        ...live,
      } satisfies ChatPageWire);
    }),
  );

  // Nothing to follow here: the page reads again instead.
  app.post(
    '/api/sessions/:id/chat/ticket',
    withSession((c) => c.json({ fallback: true } satisfies ChatTicketWire)),
  );

  app.post(
    '/api/sessions/:id/chat/message',
    withSession(async (c, s) => {
      const { text, id, images = [] } = await bodyOf(c);
      if (s.archivedAt) return c.json({ error: ARCHIVED }, 409);
      if (s.runsIn !== 'chat')
        return c.json({ error: 'this session is in Terminal, not in Chat: write to it there, or switch it to Chat in its first tab' }, 409);
      if (typeof text !== 'string') return c.json({ error: 'text is required' }, 400);
      if (id !== undefined && !(typeof id === 'string' && UUID.test(id))) return c.json({ error: "a message's id is a UUID" }, 400);
      if (!Array.isArray(images)) return c.json({ error: "images are pictures' ids" }, 400);
      if (!text.trim() && !images.length) return c.json({ error: 'the message is empty' }, 400);
      const pictures = images.map((i) => picture(String(i)));
      if (!pictures.every((p) => p !== null))
        return c.json({ error: "a picture of the message isn't there any more: paste it again" }, 400);
      if (/refuse/i.test(text)) return c.json({ error: 'the demo refuses a message with the word “refuse”' }, 409);
      const said: ChatRecord[] = text.trim() ? [{ kind: text.startsWith('/') ? 'command' : 'you', text }] : [];
      const how = runsOf(s) === null ? 'started' : 'sent';
      deliver(s, { records: [...pictures, ...said], text, id: id ?? newId() });
      return c.json({ how } satisfies ChatSentWire);
    }),
  );

  app.post(
    '/api/sessions/:id/chat/answer',
    withSession(async (c, s) => {
      const { askId, answer, answers } = await bodyOf(c);
      if (typeof askId !== 'string' || (answer === undefined) === (answers === undefined))
        return c.json({ error: 'askId, and either answer (allow, always or deny) or answers to its questions' }, 400);
      const open = agentOf(s.id).ask;
      if (open?.id !== askId) return c.json({ error: ASK_GONE }, 409);
      return settle(s, open, { answer, answers }) ? c.json({ ok: true }) : c.json({ error: NO_ANSWER }, 400);
    }),
  );

  app.post(
    '/api/sessions/:id/chat/stop',
    withSession((c, s) => {
      if (s.runsIn === 'chat' && isBusy(s)) cut(s);
      return c.json({ ok: true });
    }),
  );

  app.post(
    '/api/sessions/:id/chat/settings',
    withSession(async (c, s) => {
      const { model, mode } = await bodyOf(c);
      if ((model === undefined) === (mode === undefined)) return c.json({ error: 'a model or a mode, one of the two' }, 400);
      if (mode !== undefined && !ABOUT.modes.includes(String(mode)))
        return c.json({ error: 'Dirigent does not put a session in that mode' }, 400);
      if (runsOf(s) !== 'chat')
        return c.json(
          { error: "Claude Code isn't running, so there is nothing to set yet: it starts with your next message, or with Start" },
          409,
        );
      if (model !== undefined && !ABOUT.models.some((m) => m.value === model))
        return c.json({ error: `There is no model ${String(model)}` }, 409);
      Object.assign(agentOf(s.id), model !== undefined ? { model } : { mode });
      scenario.changed();
      return c.json({ ok: true });
    }),
  );

  app.post(
    '/api/sessions/:id/runs-in',
    withSession(async (c, s) => {
      const { in: to, force } = await bodyOf(c);
      if (to !== 'terminal' && to !== 'chat') return c.json({ error: 'in must be terminal or chat' } satisfies RunsInRefusedWire, 400);
      if (s.archivedAt) return c.json({ error: ARCHIVED } satisfies RunsInRefusedWire, 409);
      if ((s.runsIn ?? 'terminal') === to) return c.json({ in: to, how: 'same' } satisfies RunsInWire);
      const name = to === 'chat' ? 'Chat' : 'Terminal';
      if (isBusy(s) && force !== true)
        return c.json(
          {
            error: `its agent is working or waits for your answer: switching to ${name} now cuts that turn off (the conversation stays)`,
            working: true,
          } satisfies RunsInRefusedWire,
          409,
        );
      const how = runsOf(s) === null ? 'recorded' : 'restarted';
      // What waited for the turn's end goes with its agent.
      agentOf(s.id).queue = [];
      settleSent(s, (m) => m.is === 'waits', 'lost');
      if (isBusy(s)) cut(s);
      s.runsIn = to === 'chat' ? 'chat' : undefined;
      scenario.changed();
      return c.json({ in: to, how } satisfies RunsInWire);
    }),
  );

  return {
    begin(id, prompt) {
      const s = scenario.sessions.get(id);
      if (!s) return;
      s.runsIn = 'chat';
      s.attention = null;
      if (prompt) deliver(s, { records: [{ kind: 'you', text: prompt }], text: prompt, id: newId() });
      else scenario.changed();
    },
    send(id, text) {
      const s = scenario.sessions.get(id);
      if (s) deliver(s, { records: [{ kind: 'you', text }], text, id: newId() });
    },
    answer(id, answer, request) {
      const s = scenario.sessions.get(id);
      const open = agentOf(id).ask;
      if (!s || !open?.request) return 'Nothing to answer — it has moved on.';
      if (request?.tool !== open.request.tool || request?.detail !== open.request.detail)
        return 'The request changed since you saw it. Look again before answering.';
      settle(s, open, { answer });
      return null;
    },
  };
}

/** The page asked for: what stands before a cursor, what came after one, or the newest. A cursor is a message's place, as a real one is a line's. */
function pageOf({ id, messages, end }: DemoConversation, asked: { before?: string; after?: string }): ChatPage {
  const cursor = (at: number) => `${id}:${at}`;
  const above = (at: number) => (at > 0 ? cursor(at) : null);
  const given = asked.before ?? asked.after;
  const at = [...messages.map((m) => m.at), end].find((place) => cursor(place) === given);

  if (at !== undefined && asked.after !== undefined) {
    const news = messages.filter((m) => m.at >= at);
    const upTo = news[PAGE]?.at ?? end;
    return { messages: news.slice(0, PAGE), before: above(at), after: cursor(upTo), more: news.length > PAGE, reset: false };
  }
  const upTo = at ?? end;
  const page = messages.filter((m) => m.at < upTo).slice(-PAGE);
  return {
    messages: page,
    before: above(page[0]?.at ?? 0),
    after: cursor(upTo),
    more: false,
    reset: given !== undefined && at === undefined,
  };
}

/** What was answered to each question, in words; null: not one answer for each, or one its question doesn't take. */
function answerWords(questions: SessionQuestion[], answers: unknown): string[] | null {
  if (!Array.isArray(answers) || answers.length !== questions.length) return null;
  const words = questions.map((q, i) => {
    const { picks = [], text = '' } = (answers[i] ?? {}) as ChatQuestionAnswer;
    if (!Array.isArray(picks) || (picks.length > 1 && !q.multiSelect) || !picks.every((n) => q.options[n - 1])) return '';
    return [...picks.map((n) => q.options[n - 1].label), text.trim()].filter(Boolean).join(', ');
  });
  return words.every(Boolean) ? words : null;
}

const firstLine = (text: string): string => text.trim().split('\n')[0];

const DEMO_ONLY = '(This is the demo: no agent runs here, and nothing was changed.)';

/** An answer to anything else you write. */
function replyTo(text: string): string {
  const about = firstLine(text);
  return [
    about ? `You wrote “${about}”.` : 'I see the picture.',
    'In a real session I would read the code, make the change and run the tests. Here you can look at how a Chat goes:',
    '',
    '- write a message with the word **permission**, and I ask to run something',
    '- write one with the word **question**, and I ask you to choose',
    '- write one with the word **refuse**, and it is not sent',
    '- press Stop while I work, and the turn ends',
    '',
    '```ts',
    'export const waitBefore = (n: number): number => Math.min(FIRST_MS * 2 ** (n - 1), MOST_MS);',
    '```',
    '',
    DEMO_ONLY,
  ].join('\n');
}
