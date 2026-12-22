# Plan: Tasks as a full tab, a board of notes in three designs

Spec: `docs/specs/2026-12-20-tasks-board.md` · Sidecar: `docs/specs/2026-12-20-tasks-board.json` · Issue: moberghr/dirigent#146 · Branch: `feat/tasks-board` (this session's worktree; never the main checkout)

Wave schedule: W0: B1 B5 · W1: B2 B3 B4 · W2: B6 · W3: B7 · W4: B8

Verification commands are quoted from CLAUDE.md → Tech Stack and Development (`npx vitest run <files>`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`, `npm run build`) and from `package.json` (`npm run test:e2e`, which builds and then runs Playwright).

Files in two batches on purpose (each pair has a dependency edge): `src/web/src/apps/DashboardApp.tsx` and `src/web/src/styles/dashboard.css` (B5, then B7).

Known red between batches: `e2e/demo.spec.ts` has a test of the Tasks panel. It fails from B5 until B8 rewrites it. The e2e suite is not part of `npm test`; B8 runs it.

Rules every batch keeps: relative imports end in `.js` (§0.1); new behaviour has its test in the same batch, under `tests/` mirroring `src/` (§4.1, §4.2); a file outside the batch's list is not edited without saying so in the batch report.

How the commands are run: in Bash (Git Bash on Windows), not PowerShell: they use `&&` and, in B8, `grep`. The repo-wide ones (`npm run typecheck`, `npm run lint`, `npx vitest run tests/web`) need a tree with no half-done batch in it, so the batches of one wave are built one after another in the one worktree (B1 then B5; B2, B3, B4 in turn) unless each is given a worktree of its own. Each batch also runs `npm run format:check` before its report, so a formatting slip shows in the batch that made it.

Decisions taken from the plan review (2026-12-20, no blocking finding):

- B3: `PATCH` checks the colour and looks the session up before its first write, so a refused request changes nothing.
- B5: also `TAB_LABEL` and the body's `switch (route.tab)` in `DashboardApp.tsx`, and every comment that still says Tasks is a panel (SC15 greps `src`).
- B6: `recompute()` and `take()` in `appearance.ts` cover only the theme today; the board's two values need both.
- B7: `--font-hand` in the shared `:root` block; the Cards pink is the page's own property in `tasks.css`; the menu's swatches get `--tag` from a class of the page's own; the page keeps `PageHeader compact`.
- Added to the manifest: `src/cli.ts` (B4), `tests/web/modal-open.test.ts` (B5), `.claude/references/work/configuration.md` (B8).

## B1: Core: the pure module and the store

- **Files:** `src/core/tasks/task-board.ts` (create), `src/core/tasks.ts`, `tests/core/tasks/task-board.test.ts` (create), `tests/core/tasks.test.ts` (create), `tests/architecture/boundaries.test.ts`
- **What:** `task-board.ts` with the exports the spec lists (`TASK_COLORS`, `TaskColor`, `TASK_COLOR_LABEL`, `isTaskColor`, `taskColor`, `TASK_DESIGNS`, `TaskDesign`, `asTaskDesign`, `orderTasks`, `firstPosition`, `orderAfterMove`, `taskLink`, `parseTaskLink`). In `tasks.ts`: `Task.color` and `Task.position`; rows shape-checked as they are read (a bad colour or position dropped); `getTasks()` in the board's order; `addTask(text, link?, color?)` and `uncompleteTask` put the task first; `setTaskColor`, `setTaskLink`, `moveTask`. `core/tasks/task-board.js` goes into `SPA_SHARED`.
- **Mirror:** `src/core/rail/session-order.ts`, `src/core/rail/rail-layout.ts`.
- **Acceptance:** SC3, SC4. A task keeps a colour and a position; a row without them reads yellow in id order; add and reopen put the task first; `moveTask` reorders only open tasks in one `tx()`, returns `null` for a task that is not open, and a task added from another connection meanwhile is still listed.
- **Verification:** `npx vitest run tests/core/tasks.test.ts tests/core/tasks/task-board.test.ts tests/architecture && npm run typecheck && npm run lint`
- **Boundary:** `task-board.ts` imports nothing, so the SPA and the demo can share it. Every read-then-write of a task is one `tx()` with no `await` inside. Stored rows are shape-checked, never cast. `SCHEMA_VERSION` stays 17. `addTask`'s existing callers compile unchanged.
- **Depends:** none (first batch; shares no file with B5 and reads no type another batch creates)
- **Governing constraints:** §0.1, §0.2, §2.5, §2.7, §2.8, §4.1, §4.2, §5.2, §5.5

## B2: Settings: design and tilt

- **Files:** `src/core/settings/settings-schema.ts`, `tests/core/settings/settings.test.ts`
- **What:** `tasks.design` (choice: `sticky` Sticky notes, `cards` Cards, `list` List; default `cards`, the user's choice at the gate; label "Tasks board design") and `tasks.tilt` (bool, default `true`; label "Tilt the sticky notes") in the existing Theme section.
- **Acceptance:** SC11 (the settings half). Both fields are in Theme with those defaults; the design ids in the schema equal `TASK_DESIGNS`; no new section.
- **Verification:** `npx vitest run tests/core/settings/settings.test.ts tests/web/settings-page.test.ts && npm run typecheck && npm run lint`
- **Boundary:** The schema stays import-free: the three design ids are written in it and a test holds them equal to `TASK_DESIGNS`. The Settings page's section list does not change.
- **Depends:** B1 (the test reads `TASK_DESIGNS`)
- **Governing constraints:** §0.1, §4.1, settings.md § "WHEN adding a setting a user would change, add it to `SETTINGS`"

## B3: Routes and the demo

- **Files:** `src/server/routes/panes-routes.ts`, `src/server/demo/scenario.ts`, `src/server/demo/demo-server.ts`, `tests/server/routes/panes-routes.test.ts`, `tests/server/demo/demo-server.test.ts`, `tests/architecture/demo-separation.test.ts`
- **What:** `POST /api/tasks` takes `color`; `PATCH /api/tasks/:id` takes `color` and `session` (a session id found with `findSessionById`, stored as `target:branch`; `null` unlinks); `POST /api/tasks/:id/move` with `{before}` answers `{task, tasks}`. The demo answers the same routes by hand (`isTaskColor`, `typeof` checks), finds the session in its own world and seeds tasks with colours and one link. `core/tasks/task-board.js` goes into the demo's allowed core modules.
- **Acceptance:** SC5. A bad colour is 400, an unknown session 404 `unknown session`, a move of a task that is not open 404, each changing nothing; every mutating route broadcasts `tasks-changed`; the demo behaves the same.
- **Verification:** `npx vitest run tests/server/routes/panes-routes.test.ts tests/server/demo/demo-server.test.ts tests/architecture && npm run typecheck && npm run lint`
- **Boundary:** Routes stay thin over `core/tasks.ts`. Every mutating route is POST or PATCH behind `refuseReason`, and `GET /api/tasks` changes nothing. A refused request changes nothing: `PATCH` checks the colour and looks the session up before its first write (today it writes the text, then `done`, in turn: `panes-routes.ts:206`), in the demo too, with a test for a body that carries a text and an unknown session. A link is stored only from a session id the server looks up itself, never from text the browser sent. The demo imports no zod and no core module outside its allowed list.
- **Depends:** B1
- **Governing constraints:** §0.1, §1.5, §2.1, §2.7, §4.1

## B4: `dirigent todo --color`

- **Files:** `src/commands/todo.ts`, `src/cli.ts`, `tests/commands/todo.test.ts` (create), `.claude/references/work/cli-commands.md`
- **What:** `dirigent todo add <text> --color <yellow|blue|green|pink|purple|white>` (a yargs option with `choices: TASK_COLORS`); the help line of `dirigent todo add` in `src/cli.ts` (line 133) names `--color`; the list in the board's order, naming a note's colour after its text when it is not yellow.
- **Acceptance:** SC6. `--color blue` stores blue; a colour that is not one of the six adds nothing and exits 1; the list is in the board's order; `cli-commands.md` says so.
- **Verification:** `npx vitest run tests/commands/todo.test.ts && npm run typecheck && npm run lint`
- **Boundary:** The command stays a thin yargs front over `core/tasks.ts` and is the only place that prints. `done`, `undo`, `rm`, `edit` and `--all` behave as before.
- **Depends:** B1
- **Governing constraints:** §2.1, §2.2, §2.7, §4.1

## B5: Tasks is a tab; the panel goes

- **Files:** `src/web/src/state/dashboard-route.ts`, `src/core/settings/keymap.ts`, `src/web/src/components/Dashboard/TopNav.tsx`, `src/web/src/components/Dashboard/DashboardLayout.tsx`, `src/web/src/apps/DashboardApp.tsx`, `src/web/src/components/Dashboard/TasksPanel.tsx` (delete), `src/web/src/state/modal-open.ts`, `src/web/src/styles/dashboard.css`, `tests/web/top-nav.test.ts`, `tests/web/dashboard-route.test.ts`, `tests/core/settings/keymap.test.ts`, `tests/web/tasks-panel.test.ts` (delete), `tests/web/modal-open.test.ts` (a test's title)
- **Also, easy to miss:** `TAB_LABEL` (`DashboardApp.tsx:125`, a `Record<DashboardTab, string>`) needs `tasks: 'Tasks'`, and the body's `switch (route.tab)` (`DashboardApp.tsx:935`) a `case 'tasks'`. Every comment that says Tasks is a panel is reworded, because SC15 greps `src` in B8: `dashboard-route.ts:16`, `modal-open.ts:7`, `DashboardApp.tsx:234`, `DashboardLayout.tsx:42`, `TopNav.tsx:28`.
- **What:** `DashboardTab` gains `'tasks'` and `OLD_TAB` loses its `tasks` entry. `TopNav`'s `TABS` gets `{ key: 'tasks', label: 'Tasks', hotkey: 't' }` between `issues` and `reviews` with a neutral count `Badge` (`aria-label="N open"`) while N > 0; its `tasks` slot prop goes and `DashboardLayout` passes `tasksCount`. `DashboardApp` renders `TasksTab` (as it is today) for the tab, keeps the count (a fetch, refreshed on `tasks-changed` and when the event stream opens) and registers `'go.tasks': go('tasks')`. In `keymap.ts`, `go('tasks', 'Tasks', 'KeyT')` replaces `tasks.toggle`. The panel, its test and its CSS rules (`.wd-tasks-popover`, `.wd-tasks-panel…`) are deleted; `modal-open.ts`'s comment no longer names the panel.
- **Acceptance:** SC1, SC2.
- **Verification:** `npx vitest run tests/web tests/core/settings/keymap.test.ts && npm run typecheck && npm run lint`
- **Boundary:** The list inside the tab behaves as it does today (the board is B7's). Nothing of Tasks is a popover any more. A `tasks.toggle` binding in a user's config is kept and runs nothing, with no migration. A test whose `api/panes.js` mock lacks `fetchTasks` gets the call added and is named in the batch report (lesson of 2026-12-10).
- **Depends:** none (shares no file with B1 and uses only today's `fetchTasks` and `TasksTab`)
- **Governing constraints:** §0.1, §0.3, §2.3, §4.1, session-navigation.md § popovers carry `data-popover`, web-ui.md § "WHEN adding or changing a page, use these pieces"

## B6: SPA data and state

- **Files:** `src/web/src/api/panes.ts`, `src/web/src/state/task-board.ts` (create), `src/web/src/state/appearance.ts`, `tests/web/task-board.test.ts` (create), `tests/web/appearance.test.ts`
- **What:** `TaskItem.color` / `position`; `createTask`, `updateTask` (colour, session) and `moveTask`. `state/task-board.ts`: `TaskFilter`, `taskCounts`, `shownTasks(tasks, filter)`, `tiltOf(id)`, `linkedSession(task, sessions)`, `noteMenu(task, ctx)`, `dropBefore(rect, x, y, design)`, `beforeIdForDrop(openIds, overId, before)`. `appearance.ts`: `useTaskBoard()` and `setTaskBoard(patch)`, written as `setAppTheme` is, with two differences: `recompute()` (`appearance.ts:126`) tells subscribers only when the theme or the terminal changed, and `take()` (`appearance.ts:156`) keeps only `theme` from a read that crosses a save. Both must cover `tasks.design` and `tasks.tilt`, each with a test.
- **Mirror:** `src/web/src/state/rail-menu.ts`, `src/web/src/state/rail-row.ts`, `setAppTheme` in `src/web/src/state/appearance.ts`.
- **Acceptance:** SC8 and SC9 (the pure half: the menu's items per kind of note, the linked session), SC11 (the page's half: the page changes at once, the setting is saved, a failed save puts the old value back).
- **Verification:** `npx vitest run tests/web/task-board.test.ts tests/web/appearance.test.ts tests/web/tasks-tab.test.ts && npm run typecheck && npm run lint`
- **Boundary:** `state/task-board.ts` is pure (no React, no fetch). The colours and designs come from `core/tasks/task-board.js`, never a second list. Today's `TasksTab` still compiles and passes its test.
- **Depends:** B1, B2
- **Governing constraints:** §0.1, §0.3, §2.3, §4.1

## B7: The board: notes, menu, link, drag, three designs

- **Files:** `src/web/src/components/Dashboard/tabs/TasksTab.tsx`, `src/web/src/components/Tasks/TaskNote.tsx` (create), `src/web/src/components/Tasks/LinkSessionDialog.tsx` (create), `src/web/src/apps/DashboardApp.tsx`, `src/web/src/styles/pages/tasks.css` (create), `src/web/src/styles/dashboard.css`, `src/web/src/styles/tokens.css`, `src/web/src/main.tsx`, `tests/web/tasks-tab.test.ts`, `tests/web/tasks-style.test.ts` (create)
- **What:** The page as the spec's "The page" and "The three designs" sections describe it: `PageHeader` with the Open / Done / All `Segmented` and the Design menu; quick add; the board (`ul.wd-task-board.wd-task-board-<design>`) and the Done pile; `TaskNote`; the menu from `noteMenu`; `LinkSessionDialog`; Start a worktree (`DashboardApp` remembers the task's id, opens New worktree on `todo/<slug>`, and links the task in `onCreated`); native drag to reorder and Alt+↑ / Alt+↓ (`row.move-up` / `row.move-down`, returning `false` when no note has the focus). `tasks.css` with the three designs, imported in `main.tsx` after `dashboard.css`; `--font-hand` in the shared `:root` block of `tokens.css` (line 15), never in a theme's block (`tests/web/theme-tokens.test.ts`); the Cards pink as the page's own property in `tasks.css`; the menu's colour row is the shared `MenuSwatches` with a class of the page's own per swatch (`wd-note-swatch-<colour>`), for which `tasks.css` sets `--tag` (white with an edge); the page keeps `PageHeader compact`; the old list rules (`.wd-task-list`, `.wd-task-row…`, `.wd-task-add…`, `.wd-task-text`, `.wd-task-edit`, `.wd-task-action`, `.wd-task-remove`) leave `dashboard.css`.
- **Mirror:** `src/web/src/components/Dashboard/SessionRail.tsx` (native drag handlers), `tests/web/session-rail-order.test.ts` (a drag test without `DragEvent`).
- **Acceptance:** SC7, SC8, SC9, SC10, SC11, SC12.
- **Verification:** `npx vitest run tests/web && npm run typecheck && npm run lint && npm run format:check`
- **Boundary:** A page places a shared piece and never restyles one: `tasks.css` styles only the page's own classes. Task text is React text, never HTML. The SPA sends a session id, never a path or a name. The sticky papers are fixed colours; Cards and List take surface and text only from theme tokens. No drag library and no font file.
- **Depends:** B5, B6
- **Governing constraints:** §0.1, §0.3, §2.3, §4.1, web-ui.md § "A page places a piece; it never restyles one", web-ui.md § "A new size is a new token", web-ui.md § "WHEN adding or changing a page, use these pieces"

## B8: The demo in a browser, and the docs

- **Files:** `e2e/demo.spec.ts`, `.claude/references/work/tasks.md` (create), `.claude/references/work/session-navigation.md`, `.claude/references/work/source-layout.md`, `.claude/references/work/configuration.md`, `CLAUDE.md`, `docs/features.md`, `docs/reference.md`
- **Also:** `configuration.md` lists `tasks.design` and `tasks.tilt` among the config keys (beside `theme` and `terminal.*`, line 19).
- **What:** The demo spec's Tasks test rewritten for the tab (open it, the count, add a note, a chip, switch the design). `tasks.md`: the page, the three designs, colour and order, the link, the routes, the settings, and that a `tasks.toggle` binding now runs nothing (bind `go.tasks`). `session-navigation.md`: the top bar paragraph and the `§` line on popovers. `source-layout.md`: `core/tasks/`. `CLAUDE.md`: `tasks.md` in the Reference table under Other pages. `docs/features.md`, `docs/reference.md`: Tasks is a page, `g t`, `dirigent todo --color`.
- **Acceptance:** SC13, SC14, SC15.
- **Verification:** `npm run test:e2e -- e2e/demo.spec.ts && npm run typecheck && npm run lint && npm run format:check && npm test && npm run build`, then SC15's two greps print nothing: `grep -rn "TasksPanel\|Tasks panel\|Tasks is a panel" .claude/references/work docs/features.md docs/reference.md src; grep -rn "tasks\.toggle" src`
- **Boundary:** The docs describe what was built; no behaviour changes in this batch. `tasks.toggle` is named only where the docs say it is retired.
- **Depends:** B3, B4, B7
- **Governing constraints:** §4.1, CLAUDE.md "When you change behaviour, update that area's file"
