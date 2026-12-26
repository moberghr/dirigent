# PTY host: sleep, stops and restarts

Part of `pty-host.md`.

## Idle Claudes sleep

**Idle Claudes sleep** (`core/pty/idle-sleep.ts`, a 5-minute sweep in full-mode `dirigent web`): a host PTY with **no client attached** (`PtyInfo.clients`), that has **printed nothing** for `sleepIdleAfterMinutes` (config, default 10, at least 5; 0 = never; `PtyInfo.lastOutputAt` — an idle Claude prints nothing, a working one redraws its spinner), and isn't the assistant, is stopped (`disposePty`) —
only when it is truly idle (`stillAtWork`, `sleepPlan`; the I/O in `core/pty/sleep-checks.ts`): the status the dashboard shows isn't working or waiting on you, Claude Code's own state for the process isn't busy (a background agent) or waiting, no background command its conversation started since the process began is still running (`backgroundCommands`, Claude's `openBackgroundCommands`: a `run_in_background` call with no `<task-notification>` — read from any line, queued or delivered — nor `TaskStop`), and nothing runs from its folders (`runningFromNames`: a dev server, a watcher);
a check that can't tell keeps it awake, and the Activity panel says why each one stayed.

Stopping a Claude stops what it started (below, **What an agent started ends with it**). It stops holding memory, and opening the session resumes the conversation: the stop is recorded (`markAgentStopped` → `SessionStatus.stoppedAt`, also by `dirigent stop`), so the Terminal tab's "running in another terminal" check (`claudeElsewhere`, `lastStop`) ignores the turn that ended just before — what held the minimum at 30 minutes.

The dashboard's terminal deck (`TerminalDeck`) keeps up to 5 terminals connected for instant switching, but one hidden for `DECK_HIDDEN_MS` (10 min) lets go (`pruneDeck`), so its Claude counts as unattended and can sleep — with the app open all day, the five most recent Claudes otherwise never slept. `clients`/`lastOutputAt` are additive: a host from before reports neither, and then nothing sleeps.

## work keeps Claude Code up to date

**work keeps Claude Code up to date** (`core/agents/claude/tool-update.ts`; setting `claudeCode.autoUpdate`, on by default; asked for: "Update available! Run: brew upgrade claude-code — i don't want to run it, work should keep it up to date"): every hour (first a minute after start; the installed dirigent web only, not `--dev` or lean) dirigent web asks npm's `latest` tag for the newest Claude Code (`latestClaudeVersion`, anonymous), compares `claude --version`, and when older runs the update the way it was installed —
from the file `claude` really runs (`claudeInstallOf`): a Homebrew cask (`<prefix>/bin/brew upgrade --cask claude-code`), a formula (`brew upgrade claude-code`), Claude's own installer (`claude update`), a global npm install (`<prefix>/bin/npm install -g @anthropic-ai/claude-code@latest`); anything else is said and left.

"Updated" only when `--version` really changed after it; a cask that doesn't have npm's version yet is "not yet", and that version is tried again only after `RETRY_SAME_MS` (12 h; `meta` `claude:update-tried`). Each look is an Activity run (kind `updates`).
Then, after an update by work or by anything else, the outdated agents move onto it on their own (`autoRestartIds`): working or waiting ones when their turn ends (the restarter's queue), idle ones only once their terminal has been quiet `AUTO_RESTART_QUIET_MS` (5 min) — one that printed lately may have your half-typed prompt in it, which a restart loses; it is left for the next look.

## Restarting agents

**Restarting agents** (`core/pty/agent-restart.ts`; `agent-restart-routes.ts`, `dirigent restart`): a Claude keeps the binary it started with, so after Claude Code updates itself the running ones are on the old version. One whose process started before its tool's file was installed (`installedAt`: the file its command runs on PATH, `findOnPath`, through links; the newest of mtime and ctime, since npm unpacks with an old mtime) is outdated (`outdatedPtys`; a host from before `tool`, or a tool not on PATH: never).

`GET /api/agents` lists them; the dashboard says so in the version menu (a dot on it) and a card in the update card's corner (`AgentsRestartCard`; Later per install time), both naming the sessions (`outdatedNames`: as the rail names them, the waiting ones last and marked "after its turn";
a name opens its session), and `POST /api/agents/restart` (`{outdated}` / `{ids}` / `{all}`) restarts them: idle ones at once, one working or waiting on you when its turn ends (`createRestarter`: `turnEnded` from the status hook, after `TURN_END_GRACE_MS` — the Stop's own hooks run as its children —, and every `QUEUE_RECHECK_MS` while anything waits;
busy = Claude Code's own state for the process (busy / waiting: a permission dialog prints nothing; the assistant has no hook status), `shownState`, or a terminal that printed in the last 10 s; one restart per session at a time, shared (the route counts one mid-restart as running); one Activity run per request, kind `agents`, and a schedule while anything waits; wording in `restart-view.ts`; the dev server lists but restarts nothing).

An old process that won't stop within 3 s ends the session as a stop does, never a second agent beside it. It runs with the environment the session started with (`Entry.env`, the host's memory only; never in the restore list). Install time (`installTime`): the later of the file's mtime and creation, npm's fixed 1985 date counting as neither (its change time then), never the change time alone (a chmod).

