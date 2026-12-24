import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { agentById, type ResumeChoice } from '../agents/index.js';
import type { ChatEvent, ChatPicture, ChatProtocol, HeldAsk } from '../agents/types.js';
import {
  NOTHING_SAID,
  stillWrites,
  type ChatAbout,
  type ChatAct,
  type ChatActOutcome,
  type ChatAnswer,
  type ChatAsk,
  type ChatDoing,
  type ChatFrame,
  type ChatLimit,
  type ChatOutcome,
  type ChatQuery,
  type ChatQueryAnswer,
  type ChatQueryAnswers,
  type ChatQueryOutcome,
  type ChatRefusal,
  type ChatSend,
  type ChatSentMessage,
  type ChatSentState,
  type ChatSetting,
  type ChatSettingOutcome,
  type ChatState,
  type LiveChat,
} from '../chat/chat-live.js';
import { ended, withBackground, withNews } from '../chat/chat-tasks.js';
import { stripAnsi, type PictureType } from '../chat/chat-view.js';
import { buildAiLaunchArgs, isConversationId } from '../platform/ai-launcher.js';
import { launchFor } from '../platform/batch-launch.js';
import { logSwallowed, swallow } from '../platform/best-effort.js';
import { loadConfig } from '../platform/config.js';
import { findOnPath } from '../platform/find-on-path.js';
import { debug } from '../platform/logger.js';
import { killTree, killTreeAsync } from '../platform/process.js';
import { standInFor } from '../platform/program-path.js';
import { report } from '../platform/report.js';
import spawn from '../platform/spawn.js';
import { imageExtension, isPastedImageFile, removePastedImages } from '../sessions/pasted-images.js';
import type { TypeOutcome } from './prompt-gate.js';
import type { SpawnSpec } from './pty-host-protocol.js';

/** The live text is told in pieces at most this often: a follower draws no faster, and a letter at a time is a lot of frames. */
const TEXT_FRAME_MS = 50;
/** What changes many times a second (what a task does now, how much it thinks) is told at most this often: each time, all of the state. */
const SOON_MS = 400;
/** How long a model, a mode or the answer to a question is waited for. */
const ANSWER_MS = 10_000;
/** How long it may take to do something: an MCP server it connects to takes its time. */
const ACT_MS = 25_000;
/** How long it has to end by itself once it is asked to. The registry gives up on it at 3 s. */
const END_MS = 1500;
/** Its process is gone but its output isn't closed (something it started holds it): how long the last of it is waited for. */
const LAST_OUTPUT_MS = 500;
/** A turn that ends while messages wait is followed by the next one, within milliseconds: none by then, and they are lost. */
const NEXT_TURN_MS = 3000;
/** How many messages that are done or lost are still named (`ChatState.sent`), the newest. */
const SETTLED_KEPT = 50;
/** How much of its error output is kept, for the reason it ended. */
const STDERR_KEPT = 2048;

/** The commands that need a terminal, by the agent's id, as one of it last named them: it does only as a turn starts, and until
 *  its first one it would offer them. */
const terminalCommands = new Map<string, readonly string[]>();

type Reply = Extract<ChatEvent, { type: 'reply' }>;
type No = { ok: false; why: ChatRefusal } | { ok: false; error: string };
const GONE: No = { ok: false, why: 'gone' };

const MEDIA_TYPES: Record<NonNullable<ReturnType<typeof imageExtension>>, PictureType> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/**
 * A session's agent run WITHOUT a terminal (a session in Chat): one process for as many messages as you send, its input
 * kept open, JSON lines each way. The registry's entry like any other (`PtyLike`), started as `PtySession` starts one but
 * for the PTY (and, like it, without naming the registry's type: only the host imports the registry); what is said over the
 * lines is the agent's (`ChatProtocol`), what it is doing right now is held here and told to whoever follows it (`chat`,
 * chat-live.ts).
 *
 * For the registry: `dispose()` gives it up to `END_MS` to end by itself, and then kills it. A host that stops has no such
 * time and its timers die with it: `disposeAllKeepingState` calls `dispose('now')`, which kills it before it returns.
 * `onActivity` is told of each message sent and each line read, `onConversation` of the conversation once it is known, `onForm`
 * of an MCP server that asks you for something. There is no screen: `serialize` says '', so no raw output is kept for a client
 * attaching, and `setOutputHandler`'s handler is never called.
 */
export class ChatProcess {
  readonly pty: { pid: number };
  readonly chat: LiveChat;
  onExit?: (code: number) => void;
  onActivity?: () => void;
  onConversation?: (conversation: string) => void;
  onForm?: (asks: string) => void;

