# Terminal rendering: flow control, frames and echo

Part of `terminal-rendering.md` (the index of all sections).

## Flow control and coalescing

Output used to go to every client chunk by chunk, as fast as the agent wrote it. A tab that drew slower than that (a flood, a background tab) queued megabytes in xterm.js (it throws past 50 MB), and the host sent a WebSocket frame per node-pty read. Now one module sits between the PTY's output and its clients: `core/pty/output-pacer.ts` (pure, timers injected), one per registry entry. The shared numbers and the client side are in `core/pty/flow-control.ts` (pure, import-free; the SPA imports it).

**Coalescing.** The first output after a quiet moment goes out at once, so a keystroke's echo waits for nothing. Whatever arrives within the next `COALESCE_MS` (5) goes out as one frame, up to `MAX_FRAME_CHARS` (64 KiB). A single chunk bigger than that goes alone. The mirror is still written chunk by chunk (PtySession, before the registry sees it), and the window stays open while output keeps coming. A synchronized frame (DEC 2026) is not coalesced this way: it is held whole (see "Synchronized output").

**Acks.** A client that acks says so with `?flow=1` on its attach address (`withFlow`). It sends `{ type: 'ack', chars }` every `ACK_EVERY` (5 000) characters it has finished drawing. The browser counts in `term.write`'s callback, `dirigent attach` in `process.stdout.write`'s. The unit is the host's: UTF-16 code units, the length of the string it sent. A client receives UTF-8 and counts it with `utf16Length` without decoding: one per sequence, two for a 4-byte one, and the counts still add up when a frame is cut inside a sequence. A screen (a replay frame) is never counted or acked.

**Per client**, the pacer counts what it sent and what was acked (an ack never pays for more than was sent):

- **The holder**: the client the registry picks (`pick`: the one used last, else the first attached, among those sent live output). It is the same rule as the answerer's. If it acks and the PTY can pause, the PTY is paused once its unacked count is above `HIGH_WATERMARK` (100 000) and read again once it is below `LOW_WATERMARK` (5 000). This is VS Code's flow control, for one client.
- **Any other metered client** above `HIGH_WATERMARK`, and the holder once its pause passes `PAUSE_TIMEOUT_MS` (500 ms), is **behind**. It is sent no live output. Once its acks bring it under `LOW_WATERMARK`, at most every `CATCH_UP_MIN_MS` (500 ms, since each snapshot runs on the host's loop), it is **caught up** (`resync`) and goes live again:
  - **From the tail** when it may be: what it missed since the offset it was sent output up to, as a `replay` with `resumed: true` (see "Catching up from the tail" below). No reset: the tab keeps its own scrollback.
  - **Else a screen**, as it stands then (a settled snapshot, output held meanwhile, as at attach).

  A holder that timed out doesn't pause the PTY again until it is used (types or resizes).
- **A client that doesn't ack** (an older one, or no `?flow=1`) is sent everything, as before, and never pauses anything.

§ An agent never waits for a view that isn't the holder, nor for the holder longer than `PAUSE_TIMEOUT_MS` at a time. 500 ms was measured, not guessed. A background tab parses in timer slices that run once a second, so it released each pause at its next tick and never reached a 2 s limit. The stress run below took 159 s for 20 MB that way; with 500 ms it took 2 s, with one pause and two catch-up screens.

§ No pause outlives its reason. The pause is released when the holder detaches, when another client becomes the holder, and when the process ends (`end()`), restarts or halts (`setFlow(null)`, flushed first). It is also released when the entry is killed or removed (`dispose`). `PtySession.dispose` reads again before it kills, because a paused PTY's end waits for its output to be read.

§ A pause never costs the agent's last output. On Unix, node-pty (1.1.0, `unixTerminal.ts`, `onexit`) waits for the PTY's socket to close once the child has exited. If it hasn't closed, node-pty destroys it after `DESTROY_SOCKET_TIMEOUT_MS` (200 ms) and drops whatever was unread.
- **Linux**: a child exits with its last output still in the PTY's buffer (a small write doesn't block it). So a pause still in place 200 ms after the exit lost all of it. Measured: 2 000 characters, paused and released at 600 ms, arrived as none.
- **macOS**: the child's exit waits for its output to be read, so nothing is lost there.

