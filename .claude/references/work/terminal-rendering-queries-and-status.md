# Terminal rendering: queries, identity and status

Part of `terminal-rendering.md` (the index of all sections).

## Who answers a query

An agent asks its terminal things (device attributes, the cursor position, whether a mode is on, the background colour) and waits for the answer. Before, the host passed on whatever each attached client answered: nobody answered with no client attached (Claude Code waits out its probe timeouts), and N clients answered N times. Now exactly one answers each query, decided as the output **arrives** at the host, not when anyone parses it.

- **No client attached**: the host's screen copy answers (`ScreenMirror.answerQueries`). The registry asks `now()` as each chunk arrives (`PtyRegistry.designate`); `ScreenMirror.write` marks that chunk with empty writes around it (xterm runs a write's callback after parsing it and before the next), and the answers xterm gives through `onData` while a marked chunk is parsed go to the PTY. So a chunk that arrived before a client attached is still the host's to answer when xterm parses it after the attach, and the client is not sent it (its snapshot has no query in it).
  - xterm answers: DA1, DA2, DSR 5n, CPR 6n, DECXCPR `? 6 n`, DECRQM (2026 included: the browser's xterm.js 6.0.0 answers the same), DECRQSS.
  - The host adds: OSC 10 / 11 / 12 and OSC 4 queries, which xterm.js leaves to its renderer. Answered from the last colour a client answered (`TerminalColors`, one per host process, fed every answer the host lets through), else the tab's theme (`TERMINAL_THEME`, shared with PtyView) and xterm.js's default palette, in xterm.js's `rgb:rrrr/gggg/bbbb` form. Only a colour value is ever repeated.
  - Silent, as in the browser: DA3, XTVERSION (xterm.js 6.0.0 has no handler), kitty `CSI ? u`, XTQMODKEYS, `CSI … t` window reports (windowOptions off), XTGETTCAP, OSC 52.
- **Clients attached**: the host stays silent, and one client's answers go through: the one used last (it typed or resized, `attached.lead()`: it has the PTY's size), else the first attached. Every client is still sent the query; the others' answers are dropped (`attached.replies`). Focus and mouse-motion reports go through from any client, as before, and don't count as use. What a client sent on its own is told from typing by `replyParts` (`core/pty/terminal-replies.ts`: the replies a frame is made of, or null when anything in it is typing); A frame with typing in it goes through whole, replies and all: typing is never dropped.
- **The answerer is fixed per chunk** until the next one arrives, so its late answer still goes through. A client that becomes the one used last after a query arrived (a new tab's post-replay resize) doesn't take that query over. When the answering client detaches, the next attached takes over (it was sent the same).
- **A client drawing its replay** has the query held for it and answers once it draws it.
- The relay (`terminal-ws.ts`) and `dirigent attach` are clients like any other: one host connection each.
- **Windows**: nothing assumes ConPTY passes every query on. Whatever reaches the host is handled the same; what ConPTY answers itself never arrives.

Left open: a query whose answering client leaves with no other attached stays unanswered (the screen copy parsed it as a client's). A double answer is possible if the answering client's reply comes after the next chunk designated another client. `CSI ? 997 ; n` colour-scheme reports are not recognised as replies, so they count as typing.

Compared: **opencode** answers every query in its daemon and drops what its client terminal answers. **Superset** v1 always answers in its headless emulator, and drops the renderer's answers only until the shell is ready (two answers after that); v2 has the renderer send its theme (`colors` frame) for the host to answer colour queries. **tmux** is itself the terminal: it answers everything and never forwards a client's answer.

## Terminal identity

What Claude Code (2.1.330, its bundled JS) reads to decide how to draw:

- **Colour depth**: `TERM_PROGRAM` first (iTerm.app, ghostty, WezTerm → 24-bit; Apple_Terminal → 256), then `COLORTERM === "truecolor" || "24bit"`, then `TERM` starting `xterm-256` → 256. The host now sets `COLORTERM=truecolor` when the environment has none (`terminalEnv`, `pty-session.ts`): xterm.js draws 24-bit, and without it Claude drew its theme in 256 colours and suggested "Set COLORTERM=truecolor".
- **Rendering profile** (`LS`): from the XTVERSION reply when there is one, else `TERM`, the multiplexer, then the terminal's name (`TERM_PROGRAM` verbatim, or `WT_SESSION` → windows-terminal …). The profile sets the widths it assumes (unless it measured them at startup, by CPR, which the host now answers), erase/insert behaviour and cursor resync.
- **Character encoding** (`utf8Locale`, `core/pty/pty-session.ts`; reported: a table copied from a session pasted as `‚îå‚îÄ Bygg√∞ab√≥l`): an environment naming no locale (`LC_ALL`, `LC_CTYPE`, `LANG` — the desktop app starts the host from launchd, which sets none) gets `LC_CTYPE=UTF-8` (macOS; `C.UTF-8` on Linux, nothing on Windows), only the encoding. Claude Code copies with `pbcopy`, which reads its input in the locale's encoding: Mac Roman without one (measured: `env -i pbcopy` mangles, `env -i LC_CTYPE=UTF-8 pbcopy` doesn't). § A locale you set wins, whichever it is.
- **Copying a plain drag** (`state/agent-copy.ts`, `PtyView`; reported: a box-drawn table pasted into Teams fell apart). Claude Code runs full screen and takes the mouse, so a drag selects in Claude Code, not in xterm: it copies plain text (`pbcopy`) and also sends OSC 52 (`ESC ] 52 ; c ; <base64>`). Teams pastes plain text in a proportional font. The tab keeps the OSC 52 text only when it comes within 5 s of your own left mouse-up (measured on 2.1.331: it is sent on the release, never before) in that terminal; your Cmd+C (the browser's `copy` event, nothing selected in xterm) then puts it on the clipboard again as text plus HTML (`terminalCopy`: a box-drawn or Markdown table becomes a real table). § Never from a program on its own: without your drag just before, an OSC 52 is ignored (a program can send one at any time), and a key you type (other than with Cmd), a new drag or 5 minutes forget it. The tab never writes the clipboard by itself: only inside your copy event. An xterm selection of its own (Option+drag) still wins.
- **Wheel**: `TERM_PROGRAM=vscode` (some versions) or an XTVERSION name starting `xterm.js` turns on its xterm.js wheel tuning (`wheelFlood`); otherwise the native-terminal curve.

Left as is, and why:

- **XTVERSION**: not answered. Answering `xterm.js(…)` would switch on the wheel tuning and change the profile for every session at once. Superset answers `Paradev (xterm.js)` only because it ships a wheel handler that sends what native terminals send. Measure Claude's scrolling in the tab with and without it before choosing.
- **TERM_PROGRAM and the other identity variables**: inherited from the terminal that started the host (`WT_SESSION` on purpose, so `dirigent tree --host` matches in Windows Terminal). Right for that native view, wrong for the tab: a host started from Ghostty tells Claude it draws into Ghostty (profile `ghostty`) while xterm.js draws. Options: drop them for sessions the dashboard starts, or set `TERM_PROGRAM=xterm.js` there (Claude's `xtermjs` profile).

## Status from the stream

An agent with no hooks got its status from a guess: working while it printed in the last 10 s (`output-status.ts`). Two sequences in its own output say it outright, and the mirror's parser already sees every byte. So the mirror keeps them (`core/pty/stream-status.ts`, `StreamStatus`), the host reports them on each PTY (`PtyInfo.signal`, additive: a host from before sends none and the guess stays), and the status reads them before the guess (`statusFromSignal`). The precedence and the mapping are in attention-inbox.md, "A tool with no hooks".

**The sequences, as read from their sources.**

- **OSC 9 ; 4 ; state ; percent** (ConEmu's progress, Windows Terminal's taskbar): 0 remove, 1 a percent, 2 error, 3 indeterminate, 4 paused.
- **OSC 7501 ; key=value:key=value** (the Program Status Protocol, rev 0.4, superlogical.com/rex/docs/build/program-status): `state` is idle, working, blocked, done or error, or `clear` (removes the record at `id` and those beneath it). With it: `id` (`a/b` paths, up to 8 segments, 128 bytes; none is the root record), `kind` (permission, question, auth: with blocked only), `progress` (0..100: with working or blocked only), `app`, and `title` / `msg` in base64. Either terminator. `OSC 7501 ; ?` is a probe, answered `OSC 7501 ; ?`.
- **Codex** (`codex-rs/tui/src/terminal_program_status.rs`): `ESC ] 7501 ; state=<s>:app=codex[:kind=<k>] ESC \`, and `state=clear` at exit, at ^Z and before handing the terminal to another program. It sends it whenever stdout is a terminal (not on a VTE older than 0.54), without probing. `done` follows a finished turn and becomes `idle` at your next key, paste or click (`acknowledge_program_status`, `app.rs`); `error` follows a failed one. No OSC 9;4.
- **opencode** (`packages/tui/src/context/program-status.ts`, through `@opentui/core`'s `setProgramStatus`, which doesn't probe): a root record (blocked, working or idle, summarising its sessions) and one child record per pending session (`id` = the session's, with `title` and `msg`); the root is cleared on exit.
- **Claude Code** (2.1.330, its bundle read): OSC 7501 with `app=claude-code`, `id`, `kind`, `progress`, `title`, `msg` — but only once the terminal answered its `OSC 7501 ; ?` probe (`programStatus` is off until then). OSC 9;4;3 (indeterminate) and 9;4;0 only where it decides the terminal shows them: ConEmu, Ghostty ≥ 1.2.0, iTerm2 ≥ 3.6.6 by `TERM_PROGRAM_VERSION`, never with `WT_SESSION`. Claude reports through hooks anyway, so its stream is not read (`statusFromOutput` returns nothing for `claude`).

**Parsing** follows xterm.js's own addons, rule for rule, so the mirror reads what a terminal on xterm.js would:

- **9;4** as `@xterm/addon-progress` (0.2.0): only `4;…`; more than three fields is nothing; a missing percent is 0, one over 100 is 100; a state past 4, or a percent that isn't digits where one counts, is nothing; error and paused keep the last percent when given 0, indeterminate always keeps it. Windows Terminal (`AdaptDispatch::DoConEmuAction`) differs at the edges: `9;4` alone clears, and fields past the third are ignored.
- **7501** as `@xterm/addon-program-status` (`ProgramStatusParser.ts`): pairs split on `:`, the last of a key wins; a pair without `=`, an unknown key, or a value outside `[A-Za-z0-9_.,+/=-]` is skipped; the report is discarded for a payload over 4087 bytes, an unknown key over 16 bytes, a malformed `id`, an `app` over 32 bytes, or a `title` / `msg` over its limit, not canonical base64, not UTF-8, or with a control character. A missing or unknown state is nothing.

Neither addon is a dependency. Each is a handler and a page of parsing; the program-status one is beta only (0.2.0-beta.x); both expect a browser terminal (addon-progress builds its emitter from `_core._onData`'s constructor); and the program-status one answers the probe, which the host must not do (below). Their tests' edge cases are ours (`tests/core/pty/stream-status.test.ts`).

§ **What it keeps, and for how long.**

- **One per terminal, bounded**: at most `MAX_RECORDS` = 64 records (the spec's floor; xterm.js keeps 256), the least recently updated dropped first, and one 9;4 bar.
- **A new process is a new mirror**, so a restart or a respawn starts with nothing, and an exited PTY reports nothing (`info`). The spec drops working and blocked at exit; nothing of an exited one is used at all.
- **RIS forgets everything** (the spec; `addon-program-status` does the same). DECSTR and the screens change nothing (the spec). The 9;4 bar is forgotten at RIS too: `addon-progress` and Windows Terminal keep it, but an agent that resets its terminal starts over.
- **Once an OSC 7501 report came, 9;4 is not followed until the next RIS** (the spec: a terminal "SHOULD stop" mapping 9;4 once it has 7501). A program that says its full state needs no bar read as one.
- **`since`** is when a record's state (and kind) began: a repeated `working` keeps it.

§ **A "working" from the stream expires after `STALE_WORKING_MS` (15 min) with no output at all**, and shows idle and `stale`, the same bound and shape as a hook's working (`effectiveStatus`). The spec forbids requiring a heartbeat, and this asks none: any output keeps it, and an agent at work redraws something every second (Codex its elapsed time, opencode and Claude Code a spinner). Fifteen silent minutes after "working" means it went away without saying: killed, or crashed under a shell that lives on. Nobody else expires it: Windows Terminal keeps the taskbar state until told (only `SetTaskbarProgress` writes it), VS Code resets the bar when a shell-integration command finishes (`xtermTerminal.ts`), kitty drops working and blocked at a new prompt or exit, and keeps done and error until the window is focused or a key is pressed. Blocked has no expiry: waiting on you is quiet by nature, and the agent's next report or a new process ends it.

§ **The `OSC 7501 ; ?` probe is not answered**, by the mirror or anyone. Answering it would switch Claude Code's own reports on for every session, but only those that started with no client attached (the mirror answers only then; the browser's xterm.js 6.0 has no handler, so a session started with the tab open would stay off): two behaviours, decided by who happened to watch. Claude has hooks; nothing needs it. Codex and opencode don't probe.

§ **Notifications are not read as "needs you"**: plain OSC 9 (iTerm2), OSC 777;notify (Ghostty/urxvt) and OSC 99 (kitty). Codex picks OSC 9 by itself only for terminals it recognises (`notifications/mod.rs`: Ghostty, iTerm2, kitty, Warp, WezTerm; BEL elsewhere, OSC 777 only when configured), and sends one on a finished turn ("agent turn preview", `turn_runtime.rs`) as well as on an approval ("Approval requested: …", `notifications/osc.rs`), so the text can't tell "done" from "needs you". Claude Code chooses one by terminal and setting (`notifyITerm2` / `notifyKitty` / `notifyGhostty`). OSC 9 text that starts with a digit is read as a ConEmu command (opencode's `OT1998-notification-osc.md`: `9;4;…` is progress). And Codex and opencode say the same in OSC 7501 without ambiguity, and Claude has hooks.

**Compared with others.**

- **xterm.js**: `@xterm/addon-progress` (VS Code loads it) and `@xterm/addon-program-status` (records per id, cleared by RIS or `processExited` / `promptStarted`, which drop working and blocked). The parsing above is theirs.
- **VS Code** (`src/vs/workbench/contrib/terminal/browser/xterm/xtermTerminal.ts`): addon-progress for the tab's progress, reset when a shell-integration command finishes. No 7501.
- **Windows Terminal** (`src/terminal/adapter/adaptDispatch.cpp`, `src/cascadia/TerminalCore/TerminalApi.cpp`): 9;4 to the taskbar; indeterminate keeps the percent, error and paused take 10 % when there was none. No timeout, no reset at RIS.
- **kitty** (`docs/misc-protocol.rst`): 7501 rev 0.4 in the tab bar and `kitten @ ls`; the lifetime rules above.
- **waveterm** (`frontend/app/view/term/termwrap.ts`): handlers for OSC 7 and 52 only; neither of these.
- **Paradev** (`packages/shared/src/terminal-title-scanner.ts`): its own byte scanner over the raw PTY bytes reads titles (OSC 0/2) and ConEmu's 9;3, not 9;4 or 7501.

Left open:

- **Not seen live:** Codex and opencode sending these in a work session (their sources were read; the sequences were played through a real PTY into `PtySession`, and the status followed each step). A host started before this build reports no signal until `dirigent pty-host --restart`.
- **Done, unseen** (Codex's and opencode's `done`) shows as idle, seen: a stream status has no row for "Mark seen" to clear. Keeping "seen" for it in dirigent web would let it reach the Inbox's Done section.
- **The percent** reaches `SessionAttention.progress` and the summary; nothing draws it yet.
- **`title`**, and `msg` other than a blocked one's (used as the summary), are validated but not shown.