  private readonly cwd: string;
  private readonly agentId: string;
  private readonly name: string;
  private readonly protocol: ChatProtocol;
  private readonly child: ChildProcess;
  private readonly stdin: Writable;
  private _exited = false;
  /** It was told to end: it takes nothing more, and its end needs no reason. */
  private stopping = false;
  private killTimer?: ReturnType<typeof setTimeout>;
  private lastOutputTimer?: ReturnType<typeof setTimeout>;
  private stderr = '';
  /** A line of its output as far as it is, in the pieces it came in: joined once, so a long one isn't copied with each. */
  private partial: string[] = [];

  private state: ChatState = {
    work: 'starting',
    conversation: null,
    live: null,
    asks: [],
    queued: 0,
    sent: [],
    model: null,
    mode: null,
    ...NOTHING_SAID,
  };
  private about: ChatAbout | null = null;
  private held: HeldAsk[] = [];
  private readonly followers = new Set<(frame: ChatFrame) => void>();
  /** Live text the followers weren't told yet; `state.live` has it. */
  private untold = '';
  private textTimer?: ReturnType<typeof setTimeout>;
  /** A change is still to be told (`updateSoon`). */
  private stateTimer?: ReturnType<typeof setTimeout>;
  /** It takes messages: it answered `hello`, or does something already. */
  private up = false;
  /** A turn runs. */
  private turn = false;
  /** Since when (`ChatState.turnSince`). */
  private turnSince: string | null = null;
  /** The messages it was sent, as it is told (`ChatState.sent`): a new list each time, so one a follower was given stays as it was. */
  private sent: ChatSentMessage[] = [];
  /** The files of the pictures of each, by the message's id, until it took it. */
  private readonly pictures = new Map<string, readonly string[]>();
  /** Messages it is asked to give back: one it cancels then isn't lost, it was never sent. */
  private readonly takingBack = new Set<string>();
  /** What ran in the background when it last said so. */
  private inBackground: ReadonlySet<string> = new Set();
  /** What it says of its plan goes to the readings of its account. */
  private readonly heardLimits: (limits: readonly ChatLimit[]) => void;
  /** Stop was pressed before a message it has already started its turn. Claude Code says yes to an interrupt then and runs the
   *  whole turn all the same (recorded), so it is told once the turn starts. */
  private stopNext = false;
  /** Runs while a turn is over and messages wait for the next one. */
  private nextTurnTimer?: ReturnType<typeof setTimeout>;
  private readonly helloId = randomUUID();
  /** Who waits for the answer to a request, by its id. Null: it ended first. */
  private readonly replies = new Map<string, (reply: Reply | null) => void>();

