import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { agentOf, hostedAgent } from '../../core/agents/index.js';
import type { AgentChat } from '../../core/agents/types.js';
import type { RunsIn } from '../../core/api-types.js';
import { noClaudeBecause } from '../../core/archive/archiving.js';
import type {
  ChatAct,
  ChatActOutcome,
  ChatAnswer,
  ChatQuery,
  ChatQueryOutcome,
  ChatRefusal,
  ChatSetting,
  ChatSettingOutcome,
} from '../../core/chat/chat-live.js';
import { inOrder } from '../../core/chat/chat-order.js';
import { readChatPage } from '../../core/chat/chat-page.js';
import { chatActFrom, chatQueryFrom, chatSettingFrom, isId } from '../../core/chat/chat-requests.js';
import { chatRefused, sendChatMessage, stateRefusal, type ChatSendDeps, type ChatSendResult } from '../../core/chat/chat-send.js';
import type {
  ChatAgentPageWire,
  ChatAskedWire,
  ChatConversationRequest,
  ChatConversationsWire,
  ChatConversationWire,
  ChatPageWire,
  ChatSentWire,
  ChatTicketWire,
  RunsInRefusedWire,
  RunsInRequest,
  RunsInWire,
} from '../../core/chat/chat-wire.js';
import { createRunIn, type RunInDeps } from '../../core/chat/run-in.js';
import { backgroundForRestart } from '../../core/pty/agent-restart.js';
import { chatAnswerFrom } from '../../core/pty/answer-keys.js';
import { logSwallowed, swallow } from '../../core/platform/best-effort.js';
import { isConversationId } from '../../core/platform/ai-launcher.js';
import { pidGone } from '../../core/platform/process.js';
import {
  actInChat,
  AGENT_END_MS,
  answerChat,
  askPtyForm,
  chatAtRest,
  chatAtWork,
  chatEndReason,
  chatIsUp,
  chatStartRefusal,
  chatTicketUrl,
  disposePty,
  ensurePty,
  interruptChat,
  peekPty,
  ptyForm,
  ptyPid,
  ptyStartedMs,
  ptyPids,
  ptyStopped,
  queryChat,
  sendToChat,
  setChat,
  type ChatTold,
} from '../../core/pty/pty-pool.js';
import { setSessionConversation, setSessionRunsIn } from '../../core/sessions/history.js';
import { legacyUnsafeCheck } from '../../core/sessions/legacy-unsafe-io.js';
import { pastedImagePath } from '../../core/sessions/pasted-images.js';
import { readSessionActivity } from '../../core/sessions/session-activity.js';
import { MAX_SEND_CHARS } from '../../core/sessions/session-control.js';
import { sessionFolderGone } from '../../core/sessions/session-folder.js';
import { findSession } from '../../core/sessions/web-state.js';
import { markAgentStopped, markTurnStopped, readStatus, recordStatusEvent, withLiveClaude } from '../../core/status/session-status.js';
import { sessionStatusView } from '../../core/status/turn-activity.js';
import { runsOutside } from './session-control-routes.js';

/**
 * A session in Chat, for its page (bodies and answers: core/chat/chat-wire.ts, chat-live.ts):
 *
 *   GET  /api/sessions/:id/chat?before=|after=   a page of its conversation; also of one in Terminal, or archived
 *   POST /api/sessions/:id/chat/ticket           where the page follows its agent, straight at the PTY host (§1.5a)
 *   POST /api/sessions/:id/chat/message          a message; starts its agent first if none runs; one after the other
 *   POST /api/sessions/:id/chat/answer           what it asks, answered by the ask's own id
 *   POST /api/sessions/:id/chat/stop             end its turn
 *   POST /api/sessions/:id/chat/settings         its model, its permission mode or its effort, while it runs
 *   POST /api/sessions/:id/chat/ask              something it knows (`ChatQuery`), while it runs: nothing changes
 *   POST /api/sessions/:id/chat/do               something it does at a click of yours (`ChatAct`), while it runs
 *   GET  /api/sessions/:id/chat/agent?tool=|agent=   a page of a subagent's conversation
 *   GET  /api/sessions/:id/chat/conversations    the conversations of its folder it could go on with
 *   POST /api/sessions/:id/chat/conversation     go on in one of those
 *   POST /api/sessions/:id/runs-in               switch it between Terminal and Chat
 *
 * Only a message and a switch start anything; a page of a conversation, a question and a ticket never do. What it may be
 * asked and may do are two closed lists (chat-requests.ts), and only what `ChatQueryAnswers` names comes back (§1.9).
 */
