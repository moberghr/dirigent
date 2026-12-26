# PTY host: heartbeat and latency

Part of `pty-host.md`. How fast output is drawn is in `terminal-rendering-flow-control.md`.

## Heartbeat and health

**Heartbeat and latency.** The pool's 2 s list request is the host's heartbeat (`hostBeat`, `core/pty/pty-pool.ts`). `core/pty/host-health.ts` (pure) reads it as ok, slow (an answer over 1.5 s) or not answering (none for 11 s; a busy host counts as a host). `GET /api/pty-host/health` serves it, a `host-health` broadcast goes out when it changes, and the dashboard shows `HostHealthBanner` only when it isn't ok.

The host outlives updates, so `/health` also says which release it runs (`dirigent`, `PtyHostClient.workVersion`, read once per host; `''` from a host from before): one other than this dirigent web's (`HostHealth.outdated`; dev builds never compare) shows too. A host that's older or not answering gets **Restart it** (`hostNeedsRestart`; `POST /api/pty-host/restart`, `pty-host-routes.ts` → `restartHost`, the `--restart --force` path: stop — killed when hung and still ours —, then start; sessions come back with `--continue`; refused on the dev server).

## Terminal starts, and `useBundledConpty` on Windows

Each terminal start is timed (node-pty's spawn is synchronous and holds the whole host): over 5 s is a warning. Config `useBundledConpty` (Windows) starts terminals on the ConPTY node-pty ships (`conpty.dll` + `OpenConsole.exe`, Windows Terminal's) instead of Windows' own, whose start hung a host once (`conptyOptions`, read at each start; off by default, node-pty calls it experimental; the desktop app's staged CLI keeps both files).

## Keystroke latency

The Terminal tab measures a keystroke in two parts (`LatencyMeter`, `state/keystroke-latency.ts`): its echo arriving (key sent → next output: browser → dirigent web → PTY host → ConPTY → Claude and back) and it on screen (key sent → the first frame xterm drew after the echo; it was once the last frame before the output went quiet, which a working Claude's spinner — a redraw every ~100 ms — never is, so it read the spinner: measured echo 6–18 ms, "on screen" 366 ms), each the median of the last 20 and the slowest of most of them (the 90th percentile, so a stall shows).

The corner shows the on-screen time — "⌁ 41 ms", "(210 ms)" beside it when the slow ones are much slower — with both parts in its tooltip (`cornerBadge`), amber from 100 ms.

### In the debug log

**The debug log has it too** (a tooltip can't be copied): every 10 s while there's something, and when the tab closes, the tab posts each keystroke's two times and every freeze of the window while it is the one shown — a long animation frame (`observeLongFrames`: Chromium's `long-animation-frame` with the scripts that ran, else `longtask`) —
to `POST /api/terminal-perf` (`TerminalPerfLog`, `state/terminal-perf.ts`; read strictly by `cleanPerfReport`, `core/pty/terminal-perf.ts`), which writes one `terminal-perf` line to `~/.work/debug.log` (`perfLine`: echo and on screen as median / p90 / max, each freeze with its time, length and what ran; the demo takes and drops it).

That's where to look first when typing feels slow.

## WebGL and the DOM renderer

The terminal draws with WebGL; a lost context (GPU reset, sleep/resume) falls back to the DOM renderer, which is slow with a busy Claude, so the corner then says "DOM" and it tries WebGL again after 2 s, 10 s and 60 s (a try that fails counts as a loss), staying on DOM at the fourth loss in 10 min (`WebglRecovery` inside `WebglRenderer`, `state/webgl-renderer.ts`, which also lets the context go after `WEBGL_RELEASE_MS` hidden; a software rasterizer gets the DOM renderer at once, `state/webgl-gate.ts`); each swap refits the grid, since the renderers measure a cell differently.

Measured (2026-10), before output was coalesced (5 ms frames, synchronized frames held whole, paced by acks: terminal-rendering-flow-control.md, "Flow control and coalescing"): a working Claude sends ~14 frames/s at ~1 KB/s; even 4 MB into five deck terminals at once kept the page at 60 fps with no long task — drawing isn't where time goes.