  constructor(spec: SpawnSpec & ResumeChoice) {
    const { cwd, tool } = spec;
    const agent = agentById(tool.cmd);
    if (!agent.chat) throw new Error(`${agent.name} can't be run without a terminal`);
    this.cwd = cwd;
    this.agentId = agent.id;
    this.name = agent.name;
    this.protocol = agent.chat.protocol;

    // As PtySession starts one: a session of its own, never another agent's child.
    const env: NodeJS.ProcessEnv = { ...agent.launch.cleanEnv(spec.env ?? process.env), ...agent.chat.env };
    if (spec.port !== undefined) env.PORT = String(spec.port);
    // Its first prompt isn't among the arguments: it is a message like any other, over its input.
    const { cmd, args } = buildAiLaunchArgs(tool, { resume: spec.resume, resumeId: spec.resumeId });
    const launch = launchFor(cmd, [...args, ...this.protocol.args], { env, cwd });
    if ('refused' in launch) throw new Error(launch.refused);
    // Windows: started all the same, it would be a cmd.exe that says so and ends.
    if (standInFor(launch.cmd)) throw new Error(`${cmd} not found on PATH`);
    if (!fs.existsSync(cwd)) throw new Error(`the folder ${cwd} is gone`);
    // Last of all, and here, so that no start is without it: a restore and a restart are the host's own, asked of nobody.
    if (!agent.chat.trustedWith(env, cwd))
      throw new Error(`${agent.name} doesn't trust the folder ${cwd}, and without a terminal it can't ask you`);
    const { chat } = agent;
    this.heardLimits = (limits) => chat.heardLimits?.(env, limits);
    debug('ChatProcess spawn', { cmd: launch.cmd, args: launch.args, cwd });
    const child = spawn(launch.cmd, launch.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;

    // Listened to before anything else: an error nobody listens to (a pipe it closed) takes the whole host down.
    child.on('error', swallow(`${this.name} without a terminal`));
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.on('error', swallow(`${this.name}'s pipes`));
    const { pid, stdin, stdout, stderr } = child;
    // Not started: Node tells why only later, and a start must fail here, as a terminal's does.
    if (!pid || pid < 0 || !stdin || !stdout || !stderr) throw new Error(whyNotStarted(cmd, env));
    this.pty = { pid };
    this.stdin = stdin;
    if (readAgentsLowPriority()) lowerPriority(pid);

    // It reads no more while it runs on: it can't be talked to again. (Its end says the same, a moment before 'exit'.)
    stdin.on('error', () => this.killAfter(END_MS));
    this.read(stdout, stderr);
    child.on('exit', (code, signal) => {
      clearTimeout(this.killTimer);
      this.lastOutputTimer = setTimeout(() => this.finish(code, signal), LAST_OUTPUT_MS);
    });
    // Its output is read to the end too.
    child.on('close', (code, signal) => this.finish(code, signal));

    this.chat = {
      follow: (listener) => this.follow(listener),
      send: (message) => this.send(message),
      answer: (answer) => this.answerAsk(answer),
      asks: () => this.state.asks,
      interrupt: () => this.interrupt(),
      set: (setting) => this.set(setting),
      ask: (query) => this.ask(query),
      act: (act) => this.act(act),
    };
    this.put(this.protocol.hello(this.helloId));
    if (spec.initialPrompt) this.sendFirst(spec.initialPrompt, spec.pasteImages);
  }

  get exited(): boolean {
    return this._exited;
  }

  // ---- Following it ----

  private follow(listener: (frame: ChatFrame) => void): () => void {
    // The others are told the text so far first: this one gets it in its first state, and only what comes after it as frames.
    this.tellText();
    const tell = (frame: ChatFrame) => {
      try {
        listener(frame);
      } catch (err) {
        logSwallowed('tell a follower of a Chat', err);
      }
    };
    this.followers.add(tell);
    tell({ type: 'state', state: this.state });
    if (this.about) tell({ type: 'about', about: this.about });
    return () => void this.followers.delete(tell);
  }

  private tell(frame: ChatFrame): void {
    // Over a copy: one that joins while this is told has it in its first state, and one that left gets no more.
    for (const tell of [...this.followers]) if (this.followers.has(tell)) tell(frame);
  }

  /** Something changed: a new state each time, so one a follower was given stays as it was. */
  private update(change: Partial<ChatState>): void {
    // The last of a text is told before the text goes; any other state has all of it, so nothing of it is still to be told.
    if (change.live === null) this.tellText();
    clearTimeout(this.stateTimer);
    this.stateTimer = undefined;
    this.untold = '';
    this.state = { ...this.state, ...change };
    this.tell({ type: 'state', state: this.state });
  }

  /** As `update`, told within `SOON_MS` and with whatever else changes until then. */
  private updateSoon(change: Partial<ChatState>): void {
    this.state = { ...this.state, ...change };
    this.stateTimer ??= setTimeout(() => this.update({}), SOON_MS).unref();
  }

  private tellText(): void {
    clearTimeout(this.textTimer);
    this.textTimer = undefined;
    const text = this.untold;
    this.untold = '';
    if (text) this.tell({ type: 'text', text });
  }

  // ---- What it says ----

  private read(stdout: Readable, stderr: Readable): void {
    // Decoded over the chunks: a letter of several bytes can be cut between two.
    stdout.setEncoding('utf-8');
    stderr.setEncoding('utf-8');
    stdout.on('data', (chunk: string) => {
      let from = 0;
      for (let end = chunk.indexOf('\n'); end >= 0; end = chunk.indexOf('\n', from)) {
        this.partial.push(chunk.slice(from, end));
        from = end + 1;
        const line = this.partial.join('');
        this.partial = [];
        this.readLine(line);
      }
      if (from < chunk.length) this.partial.push(chunk.slice(from));
    });
    stderr.on('data', (chunk: string) => (this.stderr = (this.stderr + chunk).slice(-STDERR_KEPT)));
  }

  private readLine(raw: string): void {
    this.onActivity?.();
    let line: unknown;
    try {
      line = JSON.parse(raw);
    } catch {
      // Not what it says: a line cut in the middle is a piece of the conversation, which is no log's.
      if (raw.trim()) debug('ChatProcess: skipped a line that is not JSON', { pid: this.pty.pid, length: raw.length });
      return;
    }
    for (const event of this.protocol.read(line)) this.on(event);
  }

  private on(e: ChatEvent): void {
    const { state } = this;
    switch (e.type) {
      case 'ready':
        this.about = withoutCommands(e.about, terminalCommands.get(this.agentId) ?? []);
        this.up = true;
        this.update({ ...this.standing(), ...(e.mode ? { mode: e.mode } : {}) });
        this.tell({ type: 'about', about: this.about });
        this.askWhatHolds();
        this.askContext();
        return;
      case 'turn':
        return this.turnStarts(e);
      case 'sent':
        return this.became(e.id, e.is);
      case 'turn-end':
        return this.turnEnds(e.ms);
      case 'mode':
        if (e.mode !== state.mode) this.update({ mode: e.mode });
        return;
      case 'live':
        return this.update({ live: { kind: e.kind, text: '' }, thinkingTokens: null });
      case 'text':
        if (!state.live) return;
        this.state = { ...state, live: { ...state.live, text: state.live.text + e.text } };
        this.untold += e.text;
        this.textTimer ??= setTimeout(() => this.tellText(), TEXT_FRAME_MS).unref();
        return;
      case 'live-end':
        if (state.live) this.update({ live: null, thinkingTokens: null });
        return;
      case 'thinking':
        // Only of what is being thought now: a count that comes after its end would stay.
        if (state.live?.kind === 'thinking') this.updateSoon({ thinkingTokens: e.tokens });
        return;
      case 'answers':
        return this.triedAgain();
      case 'entry':
        this.triedAgain();
        return this.tell({ type: 'entry' });
      case 'task': {
        const tasks = withNews(state.tasks, e.id, e.news, { starts: e.starts, now: now() });
        if (tasks === state.tasks) return;
        // What it does now can change several times a second, and is told a moment later; a start and an end at once.
        const change = { tasks: [...tasks] };
        return e.starts || e.news.is || e.news.background !== undefined ? this.update(change) : this.updateSoon(change);
      }
      case 'background': {
        const tasks = withBackground(state.tasks, e.tasks, { before: this.inBackground, now: now() });
        this.inBackground = new Set(e.tasks.map((t) => t.id));
        if (tasks !== state.tasks) this.update({ tasks: [...tasks] });
        return;
      }
      case 'limits':
        this.keepLimits(e.limits);
        return this.heardLimits(e.limits);
      case 'doing':
        if (e.doing || state.doing) this.update({ doing: e.doing && doingNow(e.doing) });
        return;
      case 'compacted':
        return this.askContext();
      case 'ask':
        this.held.push({ ...e.ask, ask: { ...e.ask.ask, at: new Date().toISOString() } });
        this.update({ asks: this.asks() });
        if (e.ask.ask.form) this.onForm?.(`The MCP server ${e.ask.ask.form.server} asks: ${e.ask.ask.form.message}`);
        return;
      case 'ask-gone':
        return this.dropAsk(e.id);
      case 'reply':
        if (e.id === this.helloId) return this.saidNothingOfItself(e.error);
        this.replies.get(e.id)?.(e);
        return;
      case 'unknown':
        logSwallowed(`answer ${this.name}`, new Error(e.why));
        return this.put(e.answer);
    }
  }

  /** What it was waiting for its API for has gone through: nothing else says so (measured). */
  private triedAgain(): void {
    if (this.state.doing?.is === 'retrying') this.update({ doing: null });
  }

  /** Those it names, over what is known of the others. */
  private keepLimits(limits: readonly ChatLimit[]): void {
    const others = this.state.limits.filter((l) => !limits.some((n) => n.window === l.window));
    const all = [...limits, ...others].sort((a, b) => a.window.localeCompare(b.window));
    if (JSON.stringify(all) !== JSON.stringify(this.state.limits)) this.update({ limits: all });
  }

  /** It answered `hello` with a refusal, or nothing we know: no models or commands to offer, and it may take messages all the same. */
  private saidNothingOfItself(error?: string): void {
    debug('ChatProcess: it did not say what it can be told', { pid: this.pty.pid, error });
    this.up = true;
    this.update(this.standing());
  }

  /** What it does, what became of the messages it was sent, and how many wait behind the turn that runs or is about to. */
  private standing(): Pick<ChatState, 'work' | 'queued' | 'sent' | 'turnSince'> {
    const { turn, turnSince, sent, waiting } = this;
    const work = !this.up ? 'starting' : turn || waiting ? 'working' : 'idle';
    return { work, queued: Math.max(0, waiting - (turn ? 0 : 1)), sent, turnSince };
  }

  /** How many messages it hasn't said it took. */
  private get waiting(): number {
    return this.sent.filter((m) => m.is === 'waits').length;
  }

  /** It says what became of a message. That holds for one given up on too: it may take it after all. */
  private became(id: string, is: ChatSentState): void {
    const message = this.sent.find((m) => m.id === id && m.is !== 'done');
    if (!message || message.is === is) return;
    if (is === 'lost' && this.takingBack.has(id)) return this.tookBack(id);
    if (is !== 'lost') this.removePictures(id);
    // It had taken it: the turn was cut, and the message is in the conversation all the same.
    this.settle((m) => m === message, is === 'lost' && message.is === 'taken' ? 'done' : is);
    if (is === 'taken') this.inTurn();
    this.update(this.standing());
  }

  /** You have the message back: it is none of its any more. Its pictures stay, to be sent again with it, until they are swept. */
  private tookBack(id: string): void {
    this.takingBack.delete(id);
    if (!this.sent.some((m) => m.id === id)) return;
    this.settle((m) => m.id === id, 'lost');
    this.sent = this.sent.filter((m) => m.id !== id);
    this.pictures.delete(id);
    this.update(this.standing());
  }

  /** It took the message, pictures and all. Those of one it never takes stay, to be sent again with it, until they are swept. */
  private removePictures(id: string): void {
    removePastedImages(this.pictures.get(id) ?? []);
    this.pictures.delete(id);
  }

  /** These messages are that now. */
  private settle(which: (m: ChatSentMessage) => boolean, is: ChatSentState): void {
    const sent = this.sent.map((m) => (which(m) ? { ...m, is } : m));
    let tooMany = sent.filter(isSettled).length - SETTLED_KEPT;
    this.sent = sent.filter((m) => !isSettled(m) || tooMany-- <= 0);
    if (is === 'taken' || this.waiting) return;
    // No turn is due any more, and a Stop kept for it is not for the turn of a message still to be written.
    clearTimeout(this.nextTurnTimer);
    this.stopNext = false;
  }

  /** A turn runs from here on; a Stop that came too early for it is said now. */
  private inTurn(): void {
    clearTimeout(this.nextTurnTimer);
    this.up = true;
    if (!this.turn) this.turnSince = now();
    this.turn = true;
    if (!this.stopNext) return;
    this.stopNext = false;
    this.put(this.protocol.interrupt(randomUUID()));
    if (this.stopping) this.stdin.end();
  }

  private turnStarts(e: Extract<ChatEvent, { type: 'turn' }>): void {
    this.inTurn();
    // Before its followers hear of it: they read the conversation then, which is found by its record.
    if (e.conversation && e.conversation !== this.state.conversation) this.onConversation?.(e.conversation);
    // Another model (a `/model` it was sent as a message): what it is set to may be another too.
    if (e.model && this.state.model && e.model !== this.state.model) this.askWhatHolds();
    this.update({
      ...this.standing(),
      ...(e.conversation ? { conversation: e.conversation } : {}),
      ...(e.model ? { model: e.model } : {}),
      ...(e.mode ? { mode: e.mode } : {}),
    });
    if (e.terminalCommands) this.needTerminal(e.terminalCommands);
  }

  /** The commands that need a terminal, which it names only as a turn starts: not offered, nor by the next one started. */
  private needTerminal(commands: readonly string[]): void {
    terminalCommands.set(this.agentId, commands);
    const about = this.about && withoutCommands(this.about, commands);
    if (!about || about.commands.length === this.about?.commands.length) return;
    this.about = about;
    this.tell({ type: 'about', about });
  }

  /**
   * It is idle, unless a message waits: also one sent in the very moment the turn ended. No turn follows for it: that is no
   * reason to be `working` for good. What it asks stays: a turn that is stopped takes back its own asks (`ask-gone`), and a
   * subagent that works on in the background still waits for the answer to its. So does what runs in the background; what
   * the turn waited for can't go on without it.
   */
  private turnEnds(ms?: number): void {
    const took = ms ?? (this.turnSince ? Date.now() - Date.parse(this.turnSince) : null);
    this.turn = false;
    this.turnSince = null;
    clearTimeout(this.nextTurnTimer);
    if (this.waiting) this.nextTurnTimer = setTimeout(() => this.giveUpWaiting(), NEXT_TURN_MS).unref();
    this.update({
      ...this.standing(),
      live: null,
      thinkingTokens: null,
      doing: null,
      tasks: [...ended(this.state.tasks, (t) => !t.background, now())],
      ...(took === null ? {} : { lastTurnMs: took }),
    });
    this.askContext();
  }

  private giveUpWaiting(): void {
    const { waiting } = this;
    report('warn', `${this.name} didn't take ${waiting === 1 ? 'a message' : `${waiting} messages`} it was sent`);
    this.settle((m) => m.is === 'waits', 'lost');
    this.update(this.standing());
  }

  // ---- What it is told ----

  /** A line to its input; none once that is closed. */
  private put(value: unknown): void {
    if (!this.stdin.writable) return;
    // Two characters are line ends to some readers of lines, and JSON leaves them as they are.
    const line = JSON.stringify(value).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
    this.stdin.write(`${line}\n`);
  }

  /** Nothing reaches it any more. */
  private get gone(): boolean {
    return this._exited || this.stopping || this.childEnded() || !this.stdin.writable;
  }

  private childEnded(): boolean {
    return this.child.exitCode !== null || this.child.signalCode !== null;
  }

  private send({ text, id, images = [] }: ChatSend): ChatOutcome {
    if (this.gone) return { ok: false, why: 'gone' };
    const pictures = readPictures(images);
    if (!pictures) return { ok: false, why: 'picture' };
    // It says what becomes of a message by its id, so each has one.
    const sentId = isConversationId(id) ? id : randomUUID();
    // Written at once, also while it starts: it holds the message until it can take it.
    this.put(this.protocol.message({ text, id: sentId, pictures }));
    if (images.length) this.pictures.set(sentId, images);
    this.onActivity?.();
    this.sent = [...this.sent, { id: sentId, is: 'waits' }];
    this.update(this.standing());
    return { ok: true };
  }

  /** The message it is started with. Nobody waits for its outcome, so a picture that can't be read must not cost its text. */
  private sendFirst(text: string, images?: string[]): void {
    if (this.send({ text, images }).ok) return;
    report('warn', `${this.name}: a picture of its first message couldn't be read; it was sent without pictures`);
    this.send({ text });
  }

  private asks(): ChatAsk[] {
    return this.held.map((h) => h.ask);
  }

  private dropAsk(id: string): void {
    const left = this.held.filter((h) => h.ask.id !== id);
    if (left.length === this.held.length) return;
    this.held = left;
    this.update({ asks: this.asks() });
  }

  private answerAsk(answer: ChatAnswer): ChatOutcome {
    if (this.gone) return { ok: false, why: 'gone' };
    const held = this.held.find((h) => h.ask.id === answer.askId);
    if (!held) return { ok: false, why: 'no-ask' };
    const line = this.protocol.answer(held, answer);
    if (line === null) return { ok: false, why: 'bad-answer' };
    this.put(line);
    this.dropAsk(answer.askId);
    return { ok: true };
  }

  private interrupt(): boolean {
    if (this.gone || (!this.turn && !this.waiting)) return false;
    if (this.turn) this.put(this.protocol.interrupt(randomUUID()));
    else this.stopNext = true;
    return true;
  }

  /**
   * A request, and what its answer says (`read`). None within `ms`: whoever asked is told so, and it is still listened for,
   * since a yes that comes later has changed it all the same.
   */
  private request<T>(line: (id: string) => unknown, ms: number, read: (reply: Reply) => T): Promise<T | No> {
    const id = randomUUID();
    return new Promise((resolve) => {
      const late = () => resolve({ ok: false, error: `${this.name} didn't answer within ${ms / 1000} s` });
      const timer = setTimeout(late, ms).unref();
      this.replies.set(id, (reply) => {
        clearTimeout(timer);
        this.replies.delete(id);
        resolve(!reply ? GONE : reply.error !== undefined ? { ok: false, error: reply.error } : read(reply));
      });
      this.put(line(id));
    });
  }

  private set(setting: ChatSetting): Promise<ChatSettingOutcome> {
    if (this.gone) return Promise.resolve(GONE);
    if (this.protocol.set('', setting) === null) {
      const error = 'effort' in setting ? `${this.name} has no such effort` : 'Dirigent does not put a session in that mode';
      return Promise.resolve({ ok: false, error });
    }
    return this.request<ChatSettingOutcome>(
      (id) => this.protocol.set(id, setting),
      ANSWER_MS,
      (said) => {
        // What it says it is in now, in its own name for it, rather than what was asked for.
        if ('mode' in setting) this.update({ mode: said.mode ?? setting.mode });
        else if ('model' in setting) this.update({ model: said.model ?? setting.model });
        else this.update({ effort: setting.effort });
        // Another model has its own efforts and its own window, and an effort may not have been taken.
        if (!('mode' in setting)) this.askWhatHolds();
        if ('model' in setting) this.askContext();
        return { ok: true };
      },
    );
  }

  /** Its effort, and its model before a first turn has named it: asked beside whatever it does. */
  private askWhatHolds(): void {
    const { ask, read } = this.protocol.holds;
    void this.request(ask, ANSWER_MS, ({ said }) => {
      const holds = read(said);
      if (holds) this.update({ effort: holds.effort, model: this.state.model ?? holds.model ?? null });
    });
  }

  /** How full its context is: answered within milliseconds, also while it works, so no message waits for it. */
  private askContext(): void {
    if (!this.gone) void this.ask({ ask: 'context' });
  }

  private ask<Q extends ChatQuery>(query: Q): Promise<ChatQueryOutcome<Q>> {
    if (this.gone) return Promise.resolve(GONE);
    if (query.ask === 'output' && !this.state.tasks.some((t) => t.id === query.taskId))
      return Promise.resolve({ ok: false, error: 'nothing is known of that any more' });
    return this.request<ChatQueryOutcome<Q>>(
      (id) => this.protocol.ask(id, query),
      ANSWER_MS,
      ({ said }) => {
        const answer = this.protocol.told(query, said);
        if (!answer) return { ok: false, error: `${this.name} answered in a way Dirigent doesn't know` };
        return { ok: true, answer: this.learn(query, answer) };
      },
    );
  }

  /** What an answer says of the state goes there too; the files it names are said from its folder. */
  private learn<Q extends ChatQuery>(query: Q, answer: ChatQueryAnswer<Q>): ChatQueryAnswer<Q> {
    if (query.ask === 'context') {
      const { used, window } = answer as ChatQueryAnswers['context'];
      const { context } = this.state;
      if (context?.used !== used || context.window !== window) this.update({ context: { used, window } });
    }
    if (query.ask === 'usage') this.keepLimits((answer as ChatQueryAnswers['usage']).limits);
    if (query.ask !== 'rewind') return answer;
    const { files, ...rest } = answer as ChatQueryAnswers['rewind'];
    return { ...rest, files: files.map((f) => fromFolder(this.cwd, f)) } as ChatQueryAnswer<Q>;
  }

  private async act(act: ChatAct): Promise<ChatActOutcome> {
    if (this.gone) return GONE;
    const cannot = this.cannot(act);
    if (cannot) return { ok: false, error: cannot };
    const message = act.do === 'take-back' ? act.messageId : null;
    if (message) this.takingBack.add(message);
    const done = await this.request<ChatActOutcome>(
      (id) => this.protocol.act(id, act),
      ACT_MS,
      ({ said }) => {
        const error = this.protocol.undone(act, said);
        if (error !== null) return { ok: false, error };
        if (message) this.tookBack(message);
        const but = this.protocol.left(act, said);
        return { ok: true, ...(but !== null && { but }) };
      },
    );
    // It keeps the message: should it be lost after all, that is said.
    if (message && !done.ok) this.takingBack.delete(message);
    return done;
  }

  /** Why that can't be done, as far as is known here. */
  private cannot(act: ChatAct): string | null {
    switch (act.do) {
      case 'stop-task':
        return this.state.tasks.some((t) => t.id === act.taskId && t.is === 'running') ? null : 'that has ended already';
      case 'take-back':
        return this.sent.some((m) => m.id === act.messageId && m.is === 'waits') ? null : 'too late to take it back: it was read already';
      case 'rewind': {
        // It would write the same files, and it doesn't refuse by itself (measured).
        if (this.turn || this.waiting) return 'it is working: stop it first, then put the files back';
        const goesOn = stillWrites(this.state.tasks);
        return goesOn ? `“${goesOn.name}” still runs in the background: stop it first, then put the files back` : null;
      }
      default:
        return null;
    }
  }

  // ---- Its end ----

  /**
   * End it: its turn interrupted (closing its input in the middle of one takes Claude Code 5 s, an interrupt 20 ms), its
   * input closed, and killed with what it started if it still runs after `END_MS`. A turn about to start is interrupted as
   * it does (`stopNext`), its input closed only then. `'now'`: killed before this returns, for a host that stops itself,
   * also when it was already told to end.
   */
  dispose(when?: 'now'): void {
    if (this.childEnded()) return;
    const first = !this.stopping;
    this.stopping = true;
    if (when === 'now') return this.killed(killTree(this.pty.pid));
    if (!first) return;
    if (this.turn) this.put(this.protocol.interrupt(randomUUID()));
    if (!this.turn && this.waiting) this.stopNext = true;
    else this.stdin.end();
    this.killAfter(END_MS);
  }

  private killAfter(ms: number): void {
    this.killTimer ??= setTimeout(() => {
      // Ours for certain: its exit isn't collected yet, so its pid is nobody else's. Without blocking the other sessions.
      // Caught: it throws where Windows can't start taskkill, and a rejection nobody takes ends the host with every agent.
      if (!this.childEnded())
        void killTreeAsync(this.pty.pid)
          .then((ok) => this.killed(ok))
          .catch(swallow(`stop ${this.name}`));
    }, ms);
  }

  private killed(ok: boolean): void {
    if (!ok) logSwallowed(`stop ${this.name}`, new Error(`its process ${this.pty.pid} couldn't be ended`));
  }

  /** Its process is gone and its output read: the last state to the followers, with what became of each message, then its exit to
   *  the registry. Once. */
  private finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this._exited) return;
    this._exited = true;
    for (const timer of [this.killTimer, this.lastOutputTimer, this.textTimer, this.nextTurnTimer, this.stateTimer]) clearTimeout(timer);
    // Whatever still holds the other ends isn't it.
    this.child.stdout?.destroy();
    this.child.stderr?.destroy();
    const said = stripAnsi(this.stderr).trim();
    debug('ChatProcess exited', { cwd: this.cwd, pid: this.pty.pid, code, signal, stderr: said });
    for (const tell of [...this.replies.values()]) tell(null);
    this.held = [];
    this.settle((m) => !isSettled(m), 'lost');
    const reason = said || (signal ? `${this.name} was ended (${signal})` : `${this.name} ended with exit code ${code}`);
    this.update({
      work: 'ended',
      ...(this.stopping ? {} : { reason }),
      live: null,
      asks: [],
      queued: 0,
      sent: this.sent,
      // What it ran went with it.
      tasks: [...ended(this.state.tasks, () => true, now())],
      doing: null,
      turnSince: null,
      thinkingTokens: null,
    });
    this.onExit?.(code ?? 1);
  }

  // ---- What the registry asks of a terminal ----

  /**
   * The line that says notes are attached (`dirigent send`, a child's report, the PR watch), or `continue` after a restart: a
   * message. No draft of yours is in the way, but a turn can be, that runs or is about to: it takes the notes itself, as it starts
   * or ends, and this line would come after it with nothing attached. A terminal refuses it then too (prompt-gate.ts).
   */
  typeIn(text: string): Promise<TypeOutcome> {
    if (!this.gone && (this.turn || this.waiting)) return Promise.resolve({ typed: false, why: 'dirigent' });
    return Promise.resolve(this.send({ text }).ok ? { typed: true, done: Promise.resolve(true) } : { typed: false, why: 'gone' });
  }

  serialize(): string {
    return '';
  }

  setOutputHandler(): void {
    /* no terminal output */
  }

  write(): void {
    /* no keys: messages go through `chat` */
  }

  input(): void {
    /* no keys */
  }

  resize(): void {
    /* no screen */
  }
}

