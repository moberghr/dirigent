import type { SessionConversation, WorktreeSession } from '../sessions/session-types.js';
import type { AiToolSpec } from '../platform/ai-launcher.js';
import type { WorkConfig } from '../platform/config.js';
import type { StatusEvent } from '../status/status-event.js';
import type { PermissionRequest, QuestionAnswer, SessionQuestion } from '../api-types.js';
import type { UsageAccount } from '../usage/usage.js';
import type { EnvDelta } from '../platform/env-delta.js';
import type { PidTable } from '../platform/pid-names.js';
import type { AccountIdentity } from '../sessions/account-identity.js';
import type { ChatRecord, PictureType } from '../chat/chat-view.js';
import type { ChatConversation } from '../chat/chat-wire.js';
import type {
  ChatAbout,
  ChatAct,
  ChatAnswer,
  ChatAsk,
  ChatDoing,
  ChatLimit,
  ChatQuery,
  ChatQueryAnswer,
  ChatSentState,
  ChatSetting,
  ChatTask,
} from '../chat/chat-live.js';

/**
 * What work needs from a coding agent (Claude Code today; Codex, Copilot CLI
 * or opencode later), so the rest of work asks the agent instead of reading
 * Claude Code's files itself. `launch` every agent has; every other
 * capability is optional, and a feature whose capability an agent lacks says
 * so instead of going quiet.
 */

/**
 * One line of a session's conversation, in work's own terms (not any agent's
 * file format). Every timestamped line of the agent's record becomes at
 * least one: `other` keeps the lines that aren't messages, because work time
 * measures the gaps between all of them.
 */
export interface ConversationEntry {
  /** When it was written (ISO); '' when the agent's line says no time. */
  at: string;
  /** You typed it; the agent wrote it (text may be empty: a line of only its thinking); a tool call it made; a tool's result coming back to it; anything else. */
  role: 'you' | 'agent' | 'tool' | 'tool-result' | 'other';
  /** The text; for a tool call, what it does ("npm test", a file path). */
  text: string;
  /** For a tool call: the tool's name (Bash, Edit, …). */
  tool?: string;
  /** The line's own id, when the agent gives one (the same line read twice counts once). */
  id?: string;
  /** A subagent's line: its own context, not the session's conversation. */
  sidechain?: true;
  /** On an agent message: the size of the request that produced it (prompt incl. cached) and of the reply, in tokens. `cached` is the cache-read part of `prompt`. */
  usage?: { prompt: number; reply: number; cached?: number };
  /** The agent's id for the message this line is part of: several lines (one per content block) repeat one message's usage, so a token count takes it once per id. */
  message?: string;
  /** On an agent message: the model that wrote it. */
  model?: string;
  /** The agent's own bookkeeping (a meta line, a compaction summary): no message of yours or its, and no turn's work. */
  meta?: true;
  /** An `other` line that is still part of a turn's work: a shell command you ran through it and its output, a background task's result. */
  turn?: true;
}

/** A file of an agent's conversations. */
export interface ConversationFile {
  file: string;
  mtimeMs: number;
  size: number;
}

export interface AgentConversation {
  /** Where its conversations about this session are kept: one file per conversation, one JSON value per line. */
  files(session: WorktreeSession): ConversationFile[];
  /** The files whose token usage counts: its conversations and what they handed to subagents (kept apart, not in `files`). Absent: `files`. */
  usageFiles?(session: WorktreeSession): ConversationFile[];
  /** A file's parsed lines (in order) as conversation entries. */
  entries(lines: readonly unknown[]): ConversationEntry[];
  /** Its context window for a model, given how much a request used (some models have a larger one). */
  contextWindow(model: string | undefined, used: number): number;
  /** The newest `last` messages — yours, its, its tool calls — oldest first. */
  read(session: WorktreeSession, opts: { last: number }): ConversationEntry[];
  /** Where to put an archived conversation's files back so the agent resumes it in the session's folder; absent: Restore starts fresh (the archive keeps them). */
  restoreDir?(session: WorktreeSession): string | null;
  /** The newest write to its conversations for work in `cwd` (ms; 0: none): "is it busy in this folder right now?" without a session (a `wd` scope). */
  lastWriteMs?(cwd: string): number;
  /** A background agent its conversation started (one that runs on after the turn that started it ended) is still at it
   *  after `ms` (the turn's end): the session is still at work though its turn ended — and what that agent is, when it says. */
  backgroundWorkSince?(session: WorktreeSession, ms: number, now?: number): BackgroundWork | null;
  /** Background commands (a build, tests, a dev server) its conversation started since `sinceMs` — the agent
   *  process's start — and that haven't ended: stopping the agent would stop them (idle sleep keeps it awake). */
  backgroundCommands?(session: WorktreeSession, sinceMs: number): number;
  /** What those commands are, newest first, each in a line (the session list names what runs while its prompt is free). */
  backgroundCommandNames?(session: WorktreeSession, sinceMs: number): string[];
  /**
   * The pull requests a stretch of its conversation file names as the session's own (made or worked on by it), in
   * file order — Claude Code writes a line for each. `text`: whole lines of a conversation file; a line cut at either
   * end is skipped. Absent: the agent doesn't say, and a session's PRs come from its branches alone.
   */
  prLinks?(text: string): ConversationPrLink[];
}