export interface ChatRouteDeps extends ChatSendDeps, RunInDeps {
  /** How its agent runs in the PTY host, as the pool knows it: `running` without asking the host. */
  form: (id: string) => RunsIn | null;
  /** The PTY host's address to follow it at, with a one-time ticket for this origin; null: it can't give one. */
  ticket: (id: string, origin: string) => Promise<string | null>;
  /** Wait until its agent, just started in Chat, takes messages; throws why it ended instead. */
  isUp: (id: string) => Promise<void>;
  /** Why its agent in Chat ended by itself, the last time; null: it didn't, or one runs. */
  endReason: (id: string) => Promise<string | null>;
  answer: (id: string, answer: ChatAnswer) => Promise<ChatTold>;
  interrupt: (id: string) => Promise<ChatTold>;
  /** Wait until the turn that was stopped is over and nothing goes on; false: something does, or that isn't known. */
  atRest: (id: string) => Promise<boolean>;
  set: (id: string, setting: ChatSetting) => Promise<ChatTold<ChatSettingOutcome>>;
  ask: (id: string, query: ChatQuery) => Promise<ChatTold<ChatQueryOutcome>>;
  act: (id: string, act: ChatAct) => Promise<ChatTold<ChatActOutcome>>;
}

const realDeps: ChatRouteDeps = {
  session: findSession,
  canChat: (s) => !!agentOf(s).chat,
  noStart: noClaudeBecause,
  folderGone: sessionFolderGone,
  chatRefusal: chatStartRefusal,
  runningOutside: runsOutside,
  stillUnsafe: legacyUnsafeCheck(ptyPids),
  busy: async (id) => atWork(id) || (await chatAtWork(id)),
  form: ptyForm,
  running: askPtyForm,
  record: (s, to) => setSessionRunsIn(s.target, s.branch, to === 'chat' ? 'chat' : null),
  conversations: (s) => agentOf(s).chat?.conversations(s) ?? [],
  conversation: (s) => agentOf(s).chat?.conversation(s)?.id ?? null,
  recordConversation: (s, id) => setSessionConversation(s.target, s.branch, id, true),
  // Replaced by `mountChatRoutes`' own option: who restarts agents says it.
  restarting: () => false,
  // Not recorded as stopped, as `dirigent stop` is: a switch starts it again at once (`markStopped`, where it can't).
  stop: async (id) => {
    // The host waits a few seconds for its process and then forgets it, ended or not: so its process is waited for too.
    const pid = ptyPid(id);
    await disposePty(id, { again: true });
    const gone = (await ptyStopped(id)) && (pid === null || (await pidGone(pid, AGENT_END_MS)));
    // The turn that cut off is over: an agent that is killed often gets no hook out, and in Chat no later one says so either.
    if (gone) await markTurnStopped(id).catch(swallow('record a turn a switch cut off'));
    return gone;
  },
  start: async (id) => {
    // What it returns is where the host is reached with the host's own token: never passed on.
    if (!(await ensurePty(id))) throw new Error('its agent could not be started');
  },
  markStopped: (id) => markAgentStopped(id).catch(swallow('record an agent a switch stopped')),
  isUp: chatIsUp,
  endReason: chatEndReason,
  picture: pastedImagePath,
  send: sendToChat,
  answer: answerChat,
  interrupt: interruptChat,
  atRest: chatAtRest,
  set: setChat,
  ask: queryChat,
  act: actInChat,
  ticket: chatTicketUrl,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * Its agent runs in the PTY host and is in a turn, waits on you, or has something running in the background: a switch would
 * cut that. What it says of its own process counts however old it is: `busy` since before its Stop is a workflow or an agent
 * of it that goes on, which a restart waits for too (`backgroundForRestart`). Then its row, the agent's own word over the
 * hooks' when newer: a turn you stopped in its terminal fires no hook, and "working" would stand. A turn about to start isn't told yet: in
 * Chat the host is asked for that (`chatAtWork`).
 */
function atWork(id: string): boolean {
  const session = findSession(id);
  if (!session || !peekPty(id)) return false;
  const pid = ptyPid(id);
  const since = ptyStartedMs(id);
  const live = pid === null ? null : hostedAgent(pid, since);
  if (live?.state === 'busy' || live?.state === 'waiting') return true;
  const commands = () => (since ? (agentOf(session).conversation?.backgroundCommands?.(session, since) ?? 0) : 0);
  if (backgroundForRestart(live?.state ?? null, commands) !== null) return true;
  const recorded = readStatus(id);
  if (!recorded) return false;
  const shown = withLiveClaude(
    sessionStatusView(recorded, session, readSessionActivity(session).lastActivity ?? 0),
    live && { state: live.state ?? undefined, stateAt: live.stateAt ?? undefined },
    { known: false, hosted: true },
  );
  return shown.state !== 'idle';
}

/** The longest message there may be fits, however it is written: a character takes at most 6 bytes in JSON. */
const BODY_MAX = MAX_SEND_CHARS * 6 + 8 * 1024;
const limited = bodyLimit({
  maxSize: BODY_MAX,
  onError: (c) => c.json({ error: `that is too long: a message takes at most ${MAX_SEND_CHARS} characters` }, 413),
});

const bodyOf = (c: Context): Promise<unknown> => c.req.json().catch(() => null);
const wordsOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What a call that failed on the way to the PTY host says: whether it arrived isn't known, so it isn't tried again here. */
const ON_THE_WAY = 'the PTY host did not answer, and it may have arrived all the same: look before you do it again';

/**
 * `accountSwitching`: the session is being moved to another account right now, which stops and starts its agent too. The
 * answer's `switching` says the same of a switch here (`AccountSwitchDeps.formSwitching`), so only one of the two is done at a time.
 * `restarting`: its agent is being restarted in place (`Restarter.restarting`).
 */
export function mountChatRoutes(
  app: Hono,
  opts: {
    broadcast: (event: string, data: unknown) => void;
    accountSwitching?: (id: string) => boolean;
    restarting?: (id: string) => boolean;
    deps?: Partial<ChatRouteDeps>;
  },
): { switching: (id: string) => boolean } {
  const given: ChatRouteDeps = { ...realDeps, ...(opts.restarting ? { restarting: opts.restarting } : {}), ...opts.deps };
  const changed = () => opts.broadcast('sessions-changed', { ts: Date.now() });
  const deps: ChatRouteDeps = {
    ...given,
    noStart: (s, id) =>
      given.noStart(s, id) ??
      (opts.accountSwitching?.(id) ? 'it is being moved to another account right now: try again in a moment' : null),
    // Said as soon as it runs, whatever becomes of the message or the switch it was started for. One that ended at once
    // didn't start: its message is kept, a switch goes back.
    start: async (id) => {
      await given.start(id);
      changed();
      await given.isUp(id);
    },
  };
  // Once, not per request: it lets one switch of a session run at a time.
  const runIn = createRunIn(deps);

  /** `handle` with the session's agent, for one that has a Chat; what it throws is said after `failed`. */
  const withChat =
    (failed: string, handle: (c: Context, id: string, agent: { name: string; chat: AgentChat }) => Promise<Response>) =>
    async (c: Context) => {
      const id = c.req.param('id') ?? '';
      const session = deps.session(id);
      if (!session) return c.json({ error: 'unknown session' }, 404);
      const { name, chat } = agentOf(session);
      if (!chat) return c.json({ error: `${name} has no Chat: use this session in Terminal` }, 409);
      try {
        return await handle(c, id, { name, chat });
      } catch (err) {
        return c.json({ error: `${failed} (${wordsOf(err)})` }, 502);
      }
    };

  /** The host refused what it was asked. `newer`: something a host from the first Chat can't do. */
  const refused = (c: Context, id: string, why: ChatRefusal | 'old-host', newer = false): Response => {
    const { status, error } = chatRefused(why, id, deps, { newer });
    return c.json({ error }, status);
  };
  /** Its agent said no in its own words, or the host refused. Only for one still in Chat: else that is what is said. */
  const saidNo = (c: Context, id: string, r: { error: string } | { why: ChatRefusal | 'old-host' }, newer = false): Response =>
    'error' in r ? c.json({ error: r.error }, 409) : refused(c, id, r.why, newer);

  // A read: never starts anything (§1.5).
  app.get(
    '/api/sessions/:id/chat',
    withChat("its conversation can't be read", async (c, id, { chat }) => {
      const before = c.req.query('before');
      const after = c.req.query('after');
      if (before !== undefined && after !== undefined) return c.json({ error: 'before or after, not both' }, 400);
      const runs = deps.form(id);
      const conversation = chat.conversation(deps.session(id)!);
      if (!conversation) {
        const reset = before !== undefined || after !== undefined;
        return c.json({ conversation: null, messages: [], before: null, after: null, more: false, reset, runs } satisfies ChatPageWire);
      }
      const page = await readChatPage({
        file: conversation.file,
        conversationId: conversation.id,
        read: (line) => chat.records(line),
        sentId: (line) => chat.sentId(line),
        time: (line) => chat.time(line),
        before,
        after,
      });
      return c.json({ ...page, conversation: conversation.id, runs } satisfies ChatPageWire);
    }),
  );

  // A read too.
  app.get(
    '/api/sessions/:id/chat/agent',
    withChat("the subagent's conversation can't be read", async (c, id, { chat }) => {
      const { tool, agent, before, after } = c.req.query();
      const by = isId(tool) && agent === undefined ? { tool } : isId(agent) && tool === undefined ? { agent } : null;
      if (!by) return c.json({ error: 'the id of a tool call or of an agent, one of the two' }, 400);
      if (before && after) return c.json({ error: 'before or after, not both' }, 400);
      const found = chat.subagent(deps.session(id)!, by);
      const none: ChatAgentPageWire = { messages: [], before: null, after: '', more: false, reset: !!(before || after) };
      if (!found) return c.json(none);
      const page = await readChatPage({
        file: found.file,
        conversationId: found.id,
        read: (line) => chat.subagentRecords(line),
        sentId: () => undefined, // nothing in it was sent by you
        time: (line) => chat.time(line),
        // The '' of a page from before there was one.
        before: before || undefined,
        after: after || undefined,
      });
      return c.json(page satisfies ChatAgentPageWire);
    }),
  );

  app.get(
    '/api/sessions/:id/chat/conversations',
    withChat("its conversations can't be listed", async (c, id, { chat }) =>
      c.json({ conversations: chat.conversations(deps.session(id)!) } satisfies ChatConversationsWire),
    ),
  );

  // A POST: a ticket is a way in, though it starts nothing.
  app.post('/api/sessions/:id/chat/ticket', async (c) => {
    const id = c.req.param('id');
    if (!deps.session(id)) return c.json({ error: 'unknown session' }, 404);
    // The page's own origin, as its browser says it (`refuseReason` let only ours through). None: not a page.
    const origin = c.req.header('origin');
    if (!origin) return c.json({ fallback: true } satisfies ChatTicketWire);
    let runs: RunsIn | null;
    try {
      runs = await deps.running(id);
    } catch (err) {
      // Not known, which is not `none`: its agent may well run.
      return c.json({ error: wordsOf(err) }, 502);
    }
    if (runs === 'chat') {
      const url = await deps.ticket(id, origin).catch(() => null);
      return url
        ? c.json({ url } satisfies ChatTicketWire)
        : c.json({ error: 'the PTY host gave no way to follow its agent: try again in a moment' }, 502);
    }
    const ended = await deps.endReason(id);
    return c.json({ none: true, ...(ended ? { ended } : {}) } satisfies ChatTicketWire);
  });

  app.post('/api/sessions/:id/chat/message', limited, async (c) => {
    const id = c.req.param('id');
    // Read now, not when its turn comes: its page may be gone by then, and it is sent all the same.
    const body = bodyOf(c);
    // Its agent is being stopped and started by a switch: it would reach the one before, or start one beside it. So it waits for
    // the switch that runs as it comes. One begun since then goes elsewhere than what you wrote it for.
    const switched = runIn.over(id);
    const r = await inOrder(id, async (): Promise<ChatSendResult> => {
      const message = await body;
      const why = (await switched) ?? (runIn.switching(id) ? 'it is being switched right now: send it again in a moment' : null);
      return why === null ? sendChatMessage(id, message, deps) : { ok: false, status: 409, error: why };
    });
    return r.ok ? c.json({ how: r.how } satisfies ChatSentWire) : c.json({ error: r.error }, r.status);
  });

  app.post(
    '/api/sessions/:id/chat/answer',
    limited,
    withChat(ON_THE_WAY, async (c, id) => {
      const answer = chatAnswerFrom(await bodyOf(c));
      if (!answer)
        return c.json({ error: 'askId, and one of answer (allow, always, or deny with or without words), answers, form or decline' }, 400);
      if ('words' in answer && answer.words!.length > MAX_SEND_CHARS)
        return c.json({ error: `that is too long: it takes at most ${MAX_SEND_CHARS} characters` }, 400);
      const r = await deps.answer(id, answer);
      if (!r.ok && r.why === 'bad-answer' && 'form' in answer)
        return c.json({ error: "something in the form isn't as it was asked for: look at what each field says" }, 400);
      if (!r.ok) return refused(c, id, r.why, 'words' in answer);
      // As POST …/answer records it, so the Inbox doesn't go on saying it needs you.
      // A no with words is an answer too: its turn goes on.
      const said = !('answer' in answer) || answer.words ? 'question' : answer.answer === 'deny' ? 'deny' : 'allow';
      await recordStatusEvent(id, { kind: 'answered', answer: said });
      changed();
      return c.json({ ok: true });
    }),
  );

  /** Its record says so once the turn is over: else it reads as working for good, never sleeps and is never archived when merged. */
  const stopped = async (id: string): Promise<void> => {
    try {
      if (!(await deps.atRest(id))) return;
      await markTurnStopped(id);
      changed();
    } catch (err) {
      logSwallowed('record a turn stopped in Chat', err);
    }
  };

  app.post(
    '/api/sessions/:id/chat/stop',
    withChat(ON_THE_WAY, async (c, id) => {
      const r = await deps.interrupt(id);
      if (r.ok) void stopped(id);
      // No agent, no turn: what was asked for.
      if (r.ok || r.why === 'gone') return c.json({ ok: true });
      return refused(c, id, r.why);
    }),
  );

  app.post(
    '/api/sessions/:id/chat/settings',
    limited,
    withChat(ON_THE_WAY, async (c, id, { name, chat }) => {
      const setting = chatSettingFrom(await bodyOf(c));
      if (!setting) return c.json({ error: 'a model, a mode or an effort, one of the three' }, 400);
      // Its protocol knows which modes there are: one that skips permission checks is never sent, whatever a host would do with it.
      if (chat.protocol.set('', setting) === null)
        return c.json({ error: 'effort' in setting ? `${name} has no such effort` : 'Dirigent does not put a session in that mode' }, 400);
      const r = await deps.set(id, setting);
      if (r.ok) return c.json({ ok: true });
      // Only for one that is still in Chat: switched to Terminal or archived meanwhile, that is what is said (`refused`).
      if ('why' in r && r.why === 'gone' && !stateRefusal(id, deps))
        return c.json({ error: `${name} isn't running, so there is nothing to set yet: it starts with your next message` }, 409);
      return saidNo(c, id, r, 'effort' in setting);
    }),
  );

  // A POST, though it changes nothing: another site's page can't have an agent of yours asked anything (§1.5).
  app.post(
    '/api/sessions/:id/chat/ask',
    limited,
    withChat("its agent couldn't be asked", async (c, id) => {
      const query = chatQueryFrom(await bodyOf(c));
      if (!query) return c.json({ error: 'that is nothing it can be asked' }, 400);
      const r = await deps.ask(id, query);
      return r.ok ? c.json({ answer: r.answer } satisfies ChatAskedWire) : saidNo(c, id, r, true);
    }),
  );

  app.post(
    '/api/sessions/:id/chat/do',
    limited,
    withChat(ON_THE_WAY, async (c, id) => {
      const act = chatActFrom(await bodyOf(c));
      if (!act) return c.json({ error: 'that is nothing it can do' }, 400);
      const r = await deps.act(id, act);
      return r.ok ? c.json({ ok: true, ...(r.but && { but: r.but }) } satisfies ChatActOutcome) : saidNo(c, id, r, true);
    }),
  );

  app.post('/api/sessions/:id/chat/conversation', limited, async (c) => {
    const { id: to, force } = ((await bodyOf(c)) ?? {}) as Partial<Record<keyof ChatConversationRequest, unknown>>;
    if (!isConversationId(to)) return c.json({ error: "a conversation's id is a UUID" } satisfies RunsInRefusedWire, 400);
    const r = await runIn.conversation(c.req.param('id'), to, { force: force === true });
    changed();
    if (r.ok) return c.json({ id: r.id, how: r.how } satisfies ChatConversationWire);
    return c.json({ error: r.error, ...(r.working ? { working: true as const } : {}) } satisfies RunsInRefusedWire, r.status);
  });

  app.post('/api/sessions/:id/runs-in', limited, async (c) => {
    const { in: to, force } = ((await bodyOf(c)) ?? {}) as Partial<Record<keyof RunsInRequest, unknown>>;
    if (to !== 'terminal' && to !== 'chat') return c.json({ error: 'in must be terminal or chat' } satisfies RunsInRefusedWire, 400);
    const r = await runIn(c.req.param('id'), to, { force: force === true });
    // A switch that failed too: its agent was stopped, or came back, meanwhile.
    changed();
    if (r.ok) return c.json({ in: r.in, how: r.how } satisfies RunsInWire);
    return c.json({ error: r.error, ...(r.working ? { working: true as const } : {}) } satisfies RunsInRefusedWire, r.status);
  });

  return { switching: runIn.switching };
}
