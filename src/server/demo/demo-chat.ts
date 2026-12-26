import type { Context, Hono } from 'hono';
import type { ChatQuestionAnswer, RunsIn, SessionQuestion } from '../../core/api-types.js';
import {
  TASKS_KEPT,
  type ChatAct,
  type ChatAsk,
  type ChatForm,
  type ChatFormValues,
  type ChatQueryAnswer,
  type ChatSentMessage,
  type ChatSentState,
  type ChatState,
  type ChatTask,
} from '../../core/chat/chat-live.js';
import type { ChatMessage, ChatPage, ChatRecord, ChatTaskEnd } from '../../core/chat/chat-view.js';
import type {
  ChatAgentPageWire,
  ChatAskedWire,
  ChatConversationsWire,
  ChatConversationWire,
  ChatPageWire,
  ChatSentWire,
  ChatTicketWire,
  RunsInRefusedWire,
  RunsInWire,
} from '../../core/chat/chat-wire.js';
import {
  ABOUT,
  CHECKS,
  contextOf,
  EARLIER,
  FILES,
  FORM,
  FOUND,
  ISSUE,
  LONG_OUTPUT,
  LOOKING,
  PAGE_TO_OPEN,
  PLAN,
  REVIEW,
  REVIEW_ANSWERS,
  reviewAfter,
  RULES,
  SERVERS,
  TESTS,
  USED,
} from './demo-chat-data.js';
import { DemoConversation, demoUuid, type DemoScenario } from './scenario.js';

/**
 * The demo's Chat: the routes of a session in Chat (core/chat/chat-wire.ts) over the scenario's conversations, with an
 * agent that is played. No agent runs and there is no PTY host to follow, so a page carries what a follower would have been
 * told (`live`), and is read again at every `sessions-changed`.
 *
 * What you write decides what it does (`PLAYED` below): the word "permission" makes it ask to run something, "question" makes it
 * open a menu, "subagent" makes it start one, and so on; anything else gets an answer that lists the words, written a few at a
 * time. All of it in the scenario's own time. A message with the word "refuse" is refused and reaches nobody.
 */

/** A page of a conversation, in messages (a real one is cut by bytes). */
const PAGE = 15;
/** The played agent's pace: before it says anything, between two pieces of its text, and for a command it runs. */
const THINK_MS = 1000;
const WRITE_MS = 500;
const RUN_MS = 2000;
const WORDS_AT_ONCE = 8;
/** Between two lines a command prints, and two steps of a subagent or a workflow. */
const LINE_MS = 1500;
const STEP_MS = 2000;
const COMPACT_MS = 4000;
const RETRY_MS = 5000;
const RETRIES = 3;

const WINDOW = 200_000;
/** How full its context is at first, and once it is compacted; each message of yours adds some. */
const CONTEXT = { first: 88_000, compacted: 14_000, message: 1_300 };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ARCHIVED = 'it is archived: restore it first';
const ASK_GONE = "Claude Code doesn't ask that any more: it was answered, or its turn ended";
const NO_ANSWER = "that isn't an answer to what it asks";
const NOT_RUNNING = "Claude Code isn't running: it starts with your next message";

type Session = NonNullable<ReturnType<DemoScenario['sessions']['get']>>;
export type DemoPicture = Extract<ChatRecord, { kind: 'picture' }>;
/** A message of yours: what it says, and its id (the one its page gave it, if it did). */
interface Message {
  records: ChatRecord[];
  text: string;
  id: string;
}
/** Something it asks, and what comes of your yes: after `ms` the call has its result, and it says so. */
interface Asked {
  ask: ChatAsk;
  then: { ms: number; result: string; reply: string };
}

/** What the played agent does in one session. */
interface Agent {
  /** Moves on when a turn ends or is cut: what was planned for the one before does nothing then. */
  turn: number;
  /** When it began, in the scenario's time; null: none runs. */
  since: number | null;
  lastTurnMs: number | null;
  live: ChatState['live'];
  asked: Asked | null;
  /** Sent while it works: taken one by one once its turn ends. */
  queue: Message[];
  /** What became of each message it was sent. */
  sent: ChatSentMessage[];
  model: string;
  mode: string;
  effort: string;
  tasks: ChatTask[];
  /** What its turn does next, by the task it waits for. */
  waits: Map<string, (how: ChatTaskEnd['is'] | 'background') => void>;
  /** What each command printed so far, by its task. */
  printed: Map<string, string[]>;
  /** The conversations of its subagents, by the call that started one, a workflow's by its id. */
  subagents: Map<string, DemoConversation>;
  doing: ChatState['doing'];
  thinkingTokens: number | null;
  /** Tokens in its context. */
  used: number;
  /** Of the 5-hour limit: 0 to 1. */
  limit: number;
  servers: typeof SERVERS;
  /** The messages whose changes to files were put back, by their place. */
  undone: Set<number>;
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
  /** The other conversations of a session's folder, and when each was last written. */
  const others = new Map<string, Array<{ conversation: DemoConversation; at: number }>>();
  let asked = 0;
  let made = 0;
  let named = 0;
  /** The id of a message that comes without one. */
  const newId = () => demoUuid(`message:${++named}`);
  const iso = (inMs = 0): string => new Date(scenario.clockMs() + inMs).toISOString();