/** A pull request a conversation says the session made or worked on (`AgentConversation.prLinks`). */
export interface ConversationPrLink {
  url: string;
  number: number;
  /** The host's name for its repo (`owner/name`), as the agent wrote it; '' when it didn't. */
  repo: string;
  /** ISO, when the line says. */
  at?: string;
}

/** A session in Chat: its conversation read for the page (core/chat/), and the agent run without a terminal. */
export interface AgentChat {
  /** The conversation the session's page shows — the one a start in Chat resumes, started in `cwd` (a group's may be kept
   *  for one of its repos) — with its file; null: none yet. */
  conversation(session: WorktreeSession): { id: string; file: string; cwd: string } | null;
  /** What one line of that file (parsed) says; none for a line that says nothing to a reader. */
  records(line: unknown): ChatRecord[];
  /** The id a message of yours on that line was sent with (`ChatSend.id`); undefined for any other line. */
  sentId(line: unknown): string | undefined;
  /** When that line was written (ISO); undefined: it doesn't say. */
  time(line: unknown): string | undefined;
  /**
   * The conversation of a subagent of the one `conversation` finds, by the call that started it (`tool`) or, a workflow's, by
   * its own id (`agent`). Found by listing where they are kept: neither is ever made into a path. Null: none is there (yet).
   */
  subagent(session: WorktreeSession, by: { tool: string } | { agent: string }): { id: string; file: string } | null;
  /** As `records`, for a line of a subagent's file: `you` is what it was asked, by the agent that started it. */
  subagentRecords(line: unknown): ChatRecord[];
  /** The conversations a start in Chat could go on with: those of the session's own folders, on its account. Newest first. */
  conversations(session: WorktreeSession): ChatConversation[];
  /** Whether the installed agent can be run this way, and why not (its version). Asks the binary: awaited, and remembered. */
  available(): Promise<{ ok: boolean; why?: string }>;
  /** The folder is trusted on the session's account. Without a terminal the agent doesn't ask, so an untrusted one isn't started. */
  trusted(session: Pick<WorktreeSession, 'account'> | null, cwd: string): boolean;
  /** The same for the environment it is started with: asked where its process is started, so by the PTY host's own starts too. */
  trustedWith(env: Readonly<NodeJS.ProcessEnv>, cwd: string): boolean;
  /** What its process has in its environment besides. */
  env?: Readonly<Record<string, string>>;
  /** It said how full its plan's limits are: kept as a reading (core/usage/) of the account it runs on, known by its environment. */
  heardLimits?(env: Readonly<NodeJS.ProcessEnv>, limits: readonly ChatLimit[]): void;
  /** What is written to its input and read from its output. */
  protocol: ChatProtocol;
}

/** A picture of a message, read from its file. */
export interface ChatPicture {
  mediaType: PictureType;
  /** base64 */
  data: string;
}

/** An ask as its process holds it: what followers are shown (`ask`), and what only the protocol needs to answer it. */
export interface HeldAsk {
  ask: ChatAsk;
  held: unknown;
}

/** What a line says of something it runs beside its own words: only what it names, put over what is known of it. */
export type ChatTaskNews = Partial<Omit<ChatTask, 'id' | 'is'>> & {
  /** It ended, and how. */
  is?: Exclude<ChatTask['is'], 'running'>;
};

