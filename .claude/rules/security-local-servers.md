---
paths:
  - "src/server/**"
  - "src/core/pty/pty-host*.ts"
  - "src/core/pty/terminal-tickets.ts"
  - "src/core/worktree/terminal-path*.ts"
  - "src/core/sessions/shown-file.ts"
  - "src/core/agents/claude/temp-folders.ts"
  - "src/core/platform/{network-mounts,page-errors,logger,launch}.ts"
  - "src/web/src/api/{panes,terminal-socket}.ts"
  - "src/web/src/state/{page-errors,terminal-links}.ts"
  - "src/web/src/components/Dashboard/ShownFilePane.tsx"
  - "src/web/src/components/Terminal/PtyView.tsx"
  - "src/web/src/components/ErrorBoundary.tsx"
  - "desktop/src-tauri/src/**"
  - "tests/server/**"
---

# Security: local servers and pages (§1.5a–§1.5d)

> The detail behind `security.md` §1.3 and §1.5, which are always loaded. It loads when you open the server, the PTY host's connection code or the pages they serve.

- **§1.5a** [CONVENTION] The PTY host takes a browser's connection only with a one-time ticket dirigent web issued for that terminal and the page's own loopback origin (`core/pty/terminal-tickets.ts`); everything else on it needs the token, which never reaches a page.
  - WHEN adding a way for a page to reach the host, go through a ticket, never the token.
- **§1.5b** [CONVENTION] A path from a terminal's text is untrusted (an agent prints what it read), and the terminal-path routes (`src/server/routes/terminal-path-routes.ts`) take any path on disk, unlike the Code tab's, which take only listed files. So:
  - both are `POST` (a page on another site cannot ask which files exist, nor open one);
  - the open route resolves the path again itself;
  - the system's default app gets only the viewer types (`VIEWER_EXTENSIONS`, `core/worktree/terminal-paths.ts`), judged on the real path with links followed, and everything else is shown in the editor or revealed — never started.
  - Another machine's path is never looked at (`refusedPath`: a `file://` host, two leading separators — on Windows asking whether `\\host\share\x` exists already sends that host the user's credentials).
  - Nor is a path on a network volume (`onNetworkVolume`, `core/platform/network-mounts.ts`: the mount table's nfs/smb/afp/webdav/autofs mounts and macOS's `/home`, `/net`, `/Network`) — asking whether a CI log's `/home/runner/…` exists made macOS prompt for network-volume access, and a share that is away can hang the check.
  - Accepted: an `html` or `svg` file opens in the browser with its scripts, as any file you open yourself does; and a file swapped between the check and the open is the agent's own file either way.
  - WHEN adding another way to open a path the browser sends, keep all of these.
- **§1.5c** [CONVENTION] A session's shown HTML (`GET /api/sessions/:id/show/page`, `core/sessions/shown-file.ts`) is an agent's page, run with its scripts:
  - it is served only as the file shown now (the browser names no path), with `Content-Security-Policy: sandbox allow-scripts allow-popups allow-forms` (`SHOWN_PAGE_SANDBOX`) — never `allow-same-origin`, never top navigation — `nosniff` and `no-store`, and framed with the same `sandbox`.
  - From its opaque origin it can never read dirigent web's answers because no route sends CORS headers (`tests/server/no-cors.test.ts`) — that is what protects your data; `refuseReason` refuses its requests besides (§1.5: `Sec-Fetch-Site: cross-site`, and `Origin: null` on every method).
  - In the desktop app it can't ask the app anything (restart, update, badge): asks carry a per-launch secret only the window's top page is handed (`updates.rs` `ask_secret`, `askUrl`).
  - Accepted: it can navigate its own frame to a web page, which the app opens in your browser, as a link you click would.
  - A shown file outside the session's folders may only be in its agent's own scratch folders (`tempFolders`): under a root that is a real folder of yours nobody else can write (`/tmp` is shared: `sessionTempFolders` checks owner and mode, follows no link on the root or the session's folder), the file judged on its real path, another machine's path refused before it is looked at (`refusedPath`), re-checked on every read and read without following a link (`readShownFile`, `O_NOFOLLOW`, bounded).
  - The other kinds a session shows are served by the same rule — only the file shown now and only as its own kind, located again on every read, read without following a link, bounded, `nosniff`, `no-store`: an image and a video (`…/show/video`: in ranges of at most 4 MB, `readShownRange`) with `Content-Security-Policy: default-src 'none'; sandbox`; a CSV or TSV only as text the page draws as React text, never HTML.
  - A PDF (`…/show/pdf`) is the one exception to the sandbox, chosen: it is drawn by the browser's own viewer, which Chromium doesn't run in a sandboxed document, so neither its response nor its frame carries `sandbox`. What holds for it instead: it is served only as `application/pdf` with `nosniff` (a file named `.pdf` that holds HTML is a broken PDF, never a page of this origin), only for a shown file whose name ends in `.pdf`, and a viewer confines a PDF's own scripts itself — they are never this origin's scripts.
  - Never serve any other type from that route, and never drop its `nosniff`. WHEN changing that route or what may be shown, keep all of these.
- **§1.5d** [CONVENTION] `POST /api/page-errors` (`src/server/routes/page-error-routes.ts`) lets the page write to the debug log, so it is held to:
  - a POST behind `refuseReason` (§1.5: another site can't write to your log),
  - the body capped before it is read (`bodyLimit`, 32 KB),
  - read strictly (`cleanPageError`: anything off its shape refused),
  - every text made one plain line with no control characters (no terminal escape reaches someone who `tail`s the log) and cut,
  - at most `PAGE_ERROR_BURST` lines a minute.
  - What it stores is text, never shown as HTML (the error boundary shows its own error as React text).
  - WHEN changing that route or adding another way for a page to write to a log, keep all of these.