  const agentOf = (id: string): Agent => {
    const known = agents.get(id);
    if (known) return known;
    const agent: Agent = {
      ...{ turn: 0, since: null, lastTurnMs: null, live: null, asked: null, queue: [], sent: [] },
      ...{ model: 'sonnet', mode: 'default', effort: 'medium', doing: null, thinkingTokens: null, used: CONTEXT.first, limit: 0.41 },
      ...{ tasks: [], waits: new Map(), printed: new Map(), subagents: new Map(), undone: new Set() },
      servers: SERVERS,
    };
    agents.set(id, agent);
    return agent;
  };
  /** How its agent runs; null: it doesn't (nothing was asked of it yet, or it sleeps). */
  const runsOf = (s: Session): RunsIn | null => (s.archivedAt || !s.attention || scenario.wire(s).asleep ? null : (s.runsIn ?? 'terminal'));
  const isBusy = (s: Session): boolean => !!s.attention && s.attention.state !== 'idle';

  const opened = scenario.clockMs();
  /** When a limit starts over: a while after the demo was opened, and then every so many hours. */
  const startsOver = (inHours: number, everyHours: number): string => {
    const since = (scenario.clockMs() - opened) / 3_600_000 - inHours;
    return new Date(opened + (inHours + Math.max(0, Math.ceil(since / everyHours)) * everyHours) * 3_600_000).toISOString();
  };
  const limitsOf = ({ limit }: Agent): ChatState['limits'] => [
    { window: 'five_hour', used: limit, resetsAt: startsOver(2.2, 5) },
    { window: 'seven_day', used: 0.23, resetsAt: startsOver(72, 168) },
  ];
  const stateOf = (s: Session): ChatState => {
    const agent = agentOf(s.id);
    const { live, queue, sent, model, mode, effort, tasks, doing, since, lastTurnMs, thinkingTokens, used } = agent;
    return {
      work: isBusy(s) ? 'working' : 'idle',
      conversation: s.conversation.messages.length ? s.conversation.id : null,
      ...{ live, sent, model, mode, tasks, doing, lastTurnMs, thinkingTokens },
      asks: agent.asked ? [agent.asked.ask] : [],
      queued: queue.length,
      effort: effortsOf(model).includes(effort) ? effort : null,
      turnSince: since === null ? null : new Date(since).toISOString(),
      context: { used, window: WINDOW },
      limits: limitsOf(agent),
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
    const agent = agentOf(s.id);
    settleSent(s, ({ id }) => id === m.id, 'taken');
    agent.since = scenario.clockMs();
    agent.thinkingTokens = 180;
    agent.used += CONTEXT.message;
    scenario.say(s.id, m.records, m.id);
    scenario.setState(s.id, 'working', firstLine(m.text) || 'A picture');
    next(s, THINK_MS, () => {
      agent.thinkingTokens = null;
      const played = PLAYED.find(([on]) => on.test(m.text));
      if (played) played[1](s);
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
    if (agent.since !== null) agent.lastTurnMs = scenario.clockMs() - agent.since;
    agent.turn++;
    Object.assign(agent, { since: null, live: null, asked: null, doing: null, thinkingTokens: null });
    agent.waits.clear();
    settleSent(s, (m) => m.is === 'taken', 'done');
    const waiting = agent.queue.shift();
    if (waiting) take(s, waiting);
    else scenario.setState(s.id, 'idle', firstLine(summary));
  };

  // -- what it asks

  /** A tool call it needs you for: the call is in the conversation, the ask beside it. */
  const ask = (
    s: Session,
    tool: string,
    input: object,
    what: Pick<ChatAsk, 'request' | 'input' | 'always' | 'questions' | 'form'>,
    then: Asked['then'],
  ): void => {
    const id = `demo-ask-${++asked}`;
    const toolId = `toolu_${id}`;
    scenario.say(s.id, [{ kind: 'tool', id: toolId, name: tool, input }]);
    agentOf(s.id).asked = { ask: { id, at: iso(), toolId, ...what }, then };
    const about = what.questions?.[0].question ?? what.form?.message ?? `Claude needs your permission to use ${tool}`;
    scenario.setState(s.id, 'needs_input', about, what.request);
  };
  const askToRun = (s: Session): void => {
    scenario.say(s.id, [{ kind: 'text', text: 'I will run the tests before I say more.' }]);
    ask(
      s,
      'Bash',
      TESTS,
      {
        request: { tool: 'Bash', detail: TESTS.command },
        input: TESTS,
        always: 'allow Bash "npm test:*" in this project, for you alone (.claude/settings.local.json)',
      },
      {
        ms: RUN_MS,
        result: ' Test Files  12 passed (12)\n      Tests  84 passed (84)',
        reply: `All 84 tests pass.\n\n${DEMO_ONLY}`,
      },
    );
  };
  const askWhich = (s: Session): void =>
    ask(s, 'AskUserQuestion', { questions: CHECKS }, { questions: CHECKS }, { ms: THINK_MS, result: '', reply: '' });
  const askToStart = (s: Session): void => {
    scenario.say(s.id, [{ kind: 'text', text: 'I looked at the probe and at the delivery. This is what I would do.' }]);
    const input = { plan: PLAN };
    ask(
      s,
      'ExitPlanMode',
      input,
      { request: { tool: 'ExitPlanMode', detail: '' }, input },
      {
        ms: THINK_MS,
        result: 'The user approved the plan.',
        reply: `I start with \`probe.ts\`, and tell you when all three are in.\n\n${DEMO_ONLY}`,
      },
    );
  };
  const askForm = (form: ChatForm) => (s: Session) => {
    scenario.say(s.id, [{ kind: 'text', text: 'I will file an issue for it.' }]);
    ask(
      s,
      'mcp__linear__create_issue',
      ISSUE,
      { form },
      { ms: THINK_MS, result: 'Created PAY-231', reply: `Filed as **PAY-231**.\n\n${DEMO_ONLY}` },
    );
  };

  /** Its turn is cut off, and with it the call it asked about or waited for. */
  const refused = (s: Session, a: ChatAsk | null): void => {
    if (a?.toolId) scenario.say(s.id, [{ kind: 'tool-result', toolId: a.toolId, text: 'The user said no.', isError: true, denied: true }]);
    for (const { id, toolId = '' } of agentOf(s.id).tasks.filter((t) => t.is === 'running' && !t.background)) {
      change(s, id, { is: 'stopped', endedAt: iso(), now: undefined });
      scenario.say(s.id, [{ kind: 'tool-result', toolId, text: 'Interrupted', isError: true }]);
    }
    scenario.say(s.id, [{ kind: 'notice', text: 'Interrupted' }]);
  };

  /** What it asked gets your answer; false: that isn't one. */
  const settle = (s: Session, { ask: a, then }: Asked, given: Record<string, unknown>): boolean => {
    const agent = agentOf(s.id);
    const result = (text: string, no?: { denied: true } | object) =>
      scenario.say(s.id, [{ kind: 'tool-result', toolId: a.toolId ?? '', text, isError: !!no, ...no }]);
    /** Answered: its turn goes on. */
    const on = (summary: string, ms: number, step: () => void): true => {
      agent.asked = null;
      scenario.setState(s.id, 'working', summary);
      next(s, ms, step);
      return true;
    };
    const carryOut = () => {
      result(then.result);
      write(s, then.reply);
    };
    if (a.questions) {
      const words = answerWords(a.questions, given.answers);
      if (!words) return false;
      agent.asked = null;
      result(a.questions.map((q, i) => `${q.question} ${words[i]}`).join('\n'));
      return on(`Answered: ${a.questions[0].question}`, then.ms, () =>
        write(s, `Then before each push: **${words.join(', ')}**.\n\n${DEMO_ONLY}`),
      );
    }
    if (a.form) {
      if (given.decline !== true) return isFilledIn(a.form, given.form) && on(`Answered ${a.form.server}`, then.ms, carryOut);
      return on(`Declined ${a.form.server}`, then.ms, () => {
        result('The user declined.', {});
        write(s, `Then I leave it: nothing was filed.\n\n${DEMO_ONLY}`);
      });
    }
    const what = [a.request?.tool, a.request?.detail].filter(Boolean).join(': ');
    if (given.answer === 'deny') {
      const words = typeof given.words === 'string' ? given.words.trim() : '';
      if (words) {
        result(`The user said no, and: ${words}`, { denied: true });
        return on(`Denied ${what}`, then.ms, () => write(s, `Then I don't. You said “${words}”: I do that instead.\n\n${DEMO_ONLY}`));
      }
      refused(s, a);
      end(s, `Denied ${what} — tell Claude what to do instead`);
      return true;
    }
    if (given.answer !== 'allow' && given.answer !== 'always') return false;
    // Going ahead with a plan ends the mode it was made in.
    if (a.request?.tool === 'ExitPlanMode' && agent.mode === 'plan') agent.mode = 'default';
    return on(`Allowed ${what}`, then.ms, carryOut);
  };

  /** End its turn, as Esc does in a terminal. */
  const cut = (s: Session): void => {
    refused(s, agentOf(s.id).asked?.ask ?? null);
    end(s, 'Interrupted — tell Claude what to do instead');
  };

  // -- what it runs beside its words

  const taskOf = (s: Session, id: string) => agentOf(s.id).tasks.find((t) => t.id === id);
  const change = (s: Session, id: string, to: Partial<ChatTask>): void => {
    const agent = agentOf(s.id);
    agent.tasks = agent.tasks.map((t) => (t.id === id ? { ...t, ...to } : t));
  };

  /** A call that runs something. In the background it has its result at once; else the turn waits, and goes on with `then`. */
  const start = (
    s: Session,
    call: { name: string; input: object },
    task: Pick<ChatTask, 'kind' | 'name' | 'background'> & Partial<ChatTask>,
    then?: (how: ChatTaskEnd['is'] | 'background') => void,
  ): ChatTask => {
    const agent = agentOf(s.id);
    const id = `demo-task-${++made}`;
    const toolId = `toolu_${id}`;
    const begun: ChatTask = { ...task, id, toolId, is: 'running', startedAt: iso() };
    const ended = agent.tasks.filter((t) => t.is !== 'running').slice(-TASKS_KEPT);
    agent.tasks = [...agent.tasks.filter((t) => t.is === 'running' || ended.includes(t)), begun];
    if (then) agent.waits.set(id, then);
    scenario.say(s.id, [{ kind: 'tool', id: toolId, name: call.name, input: call.input }]);
    if (task.background)
      scenario.say(s.id, [{ kind: 'tool-result', toolId, text: `Running in the background (${id})`, isError: false, background: true }]);
    return begun;
  };

  /** Its steps, one every `ms`, then its end; none once it ended, was stopped, or its agent went. */
  const play = (s: Session, id: string, ms: number, steps: number, step: (n: number) => void, done: () => void, n = 0): void =>
    scenario.after(ms, () => {
      if (taskOf(s, id)?.is !== 'running' || s.archivedAt) return;
      if (n >= steps) return done();
      step(n);
      scenario.changed();
      play(s, id, ms, steps, step, done, n + 1);
    });

  /** It ended: said of one in the background, the result of one the turn waits for, which goes on. */
  const over = (s: Session, id: string, is: ChatTaskEnd['is'], result: string): void => {
    const task = taskOf(s, id);
    if (task?.is !== 'running') return;
    change(s, id, { is, endedAt: iso(), now: undefined });
    const { toolId = '', name, background } = task;
    if (background) {
      const how = { done: 'is done', failed: 'failed', stopped: 'was stopped' }[is];
      return scenario.say(s.id, [{ kind: 'notice', text: `In the background: “${name}” ${how}`, ended: { toolId, is } }]);
    }
    scenario.say(s.id, [{ kind: 'tool-result', toolId, text: result, isError: is !== 'done' }]);
    goOnFrom(s, id, is);
  };
  const goOnFrom = (s: Session, id: string, how: ChatTaskEnd['is'] | 'background'): void => {
    const { waits } = agentOf(s.id);
    const then = waits.get(id);
    waits.delete(id);
    then?.(how);
  };

  const runTests = (s: Session, background: boolean, then?: (how: ChatTaskEnd['is'] | 'background') => void): void => {
    const input = { command: 'npm run e2e -- webhooks', description: 'Run the webhook tests in a browser' };
    const { id } = start(
      s,
      { name: 'Bash', input: { ...input, ...(background ? { run_in_background: true } : {}) } },
      { kind: 'shell', name: input.description, background },
      then,
    );
    const printed: string[] = [];
    agentOf(s.id).printed.set(id, printed);
    play(
      ...([s, id, LINE_MS, LONG_OUTPUT.length] as const),
      (n) => {
        printed.push(LONG_OUTPUT[n]);
        change(s, id, { now: LONG_OUTPUT[n].trim() || undefined });
      },
      () => over(s, id, 'done', printed.join('\n')),
    );
  };
  const runInBackground = (s: Session): void => {
    runTests(s, true);
    write(s, `The browser tests run in the background: you can write to me meanwhile, and stop them over the box.\n\n${DEMO_ONLY}`);
  };
  const runLong = (s: Session): void =>
    runTests(s, false, (how) =>
      write(
        s,
        {
          done: 'All 14 browser tests pass.',
          failed: 'The browser tests failed.',
          stopped: 'You stopped the browser tests, so I can’t say whether they pass.',
          background: 'They go on in the background. I look at them once they are done.',
        }[how] + `\n\n${DEMO_ONLY}`,
      ),
    );

  const sendSubagent = (s: Session): void => {
    const input = {
      description: 'Find where requests are sent',
      prompt: 'Find every place that sends a request to a customer’s endpoint.',
      subagent_type: 'Explore',
    };
    const { id, toolId = '' } = start(
      s,
      { name: 'Agent', input },
      { kind: 'agent', name: input.description, agentType: 'Explore', background: false },
      (how) =>
        write(
          s,
          (how === 'done' ? `${FOUND} So only the probe has to follow one.` : 'Then I go on without what it was looking for.') +
            `\n\n${DEMO_ONLY}`,
        ),
    );
    const conversation = new DemoConversation(toolId);
    agentOf(s.id).subagents.set(toolId, conversation);
    play(
      ...([s, id, STEP_MS, LOOKING.length] as const),
      (n) => {
        conversation.add(LOOKING[n].records, iso());
        change(s, id, { now: LOOKING[n].now, tokens: 6_200 + 3_100 * n, toolUses: Math.min(n, 3) });
      },
      () => over(s, id, 'done', FOUND),
    );
  };

  const runWorkflow = (s: Session): void => {
    const input = { name: 'review', description: 'Review the changes of this branch' };
    const { id } = start(
      s,
      { name: 'Workflow', input },
      { kind: 'workflow', name: input.description, background: true, workflow: reviewAfter(-1, () => '') },
    );
    const { subagents } = agentOf(s.id);
    const idOf = (agent: number) => `${id}-agent-${agent}`;
    play(
      ...([s, id, STEP_MS, REVIEW.agents.length + REVIEW.phases.length] as const),
      (n) => {
        const workflow = reviewAfter(n, idOf);
        workflow.agents.forEach((a, i) => {
          if (!a.id) return;
          const said = subagents.get(a.id) ?? new DemoConversation(a.id);
          subagents.set(a.id, said);
          if (!said.messages.length) said.add([{ kind: 'you', text: `${a.label}: look at the changes of this branch.` }], iso());
          if (a.is === 'done' && said.messages.length === 1) said.add([{ kind: 'text', text: REVIEW_ANSWERS[i] }], iso());
        });
        const runs = workflow.agents.find((a) => a.is === 'running');
        change(s, id, {
          workflow,
          now: runs && `${runs.phase}: ${runs.label}`,
          tokens: workflow.agents.reduce((sum, a) => sum + (a.tokens ?? 0), 0),
          toolUses: workflow.agents.reduce((sum, a) => sum + (a.toolUses ?? 0), 0),
        });
      },
      () => over(s, id, 'done', REVIEW_ANSWERS.at(-1) ?? ''),
    );
    write(s, `Six agents review the changes, in three phases. I tell you what they find.\n\n${DEMO_ONLY}`);
  };

  // -- what happens to it

  const compact = (s: Session): void => {
    const agent = agentOf(s.id);
    agent.doing = { is: 'compacting' };
    scenario.changed();
    next(s, COMPACT_MS, () => {
      agent.used = CONTEXT.compacted;
      scenario.say(s.id, [{ kind: 'notice', text: 'Conversation compacted' }]);
      end(s, 'Conversation compacted');
    });
  };
  const beRefused = (s: Session, attempt = 1): void => {
    const agent = agentOf(s.id);
    if (attempt > RETRIES) {
      agent.doing = null;
      return write(s, `It answers again: three tries were refused, the fourth went through.\n\n${DEMO_ONLY}`);
    }
    agent.doing = { is: 'retrying', attempt, of: 10, until: iso(RETRY_MS), why: "Claude's API is busy" };
    scenario.changed();
    next(s, RETRY_MS, () => beRefused(s, attempt + 1));
  };
  const nearLimit = (s: Session): void => {
    agentOf(s.id).limit = 0.92;
    write(
      s,
      `92% of your 5-hour limit is used: it says so over the box. Compact the conversation, or take a smaller model.\n\n${DEMO_ONLY}`,
    );
  };

  /** What it plays, by a word of your message; the first that fits. */
  const PLAYED: Array<[on: RegExp, play: (s: Session) => void]> = [
    [/^\/compact\b/, compact],
    [/permission/i, askToRun],
    [/question/i, askWhich],
    [/\bform\b/i, askForm(FORM)],
    [/\blink\b/i, askForm(PAGE_TO_OPEN)],
    [/\bplan\b/i, askToStart],
    [/\bbackground\b/i, runInBackground],
    [/\bsubagent\b/i, sendSubagent],
    [/\bworkflow\b/i, runWorkflow],
    [/\blong\b/i, runLong],
    [/\bretry\b/i, (s) => beRefused(s)],
    [/\blimit\b/i, nearLimit],
  ];

  /** It is stopped, to be started again elsewhere: what ran or waited goes with it. */
  const stopAgent = (s: Session): void => {
    const agent = agentOf(s.id);
    agent.queue = [];
    settleSent(s, (m) => m.is === 'waits', 'lost');
    if (isBusy(s)) cut(s);
    for (const t of agent.tasks) if (t.is === 'running') over(s, t.id, 'stopped', '');
    Object.assign(agent, { tasks: [], lastTurnMs: null });
  };

  // -- the files it changed

  /** What it changed after a message of yours, and hasn't been put back; null: there is no such message. */
  const changedSince = (s: Session, messageId: unknown) => {
    const { conversation } = s;
    const from = conversation.messages.findIndex((m) => yourId(conversation, m) === messageId);
    if (from < 0) return null;
    const files = new Set<string>();
    const [at, count] = [new Set<number>(), { added: 0, removed: 0 }];
    for (const m of conversation.messages.slice(from)) {
      if (agentOf(s.id).undone.has(m.at)) continue;
      for (const r of m.records) {
        const input = (r.kind === 'tool' && ['Write', 'Edit'].includes(r.name) ? r.input : null) as Record<string, string> | null;
        if (!input?.file_path) continue;
        files.add(input.file_path);
        at.add(m.at);
        // Put back: what was new goes, what was there comes.
        count.removed += linesOf(input.new_string ?? input.content);
        count.added += linesOf(input.old_string);
      }
    }
    return { files: [...files], at, ...count };
  };

  // -- its answers ------------------------------------------------------------------

  /** What it says to a question of the page (`ChatQuery`); a text: why it can't. */
  const answerTo = (s: Session, query: Record<string, unknown>): ChatQueryAnswer | string => {
    const agent = agentOf(s.id);
    switch (query.ask) {
      case 'context':
        return contextOf({ used: agent.used, window: WINDOW });
      case 'usage':
        return { ...USED, limits: limitsOf(agent) };
      case 'files': {
        const words = String(query.query ?? '').toLowerCase();
        return { files: FILES.filter((f) => f.toLowerCase().includes(words)) };
      }
      case 'output': {
        const printed = agent.printed.get(String(query.taskId));
        return printed ? { text: printed.slice(-PAGE).join('\n'), cut: printed.length > PAGE } : 'it printed nothing that can be read';
      }
      case 'mcp':
        return { servers: agent.servers };
      case 'rules':
        return { rules: RULES };
      case 'rewind': {
        const since = changedSince(s, query.messageId);
        if (!since) return { can: false, why: 'It has no copy of the files from then.', files: [], added: 0, removed: 0 };
        return { can: true, files: since.files, added: since.added, removed: since.removed };
      }
      default:
        return 'that is nothing it can be asked';
    }
  };

  /** Has it done (`ChatAct`); a text: why it wasn't. */
  const carry = (s: Session, act: Partial<Record<string, unknown>> & { do?: unknown }): string | null => {
    const agent = agentOf(s.id);
    switch (act.do as ChatAct['do']) {
      case 'stop-task': {
        const id = String(act.taskId);
        if (taskOf(s, id)?.is !== 'running') return 'it ended already';
        over(s, id, 'stopped', 'Stopped');
        return null;
      }
      case 'background': {
        const task = agent.tasks.find((t) => t.toolId === act.toolId && t.is === 'running' && !t.background);
        if (!task) return 'its turn does not wait for that';
        change(s, task.id, { background: true });
        scenario.say(s.id, [
          { kind: 'tool-result', toolId: task.toolId ?? '', text: 'It goes on in the background', isError: false, background: true },
        ]);
        goOnFrom(s, task.id, 'background');
        return null;
      }
      case 'take-back': {
        const waits = agent.queue.find((m) => m.id === act.messageId);
        if (!waits) return 'it has taken that message already';
        agent.queue = agent.queue.filter((m) => m !== waits);
        agent.sent = agent.sent.filter((m) => m.id !== waits.id);
        return null;
      }
      case 'rewind': {
        const since = changedSince(s, act.messageId);
        if (!since) return 'it has no copy of the files from then';
        for (const at of since.at) agent.undone.add(at);
        return null;
      }
      case 'mcp-reconnect':
      case 'mcp-toggle': {
        const server = agent.servers.find((m) => m.name === act.server);
        if (!server) return 'it has no such server';
        if (act.do === 'mcp-reconnect' && server.is === 'needs-auth') return 'you have to sign in to it first: /mcp in Terminal';
        const off = act.do === 'mcp-toggle' && act.on !== true;
        const now = off ? { name: server.name, is: 'disabled' } : { name: server.name, is: 'connected', tools: server.tools ?? 8 };
        agent.servers = agent.servers.map((m) => (m === server ? now : m));
        return null;
      }
      default:
        return 'that is nothing it can do';
    }
  };

  const othersOf = (s: Session) => {
    const known = others.get(s.id);
    if (known) return known;
    const earlier = EARLIER.map(({ hoursAgo, records }, i) => {
      const conversation = new DemoConversation(`${s.id}:${i}`);
      const at = scenario.clockMs() - hoursAgo * 3_600_000;
      for (const r of records) conversation.add(r, new Date(at).toISOString());
      return { conversation, at };
    });
    others.set(s.id, earlier);
    return earlier;
  };

  // -- routes ---------------------------------------------------------------------

  const withSession = (handle: (c: Context, s: Session) => Response | Promise<Response>) => (c: Context) => {
    const s = scenario.sessions.get(c.req.param('id') ?? '');
    return s ? handle(c, s) : c.json({ error: 'unknown session' }, 404);
  };
  const bodyOf = async (c: Context) => ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const twoCursors = (c: Context) => c.req.query('before') !== undefined && c.req.query('after') !== undefined;
  const cursorsOf = (c: Context) => ({ before: c.req.query('before'), after: c.req.query('after') });

  app.get(
    '/api/sessions/:id/chat',
    withSession((c, s) => {
      const { before, after } = cursorsOf(c);
      if (twoCursors(c)) return c.json({ error: 'before or after, not both' }, 400);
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

  app.get(
    '/api/sessions/:id/chat/agent',
    withSession((c, s) => {
      const of = [c.req.query('tool'), c.req.query('agent')].filter((v) => v !== undefined);
      if (of.length !== 1) return c.json({ error: 'the call that started it (tool), or its own id (agent)' }, 400);
      if (twoCursors(c)) return c.json({ error: 'before or after, not both' }, 400);
      const said = agentOf(s.id).subagents.get(of[0]);
      const none = { messages: [], before: null, after: '', more: false, reset: false };
      return c.json((said?.messages.length ? pageOf(said, cursorsOf(c)) : none) satisfies ChatAgentPageWire);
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
      const { askId, ...given } = await bodyOf(c);
      if (typeof askId !== 'string' || ['answer', 'answers', 'form', 'decline'].filter((k) => given[k] !== undefined).length !== 1)
        return c.json({ error: 'askId, and one of: answer (allow, always or deny), answers to its questions, form or decline' }, 400);
      const open = agentOf(s.id).asked;
      if (open?.ask.id !== askId) return c.json({ error: ASK_GONE }, 409);
      return settle(s, open, given) ? c.json({ ok: true }) : c.json({ error: NO_ANSWER }, 400);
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
    '/api/sessions/:id/chat/ask',
    withSession(async (c, s) => {
      if (runsOf(s) !== 'chat') return c.json({ error: NOT_RUNNING }, 409);
      const answer = answerTo(s, await bodyOf(c));
      return typeof answer === 'string' ? c.json({ error: answer }, 409) : c.json({ answer } satisfies ChatAskedWire);
    }),
  );

  app.post(
    '/api/sessions/:id/chat/do',
    withSession(async (c, s) => {
      if (runsOf(s) !== 'chat') return c.json({ error: NOT_RUNNING }, 409);
      const error = carry(s, await bodyOf(c));
      if (error) return c.json({ error }, 409);
      scenario.changed();
      return c.json({ ok: true });
    }),
  );

  app.post(
    '/api/sessions/:id/chat/settings',
    withSession(async (c, s) => {
      const { model, mode, effort } = await bodyOf(c);
      if ([model, mode, effort].filter((v) => v !== undefined).length !== 1)
        return c.json({ error: 'a model, a mode or an effort, one of the three' }, 400);
      if (mode !== undefined && !ABOUT.modes.includes(String(mode)))
        return c.json({ error: 'Dirigent does not put a session in that mode' }, 400);
      if (runsOf(s) !== 'chat')
        return c.json({ error: "Claude Code isn't running, so there is nothing to set yet: it starts with your next message" }, 409);
      const agent = agentOf(s.id);
      if (model !== undefined && !ABOUT.models.some((m) => m.value === model))
        return c.json({ error: `There is no model ${String(model)}` }, 409);
      if (effort !== undefined && !effortsOf(agent.model).includes(String(effort)))
        return c.json({ error: `This model has no effort ${String(effort)}` }, 409);
      Object.assign(agent, model !== undefined ? { model } : mode !== undefined ? { mode } : { effort });
      scenario.changed();
      return c.json({ ok: true });
    }),
  );

  app.get(
    '/api/sessions/:id/chat/conversations',
    withSession((c, s) => {
      const { conversation } = s;
      const now = conversation.messages.length ? [{ conversation, at: scenario.clockMs(), current: true as const }] : [];
      const all = [...now, ...[...othersOf(s)].sort((a, b) => b.at - a.at)];
      return c.json({
        conversations: all.map(({ conversation: { id, messages, end: bytes }, at, ...rest }) => ({
          ...{ id, bytes, ...rest },
          title: firstWords(messages),
          at: new Date(at).toISOString(),
        })),
      } satisfies ChatConversationsWire);
    }),
  );

  /** Cuts a turn that runs, and what goes on in the background, only when told to: as run-in.ts says it. */
  const refuseWhileBusy = (c: Context, s: Session, force: unknown, what: string) =>
    (isBusy(s) || agentOf(s.id).tasks.some((t) => t.is === 'running')) && force !== true
      ? c.json(
          {
            error: `its agent is working, waits for your answer, or has something running in the background: ${what} now cuts that turn off and stops what it runs (the conversation stays)`,
            working: true,
          } satisfies RunsInRefusedWire,
          409,
        )
      : null;

  app.post(
    '/api/sessions/:id/chat/conversation',
    withSession(async (c, s) => {
      const { id, force } = await bodyOf(c);
      if (s.archivedAt) return c.json({ error: ARCHIVED } satisfies RunsInRefusedWire, 409);
      if (s.conversation.id === id) return c.json({ id: s.conversation.id, how: 'same' } satisfies ChatConversationWire);
      const earlier = othersOf(s);
      const to = earlier.find((o) => o.conversation.id === id);
      if (!to) return c.json({ error: 'there is no such conversation in this folder' } satisfies RunsInRefusedWire, 409);
      const busy = refuseWhileBusy(c, s, force, 'going on in another conversation');
      if (busy) return busy;
      const how = runsOf(s) === null ? 'recorded' : 'restarted';
      stopAgent(s);
      others.set(s.id, [...earlier.filter((o) => o !== to), { conversation: s.conversation, at: scenario.clockMs() }]);
      s.conversation = to.conversation;
      scenario.changed();
      return c.json({ id: to.conversation.id, how } satisfies ChatConversationWire);
    }),
  );

  app.post(
    '/api/sessions/:id/runs-in',
    withSession(async (c, s) => {
      const { in: to, force } = await bodyOf(c);
      if (to !== 'terminal' && to !== 'chat') return c.json({ error: 'in must be terminal or chat' } satisfies RunsInRefusedWire, 400);
      if (s.archivedAt) return c.json({ error: ARCHIVED } satisfies RunsInRefusedWire, 409);
      if ((s.runsIn ?? 'terminal') === to) return c.json({ in: to, how: 'same' } satisfies RunsInWire);
      const busy = refuseWhileBusy(c, s, force, `switching to ${to === 'chat' ? 'Chat' : 'Terminal'}`);
      if (busy) return busy;
      const how = runsOf(s) === null ? 'recorded' : 'restarted';
      stopAgent(s);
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
      const open = agentOf(id).asked;
      if (!s || !open?.ask.request) return 'Nothing to answer — it has moved on.';
      if (request?.tool !== open.ask.request.tool || request?.detail !== open.ask.request.detail)
        return 'The request changed since you saw it. Look again before answering.';
      settle(s, open, { answer });
      return null;
    },
  };
}

/** The page asked for: what stands before a cursor, what came after one, or the newest. A cursor is a message's place, as a real one is a line's. */
function pageOf(conversation: DemoConversation, asked: { before?: string; after?: string }): ChatPage {
  const { id, end } = conversation;
  const messages = conversation.messages.map((m): ChatMessage => {
    const yours = yourId(conversation, m);
    return yours ? { ...m, id: yours } : m;
  });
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

/** The id of a message of yours: the one it was sent with, or, seeded, one made from its place. */
const yourId = ({ id }: DemoConversation, m: ChatMessage): string | undefined =>
  m.id ?? (m.records.some((r) => r.kind === 'you') ? demoUuid(`${id}:${m.at}`) : undefined);

const effortsOf = (model: string): string[] => ABOUT.models.find((m) => m.value === model)?.efforts ?? [];
const linesOf = (text: string | undefined): number => (text ? text.split('\n').length : 0);

/** The start of what you wrote first: what a conversation is called. */
function firstWords(messages: readonly ChatMessage[]): string {
  const said = messages.flatMap((m) => m.records).find((r) => r.kind === 'you');
  return said ? firstLine(said.text) : 'A conversation';
}

/** Every field of a form that needs something has it, and nothing else was given. */
function isFilledIn(form: ChatForm, given: unknown): boolean {
  if (typeof given !== 'object' || given === null || Array.isArray(given)) return false;
  const values = given as ChatFormValues;
  const fields = 'fields' in form ? form.fields : [];
  return (
    Object.keys(values).every((k) => fields.some((f) => f.key === k)) &&
    fields.every((f) => {
      const value = values[f.key];
      if (value === undefined || value === '') return !f.required;
      return (Array.isArray(value) ? value : [value]).every((v) => !f.options || f.options.some((o) => o.value === v));
    })
  );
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
    'In a real session I would read the code, make the change and run the tests. Here you can look at how a Chat goes. Write a message with one of these words:',
    '',
    '- **permission**: I ask to run something. **question**: I ask you to choose. **plan**: I show you one to approve',
    '- **form** or **link**: an MCP server asks you for something',
    '- **background**, **subagent** or **workflow**: something runs beside my words. **long**: I wait for a command, so what you send waits too',
    '- **retry**, **limit** or `/compact`: what can happen to me on the way',
    '- **refuse**: it is not sent',
    '',
    '```ts',
    'export const waitBefore = (n: number): number => Math.min(FIRST_MS * 2 ** (n - 1), MOST_MS);',
    '```',
    '',
    DEMO_ONLY,
  ].join('\n');
}