/** What one line of its output says (`ChatProtocol.read`): none, one or several. */
export type ChatEvent =
  /** It answered `hello`: it takes messages, and this is what it can be told. */
  | { type: 'ready'; about: ChatAbout; mode?: string }
  /** A turn starts: one of yours, one it held, one of its own. `terminalCommands`: the commands of its list that need a terminal. */
  | { type: 'turn'; conversation?: string; model?: string; mode?: string; terminalCommands?: string[] }
  /** What became of a message of ours, by the id it was sent with (`ChatSentState`). `lost` of one it had taken: that turn was
   *  cut, and with it is over. */
  | { type: 'sent'; id: string; is: Exclude<ChatSentState, 'waits'> }
  /** The turn ended, however it did. `ms`: how long it took. */
  | { type: 'turn-end'; ms?: number }
  | { type: 'mode'; mode: string }
  /** Its API answers: a message of its own begins, whatever is in it. */
  | { type: 'answers' }
  /** A block of text (or thinking) starts, goes on, is done. Never a subagent's. */
  | { type: 'live'; kind: 'text' | 'thinking' }
  | { type: 'text'; text: string }
  | { type: 'live-end' }
  /** A whole message: it is in the conversation file, or will be within a moment. */
  | { type: 'entry' }
  | { type: 'ask'; ask: HeldAsk }
  /** It no longer waits on this one (the turn was interrupted). */
  | { type: 'ask-gone'; id: string }
  /** Something it runs beside its own words. `starts`: it begins, or begins again; else news of one that began. */
  | { type: 'task'; id: string; starts?: true; news: ChatTaskNews }
  /** All that runs in the background now: one that was in the last such list and isn't in this one has ended. */
  | { type: 'background'; tasks: Array<{ id: string; news: ChatTaskNews }> }
  /** Limits of its plan; one that isn't named is as it was. */
  | { type: 'limits'; limits: ChatLimit[] }
  /** `inMs`: how long until it tries again. */
  | {
      type: 'doing';
      doing: { is: 'compacting' } | (Omit<Extract<ChatDoing, { is: 'retrying' }>, 'until'> & { inMs: number }) | null;
    }
  /** Of the thinking that goes on: how much so far. */
  | { type: 'thinking'; tokens: number }
  /** Its conversation was compacted: its context is another size now. */
  | { type: 'compacted' }
  /** The answer to one of our requests, by its id. `said`: all that came with it, for the protocol alone to read (`told`, `did`,
   *  `holds`): it can hold an account, folders and tokens. */
  | { type: 'reply'; id: string; error?: string; model?: string; mode?: string; said?: unknown }
  /** It asks something we don't know: `answer` is the line to write back, so it never waits on us; `why` is for the log. */
  | { type: 'unknown'; answer: unknown; why: string };

/**
 * The lines between the PTY host and an agent without a terminal: one JSON value each way per line. Pure: the process and
 * what it holds are core/pty/chat-process.ts's. Every function gives the value to write; none writes.
 */
export interface ChatProtocol {
  /** Its arguments after the tool's own and what it resumes: nothing of a message, ever. */
  args: readonly string[];
  /** The first line: it answers with a `ready`. */
  hello(id: string): unknown;
  message(m: { text: string; id?: string; pictures: readonly ChatPicture[] }): unknown;
  /** The answer to an ask; null: it doesn't fit (a pick that isn't an option, `always` with nothing suggested, answers for a prompt). */
  answer(ask: HeldAsk, answer: ChatAnswer): unknown;
  interrupt(id: string): unknown;
  /** Null: never sent (a mode that skips permission checks, an effort there isn't). */
  set(id: string, setting: ChatSetting): unknown;
  ask(id: string, query: ChatQuery): unknown;
  /** The answer to `ask`, from its reply's `said`: only what `ChatQueryAnswers` names. Null: not a shape it knows. */
  told<Q extends ChatQuery>(query: Q, said: unknown): ChatQueryAnswer<Q> | null;
  act(id: string, act: ChatAct): unknown;
  /** Why it didn't do what `act` asked, in words, from its reply's `said`; null: it did. */
  undone(act: ChatAct, said: unknown): string | null;
  /** What it left though it did the rest, in words; null: nothing. */
  left(act: ChatAct, said: unknown): string | null;
  /** Asks what it is set to; `read` takes that from the reply's `said`. Its answer to an effort doesn't say whether it took it. */
  holds: { ask(id: string): unknown; read(said: unknown): { effort: string | null; model?: string } | null };
  /** What a parsed line says. Never throws: a shape it doesn't know says nothing. */
  read(line: unknown): ChatEvent[];
}

/** Whose conversations a resume check looks in: a session's (its account), or the environment the agent will start with (`env` wins). */
export interface ResumeVia {
  session?: Pick<WorktreeSession, 'account' | 'conversation'> | null;
  env?: Readonly<Record<string, string | undefined>>;
  /** The conversation the session is in, for a caller that has its environment and not its record (the PTY host); else `session`'s. */
  conversation?: SessionConversation | null;
  /** It is started in Chat, which resumes by id only. Absent: in the Terminal. */
  forChat?: boolean;
}

/** What a start picks up, as the launcher takes it (`AiLaunchOpts`): nothing, what the agent's resume flag finds, or (`resumeId`) one conversation by its id. */
export interface ResumeChoice {
  resume: boolean;
  resumeId?: string;
}

/**
 * What `AgentLaunch.sessionTool` is told. `write: false`: name what an installed Dirigent wrote, write nothing (the dev
 * server). `env`: the environment the agent will really run with (the PTY host's, a terminal's with the session's
 * account applied) — an agent whose setup depends on its config folder reads it there (Claude's `CLAUDE_CONFIG_DIR`);
 * absent: this process's.
 */
export interface SessionToolOptions {
  write?: boolean;
  env?: Record<string, string | undefined>;
}