A restart is the host's `POST /ptys/:id/restart` (`registry.restart`): the process stopped and started again in place with `--continue`, the attached terminals kept (not told the old one ended), so a Terminal tab or `dirigent attach` carries on, and so do the output stream and its tail (terminal-rendering-resize-and-reattach.md, "Reattach where you left off"). Additive, no protocol bump: an older host answers 404 and the pool stops and starts it instead (`restartPty`).

## Halt and resume

**Halt and resume** (`registry.halt` / `resume`; `POST /ptys/:id/halt` | `/resume`, additive, an older host answers 404): halt stops the agent but keeps the session — its entry, restore record and attached terminals (not told it ended) — so something can change under it before it starts again; resume starts it in place with `--continue` and an optional `agentEnv` (`EnvDelta`), so the terminals carry on.

A halted session is resumed by itself after `HALT_RESUME_MS` (5 min: a move of a big folder across volumes takes a while; said at warn) on its pre-halt spec should nobody ask, and a host restart restores it as any session (on its old spec too).

A switch of Claude account is the user: halt → move the conversation folders → record the account → resume on its environment; when the resume finds it no longer halted (started again meanwhile, by the timer or a restore), the switch restarts it in place on the new environment (`client.restart(id, {agentEnv})`; not running: started fresh; an older host: stopped and started) and says so in its outcome (`RESTARTED_AFTER_AUTO_RESUME`; agents-account-switch.md).

## Never asleep with nothing to resume

**Never asleep with nothing to resume** (reported: a session started with a prompt on a second account stopped at Claude Code's "do you trust this folder?", was put to sleep five minutes later, and came back empty — the prompt gone and nothing said): idle sleep's promise is that opening the session brings its Claude back with its conversation, so a Claude whose session has no conversation yet stays awake (`SleepChecks.resumable` → the agent's `resumeLaunch(session).hasConversation`; `stillAtWork` answers `NOT_RESUMABLE`, which the Activity note shows).

It never had a turn: it sits at a first-run question, or still holds the prompt it was started with. It costs a Claude's memory until you look at it; losing a prompt silently costs more. The Ctrl+K assistant is started afresh by design and sleeps by the other rules.

## What an agent started ends with it

**What an agent started ends with it** (reported: four `dotnet run` a Claude had started kept running for days after it was gone — on macOS and Linux stopping a process kills that one, and its children go to launchd / init, where nothing says whose they were): before the host stops an agent — `kill` (stop, archive, worktree removal, idle sleep) and `haltEntry` (restart, account switch) —
it lists everything under the agent's process (`LeftoverWork.under`: `startedUnder` over `listProcessUsage`, `core/platform/process-tree.ts`), listening for the agent's exit first so one that exits meanwhile is still seen to; once the agent is gone it stops those still running (`stopLeftovers`: only a process that is still the same — same start time, else the same command line, §1.6 — deepest first, `killTreeAsync`), said in the host's log.

- § The host never stops itself or what it runs: when an agent started the host (`dirigent pty-host --restart` in its terminal), the host, what is between them and the host's own processes (the other sessions) stay (`startedUnder`). Only with the real spawner: a test's fake pid may be a real process (`RegistryDeps.leftovers`, default null with an injected spawner). Not covered: an agent that exits by itself (`/exit`) — its children are already gone from under it when the host hears.

## A restart carries on the turns it cut off

**A restart carries on the turns it cut off** (reported: "just restarted terminal host after update, do all sessions continue work automatically?" — five sessions sat idle, one having lost the permission question it waited on): `stopHost` (every stop: `dirigent pty-host --restart` / `--stop`, the dashboard's Restart it, an update), before it kills a live host, records which of the host's sessions have an agent mid-turn or waiting on you (`noteInterrupted`: the agents' own states first —
none busy, nothing more is asked —, then the host's own terminals, `GET /ptys`, their session ids and pids, `interruptedBy`; within 3 s, or nothing: a forced stop's host is hung) in `meta` `pty:interrupted` with the time, merged with any an earlier stop recorded that weren't dealt with yet (`recordInterrupted`).

A kill that fails takes its own out again (`unrecordInterrupted`). The new host, right after `restore()`, reads the record (`pendingInterrupted`, not taken) and, for each session, waits up to `CARRY_ON_READY_MS` (3 min) for its agent to say it is at its prompt — the account switch's `continueWhenReady` — then types `continue` with the agent's own `submit` (`carryOn`); a terminal not restored, or ended meanwhile, isn't waited for; each one dealt with is taken out of the record (`doneInterrupted`), so a host stopped again before it got to them leaves them to the next.

Said in the host's log; `dirigent pty-host --restart` / `--stop` says how many, after a stop that happened.

- § A record older than `CARRY_ON_FRESH_MS` (30 min) is dropped unread: a host stopped long ago doesn't resume old turns behind your back. An idle session — its turn done, or at its prompt with background commands (`shell`) — is never told anything. Tests pass `noteInterrupted: null`. A crash of the host (nothing stopped it) records nothing. `continue` is typed only into a free prompt (pty-host.md, **Dirigent never types over what you are writing**). It is tried again every 3 s while its agent stays idle.

It ends as `left-to-you`, not `failed`, when its agent is at work again (you sent something of your own) or your draft held it for `RETRY_FOR_MS` (30 min): your own send carries the turn on (`FreeOutcome`).

**What became of each is in Activity too:** the host has none, so it keeps each outcome in `meta` `pty:carried-on` (`recordCarriedOn`, the last 50), and dirigent web takes them every 5 s and says them per session (`takeCarriedOn`, `carriedOnNote`; kind `agents`).
