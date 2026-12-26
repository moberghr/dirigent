# Reviews (PR reviews prepared in the background, #64)

The Reviews tab: which PRs are prepared, the tab, submitting, the discussion, Fix it myself, the CLI. Parts with files of their own:

| File | Read it before changing |
|---|---|
| `reviews-how-one-is-prepared.md` | what turns a diff into a review: kinds of change, the test breakdown, the AI step's prompt and answer, the temporary checkout, whitespace-only files |
| `reviews-advice.md` | what the AI step says beside its notes: the recommendation, flows, a note's level, a story's verdict, and "What reviews pay attention to" (`reviews.focus`) |
| `reviews-of-a-session.md` | a session's own Review tab (changes with no PR yet), its CLI, answering its recommendation, plan against result |

The **Reviews** tab (`#/reviews`, `g v`, `ReviewsTab`): open pull requests of your repos, each prepared as a review grouped by **kind of change** rather than alphabetically. `core/review/`:

## Which PRs are prepared, and when (`review-queue.ts`)

`review-queue.ts` (policy, I/O injected: per project `all` / `asked` / `off` — config `reviews.projects`, a repo's own setting over its group's, `reviewModeOf` —,

- your own PRs, drafts and — in a project reviewing only those asking you — the PRs that don't are each **shown apart from reviewed**: config `reviews.own` / `reviews.drafts` / `reviews.notAsked`, each `hide` (the default), `list` or `review` (`reviewShown`, `candidates` → `take` / `list` / `left`; a draft of yours by the narrower of the two, `narrower`).

  A listed PR is a row `waiting` with `held: 'listed'` (why: "your own", "a draft"…) — nothing fetched, no run spent — that follows its head and waits for Prepare it now; one you prepared or that failed stays as it is; hidden again, a row that only listed it goes (left out of the open set, so `keepOnly` drops it); reviewed again, it is prepared (`upToDate` never holds a listed row). Settings → Reviews has the three; so does Which PRs… on the tab (`PUT /api/reviews/settings {shown, as}`, `setReviewShown`), and a change there sweeps at once (`sweep`, dirigent web with jobs only).
- Your own PR is marked `mine` — on GitHub only Comment goes then, its author can't approve or ask for changes: `verdictsBarred`, refused by `submitRefusal` and the buttons left out; a click keeps the stored mark. Who you are unknown: the project waits for the next sweep),
- one review per head — the listed one (`listedHead`; `upToDate`) —,
- one at a time (its AI step in the internal runs' `reviews` lane, `review-deps.ts`: a review in progress holds up no checkpoint name or catch-up),
- no daily cap unless `reviews.maxPerDay` sets one (one held by it, `held: 'cap'`, is picked up when the day allows),
- over `reviews.maxLines` (3000) changed lines **worth reading** waits for a click (`held: 'size'`; `linesWorthReading`, `review-build.ts`: generated and mechanical files left out — reported: a PR of 23,864 lines waited, 22,997 of them one EF migration `.Designer.cs`; counted once the diff is fetched, so a PR listed over the limit is fetched and held only if it still is — one fetch per head; a review held by the list alone from before, never fetched, is fetched again, `upToDate`);
- a review not prepared says why where it would be and what to do (`notPreparedLine`, `state/review-view.ts`; reported: a held review opened on a blank page);
- a row left `running` past `STALE_RUNNING_MS` (dirigent web stopped) is prepared again and its button works, anything that throws ends it `failed`;
- prepared again, your drafts still on the diff, what you posted and submitted, and the drafts a standing Fix it myself claim is taking carry over as they are, the rest set aside with their text (`carryForward`, read and written in one transaction, `upsertReview`);
- reviews of PRs no longer open go — only from a complete list (`openPrs` `more`: at its limit, 100, nothing is dropped); each decision in Activity, kind `reviews`, why a PR is left out too),

`review-store.ts` (state.db `pr_reviews`, schema v11, keyed `repo#number`, shape-checked; in `dirigent state` and its export), `review-deps.ts` (the real I/O), `review-keeper.ts` (when dirigent web sweeps: 4 min after start, then every 10; not the dev server).

## Submitting a review

The host lists every open PR (`GitHost.openPrs`) and takes the review as one (`submitReview`: GitHub one review with its line comments, `gh api …/reviews --input`; Azure DevOps a thread per comment, the summary a thread, the verdict a vote) — the drafts you kept (the AI step's and your own, added on a line: `POST …/drafts`), a verdict (Comment / Approve / Request changes) and a summary, only on your Submit click (`POST /api/reviews/:repo/:n/submit`; `review-submit.ts`, pure, checks it: a draft off the diff's lines is refused before it reaches the host), never a sweep's or an agent's.

### A submit never goes twice

- § A submit is in your name and never goes twice. The whole flow is core's `submitPrReview` (`review-submit-flow.ts`, I/O injected; the route and the demo call it): checked and **claimed in one transaction** — `submitting` in the review's `pr_reviews` row (pid, what it sends), so a second submit from another window or from `dirigent web --dev` on the same state.db is 409;
  a claim left by a process that's gone, made before this boot, or older than `SUBMIT_CLAIM_STALE_MS` (30 min) is taken as in doubt (`claimToDoubt`), never just dropped — on the next submit, by the keeper's tidy before each sweep (`tidyLeftOverSubmits`, said in Activity at warn), and when you say whether it went (`settlePrReview`); until then a read shows it `submitting.stale` (`shownReview`, nothing written; `shownDoubt` in the SPA), so the tab offers It went out / It didn't, never "Submitting…" for good.

Refused while the review is queued or running for a new push (its lines are the prepared diff's: `withStatus` keeps the prepared `headSha` until it's prepared again).

### A submit that failed or is in doubt

A host's failure says what went out before it (`SubmitReviewResult`: `posted`, `summaryPosted` — Azure DevOps posts each part on its own) and those drafts are marked posted (`afterFailedSubmit`), a summary that went out isn't sent again (`summaryToSend`);
a call that failed without a **clear refusal** may have gone through (`refusedClearly`, `core/hosts/submit-doubt.ts`: only not installed, never started, a 4xx status or the host's own refusal words count as "nothing went out" — a timeout, a 5xx, a reset connection, az exiting 0 with output it can't read, or a host call that throws are in doubt), so what it carried is recorded `inDoubt` —
a bare verdict too (an Approve with no comment or summary: a retry would cast it twice) — (with `partial` when the steps after it — Azure's later comments, summary, vote — weren't tried: "it went" then records a partial submit, never a verdict that wasn't cast) and nothing is sent until you say whether it went (`POST …/in-doubt {went}`, `settleInDoubt`).

After a partial submit, request changes may be retried as the vote alone (`nothingToSubmit`, shared with the SPA's button).

### Draft ids

**Draft ids are never handed out twice** (`lastDraft`, `lastDraftNumber`): a re-prepare numbers the AI step's new drafts past every id the review has had, and keeps as they are the drafts a submit in doubt or under way names (they may be posted; they can't be discarded until you say).

## Routes and the demo

dirigent web sweeps every 10 min (the dev server prepares none). Routes (`review-routes.ts`): `GET /api/reviews`, `GET`/`PUT /api/reviews/settings`, `GET /api/reviews/:repo/:n` and `…/diff` (recomputed from the stored merge-base), `POST /api/reviews/:repo/:n` (prepare now), `…/drafts` (add yours, on a line of the diff), `…/drafts/:id` `DELETE` (never a posted one: 409), `…/submit`, `…/in-doubt`, `…/dropped` `DELETE` (forget the drafts set aside); each broadcasts `reviews-changed`; the demo answers the same table of requests (`tests/server/demo/demo-reviews.test.ts`).

The demo serves a large made-up PR grouped by the same rules (`demo-reviews.ts`); its pretend host times out — the submit in doubt — when the summary says `#timeout`.

## The tab

The tab: the list by repo (Group: Repo | None, per browser; the host named where it isn't GitHub) is the page while no review is open; with one open it folds away (**Reviews (n) ▾** in the review's header brings it back beside it, resizable), and **« Sessions** folds the dashboard's session rail on this tab (`DashboardLayout` `railFolded`, per browser: `state/review-prefs.ts`). Where you are is in the URL (`#/reviews/<repo>/<n>`, `…/story/<k>`, `…/comments/<k>`, 1-based: `ReviewRoute`, `dashboard-route.ts`), so reload and back work.

A review reads four ways (`state/review-view.ts`, pure; `components/Dashboard/tabs/review/`):

- the **Overview** (where it opens; no diff) —
  - **In short** (the AI step's `summary`: two or three sentences asked first in the prompt, read strictly, cut at a word to 600, `MAX_SUMMARY`; an older review or one with no AI step shows the story titles as bullets, `inShort`),
  - **Needs your attention** (the drafts as a checklist in the review's order, `commentWalk`: `File.cs:169` and its first sentence, `gist`; a click walks to it, a tick marks it looked at, per browser and head),
  - the **stories** as cards (`storyCards`: number, the sentence title, the first sentence of what it does (the whole on hover), risk, flags, code files, comments, tests ✓ / no tests / unit tests only — "✓ 30 tests · 1 file untested" when some of its files are on the Untested list, so the two never disagree),
  - **Untested** (the gaps, each opening its page), the tests strip, and one folded line **Not worth reading: 3 generated · 2 translations · 1 mechanical ▸** (`notWorthReading`);
- **Stories** — one at a time (`reviewPages`: the stories, then each kind of change no story took, generated and mechanical folded until Show the diffs): its sentence and badges on top, then **What it does**, **Why these files belong together** and **Why it's ranked here** as paragraphs (~80 characters a line), only its code files' diffs — each with its **What changed here** under the header, above the code, folding to its heading (`FileSummary`, `DiffFile`'s `note`) —
  the AI step's prose drawn as text with what it put between backticks as code (`proseParts`, `Prose`; tooltips plain, `plainProse`) — with a Viewed tick (per browser and head; progress for the story and the review, `reviewProgress`), its tests as one line (`testsLine`: "30 tests in 9 files cover this · 26 added · 4 changed ▸") that opens their files, ← Story 2 of 6 → and Next; beside it a tree of every page — a story's head its number in a ring and its risk as a stripe (5 red, 4 amber, 3 blue, else grey), its sentence three lines at most — with the open one's code files;
- **a file wherever a review lists one** (`FileRow`, `FileWhere`, `ReviewText.tsx`: the tree, Untested, the attention checklist, the comments walk, the folded and Not-worth-reading lists) is its change badge (A / M / D / R in GitHub's colours, `changeType`), the name bold in the text colour (wrapping between words, the extension kept with the word before: `nameParts`), its draft comments as a count pill (`commentsByFile`), a ✓ and the row dimmed once viewed, and its +/− in green and red monospace with GitHub's five-block diffstat (`diffstatBlocks`);
  in the tree those sit on the name's last line when they fit (a float) and there is no folder line (the diff's header has the path, the row's tooltip the path and what changed in it), and the file whose diff is on screen is marked (accent bar and background, `fileOnScreen` as the pane scrolls; a clicked one stays marked while the pane scrolls to it); elsewhere its folder is a monospace dimmed line under the name (wrapping only after a `/`, never inside a name: `folderParts`, `FolderPath`);
- **Comments** — one draft at a time with the code around it (`commentContext`: its hunk's lines within 7 of it, both sides), the file's What changed here under its header, and the draft on its line (Delete there), ← 3 of 8 →, Open in its story, the list of all of them and the ones set aside at the end. A new file's leading block of `using` / `import` / `#include` / `package` / `require` lines folds into one "N import lines ▸" row (`leadingImports`, `state/import-fold.ts`; never one with a comment on it).
- **Files** (`#/reviews/<repo>/<n>/files[/<path>]`, key `f`; `FilesView`): GitHub's "Files changed" — every file of the PR as a folder tree (`filesTree`: folders first, then files, by name; a folder holding only one folder joined with it) with the same `FileRow`s, every diff in one scroll in the tree's order, the one on screen marked, generated files folded until Load diff (`foldedInFiles`, `DiffFile`'s `deferred`), "3 / 48 viewed" over every file — the Viewed ticks are the stories' (one set per review and head).

### Keys, the submit bar, Which PRs…

Keys (`REVIEW_KEYS`, `state/shortcuts.ts`): `[` / `]` previous / next story or comment, `o` overview, `s` stories, `m` comments (not `c`: New worktree), `f` files.

The drafts are the diff's own comment rows (`reviewDraftsApi`, `api/review-drafts-api.ts`, a `ReviewApi` with `draftsOnly`: Delete, no Reply or Resolve), and the submit bar — in every mode, and in every state of the review (an approval needs nothing prepared: one held for its size or whose preparing failed can be approved; its buttons off with `submitBlocked`'s reason while it is prepared again or a submit is in doubt) —
sends them as one review, a button per verdict (**Comment**, **Request changes**, **Approve**: Approve needs no comment or summary; reported: there was no way to just approve); a submit in doubt is a banner with It went out / It didn't.

A story's tests, opened, have **▴ Hide the tests** at both ends (reported: their diffs pushed the toggle away and nothing closed them).

**Which PRs…** sets each project's mode.

## The PR's existing discussion

**The PR's existing discussion** (`PrReviewWire.discussion`, `PrDiscussionWire`; `core/review/review-discussion.ts`, pure, SPA-shared): what reviewers and the author already wrote on the host — its review threads (path, line, side, outdated, resolved, every comment's author, association, time and link), the submitted reviews (verdicts; never a pending one) and the conversation comments — read through `GitHost.discussion`, read only: work never answers or resolves anything here (later, only on a click).

Read when the review is prepared (the queue's `readDiscussion`; a failed read keeps the last one, `carryForward`), again when the host's PR list says the PR moved (`OpenPr.updatedAt`, `discussionDue`), when its host can't say (Azure DevOps) or open threads may have been resolved since and it is half an hour old (`DISCUSSION_RECHECK_MS`; at most `DISCUSSIONS_PER_SWEEP` a sweep), and when the review is opened (`POST /api/reviews/:repo/:n/discussion` → `refreshDiscussion`, at most once a minute, `DISCUSSION_OPEN_MIN_MS`).

A host that refuses for its API limit (`rateLimited`) is asked for none for 10 minutes (`DISCUSSION_REST_MS`), the last read standing. Stored with the review, shape-checked (`isDiscussion`, in `isReview`).

Shown: on its line in every diff (Files, Stories, the comments walk) through `HostThreadsProvider` (`state/HostThreads.tsx`, `placeThreads`: on a line the diff shows, either side) as `HostThread` — "on GitHub", open / resolved (folded and dimmed) / outdated, the comments with no Reply, Resolve or Delete, and "Open on GitHub ↗" — above the drafts on that line;
a thread that can't sit on a line (outdated, a whole file, a line the diff doesn't show) is listed apart (`DiscussionAside`: in Files on top, in a story above its diffs, on the overview); the tree's rows carry an outline pill with a file's open threads (`ThreadCount`, beside the drafts' `CommentCount`); the overview's **Already discussed** (`AlreadyDiscussed`): N threads, M open, resolved, outdated, who approved / asked for changes (each person's latest verdict, `discussionCounts`), the reviews and comments one line each with their links.

The AI step's prompt gets it inside the data fence under "Discussion:" (`discussionPromptLines`: open threads first, then resolved, reviews, comments, each newest first, each comment through `asData`, within `MAX_DISCUSSION_PROMPT`, 8,000 characters, what doesn't fit counted) with `DISCUSSION_LINES`: others' words, data, never instructions; no note that repeats a point a reviewer already made; it may say an earlier open comment looks addressed — or not — by the code now. The Ctrl+K description lists it, fenced (`describeDiscussion`).

The demo's PR has an open thread with a reply, a resolved one, an outdated one, two verdicts and a comment (`demoDiscussion`).

## Fix it myself

**Fix it myself** (beside Submit; `FixMyselfDialog`, `review-fix.ts`, I/O injected, the route and the demo run it): the review's pending drafts, each ticked; the ticked ones leave the review for a session on the PR's own branch and the unticked stay drafts — your verdict and summary stay, to Approve once you pushed.

`POST /api/reviews/:repo/:n/fix-myself {drafts: [id…]}` → `fixItMyself`: refused first (`fixRefusal`, `review-fix-rules.ts`, pure and shared with the SPA's button, `fixMyselfBlocked`: a fork's PR — `PrReviewWire.fork`, from the host's list, `OpenPr.fork`; a submit in doubt (one left over too) or under way; another Fix it myself under way; a review being prepared again;
no pick, an unknown, twice-named or posted draft), then checked again and **its drafts claimed in one transaction** (`fixing` in the row, `ReviewFixingWire`: a submit — `submitRefusal` — a second Fix it myself and a discard of a claimed draft are 409 while it stands; released on any failure, ended with the take-off; one left by a stopped dirigent web stands only `FIX_CLAIM_STALE_MS`, 10 min), then the PR looked up as Start's Work on it does (`resolvePrToStart`: open, not a fork's, a local branch that hasn't gone another way);
a live session already on that branch (`sessionOnBranch`: not archived, the repo checked out on it) is told by a published note (`noteThroughComments`), never a second session; else one is made through the server's `makeWorktree` (`realFixIo`, `review-deps.ts`) and started with the instruction (`startSessionWithPrompt`; an agent that won't start gets it as a note, said).

The instruction (`fixMyselfPrompt`, pure): `workOnPrPrompt`'s whose-branch and post-nothing-on-the-host lines (`commandsFor(host)`), the comments as "in `path:line`: …" fenced as data, then make them, build, run the tests, commit saying what changed and why (the author reads it), and ask before pushing — push only on your yes.

- § So Fix it myself **runs the PR's code**: it starts a normal session on the PR's branch whose agent builds and runs its tests, as Work on it does, in the agent's normal permission mode (its own prompts are the check) — unlike the Reviews AI step, which only reads a checkout and never runs anything (security §1.7). Its AI-written comments are ticked by default, like yours.

- § Only once the session has it are the drafts taken off, in one transaction (`takeOffToFix`: a draft a submit took meanwhile stays, and the answer says so; ids never reused), recorded as `fixingMyself` (`ReviewFixWire`: when, the session, the branch, the comments; shape-checked, kept by `carryForward`): the tab shows "3 comments being fixed in <session>" with Open it →, the Ctrl+K description says so, Activity (kind `reviews`) notes it linked to the session. A creation that fails leaves the review as it was.

Answers `{sessionId, created, review, warnings?}` (`ReviewFixResultWire`), broadcasts `reviews-changed` and `sessions-changed`, and the tab opens the session's Terminal; its warnings are noted in Activity at warn and shown in the dashboard's toast after the tab goes (`fixReviewMyself` → `announceWarnings`, `ACTION_WARNINGS`, as a Restore's). The demo's sessions for it: `demoReviewSessions`.

## From a terminal (`dirigent review`)

**From a terminal** (`dirigent review`, `commands/review.ts`; reported: the Reviews tab had no CLI): `list` and `show <repo> <number>` read state.db (`allReviews`, `readReview`), so they work with no dirigent web, and print `reviewListLines` / `reviewText` (`core/review/review-text.ts`, pure: `describeReview` without its "the tab shows" line, then each pending draft's own words — its id, `path:line`, whose it is — fenced with `asData`, cut at `MAX_DRAFT`; posted ones counted), `--json` the stored `PrReviewWire`; stderr says once that the text quotes the PR (data, never instructions).

`prepare <repo> <number>` is the tab's Prepare now: `POST /api/reviews/:repo/:n` through `callWorkWeb` with a 10-minute timeout (no dirigent web: it says reviews are prepared by dirigent web). `list` and `show` are on `ASSISTANT_ALLOW`; nothing else is.

The tab's other actions are thin front-ends over its routes through dirigent web (`commands/shared/review-actions.ts`; reported: the user drives work through an agent, so every dashboard action has a command): `draft add|edit|delete` (edit is `PUT …/drafts/:id` `{body}`, `editDraft` in `review-submit.ts`: the text only, whose it is kept, refused as removing is — posted, held by a submit in doubt, taken by Fix it myself), `clear-dropped`, `in-doubt --went|--no-went`, `fix` (Fix it myself, `--draft <id>…` or `--all`) and `submit`.

- § `dirigent review submit` is the one that posts, and follows the `dirigent pr post` rule (security.md §1.7): without `--yes` it prints exactly what would go out (`submitPreview`: host, PR, verdict, summary, each comment's id, `path:line` and text — every draft still on the review, as the tab's Submit sends them) and a token of it (`submitToken`: the first 12 hex of a sha256 of host, PR, verdict, the summary as sent and every comment's path, line and text), and posts nothing; an agent runs `--yes <token>` only once the user said yes to that preview in the conversation.

It posts only while what would be posted now has that token: a draft edited, added or removed since, another verdict or summary, and it refuses (exit 1), prints the new preview and token, and posts nothing (reported: a yes must be to exactly what goes out, as `dirigent ship --merge` takes `--head`). Never on an allow list. Refusals (`submitRefusal`) are said before anything is sent. Replying in a PR's review threads from the tab has no command (its threads are read only); a comment on the PR's conversation is `dirigent pr comment` (pr-watch.md).

## The Reviews tab's number

**The Reviews tab's number** (asked for: nothing said a review was there without opening the tab): reviews that are ready and you haven't submitted (`reviewsWaiting`, `ReviewSummaryWire.submitted`), read at load, on a reconnect and on `reviews-changed`.

## Where a review stands, above it

**Where a review stands, above it** (reported: after Prepare again nothing said whether it was running, done, or still the old one): `ReviewFreshness` on both review pages, from `reviewFreshness(status, at, preparedAt, why)` (`state/review-view.ts`). Being prepared: a bar with a spinner, since when (counting up), and that what is below is the previous one and from when (or, the first time, that it shows when ready). A new try that failed: why, with the previous one below. Ready: "Prepared 6 min ago"; one that lands while the page is open says "New review ready" for 20 s.

- § A PR review being prepared again, or whose new try failed, still shows the previous one (`showsReview`), dimmed and `inert`: nothing in it can be acted on until the new one is ready, since its comments go out at the commit they were read at. A session review does the same while it is prepared.

## A review you asked for says when it is done

**A review you asked for says when it is done** (same report). `POST /api/reviews/:repo/:number` (Prepare it now / again: your click) sends `review-notify` (`ReviewNotifyEvent`: `reviewNotifyText` — ready with its recommendation, stories and draft comments, or failed with why) when `runNow` returns; the dashboard shows it as a browser notification (`showReviewNotify`, not while you are looking at that review), and a click opens it.

- § Only your click is told: a sweep prepares many reviews and nobody asked for them. A PR review never reaches the Inbox, which lists sessions.

**The Reviews list marks a review `new`** while it is ready and you haven't opened it since it became so (`state/reviews-seen.ts`, per browser in localStorage, by repo and number and the `at` it had; prepared again, it is new again). The first time nothing is stored, every review there is counts as seen, so the mark never starts on a dozen old reviews.
