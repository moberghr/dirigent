# Paths in the terminal

A file path in a terminal's text. The security rule is §1.5b (`.claude/rules/security-local-servers.md`).

## Paths in the terminal

**Paths in the terminal** (asked for: a file Claude names could not be opened from the tab). A path in the web terminal's text is a link when it exists: a `file://` address, an absolute path, a relative one, or a bare file name, each with an optional `:line` (`findPathRefs`, `splitLine`, `core/worktree/terminal-path-refs.ts`, pure, shared with the SPA).

A path that runs to the last column continues on the next row — xterm's own wrap, and the rows Claude Code breaks itself, whose continuation is indented (`joinRows`); the joined text is tried first and kept only when it exists, else the piece on its own row (`rowLinkCandidates`, `pickLinks`, `state/terminal-links.ts`). The tab asks the server which candidates exist (`POST /api/sessions/:id/terminal-paths/resolve`, at most 50, answers kept 10 s per terminal: `createPathCache`) and only those underline on hover.

The server resolves a relative path against the group's folder, then each repo, then the session's listed files by name or by the end of their path — one match is the file, several are "ambiguous" (`resolveTerminalPath`, `core/worktree/terminal-paths.ts`).

A plain click opens it (`POST …/terminal-paths/open`), and how is the server's decision from the real path, links followed first: `html`, `pdf` and images (`VIEWER_EXTENSIONS`) with the system's default app, any other file in config `editor` at its line (`startEditor`, `core/platform/launch.ts`, which the Code tab's Open in editor uses too), a folder revealed in the file manager, an ambiguous name in the Ctrl+T code search with it typed in (`work:code-search`).
Right-click on a path: Open, Open in editor, Reveal in Finder / Show in Explorer, Copy path, with the real path as the menu's footer; right-click anywhere else is the browser's menu.

A terminal hyperlink (OSC 8) with a `file://` target goes the same way; web links are as before (`openLink`). The demo says no path exists.

## Rule

- § The server never starts a file a terminal named: the default app gets only `VIEWER_EXTENSIONS`, judged on the real path; everything else is shown in the editor or revealed, and a folder is never opened (a `.app` is a folder that runs). WHEN adding a type to that list, it must be one its default app only displays. The open route resolves the path again and takes nothing else from the browser, and both routes stay `POST` (security §1.5b).