/** Starting it: every agent has this. */
export interface AgentLaunch {
  /** Its binary and flags: config `aiCommand` / `aiCommandFlags` when they name this agent, else its defaults. */
  tool(config: Pick<WorkConfig, 'aiCommand' | 'aiCommandFlags'> | null): AiToolSpec;
  /**
   * Its resume flag finds a conversation in this folder. Passing it where there is none errors out (Claude Code: "No conversation found to continue"), so every launch path asks.
   * `via` says whose conversations: the session (its account's folder) or the environment it will run with (what the PTY host restores from).
   */
  canResume(cwd: string, via?: ResumeVia): boolean;
  /** What a start in this folder picks up, for an agent that can resume one conversation by its id. Absent: `canResume` says, and
   *  its resume flag picks. Asked through `resumeFor` (agents/index.ts), by every start. */
  conversationToResume?(cwd: string, via?: ResumeVia): ResumeChoice;
  /** Where to start a session to pick up its conversation (a group may have worked in its root or a repo), whether there is
   *  one, and its id when it is resumed by that. */
  resumeLaunch(session: WorktreeSession): { launchPath: string; hasConversation: boolean; resumeId?: string };
  /** The environment to start it with: what a parent session of this agent set (it would think it runs inside one) taken out. */
  cleanEnv(env: Record<string, string | undefined>): Record<string, string | undefined>;
  /** What this agent needs set to draw its best in our terminal, unless the environment sets it itself. Absent: nothing. */
  terminalDefaults?: Readonly<Record<string, string>>;
  /**
   * What the agent's environment must differ by for this session (Claude: its account's `CLAUDE_CONFIG_DIR`), applied
   * OVER whatever environment it would inherit — a name set to a value, or `null` to take it out. `null` session: work's
   * own runs (the assistant, one-shot summaries), on the configured default. Absent: nothing to change.
   */
  env?(session: Pick<WorktreeSession, 'account'> | null): EnvDelta;
  /**
   * The tool as work starts it for a session, its hooks (session-hooks.ts) given to this process alone — never written
   * into the user's settings, where every other agent run on the machine would fire them (Claude: `--settings` with
   * work's own file, claude/session-settings.ts). Applied at every spawn, restore and restart, so a stored tool from
   * before gets it too. Absent: started as `tool` says (no hooks).
   */
  sessionTool?(tool: AiToolSpec, o?: SessionToolOptions): AiToolSpec;
  /**
   * A running process of it, by its command line, was started with `sessionTool`'s hooks. One that wasn't — started
   * before this build, by an older work — still needs the hooks older builds put in its own settings (`AgentEvents.bridge`).
   */
  startedWithSessionHooks?(commandLine: string): boolean;
  /**
   * Learn ahead of time what `sessionTool` must decide at once (Claude: its version, which says whether it takes
   * `--plugin-dir`). For a process that starts many agents (the PTY host, dirigent web); never throws.
   */
  warm?(): Promise<void>;
  /**
   * Before Dirigent starts a session's agent in `cwd` (a folder work made or you added): tell the agent that folder is
   * trusted, so it doesn't stop at its own "do you trust this folder?" (Claude: claude/folder-trust.ts). Absent: nothing.
   */
  trustFolder?(session: Pick<WorktreeSession, 'account'> | null, cwd: string): void;
  /**
   * The tool with more folders it may read and write as its own (Claude: `--add-dir` each): a child session gets its
   * coordinator's scratch folders, where the task files and what they share are (session-children.ts). Absent: none.
   */
  withFolders?(tool: AiToolSpec, folders: readonly string[]): AiToolSpec;
}

/** Whether a keystroke may answer a permission request now (the dialog on its screen is that request's), and if not, why. */
export type DialogCheck = { ok: true } | { ok: false; reason: 'no-dialog' | 'other-request' | 'not-default' | 'draft' };

/** Its question menu on screen: may it be answered by keystroke now. */
export type MenuCheck = { ok: true } | { ok: false; reason: 'no-menu' | 'other-menu' | 'multi-select' | 'draft' };

/** A step of the agent's question about a conversation another login started (`AgentInput.ownerQuestion`). */
export interface OwnerQuestionScreen {
  /** 'choose': exit, change login or carry it over; 'confirm': the carry-over's own "are you sure". */
  step: 'choose' | 'confirm';
  /** The login it would carry the conversation over to, as the screen names it ("ana@example.com (Acme)"). */
  login: string;
  /** The one key toward carrying it over: a cursor move, or Enter when the cursor is on that option. */
  key: string;
  /** `key` confirms the option under the cursor (Enter), rather than moving the cursor. */
  submits: boolean;
}

/**
 * A terminal's visible screen for an agent to read its prompt from: each row as drawn, and as drawn without its dim
 * cells (blanked, same columns) — the placeholder and suggestions an agent draws dim in an empty prompt are not a draft.
 * `cursor`: where it is (rows from the top), null when hidden or not known.
 */
export interface PromptScreen {
  rows: string[];
  bright: string[];
  cursor: { x: number; y: number } | null;
}

