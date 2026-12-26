# Terminal or Chat, per session

Date: 2026-12-22 · Scope: new-feature · Spec mode: extended · Branch: `feat/chat-feature` (from `main` at `221471bc`) · Issue: #76

## Summary

Each session gets a switch: **Terminal | Chat**.

- **Terminal**: everything as it is today.
- **Chat**: Claude runs **without a terminal**. You read the conversation as messages and type in an ordinary text box. Replies appear word by word; Stop, permission prompts, questions, pictures, the model, the permission mode and `/` commands work there.

A session is in one or the other, never both. Switching stops Claude and starts it on the other side, on the same conversation. A setting, **New sessions start in** (`chat.newSessions`: Terminal or Chat, default Terminal), decides for new ones.

Why: typing in the terminal goes keystroke by keystroke to the PTY and back, and is then drawn by the slow (DOM) renderer where there is no GPU. On the machine this was measured on, 250 of 250 readings used that renderer, and in 95 of 182 ten-second windows with typing (52%) 1 keystroke in 10 took 100 ms or more to show. In Chat a keystroke never leaves the text box.

**The main design choice:** Chat's Claude runs in the **PTY host**, the background process that already runs every session's terminal, not in `dirigent web`. The host keeps one agent per session, outlives `dirigent web` restarts and updates, and is what stop, delete, archive, idle sleep, notes, notifications and account checks already go through.

## Measured (Claude Code 2.1.355, this machine, 2026-12-22)

`claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`, one process kept open for several messages:

| | |
|---|---|
| Ready for a message | 0.5 s after the start |
| First answer after resuming a conversation by id | 1.7 s (small model) |
| Permission prompt, and a question with options | asked over the process's own output; answered over its input; nothing else needed |
| "Don't ask again" | the second file was written without asking |
| Stop | the turn ended 20 ms after it, the process stayed up |
| A message of 20,045 characters | in the conversation file unchanged |
| A picture with the message | seen |
| Model and permission mode changed while it runs | yes |
| What it says at its start | its commands with descriptions, its models |
| Conversation file | written as the turn goes, the open tool call included |
| Dirigent's hooks (`--settings`) | all fire: prompt, tool use, permission request, stop, session end |
| Claude Code's process file | written, as for a terminal's |
| Memory before its first message | 176 MB |
| A conversation begun in the terminal, resumed by id in Chat, then in the terminal again | the same id and file all the way, the earlier messages known on each side |
| Deny with `interrupt: true` | the turn ended after 15 ms (`error_during_execution`), nothing written, the process stayed up |
| A question with several choices | answered with `"Red, Blue"` for its question in `updatedInput.answers` |
| `/clear` | a new conversation id and file |
| Its input closed in the middle of a turn | exit 0 only after **5.1 s** |
| Where a conversation was made | `"entrypoint":"cli"` on a terminal's lines, `"sdk-cli"` on a `-p` run's |

`/config` and `/model` answer as text; `/permissions` says it isn't available. From the docs: `claude --continue` skips a conversation made this way, `claude --resume <id>` opens it ([sessions](https://code.claude.com/docs/en/sessions)).

### The lines themselves (recorded on 2.1.356, 2026-12-22)

