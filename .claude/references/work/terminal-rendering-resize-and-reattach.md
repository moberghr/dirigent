# Terminal rendering: resizing and reattaching

Part of `terminal-rendering.md` (the index of all sections).

## Resizing and attaching at a size

`core/pty/terminal-size.ts` holds the rules: a grid is whole numbers, 2..1000 columns and 2..500 rows (`validGrid`), and it is stated on an attach address as `?cols=…&rows=…` (`withGrid`, `gridFromParams`). It is pure and import-free, and the SPA imports it (`SPA_SHARED`).

§ **The Terminal tab's grid and the PTY's change together.** `applyGrid` in `PtyView` measures the pane, resizes xterm.js and sends the `resize` frame in one go. Nothing else resizes the tab's terminal to a size of its own. A terminal fitted alone reflows the agent's last frame, which was drawn for the PTY's grid, into garbage until the agent repaints. That is what a drag used to look like.

- **Rate.** A drag fires the pane's ResizeObserver every frame, and each grid change makes the agent repaint its whole screen. `FitScheduler` (`web/src/state/fit-scheduler.ts`) runs a fit at most once per `FIT_MIN_MS` = 50 ms: the first of a burst at once, the rest as one at the end of the window. That last fit measures the pane as it is then, so the final size always lands. Others do the same. Tabby caps its reflows at one per frame with a 32 ms floor, for its own renderer. Theia waits 50 ms before it resizes the terminal and its process. Codex waits 75 ms before it reflows. Here each fit costs a repaint that comes back over the host and a WebSocket (an echo takes 6–18 ms), so 50 ms lets one land before the next size goes and still follows a drag.
- **The blank frame.** It is real when the fit runs inside the ResizeObserver callback. That callback runs after the frame's animation callbacks and right before its paint. The WebGL renderer clears its canvas on a resize (setting `canvas.width` clears it) and draws it again only in the next frame's animation callback. Measured with xterm.js 6.0 and addon-webgl 0.19 in Chromium: one blank frame per fit. So every fit runs in a task of its own (a timer), never inside the callback, and the renderer's draw then comes before the next paint. No private API is used: `_renderService` is not touched.
- **No size, no fit.** A pane with no width or height (not laid out yet, a collapsed panel), or one FitAddon makes no grid of (it proposes 2 × 1 for an empty pane), changes nothing. coder skips a fit the same way. When the pane gets a size, the observer fits it.
- **Hidden.** A tab hidden in the deck keeps its grid and sends nothing. The PTY's size belongs to the terminal in use. Shown or focused, it takes the size again, sent even when unchanged (another window may have resized the PTY since).
- **Scroll position.** When you have scrolled up, a marker on the line at the top of the view follows it through the reflow, and the view is put back on it. When the view was at the bottom, it stays there.
- **A catch-up screen** (output-pacer.ts) stays at the snapshot's grid, the PTY's. Only if the pane's own grid changed since this tab last told the PTY are both changed, through the same scheduler.

**Attaching at a size.** A client that takes the PTY's size anyway states its grid on its attach address: the Terminal tab when shown, and `dirigent attach`. A tab hidden in the deck never states one. `registry.attach` (`AttachOptions.grid`) then does these steps before it takes the snapshot:

