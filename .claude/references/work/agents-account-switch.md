# Agents: switching sessions to another account

Part of `agents.md` (the adapter interface). What an account is, the Accounts page and the login terminal are in `agents-accounts.md`. The security rule is §1.7b (`.claude/rules/security-agents.md`).

## The switch

**The switch** (`dirigent account switch`, ⋯ → Claude account… / ⇧C and the rail menu, `POST /api/sessions/:id/account {to}` → `AccountSwitchWire`: `switched` | `recorded`, and `interrupted`; `GET /api/accounts` → `AccountsWire`): refused — archived session, unknown or not-logged-in account, the one it is on, a Claude running in a terminal outside the host (400/409 with the reason);
not running in the host: the conversation folders move and the account is recorded (`recorded`: its next start uses it);
running in the host: halt → move `projects/<encoded cwd>/` for each folder it runs in (transcripts, subagents, memory) into the new account's `projects/`, merging → record → resume in place with the new env (`switched`; the terminal stays attached) — **at once, working or waiting on you too** (asked for: a switch used to wait for the turn to end, so a session whose limit ran out stayed on the old account; the switch is what you ask for when the account must change now): its turn is interrupted.

### The turn it interrupted is continued

**The turn it interrupted is continued** (asked for: "send continue after the switch is done" — "just interrupted ones"): work waits for the restarted Claude to say it is at its prompt (Claude Code's state file for the host's process, `continueWhenReady`, every second up to a minute) —
one that started after the switch stopped the old one (`restartedReady`, `since`: the host's process list and the agents' states are seconds old, so the old Claude, idle at its prompt, was taken for ready 13 ms after the restart, and the note's line was typed into a Claude Code still starting: its Enter lost, the line left in the prompt to go out with your next message) — and then sends `continue` the way `dirigent send` does (a published note, typed in);
not awaited, so the switch answers at once; the answer says `continued` (the toast, `dirigent account switch`, the switch-all summary: "told to continue") and Activity notes "told it to continue", or a warning saying to send it a message when it never got ready.

When the `continue` note is held because its prompt isn't free (you are writing in its terminal: `FollowUp.held`), it says that it is queued and why (`HELD_CONTINUE`) instead of "told it to continue". It goes in once the prompt is free, or with your own message. An idle session whose turn finished is left alone; one whose turn an API error had stopped is not (below, **A turn the limit stopped**).

Interrupted is what the agent or its status says (`interruptedBySwitch`: mid-turn or waiting on you), never its terminal printing, which a restart's wait counts: an idle Claude repaints when its terminal is resized and redraws on a focus change, so opening its terminal or the switch's menu made every idle session "interrupted" (reported: "whenever i change claude account, i get a message typed into terminal"). Without `carryOn` (the CLI's switch with no dirigent web) the answer and the Activity note (`INTERRUPTED`) say to tell it to continue, as before. `busy` only decides that line.

### The move never loses a file; shared folders

A move that fails puts back what it moved, keeps the old account and resumes on it; a rollback that fails too is said with what is stuck where (the answer and the Activity note).

**The move never loses a file**: a rename, or across volumes a copy and then a delete; a delete that fails part way (a file in use) copies back into the source what it took, never over what is still there, before the copy goes — should that fail, the copy stays: each file in at least one place, never none (undo goes the same way).

**Shared folders**: refused before anything stops (`stays on X: a Claude outside this session runs in <folder>`, `othersRunningIn`) while any live Claude of any account other than this session's own PTY runs in one of the folders it would move; a session on a repo's own checkout (`isOwnCheckout`) moves only its own conversation — per folder, the newest `<id>.jsonl` (the one `--continue` resumes) and its `<id>/` folder (`onlyLatest`) — never the folder's other conversations or `memory/`; a worktree session moves the whole folder.

Nothing waits, so there is nothing to show as pending or to cancel (the `accountPending` chip and **Cancel the switch** went with the queue); a second switch asked while one is being done is refused. A switch that fails fails its Activity run (`accountSwitchNote`), so the Activity dot lights. An older host (no halt/resume, `agentEnvApplied` missing) is stopped and started instead (`stopped`).

### A switch and an agent restart; refusals; where it is offered

**A switch and an agent restart** (`dirigent restart`, Restart agents) never restart one agent twice (`core/sessions/account-switch-link.ts`): a switch drops an agent restart waiting for the same turn (`cancelRestart`, said in Activity), and an agent restart asked for while a switch runs is folded into it (`RestarterDeps.foldedInto` ← `restartsAnyway`: answered as `later`, never queued).
The refusals before anything stops (archived, no accounts, unknown, not logged in, one already waiting, the same account, running outside) are one pure function, `switchRefusal` (`core/sessions/account-switch-rules.ts`), shared with the demo.

Claude account… is offered for every live session of an agent with accounts (`canSwitchAccount`, `accountAction`, `state/accounts.ts`); with one account its dialog says so and offers **Add another account…**, which opens the Accounts page's Add form (as does New worktree's account pick).

## Every session to one account

**Every session to one account** (asked for: an account ran out, and each session had to be switched by hand): `dirigent account switch --all --to <name> [--from <name>]` and the Accounts page's **Move all sessions here** on an account's row (offered while live sessions are on other accounts and it is logged in: `sessionsElsewhere`) —
`POST /api/accounts/:name/sessions {from?}` (`AccountSwitchAllWire`), `switchAllSessions` (`core/sessions/account-switch-all.ts`): every session that isn't archived and isn't on it already (`sessionsToSwitch`), one after another through the one-session switch, so each is restarted on it (at once, mid-turn too) or recorded for its next start; one that is refused is said and the rest still go (`switchAllSummary`: "4 sessions moved to admin: 3 restarted on it, 1 on its next start; 1 refused. 1 was mid-turn: tell it to continue").

An account nobody knows is one 409. Only dirigent web does it (it drives the terminals): with none running the command says to start it.

## A turn the limit stopped is carried on by the switch

**A turn the limit stopped is carried on by the switch** (reported: the default account hit its usage limit, Move all sessions here moved three sessions whose turns had stopped on it — restarted, their owner question answered — and none was told to continue: they sat at "Stopped on an API error (rate limit). Its turn didn't finish"; getting past the limit is the main reason to switch).

The StopFailure hook (`turnFailed`, `commands/hook.ts`) records the error's kind on the stop (`StatusEvent` `stop.failed`, `failedKind`: Claude Code's word, `unknown` when it gives none) and the status row keeps it as `failedTurn` — only on the row that stop wrote: every other event makes a row without it (a prompt you typed, a later turn's start or end, an answer, a dialog), while what changes no turn keeps it (the idle nudge, `markAgentStopped`, `markAgentEnded`, `markSeen`).

A switch reads it before it stops anything (`AccountSwitchDeps.failedTurn` → `failedTurnToCarryOn(row, shownState)`: the row still idle with `failedTurn`, and shown idle too — a turn its hooks missed, read from its transcript, means something newer ran); a session the switch interrupts is an interrupted one and isn't asked.

**Which errors** (`CARRY_ON_ERRORS`): `rate_limit` and `billing_error` (the old account's limit or credit — what a switch is for), `authentication_failed` (the new account is another login), and the passing ones, `server_error`, `overloaded`, `unknown` (a network error) — not the account's, but the turn didn't finish for no fault of its own and the switch has just restarted it anyway; at worst one more request fails the same way and is recorded the same way.
Not `invalid_request` or `max_output_tokens` (the same turn fails the same way again; what to do instead is yours), nor a kind not listed (a newer Claude Code's).

**Running in the host**: the same follow-up as an interrupted turn — after the restart, after the owner question, `continue` through the comment route, so the host's prompt gate holds it behind a draft (`carryOn(…, { interrupted: true, failed })`);
the answer says `continued` and `stoppedOn` ("the usage limit", `failedTurnWords`; `AccountSwitchWire.stoppedOn`, the toast `switchText`, the switch-all summary "N had stopped on an API error: told to continue"), Activity says "its turn had stopped on the usage limit: Dirigent tells it to continue once it is ready" and then "its turn had stopped on the usage limit: told it to continue" (or queued and why, or couldn't), and the debug log's end line ", its turn had stopped on the usage limit, told to continue once ready".

**Not running** (asleep: idle sleep puts a Claude away 10 minutes after its turn, so most sessions the limit stopped are asleep by the time you switch): its next start carries on, rather than only a line in its Inbox row — that start is yours (opening it, `dirigent send`/`start`), and the turn is the one you switched to get past; a line would leave you to visit each session and type the same word. It is part of **the follow-up a switch leaves for a session's next start** (below).

In both cases `continue` is typed only while `failedTurn` is still on the row (`FollowUpIo.stillDue`: a message of yours that woke it, or that you typed first, carried the turn on, and nothing more is sent). A follow-up that couldn't be written says "send it a message when you start it, to carry on" instead (`stoppedOn` without `continued`).

## The follow-up a switch leaves for a session's next start

**The follow-up a switch leaves for a session's next start** (reported: straumur feat/webhook-admin, recorded for its next start by Move all sessions here, opened 51 s later, sat at "This session belongs to another account" — that time inside the consent's 10 minutes, and answered by hand before the 5-second watch got to it; but any start after those minutes, the usual case for a session asleep, had no consent at all, which lived only in dirigent web's memory).

A switch of a session not running in the host (`recorded`) leaves `WorktreeSession.switchFollowUp { to, at, failed? }` on the session's own record (`AccountSwitchDeps.awaitStart` → `setSwitchFollowUp`, history.ts; the CLI's own switch with no dirigent web too) — kept until its next start however late, across restarts of dirigent web;
another switch drops it (`setSessionAccount`). dirigent web's 5-second startup-question tick (`followNextStarts`, not the dev server) looks at the host's terminals: every start goes through the host (opening it, `dirigent start`, a message to it asleep, a wake, a restore), so that is where any of them shows.

For a session with a follow-up whose agent started after `at`, on the account it was switched to (`nextStartFollowUp`, pure: `wait` for an agent from before, `drop` on another account), it is taken once (`takeSwitchFollowUp`, only the one made at `at`), the owner question's consent is granted again from now (`grantOwnerAnswer`: 10 minutes, the same §1.7b checks) and the same follow-up runs as after a restart (`followSwitch`, `since` = `at`): the question answered when it shows, and `continue` when `failed` is still its last turn (`failedTurnToCarryOn`, `stillDue`).
Not due (on another account): dropped, said in the debug log.

## A switch leaves a trace in the debug log

**A switch leaves a trace in the debug log** (asked for: the desktop window went black during a Move all sessions here, and `~/.work/debug.log` said nothing of the switch).

Every line starts `account switch`: a move of all says its start (`(move all to <to>[, from <from>]): starting: N sessions, one after another: <label> (on <account>), …`), a session whose switch threw past the switcher, and its end (the same summary the page shows);
each session's switch, single or one of a move of all, says its start (from, to, and whether its agent runs in the PTY host — stopped and restarted — or is only recorded for its next start) and how it ended (`switched` / `recorded`, entries moved, its turn interrupted, told to continue; or `refused (<status>): <why>`); and every Activity note of the switcher goes there too (`createAccountSwitcher` wraps `note`), so the follow-up's lines — the owner question answered Copy … and continue, or not and why, told to continue — are in the log as well (`warn: ` marks a failure).

The log is `AccountSwitchDeps.log` and `switchAllSessions`' `log` (dirigent web: `debugLog`).

## A switch to a different login: "This session belongs to another account"

**A switch to a different login: Claude Code's "This session belongs to another account"** (reported on 2.1.345: after `default` → `admin` and back, two different logins of one organisation, the session's terminal showed it). Claude Code stamps a conversation with the login that started it (`session-owner` lines in the transcript) and asks when another login resumes it: **Exit Claude Code · Change login · Copy to <login> and continue**.

Measured on 2.1.345 (a conversation of the default login moved into `admin`'s `projects/`, as a switch does, and `claude --continue`d there in a real terminal): it shows **as soon as the conversation is resumed**, before any message, with the cursor on **Exit**; typed letters don't move it, and Enter or Esc there ends Claude Code.
That is why the old follow-up never typed into it: Claude Code's state file says `status: "waiting"`, `waitingFor: "dialog open"`, not idle, so `continueWhenReady` timed out ("it didn't get ready in time") and the session sat at the menu. Copy opens a second step, "Copy this session to <login>?"

(Continuing … shares its history … its organization's admins may be able to read it), **Continue · Go Back**, cursor on Go Back. Continue makes a **new conversation** (a new id, its header "(Branch)") owned by the new login, with "Copied to <login>. The original stays with the account that started it."; the original is left as it was (Claude Code appends a `cost-state` line to it on exit). A message typed after that goes out.

**The next `--continue` resumes the copy** (the newest transcript; measured: no question again), so a later restart, restore or wake carries on the copy, and work's readers (newest transcript of the folder) read it.
Asked for: "we said we want to move accounts, so we should work around it, we know the risk, we did it intentionally" — **a switch you ask for is your say-so to carry the conversation over**, and Dirigent answers it (`core/sessions/account-switch-owner.ts`; Claude's reader `claude/owner-question.ts`, `AgentInput.ownerQuestion`: the step on screen, the login it names, and the one key toward the carry-over).

A switch that is recorded (moved, or recorded for its next start) grants a consent for that session and that account for 10 minutes — and one recorded for its next start gets it again at that start, however late (**The follow-up a switch leaves for a session's next start**, above) (`AccountSwitchDeps.consent` → `OwnerAnswers.grant`, with the target's `readAccountIdentity`).

After the restart the follow-up (`followSwitch`, every second up to a minute; run for **every** restart now, idle or not — `carryOn(id, since, { interrupted, to })` → `FollowUp { copied, continued, unanswered? }`) answers the question when it shows, then, only for an interrupted turn, sends `continue` once the restarted Claude is at its prompt — never while the question shows (Enter there is Exit) —
and watches 15 s more: a version that asks at the first message instead (what the report's "so nothing was sent. Send a message to choose which account to use" suggests; **not reproduced** on 2.1.345) has its question answered and `continue` typed again, since the message that opened it wasn't sent.

Afterwards, within the consent, the startup-question watch (every 5 s; for a consented session it reads the screen after a turn too, `StartupTerminal.watch`) answers it when it shows — the first message to an idle session, or the next start of one that wasn't running. Each answer is noted in Activity (`followUpNotes`: "Dirigent answered "Copy … and continue" (you asked for the switch)").

### When Dirigent picks Copy, and never otherwise

- § **When Dirigent picks Copy, and never otherwise**: only for a session a switch it performed just moved (one session, `switch --all`, Move all sessions here), within that switch's consent (10 minutes, and spent once answered), only while the session still records the account it was switched to, only while the screen shows exactly that question (`claudeOwnerQuestion`: the title, "Logged in as", Exit, Change login and Copy in that order, the Copy option naming the same login as "Logged in as", the footer last, a cursor drawn —
  near-misses are refused in `owner-question.test.ts`), and only when the login it names is the target account's (`loginMatches`: email case-blind, organisation when both say one; unknown identity: the screen's own check only).

One key at a time, the screen read again before each (`answerOwnerQuestion`, at most 10 keys, one answer per session at a time): Down to Copy, Enter only while the cursor is on Copy; Up to Continue, Enter only while the cursor is on Continue. It never chooses Exit, Change login or Go Back, never answers that question for a session no switch moved, and never edits Claude Code's transcripts or config to avoid it.

When it can't answer (another login, a screen that changed, a terminal it can't read or write, the window passed) the question is the session's status **needs you** with "Claude Code asks whether to copy this conversation to the login it now runs on: answer in its terminal" (`claudeStartupQuestion` → `OWNER_QUESTION`, like the trust question; the Inbox and a notification), and Activity says why it wasn't answered (warn).
The switch dialog says so when source and target are known to be different logins (`copyNote`, `differentLogins`), as does Move all sessions here's tooltip when some of its sessions are (`moveAllCopies`).

Not measured: whether a switch back to the first login (the copy now owned by the second) asks the same — it should, and is answered the same way.
