---
paths:
  - "src/{core,commands,server}/**"
  - "tests/core/**"
  - "tests/server/**"
  - "tests/commands/**"
---

# State & Persistence (§5)

> No ORM. State is one SQLite file, `state.db`, plus a few files that stay files (`config.json`, `pty-host.json` and other discovery files, logs), all in Dirigent's folder. These rules write that folder as `~/.work/`; on a first install it is `~/.dirigent/` (§5.1). Tables, migrations and what is stored where: `.claude/references/work/state-storage.md`.

- **§5.1** [ENFORCED] Persistent state lives in Dirigent's folder, found with `configDirPath()` (reads: makes nothing) or `getConfigDir()` (makes it), `src/core/platform/config-dir.ts`: `~/.dirigent` when it is there, else `~/.work` when that is there, else `~/.dirigent`. NEVER write either name into a path yourself, and DO NOT scatter state writes to other locations. The desktop app picks the folder the same way (`home_folder`, `desktop/src-tauri/src/main.rs`): WHEN changing one, change both.
- **§5.2** [ENFORCED] Session state (history, status, comments, deliveries, PTY restore list, PR-watch keys, dev runs, tasks) lives in `~/.work/state.db` via `src/core/platform/db.ts` — the only module that imports the SQLite engine (architecture test). WHEN reading-then-writing it, do it inside one `tx()`; never hold a transaction across an `await`. For files that stay files (config.json, settings.json edits) keep `withFileLock` + `atomicWriteFile` (`src/core/platform/fs-safe.ts`).
- **§5.3** [ENFORCED] `config.json` is written atomically (`saveConfig` → `atomicWriteFile`; `tests/core/sessions/session-store.test.ts`). `saveConfig` takes no lock itself: WHEN changing a setting in the file (read, then write), go through `editConfig` (`src/core/worktree/repo-admin.ts`), which does both under `withFileLock` and keeps unknown keys. DO NOT add bare `fs.writeFileSync` writes for shared state.
- **§5.4** [CONVENTION] WHEN a lock target may not exist yet, call `ensureFile()` before `withFileLock` — proper-lockfile resolves the realpath before creating its sibling `.lock` dir (`ensureFile`, `src/core/platform/fs-safe.ts`).
- **§5.5** [CONVENTION] WHEN adding per-session state, add a table keyed by `session_id` and delete from it in `purgeSessionRows` (`src/core/platform/db.ts`), so removing a session removes it. Stored rows are parsed as `unknown` and shape-checked, never cast.