- makes the client the one used last (`leader`, `pacer.used`), as its first resize would have;
- resizes the PTY and the mirror to that grid (`resize`; mid-restart only the entry's grid, which the new process starts at).

So the snapshot is at the client's grid:

- **The mirror** reflows to it in order with the output before it: once that output is parsed, at the grid it was drawn for (`ScreenMirror.resize`), and the settled snapshot is taken behind both.
- **The agent's repaint** (its SIGWINCH answer) arrives after the attach. Like any output after the attach, it is held for this client until `start()` and then sent as live output. Nothing is lost or doubled: what came before is in the snapshot, and what came after is in the held output, once (`ParsingPty`-style tests in `pty-registry.test.ts` and `pty-host.test.ts`).

The client draws the snapshot at its own grid: there is no second reflow and no repaint after the fact.

The grid also goes:

- to the ticket request (`POST /api/terminals/:id/ticket` takes `cols` and `rows`);
- through the relay (`terminal-ws.ts` passes the parameters on and gives them to `ensurePty`).

**Compatibility.** The parameters are additive. There is no protocol bump and no `HOST_FEATURES` entry.

- **An older host** ignores them. The tab's resize after the replay, sent as before, then does it the old way.
- **`dirigent attach`** used to nudge the size a row and back after every replay. Now it sends one resize, and only when the replay's grid isn't its terminal's (an older host).
- **An invalid grid** is ignored everywhere: the host, the relay and the ticket route.
- **The replay frame** says which grid it was drawn for, as before.

**The grid an agent starts at** (`registry.spawn`):

| Start | Before | Now |
|---|---|---|
| A tab's (a ticket or the relay) | 120 × 32 | The tab's grid |
| `dirigent attach` | Its terminal's | Its terminal's |
| One with no tab (started in the background) | 120 × 32 | The last grid a client set in this host, else 120 × 32 |
| A restore | 120 × 32 | The grid it had when last used |

Each restore-list entry keeps its grid (`persist` writes `cols` and `rows`, which `PersistedPty` allowed already). A client's change is written `GRID_PERSIST_MS` = 1 s after the last change. A list from an older host has no grid, so its restore starts at 120 × 32. After a restore and before any client sets a grid, a start with none takes the grid most restored sessions had.

**Redraw** (⋯ → Reconnect terminal only, never on a normal attach). After the new connection's replay, the tab sends `{ type: 'redraw' }`, then any input it held. `registry.redraw` makes the PTY one row smaller (a row bigger at the minimum). After `REDRAW_JIGGLE_MS` = 100 ms it puts the PTY back to the grid it has then. The clients aren't resized: the agent's repaint at the smaller grid is drawn over by the one at theirs. It works the same on every platform.

- **Why not SIGWINCH to the foreground process group.** A same-size SIGWINCH repaints nothing in a Node or Bun agent (Claude Code is a Bun binary): they emit `'resize'` only when the size they read has changed. Measured with node-pty 1.1, Node 24 and Bun 1.3: two resizes back to back gave two SIGWINCHes and no `'resize'`, and 30 ms apart gave both. node-pty also exposes no `TIOCGPGRP`.
- **Why not a one-row jiggle with no pause on Windows.** ConPTY sends nothing for an unchanged size.

An older host drops the frame.

**ConPTY.** When the host runs on Windows, it passes `windowsPty` (`{ backend: 'conpty', buildNumber }` from `os.release()`, as VS Code's `getWindowsPty` does) to:

- its mirror (`ScreenMirror`'s option, set by `PtySession`);
- every replay frame. The tab sets it on its xterm.js.

The build follows the ConPTY each PTY actually runs on (`conptyFor`, `pty-session.ts`). With the bundled one (`useBundledConpty`: node-pty 1.1.0's `third_party/conpty/1.23.251008001`, Windows Terminal 1.23), it is at least `CONPTY_REFLOW_BUILD` (21376) whatever the OS build, because that ConPTY reflows; Tabby reports 21376 the same way. `PtySession.windowsPty` says it for that PTY and the registry sends it over the host's (`PtyLike.windowsPty`). A registry with no `windowsPty` (not on Windows) sends none.

xterm.js 6 then reflows lines on a resize only from build 21376, where ConPTY reflows them too. Below that build it turns on its wrapping heuristics. On a grow, it adds rows at the bottom instead of pulling lines back from the scrollback, because ConPTY reprints its view. Without this, a resize drew ConPTY's reflow over xterm.js's own.

The registry sets none by default. The host passes it (`startPtyHost`), so a test's registry says the same on every CI platform.

Untested on a real Windows machine:

- the reflow with `windowsPty` set;
- the jiggle under ConPTY;
- the build read from `os.release()`.

Left open:

- **Resize frames.** The host runs `validGrid` on a `resize` frame before the connection's size is taken or it becomes the one used last (`pty-host.ts`): an invalid grid is dropped whole, and it can no more lead than resize. The registry checks it again.
- **Clients that don't lead aren't told.** They are not told that the PTY's grid changed. They find out from the next catch-up screen.
- **The bundled ConPTY on a real Windows machine.** That it reflows as 21376 is from its version and Tabby's choice, not seen here.


## Reattach where you left off

A Terminal tab whose connection dropped (Wi-Fi, sleep, dirigent web or the host restarted) wrote "[connection closed — press Enter to reconnect]", and Enter started over: a new terminal and the whole screen sent again (up to 129 KB with a full scrollback, measured below). The tab's own scrollback past `REPLAY_SCROLLBACK` (2 000 of its 5 000 lines), its scroll position and its selection were gone. Now it reconnects in place and is sent only what it missed, when the host can prove that is all it needs. Otherwise it gets a screen, as before.

**Where a client stands.** Every `replay` frame says which output stream it belongs to and the offset it leaves the client at (`stream`, `offset`; `core/pty/resume.ts`).

- **`stream`** is 16 hex characters from `randomBytes(8)`, one per registry entry. A new spawn under the same id after the entry ended, or a host started again, is another stream. A restart or halt in place keeps the entry, so it keeps the stream and the count: the new agent's output continues it, as an attached tab sees it, with no screen between, and a client resuming across it is sent the same characters from its offset. A resume that arrives during the restart is refused as `busy` (below) and gets a screen.
- **`offset`** is the pacer's (see "Flow control and coalescing", Offsets, in `terminal-rendering-flow-control.md`).
- **Live frames carry no stamp.** They are contiguous slices of the output, one host frame per WebSocket message, which the relay passes on as they are. So a client knows its offset: the last replay's, plus `utf16Length` of each binary frame (`StreamPosition`). Acks already rely on that count. A stamp per frame (Paradev's seq, sshx's chunk numbers) would add a header to every frame for something the client counts itself. A catch-up screen mid-session sets the position as the first screen does.

**Asking.** Reconnecting, the tab states `?resume=<stream>-<offset>-<cols>x<rows>` on its attach address: straight to the host with a ticket, or through the relay, which passes it on as it does `flow` and the grid. A malformed one is ignored (a screen). A reconnect only attaches: it never starts an agent and is never told "elsewhere". The ticket request says `attachOnly: true` (`ensurePty(…, { attachOnly })`, which throws `NOT_RUNNING` when the terminal isn't running), and the relay takes the parameter itself for the same.

**The tail.** The pacer keeps the last `RESUME_TAIL_CHARS` (256 Ki) characters of output as they arrived (`OutputTail`, `core/pty/output-tail.ts`). It is fed one piece at a time as the pacer takes each in (`piece()`: a chunk is cut where a synchronized frame opens or ends), and `pacer.offset` is the tail's end, so there is one count. Pushed whole at the top of `output()`, the tail would run ahead of a client that joins at a frame's end between two pieces of one chunk, and it would be sent from the tail what it is then sent live. Why that size:

- **A burst a tab would keep.** A client falls behind only past `HIGH_WATERMARK` (100 000) outstanding, so it misses a burst less that. 256 Ki covers a burst of ~360 000 characters: about the 5 000 lines a tab keeps (`VIEW_SCROLLBACK`) of ~72-character coloured lines. A 3 000-line burst of them is 218 000 characters (230 KB). Past that the tab would push most of it out of its own scrollback anyway. 64 Ki covered a burst of ~165 000.
- **Not counted, but bounded.** What a resume or a catch-up sends from it is never counted against a client's flow, as a screen isn't. It is at most this, about a screen of `REPLAY_SCROLLBACK`, and the catch-up rules above keep it from looping. It used to be under `HIGH_WATERMARK` so that a resume sent no more than a client might have outstanding anyway. A screen never kept to that either.
- **Memory.** At most 512 KiB per PTY (two bytes a character when the output has any non-Latin-1 character, as an agent's does), against the mirror's ~6 to 11.5 MiB: 10 MiB for 20 PTYs. It fills only after 256 Ki characters, about four minutes of a working Claude (~1 KB/s, pty-host-latency.md). Host RSS with 5 sessions after 3 000 lines each (b9, 5 runs): 109.7 MB idle median, against 109.1 MB with 64 Ki. After the busy phase both sides range 79 to 114 MB with GC.
- Others keep 64 KiB (coder) to 2 MiB (Paradev, sshx, opencode).

A longer drop gets a screen, which is what a long absence wants anyway.

**Resume or screen.** `resumeFrom` (pure; its checks after the stream and the grid are `continueFrom`, which a catch-up uses too) decides as the client joins (`whenNoFrame`, right after `pacer.add`, where a screen is taken). What it missed is `tail.since(offset)`. It goes out as a `replay` with `resumed: true`, `data` = the missed output, `offset` = where its live output starts. Any doubt is a screen, sent as on any attach (`onResumeRefused` says why):

- **`stream`**: another stream.
- **`busy`**: the agent exited, is restarting or halted, or a redraw is changing the grid.
- **`grid`**: the tab's grid isn't the PTY's. It is checked against the grid now, the grid before this attach's own resize (a tab states its grid as it attaches, and that resize would hide a mismatch), and the stated grid.
- **`ahead`**: the offset is past the end.
- **`resized`**: the PTY's grid changed after the offset (`gridAt`, set at every real resize, the redraw's two included). The mirror reflowed and the agent repainted for another grid meanwhile. A change at or before its offset the tab already saw: Paradev wants the offset strictly after the change, but equal is the same as an uninterrupted client (it drew everything before the change and is sent everything after).
- **`too-old`**: what it missed is no longer all in the tail.
- **`split`**: the offset falls between the halves of a surrogate pair, where no frame ends.

§ Nothing twice, nothing lost. The missed output ends where the joined client's live output starts: the tail up to `pacer.offset` at the join, then the pacer's frames from there, held until `start()` as for a screen.

- **An open synchronized frame**: a resume during one waits for its end (`whenNoFrame`), so the frame arrives whole inside the missed output.
- **The tail's own cut** (mid-escape, mid-pair, mid-frame) is never sent: a resume starts at the tab's own offset, where its parser stands.
- **Drawing**: missed output is written in `WRITE_PIECE`s like a screen, and never acked.

§ Acks start again from the resumed offset. The missed output doesn't go through the pacer, so it isn't counted. The tab acks with a new counter per connection, so nothing owed on the old one is paid on the new.

§ One answerer. Queries in the missed output were answered when they came: by the client chosen then, or by the host's screen copy when nobody was attached. While xterm parses the missed output, the tab drops what it answers (`quiet`: empty writes mark the start and end, as ScreenMirror marks a chunk; `replyParts`). Typing and reports still go through, and queries in later live output are answered as before.

**The tab** (`PtyView`). When the connection closes unexpectedly after the first screen, and the host sent a `stream`:

- It keeps its Terminal, writes nothing in it, and queues input.
- It reconnects after `RECONNECT_DELAYS_MS` (0, 1, 2, 4 s), each try from where it stands then. It states its grid when shown, none when hidden.
- "Connecting…" covers the pane only after `RECONNECT_COVER_MS` (500 ms).
- **Resumed**: the missed output is drawn on the screen as it is, and the scrollback, scroll position and selection stay. Then its size and queued input are sent, as after any first screen. A `resumed: true` frame is always drawn this way, whatever state the tab thinks it is in, never over a reset terminal (a catch-up from the tail is one, see "Catching up from the tail", and so is a catch-up the host couldn't take a screen for, see "A screen that can't be taken").
- **Refused**: the screen is drawn over a reset terminal at its grid, as a catch-up is.
- **After the last try**: the old message, with the host's reason when the last try was given one and "; what you typed meanwhile was not sent" when input was queued (`connection closed: <reason>; what you typed meanwhile was not sent — press Enter to reconnect`), and Enter starts over. The queued input is dropped, never sent to a new terminal.
- **A frame is drawn after its connection closed.** xterm draws a write a while after the frame came, and the connection can close meanwhile. Each replay's completion is tied to the socket it came on (`live`, `finishReplay(sock)`): once that socket closed it makes nothing ready. Otherwise the next try's first frame would be taken for a catch-up (drawn over a reset terminal), and what was typed would go to a closed connection. What was given to xterm is still drawn, in order, so the position counts what was written.
- **A host from before** (no `stream`): the old message at once.

**Compatibility.** Additive: no `PROTOCOL_VERSION` bump, no `HOST_FEATURES` entry.

- **An older host** sends no `stream`, so the tab never asks.
- **A host started again** has another stream, so the tab gets a screen.
- **An older client** never states `resume` and ignores the new fields.

**`dirigent attach`** stays on screens. It doesn't reconnect (its socket closing ends it), so it has nowhere to resume from. Reconnecting it is a change of its own.

**Measured**: a real PTY through the host, 133 586 characters in about a second, with colours, wide and astral characters and synchronized frames. The numbers are from three scratch runs on macOS, with timings added, of an earlier, timed version of `tests/functional/pty-resume-real.test.ts`: a 30 ms drop, and a frame the stand-in agent held for a fixed time. The test itself now waits only on what was seen: the frame is held until the test says, and each cut waits on the clients' output and the host's screen. Each time includes opening the WebSocket.

| What was sent | Size | Time to arrive |
|---|---|---|
| Resume after a 30 ms drop | 7.9–8.4 Ki characters (10.9–11.5 KB) | 7.5–15 ms |
| Resume inside a held synchronized frame | 76 characters (238 B) | 40–66 ms (the wait for the frame's end) |
| Screen at about the same moment | 43.6 Ki characters (56 KB) | 122–132 ms in four runs of five, 7 ms in one |
| Screen at the end, full `REPLAY_SCROLLBACK` | 101 Ki characters (129 KB) | 17–31 ms |

What the runs show:

- **Equal**: the resumed client's serialized buffer (screen and 10 000-line scrollback) equaled the uninterrupted client's in every run.
- **The check catches errors**: a client resuming 3 characters off, or dropping what it missed, came out different.
- **A screen is not equal**: a client sent a screen instead (too old) differs by its scrollback, because a screen carries 2 000 lines.

**Compared with others.**

- **Paradev** (`packages/host-service/src/terminal/terminal.ts`; the renderer's `terminal-seq-anchor.ts`), the closest:
  - `?seq=<epoch>:<n>`, the `epoch` from `randomBytes(8)` per session (our `stream`). It keeps a 2 MiB catch-up ring and sends a `synced {epoch, seq, head, mode}` message first.
  - It resumes `exact` when the ring still holds `seq`, `seq` is past the last resize and not past the head. Otherwise it `reanchor`s: it keeps the client's screen and nudges a SIGWINCH instead of sending a screen. We send a screen.
  - It keeps the anchor in localStorage. Ours dies with the page, whose terminal is new anyway.
  - It notes that replayed bytes must not be answered, as we do.
- **sshx** (`crates/sshx-server/src/session.rs`): it keeps 2 MiB per shell (`SHELL_STORED_BYTES`) and resumes by chunk number (`subscribe_chunks`). A request older than that is clamped silently (`saturating_sub`), with no screen and no stream id.
- **opencode** (`packages/core/src/pty.ts`, `pty/protocol.ts`): a 2 Mi-character buffer, `?cursor=` and a meta frame with the cursor. A cursor that is too old silently replays the whole buffer; it has no incarnation id.
- **coder** (`agent/reconnectingpty/buffered.go`): a 64 KiB ring (`circbuf.NewBuffer(64 << 10)`) replayed whole on every reconnect, with no offset.
- **VS Code** (`platform/terminal/node/ptyService.ts`, `XtermSerializer`): always a serialized screen (`persistentSessionScrollback` 100 lines), no offset.
- **zmx** (`serializeTerminalState`): always a ghostty-vt screen, no offset.
- **tmux**: redraws from its grid and never sends raw output.

Left open:

- **Not seen in a real browser.** The tab is tested in jsdom with a fake xterm, and end to end with @xterm/headless clients over real sockets.
- **The cover's 500 ms and the four tries** are judgement, not measured on a real outage. A drop that lasts longer than about 7 s gets the old message.
- **`dirigent attach`** doesn't reconnect.
