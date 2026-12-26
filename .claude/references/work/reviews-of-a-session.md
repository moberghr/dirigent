# Reviews: a session's own changes

Part of `reviews.md`; it reuses that tab's views and `reviews-how-one-is-prepared.md`'s `buildReview`.

## From a terminal (`dirigent review session`)

**A session's own review from a terminal** (`commands/shared/review-session.ts`): `dirigent review session [target] [branch]` reads it (state.db; default this folder's session, so a coordinator can read a child's); `prepare` (`--repo`, `--also`, `--wait` polls the GET every 3 s until it is not `running`, `--timeout`, exit 2 when it runs out), `send [--id …]`, `dismiss <note> [--undo]` and `recommendation [-m decision]` are the Review tab's buttons over `session-review-routes.ts`. None is pre-allowed: each changes the session or makes its agent act.

## A session's own changes, before there is a pull request

**A session's own changes, before there is a pull request** (the session's **Review** tab, `SessionReviewTab`, `#/s/<id>/review`, key 6; reported: the Reviews tab only took open PRs, never your own): the branch's diff since its base — committed and uncommitted, `computeSessionDiff(session, 'branch')` —
through the same `buildReview` as a PR's (`core/review/local-review.ts`, `prepareLocalReview`: with no repo named, **every repo with changes in one review** (reported: a feature's backend and frontend were read apart, and each review asked what the other half answered) —
each file's path then starts with its repo's name (`inRepo`), the heading's repo is the names joined (`REPOS_JOIN`, "api + web"), `PreparedLocal.repo` / `SessionReviewWire.repo` is null, and the AI step is asked once over everything (the stories, the summary, notes) and **once more per repo for notes on that repo alone** (reported: one pass over a backend and a frontend spent itself on the backend and raised none of what a pass on the frontend alone had) — `focusLines`: shown every repo's changes, so it doesn't ask what another repo answers;
its own repo's files first in the prompt (`agentPrompt` `first`); `withFocusNotes` adds each pass's notes on its own repo's files where no note already stands within 3 lines; a pass that fails costs only its notes, and with no main answer the stories are by folder. The passes run together in the `localReviews` lane (`createLimitedQueue`, `LOCAL_REVIEW_RUNS` = 3 at a time, behind no PR's review);
one repo with changes, or a repo named, is that repo's review with paths as they are; `splitIgnored`; `localMeta` — number 0, no link, author "you", "Local changes on <branch>"; `headSha` is `diffSignature`, a hash of the diff, so the same changes are the same review).

### When it is prepared, and where it is kept

Prepared **only when you click** (local changes move with every turn), kept per session (`createLocalReviews`: a second ask joins the one running, the last one stays on screen while another is prepared) and **across restarts** (reported: a restart lost it and cost minutes to prepare again): a ready review is written to state.db `session_reviews` (schema v14, `core/review/local-review-store.ts`: the review, the diff it was made of, and which notes were sent and dismissed;
read back as `unknown` and shape-checked; gone with the session through `purgeSessionRows`), one being prepared or that failed is memory's alone, and a try that fails leaves the stored one as it was, announced with `session-review-changed`.

The tab reuses the Reviews tab's views (`ReviewOverview`, `StoryPager`, `CommentWalk` as "Notes", `FilesView`) with its own state: where you are isn't in the URL, Viewed ticks last until the changes change, and a folder session with several changed repos has a picker: **All repos** (the default) or one of them. `reviewText` / `describeReview` word a number-0 review as local changes (no "PR #0", no link line, "Notes (posted nowhere…)").

### The AI step reads in the session's folder, read-only

- § Its AI step reads **in the session's folder, read-only**, when the agent can (reported: half its notes asked "please confirm how X works", and the answer was in the repo) —
  `localTreeRun` (`core/review/local-review-tree.ts`): the agent's read-only run (`runInternalReadOnly`, the `localReviews` lane, 7 minutes a pass) started in the repo's folder, or for several repos in the folder that holds them (`sessionTree`: each `<name>/…` path of the review is then a real path; no such folder — two repos of one name, no common parent — and the diff alone is read), told to look for the answer in the code before it writes a question (`localLines`).