- **Start.** Our first line is `{"type":"control_request","request_id":…,"request":{"subtype":"initialize"}}`. Its answer (`control_response`, `response.response`) holds `commands` (`name`, `description`, `argumentHint`, `aliases`), `models` (`value`, `resolvedModel`, `displayName`, `description`, `supportsAutoMode`; the ones with `overflow` are older) and `current_permission_mode`. It also holds the account (email, organization), folders and more: nothing but those three goes on to a page.
- **A turn** starts with `system/init` (`session_id`, `model`, `permissionMode`, `terminal_slash_commands`: commands that need a terminal) and ends with `result`. Its `queued_turn_count` is 0 also while messages wait, so it isn't used. `session_id` is the conversation.
- **`/clear`** says `conversation_reset` with a `new_conversation_id` that is **not** the new conversation's id. The `system/init` after it has the right one.
- **A message** may carry a `uuid` of ours. It comes back in the replayed user line and is the message's id. `command_lifecycle` lines say what becomes of it, by that id: queued, started, completed. So each message gets one, and it waits until it is started. One sent while text is written waits for the end of the turn and is in the next one (several that wait are one turn together: see below). One sent while a tool runs goes into the running turn once the tool is done; the file then has it as a `queued_command` attachment with our id in `source_uuid`.
- **Text** comes as `stream_event`s: `content_block_start`, `content_block_delta` (`text_delta`), `content_block_stop`, then the whole `assistant` line. Thinking has the same blocks with no text in them. A subagent's lines have a `parent_tool_use_id`.
- **A permission prompt** is a `control_request` `can_use_tool` (`tool_name`, `input`, `tool_use_id`, `permission_suggestions`). It can come while the next tool call of the same message is still being written. Our answer is echoed back as a `control_response`. A second one is asked after the first is answered.
- **An interrupt before the turn has started** (between a message and its `started`, 5 to 100 ms) is answered with success and stops nothing: the turn runs in full. Sent at `started` or at `system/init` it works. A second one does no harm. A message that waits is not dropped by an interrupt (`still_queued` names it): it runs next.
- **Suggestions** seen: `setMode` acceptEdits, `addRules` (`rules: [{toolName, ruleContent}]`, `behavior: "allow"`, `destination: "localSettings"`), `addDirectories` (`directories`, `destination: "session"`), several at once. None for some shell commands. A prompt answered with an error fails that one call, and the turn goes on.
- **Its own state file** (`~/.claude/sessions/<pid>.json`) is written as in a terminal: busy, waiting, and idle a moment after a turn.
- **A `/` command** is kept as a meta line, the command under our id, and a `system` `local_command` line with what it printed. `/clear` writes the new file at once.
- **Interrupted while it asks:** `control_cancel_request` with that prompt's `request_id`, then the interrupt's answer, then `result`.
- **Refused by Claude:** an unknown mode, model or request answers `control_response` with `subtype: "error"` and `error` in words. Its modes are acceptEdits, auto, bypassPermissions, default, dontAsk and plan; a change of mode is also told as `system/status` with `permissionMode`.
- **`--no-session-persistence`** answers and leaves no conversation file.

**What becomes of a message** (recorded again for this alone, on 2.1.357, Windows, a small model, 2026-12-23). Each `command_lifecycle` line has `command_uuid` (our id), `state` and `written_at`. The states seen: `queued`, `started`, `completed`, `cancelled`.

- **One message:** `queued`, `started` 1 to 8 ms later, `system/init`, its replayed user line, the reply, `result`, and about 1 ms **after** the `result` its `completed`.
- **Several that wait when a turn ends are one turn together** (two and three tried: sent while text is written, behind the first one while it starts, and waiting when the turn is stopped). Each gets its own `started`, then come one `init` and one `result`, then each gets its own `completed`. So Claude Code names every one of them, and nothing has to be concluded for those before the last. **Only the last is named elsewhere:** the `result` has its id (`user_message_uuid`), and the conversation file has one user line, under its id, with all the texts, each but the last with a line end after it. The others' ids are in no user line.
- **The first of several sent while it starts** is a turn of its own, the others are the next one together.
- **Sent while a tool runs:** `started` once the tool is done, with no `init`. Its `completed` comes just before that turn's `result`, that of the turn's own message after it. In the file each is an attachment of its own.
- **Stopped:** the message of the turn ends as `cancelled` instead of `completed`, after its `result`; one that had joined that turn too, before it. Both are in the file, as is "[Request interrupted by user]". `cancelled` was seen only after `started`, never for one that hadn't started.
- **Waiting while the turn is stopped:** the interrupt's answer names them (`still_queued`), none is dropped, and they start at once.
- **An interrupt written right behind the message** was read after its `started` this time and stopped the turn. On 2.1.356 one before `started` stopped nothing, so a Stop is still kept until the turn starts.
- **A `/` command** (`/cost`, `/context`, an unknown one, `/clear`) goes through the same states and is always a turn of its own: a message, `/cost` and a message that wait are three turns.
- **Its input closed while one waits:** it ends its turn, runs the waiting one as a turn too, and only then ends. After an interrupt as well, which is how Dirigent ends it: one that waited is `started` 1 ms later and answered in about a second, unless it is killed first (`END_MS`).

