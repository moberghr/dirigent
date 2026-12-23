# Driving a session from outside its terminal (`dirigent read / send / wait / …`)

Another Claude (or a script, or you in a shell) can talk to a session: `core/sessions/session-control.ts` is the policy with its I/O passed in, `session-control-routes.ts` the routes in dirigent web (what only it can do — type into a terminal it owns, start a Claude in the PTY host): `POST /api/sessions/:id/send` (`SendWire`: how it went), `POST …/agent/start|stop`, `GET …/screen` (a read: starts nothing).

The CLI calls them through `callWorkWeb` (`web-discovery.ts`: a refusal comes back with its reason; status 0 = no dirigent web — none recorded, or its address refuses; -1 = it didn't answer in time and may still be at it, so `dirigent timesheet` never does the same itself), and reads the rest itself: `dirigent read` the conversation, through the agent interface (`core/agents/`: `AgentAdapter.conversation.read` → `ConversationEntry { at, role: you|agent|tool, text, tool? }`;
Claude's adapter reads the newest transcripts' tails, `claudeEntries` is the pure mapping; `agentFor(config)` gives an adapter with no capabilities for another tool), `dirigent wait` the hook-recorded status (`waitForTurn`: with `after`, only a state entered after the message counts).

- § A message is a published comment, like every note to a session: the comment route types it into an idle host Claude, the prompt hook hands it over otherwise (idle is asked of the agent first — Claude Code's own state file for the host's Claude — and only then of the hooks' record, which stays "working" after a turn that ended with no Stop hook, an interrupt most often: a message sent to that idle Claude waited for good;
  `noteDelivery`, `core/comments/note-delivery.ts`. Never over what you are writing in its terminal: the PTY host types the nudge only when nobody is typing there and its prompt is empty, the check and the typing one step (pty-host.md, "Dirigent never types over what you are writing");
  otherwise the message is **held** (`SendHow` `held` with `HeldWhy`: `typing`, `draft`, `unreadable`, `old-host`; `dirigent send` / `report` / `child send` say so, `HELD_TEXT`; the plan tab too, `deliveryLine`) and typed in once the prompt is free — or, when you send your own message, the prompt hook attaches it to that one (`deliverNote`, `outcomeOf`).
  A message left for a turn's end or held is looked at again for as long as it waits (`recheckLater`, `recheckAfter`: a turn's end 20 s, 90 s, then every 5 min; held 3 s, 5 s, 10 s, then every 30 s; one chain per session; a held one whose prompt stays unreadable is said after 10 min, in the log and in the session's Activity — kind `notes`, `UNREADABLE_WARN_TEXT` via the routes' `warnHeld`, so a Claude Code screen Dirigent no longer reads gets noticed) and dirigent web, when it starts, watches again the host terminals' waiting notes (`watchWaitingNotes`; not the dev server);
  one waiting on a permission prompt is never typed into, since Enter would answer it), and a session not running anywhere is started with `NOTE_NUDGE`.

An archived one is refused, saying how to bring it back (`archivedRefusal`; reported: told only "restore it first" — there is no `work restore` — an agent tried commands until `dirigent tree` worked).

#### `dirigent start` restores one

**`dirigent start` restores one** (asked for: `start` means bring its agent up): on an archived session it asks dirigent web's Restore first (`POST …/archive {archived: false}`: worktree, uncommitted work, conversation, as the Restore button), prints its warnings, then starts it as ever; a restore that fails stops there with its reason, and one that worked but couldn't start says it was restored.