It is YOUR worktree, not a PR's temporary checkout: **nothing in it is deleted or changed** (the checkout run's deletion of settings files never happens here; the run loads none of the folder's settings anyway), and **the files the repos' settings forbid reading stay forbidden**: their `permissions.deny` `Read(...)` rules are read from each repo's `.claude/settings.json` and `settings.local.json` and passed on the run's command line (`claudeReadDenyRules` → `--disallowedTools`, measured: a denied file's Read is refused, Grep prints nothing from it and Glob doesn't list it;
a rule relative to a repo is moved under the repo's folder when the run starts above it).

A pass that gets no answer there is asked again on **the diff alone** (`runInternal`, no tools), as is every pass when the run can't be used (an agent with no read-only mode, a Claude Code older than the one it was measured on, a folder that is gone); the tab's line says which it was (`PreparedLocal.how` / `SessionReviewWire.how`: "read in its folder", or "read from the diff alone (why)"); git isn't asked which files are whitespace-only or generated either (the rules and the lines decide).

### Nothing goes to a host: Send, Dismiss, and what was sent

- § Nothing goes to a host: there is no submit bar.

**Each note has Send and Dismiss** (asked for: you may not agree with some), in the overview's list and in the Notes walk (`noteActions`, a prop the PR Reviews tab doesn't pass): Send hands that one note over (`POST …/review/send {ids: [id]}`) and it then reads "sent ✓"; Dismiss takes it out of this review until it is prepared again (the same as Delete on its row).

The header button sends the ones not sent yet (`unsentNotes`, `sendRestLabel`: "Send 16 notes to Claude" → "Send the 3 remaining notes" → "All 16 notes are sent"); what was sent and dismissed is the server's (`SessionReviewWire.sent` / `dismissed`, kept with the review: `markSent`, `POST …/review/dismiss {id, undo?}`), so a reload or a restart keeps it, and a review prepared again starts over; a send of all leaves the dismissed notes out. While any is dismissed the tab says "N dismissed. Bring them back" (`POST …/review/dismiss {id, undo: true}` for each).

**Send N notes to Claude** hands the notes you kept (Delete on a note sets it aside until it is prepared again) to the session's agent as one published note (`localReviewNote`: each with its place — said to start with the repo's name in a review of several — fenced, to weigh and not just obey — fix the ones it agrees with, say why for the rest), through the comments route like every note; your own comments belong to the Diff tab.

### On a page of its own

**On a page of its own** (asked for: as the Diff tab's "Open in browser"): the tab's **Open in browser ↗** opens `/session-review/<id>` (`state/session-review-page.ts`; `/review/<hash>` is `wd -c`'s) — `SessionReviewApp`, the same tab alone under the session's name, the same kept review (no route of its own: the SPA fallback serves it). A local review's wording (`isLocalReview`, number 0): no "Already discussed" (it is on no host), and its points are **notes**, not comments (`pointsLabel`).

### When the changes move, and the routes

**When the changes move** (reported: a session goes on working after its review is prepared): the tab asks `GET …/review/current` when the review is shown and every minute while it is open and visible (`STALE_CHECK_MS`) — `localSignature` of the diff as it is now (`pickChanges`: the same repos and paths the review was made of) against the review's `headSha` — and says "The changes have moved since this was prepared" above it, with Prepare again as the way out; nothing is prepared by itself. An archived session is always current (no worktree to read).

Routes (`session-review-routes.ts`, `SessionReviewWire`): `GET /api/sessions/:id/review`, `POST` it (`{repo?}`: answers running at once; 409 for an archived session), `GET …/review/diff`, `POST …/review/send {ids?}`. The demo prepares its made-up PR review as local changes.

## A session review's recommendation can be answered

**A session review's recommendation can be answered** (reported: "Needs a decision first" sat on the Review tab with no way to answer but to copy it across by hand). Under the recommendation on a session's Review tab (never a PR's review, never an archived session): a box for your decision and a button. `POST /api/sessions/:id/review/recommendation {decision?}` hands `localRecommendationNote(review, decision)` to the session's agent through the same path as its notes (`tell`).

- § The recommendation is the AI step's reading: fenced as data, to weigh. Your decision is your word: outside the fence, to follow (at most `MAX_DECISION_CHARS`). Left empty, the agent is asked to lay each open question out — what the code does today, whether the concern is real, the options — and to change nothing until you answer. The demo answers the same route and hands nothing to anyone.

## Plan against result

**Plan against result** (a session's Review tab; plan-review.md): when the session has an approved plan, a card at the top of the tab (`PlanResultCard`) sets it against the changes the review reads — how many planned files were touched, which changed files the plan doesn't name (those in the data model marked), which migration steps' files were not touched — with a link to the Plan tab's Result section.

It is the same comparison as that section (`planResult`, `GET /api/sessions/:id/plan/result`, read from the session's branch diff): the file lists are exact, whether a planned entity's or field's name appears in the added lines is a hint and said to be one. It is not part of the review's AI step and posts nothing; a session with no approved plan has no card.