/** What is in its prompt: nothing (Dirigent may type), something of yours, or it can't tell (no prompt on screen it knows). */
export type PromptState = 'empty' | 'draft' | null;

/** Typing into its terminal. */
export interface AgentInput {
  /**
   * Its prompt, read from its screen (`PromptScreen`): Dirigent types into it by itself only when this says `empty`
   * (core/pty/prompt-gate.ts). Absent: the PTY host follows your keys instead (`DraftRecord`).
   */
  promptState?(screen: PromptScreen): PromptState;
  /** Type `text` into its prompt and submit it (`write`: the PTY; `wait`: a pause, for tests). */
  submit(write: (data: string) => Promise<boolean>, text: string, wait?: (ms: number) => Promise<void>): Promise<boolean>;
  /**
   * A question it is stopped at before its first turn, read from its terminal's screen ("do you trust this
   * folder?"): what it asks in a line, or null. Absent: it has none work knows. Never answered by work.
   */
  startupQuestion?(screen: string): string | null;
  /**
   * Its question when a conversation another login started is resumed on this one (Claude Code: "This session belongs
   * to another account"), read from its screen: the step shown and the one key that goes toward carrying the
   * conversation over to this login. Answered by work only right after a switch you asked for (account-switch-owner.ts).
   * Absent: it has none work knows.
   */
  ownerQuestion?(screen: string): OwnerQuestionScreen | null;
  /** Its permission dialog on a terminal screen; absent: work can't answer its prompts by keystroke. */
  permissionDialog?: {
    check(screen: string, req: PermissionRequest): DialogCheck;
    keys: { allow: string; deny: string };
  };
  /** Its question menu (Claude's AskUserQuestion) on a terminal screen; absent: its questions are answered in its terminal. */
  questionMenu?: {
    check(screen: string, questions: SessionQuestion[]): MenuCheck;
    /** The keys for these answers, one step each (typed with a pause between). */
    keys(questions: SessionQuestion[], answers: QuestionAnswer[]): string[];
  };
}

/**
 * A text-only, one-shot run of the agent, for work's own summaries (checkpoint
 * names, catch-up, archive summaries, the Jira watch's choice, a group's
 * instructions file): the prompt on stdin, the answer on stdout. The prompt
 * carries text work doesn't control (diffs, transcripts, issues), so: no
 * tools, none of the user's MCP servers, a neutral folder, and the env tagged
 * so the agent's own hooks don't fire into work (internal-claude.ts).
 */
export interface AgentOneShot {
  /** How to start one; `small`: a few words are wanted (a smaller, cheaper model). */
  command(opts: { small?: boolean }): { cmd: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv };
  /**
   * Optional: a one-shot run that may READ a folder — a pull request's temporary checkout, for the Reviews AI step
   * (review-tree.ts). Read-only file tools only, confined to `cwd`; nothing that runs a command, writes, or reaches
   * the network; none of the folder's own settings, hooks or MCP servers (they are the PR author's), but its
   * instructions file (the repo's conventions); the env tagged internal like `command`. Absent: the agent has no
   * such mode, and callers use the text-only `command` with the diff alone.
   */
  readOnly?: AgentReadOnly;
}

/** The agent's read-only one-shot in a folder (`AgentOneShot.readOnly`), and what only the agent knows about it. */
export interface AgentReadOnly {
  command(opts: { small?: boolean; cwd: string; deny?: string[] }): { cmd: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv };
  /**
   * A file of the folder (its path relative to it, `/` or `\`) the agent would read as its own settings — hooks, env,
   * permissions, tool servers: deleted from the copy before the run (the folder is someone else's). Whatever case it's
   * written in: a case-blind file system opens `.Claude/settings.json` as the settings file.
   */
  isSettingsFile(relPath: string): boolean;
  /** What the run's prompt says of the folder in the agent's own words: its tools, and which of its files it was given. */
  promptLines: string[];
  /**
   * The same for a run in YOUR folder (a session's own changes, core/review/local-review-tree.ts): nothing is
   * deleted there. Absent: the agent's read-only run is for a temporary checkout only.
   */
  localLines?: string[];
  /**
   * The files the repos' own settings forbid reading, as rules for `command`'s `deny` (the run loads none of the
   * folder's settings, so they wouldn't hold otherwise). `sub`: the repo's folder under where the run starts.
   */
  denyRules?(repos: ReadonlyArray<{ dir: string; sub: string | null }>): string[];
  /**
   * Whether the installed agent can run it as it was measured (Claude: its version, at least the one its flags were
   * measured on). Not ok: no checkout run, and `why` says so. Absent: always.
   */
  available?(): Promise<{ ok: boolean; why?: string }>;
}