`PtySession` hooks the moment node-pty starts that wait (`onChildExit`: its `once('close')`, which `onexit` calls right after setting the timer). From then on it reads, and it never pauses again. A shorter `PAUSE_TIMEOUT_MS` was the other way. But a timer under 200 ms is still at the mercy of a busy event loop (snapshots run on it), and it would have to count from an exit the pacer doesn't see. One test reads node-pty's source, so an upgrade that changes `onexit` fails it. A real-PTY test checks that the tail arrives; it passes on macOS and Linux, and without the hook it fails on Linux.

§ A client behind when the agent exits is never left on a stale screen. `pacer.end()` sends what was pending to the live clients, releases the pause, and sends every client still behind the final screen at once, whatever `CATCH_UP_MIN_MS` says. The registry holds that client's exit while its screen is being taken, and tells it after the screen and the output held meanwhile. So the `exit` frame, which closes the socket, never overtakes the screen (tested).

§ Who answers a query is still decided as the output **arrives** (`designate`, before the pacer sees the chunk). A frame may go out up to 5 ms later, after another client became the one used last, and the query is still the first one's (tested). The set of clients a frame goes to is fixed when it goes: a client that joins, falls behind or catches up has what was pending sent first. So a frame is never sent twice, nor to a client whose snapshot has it. A client falls behind only right after a whole frame went to it, and `pick` skips one that is behind. A query is therefore never designated to a client that won't be sent it.

**Windows.** The PTY is never paused there (`canPauseOutput`). node-pty reads ConPTY's output through a worker thread so that `ClosePseudoConsole`, which before Windows 11 24H2 waits for that output to be drained, can't block the host. If reading were paused, nothing would drain it, and killing the agent could hang the whole host. There a holder too far behind falls behind like any other client, so the agent is never paused for it. Pausing on Windows waits on a check on 24H2 and with the bundled ConPTY.

