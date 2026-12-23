# PTY host (sessions that survive restarts)

The host itself: who owns a session's terminal, how a page or `dirigent attach` reaches it, what is typed into it. Parts with files of their own:

| File | Read it before changing |
|---|---|
| `pty-host-sleep-and-restarts.md` | idle sleep, stopping an agent and what it started, Claude Code's hourly update, `dirigent restart`, halt and resume, what a host restart carries on |
| `pty-host-latency.md` | the host's heartbeat and health banner, slow starts, the keystroke latency meter, WebGL and DOM drawing |
| `status-display.md` | a session's status icon, what waits on you beside it, status for a tool with no hooks, a question before the first turn |
| `terminal-paths.md` | a file path in a terminal's text: which are links, what a click opens |
| `starting-programs.md` | **any** code that starts a program (git, gh, a tool, an agent, a shell line): the Windows rules are there |

Claude PTYs are owned by the **PTY host** (`dirigent pty-host`, hidden), a detached localhost process — not by `dirigent web`. `dirigent web` (via `core/pty/pty-pool.ts`) and `dirigent attach` are clients: restarting/rebuilding `dirigent web` or closing a terminal only drops a view. Discovery: `~/.work/pty-host.json` (pid, port, random token; every request carries the token, plus a Host-header check).

## How the Terminal tab connects: tickets

**The Terminal tab connects straight to the host** (reported: typing lagged in the app while `dirigent attach` in Windows Terminal — the same host, no dirigent web — was smooth; every keystroke and echo waited on dirigent web's event loop, which stalls now and then): it asks dirigent web `POST /api/terminals/:id/ticket` (`terminal-routes.ts`;
the body may carry `force`, the tab's `cols`/`rows` and `attachOnly`: the "running elsewhere" check unless `force` or `attachOnly`, `ensurePty` — with `attachOnly` it only finds what runs and throws when nothing does, for a tab reconnecting in place —, then `terminalTicketUrl` → the client's `ticketUrl` → the host's token-authed `POST /tickets`), and connects to the host's attach address with a **one-time ticket** (`core/pty/terminal-tickets.ts`: for that one terminal, from the page's own origin —
only a page on this machine, `isLoopbackOrigin` —, within `TICKET_TTL_MS` (30 s), used once and burnt on any mismatch); the token never leaves dirigent web.

`openTerminalSocket` (`api/terminal-socket.ts`) is the tab's socket either way: a host from before tickets (`HOST_FEATURES` `tickets`; `dirigent pty-host --restart` gives it), an older dirigent web, the demo (`{fallback: true}`), a failed request or a direct connection the host turned down go through dirigent web's relay (`/ws/sessions/:id/terminal`, `terminal-ws.ts`) as before; "elsewhere" and a refused start reach the tab as the relay would have said them. The corner's tooltip says which way it connected (`cornerBadge`'s `route`).

## The restore list

Live sessions are mirrored to the restore list (state.db `pty_sessions`); on host start they are respawned with `--continue` (the "restored" flag), so a crash, `--restart` or reboot picks up where you were. A PTY that exits on its own is forgotten after 5 s (not immediately — at Windows logoff the children die just before the host); an explicit kill (worktree delete) forgets it at once.

## Several clients on one terminal: who sets the size