/** One running agent process, as its adapter reads it (Claude: ~/.claude/sessions/<pid>.json). */
export interface LiveAgent {
  pid: number;
  /** Its conversation's id (two on one conversation would both write to it). */
  conversationId: string;
  cwd: string;
  busy: boolean;
  /** What the agent says it is doing: mid-turn, at its prompt, or waiting on you (a permission, a dialog). */
  state: 'busy' | 'idle' | 'waiting' | 'shell' | null;
  /** When that last changed (ms). */
  stateAt: number | null;
  /** While waiting: what for ("input needed", "dialog open"). */
  waitingFor: string | null;
  startedAt: number | null;
}

/** Which of its processes run now, wherever they were started (a terminal of yours included). */
export interface AgentLive {
  /** `table`: a process table the caller already has (pid → executable). */
  running(table?: PidTable): LiveAgent[];
  /**
   * A command line that is one of its own tool shells (what runs a command it was asked to run, background ones
   * included): what that command is, in a line. Null: something else (an MCP server, a helper). Absent: none known.
   */
  toolShell?(command: string): string | null;
}

/** A point in an agent's turn work hooks into: a prompt arrives, the turn ends, the agent notifies (a permission prompt, idle). */
export type TurnEdge = 'turn-start' | 'turn-end' | 'notify';

/** One of work's hooks in a folder's own settings (the Ctrl+K assistant's): the command an agent runs at a turn edge, under an owner. */
export interface WorkHook {
  owner: string;
  edge: TurnEdge;
  command: string;
  timeoutSec?: number;
}

/**
 * How work hears an agent's turns: hooks the agent runs at each edge (given to the processes work starts,
 * `AgentLaunch.sessionTool`), and what it sends them.
 */
export interface AgentEvents {
  /**
   * Take hooks of these owners out of the agent's own settings (every account's): work once installed them there, and
   * every agent run on the machine fired them (session-hooks.ts `RETIRED_HOOK_OWNERS`). Settings already without them
   * aren't written.
   */
  removeInstalled(hooks: ReadonlyArray<{ owner: string; edge: TurnEdge }>): Promise<void>;
  /**
   * While agents started before the update still run (they have no `sessionTool` hooks of their own, and the agent
   * reads its settings live), put work's hooks in its own settings — the very commands `sessionTool` gives, so an agent
   * that has both runs each once — under owners `removeInstalled` takes out once those agents are gone.
   */
  bridge(): Promise<void>;
  /** What a hook was sent (its stdin, parsed): the folder it fired in, the status event it means, and the id of the
   *  conversation it fired in (absent: it doesn't say). */
  read(edge: TurnEdge, payload: unknown): { cwd?: string; status: StatusEvent | null; conversation?: string };
  /** That conversation is this session's own: kept for a folder its agent is started in. The folder a hook fired in doesn't
   *  say so, since an agent's `cd` goes into other sessions' folders too. Absent: the agent can't tell, and it is taken as its own. */
  ownConversation?(payload: unknown, session: Pick<WorktreeSession, 'paths' | 'isGroup'>): boolean;
  /** The hook output that hands `text` (pending notes) to the agent: at a turn's start as more context, at its end as "go on with this". */
  handOver(edge: 'turn-start' | 'turn-end', text: string): string;
  /**
   * Its question menu, told by its hook as the menu is about to open (Claude: PreToolUse on AskUserQuestion) and
   * once it was answered (PostToolUse); absent: found only when its "idle at its prompt" notification comes.
   */
  question?: {
    /** What the menu asks (the hook's payload); null: not one work can read. */
    read(payload: unknown): SessionQuestion[] | null;
    /** The hook output that keeps the menu from opening, `reason` going to the agent instead. */
    refuse(reason: string): string;
  };
  /**
   * Its file-writing tool calls, told by its hook before each runs (Claude: PreToolUse on Edit, Write, NotebookEdit),
   * so work's plan gate (`core/plan/plan-gate.ts`) can hold them until the session's plan is approved; absent: its
   * edits aren't held.
   */
  editGate?: {
    /** The file the call would write (the hook's payload), as the tool gave it; null: none work can read. */
    read(payload: unknown): { filePath: string | null };
    /** The hook output (stdout) that cancels the call, `reason` going to the agent instead. */
    refuse(reason: string): string;
  };
}

/** A command the agent may run without asking: exactly this, or (`prefix`) this and anything after it. */
export interface AllowRule {
  command: string;
  prefix?: boolean;
}

/** Setting up a folder work runs the agent in (the Ctrl+K assistant's, ~/.work/assistant). */
export interface AgentWorkspace {
  /** Write the agent's own settings for `dir`: what it may run without asking, and work's hooks there. Never the user's own local settings. Returns the files it wrote (relative to `dir`), so another agent's can be removed later. */
  write(dir: string, o: { allow: AllowRule[]; hooks: WorkHook[] }): string[];
}