**Catching up from the tail.** The pacer knows the offset up to which it sent a client output (`at`: its attach's, each frame's end, a catch-up's). That output is in order on its socket and will be drawn, so the client's screen will stand there. When it catches up, the registry (`resync(from)`) sends it what came since from the output tail (`continueFrom`, `core/pty/output-tail.ts`, see "Reattach where you left off" in `terminal-rendering-resize-and-reattach.md`), when that is provably all it needs. The checks are a resume's, less the stream and the grid (it draws the output where it would have drawn it live):

- **`busy`**: the agent exited, is restarting or halted, or a redraw is changing the grid.
- **`resized`**: the PTY's grid changed after that offset (the mirror reflowed and the agent repainted meanwhile).
- **`too-old`**: what it missed is no longer all in the tail. **`split`**: the offset is inside a surrogate pair.
- **A frame open**: the catch-up already waits for its end (`whenNoFrame`), so what it missed never ends inside one.

Any doubt is a screen, as before. So is every catch-up of `dirigent attach` (`catchup=screen`: it draws each over a cleared screen), and of a client whose output is still held for a screen being taken.

§ What it missed is not counted against its flow, as a screen isn't: it doesn't go through the pacer, and the tab doesn't ack it (`drawMissed`, as a resume). The client's position moves to the replay's offset (`StreamPosition.replay`), and live output and acks go on from there. Its queries were answered when they came: a client that is behind is never picked to answer (`pick` skips it), and the tab drops what it answers while it draws missed output (`quiet`).

§ No loop, bounded memory. Uncounted output could otherwise keep a slow client behind forever, sent everything at its own slow pace:

- **At most a tail's worth** (`RESUME_TAIL_CHARS`, 256 Ki characters) per catch-up, and **one per `CATCH_UP_MIN_MS`** per client.
- **Only to a client that has just drawn what it was sent** (its acks brought it under `LOW_WATERMARK`), so nothing of the previous catch-up is still queued in it.
- **Behind again before it drew past it**: a client caught up from the tail that falls behind again before it acked anything sent after (`continuedAt`, `screenNext`) is slower than the output. Its next catch-up is a screen, which skips to where the output stands.

So a client's queue holds at most the tail plus `HIGH_WATERMARK` plus one frame. That is about what a catch-up screen of `REPLAY_SCROLLBACK` already put there (~410 KiB at 200 columns). The host holds no more for it than the tail it keeps anyway and the one string sent; no snapshot is taken. A tail catch-up that falls behind again alternates with screens at worst.

§ Why: with two tabs on one session, the tab that fell behind during a burst used to be sent a screen. The reset (RIS) before it threw away the tab's own scrollback (`VIEW_SCROLLBACK`, 5 000 lines) for the mirror's 2 000. Benchmark (`burst-second-tab-history`: two headless tabs, the agent prints 3 000 coloured lines, 218 000 characters, at once; 5 runs):

| | Base (`e2b36c31`, no pacer) | Screen catch-up | Tail catch-up |
|---|---|---|---|
| History lines the second tab keeps | 3 000 | 2 019 | 3 000 |
| Its buffer equals the first tab's | 5/5 | 0/5 | 5/5 |

**A screen mid-session** (a client caught up with one) must redraw and nothing else:

- **The browser** (`PtyView`) resizes to the snapshot's grid. It writes `ESC c` (RIS: in order with what was queued before it; it clears the scrollback too) followed by the screen, and stays at that grid, the PTY's (see "Resizing and attaching at a size" in `terminal-rendering-resize-and-reattach.md`). It takes no focus, sends no size (that would take the PTY's size from the terminal in use), holds no input and leaves the phase alone.
- **`dirigent attach`** (`commands/shared/attach-output.ts`) asks for screen-only catch-ups (`withFlow(…, { screenOnly: true })`, `?catchup=screen`). Its mid-session screen is the visible screen without the scrollback (`snapshot({ scrollback: false })`), so a catch-up adds nothing to your terminal's history. The saved cursor and the scroll region are positions on the screen (the saved cursor's buffer line less `baseY`), so they come out the same without the scrollback (round-trip tests, over a fresh terminal and over one with history in it). Every screen is drawn over a cleared screen (`CLEAR_SCREEN`), never `CSI 3 J`, so your shell's history from before the attach is kept. The first screen still carries the session's scrollback.

**A screen that can't be taken.** `ScreenMirror.snapshot()` gives `null` (logged, `logSwallowed`), never `''`: an empty screen would be drawn by a client over the one it has, blank. What the registry does (`pty-registry.ts`):

- **A first attach** attaches all the same, on an empty screen the agent's next repaint fills, and reports it (`report('warn', …)`). A terminal that got no first frame would take no input.
- **A catch-up** (a client that fell behind, caught up) sends a frame that changes nothing, `data: ''`, `stream: ''`, `resumed: true`, and reports it. The tab keeps its screen, draws nothing and no longer knows where it stands (no stream), so it never resumes from there. It missed output meanwhile.
- **`dirigent attach`** (`screenOnlyCatchUp`) is sent nothing: it draws every screen over a cleared one and never resumes.

The browser also bounds each `term.write` at `WRITE_PIECE` (64 KiB). xterm.js parses one write whole before it looks at the clock, so a big frame or screen written at once is one long freeze. The keystroke-latency meter still marks the echo as the frame arrives.

**Offsets.** Each frame ends at an offset: the characters of output since the entry was spawned (restarts keep counting), `pacer.offset`. A frame cut at `MAX_FRAME_CHARS` ends where the chunk that didn't fit starts, though the tail already has that chunk (tested): a catch-up from the tail continues from a frame's end. `attach` returns the offset its snapshot stands at. Every `replay` frame carries it (`offset`, with the stream's id), and a reconnecting tab asks for what it missed from its own: see "Reattach where you left off" in `terminal-rendering-resize-and-reattach.md`.

**Negotiation and compatibility.** There is no protocol version bump and no `HOST_FEATURES` entry, because no client needs to know whether the host paces. An older host ignores the parameter and the `ack` frames (unknown types are dropped), so a new client behaves as before. An older client sends neither, so the host sends it everything, unpaced. The relay (`terminal-ws.ts`) passes `?flow=1` on to the host and the acks through as they are. A mid-session replay only ever goes to a client that asked for flow. `dirigent attach` also sends `catchup=screen` (`CATCH_UP_PARAM`), which an older host ignores like `flow=1`. Its catch-up then carries the scrollback, drawn into your history again: a duplicate, nothing lost, nothing erased.

**Stress** (20 MB of coloured lines from a real PtySession through the host to an `@xterm/headless` client acking in its write callbacks, in one process):

- **Acking client, keeping up**: peak unacked about 136 000, under HIGH plus one frame. 39 to 80 pauses and as many resumes. 1.1 to 2.1 s, the same as unpaced within noise.
- **Acking once a second**: one pause, then two catch-up screens, 2 s.

Every run's final screen equals the unpaced one and the host mirror's.

**Compared:**

- **VS Code**: the same numbers and unit (`FlowControlConstants`, `CharCountAckSize`), with one client per PTY and no timeout: a renderer that stops acking stops the PTY. Its `TerminalDataBufferer` flushes 5 ms after the first event with no leading edge, so every echo waits 5 ms. We send the first chunk at once.
- **ttyd**: counts bytes, pauses above a pending-callback count (one callback per 100 KB written), and resumes when the browser's callbacks drain. Also one client, no timeout. **Tabby**: a pending-callback count, 128 KiB per callback.
- **opencode**: its writer coalesces consecutive chunks and waits for each write's done callback before the next. That is pacing within one client, not between several.

We have several clients on one PTY, some of them unwatched, hence the holder, the time-out and the fresh screen instead of a queue.

Whole synchronized-output frames (`HOLD 2026`) are in the pacer now: see "Synchronized output".


## Hidden terminals draw once a second

The deck hides its terminals with `visibility`, which stops no renderer: xterm parsed and drew every frame of every connected terminal, so each busy agent in the background cost the page a draw per frame of its output (the DOM renderer's, once a hidden terminal has let its WebGL context go). A terminal that isn't the one shown (`active` false: another session's, or every one while the Inbox is up) now gathers what arrives and writes it in one go after `HIDDEN_PACE_MS` (1 s): `OutputPace`, `web/src/state/output-pace.ts` (pure, times passed in; the idea is novadeck's unseen pace, none of its code). The shown one writes as output comes, as before.

§ Whatever must come after held output writes it first (`flushPace`, `PtyView`): being shown again (parsed at the grid it was made for, then the refit; never a stale screen), every control frame (a screen, the output it missed, the exit and error lines), and the connection closing (so a reconnect in place continues from a screen that has it). Its position in the output (`StreamPosition`) still moves as each frame arrives.

§ A hidden terminal still answers a query at once. It is usually its session's only client, so it is the one picked to answer ("Who answers a query", `terminal-rendering-queries-and-status.md`), and the agent waits for that answer. Output that holds a query is never held (`asksForAnswer`: loose on purpose — a wrong yes only draws early — and it reads a sequence split across two frames, one begun right after a sequence an ESC cut short, and the C1 forms). WHEN adding a query xterm answers, add it there.

§ An agent never waits for a terminal nobody sees. What is held is not acked until it is drawn, and the host counts it as unacked with the frame it sends next and what the ack counter has not sent yet. So at most `PACE_MAX_BYTES` (24 KiB) is held: `PACE_MAX_BYTES + MAX_FRAME_CHARS + ACK_EVERY` stays under `HIGH_WATERMARK` (a byte is at most one character; `tests/web/output-pace.test.ts` keeps the sum), and holding alone neither pauses the PTY nor makes the host count the tab as behind (on Windows, where the PTY never pauses, a tab behind twice is caught up with a screen, which resets its scrollback). With 64 KiB, the first value, a simulation with the host's own pacer paused the PTY and put the tab behind on frames over ~29 000 characters. Measured: 20 MB printed by an agent whose terminal is hidden takes 1.01–1.03 s with pacing, 0.96–1.21 s without (two runs each; another session flooding the shown terminal at the same time, 0.95–0.98 s against 0.88–1.10 s).

Measured (2026-12, M3 Pro, the built dashboard, five sessions each redrawing 20 lines every 50 ms, one shown, three 12 s windows):

| ms per second | Before | After |
|---|---|---|
| Page main thread | 216 | 141 |
| Script on the main thread | 76 | 55 |
| Renderer process CPU | 288 | 227 |
| GPU process CPU | 75 | 108 |

The GPU process's CPU time goes up with no more work in it. Traced on the code this was first written against (before flow control): the same 60 presents a second and fewer WebGL flushes (40 → 31 a second), each costing about half more, as did every fixed-rate task on every thread of every Chrome process — the less loaded machine runs them slower (read as efficiency cores or a lower clock; not proven). So CPU-time totals understate the gain; there the page's main frames went 53 → 27 a second. Nothing is gained while the other sessions are idle. Not measured: Windows, the desktop app, a real Claude, and a browser window in the background (its timers fire about once a second, so a held write is drawn and acked up to a second late).

## Synchronized output

An agent wraps each repaint in `CSI ? 2026 h` … `CSI ? 2026 l` (BSU … ESU) so that the terminal shows whole frames. Claude Code does it for every frame, but only in a terminal it knows.

§ **Claude is told to** (`terminalDefaults` of its adapter, put in by `sessionEnv`, `pty-session.ts`): `CLAUDE_CODE_FORCE_SYNC_OUTPUT=1`, a documented setting of Claude Code's. Without it, it went by the terminal the host was started from. Measured with Claude Code 2.1.357 started by `PtySession`, frames opened in its first 7 s: `TERM_PROGRAM=ghostty` 2; `Apple_Terminal`, or none (as from the desktop app), 0; with the setting 2. So those sessions got none of what is below. A value you set wins. Only the agent gets it, not a login terminal nor another command. A terminal that doesn't know the mode (`dirigent attach` in one) ignores it.

**What xterm.js 6.0.0 does with it.** While a frame is open, it keeps the rows to refresh and draws none. At the next animation frame it draws only if no frame is open then. Its 1 s safety timeout starts at a BSU and is cleared at the ESU. So a frame that reaches it in two writes is drawn only if no animation frame falls between them. A stream in which every write ends mid-frame is never drawn: each frame ends within the second, so the timeout never runs out, and every animation frame finds a frame open (xterm.js #6071).

**Measured** in Chromium (Playwright's Chrome for Testing, Metal GPU, M3 Pro), with xterm.js 6.0.0 and addon-webgl 0.19.0 set up as `PtyView` sets them up. A page counts `onRender` rows: a paint is whole when every row shows the same frame, torn otherwise. Frames were 200×50 and about 30 KiB. The scripts are not in the repo (a manual check, not a CI test).

- **The real stream.** A fake agent wrote one frame per `write` at 60 and 30 fps through a real PTY (node-pty, macOS). The PTY delivers it in 1 KiB reads. A 30 KiB frame arrives whole within 0.4 ms (median) to 5 ms (max). 400 KiB takes 6 to 8 ms, 1.5 MiB 21 to 26 ms.
- **The old pacer split every frame.** The "old pacer" is this branch's earlier one (see "What before means here", below the table). That stream was replayed through the old and the new pacer in virtual time, and what each sent was replayed into the page at the same times, in `WRITE_PIECE` writes. The old pacer sends the first read of a quiet moment at once. So every frame went out as two messages, 1 KiB and then the rest: 361 messages for 180 frames, 181 of them ending mid-frame.

| What the tab got (60 fps agent) | DOM renderer | WebGL renderer |
|---|---|---|
| Old pacer, markers kept | 59.6 whole frames/s | 3.7 whole frames/s, gaps up to 532 ms |
| New pacer, markers kept | 60.3/s, 0 torn | 60.1/s, 0 torn |
| New pacer, markers stripped | 60.1/s, 0 torn | 60.1/s, 0 torn |
| Old pacer, markers stripped | 169 torn paints in 3 s | 174 torn paints in 3 s |

At 30 fps all of them drew 30 whole frames/s, except stripped markers on the old pacer: about 90 torn paints in 3 s.

§ **What "before" means here.** The "old pacer" is this branch's own earlier pacer (the coalescing one, which sent a frame's first read alone and so split every frame across writes), not the base. 3.7 whole frames/s is that pacer's figure, and the gain over it is a fix of this branch's own regression. Against the base commit (`e2b36c31`: no pacer, each read sent as it came) a fast machine already drew about 60 whole frames/s: benchmark, base → this branch, 59 → 60 whole frames/s, longest gap 34 → 20 ms. The gain over the base is the gap, not the rate.

Synthetic streams (frames sent from the page itself):

- **Each frame in 3 writes 2 ms apart**, markers kept: 7 to 21 whole frames/s at 30 fps, and 1.5 to 1.8/s at 60 fps, with 1 to 1.5 s gaps. 0 torn.
- **Every write ending mid-frame**: no frame drawn, one paint every 5 s or so, both renderers.
- **One write per frame**, markers or not: 23 to 38 whole frames/s on DOM, 0 torn. So did 100 KiB and 300 KiB frames on WebGL. Without markers they were also 0 torn, because xterm.js parses a write whole and draws after it.
- **Without markers, each frame in pieces**: 100 to 230 torn paints in 4 s.

**Frames bigger than `WRITE_PIECE`, in the real app** (dirigent web, the PTY host, a stand-in agent writing one synchronized frame per write at 60 fps, every cell in true colour, Chrome for Testing headless with Metal, M3 Pro; 159 × 49; a scratch check, not in the repo). The tab writes such a frame in 64 KiB pieces, all in the same task, so xterm.js parses them in one go and the frame is whole before the next animation frame:

| Frame | Writes per frame | WebGL | Same, written unsplit | DOM |
|---|---|---|---|---|
| 136 KB | 3 | 56 whole frames/s, 0 torn, longest gap 33 ms | 55.8/s, 0 torn, 35 ms | 20/s, 0 torn, 99 ms |
| 486 KB | 8 | 56/s, 0 torn, 40 ms | 55.8/s, 0 torn, 38 ms | — |

At 30 fps every WebGL run drew 29 to 29.1/s. 12 screenshots taken during each run, with alternate frames on red and blue backgrounds, showed no half-drawn frame. So splitting a write at `WRITE_PIECE` doesn't cost WebGL frames: what did was a frame split across messages (the old pacer, above).

**Parse rate**: 18 to 34 ms per MiB once warm, so a 64 KiB piece takes 1.2 to 2 ms. The first 16 KiB after the page loaded took 46 to 161 ms (JIT warm-up). xterm.js checks its 12 ms slice only between writes. So a frame with no markers is drawn whole up to about 350 to 650 KiB in the pieces of one message, and less when the page is cold. Past that only the markers keep it whole.

**What was seen before.** Each of these follows from the code and the replay above.

- **A frame split by the coalescing** (this branch's earlier pacer, not the base). Every frame was split. A WebGL tab drew about 4 frames a second, with half-second stalls, while the agent animated at 60. The base, which had no coalescing, drew about 60 (above).
- **A pause, or a client falling behind, mid-frame.** The half sent was held by the tab until the rest came, for up to `PAUSE_TIMEOUT_MS`.
- **A catch-up or an attach mid-frame.** The screen was taken from the mirror as it stood: the top of the new frame over the bottom of the old one. A snapshot carries no 2026, and a catch-up starts with RIS, which ends the tab's frame. So the rest of the frame was drawn as it came, torn.

**What the host does.**

- **`core/pty/sync-output.ts`** (`SYNC_MODE` = 2026 is exported from it, and `state/repaint-scroll.ts` imports it) follows only the set and the reset of 2026, as the output arrives. It also sees them among other modes (`CSI ? 2026 ; 25 h`) and when a read cuts one. A second set inside a frame changes nothing, a reset with no frame open is nothing, and RIS ends a frame, as each does in xterm.js. It doesn't use the mirror's parser, which is asynchronous.
- **`PtySession`** cuts its output just past each frame end (`cutAtFrameEnds`). For each piece, it writes the mirror at once and then hands the piece on. The answerer of a query is still designated as the output arrives (see "Who answers a query" in `terminal-rendering-queries-and-status.md`).
- **The pacer** holds a frame from its BSU to its ESU, with whatever was pending before it, and sends it as one message. It is not split by `COALESCE_MS` or `MAX_FRAME_CHARS`. Pausing and falling behind are decided only between frames: `deliver` runs once per whole frame, and `evaluate` never pauses while a frame is held.
- **`FRAME_HOLD_MS` = 200** is the time cap. That is 8 times the slowest arrival measured (1.5 MiB in 26 ms), well under xterm.js's own 1 s, and alacritty and zellij use 150 ms. A frame that doesn't end in time is let go, and the rest of it flows as ordinary output. The tab still holds it by its markers.
- **`FRAME_HOLD_MAX_CHARS` = 1 MiB** is the size cap. It bounds memory per PTY. A full repaint of a large screen in true colour is a few hundred KiB, and 1 MiB parses in about 20 to 35 ms.
- **Snapshots are taken only between frames.** An attach joins at the frame's end (`pacer.whenNoFrame`), and so does a catch-up that falls due mid-frame. Both are bounded by the caps. Because PtySession cuts there, the settled snapshot is exactly what came before. A client joining mid-frame gets none of it, and the rest of the frame goes to the others first (`add`). When the process ends, restarts or the host stops, a held frame is sent first.
- **The markers are kept for every client.** The measurements gave no reason to strip them for xterm.js. Once frames arrive whole, kept and stripped both draw at the agent's rate. Kept, they still protect a frame that a cap let go, or one that takes longer than a parse slice. Native terminals (`dirigent attach`) keep them too.

**Scroll after a repaint.** Claude Code reprints its whole transcript after a resize or a toggle: `CSI 2 J`, `CSI 3 J`, then every line, inside one frame. In xterm.js 6 (measured in the same Chromium, with or without 2026, and split into 4 writes), a view at the bottom stays at the bottom and follows. A view scrolled up 50 lines lands at line 0 of the new scrollback and stops following. Before, the top of the view showed "line 221"; after, "line 0".

`state/repaint-scroll.ts` fixes it with xterm's public parser hooks. Its handlers run before xterm's and fall through (`return false`), so the view is noted before anything is cleared. It is put right at the frame's ESU. With no frame it is placed after each write as far as the reprint has come, and put right for good once no write has come for `REPAINT_QUIET_MS` (50), or `REPAINT_SETTLE_MS` (500) after the clear, whichever is first (output that goes on after a repaint doesn't hold the view longer than that):

- **at the bottom**: kept at the bottom (`scrollToBottom`, as Wave Terminal does);
- **scrolled up**: the same text stays at the top of the view. The view's top 3 lines are looked for in the reprint, starting from the same distance from the bottom and going out from there. If they are not found, that distance alone is used. It stays scrolled up and doesn't follow.

Measured with the fix, "line 221" stayed at the top in every case, including a reprint 20 lines shorter. A cleared screen alone (`2 J`), the alternate screen and a reset move nothing.

A repaint with no 2026 is not one write in the real app: the PTY is read 1 KiB at a time and the first read of a quiet moment is sent alone, so the clear and the first lines come in a write of their own. Putting the view right at the end of that write (as at first) found only the first lines of the reprint: a view scrolled up 120 lines in a 552-line scrollback went from "line 432" to "line 0", for a 5.9 KB reprint as for a 68 KB one (the Terminal tab against a real PTY host, Chrome for Testing 159). With 2026 it stayed on "line 432". `tests/web/repaint-scroll.test.ts` writes such a repaint in three writes into a headless xterm.

Left open:

- **8-bit CSI** (`0x9b`) is not recognised by the scanner. Agents write the 7-bit form.
- **A frame let go by a cap** reaches the tab split, as every frame did before, and so draws at the rate measured above. Upstream #6071 is still open.
- **A repaint with no 2026 and a pause in it** longer than `REPAINT_QUIET_MS` is put right where the reprint had come to then; the view stays there, scrolled up, while the rest arrives.
- **Not seen on Windows**: ConPTY's read sizes, and so the arrival spans there.

On Windows the frame a client is sent is ConPTY's, not the agent's: ConPTY draws the screen again itself and closes frames of its own (seen in CI: an agent's frame arrived as its top half alone, the rest in a later one). So "a client cut inside a frame is sent it whole" is tested on macOS and Linux only (`pty-resume-real.test.ts`); that nothing is lost or sent twice, and that the screens end the same, is tested on Windows too.

## A key's echo

What a key costs between the press and its character on screen, and what the page must not do meanwhile.

**Measured** with `scripts/terminal-bench/` (the real app from `dist/` in a throwaway HOME, a scripted agent that echoes at once, Chromium in a window on a 120 Hz screen, M3 Pro; times taken in the page by wrapping the socket and the WebGL draw calls, so two builds compare):

- `bench.ts`: echo idle and while the agent repaints, a flood, opening, switching, reloading, scrolling. `--headed` for real numbers: headless Chromium paces its frames differently and reads about twice as slow.
- `hops.ts`: the same echo with no browser. node-pty alone 0.5 ms; through the PTY host's socket 1.2 ms (p99 2 ms).
- `frame-deferral.ts`: the bare-page experiment below.

**The browser hands a key's echo over a frame late whenever the page animates.** After a key press Chromium runs the next frame before any other task, a socket's message included, if a frame is on its way. One always is while anything animates: a `requestAnimationFrame` loop, or a CSS animation, even one the compositor draws by itself (`transform`, `opacity`). The echo, back from the host after 1 ms, is then handed over after that frame and drawn in the next one. On a bare page (80 keys each):

| The page | Key → message | Key → the frame that shows it |
|---|---|---|
| Nothing animating | 2.1 ms | 6.5 ms |
| A `requestAnimationFrame` loop | 7.9 ms | 14.9 ms |
| A CSS `transform` animation | 5.4 ms | 13.0 ms |
| A CSS `opacity` animation | 6.6 ms | 13.9 ms |
| The same, the socket in a worker | 6.2 ms | 13.6 ms |

That is one frame: 8 ms at 120 Hz, 17 ms at 60 Hz. In the app, the one thing that animates all day is a working session's spinner in the rail (`wd-status-spin`).

§ **While you type in a terminal, no CSS animation on the page runs** (`state/typing-quiet.ts`). A key down in the terminal's input puts `wd-typing` on the document (`global.css`: `animation-play-state: paused` for everything under it), and it comes off `TYPING_QUIET_MS` (1 s) after the last key, at once when the terminal loses focus or goes. The class is set once per burst: changing it is itself a frame, which the first key pays.

| In the app, another session working | Echo arrived | Echo drawn |
|---|---|---|
| Before | 5.9 ms | 13.9 ms |
| With the pause | 1.2 ms | 2.5 ms |
| While the agent repaints every 100 ms, with the pause | 1.3 ms | 2.6 ms |

§ **Nothing in the Terminal tab may draw every frame.** No `requestAnimationFrame` loop while a terminal is shown, and no animation driven from script: `wd-typing` can pause only CSS animations. A frame counter in the benchmark itself cost every echo 11 ms until it was taken out of the echo runs.

- **Not helped:** the frames the agent's own output draws. A key pressed while one is on its way waits for it; an agent repainting every 16 ms costs most keys that frame.
- **Elsewhere.** kitty draws without its repaint delay when input is pending (`input_delay` 3 ms, `repaint_delay` 10 ms); a browser page cannot draw off the display's tick, so the most it can do is not miss it.
- **Not measured:** WebKit (the desktop app on macOS), a 60 Hz screen.