/** Nothing more becomes of it, by what is known now. */
const isSettled = (m: ChatSentMessage): boolean => m.is === 'done' || m.is === 'lost';

const now = (): string => new Date().toISOString();

type Doing = Extract<ChatEvent, { type: 'doing' }>['doing'];
/** When it tries again, as a time: its follower may hear of it later. */
function doingNow(doing: NonNullable<Doing>): ChatDoing {
  if (doing.is === 'compacting') return doing;
  const { inMs, ...rest } = doing;
  return { ...rest, until: new Date(Date.now() + inMs).toISOString() };
}

/** A file as its folder names it; as it is where it isn't in there. */
function fromFolder(folder: string, file: string): string {
  const inside = path.relative(folder, file);
  return !inside || inside.startsWith('..') || path.isAbsolute(inside) ? file : inside;
}

/** What it can be told, without these commands. */
const withoutCommands = (about: ChatAbout, names: readonly string[]): ChatAbout => ({
  ...about,
  commands: about.commands.filter((c) => !names.includes(c.name)),
});

/** The pictures of a message, all read before any of it is sent; null: one isn't a pasted one of ours, or no picture. */
function readPictures(files: readonly string[]): ChatPicture[] | null {
  const pictures: ChatPicture[] = [];
  for (const file of files) {
    if (!isPastedImageFile(file)) return null;
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      return null;
    }
    const kind = imageExtension(bytes);
    if (!kind) return null;
    pictures.push({ mediaType: MEDIA_TYPES[kind], data: bytes.toString('base64') });
  }
  return pictures;
}

/** Why nothing was started, in words: what can be seen of it now. */
const whyNotStarted = (cmd: string, env: NodeJS.ProcessEnv): string =>
  findOnPath(cmd, env) ? `${cmd} couldn't be started` : `${cmd} not found on PATH`;

/** Config `agentsLowPriority`, read at each start (off when config can't be read). */
function readAgentsLowPriority(): boolean {
  try {
    return loadConfig()?.agentsLowPriority === true;
  } catch {
    return false;
  }
}

/** As pty-session.ts's `lowerPriority`, which can't be had without node-pty: only the registry may load that. */
function lowerPriority(pid: number): void {
  try {
    os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    debug('ChatProcess: agent started below normal priority');
  } catch (err) {
    logSwallowed("lower the agent's priority", err);
  }
}
