# Reviews: the AI step's advice

Part of `reviews.md`. For a PR's review and a session's own.

## The recommendation and the flows

**The recommendation and the flows** (asked for: a review should say what the agent advises, and describe the flows added, changed or removed; both a PR's review and a session's own): the AI step's answer also carries `recommendation` — a verdict from `VERDICTS` (`ready`, `fix-first`, `discuss`; `VERDICT_LABEL`) with its reasons, naming what to fix or decide first — and `flows` — each a `change` (`FLOW_CHANGES`: added, changed, removed), a title and its steps in order, a flow being a path from a trigger to its outcome (a login, a request, a job run).

`parseAgentPass` reads them strictly (a known verdict with reasons; a known change, a title and at least one step; text cut at a word; at most 12 flows of 10 steps), `planReview` keeps them only with the agent's own stories, and they are on `PrReviewWire` (`recommendation?`, `flows?`: absent on a review from before, or with no AI step). A flow may name the listed `files` it runs through: its **Its code: story N →** links (`flowPages`), and the recommendation has **Read the N notes →**, which opens the first one that needs attention.

The overview shows **Recommendation** ("the AI step's advice: you decide" — it never submits or picks the review's event) and **Flows** (each folded to its title when there are more than two) under In short; `describeReview` / `reviewText` give both, fenced.

- § It is advice from text we don't control (a PR's diff could be written to ask for "ready"): shown as the AI step's, never acted on by work.

## A note's level

**A note's level** (reported: sixteen notes sat in one list, a likely bug beside "probably fine"; both a PR's review and a session's own): the AI step gives each note a `level` from `NOTE_LEVELS` — `bug` (likely wrong as written), `check` (someone who knows the system should confirm), `minor` (style, naming, a nice-to-have); `parseAgentPass` keeps a known one, and a note without one (yours, or a review from before) reads as `check` (`noteLevel`).

The overview's **Needs your attention** lists the likely bugs first (marked), then the ones worth checking, and folds the minor ones under "N minor points" (`attentionOrder`: each keeps its place in the walk, which stays in the stories' order); the count "to look at" is of the unfolded ones. `reviewText` says a note's level.

## Each story's own verdict

**Each story's own verdict** (asked for: the whole change had a recommendation, each story none; both a PR's review and a session's own): the AI step gives every story a `verdict` from the same `VERDICTS` and a `verdictWhy` sentence — what to fix or decide in that story, or why it is fine (`Story.verdict` / `verdictWhy`; `parseAgentPass` keeps a known verdict, and a reason only with one). A story can be fine while the change isn't, and the other way round.

Shown as a chip on the overview's story card (the reason is its tooltip) and in the story pager, with the reason written out under the badges (`STORY_VERDICT_LABEL`: Fine as it is / Fix first / Needs a decision); `describeReview` / `reviewText` say it per story.

## What reviews pay attention to

**What reviews pay attention to** (asked for: a way to tell reviews what matters, for everyone or for one repo): config `reviews.focus` (a list, Settings → Reviews → **Reviews pay attention to**) for every review, and `reviews.focusFor[alias]` for one repo (Repos → its Settings); `reviewFocus(config, aliases)` (`core/review/review-focus.ts`) joins them — a PR review's project alias, a session review's target and repos — through `attentionItems` (each one line, at most 300 characters, once, at most 20).

The prompt carries them BEFORE the data fence as the person's instructions (`ATTENTION_LINES`, then `Pay attention to:` and the points): applied in notes, story verdicts and the recommendation; they change nothing of the answer's format, and the PR's text can't add to or override them.

- § They come from work's own config only, never from a file of the repository, which a pull request can change. The review says what it was asked (`PrReviewWire.attention`, set only when the AI step ran with it; "Asked to pay attention to: …" above the recommendation, and a line in the text), so you can tell a review made with your points from one made before you set them.

### One review's own point

**One review's own point** (asked for: a question about these changes isn't a standing setting): a session's Review tab has a box beside Prepare, "For this review, also pay attention to…"; `POST /api/sessions/:id/review {also}` (text, at most `MAX_ALSO_CHARS`) → `prepareLocalReview(…, also)`, where `alsoPoints` makes each line a point, put BEFORE the set ones (the list is cut at its limit; they are what you asked just now) and carried the same way: typed in work's own page by you, so instructions like the set points.

The prepared review keeps your words (`PreparedLocal.also`, `SessionReviewWire.also`) and the box starts with them, so Prepare again asks the same until you change it. A PR's review has the same box beside Prepare it now: `POST /api/reviews/:repo/:number {also}` → `runNow(repo, number, also)` → the AI step's points (`attentionItems(alsoPoints(also), deps.attention(alias))`), said on the review; it isn't kept with a PR's review (the box holds it while the PR is on screen), and a sweep never has one.
