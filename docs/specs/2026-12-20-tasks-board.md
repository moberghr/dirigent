# Tasks as a full tab: a board of notes in three designs

Date: 2026-12-20 · Scope: new-feature · Spec mode: extended · Issue: moberghr/dirigent#146 · Branch: `feat/tasks-board` (from `main`), built in this session's worktree

Ambiguity gate: four questions asked and answered before drafting (below). The issue's three open questions are among them.

INVEST+C: 16/16 on the +C items (#16 by the waivers under the Test manifest). Soft check: "Small" fails (8 batches); it is one page across core, the server, the CLI and the SPA, and B5 to B8 are of no use apart, so it is not split.

## Summary

**Tasks** becomes a page of its own in the top bar, between Issues and Reviews, with its open count. The small Tasks panel goes.
The page shows each task as a note on a board. A note has a colour, an order you set by dragging, and a link to a session.
The board has three designs you switch between on the page: **Sticky notes** (the issue's mock-up), **Cards** (the app's own look, in every app theme) and **List** (dense rows).
`dirigent todo` keeps working on the same tasks and gains `--color`.

Decisions (answered by the user on 2026-12-20):

| Question | Answer |
|---|---|
| Which designs ship | Sticky notes (the Windows 7 look of the mock-up), Cards, List. No corkboard. |
| Placement | A grid that wraps, drag to reorder. No free placement. |
| The Tasks panel in the top bar | Dropped. One place for tasks: the tab. |
| List view | It is one of the designs (List), not a second switch. |
| Where it is built | This session, on the branch `feat/tasks-board` in a worktree of its own, after this spec is approved. The pull request to moberghr/dirigent is opened later from the fork dimitri-dev/dirigent. |
| The default design | Cards. Sticky notes and List are picked on the page. |

## Requirements

- The system shall show Tasks as a top-bar tab between Issues and Reviews.
- While at least one task is open, the system shall show the number of open tasks on the Tasks tab.
- The system shall open the Tasks tab for the hash `#/tasks`.
- When the user runs the command `go.tasks`, the system shall open the Tasks tab.
- The system shall store an optional colour and an optional position with each task.
- If a stored task has no colour or a colour that is not one of the six, then the system shall read it as yellow.
- If a stored task has no position, then the system shall order it by its id.
- When a task is added, the system shall place it before every other task.
- When a done task is reopened, the system shall place it before every other task.
- When the user drops an open note before another open note, the system shall store that order for every window and for `dirigent todo`.
- When the user presses Enter in the quick-add field with text in it, the system shall add a yellow note with that text.
- When the user picks Open, Done or All, the system shall show only the notes of that filter.
- While the filter is Done or All, the system shall show done notes in a separate pile, the one finished last first, each with Reopen.
- When the user picks a colour from a note's menu, the system shall store that colour for the task.
- While a task is linked to a session that exists, the system shall show a chip with the session's project, branch and status on its note.
- When the user clicks a note's session chip, the system shall open that session.
- While a task has no link, the system shall show Start a worktree on its note.
- When a worktree is created from a note's Start a worktree, the system shall link the task to the new session.
- When the user picks a design, the system shall draw the board in that design and save it as the setting `tasks.design`.
- When the user turns Tilt off, the system shall draw every sticky note upright and save `tasks.tilt` as false.
- If a request names a colour that is not one of the six, then the system shall refuse it with status 400 and change nothing.
- If a request links a task to a session id that does not exist, then the system shall refuse it with status 404 and change nothing.
- If a request moves a task that is not an open task, then the system shall refuse it with status 404 and change nothing.
- When `dirigent todo add` is run with `--color <colour>`, the system shall store that colour with the new task.
- If `dirigent todo add` is run with a colour that is not one of the six, then the system shall add nothing and exit with status 1.

## Success criteria

| Id | Outcome | Verification |
|---|---|---|
| SC1 | Tasks is a tab between Issues and Reviews with its open count; no Tasks button or panel is left; `go.tasks` (`g t` under the leader) replaces `tasks.toggle`. | `npx vitest run tests/web/top-nav.test.ts tests/core/settings/keymap.test.ts` |
| SC2 | `#/tasks` parses to the Tasks tab and the Tasks tab's hash is `#/tasks`. | `npx vitest run tests/web/dashboard-route.test.ts` |
| SC3 | A task keeps a colour and a position; a row without them reads yellow, in id order; a new or reopened task is first; `getTasks()` returns the board's order. | `npx vitest run tests/core/tasks.test.ts tests/core/tasks/task-board.test.ts` |
| SC4 | `moveTask` reorders only open tasks, in one transaction, and a task added from another connection meanwhile is still listed. | `npx vitest run tests/core/tasks.test.ts` |
| SC5 | The routes take a colour, a session link (and unlink) and a move, refuse a bad colour (400), an unknown session (404) and a move of a task that is not open (404), and broadcast `tasks-changed`; the demo implements the same routes. | `npx vitest run tests/server/routes/panes-routes.test.ts tests/server/demo/demo-server.test.ts tests/architecture` |
| SC6 | `dirigent todo add <text> --color blue` stores blue; a bad colour adds nothing and exits 1; `dirigent todo` lists in the board's order. | `npx vitest run tests/commands/todo.test.ts` |
| SC7 | On the page: quick add adds a yellow note first; Open / Done / All with their counts filter; ✓ marks done; a done note has Reopen; + on a note puts the keyboard in the quick-add field. | `npx vitest run tests/web/tasks-tab.test.ts` |
| SC8 | A note's right-click menu has Start a worktree from it, Link to a session…, Edit text, the colour swatches, Mark done and Delete, and each does it. | `npx vitest run tests/web/tasks-tab.test.ts tests/web/task-board.test.ts` |
| SC9 | A linked note shows its session's chip and a click opens the session; an unlinked note's Start a worktree asks for a worktree on `todo/<slug>`; a worktree created that way links the task. | `npx vitest run tests/web/tasks-tab.test.ts tests/web/task-board.test.ts` |
| SC10 | Dropping a note on another's first half moves it before that note, on its second half after it; Alt+↑ / Alt+↓ on a focused note move it one place. | `npx vitest run tests/web/tasks-tab.test.ts` |
| SC11 | The page's Design menu switches between Sticky notes, Cards and List and saves `tasks.design`; Tilt saves `tasks.tilt`; both are settings in the Theme section with defaults `cards` and `true`, and the design ids in the schema equal `TASK_DESIGNS`. | `npx vitest run tests/web/tasks-tab.test.ts tests/web/appearance.test.ts tests/core/settings/settings.test.ts` |
| SC12 | Each of the six sticky papers has its ink at 4.5:1 or better; the Cards design's surfaces and text come only from theme tokens; no rule of `tasks.css` restyles a shared piece. | `npx vitest run tests/web/tasks-style.test.ts tests/web/ui.test.ts` |
| SC13 | The whole project is green. | `npm run typecheck && npm run lint && npm run format:check && npm test && npm run build` |
| SC14 | The demo shows the Tasks tab end to end in a real browser. | `npm run test:e2e -- e2e/demo.spec.ts` |
| SC15 | The reference docs say what is now true: no file under `.claude/references/work/`, `docs/features.md`, `docs/reference.md` or `src` still describes a Tasks panel, and no code names `tasks.toggle` (the docs name it once, to say it is retired and what to bind instead). | `grep -rn "TasksPanel\|Tasks panel\|Tasks is a panel" .claude/references/work docs/features.md docs/reference.md src; grep -rn "tasks\.toggle" src` prints nothing |

## Architecture and design

### Data: `Task` (`src/core/tasks.ts`)

```ts
export interface Task {
  id: number;
  text: string;
  done: boolean;
  createdAt: string;
  doneAt?: string;
  /** The session it belongs to, as "target:branch". */
  link?: string;
  /** Its paper: one of TASK_COLORS. Absent: yellow. */
  color?: TaskColor;
  /** Its place on the board, the lowest first. Absent: its id. */
  position?: number;
}
```

No schema change: both live inside the row's JSON (`tasks.data`), and the existing `rev:tasks` triggers already tell other processes. `SCHEMA_VERSION` stays 17.

- **Order.** A task's sort key is `position ?? id`; ties go to the lower id. `getTasks()` returns that order, so the page and `dirigent todo` agree.
- **First.** `addTask` and `uncompleteTask` give the task `min(sort key of every task) - 1` (`0` when it is the only one). Positions may be negative.
- **Move.** `moveTask(id, beforeId)` in one `tx()`: read the open tasks in order, take `id` out, put it before `beforeId` (at the end when `beforeId` is `null` or no longer an open task), then write `position = index` to each open task whose position changed. It returns `null` when `id` is not an open task. Done tasks are not touched.
- **Colour and link.** `setTaskColor(id, color)` and `setTaskLink(id, link | null)`, each through the existing `update()` (one `tx()`).
- **Reading.** A stored `color` that is not one of the six, or a `position` that is not a finite number, is dropped as the row is read (§5.5: shape-checked, never cast).
- **`addTask(text, link?, color?)`**: one more optional parameter, so today's callers compile unchanged.

### Shared, pure: `src/core/tasks/task-board.ts` (new)

Import-free, so the SPA and the demo can use it. It is added to `SPA_SHARED` (`tests/architecture/boundaries.test.ts`) and to the demo's `allowedLocal` (`tests/architecture/demo-separation.test.ts`). It sits in a new feature folder because core's root holds only `api-types.ts` and `tasks.ts` (§2.8); `tasks.ts` cannot be shared, since it imports `platform/db.ts`.

```ts
export const TASK_COLORS = ['yellow', 'blue', 'green', 'pink', 'purple', 'white'] as const;
export type TaskColor = (typeof TASK_COLORS)[number];
export const TASK_COLOR_LABEL: Record<TaskColor, string>;
export function isTaskColor(x: unknown): x is TaskColor;
/** A task's colour: yellow when it has none or one we don't know. */
export function taskColor(t: { color?: unknown }): TaskColor;

export const TASK_DESIGNS = [
  { id: 'sticky', label: 'Sticky notes' },
  { id: 'cards', label: 'Cards' },
  { id: 'list', label: 'List' },
] as const;
export type TaskDesign = (typeof TASK_DESIGNS)[number]['id'];
/** Anything else (absent, unknown) is 'cards'. */
export function asTaskDesign(x: unknown): TaskDesign;

export function orderTasks<T extends { id: number; position?: number }>(tasks: readonly T[]): T[];
export function firstPosition(tasks: ReadonlyArray<{ id: number; position?: number }>): number;
/** The ids in their new order; `beforeId` null or unknown: at the end. Null when `id` isn't in the list. */
export function orderAfterMove(ids: readonly number[], id: number, beforeId: number | null): number[] | null;

export function taskLink(target: string, branch: string): string; // "target:branch"
/** Split at the last colon: a branch name never holds one. Null when either half is empty. */
export function parseTaskLink(link: string | undefined): { target: string; branch: string } | null;
```

Pattern to mirror: `src/core/rail/session-order.ts` (pure order helpers) and `src/core/rail/rail-layout.ts` (`RAIL_COLORS`, `isRailColor`, `asRailView`).

### Routes (`src/server/routes/panes-routes.ts`)

| Route | Change |
|---|---|
| `GET /api/tasks` | Same shape, `{tasks}`, now in the board's order. |
| `POST /api/tasks` | Body `{text, link?, color?}`; `color` is one of the six (zod enum from `TASK_COLORS`). |
| `PATCH /api/tasks/:id` | Body `{text?, done?, color?, session?}`. `session` is a session id (the server finds it with `findSessionById`, `core/sessions/history.ts`, and stores `target:branch`), or `null` to unlink. An unknown id answers 404 `unknown session`. |
| `POST /api/tasks/:id/move` | New. Body `{before: number \| null}`. 404 when the task is not an open task. Answers `{task, tasks}`. |

A refused request changes nothing: `PATCH` checks the colour and looks the session up before its first write (today it writes the text, then `done`, one after the other), in the demo too.

Each mutating route broadcasts `tasks-changed`, as today. All three stay behind `refuseReason` (§1.5); no GET gains a side effect. The SPA sends a session id, never a path or a name, and the server resolves it.

The demo (`src/server/demo/demo-server.ts`, `scenario.ts`) implements the same routes by hand (no zod there: `isTaskColor`, `typeof` checks), finds the session in its own world, and seeds its tasks with colours and one link so the tour of the demo shows a chip.

### CLI (`src/commands/todo.ts`)

`dirigent todo add <text> --color <yellow|blue|green|pink|purple|white>` (a yargs option with `choices: TASK_COLORS`; a bad value prints yargs' message and exits 1). The list is in the board's order and names a note's colour after its text when it is not yellow. Nothing else changes: `done`, `undo`, `rm`, `edit`, `--all`.

### Settings (`src/core/settings/settings-schema.ts`)

Two fields in the existing **Theme** section (no new section: `tests/web/settings-page.test.ts` holds the section list):

| Path | Kind | Default | Label |
|---|---|---|---|
| `tasks.design` | choice: `sticky` Sticky notes · `cards` Cards · `list` List | `cards` | Tasks board design |
| `tasks.tilt` | bool | `true` | Tilt the sticky notes |

Why a setting and not a `meta` key in state.db: it is a look you choose, as the app theme is, and a field in `SETTINGS` reaches the Settings page, `dirigent settings`, the demo and `settings-changed` with no route, no demo route and no export list to add. The browser's own storage cannot hold it (dirigent web's port changes at every start). The schema is import-free, so the three ids are written there too and a test holds them equal to `TASK_DESIGNS` (as `TERMINAL_FONT_PATTERN` is held).

### The page

**Shell.** `DashboardTab` gains `'tasks'`; `OLD_TAB` loses its `tasks` entry (`state/dashboard-route.ts`). `TopNav`'s `TABS` gets `{ key: 'tasks', label: 'Tasks', hotkey: 't' }` between `issues` and `reviews`, with a neutral count `Badge` (`aria-label="N open"`) while N > 0; its `tasks` slot prop goes, and `DashboardLayout` passes `tasksCount` instead. `DashboardApp` renders `TasksTab` for the tab, keeps the count as it keeps `reviewsCount` (a fetch, refreshed on `tasks-changed` and when the event stream opens) and registers `'go.tasks': go('tasks')`. In `core/settings/keymap.ts`, `go('tasks', 'Tasks', 'KeyT')` replaces the `tasks.toggle` command (same leader keys, `g t`). `TasksPanel.tsx`, its test and its CSS are deleted.

**Settings on the page.** `state/appearance.ts` already holds the page's settings values. It gains `useTaskBoard(): { design: TaskDesign; tilt: boolean }` and `setTaskBoard(patch)`, written as `setAppTheme` is: the page changes at once, `saveSetting` writes config.json, and a failed save puts the old value back. Two things there are the theme's alone today and must cover the board's values too: `recompute()` tells subscribers only when the theme or the terminal changed, and `take()` keeps only `theme` from a read that crosses a save. A change of `tasks.design` or `tasks.tilt` must reach `useTaskBoard`'s subscribers, and a read that lands while one of them is being saved must not put the old value back.

**`TasksTab`** (`components/Dashboard/tabs/TasksTab.tsx`, still the page; it keeps exporting `taskSlug`):

```ts
interface Props {
  sessions: SessionSummary[];
  onOpenSession: (id: string) => void;
  /** Start a worktree from this task (DashboardApp opens New worktree and links the task when it is created). */
  onStart: (task: TaskItem) => void;
}
```

- `PageHeader compact` "Tasks", as today (so web-ui.md's list of compact pages stays true); on its right a `Segmented` **Open · N / Done · N / All** (default Open, kept while the page is mounted) and a small **Design ▾** `Button` that opens the shared `Menu`: the three designs as checked items, then **Tilt the notes** as a checked item (shown only in Sticky notes).
- A quick-add row: an `Input` ("Jot a task and press Enter…") and a primary `Button` **Add note**. Beside it one quiet line: "Right-click a note for more · drag to reorder", and the key for `go.tasks` when one is bound (`keyLabel`).
- The board: a `ul.wd-task-board.wd-task-board-<design>` of open notes, then, in Done and All, a `SectionTitle` "Done · N" and the pile.
- Empty: the two messages the page has today.

`components/Tasks/` is a new folder, on purpose: a page's own pieces have a folder of the page's name (`components/Plan/`, `components/Review/`), while `Dashboard/` holds the shell and what several pages share. `src/core/tasks/` and `tests/core/tasks/` are new for the reason given under "Shared, pure".

**`TaskNote`** (`components/Tasks/TaskNote.tsx`, new): one note, the same markup in all three designs (`li.wd-task-note.wd-note-<colour>`, `tabIndex={0}`, `data-task-note`, `draggable` when open).

- Top strip: **+** (puts the keyboard in the quick-add field) and **✓** (mark done). In the pile: **↶** Reopen instead of both.
- Its text. A click, F2 or Enter on it, or the menu's Edit text, edits it in place in a `TextArea`: Enter saves, Shift+Enter is a new line, Esc puts it back, leaving the field saves. Shown with its line breaks. Always React text, never HTML.
- Bottom: the session chip or **Start a worktree**, and its age on the right (`relativeTime`, `utils/time.ts`; a done note: "done 2h").
- The chip: `StatusIcon` + `target · branch` for a live session, a button that opens it; the same, dashed, for an archived one; for a link whose session is gone, the stored name, muted, not a button, with "This session no longer exists" as its title.
- Tilt: in Sticky notes with tilt on, an inline `--note-tilt` of -1.5° to 1.5° from the task's id (`tiltOf`), so a note keeps its tilt between renders.

**The menu** (right-click or the keyboard's menu key; the shared `Menu`), built by a pure `noteMenu(task, ctx)` in `state/task-board.ts`:

| Note | Items |
|---|---|
| Open, no link | Start a worktree from it · Link to a session… · Edit text (F2) · Colour (six swatches, the current one marked) · Mark done · Delete (danger) |
| Open, linked | Open its session · Link to another session… · Unlink · Edit text · Colour · Mark done · Delete |
| Done | Reopen · Colour · Delete |

**Link to a session…** opens `LinkSessionDialog` (`components/Tasks/LinkSessionDialog.tsx`, new): a `Dialog` (`md`) with a filter `Input` and the live sessions as `ListRow`s (`StatusIcon`, `target · branch`, your title when you gave one); a pick sends `PATCH {session: id}`.

**Start a worktree.** `DashboardApp` remembers the task's id in a ref, opens New worktree with `{ branch: 'todo/' + taskSlug(text) }` (as today), and in the dialog's `onCreated(sessionId)` sends `PATCH /api/tasks/<id> {session: sessionId}`; closing the dialog without creating forgets the id.

**Drag to reorder** (open notes only): native drag events, as the rail does (`SessionRail.tsx`): `onDragStart` on the note, `onDragOver` picks before or after by the half the pointer is in (left / right in the two board designs, top / bottom in List), the list takes the drop, and the drop indicator is an accent line on that side. The drop calls `POST /api/tasks/:id/move`; the page shows the new order at once and takes the server's on answer. **Alt+↑ / Alt+↓** on a focused note move it one place earlier or later: the page registers `row.move-up` / `row.move-down` and returns `false` when no note has the focus, so the rail still gets the key.

**`state/task-board.ts`** (new, pure, in the SPA): `TaskFilter`, `taskCounts`, `shownTasks(tasks, filter)` (open in order; done, finished last first), `tiltOf(id)`, `linkedSession(task, sessions)`, `noteMenu(task, ctx)`, `dropBefore(rect, x, y, design)`, `beforeIdForDrop(openIds, overId, before)`. Pattern to mirror: `state/rail-menu.ts`, `state/rail-row.ts`.

### The three designs (`styles/pages/tasks.css`, new; imported in `main.tsx` after `dashboard.css`)

| Design | Look | Colours |
|---|---|---|
| **Sticky notes** | A wrapping grid of square notes: paper with a soft top-to-bottom gradient, a darker strip on top, a small shadow, the text in a handwriting face, the tilt. | Six fixed pastel papers with one dark ink, the same in every app theme (paper is paper). Set per note as `--note-paper`, `--note-strip`, `--note-ink` by `.wd-note-<colour>`. |
| **Cards** | The same grid, flat: the app's surface and border, the note's colour as a 3 px top edge, the app's typeface, no tilt, no shadow. | Only theme tokens for surface and text (`--bg`, `--border`, `--fg`, `--muted`); the edge is `--tag-yellow / -blue / -green / -purple`, a pink of its own per light and dark base, and `--border` for white. |
| **List** | One row a note: a colour square, the text, the chip, the age, ✓. Dense, for many tasks. | Theme tokens; the square takes the note's edge colour. |

- The handwriting face is a new token in `tokens.css`: `--font-hand: 'Segoe Print', 'Bradley Hand', 'Chalkboard SE', 'Comic Sans MS', cursive`. Fonts already on the computer; Dirigent ships none (as with the terminal's font). It goes in the shared `:root` block of `tokens.css`, not in a theme's block (`tests/web/theme-tokens.test.ts` requires every named theme to define what the dark block defines).
- The Cards pink is the page's own custom property in `tasks.css`, set for the light and the dark base there; it is not a token in `tokens.css`, for the same reason.
- The menu's colour row is the shared `MenuSwatches`, which paints a swatch from `--tag`. `noteMenu` gives each swatch a class of the page's own (`wd-note-swatch-<colour>`) and `tasks.css` sets `--tag` for the six (white with an edge that shows on a light menu). The rail's `colorSwatches` is not reused: it is typed to `RailColor` and adds "No color".
- The grid's column width and a note's size are the page's own layout (`grid-template-columns: repeat(auto-fill, minmax(…))`); text sizes, corners and gaps come from the scale's tokens.
- A page places a shared piece and never restyles one (web-ui.md): the note's own classes carry the look; no rule reaches a `Button`, `Chip`, `Input` or `Badge` inside a note to change its look. The chip and the strip's + and ✓ are the note's own elements (`button.wd-task-note-chip`, `button.wd-task-note-tool`), not restyled `Chip`s or `Button`s.
- The old list rules (`.wd-task-list`, `.wd-task-row…`, `.wd-task-add…`, `.wd-task-text`, `.wd-task-edit`, `.wd-task-action`, `.wd-task-remove`) leave `dashboard.css` for `tasks.css` or go, with the panel's (`.wd-tasks-popover`, `.wd-tasks-panel…`).
- In the UI the design is called "Sticky notes". No Microsoft name, font file or artwork is shipped.

### Docs

- `.claude/references/work/tasks.md` (new, listed in CLAUDE.md's Reference table under Other pages): the page, the three designs, colour and order, the link, the routes, the settings.
- `.claude/references/work/session-navigation.md`: the top bar paragraph (Tasks is a tab; `#/tasks`), the `§` line on popovers (Tasks is no longer one).
- `.claude/references/work/cli-commands.md` (`--color`), `.claude/references/work/source-layout.md` (`core/tasks/`), `docs/features.md`, `docs/reference.md`.

## Security and compliance impact

`security_impact: none`. No auth, secret, token, payment or personal-data path is touched. The three task routes are mutating POST / PATCH routes on the local server, already behind `refuseReason` (§1.5). A link is set from a session id the server looks up itself; nothing from the browser is used as a path. Task text is shown as React text. No new dependency.

## Change manifest

| Path | Action | Purpose |
|---|---|---|
| `src/core/tasks/task-board.ts` | create | Pure: colours, designs, order, move, link text |
| `src/core/tasks.ts` | modify | `color`, `position`; ordered `getTasks`; first on add and reopen; `setTaskColor`, `setTaskLink`, `moveTask` |
| `src/core/settings/settings-schema.ts` | modify | `tasks.design`, `tasks.tilt` in Theme |
| `src/core/settings/keymap.ts` | modify | `go.tasks` replaces `tasks.toggle` |
| `src/server/routes/panes-routes.ts` | modify | Colour on POST; colour and session on PATCH; `POST /api/tasks/:id/move` |
| `src/server/demo/scenario.ts` | modify | Demo tasks with colour, order and a link; colour, link, move |
| `src/server/demo/demo-server.ts` | modify | The same three routes, checked by hand |
| `src/commands/todo.ts` | modify | `--color`; the list in the board's order |
| `src/cli.ts` | modify | The help line of `dirigent todo add` names `--color` |
| `src/web/src/api/panes.ts` | modify | `TaskItem.color` / `position`; `createTask`, `updateTask`, `moveTask` |
| `src/web/src/state/dashboard-route.ts` | modify | The `tasks` tab; `#/tasks` |
| `src/web/src/state/appearance.ts` | modify | `useTaskBoard`, `setTaskBoard` |
| `src/web/src/state/task-board.ts` | create | Pure view logic: filter, counts, tilt, link, menu, drop |
| `src/web/src/state/modal-open.ts` | modify | Its comment names the Tasks panel (mechanical) |
| `src/web/src/components/Dashboard/tabs/TasksTab.tsx` | modify | The page: header, quick add, board, pile, drag, keys |
| `src/web/src/components/Tasks/TaskNote.tsx` | create | One note |
| `src/web/src/components/Tasks/LinkSessionDialog.tsx` | create | Pick a session to link |
| `src/web/src/components/Dashboard/TopNav.tsx` | modify | The Tasks tab and its count; the panel slot goes |
| `src/web/src/components/Dashboard/DashboardLayout.tsx` | modify | `tasksCount` in place of the `tasks` slot |
| `src/web/src/apps/DashboardApp.tsx` | modify | The tab's page, the count, `go.tasks`, linking on create |
| `src/web/src/components/Dashboard/TasksPanel.tsx` | delete | The panel |
| `src/web/src/styles/pages/tasks.css` | create | The board and its three designs |
| `src/web/src/styles/dashboard.css` | modify | The panel's and the old list's rules go |
| `src/web/src/styles/tokens.css` | modify | `--font-hand` |
| `src/web/src/main.tsx` | modify | Import `tasks.css` (mechanical) |
| `.claude/references/work/tasks.md` | create | The area's reference |
| `.claude/references/work/session-navigation.md` | modify | Top bar, popovers |
| `.claude/references/work/cli-commands.md` | modify | `--color` |
| `.claude/references/work/source-layout.md` | modify | `core/tasks/` |
| `.claude/references/work/configuration.md` | modify | `tasks.design`, `tasks.tilt` among the config keys |
| `CLAUDE.md` | modify | `tasks.md` in the Reference table |
| `docs/features.md` | modify | Tasks is a page |
| `docs/reference.md` | modify | `g t`, `dirigent todo --color` |

## Test manifest

| Path | Action | Covers |
|---|---|---|
| `tests/core/tasks/task-board.test.ts` | create | SC3 |
| `tests/core/tasks.test.ts` | create | SC3, SC4 |
| `tests/architecture/boundaries.test.ts` | modify | SC5 (`SPA_SHARED`) |
| `tests/architecture/demo-separation.test.ts` | modify | SC5 (the demo's allowed core modules) |
| `tests/core/settings/settings.test.ts` | modify | SC11 |
| `tests/core/settings/keymap.test.ts` | modify | SC1 |
| `tests/server/routes/panes-routes.test.ts` | modify | SC5 |
| `tests/server/demo/demo-server.test.ts` | modify | SC5 |
| `tests/commands/todo.test.ts` | create | SC6 |
| `tests/web/task-board.test.ts` | create | SC8, SC9 |
| `tests/web/appearance.test.ts` | modify | SC11 |
| `tests/web/tasks-tab.test.ts` | modify | SC7, SC8, SC9, SC10, SC11 |
| `tests/web/tasks-style.test.ts` | create | SC12 |
| `tests/web/top-nav.test.ts` | modify | SC1 |
| `tests/web/dashboard-route.test.ts` | modify | SC2 |
| `tests/web/tasks-panel.test.ts` | delete | none (it goes with the panel) |
| `tests/web/modal-open.test.ts` | modify | none (a test's title names the Tasks panel; mechanical) |
| `e2e/demo.spec.ts` | modify | SC14 |

Waivers (+C #16): `main.tsx`, `tokens.css`, `dashboard.css` and `modal-open.ts` have no test of their own; `tests/web/ui.test.ts` (every page stylesheet imported after `dashboard.css`), `tests/web/tasks-style.test.ts` and the full suite cover them. `DashboardLayout.tsx` and `DashboardApp.tsx` are covered by `tests/web/top-nav.test.ts`, the suite's existing dashboard tests and `e2e/demo.spec.ts`. The docs have SC15.

## Implementation batches

| Batch | What | Depends |
|---|---|---|
| B1 | Core: the pure module and the store | none |
| B2 | Settings: design and tilt | B1 |
| B3 | Routes and the demo | B1 |
| B4 | `dirigent todo --color` | B1 |
| B5 | Tasks is a tab (today's list in it); the panel goes | none |
| B6 | SPA data and state | B1, B2 |
| B7 | The board: notes, menu, link, drag, three designs | B5, B6 |
| B8 | The demo in a browser, and the docs | B3, B4, B7 |

Detail, files and verification per batch: `docs/plans/2026-12-20-tasks-board.md`.

## Constitution Check

| Rule | How this design satisfies it |
|---|---|
| §0.1 / §2.5 | Every new relative import ends in `.js` (`../tasks/task-board.js`); `npm run typecheck` in every batch. |
| §0.2 / §5.2 | Every read-then-write of a task (`moveTask`, add-first, reopen-first, colour, link) is one `tx()`, with no `await` inside it. |
| §0.3 / §2.3 | React only under `src/web/`; `task-board.ts` in core is plain TypeScript. |
| §1.5 | New and changed routes are POST / PATCH behind `refuseReason`; `GET /api/tasks` still changes nothing. |
| §2.1 | `todo.ts` and `panes-routes.ts` call core; core imports neither. The session lookup for a link is core's `findSessionById`. |
| §2.7 | Core and the routes print nothing; only `commands/todo.ts` prints. |
| §2.8 | The new core module is in a feature folder, `core/tasks/`; its test in `tests/core/tasks/`. |
| §4.1 / §4.2 | Every behaviour has a test, in `tests/` mirroring `src/`. |
| §5.5 | Stored task rows are shape-checked as they are read; a bad `color` or `position` is dropped, never cast. (Tasks are not per session, so `purgeSessionRows` is unchanged.) |
| web-ui.md § "A page places a piece; it never restyles one" | `tasks.css` styles only the page's own classes; `tests/web/ui.test.ts` holds it. |
| web-ui.md § "A new size is a new token" | The one new token is `--font-hand` (a typeface, in `tokens.css`); text sizes, corners and gaps use the scale. The grid's column width is layout, as other pages' column widths are. |
| web-ui.md § "WHEN adding or changing a page, use these pieces" | `PageHeader`, `Segmented`, `Button`, `Input`, `TextArea`, `Menu`, `Dialog`, `ListRow`, `SectionTitle`, `Badge`. |
| session-navigation.md § popovers carry `data-popover` | The Tasks popover is removed; nothing new is a popover. |
| settings.md § "WHEN adding a setting a user would change, add it to `SETTINGS`" | `tasks.design` and `tasks.tilt` are in `SETTINGS` with the defaults the page really uses. |
| CLAUDE.md "When you change behaviour, update that area's file" | `tasks.md` (new, listed), `session-navigation.md`, `cli-commands.md`, `source-layout.md` in the same change. |

No rule is bent.

## Risks and assumptions

- [VERIFIED:src/core/settings/keymap.ts] A `tasks.toggle` binding a user wrote in config.json (`keys.bind`) is kept and runs nothing once the command is gone ("An unknown command's bindings are kept … but run nothing"). They bind `go.tasks` instead; `tasks.md` and `docs/reference.md` say so. No migration is written.
- [VERIFIED:tests/architecture/demo-separation.test.ts] The demo may not import zod, and may import only listed core modules: its routes check bodies by hand with `isTaskColor`, and `core/tasks/task-board.js` is added to its list.
- [VERIFIED:tasks/lessons.md] A page that makes a new call breaks every test whose mock of `api/panes.js` lacks it. `DashboardApp` now calls `fetchTasks` for the count: B5 runs all of `tests/web` and adds the call to the mocks that need it (a test-file change outside the manifest of that kind is noted in the batch report, not silent).
- [VERIFIED:tests/web/session-rail-order.test.ts] jsdom has no `DragEvent`: the drag tests build a plain `Event` with `dataTransfer` and the pointer's position defined on it, as that file does.
- Kept by the user on 2026-12-20: The filter opens on **Open** (as today's list does) and the Done pile lists every done note, the newest first. The mock-up shows All with "Done · 3 this week"; say so at the gate if you want All as the default or the pile cut to a week.
- Kept by the user on 2026-12-20: A task added with `dirigent todo add` also goes first (one rule for every way of adding), so `dirigent todo` lists the newest first until you reorder. Today it lists the oldest first.
- Decided by the user on 2026-12-20: Cards is the default design (`tasks.design: cards`), since it follows the app theme; Sticky notes is one pick away in the Design menu.
- Risk: the handwriting face differs by computer (Segoe Print on Windows, Bradley Hand or Chalkboard SE on a Mac, the system's cursive on Linux). Accepted; no font is shipped. Mitigation: the note's size does not depend on the face (fixed line height, the text scrolls inside the note when long).
- Risk: `DashboardApp.tsx` and `dashboard.css` are edited in B5 and B7. Mitigation: B7 depends on B5.
- Risk: `e2e/demo.spec.ts` has a test of the Tasks panel, which fails from B5 until B8 rewrites it. Accepted: the e2e suite is not part of `npm test`, and B8 runs it (SC14).
- dirty-worktree: `bash.exe.stackdump` (untracked, there before this work) is not part of the change and is not touched.
- Rollback: revert the branch's merge. Rows written meanwhile keep `color` and `position` in their JSON, which the older code ignores (`isTask` checks only `id` and `text`), and the two settings are ignored keys in config.json.
- No new dependency.
- Lessons consulted (`tasks/lessons.md`): the `api/panes.js` mock lesson (above); tests are type-checked by `npm run typecheck`; Windows-safe test commands (no shell in the new tests); the work-sessions skill's 9,500-character guard is not touched (no skill text changes).

## Rejected alternatives

- **Free placement** (x / y per note): decided against by the user; it has no meaning in List and needs rules for overlap and narrow windows.
- **Design and tilt in state.db `meta`** (as `ui:rail-view`): needs a route, a demo route, a client call, an entry in the export list and, to reach other processes, a trigger with a schema version bump. A setting needs none of these.
- **Moving `core/tasks.ts` into `core/tasks/`**: a rename across the CLI, the routes, the demo, tests and two rule files, for no behaviour. Left where it is.
- **A drag-and-drop library**: the rail already reorders with native drag events; one more list does not justify a dependency.
- **Shipping a handwriting font**: a font file and its licence to carry; system fonts do.
- **`link` set from the browser as text**: the server would have to trust a name. A session id it looks up itself is checked by construction.

## Out of scope

- Free placement of notes, and a corkboard design.
- Keeping the Tasks panel, or any quick-add popover from other pages.
- Shipping a font; a per-note font or size.
- Due dates, reminders, tags, search, or selecting several notes.
- `dirigent todo` subcommands for moving, linking or recolouring an existing task, and `--json`.
- Tasks from Jira or GitHub issues, or sync with either.
- A state.db schema version bump or a new table.
- A guided-tour step for Tasks.
- A migration of `tasks.toggle` key bindings.
- Renaming the keymap group "Rail row" of `row.move-up` / `row.move-down`, which a note now uses too.
- The pre-existing gap that `/api/tasks` has no body-size limit of its own.
- A `CHANGELOG.md` entry: it is written with the release (the two changes merged since 3.0.4 did not touch it).
- `bash.exe.stackdump` in the checkout (untracked, not this work's).

## Prior Work Check

- match: `src/core/rail/session-order.ts:28` `moveSession` — pure "move before" over string ids with a previous manual order. Genuinely different (tasks reorder a numeric id list with no unplaced rows); `orderAfterMove` mirrors its shape. **Mirror, do not reuse.**
- match: `src/core/rail/rail-layout.ts:20` `RAIL_COLORS` (red, orange, yellow, green, blue, purple) and `src/web/src/state/rail-menu.ts:14` `colorSwatches`. A different set (no pink, no white; a mark, not a paper) and typed to `RailColor`. The menu's swatch row (`MenuSwatches`, `ui/Menu.tsx`) **is reused**; the colour list is the tasks' own.
- match: `src/web/src/utils/time.ts` `relativeTime` — **reused** for a note's age; no new formatter.
- match: `src/web/src/components/Dashboard/StatusIcon.tsx`, `displayStatus` (`core/sessions/session-view.ts`) — **reused** for the chip.
- match: `src/web/src/components/Dashboard/SessionRail.tsx:433` native drag handlers — the pattern is **mirrored**; the rail's handlers are bound to sessions, groups and the Older edge and are not extracted.
- match: `src/web/src/state/appearance.ts` `setAppTheme` — the save-a-setting-from-the-page pattern, **extended** in place for the board.
- (no other matches; synonyms tried: "sticky", "note", "board", "kanban", "position", "reorder", "swatch", "tilt")

Verdict: PASS (reuse where it exists; nothing duplicated).

## Open questions

None. The two `[ASSUMED]` defaults above (the filter opens on Open; `dirigent todo add` puts a task first) were shown at the approval gate on 2026-12-20 and kept; the third, the default design, was changed to Cards there.