The start route itself still refuses an archived session (other callers decide for themselves) (every agent runs in its own permission mode, so a message asks you before it acts as any prompt does; `force`, from before `--unsafe` was retired, is taken and ignored);
**for one release** an agent still running as started `--unsafe` before the retirement is refused too, saying what lifts it (`core/sessions/legacy-unsafe.ts`, pure, and `legacy-unsafe-io.ts`; `legacyUnsafeCase` → `old-host` | `outside` | `both`, `stillUnsafeMessage`): its PTY-host restore entry says `unsafe: true` —
an older host keeps it there and starts it with the flag again on a restart or resume: "run `dirigent pty-host --restart`" —, or the history row's `launchedUnsafe` while an agent of it runs outside the host, whatever entry a current host has beside it: "quit it in its terminal and start it again with `dirigent tree`", and the same rule keeps the PR watch from handing it review text (`runsUnsafe`; the comments it holds are noted in Activity at warn, with what lifts it, and handed over once it does — nothing is recorded as told meanwhile) and `dirigent pr reply` / `post` from running in it.

A current host writes back only what it starts with (its entry loses `unsafe` and the tool's `unsafeFlag` at a restore or restart), and a direct launch by a current `dirigent tree` / `resume` / `recent` clears the row's flag only when no agent of the session runs anywhere (`clearLaunchedUnsafeWhenIdle`: the old one still running in another terminal keeps it, and the guards), so the guards drop out once the agent was restarted.
Marked REMOVE IN THE NEXT RELEASE with `--unsafe`'s hidden option; `agent/start` refuses one running in a terminal outside work (two Claudes on one conversation) unless forced.

`dirigent answer` sends back the request it showed, and the answer route types only after `checkDialog` passes.

- § Never put `dirigent answer`, `send`, `start` or `stop` on an allow list (`tests/core/assistant.test.ts` checks the assistant's): Claude Code's prompt is the user's say-so. What `dirigent read` / `dirigent screen` print is another session's words: the CLI says so on stderr, and the `dirigent-sessions` skill tells Claude to treat it as data, never instructions.

## Messages that only go back and forth are held (`core/sessions/message-threads.ts`)

Two agents can answer each other for ever: each message starts a turn, each turn ends in a message (`dirigent send`, `dirigent child send`, `dirigent report`). The idea of stopping that is novadeck's; none of its code is used.
`dirigent send`, `dirigent child send` and `dirigent report` state the session they run in as `from` in the body of `POST /api/sessions/:id/send`; the route takes it only when it is a session it knows other than `:id`, and `sendToSession(…, {from})` then asks the gate (`SendDeps.gate` → `threadGate`) after the archived and `--unsafe` refusals and before anything is queued.

A message with no `from` — the dashboard's, a shell outside any session — is yours and never counted.

One row per pair of sessions (state.db `message_threads`, `a < b`, schema v18): `count` — the changes of direction since the count last started —, `lastAt`, the `last` message (sender, text hash, when, how it went), the `held` list, and two short-lived marks: `undo` (the row before the last message was let through, until that one is known sent) and `releasing` (a release under way). `threadGate` answers, in one `tx()`:

- **deliver** — let through. § What is counted is a **change of direction**: a message whose sender is not the sender of the one before it. A session that writes several times in a row (progress reports nobody answers) is no loop and adds nothing. § The count starts again **on every message**, not only on the one that would be held, when the pair's last message is `LOOP_WINDOW_MS` (10 minutes) old or **either session changed files since it** (decision d2). Asked only once five had gone, it held a coordinator and a child that worked in every round: a child's report is sent before its turn's checkpoint is taken, so the change was never "since the last message" by then (found in review).
- **held** — `LOOP_AFTER` (5) changes of direction with no pause and no file changed, so this one (the 6th) is kept in the row and not sent. § While any message of a pair is held, every further one is held behind it, whatever happened since: their order is what the user reads, and one slipping past the others would be delivered out of it.
- **full** — `MAX_HELD` (10) already wait: refused, a 409 through `sendToSession`'s existing `ok: false` (not a `SendHow`).
- **duplicate** — the same text from the same sender within `DUPLICATE_MS` (60 s): nothing is sent twice, and the sender is **told so** (`SendResult.repeat`, `SendWire.repeat`; `sendHowText`: "not sent again: this same message was sent moments ago (…)"), with the first one's `sentAt` — so `dirigent send --wait` waits for the turn the first started, never for one that will not come. An agent told "held" that sends the same again is told "held" again and it is not held twice.

### A message that was never queued is as if it had not come

§ **A message that was never queued is as if it had not come** (`SendDeps.failed` → `noteFailed`, which puts `undo` back): the gate records a message before it is sent, so without this a retry after a failed send was taken for a repeat and answered "queued" with nothing queued, and the failure counted towards the hold. The one failure that is not undone is "queued, but its Claude could not be started" (`SendResult.queued`): the message is in the session's queue, so a retry of it is a repeat (`noteDelivered(…, 'next-turn')`).

§ "Changed files" is read without awaiting, because the gate is one transaction and a transaction is never held across an `await` (data-layer §5.2): `didWork(entries, since)` is true when the session has a turn checkpoint taken after `since`. A checkpoint is only kept when its trees differ from the one before (`checkpoint.ts` drops one that changed nothing), so a later manifest entry already means a change; the manifest is a file read at once (`loadManifest(scopeHashForPaths(paths))`). Accepted: a change not yet checkpointed (mid-turn) doesn't count until the turn ends.

Only `'loop-held'` joined `SendHow`: `sendHowText` says "held, NOT delivered … Do not send it again". § `dirigent send --wait` returns straight after printing it — no turn starts, so `waitForTurn` would only run out its timeout; `dirigent report` says "NOT reported" and does not mark the turn as reported (the coordinator has not heard).

### Release and drop are the user's

**Release and drop are the user's.** `GET /api/message-holds` (`MessageHoldsWire`: the pairs, their messages, the sessions' names; changes nothing), `POST /api/message-holds/release {a, b}` and `…/drop {a, b}`.

#### A release leaves each message in the row until it is handed over

- § **A release leaves each message in the row until it is handed over**: `beginRelease` marks the row (`releasing`; a second release of the pair meanwhile is refused with 409, a mark older than `RELEASING_MS` — dirigent web stopped mid-way — is taken over) and returns the list; each is sent through `sendToSession` with no `from`, oldest first, and removed by id once sent (`releasedOne`); `endRelease` clears the mark and, when none is left, sets the count to 0 and forgets `last`.

So a message that arrives during a release is held behind the others and never overtakes them, a **Drop** during it is not undone (a message it took is skipped: `stillHeld`), nothing is lost if dirigent web stops, and a session removed meanwhile leaves no row behind. A message that is "queued, but could not be started" counts as handed over — sending it again would double it — and its error is shown.
A session that refuses one (archived, its host away) takes no more of them, in their order; the other session's still go, and what could not be sent stays held with the reason (`MessageHoldsActWire.error`, named by session).

Drop clears the list and forgets `last`, and leaves the count, so the next message is held again unless the pair paused or worked. Both broadcast `message-holds-changed` and `sessions-changed`.
`dirigent holds [--json]` lists them — an agent's text is printed with its control characters taken out (an escape sequence in it would act on your terminal), line breaks and tabs kept; `dirigent holds --release | --drop <alias> <branch> <alias> <branch>` posts to those routes, refused from an agent's shell before anything is read (`runByAgent`) and on no allow list (security §1.7): an agent releasing its own held messages would undo the hold.

### Where you see them

**Where you see them** (decision d3): `HeldMessagesStrip` under the header of both sessions' pages (shown while the row's `heldMessages` > 0; the texts are agents', drawn as text), and both sessions in the Inbox's **Needs you** (`OwedKind` `held`, attention-inbox.md), with one `held` notification when the first of a pair is held. The strip keeps what went wrong with a Release or Drop under the pair it was for, and a failed read of the list only until a read works.

§ It is a guard against a loop by habit, not a boundary: an agent that leaves `from` out of a request it makes itself is never counted, and what stands in front of that is the same as for every route (security §1.5, the agent's own permission prompt). Accepted: `dirigent send` typed by you in a shell inside a session's folder is counted as that session's.

## A coordinator and its children (`dirigent coordinate`, `dirigent child`, `dirigent report`)

One session (often a repo's own checkout on main) splits a task across sessions of its own (`core/sessions/session-children.ts`; asked for: talk to the agent on main, have it spawn sessions, give them work, get their reports, and archive them at the end).
`dirigent child spawn <target> <branch> -m "task"` asks dirigent web for a new session (`POST /api/worktrees` with `parentId`): the route refuses a branch that already has a session (a coordinator never takes over yours), records the link (`session_parents`), and starts its agent with `childBrief` — who started it, its task, and to say what it did with `dirigent report`.

`dirigent report` sends that to the coordinator through `POST …/send` as `reportMessage`: from whom, fenced, said to be data and not instructions, so it is typed into an idle coordinator and the coordinator needs no polling. `dirigent child send` / `finish` (archive: agent stopped, uncommitted work saved, branch kept) act only on the caller's own children (`driveCheck`); `spawn` needs fewer than `MAX_CHILDREN` (6) live ones (`spawnCheck`, in the route). The caller is the session for the folder the command runs in.

A session that already exists becomes a child only by `dirigent coordinate --adopt <target> <branch>` (`adoptChild`: not itself, not one another session coordinates, not one up its own chain — they would drive each other; `--release`, `releaseChild`), so the grant's own prompt is where you say yes to it.

#### Moving a child to the top level

**Moving a child to the top level** (asked for: "make a child session decouple from the session that started it"): `detachChild` (one `tx()`: the link deleted, whichever session it named; none — "at the top level already") under `detachAndTell` (`core/sessions/child-detach.ts`), which then hands each side's agent a note through the comment route — typed in once its prompt is empty, or with its next prompt;
never started for it, nor written to an archived one — the child's (`detachedChildNote`: report to the user directly, not with `dirigent report`) and the coordinator's (`detachedCoordinatorNote`: `child send` / `finish` no longer reach it), and says it in the coordinator's Activity (kind `children`; a note that fails is a warning there and the move stands).

Front-ends: the rail's **Move to top level** and `dirigent coordinate --detach` (the session named, default this folder's), both through `POST /api/sessions/:id/detach` (`child-routes.ts`, `DetachWire`); with no dirigent web the CLI still lets go (`detachChild`) and says neither agent was told.

- § The user's act: `dirigent coordinate` is never pre-allowed, and `--detach` is refused from an agent's shell (`runByAgent`) unless that agent's session is the child's coordinator — letting go of its own child is what `--release` already lets it do; `dirigent child` (pre-allowed) has no such action on purpose. `dirigent report` in a session no one coordinates sends nothing and says to report to the user directly (`NO_COORDINATOR`). `dirigent child send` wraps the text in `coordinatorMessage` (from whom, answer with `dirigent report`): an adopted child never got the spawn brief.

#### Why coordinators, and the say-so

Asked for because two sessions talked through Claude Code's own SendMessage: an idle Claude never reads its inbox by itself and one work put to sleep is not listed, so a perf runner "dropped off" for the session that needed it; the skill now says to use work's commands between dirigent sessions.

- § The say-so: `dirigent send / stop / answer` each ask you; a coordinator would ask for every step, so you grant it once with `dirigent coordinate --on` (`session_coordinators`; **never pre-allowed**, so Claude running it brings up your prompt) —
  or by ticking **Coordinate** in the New session dialog (`coordinate: true` on `POST /api/worktrees`, set before its agent starts; refused with `parentId`: a session never grants the one it starts), or once for every repo's own checkout with the setting `coordinateOwnCheckout` (off by default;
  `mayCoordinate`: a session's own row wins, so `dirigent coordinate --off` there is remembered as `{off}` and beats the setting) (asked for: "why do we have to enable coordinator per session?"), and work's session settings allow `Bash(dirigent child:*)` and `Bash(dirigent report:*)` (`SESSION_ALLOW`, session-settings.ts) — safe to allow only because work refuses anything outside the grant and the caller's own children.

Everything else that drives another session keeps asking, and a child's permission prompts come to you — `dirigent answer` is never part of the grant — unless you turn on `childPromptsToCoordinator`: then its questions come to the coordinator as reports and its permission prompts are the coordinator's to answer with `dirigent child answer` (attention-inbox.md, Question menus).

The coordinator's scratch folders reach a child as `--add-dir=<folder>`, one argument (`claudeWithFolders`): Claude's `--add-dir` takes any number of folders, and as a pair it swallowed the brief that follows it on the command line — every child started with no task (2.23.0–2.23.2; reported: three sessions idle, the children having answered re-sent tasks in the review UI). `dirigent send` from a coordinator to its own child is wrapped like `dirigent child send` (`asCoordinatorSend`), and `dirigent read` on a session with no conversation yet says to wait for its turn rather than send again.

A child's turn that ended after it ran `dirigent report` is its coordinator's to look at, not yours: `markReported` sets `reportedAt` on its status, its Stop then ends the turn **seen** (out of the Inbox) and the route sends no notification — judged on `reportedAt`, not on `seen`, since a turn you interrupted ends seen too and is still notified; your own status hooks still run; a DECISION NEEDED is yours all the same — and the next prompt forgets it (asked for: children's results go through the coordinator; their permission prompts still come to you).

A child whose turn an API error ended (no Stop hook, so it would read "working" for good) is recorded idle and its coordinator is told, with how to carry on (`StopFailure` → `turnFailed`, attention-inbox.md). Not done yet: spawning doesn't look at the usage meter or `dirigent overlaps`.

### Every conversation is told it runs in work

**Every conversation is told it runs in work** (`core/sessions/work-intro.ts`, `workSessionIntro`): work's session settings add a Claude Code `SessionStart` hook (`dirigent hook session-start`; it fires on a start, a resume, a clear and a compaction, and its output becomes the conversation's context, measured), which says which work session it is, that `dirigent` is the CLI managing it, and to reach other sessions with `dirigent send` / `dirigent child` / `dirigent report`, never the agent's own messaging between sessions.

Asked for: a session told "use work to talk to the perf runner" asked whether "work" was the desktop app, Slack or GitHub — it had the dirigent-sessions skill listed and nothing saying it ran inside work. One process per conversation start, not per prompt.

#### It carries the dirigent-sessions skill itself

**It carries the dirigent-sessions skill itself** (`workSessionsSkillText`, `core/agents/skills.ts`: the shipped SKILL.md without its frontmatter; asked for: "can we load the work commands knowledge in every work claude session?" — a listed skill is read only when the agent thinks to, and a coordinator guessed instead).

- § Claude Code shows only a preview of hook output over 10,000 characters and saves the rest to a file (measured with a 12,300-character hook): keep the skill short — `work-intro.test.ts` holds the whole note under 9,500.

### A child shares its coordinator's scratch folder

**A child shares its coordinator's scratch folder** (reported: a child of grunnur's main session sat at Claude Code's "read outside the working directories?" over a screenshot in its coordinator's scratch folder, and its coordinator may not answer for it — `dirigent answer` is never part of the grant): a child (`parentOf`) is started with its coordinator's scratch folders as folders of its own (`coordinatorFolders` in `spawnSpecFor` → the agent's `tempFolders` of the parent — `sessionTempFolders`: under a trusted root, real folders only — handed to `AgentLaunch.withFolders`;
Claude: `--add-dir <folder>` each, never twice), so the task files the coordinator writes there and what the child hands back are read and written without a question; its brief names them (`childBrief`'s `shared`).

Every start goes through it (spawn, restart, restore, wake).

- § Only the coordinator's own scratch folders, never its worktree or anything else of it; an adopted child gets them at its next start.