/** What one of the agent's config folders still has for every run of it, not only Dirigent's sessions. */
export interface UserWideSetup {
  /** The account's name (or the folder, for one that is no account). */
  name: string;
  dir: string;
  /** Dirigent's own plugin installed there, by each name it has (builds before its sessions carried it); none: []. */
  ownPlugins: string[];
  /** The configured plugins turned on there, as the agent names them. */
  enabled: string[];
}

/** Giving the agent Dirigent's skills (how to use `dirigent` and `dg -c`) and the plugins shipped with it. */
export interface AgentSkills {
  /** Install what the agent needs installed (Claude: the configured plugins, on in Dirigent's sessions only; its own skills come with each session). `skillsDir`: the shipped SKILL.md folders (null: not found — one that needs the files says so). Its outcome in a line; never throws for a missing agent. */
  install(o: { skillsDir: string | null }): Promise<{ ok: boolean; message: string }>;
  /** The folders that still have something user-wide (absent: it has no such thing). */
  userWide?(): UserWideSetup[];
  /** Make one such folder session-only: the configured plugins turned off there, and with `ownPlugin` Dirigent's own uninstalled. */
  makeSessionOnly?(setup: UserWideSetup, o: { ownPlugin: boolean }): { ok: boolean; message: string };
}

/** Its plan limits (5-hour, weekly), as the last readings work recorded per account. */
export interface AgentUsageSource {
  read(): UsageAccount[];
  /**
   * Work web's start: put in place (or, `enabled: false`, take away) what records the readings (Claude: its status line).
   * A lean server passes `lean` and expects nothing changed. Loaded lazily: the hook processes import the adapter too.
   */
  setup?(o: { enabled: boolean; lean: boolean }): Promise<string>;
  /** `dirigent usage --restore`: give the agent's own setting back now. */
  restore?(): Promise<{ ok: boolean; message: string }>;
  /**
   * Ask the agent for what its readings can't carry (Claude: a model's own weekly window, as Fable's, `usage-ask.ts`)
   * and record it; throttled by the agent, so it may be called on every request. Never throws.
   */
  refresh?(): Promise<void>;
  /**
   * Whether the user has a status line of their own for this agent (Claude: one in any account's settings that isn't
   * work's). The dashboard asks about work's own line only when they don't: theirs stays theirs.
   */
  ownStatusLine?(): boolean;
}

/** One of an agent's accounts (Claude: a config folder with its own login). */
export interface AccountInfo {
  name: string;
  /** Where its login, settings and conversations live. */
  dir: string;
  /** The one new sessions use. */
  isDefault: boolean;
  /** Logged in; null: can't tell (macOS keeps Claude's credentials in the keychain). */
  loggedIn: boolean | null;
  /** Who it is logged in as, when the agent's own files say (shown, never a login check); absent: not known. */
  identity?: AccountIdentity;
}

/** The sessions on an account, as "target · branch": the live ones, and the archived ones (whose Restore would need it). */
export interface AccountUsers {
  live: string[];
  archived: string[];
}

/**
 * A refusal of an account change the user can act on (an unknown name, a folder that can't be one, sessions still on it).
 * `sessions` names the sessions that stopped a removal; `kind` says whether they are live ones (always a refusal) or
 * archived ones (a refusal unless forced).
 */
export class AccountAdminError extends Error {
  constructor(
    message: string,
    readonly sessions: string[] = [],
    readonly kind?: 'live' | 'archived',
  ) {
    super(message);
  }
}

/** One thing a copy of an account's setup to another does (`AgentAccountAdmin.setupPlan`). */
export interface AccountSetupItem {
  /** What kind of thing it is, in the agent's own words (Claude: file, folder, settings, mcp, marketplace, plugin). */
  kind: string;
  name: string;
  does: 'adds' | 'replaces' | 'merges into';
  /** Something to know of it (a sign-in it needs on the other account, where it comes from). */
  note?: string;
}

export interface AccountSetupResult extends AccountSetupItem {
  ok: boolean;
  error?: string;
}

/** Adding, choosing and forgetting an agent's accounts (`dirigent account`). Never deletes an account's folder: its login and conversations are the user's. */
export interface AgentAccountAdmin {
  /** Record a new account (its folder: `dir`, else the agent's default place for it), made when missing. Returns the folder. */
  add(name: string, dir?: string): Promise<string>;
  /** New sessions use this account. */
  setDefault(name: string): Promise<void>;
  /**
   * Forget an account (its folder stays). `usedBy` is asked under the config's lock, right before the write: live
   * sessions on it are always a refusal, archived ones too (their Restore would start on another account) — a caller
   * that was told to go ahead anyway passes none.
   */
  remove(name: string, usedBy: () => AccountUsers): Promise<void>;
  /** Start the agent's own CLI in this terminal on the account, so the user logs in (blocks until it exits). */
  login(name: string): void;
  /**
   * The same CLI as `login` starts, for a terminal work starts itself (the dashboard's login terminal, in the PTY host):
   * its command and how its environment differs for the account. In the agent's own permission mode, as every start.
   * Throws an AccountAdminError for an unknown account.
   */
  loginLaunch(name: string): { tool: AiToolSpec; agentEnv: EnvDelta };
  /** Give the account work's skills (the install at setup reaches only the accounts there were then). */
  installSkills(name: string): { ok: boolean; message: string };
  /**
   * What copying `from`'s setup to `to` would do (its instructions, agents, commands, settings, tool servers,
   * plugins — never a login, a token or a conversation): a read. Empty: `to` is set up the same already. Throws an
   * AccountAdminError for an unknown account, or one copied to itself. Absent: the agent has no setup to copy.
   */
  setupPlan?(from: string, to: string): AccountSetupItem[];
  /** Do it, each thing reported; one that fails is said and the rest still go. Nothing on `to` is deleted. */
  copySetup?(from: string, to: string): Promise<AccountSetupResult[]>;
}