Several clients may attach to one PTY; the one used last sets its size — resized or typed in (tmux's `window-size latest`; each connection keeps its own grid, `pty-host.ts`, and an attach that states a grid sets the size too;
a terminal's own replies — focus in/out, answers to queries — aren't typing (`replyParts`, `core/pty/terminal-replies.ts`) and only the designated answerer's answers reach the agent, or every attached client answering a query would pull the size its way: terminal-rendering-queries-and-status.md, "Who answers a query"): with the last resize alone, opening a session in the app shrank the PTY to the app's grid and a terminal attached by `dirigent tree` stayed drawn for that size while you typed in it.

A change of the terminals' style (Settings → Theme) is a resize like any other: an open terminal refits and resizes its PTY only when its columns or rows changed (appearance.md).

## When a terminal ends or a start fails

An explicit kill (`dirigent stop`, archive, delete, idle sleep) tells the attached clients it ended (`kill` keeps the exit subscribers until the process is gone), so a Terminal tab offers Enter to start it again instead of a screen that takes no input;
a start that fails (the connection closes before the screen came, the server's error said) shows why and tries again after 3, 10, 30 and 60 s, with Try now (`state/terminal-start.ts`), never a "Starting Claude…" left for good — except a **final** one, which waits for Try again: the session's folder is gone (removed outside work, a drive not mounted), which `ensurePty` checks before asking the host and says as "its folder is gone (…);
Clean up can forget the session" (`StartRefusedError`, `core/pty/start-refused.ts`; `final: true` on the ticket's error and on the relay's error frame; reported: the host's bare "cwd does not exist", tried again and again).

### A session whose folder is gone

The dashboard knows it before that: a session whose folder is gone and whose agent doesn't run (`showsFolderGone`) gets `FolderGone` (`components/Terminal/FolderGone.tsx`) in its Terminal tab's place — why, the folder, and **Forget session…**, which opens the Delete session dialog with only Forget (`DeleteSessionModal`, `folderGone`: nothing on disk to remove; Force for waiting replies or notes) — and the terminal deck leaves it out, so nothing tries to start it; put the folder back and the terminal returns with the session list's next refresh;

### Reconnecting

a connection that drops reconnects in place by itself, sent only what it missed (`?resume=`; terminal-rendering-resize-and-reattach.md, "Reattach where you left off"); ⋯ → Reconnect terminal (⇧R, `state/terminal-reconnect.ts`) opens a new connection whatever state it's in, and asks the agent to `redraw` once its screen is drawn.

## The environment of a restored session

**The environment of a restored session.** A restore spawns with the host's environment, not the launching shell's: `env` is one-shot and never stored (it can hold secrets). Config `hostEnv` (none by default; e.g. `["JAVA_HOME", "PATH"]`) names variables to keep: their values from the shell that started the session go into its restore-list entry (`keptEnv`, `keepEnv` in `pty-host-protocol.ts`), and a restore — or a respawn without a shell, from the Terminal tab — runs with the host's environment plus those.

Names that look like secrets or carry them (`*TOKEN*`, `*SECRET*`, `*PASS*`, `*KEY*`, `*AUTH*`, `*_PAT`, `DATABASE_URL`, `*_URL`, connection strings, …) and values with a password in a URL (`scheme://user:pass@`) are never kept, whatever the config says. Whatever the environment, this work's own folder goes first on its PATH (`launchEnv` → `withOwnWorkFirst`; agents-launch-environment.md, "The `dirigent` an agent types is this work").

## Host features, and an older host

**Host features**: `/health` answers `features` (`HOST_FEATURES`: `agentEnv`, `halt`, `tickets`, `type`, `answer`; additive, a host from before answers none), which the client asks once per host (`PtyHostClient.features`);
the pool refuses what an older host would silently drop (`OLD_HOST_ACCOUNTS`: "the PTY host is from before Claude accounts: run `dirigent pty-host --restart`") — a spawn of a session on a named account (one already running there is only attached to; the Terminal tab shows the reason), a resume carrying an environment, and a switch of account before anything is halted (`accountSwitchRefusal`).

A host that can't be asked in time is given the benefit of the doubt.

## Rules

- § Only a refused connection (`ECONNREFUSED`) means no host; anything else — a timeout, a reset, a hang-up — is a BUSY host, never a missing one (a hung host resetting connections once read as gone, and a second host started every Claude again beside the first): `findHost` retries with a longer timeout, then throws `PtyHostBusyError`, and every "should I start one?" path treats that as running (a second host restores every session again).

- § WHEN changing the host wire format incompatibly, bump `PROTOCOL_VERSION`; a field or frame an older side ignores needs no bump (the replay frame's `stream` / `offset` / `resumed`, `PtyInfo.signal` and the attach parameters were added without one) (now 2: the restore list moved into state.db; a v2 host adopts a `pty-sessions.json` written by a v1 host that outlived the upgrade — `adoptLegacyRestoreList`) — the host outlives rebuilds, so clients must detect an old one and tell the user to `dirigent pty-host --restart` rather than misbehave.

- § WHEN adding a path that spawns Claude for a session, go through `spawnSpecFor` + the host, not `new PtySession` — otherwise that session won't survive restarts or be attachable.

- § A Claude launched directly in a terminal (`--no-host`, config `launchViaHost: false`, or from before 2.0 made host launches the default) is invisible to the host, and the Terminal tab must not put a second one on its conversation: `claudeElsewhere` (`server/terminal-ws.ts`) infers one from a transcript write in the last 5 min, a working/blocked status, or a Stop in the last 30 min (the turn's end, `turnEndedAt`, else `since` — never `updatedAt`, which opening the session moves when it marks it seen), and the tab then explains (with the `--host` hint) instead of spawning;
  `?force=1` spawns anyway.

Quiet longer than that is unknown, and spawning — which resumes the conversation — is what the tab is for.

## Dirigent never types over what you are writing

**Dirigent never types over what you are writing** (`core/pty/prompt-gate.ts`, `PromptGate`, one per `PtySession`; reported: a message half typed in a session's terminal was cut in the middle, joined with "Dirigent has new notes for you (…)" and sent).

Everything Dirigent types into a prompt by itself goes through the host's `POST /ptys/:id/type` (`registry.typeIn` → `PtySession.typeIn`; feature `type`) or the session's own gate: a note's nudge (comments, `dirigent send` / `report` / `child send`, the PR watch, plan notes, a review's Submit, the account switch's `continue` — all published notes, see driving-a-session-from-outside-its-terminal.md), the host restart's `continue` (`carryOn` → `typeWhenFree`), and a first prompt typed in after the start (a batch-file agent, pasted images: `typeWhenFree` in `PtySession`).

The check and the typing are one step in the host, the one place that sees both your keys (every attached terminal's `input` frames, `registry.input`) and Dirigent's writes: (1) no key of yours in the last `QUIET_MS` (2 s), nor one the agent hasn't drawn yet (no output since it, up to `ECHO_WAIT_MS`); focus and mouse reports and replies to the agent's queries are not typing (`typedPart`);
(2) the prompt is empty: the agent's own reading of its screen (`AgentInput.promptState` on the screen copy's `promptScreen()`: each row, the same row with its dim cells blanked, the cursor; read once the copy has parsed everything written to it, `ScreenMirror.settled`) — for an agent with no reader, the keystroke record (`DraftRecord`: Enter or Ctrl+C empties it, printable keys, pastes, Backspace and Ctrl+U are counted, anything else — an arrow, history, a line break — is unknown until the next Enter);
(3) while it types (the text, `SUBMIT_DELAY_MS`, Enter, `AFTER_ENTER_MS`) your keys, and anything else for the PTY (`/write`, replies), are held and written after it in order — never merged into its text or submitted with it (measured on Claude Code 2.1.345: a key right behind the Enter lands in the next prompt at any gap, 0–250 ms).

Refused: `typing`, `draft`, `unreadable` (no prompt it knows on screen: a dialog, a menu, the history search), `dirigent` (it typed into it within `AFTER_TYPED_MS`, or is typing now), `gone`.

- § Nothing of yours is ever cleared or put back; when unsure it doesn't type. A first prompt may type into a screen its agent can't read only while you never typed in it and no startup question shows (`unreadableOk`).

### A host from before `type`

**A host from before `type`** (it outlives updates): dirigent web types only when no terminal is attached to it (`PtyInfo.clients === 0`: nobody can be typing) and the agent reads its prompt on the plain screen as empty — a dim placeholder can't be told from a draft there, so it counts as one; otherwise the note is held as `old-host` until it can, or the next message sent there carries it (`typeInPty`, `pty-pool.ts`). `dirigent pty-host --restart` gives the check.

**Answering a permission prompt or question menu from the dashboard goes through the same gate** (`PromptGate.act`): no prompt-empty check, since the screen is a dialog, but refused while you type or Dirigent types. The agent's check of the screen (`checkAnswerScreen`) and its keys run with your keys held (attention-inbox.md).

## A terminal parse that throws does not stop the host

**A terminal parse that throws does not stop the host.** xterm parses the screen copy's output in a timer, so a throw there was an uncaught exception that ended the host and every agent in it. `src/bin.ts` now asks `surviveParseThrow` (`core/pty/parse-guard.ts`) first: that one screen copy is rebuilt — or, when it keeps throwing, switched off for that terminal alone — and the agents keep running. The rules, and when it is still fatal, are in `terminal-rendering.md`, "A parse that throws". Everything else `handleFatalError` does is unchanged (§9.5).

## Login terminals

**Login terminals** (`account-login:<name>`, `connection-login:<id>`: `isLoginId`) are no sessions: never written to the restore list, never restored, never restarted as outdated. A connection's (Jira's Sign in) is a `plain` spawn — the command as it is, none of Dirigent's settings on its command line — and a host says it knows them with the feature `loginIds`; one that doesn't is never handed one (`connections.md`).