## What it does not improve

Claude's own speed, and the Terminal itself (#93 is about that).

## Requirements

- The system shall show a Terminal | Chat switch on each session whose agent can run without a terminal.
- The system shall run at most one agent for a session in the PTY host.
- When the user switches a session, the system shall stop its agent, wait until it is gone, and start it in the other form on the same conversation.
- While the session's agent works, the system shall ask before it switches.
- If the new form does not start, then the system shall say why and leave the session on the form it had.
- While a session is in Chat, the system shall start its agent without a terminal wherever something starts it.
- While a session is in Chat, the system shall mount no terminal for it.
- When the user opens a session in Chat, the system shall show the newest part of its conversation without starting an agent.
- When the user scrolls to the top of the Chat, the system shall load the part before it.
- While Claude writes, the system shall show its text as it arrives.
- When the user presses Enter in the composer, the system shall send the message to the session's agent, starting it first if none runs.
- When the user presses Shift+Enter in the composer, the system shall add a line to the message.
- While the composer holds neither text nor a picture, the system shall send nothing.
- When the user pastes a picture into the composer, the system shall send it with the message.
- When the user types `/` at the start of a message, the system shall suggest the commands that work without a terminal.
- If the user sends a command that needs a terminal, then the system shall say so and offer the switch.
- If a message cannot be sent, then the system shall keep it on the page, show the reason, and offer to send it again, edit it or remove it. (Changed on 2026-12-23, it said "in the composer": see "Messages on their way".)
- While the agent works, the system shall show a Stop button that interrupts the turn.
- While the agent waits on a permission prompt, the system shall show what it asks with Allow, Allow and don't ask again, and Deny.
- While the agent waits on a question, the system shall show its options, one or several to pick, and a field for other words.
- The system shall let the user change the model and the permission mode from the Chat.
- When the user denies a permission prompt, the system shall end the turn, as Esc does in the terminal.
- The system shall offer no permission mode that skips permission checks.
- The system shall allow no tool call by itself.
- If the agent's process ends by itself, then the system shall show why, and the next message shall start it again.
- If the session's agent runs in a terminal outside Dirigent, then the system shall refuse the message and say where it runs.
- The system shall render agent text only through the sanitizing `Markdown` component, and tool output only as text.
- The system shall load no image, style or form control that agent text names.
- The system shall never put a message on a command line.
- If the PTY host is from before this, then the system shall refuse Chat and say how to restart it.
- If Claude Code is older than the version Chat was measured on, then the system shall refuse Chat and name the version it needs.
- If the session's folder is not trusted on its account, then the system shall refuse Chat and point at the Terminal.
- While a session is in Chat, the system shall open no terminal agent for it from `dirigent attach`, `tree`, `resume` or `recent`, and say how to move it.
- Where `chat.newSessions` is `chat`, the system may start a session made in the dashboard in Chat.

## Success criteria