/** Running a session on one of several logins of the agent, and moving it from one to another. */
export interface AgentAccounts {
  list(): AccountInfo[];
  /** The account new sessions use. */
  defaultName(): string;
  /** An account of that name exists. */
  has(name: string): boolean;
  /** The name of the account a session runs on. */
  current(session: Pick<WorktreeSession, 'account'>): string;
  /**
   * Move the session's conversations (whatever the agent keeps per folder it runs in) from its account to `to`, merging;
   * puts back what it moved and throws when it fails. It records nothing and starts nothing: the caller stops the agent
   * first, records the account, and starts it again.
   */
  switchFiles(session: WorktreeSession, to: string): Promise<{ moved: string[] }>;
  /** The folders whose conversations a switch moves (where its agent runs for the session): another agent running in one
   *  of them would have its files moved from under it, so the switch is refused while one does. */
  folders(session: Pick<WorktreeSession, 'paths' | 'isGroup'>): string[];
  /** Managing the accounts themselves; absent: they are set up some other way. */
  admin?: AgentAccountAdmin;
}

export interface AgentAdapter {
  /** The agent's binary name (`claude`, `codex`, …). */
  id: string;
  /** How work names it to you ("Claude Code"). */
  name: string;
  launch: AgentLaunch;
  /** Reading its conversations; absent: work can't for this agent. */
  conversation?: AgentConversation;
  /** Its conversation as the Chat page shows it; absent: its sessions are in the Terminal only. */
  chat?: AgentChat;
  /** Hearing its turns through hooks; absent: no hook status (the PTY host's output stands in). */
  events?: AgentEvents;
  /** Its running processes; absent: work sees only the ones the PTY host runs. */
  live?: AgentLive;
  /** Typing into its terminal (every agent: at least text, a pause, Enter). */
  input: AgentInput;
  /** Text-only one-shot runs for work's summaries; absent: work writes none with this agent. */
  oneShot?: AgentOneShot;
  /** The project instructions file it reads (CLAUDE.md; Codex, Copilot and opencode read AGENTS.md): a group's combined one is written under this name. */
  instructionsFile: string;
  /** The line in an instructions file that makes it read another (Claude's `@api/CLAUDE.md`), for a
   *  session folder's file (session-instructions.ts); absent: it can't import, and a group's combined file is copied instead. */
  instructionsImport?(relPath: string): string;
  /** Folders whose changes mean it did something (its conversations, its process state): dirigent web watches them to refresh the dashboard at once. */
  activityRoots?(): string[];
  /** The folders where it writes a session's scratch files (an artifact's HTML before it is published): the pane beside
   *  the terminal may show a file in one of these, as well as the session's own files; absent: only those. */
  tempFolders?(session: Pick<WorktreeSession, 'paths' | 'isGroup'>): string[];
  /** Installing Dirigent's skills for it (skills.ts); absent: it isn't told about `dirigent`'s commands. */
  skills?: AgentSkills;
  /** Its settings in a folder work runs it in (the Ctrl+K assistant); absent: only the instructions file is written, and it asks before every command. */
  workspace?: AgentWorkspace;
  /** Its usage limits; absent: the meter has nothing for this agent. */
  usage?: AgentUsageSource;
  /** Several logins to run sessions on, and moving a session between them; absent: one login. */
  accounts?: AgentAccounts;
  /** Keeping the installed tool up to date (dirigent web, hourly; setting `claudeCode.autoUpdate`); absent: left as installed. */
  selfUpdate?: AgentSelfUpdate;
}

/** Look for a newer version of the tool and install it the way it was installed. */
export interface AgentSelfUpdate {
  /** Whether the user turned it off (its setting). */
  enabled(config: unknown): boolean;
  /** Look, and update when there is a newer one: one line for Activity, and whether it failed / installed a new one. */
  run(): Promise<{ text: string; failed: boolean; updated: boolean }>;
}

/** A background agent at work after its turn ended: what it is, in its own words (its description), when it says. */
export interface BackgroundWork {
  what: string | null;
}
