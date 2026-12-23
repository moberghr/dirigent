# Starting programs

The rules for every place that starts a process, on all platforms (see also §1.1, `.claude/rules/security.md`). `core/platform/spawn.ts` and `program-path.ts` are the way; architecture tests check them.

## Spawning into a PTY

- § WHEN spawning into a PTY, let `resolvePtyCommand` (`core/pty/pty-session.ts`) build the command — never `cmd.exe /c <tool> <args>`: unescaped, `&`/`|`/`%` in a prompt or path run as commands on Windows. On Windows it starts the program PATH gives (`programFor`, `core/platform/batch-launch.ts`; never one in the worktree, a missing one throws "<name> not found on PATH"), and judges batch-ness on the file that really starts: an extension-less path (`C:\npm\claude`, `where`'s first line) is the `.cmd` beside it, as Windows and cross-spawn would start it.

It runs a batch file that starts a Node script — npm's `claude.cmd` — as node on that script (`nodeShimOf`; a Python module's shim as its Python), so the prompt is plain argv; the node is the shim's own node.exe, else PATH's when that is a real program, else work's own (`process.execPath`, `nodeFor`) — never a version manager's `node.cmd` (cmd.exe again: `"&echo X&"` ran through it).

Any other batch file goes through cmd.exe only with arguments free of its special characters (cmd.exe parses them twice: `"&echo X&"` ran, a line break cut the rest), and its first prompt is typed in once it's up instead (`typeWhenSettled`: after its first output and `PROMPT_SETTLE_MS` of quiet, at most `PROMPT_WAIT_MS`, once, never after it ended, through the agent's `input.submit`). `dirigent tree --no-host` (`launchAi`) goes through `launchFor` the same way and refuses such a prompt.

## Starting a program by its bare name

- § WHEN starting a program by its bare name, go through `core/platform/spawn.ts` (cross-spawn; it resolves the program itself) or name it `programPath('git')` for child_process (`core/platform/program-path.ts`). On Windows every lookup by bare name — node-which in cross-spawn, libuv, cmd.exe — tries the working folder first, so a `git.cmd`, `gh.cmd` or `git.exe` committed at a worktree's root (someone else's branch, opened by Review or Work on it) ran in place of git.

`programPath` is the absolute file on PATH (absolute PATH entries only; a hit kept per PATH and checked on use, a miss never kept) or, when there's none, a path that fails as not found — said as "<name> not found on PATH" (`explainNotOnPath`: the spawn wrapper does it, an `execFile` site whose error is shown calls it).
App Execution Aliases count (`isProgramFile`, `find-on-path.ts`: `wt.exe`, `winget`, the Store's `python` / `pwsh` in `%LOCALAPPDATA%\Microsoft\WindowsApps` are reparse points `stat` answers EACCES for; a hit `lstat` sees and that isn't a folder is one), or Windows Terminal looked not installed.

A name with a path in it is resolved against the start's cwd with PATHEXT, as Windows would. A start the caller answers about waits for it (`whenStarted`, `core/platform/started.ts`: Open in terminal says why the terminal didn't start, never ok).

### The user's own shell command lines

The user's own shell command lines (dev servers, status hooks, `dirigent run`) are the exception — and run with `shellEnv` (`core/platform/shell-env.ts`: `NoDefaultCurrentDirectoryInExePath=1`, so cmd.exe takes a bare name from PATH, never the worktree; a branch's own script runs by its path, `.\scripts\dev.cmd`);
only tool runs get it — not what you work in: the editor (`openInEditor`, `openVSCode`, Open in editor), a URL (`openUrl`) and the terminal app of Open in terminal (node's spawn, `terminal-launch.ts`) keep cmd.exe's usual lookup, since their own terminals and tasks would inherit the switch (the spawn wrapper's `keepCwdLookup: true`, taken off before cross-spawn sees it);
the spawn wrapper sets it for any other `shell: true` start, and for any program that resolves to a batch file (`BATCH_FILE`, `onPathOnly`; the PTY's `resolvePtyCommand` returns it as `env` for the `cmd.exe /d /s /c` it builds): cmd.exe runs that file in the worktree, and a bare name inside it (a non-shim `gh.cmd` calling `probex`) would otherwise run the branch's `probex.bat` (`tests/core/platform/batch-cwd-lookup.test.ts`: real cmd.exe, through the spawn wrapper, the CommandRunner and the PTY's command).

`tests/architecture/program-path.test.ts` checks every start (named, default and namespace imports, `require`, dynamic `import()`, `promisify`; cross-spawn's loads; `pty-session.ts` may hold cross-spawn for its one `_parse`; each shell-command file by the one expression it starts; `shell: true` with `shellEnv`), with self-tests of the check.

## Starting any process: windows and detaching

- § WHEN starting any process, give it `windowsHide: true` (or `false` with the reason: a window that is the point, a program sharing this terminal), and start a background program `detached: detachHere()` — POSIX only (`core/platform/process.ts`): on Windows a process with no visible console gives each console program it starts a window, so a run of them blinks across the screen, and a detached one has no console at all, which `windowsHide` can't fix (measured; the editor's `code.cmd`, the toast's PowerShell and `cmd /c start` all flashed).
  Only `spawnDetachedWork` (work's own servers, whose children are all hidden) stays detached.

`tests/architecture/windows-hide.test.ts` checks both; the tests' own calls get `windowsHide` from `tests/setup/hide-windows.ts`.