- **SC1** Transcript lines become records (your message and pictures, a `/` or `!` command, text, thinking, tool call, tool result with its text and error flag, notice, unknown shown raw); a result is paired with its call across pages. `npx vitest run tests/core/agents/claude/chat.test.ts tests/core/chat/chat-view.test.ts`
- **SC2** A page is read by byte range: newest first, `before`, `after` without a half-written line; a cursor of another conversation answers `reset`; a cursor never names a path. `npx vitest run tests/core/chat/chat-page.test.ts`
- **SC3** The conversation shown and resumed is the one the session's own hooks last named; without such a record, the newest one made in a terminal. A review or plan-critic run's is never taken, and such a run saves none. Resuming names an id only after it is checked to be a UUID. `npx vitest run tests/core/agents/claude/conversation.test.ts tests/core/agents/claude/internal.test.ts tests/core/platform/launch.test.ts tests/commands/hook.test.ts`
- **SC4** The protocol, on a stand-in for `claude`: start, message, message during a turn, live text, permission allow / deny / don't ask again, question with one and several choices, stop, model, mode, `/clear` (a new conversation), an unknown request answered so nothing hangs, a broken line skipped, the process dying, a process that ignores the end of its input killed in time, a host shutdown that leaves none behind. `npx vitest run tests/core/agents/claude/chat-protocol.test.ts tests/core/pty/chat-process.test.ts`
- **SC5** In the host a Chat agent is one entry like any other: one per session, listed with its pid, `type` sends a message, `answer` answers, restart and restore start it as Chat on the same conversation, kill ends it and what it started; each message and event counts as activity, so it sleeps only after the quiet time, never right after a long turn; a terminal client attaching is told it runs in Chat. `npx vitest run tests/core/pty/pty-registry.test.ts tests/core/pty/pty-host.test.ts`
- **SC6** A page follows a Chat agent only with a one-time ticket for that session and its own origin, and gets state, never the token. `npx vitest run tests/core/pty/pty-host.test.ts`
- **SC7** Switching: idle at once, working only after a yes, both directions on the same conversation, the first form kept when the second fails, two switches at once are one. `npx vitest run tests/core/chat/run-in.test.ts`
- **SC8** A message starts a sleeping agent and is sent; refusals with a reason for empty, too long, too big a picture, archived, folder gone, folder not trusted, setup running, outside, old host, old Claude Code. A prompt is answered by its own id (allow, always, deny, answers), refused once it is gone. GET starts nothing. `npx vitest run tests/core/chat/chat-send.test.ts tests/server/routes/chat-routes.test.ts`
- **SC9** What works for a session in the Terminal works in Chat: status and Inbox, answering from the Inbox and `dirigent answer`, `dirigent send` / `stop` / `start` / `read`, a note, delete and archive, idle sleep. `dirigent screen`, a terminal connecting or reconnecting, and an account switch are refused with the reason and what to do; none starts anything. `npx vitest run tests/server/routes/status-routes.test.ts tests/server/routes/session-control-routes.test.ts tests/server/routes/terminal-routes.test.ts tests/core/pty/pty-pool.test.ts tests/core/pty/idle-sleep.test.ts tests/core/sessions/account-switch.test.ts`
- **SC10** While a session is in Chat, `dirigent attach`, `tree`, `resume` and `recent` say so and start nothing; `attach --terminal` moves it first. Back in Terminal, each opens the conversation it had in Chat. `npx vitest run tests/commands/chat-sessions.test.ts tests/commands/resume.test.ts`
- **SC11** In the page: typing makes no request, Enter one; the draft survives switching sessions; live text becomes the message without a jump or a double; prompts, questions, Stop, model, mode, pictures and `/` suggestions work by mouse and keyboard. `npx vitest run tests/web/chat-view.test.ts tests/web/chat-state.test.ts tests/web/use-chat.test.ts tests/web/chat-composer.test.ts`
- **SC12** Agent text with a script, an event handler, a `javascript:` link, a remote image, a `style` or a form control renders without them; Markdown elsewhere is unchanged. `npx vitest run tests/web/chat-view.test.ts tests/web/markdown-links.test.ts tests/web/plan-components.test.ts`
- **SC13** The switch shows only for an agent that can; a session in Chat mounts no terminal, nor keeps a hidden one; links and keys 1-7 are unchanged. `npx vitest run tests/web/session-header.test.ts tests/web/session-header-menu.test.ts tests/web/terminal-deck.test.ts tests/web/dashboard-route.test.ts`
- **SC14** With `chat.newSessions` unset a new session is as today; with `chat` one made in the dashboard starts in Chat, first message and pictures included; `dirigent tree` stays in your terminal. `npx vitest run tests/server/routes/worktree-routes.test.ts tests/core/settings/settings.test.ts`
- **SC15** The demo's Chat shows a conversation, takes a message and answers it. `npx playwright test e2e/demo.spec.ts`
- **SC16** `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`, `npm run build` pass, apart from failures already in the baseline.
- **SC17** On a real session: Terminal to Chat and back twice on one conversation; `dirigent web` restarted in the middle of a reply, which goes on; a permission prompt answered after 10 minutes; asleep and woken by a message. Recorded in `.claude/references/work/chat.md` with the Claude Code version.

## Architecture and design

### One entry in the host, two forms

`PtyRegistry` already works with an interface (`PtyLike`), one entry per session id, and starts nothing for an id that runs. A second implementation, `src/core/pty/chat-process.ts`, is a Claude without a terminal:

| The registry asks | A terminal | Chat |
|---|---|---|
| type a message | keys, behind the prompt gate | a user message on its input: no gate, there is no draft to protect |
| answer a prompt or question | checks the screen, sends keys | answers the request it holds, if it is the one you saw |
| end it | closes the PTY | stops the turn, closes its input, and kills the process tree after 1.5 s (the registry gives up at 3 s; closing the input alone took 5.1 s in a turn); at once when the host itself stops |
| when it last did something | its output | each message sent and each event read, told through a new optional `onActivity` |
| screen, resize, redraw | the screen | none: `dirigent screen` says it runs in Chat |

So `peekPty`, `ptyPids`, `disposePty`, `stopSessionPty`, restart after an update, restore after a reboot and leftover processes hold for Chat without knowing about it; idle sleep does once activity is reported. What asks for a terminal is refused in one place, `ensurePty` with `terminal: true` (the ticket route and the relay), as a final refusal so a tab stops retrying. `ensurePty` is also where an older host, an older Claude Code and an untrusted folder refuse a Chat start. New on the host: `SpawnSpec.form: 'chat'`, `PtyInfo.form`, `POST /ptys/:id/message | interrupt | chat-settings`, a WebSocket `/ptys/:id/chat`, and the feature `chat` in `HOST_FEATURES`. An older host has none of it: Chat is refused there with how to restart it.

Its launch is `spawnSpecFor`'s (account, hooks, edit gate, folders, port). Its process is started as a terminal's agent is, without the PTY: the registry's environment through the agent's `cleanEnv`, `PORT`, `launchFor` (`batch-launch.ts`: instead of npm's `claude.cmd` the program it starts, so the pid is Claude's own and matches its process file), `core/platform/spawn.ts`, and the low priority setting.

Pictures cross to the host as the paths of files `dirigent web` saved (`pasted-images.ts`; its limits, and only a file `isPastedImageFile` knows), not as bytes: the host takes 1 MiB a request. The host reads them, and removes them once the agent took the message: one that didn't get there can be sent again with them.

`PtyInfo.form` goes through the pool to the page, which shows what runs. A message for an entry that is a terminal is refused by the host, never typed.

### The protocol

`src/core/agents/claude/chat-protocol.ts` holds everything Claude-specific: the arguments, a message with pictures, the answers, stop, model, mode, and the reading of its output into a few events (`ready`, `text`, `entry`, `ask`, `ask-gone`, `turn-end`, `conversation`). Pure. Exposed as `AgentAdapter.chat`, optional like every capability; `agentWire().can.chat` says whether an agent has it.

It is the protocol the Agent SDK speaks to Claude Code; the command's help names the flags, not the messages. So it is read strictly, an unknown request gets an error answer (Claude never hangs on us), and it is offered from the version measured on (`CHAT_MIN_VERSION` 2.1.355), as the read-only runs are.

### Which conversation

`WorktreeSession` gains `runsIn?: 'chat'` (absent: Terminal) and `conversation?: { id: string; chat?: true }`: the conversation its agent is in. Dirigent's own hooks write it (`session-start`, which `/clear` fires too, and `turn-start`, from the payload's `session_id`), because they run in both forms and never in Dirigent's internal runs. `chat` is set once the conversation was in Chat and stays with that id. Written only when it changes.

`conversationToResume` (Claude's adapter) is the one rule, for every start in both forms and for `dirigent resume` / `recent` / `tree`:

1. A recorded conversation whose file is there: `--resume <id>` when Chat is starting or its `chat` is set; else `--continue`, as today.
2. No record (a session from before this): `--continue` in the Terminal, as today. For Chat, the newest conversation in the folder that was not made by a run without a terminal (`"entrypoint":"sdk-cli"` on its lines, measured), so never a review's.
3. None: a new conversation.

The id must be a UUID before it reaches an argument or a path. The page shows the same conversation.

Dirigent's read-only runs (a session's review, the plan critic) work in the session's own folder and save their conversation there today. They get `--no-session-persistence`, as the usage question has.

### Reading

The Chat reads the conversation file Claude writes, so a session's whole history is there whichever form wrote it. `src/core/chat/chat-view.ts` (records, pairing; shared with the page) and `src/core/agents/claude/chat.ts` (Claude's lines) come from `ca6ca09b~1`; `src/core/chat/chat-page.ts` reads a page by byte range, cursor `<conversation id>:<byte offset>`, the id only compared, never used in a path.

