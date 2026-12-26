# How a session's status is shown

The status icons, and where a status comes from when no hook gives one. Hooks, the Inbox and notifications are in `attention-inbox.md`; the rail's rows in `session-navigation.md`.

## Status for a tool with no hooks

**Status for a tool with no hooks.** For a session whose PTY runs another tool (`aiCommand`, e.g. opencode; `PtyInfo.tool` and `PtyInfo.signal`, additive), nothing reports turns, so `statusFromOutput` (`core/pty/output-status.ts`, pure) first reads what the agent says in its output (`PtyInfo.signal`: OSC 7501 or OSC 9;4, `core/pty/stream-status.ts`; terminal-rendering-queries-and-status.md, "Status from the stream"), and else one from the host's `lastOutputAt`: working while it printed in the last 10 s, idle after (seen — output can't tell a finished turn from a question).

It applies only when no hook status exists, in `/api/sessions` (the pool's refresh) and `dirigent sessions`.

## A question before the first turn

**A question before the first turn** (reported: a session started with a prompt sat at Claude's "do you trust this folder?" for an hour and nothing said so): no hook runs before a turn, so `core/status/startup-question.ts` reads the screens of the host's terminals that have had no status recorded since they started (`ptyTerminals()`, every 5 s in dirigent web, each screen again only when it printed since) and asks the agent's adapter what is there (`input.startupQuestion`;
Claude: `claude/startup-question.ts`, the dialog's two answers among the screen's last lines, so a conversation that mentions it isn't one).

Found: the session's status is needs-input with what it asks (`sessionWire`'s `startupQuestionFor`, over whatever was recorded), so it is in the Inbox's Needs you, and a notification goes out once. Gone once it prints and the question isn't there, a turn is recorded, or its terminal ends.

- § work only reads the screen: it never answers the question.

## Status icons

**Status icons.** Every view shows a session's status as one icon per `DisplayKind` (`StatusIcon.tsx`: "!" disc = needs input, check disc = done (the Inbox's Done section only: everywhere else a finished turn you haven't looked at is the second signal, below), turning arc = working (the whole `<svg>` turns, in its own layer, from a wall-clock phase —
`spinPhase`: reported on macOS, WebKit started an arc animated inside the svg over on every update of its row, and a redrawn one now carries on in step), the same arc in teal = in background (its turn ended and a background agent it started is still at it — its prompt free; `background`, from `EffectiveStatus.background` / `SessionAttention.background`: the state stays `working`, so the Inbox, ranks and notifications don't change;
`what` is the agent's own description, in the rail's tooltip), grey arc = archiving / restoring, grey "z z" = asleep (its Claude stopped while idle by idle sleep or `dirigent stop`, and not run since: `SessionWire.asleep`, `isAsleep`, from `SessionStatus.stoppedAt`; opening it starts it again), grey struck-through folder = folder gone (`gone`, "Folder gone": its folder isn't on disk — removed outside work, a drive not mounted — `SessionWire.folderGone`, `sessionFolderGone`, `core/sessions/session-folder.ts`, never on an archived one;
in place of asleep and idle, never over a Claude still working or asking you; the Sessions header counts it as stale; reported: it read "Asleep" and its tab tried to start Claude there), ring = idle, pulse = active, ring + dot = open, moon = stale), coloured as the old dots were; it keeps the `wd-rail-dot wd-rail-dot-<kind>` class names views and tests find a status by.

### Two signals

**Two signals** (reported: a session with a reply to post read Idle and stayed out of the Inbox): the icon says only what its Claude is doing;
what waits on *you* about it is the second, `owedToYou` (`core/status/attention.ts`: a finished turn you haven't looked at (`turn`, first — reported: Done took the icon, so an asleep or idle Claude read blue), replies to post, review threads with no answer, a PR conflicting, failing its checks or ready to merge), shown as a badge at the right of the rail row's second line —
blue "review" for a turn (`owedClass`, `wd-rail-slot-owed-turn`), pink for the rest ("1 reply", "2 threads", "merge", "CI", "conflict", "+1" for more; all of them in its tooltip, `owedBadge`, `session-view.ts`), beside the status in the Sessions table, as the header's Needs you line (`prNeedsLine`, the same list with each PR named, a turn left out: it's GitHub's) and in `dirigent sessions` (`view.needsYou`).

Whatever its Claude is doing. With none, that place says "snoozed", or "in review" (`waitingOnOthers`) when its PR waits on reviewers or checks (`railStatus`, `state/rail-row.ts`); the first line's slot is always a time.

### A rail row

A rail row is the same two lines for every session, the open one too (session-navigation.md, A rail row): icon, name and a time;
then its project (and branch, when you named it), that status, and a dot per PR, right-aligned (`RailPrMarks`, `railPrMarks`: coloured by that PR's stage, as its pill is elsewhere — green ready, red conflict / failing / changes asked, a ring for a draft, purple merged; at most five, then `+N`: a group whose backend merged while its frontend is in review shows both, the stage's `prs` listing merged ones after the open;
a click opens the PR; from the PR watch's stage, else the dashboard's PR list — the watch holds one PR per repo (`gh pr view <branch>`), so a second PR from the same branch, into another base, is added from the list as a plain mark, there and in the header: `prsBeyondStage`, `pr-stage.ts`; the list is matched by the session's branch or one a repo of it has checked out now, `prsForSession`).

Where it stands is the session header's; the rest (until when it's snoozed, what it waits on, its PRs by number with where each stands, notes, where its Claude runs) is in the row's tooltip (`railDetails`); never the +/− lines, which are the Diff tab's.

## Status without hooks

**Status without hooks.** A session whose Claude has not taken a turn since the dashboard's hooks went in shows transcript activity only (`displayStatus`, `state/session-display.ts`): Active ≤ 30 s, Open ≤ 5 min, Idle within a day (`recent`), Stale after that. "Last active" everywhere is `lastActiveAt`: the newest of the hook update, Claude's last write and the `dirigent tree` entry.
