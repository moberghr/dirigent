# Agents (`core/agents/`: Claude Code today, others later)

The adapter interface: what Dirigent asks of a coding agent. Three parts have files of their own:

| File | Read it before changing |
|---|---|
| `agents-launch-environment.md` | what a started agent gets: the plugins and skills shipped with Dirigent (`--plugin-dir`, `claudePlugins`), its PATH ("The `dirigent` an agent types is this work"), folder trust, the hourly update of the tool |
| `agents-accounts.md` | Claude accounts: the config, the Accounts page, the login terminal, who an account is, copying one account's setup to another |
| `agents-account-switch.md` | switching sessions to another account: one or all, interrupted and failed turns, the follow-up at the next start, Claude Code's "belongs to another account" question |

work talks to a coding agent through an `AgentAdapter` (`agents/types.ts`); Claude's (`agents/claude/adapter.ts`) is the only one, and a tool with no adapter (`aiCommand: opencode`) gets a plain one (`agentById`) that starts and does nothing else. A session runs the agent it recorded when it was created (`WorktreeSession.agent`; `agentFor(config, session)`), so changing the default never changes what an existing session runs.
Only an agent work has an adapter for is recorded (`agentToRecord`, `isKnownAgent`): an unknown command follows `aiCommand` as it is, since its binary alone (`node` of `node my-agent.js`) can't start it again.

## `launch`: starting and resuming

**`launch`** (every agent): `tool(config)` (binary + flags; config `aiCommand` / `aiCommandFlags` when they name it), `canResume(cwd)` (the resume gate — Claude's is `hasClaudeConversation`; a plain agent never resumes), `resumeLaunch(session)`, `cleanEnv(env)` (a parent session's variables). `dirigent tree` / `resume` / `recent`, the pool's spawn spec and the PTY host's resume check (`PtyRegistry` by the spawned tool) ask it; the Ctrl+K assistant is always Claude's (its folder holds Claude settings).

## `conversation`: reading what was said

**`conversation`** (optional): `files(session)` (one file per conversation, a JSON value per line — Claude's transcripts, `agents/claude/files.ts`), `usageFiles?(session)` (the files whose tokens count: the conversations and their subagents'; absent: `files`), `entries(lines)` (its lines as `ConversationEntry { at, role: you|agent|tool|tool-result|other, text, tool?, id?, sidechain?, usage?, model? }`: every line gives at least one, `other` keeps the non-messages because work time measures the gaps between all lines;
Claude's mapping is `agents/claude/entries.ts`, the one place work reads Claude's line format), `contextWindow(model, used)`, `read(session, {last})`.

Context %, title, work time, the digest, the timeline, catch-up, conversation copies and search, the archive's prompts and transcript copy, a session's activity (`core/sessions/session-activity.ts`: the newest write to its files — Active / Open / Stale, "last active") and turn activity (`lastTurnEntryMs`: a turn's message after the turn ended; entries mark the agent's own lines `meta` and a shell command or task result `turn`) all read through it, and the pure parts (`promptsSince`, `workSteps`, `contextUsageFrom`, `catchUpTimeline`, `messageOf`) take `ConversationEntry[]`.

An agent without it gets none of these — never Claude's files read as if they were its (`tests/core/agents/agent-readers.test.ts`).

## `events`: hooks