Live: the page connects to the host at `/ptys/:id/chat` with a one-time ticket, as a terminal does, and gets small JSON frames: working or idle, the text being written, what it asks, model, mode, commands. On `entry` it reads the page after its cursor, and the live text gives way to the message. Without that connection (the demo, a relay) it follows `sessions-changed`, a paragraph at a time.

### Answering

What Claude asks is held by the host, with Claude's own request id. The page answers that request: `POST /api/sessions/:id/chat/answer {askId, answer: 'allow' | 'always' | 'deny'}` or `{askId, answers}`; one that is gone is refused. `always` passes on only what Claude suggested for it. `deny` interrupts the turn, so the session is idle afterwards, as with Esc in the terminal. The Inbox and `dirigent answer` keep `POST …/answer`: for a Chat, the prompt they saw is matched by tool and text onto a request the host holds, and refused when none or several match.

### Switching

`src/core/chat/run-in.ts`, I/O passed in, one at a time per session: check (can chat, Claude Code new enough, folder trusted, host can, not archived, not setting up, not outside, working only with `force`), record the new form, stop, wait until gone, start, and on a failure put the form back and say why. A session that is asleep only gets the new form recorded.

The permission mode you cycled to in the terminal is Claude's own and is not carried over; Chat shows the one it is in.

### The page

The first tab is the agent's: labelled Terminal or Chat, with the switch in it. No new tab, link or key: `#/s/<id>/term`, the old `#/s/<id>/chat` and key 1 open it in whichever form it is.

`src/web/src/components/Chat/`: `ChatView` (list, sticks to the bottom unless you scrolled up), `ChatMessages` (messages, folded tool cards), `ChatComposer` (text, pictures, `/` suggestions), `ChatAsk` (prompts, questions), `ChatBar` (model, mode, Stop), and `RunsInSwitch`. `Markdown` gets a `plain` option for Chat: an image becomes a link, `style` and form controls are dropped, because a picture address in Claude's text would otherwise be fetched as soon as it is shown.

`TerminalDeck` leaves out a session in Chat, as it does one whose folder is gone. In the agent's tab the side pane (`dirigent show`) stays in both forms; Dictate, Reconnect terminal and Open terminal are the Terminal's only.

## Data model

- `history` rows (JSON): `runsIn`, `conversation`. Additive; an older Dirigent keeps and ignores them.
- `pty_sessions` rows (JSON, the restore list): `form`, `conversation`. An older host drops them and would start such a session as a terminal; the page shows what runs (`PtyInfo.form`).
- `config.json`: `chat.newSessions` (`terminal` | `chat`). Anything else reads as `terminal`.
- No table, no schema change, no new dependency.

## Security and compliance impact

`touches-auth-path`: no new credential. The first plan's endpoint for permission prompts, with its own token, is not needed.

- Every permission prompt goes to you. Dirigent never answers one by itself, except where a setting already lets a coordinator answer its own children's (§1.7). "Don't ask again" passes on only what Claude itself suggested for that request.
- `bypassPermissions` is not offered, is refused by the route, and is never passed on from a suggestion either. Offered are default, acceptEdits, plan, and auto where a model Claude named supports it (what Shift+Tab gives in the terminal). `tests/architecture/no-skip-permissions.test.ts` covers the new files.
- Messages, answers and pictures go over the process's input, never a command line. The only new argument with a value from data is the conversation id, checked to be a UUID.
- The page reaches the host only with a ticket (§1.5a). The new WebSocket takes no messages from it: sending goes through `dirigent web`'s routes, behind `refuseReason` (§1.5). `GET …/chat` changes nothing.
- As for `POST …/send` (§1.8), a local request without an Origin is accepted, an agent's `curl` included; Claude Code's own prompt for that command stands in front, and nothing of Chat goes on an allow list.
- `claude -p` skips Claude Code's question whether to trust the folder. So a Chat start reads the trust back after `trustAgentFolder`, and is refused when the folder is not trusted on the account: a failed write is only logged there, and in the terminal Claude Code would still ask.
- Conversation text is untrusted: sanitized Markdown or plain text, nothing remote loaded.
- A new rule, §1.9 in `.claude/rules/security.md`, records these.

