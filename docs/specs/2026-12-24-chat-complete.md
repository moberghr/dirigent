# Chat, complete

Follows `2026-12-22-session-chat.md`, which built Chat: a session whose agent runs without a terminal. That one talks, asks and answers. This one adds what the terminal still shows and Chat doesn't, and makes it look like a finished page.

The user's words: "i wanted a feature complete chat … add every feature chat should have and make it look nicer".

Read first: `.claude/references/work/chat.md` (how Chat is built), `web-ui.md` (the scale, the shared pieces), rules §1.5, §1.5b, §1.9, §2.x.

## What Claude Code really gives (recorded on 2.1.358, 2026-12-24)

Requests go in as `{"type":"control_request","request_id":…,"request":{"subtype":…}}`; the answer is a `control_response`. All of these were measured, unless marked.

| Request | Answer (only what is used) |
|---|---|
| `get_task_output {task_id}` | `{output, total_bytes, truncated}`: the last 8 KiB, may hold terminal codes |
| `stop_task {task_id}` | success; `task_notification` `status:"stopped"` comes just before |
| `background_tasks {tool_use_id}` | sends that running foreground call to the background (the terminal's Ctrl+B) |
| `cancel_async_message {message_uuid}` | `{cancelled}`: true, and `command_lifecycle` `cancelled`; false once it was taken |
| `get_context_usage {detail:"summary"}` | `{categories:[{id,name,tokens,kind:"used"\|"free"\|"buffer"\|"deferred"}], totalTokens, maxTokens, percentage, autoCompactThreshold, isAutoCompactEnabled}`; about 15 ms, no model call |
| `get_usage {skip_behaviors:true}` | `{session:{total_cost_usd,total_duration_ms,model_usage}, rate_limits:{five_hour,seven_day:{utilization 0–100, resets_at ISO}}}`; about 600 ms |
| `file_suggestions {query}` | `{suggestions:[{path}]}`, folders end in a separator; `""` lists the top folder |
| `apply_flag_settings {settings:{effortLevel}}` | success with no body; `get_settings` → `applied.effort` says what holds |
| `mcp_status` | `{mcpServers:[{name,status,error?,tools?}]}`. Its `config` can hold tokens: never read, never passed on |
| `mcp_reconnect {serverName}`, `mcp_toggle {serverName,enabled}` | from the SDK's types, not measured: measure first |
| `list_permission_rules` | `{state:{rules:[…]}}`; the recording had none: see the SDK's type |
| `rewind_files {user_message_id, dry_run}` | `{canRewind, filesChanged[], insertions, deletions, error?}`. Needs `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=1` in the agent's environment from its start |

Lines it sends:

- `system/background_tasks_changed {tasks:[{task_id,task_type,description,subagent_type?,start_time}]}`: the whole set in the background now. Replaces, never adds.
- `system/task_started {task_id,tool_use_id,description,task_type:"local_bash"|"local_agent"|"local_workflow",is_backgrounded,subagent_type?,workflow_name?}`. A foreground command gets one only after a few seconds.
- `system/task_progress {task_id,description,last_tool_name,usage:{total_tokens,tool_uses,duration_ms},workflow_progress?}`; `description` is what it does now ("Reading notes.md").
- `workflow_progress`: `{type:"workflow_phase",index,title}` and `{type:"workflow_agent",index,label,phaseIndex,phaseTitle,agentId,state:"start"|"done"|…,tokens,toolCalls,durationMs,resultPreview}`: the whole list each time.
- `system/task_updated {task_id,patch:{status?,is_backgrounded?,end_time?}}`, `system/task_notification {task_id,tool_use_id,status:"completed"|"failed"|"stopped",summary,usage?,duration_ms?}`.
- `rate_limit_event {rate_limit_info:{status,unifiedWindows:{five_hour,seven_day:{utilization 0–1,resetsAt seconds,status}}}}`. Note the two scales: 0–1 here, 0–100 in `get_usage`.
- `system/status {status:"compacting"|"requesting"|null, compact_result?, compact_error?}`, `system/thinking_tokens {estimated_tokens}`, `system/api_retry {attempt,max_retries,retry_delay_ms,error}` (types only).
- `result {duration_ms,total_cost_usd,num_turns}`.
- A subagent's own lines carry `parent_tool_use_id`. Its conversation is a file, written as it goes: `<conversation id>/subagents/agent-<agentId>.jsonl`, a workflow's under `subagents/workflows/<run>/`; the `.meta.json` beside it has `toolUseId`.
- `elicitation` (an MCP server asks for a form or a link): types only, `sdk.d.ts` 4785. Measure with a small MCP server of your own.

There is no to-do tool for an agent without a terminal (not in `init.tools`), so no to-do list is pinned.

Measured with recordings of the real agent, kept out of the repo. **Copy no recording into a test as it is**: they hold paths and names of this computer; write small made-up lines of the same shape.

## The contract (`core/chat/chat-live.ts`)

The types are in that file and are the contract; a part that needs one changed says so in its report.

- `ChatState` gains `tasks`, `doing`, `turnSince`, `lastTurnMs`, `thinkingTokens`, `context`, `limits`, `effort`; `ChatModel` gains `efforts`; `ChatSetting` takes an effort; a `deny` may carry `words`; an ask may be a form.
- `ChatQuery` / `ChatQueryAnswers` (changes nothing) and `ChatAct` (a click of yours) are closed unions with one path each through protocol, `ChatProcess`, host, pool and route. There is no open-ended "send this request": a page can only ask what is named.

Routes (`chat-routes.ts`, all behind `refuseReason`): `POST /api/sessions/:id/chat/ask`, `POST /api/sessions/:id/chat/do`, `GET /api/sessions/:id/chat/agent?tool=<toolUseId>&after=` (a subagent's conversation as a `ChatPage`; also `?agent=<agentId>` for a workflow's). The host's feature flag for the two is new (`chat-ask`): with a host from before it they answer "restart the PTY host", and everything else of Chat goes on working.

Rules that hold (§1.9), and what is added to them:

- Only named fields are passed on. The hello's account, an MCP server's `config`, `get_settings`: never.
- Ids and names off the wire are checked for shape and length; `messageId` is a UUID; a subagent's file is looked up by listing its folder, never by joining an id into a path.
- `rewind` is the user's: always asked first with what it would change (`ask:'rewind'`), never on an allow list. So are the other acts.
- A form an MCP server asks for says which server asks, and can be declined. Its link is shown whole and opened only on a click, http(s) only.
- Task names, output, summaries, a workflow's labels are the agent's words: text only, terminal codes stripped.
- A file path in the conversation is opened only through the terminal-path routes (§1.5b).

## What you see

**Running now** (over the box). Quiet, one line when folded: "2 running: npm run dev · Explore". Open: a row each with a kind icon, name, what it does now, time, tokens and tool uses, **Stop**; a shell's row opens its output (asked every 2 s while open); a workflow's row its phases and agents. Nothing runs: nothing there. A foreground command that takes longer has **Run in background** on its card. A card of a background command says "running in the background", then how it ended; never "done" at once.

**A subagent's card** opens its own conversation (read-only, live while it runs), with its type, time, tokens and tool uses.

**State.** In the box's foot: a context ring with its percentage (amber from 80 %) opening the breakdown and **Compact now**; plan limits in the same panel with when they reset, and a line over the box when one is at 90 % or reached; model, effort, mode. While it works: "Working · 1m 12s", "Thinking · 2.1k tokens", "Compacting the conversation…", "Claude's API is busy: trying again in 8 s (2 of 10)". After a turn, quietly under it: how long it took. The limits also feed the top bar's meter, which Chat alone left stale.

**Where.** One line at the head of the conversation: repo and branch, the folder (copy, open), changed files (+N −M, opens the Diff tab), the PR with its state, the account when there are several. What the session page already shows right above is not shown twice: look at it first, then add only what is missing.

**The box.** One rounded card: the text on top, a foot with its tools inside. Left: attach a picture, `/`, `@`, saved prompts, dictate. Right: model, effort, mode, context ring, **Send** (or **Stop** while it works and the box is empty). Pictures by the button, paste or drag. `@` suggests files (the agent's own list; asleep, Dirigent's). ↑ in an empty box brings back your last messages. Shift+Tab goes to the next mode. A waiting message has **Edit** and **Take back**.

**Menus of the terminal, as panels here**: `/model`, `/effort`, `/context`, `/usage`, `/permissions` (the rules, read only, and where to change them), `/mcp` (state, reconnect, on/off), `/resume` (pick another conversation of this folder), `/rewind`, `/config` and `/theme` (Dirigent's own settings), `/login` (says where: Settings → Accounts, or Terminal). They open on Enter as any command does.

**The conversation.** Your messages as bubbles on the right; the agent's text plain on the left, at a readable width. Tool calls in a quiet line with an icon, a verb and its object ("Edited `src/a.ts` +12 −3", "Ran `npm test`"); a run of several folds into one ("Read 4 files, searched 2 times"). Failed ones stay visible. Code with its language, highlighting and Copy. File names open the Code or Diff tab. When: on hover, and a day line between days. Find in the conversation (Ctrl+F while Chat has focus). On your message: Copy, **Rewind files to here**. A permission prompt has Allow, Don't ask again, Deny, and **Deny and say what to do instead**; a plan is drawn as Markdown with its own words for the three answers.

**Look.** Calm, one accent, `--cue*` only for what waits for you. The box, the prompts and the running strip share one width and one radius. No layout jumps when something appears. Works in every theme, from 320 px (beside the side pane) up, by keyboard and with a screen reader, and with reduced motion.

## Not here

Switching the Claude account, signing in, and `!` shell commands stay in Terminal; Chat says so where you would look for them. No to-do list (no such tool here).

## Who writes what

One worktree, several builders at once: **write only your own files**; anything needed in another's goes in your report. Ignore a type error in a file that isn't yours. New files are created by "page frame" as empty shells, so nobody waits for another's import.

| Part | Files |
|---|---|
| core | `core/chat/*`, `core/agents/types.ts`, `core/agents/claude/chat*.ts`, `core/pty/*`, `core/usage/*`, `server/routes/chat-routes.ts`, their tests |
| page frame | `ChatView.tsx`, `hooks/use-chat.ts`, `state/chat.ts`, `styles/pages/chat.css` (layout), shared pieces in `src/web/src/ui/`, `server/demo/demo-chat.ts`, e2e, their tests |
| running | `Chat/ChatRunning.tsx`, `Chat/ChatSubagent.tsx`, `state/chat-tasks.ts`, `styles/pages/chat-running.css` |
| state | `Chat/ChatStatus.tsx`, `Chat/ChatContext.tsx`, `Chat/ChatPicks.tsx`, `Chat/ChatWhere.tsx`, `state/chat-status.ts`, `styles/pages/chat-status.css` |
| box | `Chat/ChatComposer.tsx`, `Chat/ChatSuggest.tsx`, `state/chat-composer.ts`, `styles/pages/chat-composer.css` |
| menus | `Chat/ChatPanels.tsx` and one file per panel, `state/chat-panels.ts`, `styles/pages/chat-panels.css` |
| conversation | `Chat/ChatMessages.tsx`, `Chat/ChatTool.tsx`, `Chat/ChatAsk.tsx`, `Chat/ChatFind.tsx`, `state/chat-items.ts`, `styles/pages/chat-messages.css` |

## Done when

Typecheck, lint, format, all tests and the browser tests pass (on Windows: but for the tests that need symbolic links, which this account may not create); each feature above was seen in the demo in light, dark and at 320 px; and the ones that talk to Claude were seen working with the real one: a background command's output and Stop, Run in background, a subagent's steps, a workflow, take back, `@`, effort, context, compact, rewind, deny with words. `chat.md`, `usage.md`, `web-ui.md`, §1.9 and the CHANGELOG say what changed.