**`events`** (optional): work's hooks are in work's own terms — a turn edge (`turn-start`, `turn-end`, `notify`; `SESSION_HOOKS`, `agents/session-hooks.ts`) — given to the processes work starts by `launch.sessionTool` (Claude's: `--settings`, `claude/session-settings.ts`); the adapter takes out of its own settings what older work webs installed there (`removeInstalled`, owners `RETIRED_HOOK_OWNERS`), reads what it sends them (`read(edge, payload)` → the folder and a `StatusEvent`, `core/status/status-event.ts`), and says how notes are handed back (`handOver`).

Claude's (`agents/claude/hooks.ts`) maps the edges to UserPromptSubmit / Stop / Notification and keeps the command `dirigent hook <edge>`; another agent's hooks would say `--agent <id>` (`hookAgentArg`; none = Claude).

### `editGate`: holding file edits

**`editGate`** (optional, beside `question`): the PreToolUse hook that holds the agent's file edits until its session's plan is approved (plan-review.md; `dirigent hook edit-gate`) — `read(payload)` gives the file the call would write (Claude's: `tool_input.file_path`, else `notebook_path`, for Edit, Write and NotebookEdit) and `refuse(reason)` the hook's stdout that cancels the call with the reason going to the agent (Claude's: `permissionDecision: "deny"`); absent: that agent's edits aren't held (it is still told to plan, by the intro).

It only refuses, never answers "allow", so the agent's own permission check stays in front of every edit; `core/plan` knows nothing of any agent's payload.

## `live`: running processes

**`live`** (optional): its running processes as `LiveAgent` (pid, conversation, folder, busy / idle / waiting) — Claude's from `~/.claude/sessions/<pid>.json` (`agents/claude/live.ts`, believed only for a live Claude pid). `liveAgents(table?)` gathers every known agent's; `live-agents.ts` groups them by session (`agentsBySession`, `summarizeAgents`) for the dashboard, the Terminal tab's "running elsewhere", start / send, the PR watch's wake and build-folder clearing.

## `input`: typing into the prompt and answering dialogs

**`input`** (every agent): `submit(write, text)` types into its prompt — text, a pause (`SUBMIT_DELAY_MS`), then Enter as `\r` apart (Claude reads a burst as a paste; `agents/typing.ts`, a plain agent gets the same) — used by everything Dirigent types into a prompt by itself, run by the PTY host behind its prompt check (`PtySession.typeIn`, prompt-gate.ts).

### `promptState`: is the prompt empty

Optional `promptState(screen)`: its prompt read from the host's screen copy (`PromptScreen`: rows, rows with dim cells blanked, cursor) — `empty`, `draft` or null (not on screen); Dirigent types into a prompt by itself only when it says `empty` (pty-host.md, "Dirigent never types over what you are writing"); without it the host follows your keys.

Claude's (`claude/prompt-state.ts`, measured on 2.1.345): the row starting `❯ ` between two rules (`────`; the upper one may carry a label), the cursor at its third column; empty with nothing in it or only its dim placeholder (`Try "…"`); a draft when anything in it is bright (typed, recalled with ↑, `[Pasted text #1 +4 lines]`, a lone space — the cursor moves past it), more rows than one with a bare one (a line break at its end), or `!` for `❯` (shell mode); no box (the history search, a menu, a dialog) is null.

A permission dialog over a draft keeps the draft in the box and says "Send or clear your message to answer" — Enter there sends your message, so `checkDialog` / `checkQuestionMenu` refuse it as `draft` and the answer route says to send or clear it first.

### `permissionDialog` and `questionMenu`

`permissionDialog` (optional: Claude's `checkDialog` + Enter / Esc, `agents/claude/permission.ts`) is the only way a keystroke answers a permission prompt (`POST …/answer`, `dirigent answer`); an agent without it is answered in its own terminal. `questionMenu` (optional: Claude's `checkQuestionMenu` + `questionMenuKeys`, `agents/claude/questions.ts`) is the same for its question menu (attention-inbox.md); `events.question` (optional) reads a menu from its hook as it opens, and refuses it.

## `oneShot`: internal text-only runs

**`oneShot`** (optional): a text-only run for work's own summaries (checkpoint names, catch-up, archive summaries, the Jira watch's choice, a group's instructions file) — prompt on stdin, answer on stdout, no tools, no MCP servers, a neutral folder, env tagged internal so its hooks don't fire into work. Claude's is `claude -p --tools "" --strict-mcp-config` (`internalClaudeSpawn`; `small` → `CLAUDE_SMALL_MODEL`).

`runInternal` (`core/diff/checkpoint-summary.ts`) runs config `internalAgent` (default `claude`), one at a time per **lane** (`InternalLane`, `{lane}` on `runInternal` / `runInternalReadOnly`): `shared` (default) for everything quick — checkpoint names, Catch me up, fork and archive summaries, the Time AI step, the Jira watch, a group's instructions — and `reviews` for the Reviews AI step alone, which can hold its lane for minutes (a checkout run, then the fallback), so nothing else waits behind a review;
lanes don't wait on each other, each keeps its timeout and tree-kill (`tests/core/diff/checkpoint-summary.test.ts`); an agent without it writes none and each feature falls back (a size label, no summary).

### `oneShot.readOnly`: a run that may read a folder

Optional `oneShot.readOnly` (`AgentReadOnly`): the same, but reading a folder — the Reviews AI step's temporary checkout of a PR (`command({cwd})`; `runInternalReadOnly`, `internalCanRead`, `internalReadOnly`) —
with what only the agent knows of it: `isSettingsFile(rel)`, the folder's files it would read as its settings, deleted from the checkout first (Claude's `claudeSettingsFile`: `.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json` at any depth, in any case — a case-blind file system opens `.Claude/settings.json`), and `promptLines`, what the prompt says of its tools and instructions files (Claude's `CLAUDE_READ_ONLY_LINES`: Read, Grep and Glob; CLAUDE.md and `.claude/rules`).

Claude's (`internalClaudeReadOnlySpawn`): `claude -p --restricted --tools Read,Grep,Glob --setting-sources user --add-dir <cwd> --strict-mcp-config --permission-mode dontAsk` with `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`, measured on Claude Code 2.1.317: `--setting-sources user` keeps the folder's settings and hooks unread but drops its CLAUDE.md too, which `--add-dir` + that variable bring back (CLAUDE.md and `.claude/rules`; a subfolder's CLAUDE.md isn't loaded by itself — the prompt asks it to read them);
`--restricted` confines Read/Grep/Glob to the folder (without it a Read elsewhere on disk worked); a CLAUDE.md `@import` of a file outside the folder (`@../x.md`, an absolute path) isn't loaded (measured 2026-11, with and without `--restricted`: Claude Code loads an import from outside the project only once approved in a dialog, which `-p` never shows; one inside the folder is).

Those flags were measured on one version, so `readOnly.available()` says whether the installed agent may run it: Claude's (`agents/claude/version.ts`, `claudeReadOnlyAvailable`, loaded lazily) asks `claude --version` (10 s timeout, its process tree killed at it; kept per binary — `binaryStamp`: the real file, links followed, its `installTime` (npm's 1985 mtime read as the agent restarter does) and size — for at most `VERSION_TTL_MS`, 10 min;
a binary that can't be stamped and an unknown answer are asked again next time) and needs at least `READ_ONLY_MIN_VERSION` (`internal.ts`, beside the flags: 2.1.317); older, or a version that can't be told, gets no checkout run (`agentInCheckout` → `{skipped, why}`) and the review reads the diff alone, Activity saying why.

An agent without it: the diff-only `command` run.

## `instructionsFile`, `restoreDir`, `workspace`, `skills`

**`instructionsFile`** (every agent: Claude `CLAUDE.md`; one with no adapter `AGENTS.md`, the convention Codex, Copilot and opencode read): a group's combined file is generated from each repo's file of that name (`group-instructions.ts`, written by `runInternal`, kept as `~/.work/<group>.claude.md`) and copied into each group worktree's root under it, removed with the worktree.

**`conversation.restoreDir`** (optional): where an archived conversation goes back so the agent resumes it — Claude's projects folder for the folder it runs in; without it Restore starts fresh and the archive keeps the files.

**`workspace`** (optional): a folder work runs it in — the Ctrl+K assistant's — gets its settings through `write(dir, {allow, hooks})`: `AllowRule`s (a command, exact or `prefix`) and `WorkHook`s; Claude's writes `.claude/settings.json` (`Bash(cmd)` / `Bash(cmd:*)`, `agents/claude/workspace.ts`).
It returns the files it wrote: the assistant keeps the list (`.work-written.json`) and, when its agent changes, removes what it wrote for the last one (instructions, allow rules, hooks) — only listed files inside the folder, never the user's local settings. Without it only the instructions file is written.

**`skills`** (optional): `install({skillsDir})` gives it the SKILL.md folders in `plugins/dirigent/skills` (the Agent Skills format); Claude's registers the `work-tree` plugin marketplace (`agents/claude/skills.ts`). `installSkills` (`core/agents/skills.ts`; `scripts/postinstall.mjs` → `dist/install-skills-bin.js`, or `dirigent install-skills`) does every known agent; a missing local folder is each agent's to judge (Claude's come from its marketplace), and a failed `claude plugin install` is reported with how to do it by hand unless `claude plugin list --json` has it already.
The skills speak to any agent (a test keeps "Claude" out of them).

## Lookups and the wire

**Lookups and the wire.** `agentOf(session)` is `agentFor(agentSettings(), session)`: `agentSettings()` reads config.json's `aiCommand` / `aiCommandFlags` / `internalAgent` / `assistantAgent` once and again only when the file changes (path, size, mtime), since the lookups run per row of every session list. `registerAgent(adapter)` adds one (returns its removal).

The dashboard is told each session's agent as `SessionWire.agent` (`agentWire`: id, name, and `can: { read, hooks, live, answer, accounts }` from which adapter parts exist), and its running processes as `agents` (`claudes` is the same, deprecated, kept one version for `--json` readers). The SPA names it with `agentName` and hides what it can't do with `agentCan` (`state/session-display.ts`): no Allow / Deny without `answer`; a row from an older server reads as Claude with everything.

**Readiness proof**: `tests/core/agents/echo-agent.test.ts` registers a made-up agent with its own conversation format, hooks, process list and instructions file, and runs a session on it through the real modules (launch, context, title, activity, work time, timeline, hooks, notes, live processes, the wire, a group's file) with no Claude file anywhere. A new agent (Codex, Copilot) is an adapter in `agents/` plus `registerAgent` (or the built-in table), and that test as its template.

## Rules

- § The hook process imports the adapter on every turn edge of every agent: keep what only the clean-up needs (the settings installer, its file lock) out of it — Claude's loads it lazily.

- § WHEN adding a reader of a session's conversation, go through `agentOf(session).conversation` and `ConversationEntry`; read Claude's line format only in `agents/claude/entries.ts`.

- § Everything that is Claude Code's — its transcripts and their line format, settings, hooks, process files, dialog, plugin — lives in `src/core/agents/claude/` (`adapter.ts` assembles it), and only the registry (`agents/index.ts`) imports it — with one exception, the pair `src/bin.ts` → `agents/claude/statusline-hook.ts`: Claude's status line runs on every refresh of every Claude, so bin.ts loads that module alone, never the registry.

`tests/architecture/agents.test.ts` enforces both (the exception is that importer → target pair, nothing else of either file), and `tests/architecture/hook-imports.test.ts` keeps the hook processes light (`dirigent hook <edge>` loads neither the settings editor nor the status-line installer; `dirigent hook statusline` not the registry, the CLI or the database).

Core asks the interface instead: `agentOf(session)`, `agentWriteMs(cwd)` (a `wd` scope's "is an agent at work here?"), `activityRoots()` (what dirigent web watches), `lineTimeOf(conv)` (how a JSON-lines window is cut, `jsonl.ts`), `isInternalRun()` (`internal-run.ts`, set by `runInternal` on every agent's one-shot). The `.claude-plugin` manifest is Claude's delivery of the shared skills.