## Constitution Check

- **§0.1** `.js` suffix on every relative import.
- **§0.2 / §5.2** `runsIn` and `conversation` are written inside one `tx()`, never across an `await`.
- **§0.3 / §2.3** React only under `src/web/`.
- **§0.4 / §1.1** Started through `core/platform/spawn.ts` with an argv array.
- **§1.6** Nothing remembers a pid beyond the host's own child.
- **§1.7** No permission-skipping flag; nothing of Chat on `SESSION_ALLOW` or `ASSISTANT_ALLOW`.
- **§2.1 / §2.7** Logic in core; routes and commands thin; core never prints.
- **§2.4** `node-pty` keeps its one importer. Session agents are still created only by the PTY host.
- **§2.8 / §4.2** New folder `src/core/chat/`; tests mirrored.
- **§4.6** Tests with real processes sweep them.
- **§5.3** The setting goes through the existing settings writer.

No rule is bent.

## Change manifest and batches

Files with a purpose each: the sidecar `2026-12-22-session-chat.json`. Steps: `docs/plans/2026-12-22-session-chat.md`.

1. The conversation: read it, and resume the right one
2. Claude without a terminal, in the host
3. Send, answer, stop, switch: routes, commands, demo
4. The Chat page and the switch
5. The setting, the docs, a real session

## Found on a real run (2026-12-23)

With the real Claude Code on a busy Windows machine, outside the original manifest and fixed with it:

- **Listing every process blocked dirigent web for up to 8 s**, in Terminal and Chat alike, each time the session list was built. Each remembered Claude's pid is now asked for by itself, in the background (`core/platform/pid-names.ts`).
- **A switch gave up too early.** It looked once, right after the host's 3 s, whether the stopped agent was gone. It now waits up to `AGENT_END_MS` (15 s) for its process (`pidGone`), and the host starts no other agent for the session until then.
- **A stop was given up on after 5 s**, though the host lists what the agent started first (2 s and more on Windows) and then waits 3 s for it: "its agent didn't stop" while it was stopping. It has 25 s now: that list may take 20 s.
- **With Claude's hooks off or failing, the Chat page stayed empty** although Claude answered: only the hooks recorded the conversation. The PTY host now records it too, as Claude says it at each turn's start.
- **A restart onto a new Claude Code killed what a session ran in the background** (added at the user's request on 2026-12-23, after it stopped this very work). A background command didn't count as work, and on a busy machine a working Claude could be missing from the process list and look idle. Both are fixed, for idle sleep and the Terminal | Chat switch too (`backgroundForRestart`, `hostedAgent`).

### Messages on their way (2026-12-23, after nine rounds of review)

Most of what the last five rounds found was one thing: what becomes of a message between Enter and the conversation file. The page put that together from hints (its agent worked, stopped, was another one, was in another conversation), put refused messages back into the box by itself, and kept the ones behind the first only in the page. Each fix made the next hole; on the real page a message was lost on 7 of 7 reloads. So nothing of that is guessed any more:

1. **The agent's process says it.** `ChatState.sent` names each message with `waits`, `taken`, `done` or `lost`, from Claude's own `command_lifecycle`. When the process ends, what waits and what is taken is `lost` in its last state.
2. **dirigent web keeps the order.** The page posts each message at once; the route hands a session's messages on one after the other. When one is refused, those that came behind it while it was on its way are refused with it, never sent before it.
3. **A message stays where you sent it until the conversation has it.** It is never moved, sent or dropped by the page itself. What is shown of it depends only on what is true now:

| Known of it | Shown |
|---|---|
| the conversation has it | the conversation's own, and it is gone from the list |
| dirigent web refused it | "Not sent", the reason, and the three buttons |
| `waits` | it waits for the turn to end |
| `taken` | on its way |
| `done`, and the news were read since without it | gone (a command that leaves no line) |
| `lost`, and the news were read since without it | "Claude didn't take it", and the three buttons |
| nothing, for less than 30 s since it was sent | on its way |
| nothing, for longer | "It isn't known whether Claude got this: look above before you send it again", and the three buttons |

A refusal can also be a call to the PTY host that failed on the way ("the message may have arrived"). So once the agent says something of that message, its word counts and not the refusal: else you would be offered to send again what it has.

The buttons: **Send again** (a new message with the same text and pictures), **Edit** (its text goes to the box, in front of what is there), **Remove**. The list is kept per session in `localStorage`, so a reload, a closed window and another session shown meanwhile change nothing. A restart of dirigent web still does: it listens on a new port, and a browser keeps such things per address.

## Out of scope

- Switching a session's Claude account while it is in Chat: switch to Terminal, change it, switch back
- Commands that are only a menu (`/permissions`, `/login`, `/resume`, `/theme`): Chat offers the switch
- Completion of `@files`; editing, rewinding or branching from an earlier message; a subagent's own conversation inside its card
- Dirigent's dictation box in Chat (the system's own dictation works in a text box)
- Agents other than Claude Code
- libghostty (#93), agent priority (#80), a grid of terminals (#78), the page redesign (#74, #75, #77)

## Assumptions

- [VERIFIED: measured, see above] Everything in the table.
- [VERIFIED:src/core/pty/pty-registry.ts:378] The registry starts nothing for a session that runs.
- [CITED:https://code.claude.com/docs/en/sessions] `--continue` skips a conversation made with `-p`; `--resume <id>` opens it.
- [CITED:https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan] Signed in with a plan, `claude -p` draws from the normal subscription limits (read 2026-12-22).
- [VERIFIED: measured, see above] A conversation begun in the terminal resumes with `-p --resume <id>` under the same id, and in the terminal again after it.
- [VERIFIED: measured, SC17] A permission prompt may wait for many minutes: answered after 10, it went on. No limit is documented.

## Risks

- **The messages are not a documented interface.** A Claude Code update may change them. They are in one file, read strictly, and the Terminal is one click away on the same conversation.
- **Billing.** Anthropic announced in June 2026 that `claude -p` would stop using plan limits, then paused it. If it returns, Chat costs extra and the Terminal does not.
- **It was built and removed once** (`ca6ca09b`). That one ran beside the terminal and kept its own history. This one replaces the terminal for that session and reads Claude's own file.
- **A fast answer can overtake the hook** that reports the prompt, leaving "needs you" standing. Claude's process file corrects it, as today; tested. The page itself does not depend on the hook: it shows what the host holds.
- **A PTY host restart is needed once** after the update, as after others that change it. A reply in progress is cut by that, by a reboot, and by nothing else of Dirigent's.
- **#76 is Domagoj Medo's issue** and says the terminal stays the place where you type. Worth a comment there before the pull request.

Rollback: every session stays in Terminal unless switched. Switched ones open in the terminal again by removing `runsIn`.

## Rejected alternatives

- **Chat on the terminal's Claude** (the first plan): two views of one Claude, but no word by word, and every message pasted into a terminal.
- **Running it in `dirigent web`**: a restart or update cuts the reply, and about eight places would each have to learn that an agent can exist without the host.
- **Both forms at once on one conversation**: Claude Code loses messages when two processes write one conversation.
- **A separate Chat tab beside Terminal**: one of the two would always be empty.
- **Permission prompts through an MCP endpoint** (as the removed chat had): a second way in, with its own token, for what the process says itself.

## Prior Work Check

- `ca6ca09b~1` (removed 2026-10-03): source of the reader, the tool cards and the stand-in for tests.
- `PtyLike`, `answer`, `type`, tickets, restore: the host's existing parts carry Chat.
- `last-reply.ts`, `timeline.ts`, `dirigent read`: read the conversation for one purpose each; unchanged.
- No open pull request does this. Verdict: not a duplicate.

Lessons applied (`tasks/lessons.md`): Chat has its own API module, because a new call in `api/panes.js` breaks other pages' mocks; read paths use `configDirPath()`.

## INVEST+C

Independent, negotiable, valuable, estimable, testable: yes. Small: no, 5 batches; each is green by itself, and nothing shows in the page before batch 4. Every changed production file has a test in the sidecar's `test_manifest`, except what only wires or styles: `main.tsx`, `chat.css`, `web-server.ts`, `demo-server.ts`.

## Open questions

None.
