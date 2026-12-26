import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cornerBadge, LatencyMeter, type LatencyReading } from '../../state/keystroke-latency.js';
import { observeLongFrames, TerminalPerfLog } from '../../state/terminal-perf.js';
import { openTerminalSocket, type TerminalSocket } from '../../api/terminal-socket.js';
import { sendTerminalPerf, showSessionPath } from '../../api/client.js';
import { useSse } from '../../api/events.js';
import { onTerminalReconnect } from '../../state/terminal-reconnect.js';
import { onDictationRequest } from '../../state/dictation-request.js';
import { dropDraft, keepDraft, takeDraft } from '../../state/dictation-drafts.js';
import { dictationInput, isDictationShortcut } from '../../state/dictation.js';
import { webSpeechEngine, type DictationEngine } from '../../state/dictation-engine.js';
import { modalOpen } from '../../state/modal-open.js';
import { DictationBox } from './DictationBox.js';
import { isSettingUpFailure, startFailure, startRetryDelay } from '../../state/terminal-start.js';
import { ask } from '../../state/ask.js';
import { reportPageError } from '../../state/page-errors.js';
import { fetchSetupState, openTerminalPath, resolveTerminalPaths, type TerminalPathHow } from '../../api/panes.js';
import {
  bareName,
  CODE_SEARCH_EVENT,
  createPathCache,
  openFailure,
  pathMenuItems,
  platformOf,
  pathAction,
  type CodeSearchDetail,
  type PathMenuId,
  type PickedLink,
} from '../../state/terminal-links.js';
import { Menu, type MenuItem } from '../../ui/index.js';
import { Toast, useToast, type ToastMessage } from '../Dashboard/Toast.js';
import { dictationMarkerOn, useTerminalStyle } from '../../state/appearance.js';
import type { TerminalStyle } from '../../../../core/settings/terminal-style.js';
import { AckCounter, ackFrame, utf16Length } from '../../../../core/pty/flow-control.js';
import { isWindowsPty, validGrid, type Grid } from '../../../../core/pty/terminal-size.js';
import { StreamPosition, type ResumePoint } from '../../../../core/pty/resume.js';
import { replyParts } from '../../../../core/pty/terminal-replies.js';
import { FitScheduler } from '../../state/fit-scheduler.js';
import { TypingQuiet } from '../../state/typing-quiet.js';
import { OutputPace } from '../../state/output-pace.js';
import { createXtermEngine } from './engine/xterm-engine.js';
import {
  engineChoice,
  engineSettled,
  loadGhosttyEngine,
  readEngineSetting,
  type EngineOptions,
  type RendererLabel,
  type TerminalEngine,
} from './engine/terminal-engine.js';

export { openLink } from './engine/terminal-engine.js';

interface Props {
  sessionId: string;
  /** For the `dirigent tree … --host` hint when its Claude runs elsewhere. */
  target?: string;
  branch?: string;
  /** False while kept alive but not shown (the terminal deck): it stays
   *  connected, but never resizes the shared PTY — the last resize wins for
   *  every client, your real terminal included. Refits and takes focus when
   *  shown again. Default true. */
  active?: boolean;
  /** A session's terminal: the dictation box (the Terminal tab's Dictate, ⌘' / Ctrl+'). Not a login's or the assistant's. */
  dictation?: boolean;
  /** It runs the session's agent, not a plain shell: dictated text is marked for it (dictation.ts `DICTATED_MARKER`,
   *  setting `dictation.marker`). A shell would take the marker as a command. */
  agent?: boolean;
  /** What runs in it has ended — its exit, or a start refused for good (`final`): a login panel says so (LoginTerminalPanel). */
  onEnded?: () => void;
}

/** After a Send's text, its Enter waits this long: a write of its own, after the paste has landed. */
const SUBMIT_DELAY_MS = 60;

type Say = (t: ToastMessage) => void;

/** Open a path the terminal shows (or a `file://` hyperlink's target); the server resolves it again. A failure: a toast. */
function openPath(sessionId: string, raw: string, how: TerminalPathHow, say: Say): void {
  openTerminalPath(sessionId, raw, how).catch((err: Error) => say({ kind: 'error', text: openFailure(raw, err.message) }));
}

/** A plain click on a path link ('click'), or a pick from its right-click menu. */
function runPathAction(sessionId: string, picked: PathMenuId | 'click', link: PickedLink, say: Say): void {
  const { raw, result } = link;
  const id = pathAction(picked, result);
  if (id === 'search') {
    // A bare name several files have: SessionDetail opens the code search with it typed in.
    window.dispatchEvent(new CustomEvent<CodeSearchDetail>(CODE_SEARCH_EVENT, { detail: { sessionId, query: bareName(raw) } }));
  } else if (id === 'copy') {
    const path = result.path ?? bareName(raw);
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(path))
      .then(
        () => say({ text: `Copied ${path}` }),
        () => say({ kind: 'error', text: 'Couldn’t copy the path.' }),
      );
  } else if (id === 'show') {
    // Markdown, HTML (an artifact), an image: beside the terminal. One the session can't show (a file elsewhere on the
    // disk) opens as before on a click; asked for from the menu, it says why not.
    const file = result.path ?? raw;
    showSessionPath(sessionId, file).catch((err: Error) => {
      if (picked === 'click') openPath(sessionId, raw, 'default', say);
      else say({ kind: 'error', text: err.message });
    });
  } else {
    openPath(sessionId, raw, id === 'editor' || id === 'reveal' ? id : 'default', say);
  }
}

/** The server said the session's Claude runs in another terminal. */
interface Elsewhere {
  lastActivity: number | null;
  state: string | null;
  /** A Claude process is known to be running (not a guess from activity). */
  confirmed: boolean;
}

/** While its Claude runs elsewhere, the tab looks again this often. */
export const ELSEWHERE_RECHECK_MS = 6000;

/** How often the Terminal tab sends what it measured to the debug log (and once more when it closes). */
const PERF_SEND_MS = 10_000;

/**
 * The most one `term.write` is given: xterm parses a write whole before it looks at the clock (its 12 ms slices are
 * between writes), so a big frame or screen in one piece is one long freeze. 64 KiB parses in a few ms.
 */
export const WRITE_PIECE = 64 * 1024;

/**
 * A connection that dropped is reconnected in place this long after the drop, then after each try that fails (a
 * Wi-Fi blip or a laptop waking is back at once or within seconds; dirigent web restarting takes a few). After the last,
 * the connection's end is said, and Enter starts over with a new terminal.
 */
export const RECONNECT_DELAYS_MS = [0, 1000, 2000, 4000];
/** A reconnect in place shows "Connecting…" only once it has taken this long: a quick one shows nothing. */
export const RECONNECT_COVER_MS = 500;

/** `write` called on `data` in pieces of at most WRITE_PIECE, `last` true for the final one; never called for empty `data`. */
function inPieces<T extends string | Uint8Array>(data: T, write: (piece: T, last: boolean) => void): void {
  for (let at = 0; at < data.length; at += WRITE_PIECE) write(data.slice(at, at + WRITE_PIECE) as T, at + WRITE_PIECE >= data.length);
}

const ago = (ms: number | null) => {
  if (ms === null) return null;
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

/**
 * The Terminal tab's client for a session's Claude PTY. Opens a WebSocket to
 * /ws/sessions/<id>/terminal, replays scrollback, and bridges input/output.
 *
 * Lifecycle: mounts the terminal engine (xterm.js, or libghostty-vt when picked: engine/terminal-engine.ts), opens
 * WS, attaches keyboard input. On unmount: closes WS and disposes the engine. The server-side PTY survives.
 */
export function PtyView({ sessionId, target, branch, active = true, dictation = false, agent = false, onEnded }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  // Read through a ref: a new callback never reconnects the terminal.
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;
  const activeRef = useRef(active);
  activeRef.current = active;
  // Settings → Theme: the terminal is built with it (read through the ref, so a change never reconnects) and an
  // open one takes a change through `restyle`.
  const style = useTerminalStyle();
  const styleRef = useRef(style);
  styleRef.current = style;
  // Set by the connect effect: refit + resize-if-changed, and focus; hidden, its WebGL context goes after a while.
  const shown = useRef<(() => void) | null>(null);
  const hidden = useRef<(() => void) | null>(null);
  // Set by the connect effect: the open terminal takes a new style, then refits.
  const restyle = useRef<((s: TerminalStyle) => void) | null>(null);
  // Set by the connect effect: the dictation box's text typed in as a paste is (`submit`: then Enter), and focus back.
  // Returns why it couldn't (the session has exited), or null once typed.
  const typeText = useRef<((text: string, submit: boolean, spoken: boolean) => string | null) | null>(null);
  // Read when the box types (the connect effect doesn't run again for it).
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const focusTerm = useRef<(() => void) | null>(null);
  // The dictation box: open while set (a new number is a new box), and the shortcut pressed while it is open.
  const [dictating, setDictating] = useState<number | null>(null);
  const dictatingRef = useRef(dictating);
  dictatingRef.current = dictating;
  const [dictToggle, setDictToggle] = useState(0);
  // The box it opens: with this text, listening at once (a new one) or not (one kept while another session showed).
  const [dictOpen, setDictOpen] = useState({ text: '', spoken: false, listen: true });
  // The open box's text, as it changes (kept when another session is shown: dictation-drafts.ts).
  const boxText = useRef('');
  const boxSpoken = useRef(false);
  const engine = useRef<DictationEngine | null>(null);
  const openDictation = useRef(() => {});
  openDictation.current = () => {
    if (dictating !== null) setDictToggle((t) => t + 1);
    else {
      engine.current ??= webSpeechEngine();
      boxText.current = '';
      boxSpoken.current = false;
      setDictOpen({ text: '', spoken: false, listen: true });
      setDictating(Date.now());
    }
  };
  useEffect(() => (dictation ? onDictationRequest(sessionId, () => openDictation.current()) : undefined), [dictation, sessionId]);
  // ⌘' (a Mac) / Ctrl+' (elsewhere), from anywhere while this terminal is the one shown — in it too: caught before
  // xterm sees the key. Not while a dialog or menu is up.
  useEffect(() => {
    if (!dictation || !active) return;
    const mac = platformOf(navigator.userAgent) === 'mac';
    const onKey = (e: KeyboardEvent) => {
      if (!isDictationShortcut(e, mac) || modalOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      openDictation.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dictation, active]);
  // Another session's terminal shown instead: this one's box is closed (its microphone with it), its text kept; shown
  // again, the box is back with that text and the mic off.
  useEffect(() => {
    if (!dictation) return;
    if (!active) {
      if (dictatingRef.current !== null) {
        if (boxText.current.trim()) keepDraft(sessionId, { text: boxText.current, spoken: boxSpoken.current });
        setDictating(null);
      }
      return;
    }
    const kept = takeDraft(sessionId);
    if (kept !== null && dictatingRef.current === null) {
      engine.current ??= webSpeechEngine();
      boxText.current = kept.text;
      boxSpoken.current = kept.spoken;
      setDictOpen({ text: kept.text, spoken: kept.spoken, listen: false });
      setDictating(Date.now());
    }
  }, [active, dictation, sessionId]);
  useEffect(() => {
    if (active) shown.current?.();
    else hidden.current?.();
  }, [active]);
  // Until the first screen arrives: "Connecting…", then — when it takes a
  // while, i.e. Claude is being started — say so instead of a blank pane.
  const [phase, setPhase] = useState<'connecting' | 'starting' | 'ready'>('connecting');
  // Bumped to tear down and re-run the connect effect (restart after exit).
  const [generation, setGeneration] = useState(0);
  // A start that failed before the first screen (the host didn't answer, or was replaced meanwhile):
  // why, and when it tries again by itself (null: it has stopped trying — a click starts it again).
  const [failed, setFailed] = useState<{ reason: string; retryAt: number | null } | null>(null);
  // How many tries again in a row; back to 0 once a screen arrives.
  const retries = useRef(0);
  // While the failure is the setting-up refusal, the end of the setup run starts it (its events say so, and a poll every 5 s
  // backs them up: an event missed across an SSE reconnect must not leave the tab waiting).
  const settingUp = !!failed && isSettingUpFailure(failed.reason);
  // One check at a time: events and the poll can pile up when the run ends, and each answer that bumps the generation
  // would tear down the terminal the first one just reconnected. An answer is dropped when the session or the waiting
  // attempt (the failure it was asked under) changed meanwhile, or the view is gone.
  const settleChecking = useRef(false);
  const settleLive = useRef({ sessionId, failed });
  settleLive.current = { sessionId, failed };
  const settleMounted = useRef(true);
  useEffect(() => {
    settleMounted.current = true;
    return () => {
      settleMounted.current = false;
    };
  }, []);
  const settleSetUp = (): void => {
    if (settleChecking.current) return;
    settleChecking.current = true;
    const askedFor = settleLive.current;
    fetchSetupState(askedFor.sessionId).then(
      (st) => {
        settleChecking.current = false;
        const now = settleLive.current;
        if (!settleMounted.current || now.sessionId !== askedFor.sessionId || now.failed !== askedFor.failed) return;
        if (st.run?.state === 'running') return;
        retries.current = 0;
        setFailed(null);
        setGeneration((g) => g + 1);
      },
      () => {
        settleChecking.current = false;
      },
    );
  };
  const settleSetUpRef = useRef(settleSetUp);
  settleSetUpRef.current = settleSetUp;
  useEffect(() => {
    if (!settingUp) return;
    const timer = setInterval(() => settleSetUpRef.current(), 5000);
    return () => clearInterval(timer);
  }, [settingUp]);
  useSse(settingUp ? '/events' : null, {
    events: {
      'setup-changed': (d) => {
        if ((d as { sessionId?: string } | null)?.sessionId === sessionId) settleSetUp();
      },
      'sessions-changed': settleSetUp,
    },
  });
  // Its Claude runs in a plain terminal: nothing spawned, explain instead.
  const [elsewhere, setElsewhere] = useState<Elsewhere | null>(null);
  // "Start it here" (only offered when nothing is known to run): reconnect
  // with ?force=1 once.
  const force = useRef(false);
  // How long a keystroke takes to come back (median), once measured.
  const [latency, setLatency] = useState<LatencyReading | null>(null);
  // Straight to the PTY host, or through dirigent web's relay (terminal-socket.ts): said in the corner's tooltip.
  const [route, setRoute] = useState<'direct' | 'relay' | null>(null);
  // Which renderer draws it: shown in the corner when it's the slow one.
  // 'retrying': on DOM after a lost context, WebGL to be tried again; 'dom': for good.
  // 'ghostty': libghostty-vt's canvas (engine/ghostty-engine.ts).
  const [renderer, setRenderer] = useState<RendererLabel>('webgl');
  // Why the libghostty-vt engine, picked, couldn't be loaded (xterm.js draws instead): said in the corner.
  const [engineFailure, setEngineFailure] = useState<string | null>(null);
  // The same two for the debug log's reports, read from inside the connect effect.
  const routeRef = useRef(route);
  routeRef.current = route;
  const rendererRef = useRef(renderer);
  rendererRef.current = renderer;
  const [checking, setChecking] = useState(false);
  // A path link (terminal-links.ts): the one under the pointer, for a right-click; the menu it opened.
  const hoveredPath = useRef<PickedLink | null>(null);
  const [pathMenu, setPathMenu] = useState<{ x: number; y: number; link: PickedLink } | null>(null);
  // What a path did (a failed open, a copy): this view's own toast — the page's is out of its reach.
  const { toast, show: showToast, hide: hideToast } = useToast();
  const say = useRef(showToast);
  say.current = showToast;
  useEffect(() => {
    setElsewhere(null);
    force.current = false;
  }, [sessionId]);
  // ⋯ → Reconnect terminal (⇧R): a new connection, whatever state this one is in — one gone
  // stale without saying so shows a screen that takes no input. It also asks the agent to draw its screen again once
  // the new connection's screen is drawn (`redraw`): it is what you reach for when the screen looks wrong. Only then —
  // a repaint flashes, and an agent drawing inline can repeat its transcript in the scrollback.
  const redrawNext = useRef(false);
  useEffect(
    () =>
      onTerminalReconnect(sessionId, () => {
        redrawNext.current = true;
        setGeneration((g) => g + 1);
      }),
    [sessionId],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // Set once the connection's fit scheduler exists: what the engine asks for when a cell's measure changed.
    let refit = () => {};
    // Paths it prints are links once the server says they exist (terminal-links.ts), asked once per row and remembered
    // a few seconds by this connection. Right-click on one opens its menu; anywhere else, the browser's own.
    const pathCache = createPathCache((paths) => resolveTerminalPaths(sessionId, paths).then((w) => w.results));
    const onContextMenu = (e: MouseEvent) => {
      const link = hoveredPath.current;
      if (!link) return;
      e.preventDefault();
      setPathMenu({ x: e.clientX, y: e.clientY, link });
    };
    host.addEventListener('contextmenu', onContextMenu);
    // The style it is built with (today's look by default: core/settings/terminal-style.ts); `restyle` skips it.
    let styled = styleRef.current;
    const options: EngineOptions = {
      host,
      active: activeRef.current,
      style: styled,
      label: setRenderer,
      refit: () => refit(),
      // A lost context and its restore, in the debug log (browsers cap live contexts and take the oldest).
      event: (kind, detail) => void reportPageError({ kind, message: detail, sessionId }),
      links: {
        lookup: (raws) => pathCache.lookup(raws),
        activate: (link) => runPathAction(sessionId, 'click', link, say.current),
        hover: (link) => {
          hoveredPath.current = link;
          host.title = link ? (link.result.path ?? link.raw) : '';
        },
        // A `file://` hyperlink goes as a path printed in the terminal does.
        openFile: (uri) => openPath(sessionId, uri, 'default', say.current),
      },
    };
    const connect = (term: TerminalEngine): (() => void) => {
      let disposed = false;
      // A drag fires the pane's observer every frame: fitted at most every FIT_MIN_MS, the last size always, each in a
      // task of its own (fit-scheduler.ts). The fit is applyGrid, below.
      const fits = new FitScheduler(() => applyGrid());
      refit = () => fits.request();
      // The style changed while the engine loaded.
      if (styleRef.current !== styled) {
        styled = styleRef.current;
        term.restyle(styled);
      }
      // The grid this pane holds, or null when it can't be told: no size (not laid out, 0 × 0), or one the PTY host
      // wouldn't take (terminal-size.ts; FitAddon proposes 2 × 1 for an empty pane). Measured here; applied by applyGrid.
      const measure = (): Grid | null => {
        if (host.clientWidth <= 0 || host.clientHeight <= 0) return null;
        const dims = term.proposeDimensions();
        return dims ? validGrid(dims.cols, dims.rows) : null;
      };
      // The grid it attaches at: stated on its address when it takes the PTY's size (shown), so the host sends its first
      // screen at this grid, and starts an agent at it (terminal-size.ts). Hidden in the deck it states none.
      const attachGrid = activeRef.current ? measure() : null;
      if (attachGrid) term.resize(attachGrid.cols, attachGrid.rows);
      // This connection is a ⋯ → Reconnect terminal's: the agent is asked to repaint once its screen is drawn.
      let askRedraw = redrawNext.current;
      redrawNext.current = false;
      // Take the keyboard: you land here to answer Claude (Inbox "needs your
      // input", Alt+I, a notification click). Without focus your answer went to
      // the dashboard, whose bare j/k/n navigated away then. Typing before the replay
      // arrives is queued below, so this is safe immediately.
      if (activeRef.current) term.focus();

      // A clipboard with no text — an image — still sends ^V: that is how Claude
      // Code reads an image from the clipboard itself, as in a real terminal.
      const onPaste = (ev: ClipboardEvent) => {
        if (ev.clipboardData?.getData('text/plain')) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        sendInput('\x16');
      };
      const textarea = term.textarea;
      textarea?.addEventListener('paste', onPaste, true);

      const wsUrl = (() => {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        return `${proto}//${window.location.host}/ws/sessions/${encodeURIComponent(sessionId)}/terminal${force.current ? '?force=1' : ''}`;
      })();
      // Where this terminal stands in the PTY's output (core/pty/resume.ts): a connection that drops is reconnected in
      // place from there, its screen kept, and sent only what it missed when the host can tell that is all it needs.
      const position = new StreamPosition();
      let ws!: TerminalSocket;
      // `ws` until it closes, then null: a frame drawn after its connection closed makes nothing ready.
      let live: TerminalSocket | null = null;
      // The server's reason when a start fails (said before it closes), and the timer of the try again.
      let failReason: string | null = null;
      /** The server said the start can't succeed as things are (`final`): no try again on its own. */
      let failFinal = false;
      let retryTimer: ReturnType<typeof setTimeout> | undefined;
      // A reconnect in place under way (the point it asked from), how many tries so far, the next try's timer, and the
      // "Connecting…" cover's — shown only if it takes a while.
      let resuming: ResumePoint | null = null;
      let reconnects = 0;
      let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
      let coverTimer: ReturnType<typeof setTimeout> | undefined;

      let ready = false;
      const pendingInput: string[] = [];

      // Nothing is sent until the host's replay frame (always first) has been
      // drawn: input typed meanwhile is queued, and our size is sent only
      // after the snapshot is on screen. A current host sent it at the grid stated on the attach address already, so
      // this resize changes nothing; an older one ignored that, and this is what gives Claude our grid, as before.
      // `sock`: the connection whose first frame was drawn. It runs from the engine's write callback, a while after the
      // frame came: if that connection closed meanwhile (another try waits or is on its way), nothing is made ready — the
      // next connection's first frame is still to come, and would otherwise be taken for a catch-up (a reset terminal),
      // and what was typed would go to a closed connection.
      const finishReplay = (sock: TerminalSocket) => {
        if (disposed || live !== sock) return;
        clearTimeout(slowStart);
        clearTimeout(coverTimer);
        resuming = null;
        reconnects = 0;
        setPhase('ready');
        setRoute(ws.route);
        setFailed(null);
        retries.current = 0;
        setElsewhere(null);
        setChecking(false);
        // After a reconnect the terminal is rebuilt: take focus back unless
        // the user has put it somewhere else meanwhile.
        if (activeRef.current && (!document.activeElement || document.activeElement === document.body)) term.focus();
        ready = true;
        // The PTY's grid: the screen's. Shown, the pane's grid is taken with it now, and sent even when the same. Hidden in
        // the deck (a try again while hidden), nothing: it keeps the screen's grid until it is shown.
        sentCols = term.cols;
        sentRows = term.rows;
        applyGrid(true);
        if (askRedraw && activeRef.current) ws.send(JSON.stringify({ type: 'redraw' }));
        askRedraw = false;
        for (const data of pendingInput) {
          ws.send(JSON.stringify({ type: 'input', data }));
        }
        pendingInput.length = 0;
      };

      // Binary frames = PTY output; text frames = control JSON.
      let exited = false;
      // Each piece of output acked once the engine has parsed it, every few thousand characters (an older host ignores
      // them), on the connection it came on (`acks`: a counter per connection).
      const writeOutput = (bytes: Uint8Array, acks: AckCounter, done?: () => void) =>
        inPieces(bytes, (piece, last) => {
          const chars = utf16Length(piece);
          term.writeOutput(piece, () => {
            acks.drawn(chars);
            if (last) done?.();
          });
        });
      // Hidden in the deck, it draws its output once a second, not as it comes (output-pace.ts): an engine renders a
      // terminal nobody sees all the same. What is held is acked when it is drawn, on the connection it came on, and
      // whatever must come after it writes it first (`flushPace`).
      const pace = new OutputPace();
      let paceTimer: ReturnType<typeof setTimeout> | undefined;
      let paceAcks: AckCounter | null = null;
      // `then`: once what was held is parsed (an engine may parse a write later), or at once when nothing was.
      const flushPace = (then?: () => void) => {
        clearTimeout(paceTimer);
        paceTimer = undefined;
        const held = pace.flush();
        if (held && paceAcks) writeOutput(held, paceAcks, then);
        else then?.();
      };
      const paceOutput = (bytes: Uint8Array, acks: AckCounter) => {
        // A new connection's output never joins what an earlier one left held.
        if (paceAcks !== acks) flushPace();
        paceAcks = acks;
        const now = performance.now();
        const out = pace.push(bytes, activeRef.current, now);
        if (out) {
          clearTimeout(paceTimer);
          paceTimer = undefined;
          writeOutput(out, acks);
        } else if (paceTimer === undefined) paceTimer = setTimeout(flushPace, pace.dueIn(now) ?? 0);
      };
      // A screen: in pieces, `done` once the last is drawn. Never acked (the host doesn't count it).
      const writeScreen = (text: string, done: () => void) => inPieces(text, (piece, last) => term.write(piece, last ? done : undefined));
      // While above 0, what the engine answers is dropped (`onData`, below): it is parsing output it missed while disconnected.
      let quiet = 0;
      // The output it missed while its connection was down, drawn on the screen it kept, as live output is, but answering
      // nothing: each query in it was answered when it came (by another client, or the host's screen copy), and an answer
      // now would reach the agent late, as typing. Marked by empty writes, as the host's screen copy marks a chunk
      // (screen-mirror.ts): a write's callback runs once it is parsed and before the next write is. Never acked, as a
      // screen isn't (the host doesn't count it).
      const missed = new TextEncoder();
      const drawMissed = (text: string, done: () => void) => {
        if (!text) return done();
        term.write('', () => quiet++);
        inPieces(missed.encode(text), (piece, last) =>
          term.writeOutput(piece, () => {
            if (!last) return;
            quiet--;
            done();
          }),
        );
      };
      // A screen sent mid-session (this tab fell behind and caught up: the host's output-pacer.ts) is only drawn: over
      // a reset terminal (RIS, in order with what was written before it; it clears the scrollback too), at its grid — the
      // PTY's — and left there: fitted here alone, the agent's frame, drawn for another client's grid, would be reflowed
      // into garbage. Only if this pane's own grid changed since it last told the PTY are both changed (applyGrid). None
      // of the first screen's work: no focus taken, no size sent (it would take the PTY's size from the terminal in use),
      // nothing held to send.
      const drawCatchUp = (msg: { data?: string; cols?: number; rows?: number }) => {
        if (msg.cols && msg.rows) term.resize(msg.cols, msg.rows);
        writeScreen('\x1bc' + (msg.data ?? ''), () => fits.request());
      };
      const meter = new LatencyMeter();
      let shownAt = 0;
      // What the corner shows: at most every half second, whatever moved it.
      // Within the half second: shown once it's up, so the last reading (a redraw settling just after its echo) isn't lost.
      let showLater: ReturnType<typeof setTimeout> | undefined;
      const showLatency = () => {
        const now = performance.now();
        if (now - shownAt > 500) {
          shownAt = now;
          setLatency(meter.reading());
        } else if (!showLater)
          showLater = setTimeout(
            () => {
              showLater = undefined;
              shownAt = performance.now();
              setLatency(meter.reading());
            },
            500 - (now - shownAt),
          );
      };
      // When a key's echo was on screen: the first frame drawn after it.
      // Each key and each freeze of this window (while this terminal is the one shown) go to the debug log.
      const perf = new TerminalPerfLog();
      const renderSub = term.onRender(() => {
        const sample = meter.rendered(performance.now());
        if (!sample) return;
        perf.key(sample);
        showLatency();
      });
      const stopFrames = observeLongFrames((e) => {
        if (activeRef.current) perf.stall(e, Math.round(performance.timeOrigin + e.startTime));
      });
      const sendPerf = () => {
        const report = perf.take({ sessionId, route: routeRef.current, renderer: rendererRef.current });
        if (report) sendTerminalPerf(report);
      };
      const perfTimer = setInterval(sendPerf, PERF_SEND_MS);
      const onMessage = (e: MessageEvent, acks: AckCounter, sock: TerminalSocket) => {
        if (e.data instanceof ArrayBuffer) {
          const bytes = new Uint8Array(e.data);
          // Frames are contiguous slices of the PTY's output: where it stands moves on by each, counted as the host counts.
          position.output(utf16Length(bytes));
          paceOutput(bytes, acks);
          // The echo of a key sent (keystroke-latency.ts): as it arrives; shown at most every half second.
          if (meter.output(performance.now()) !== null) showLatency();
          return;
        }
        if (typeof e.data !== 'string') return;
        // A screen, the output it missed, the exit or an error line: each comes after what is held.
        flushPace();
        let msg: {
          type?: string;
          code?: number;
          message?: string;
          final?: unknown;
          data?: string;
          cols?: number;
          rows?: number;
          windowsPty?: unknown;
          stream?: unknown;
          offset?: unknown;
          resumed?: unknown;
          lastActivity?: number | null;
          state?: string | null;
        };
        try {
          msg = JSON.parse(e.data);
        } catch {
          return;
        }
        if (msg.type === 'replay') {
          term.screenSent();
          // The host's PTYs are ConPTY's, which reflows lines itself on a resize: the terminal must not reflow them again
          // (VS Code sets the same; terminal-size.ts). Said by a host on Windows only.
          if (isWindowsPty(msg.windowsPty)) term.setWindowsPty(msg.windowsPty);
          // Where this frame leaves it in the output (a host from before says nothing: then it never resumes). Set as the
          // frame comes, though the engine draws it later: what is given to it is drawn, in order, even if this connection
          // drops first — so the next connection's frames land after it, and the position counts what was written.
          position.replay(msg);
          const done = () => finishReplay(sock);
          // What it missed, drawn on the screen it kept — the scrollback, the scroll position and the selection stay:
          // reconnected in place, or a catch-up the host couldn't take a screen for (it says where this stands is
          // unknown now: then no stream). Never over a reset terminal, whatever state the tab thinks it is in.
          if (msg.resumed === true) return drawMissed(msg.data ?? '', ready ? () => {} : done);
          if (ready) return drawCatchUp(msg);
          if (resuming) {
            // Reconnected in place, but the host couldn't tell what it missed would be enough (resume.ts): a screen,
            // drawn as a catch-up's is: over a reset terminal, at its grid.
            if (msg.cols && msg.rows) term.resize(msg.cols, msg.rows);
            return writeScreen('\x1bc' + (msg.data ?? ''), done);
          }
          // Draw at the grid the snapshot was serialized for, then fit.
          if (msg.cols && msg.rows) term.resize(msg.cols, msg.rows);
          if (msg.data) writeScreen(msg.data, done);
          else done();
        } else if (msg.type === 'exit') {
          exited = true;
          endedRef.current?.();
          term.write(`\r\n\x1b[33m[session exited${msg.code ? ` with code ${msg.code}` : ''} — press Enter to start it again]\x1b[0m\r\n`);
        } else if (msg.type === 'error') {
          failReason = msg.message ?? null;
          failFinal = msg.final === true;
          if (failFinal) endedRef.current?.();
          // A reconnect in place writes nothing on the screen it kept: if it doesn't get through, that is said once.
          if (!resuming) term.write(`\r\n\x1b[31m[${msg.message ?? 'error'}]\x1b[0m\r\n`);
        } else if (msg.type === 'elsewhere') {
          exited = true; // the server closes; no reconnect prompt
          setChecking(false);
          setElsewhere({
            lastActivity: typeof msg.lastActivity === 'number' ? msg.lastActivity : null,
            state: typeof msg.state === 'string' ? msg.state : null,
            confirmed: (msg as { confirmed?: unknown }).confirmed === true,
          });
        }
      };

      const connectionClosed = (detail = '') =>
        term.write(`\r\n\x1b[33m[connection closed${detail} — press Enter to reconnect]\x1b[0m\r\n`);
      // The next try of a reconnect in place, from where the terminal stands now (a try that got its frame and then
      // dropped has moved it); none left, or nowhere to resume from: the connection's end is said — with the host's reason
      // when the last try was given one, and that what was typed meanwhile was not sent — and Enter starts over.
      const reconnectLater = () => {
        const at = position.point(term.cols, term.rows);
        if (!at || reconnects >= RECONNECT_DELAYS_MS.length) {
          clearTimeout(coverTimer);
          setPhase('ready');
          resuming = null;
          const unsent = pendingInput.length > 0;
          pendingInput.length = 0;
          connectionClosed((failReason ? `: ${failReason}` : '') + (unsent ? '; what you typed meanwhile was not sent' : ''));
          exited = true;
          return;
        }
        resuming = at;
        reconnectTimer = setTimeout(() => openSocket(at), RECONNECT_DELAYS_MS[reconnects++]);
      };
      const onClose = () => {
        // What it held is drawn before anything is said, and before the next connection continues from it.
        if (!disposed) flushPace();
        if (disposed || exited) {
          exited = true;
          return;
        }
        if (resuming) return reconnectLater();
        if (!ready) {
          // It never started: say why over the pane (the "Starting…" cover would hide it for good) and try again
          // by itself — a PTY host that was busy or replaced is usually back within seconds.
          clearTimeout(slowStart);
          // A final one (its folder is gone: core/pty/start-refused.ts) would fail every time: only the button tries again.
          const delay = failFinal ? null : startRetryDelay(retries.current);
          setFailed({ reason: startFailure(failReason), retryAt: delay === null ? null : Date.now() + delay });
          if (delay !== null)
            retryTimer = setTimeout(() => {
              retries.current += 1;
              setGeneration((g) => g + 1);
            }, delay);
          exited = true;
          return;
        }
        // It dropped (Wi-Fi, sleep, dirigent web or its relay restarted, the host restarted): reconnected in place, its screen
        // kept. Nothing is written on it meanwhile — the missed output continues exactly where it stopped — and input waits.
        ready = false;
        if (!position.point(term.cols, term.rows)) {
          connectionClosed();
          exited = true;
          return;
        }
        coverTimer = setTimeout(() => setPhase('connecting'), RECONNECT_COVER_MS);
        reconnectLater();
      };

      // Straight to the PTY host with a ticket when it can, else the relay at wsUrl (terminal-socket.ts). It acks what
      // it draws (flow: the host paces it, core/pty/flow-control.ts). `at`: a reconnect in place, from where it stands —
      // it attaches only (nothing is started for it), at the grid its screen is drawn at when shown.
      const openSocket = (at: ResumePoint | null) => {
        const grid = at ? (activeRef.current ? { cols: at.cols, rows: at.rows } : null) : attachGrid;
        const sock = openTerminalSocket(sessionId, { force: at ? false : force.current, relayUrl: wsUrl, flow: true, grid, resume: at });
        sock.binaryType = 'arraybuffer';
        ws = sock;
        live = sock;
        failReason = null;
        failFinal = false;
        const acks = new AckCounter((chars) => {
          if (!exited && ws === sock) sock.send(ackFrame(chars));
        });
        sock.addEventListener('message', (e) => {
          if (ws === sock) onMessage(e, acks, sock);
        });
        sock.addEventListener('close', () => {
          if (live === sock) live = null;
          if (ws === sock) onClose();
        });
      };
      openSocket(null);
      setPhase('connecting');
      setFailed(null);
      const slowStart = setTimeout(() => setPhase((p) => (p === 'connecting' ? 'starting' : p)), 700);

      const inputSub = term.onData((data) => {
        if (exited) {
          // The PTY is gone (Claude exited, or the host restarted): Enter
          // re-runs this effect, which reconnects and — server side —
          // respawns Claude.
          if (data === '\r') setGeneration((g) => g + 1);
          return;
        }
        // Drawing output it missed: the answers the engine gives to queries in it are not sent (they were answered); the rest is.
        if (quiet > 0) {
          const parts = replyParts(data);
          if (parts)
            data = parts
              .filter((p) => !p.answer)
              .map((p) => p.text)
              .join('');
          if (!data) return;
        }
        sendInput(data);
      });
      // The dictation box's text: what pasting it sends (dictationInput: bracketed when the program asked for it), through
      // the engine's input like a paste, so it takes the same way as your keys (onData, above); Send's Enter a moment later.
      // § Not into an exited session: onData drops the text there, and Send's Enter would start the session again.
      // Speech went into it, the terminal is its agent's and the setting is on: the agent is told it was dictated.
      typeText.current = (text, submit, spoken) => {
        if (exited) return 'The session has exited: press Enter in the terminal to start it again, then send this.';
        const dictated = spoken && agentRef.current && dictationMarkerOn();
        const [first, ...rest] = dictationInput(text, { bracketed: term.bracketedPaste, submit, dictated });
        if (first !== undefined) term.input(first);
        if (rest.length)
          setTimeout(() => {
            // Exited meanwhile: no Enter (it would start the session again).
            if (!disposed && !exited) for (const d of rest) term.input(d);
          }, SUBMIT_DELAY_MS);
        term.focus();
        return null;
      };
      focusTerm.current = () => term.focus();
      // Hoisted: the paste handler above calls it before this line runs
      // in source order, but only ever after the WebSocket exists.
      function sendInput(data: string): void {
        if (exited) return;
        if (ready) {
          ws.send(JSON.stringify({ type: 'input', data }));
          perf.key(meter.keySent(performance.now()));
        } else pendingInput.push(data);
      }

      // The grid the PTY was last told (by this tab): only a change from it is sent.
      let sentCols = term.cols;
      let sentRows = term.rows;
      // This tab's grid and the PTY's change TOGETHER: the pane measured, the terminal resized and the PTY told in one go.
      // Never the local grid alone, or the agent's last frame, drawn for the PTY's grid, is reflowed here into garbage.
      // Only while shown (hidden in the deck it keeps its grid and sends nothing: the PTY's size is the terminal in use's)
      // and once the first screen is drawn (until then the grid is stated on the attach address). A pane with no size
      // changes nothing. `force`: send even if OUR size didn't change — another window on this session (your terminal
      // tab, attached by `dirigent tree`) may have resized the PTY since, and the last resize wins: Claude then wrapped its
      // input at that window's width and text ran off the edge here.
      const applyGrid = (force = false) => {
        if (!activeRef.current || !ready) return;
        const grid = measure();
        if (!grid) return;
        if (!force && grid.cols === sentCols && grid.rows === sentRows) return;
        // The local grid changed: the view kept where it was (scrolled up, on its line; at the bottom, at the bottom).
        if (grid.cols !== term.cols || grid.rows !== term.rows) term.resizeKeepingView(grid.cols, grid.rows);
        sentCols = grid.cols;
        sentRows = grid.rows;
        ws.send(JSON.stringify({ type: 'resize', cols: grid.cols, rows: grid.rows }));
      };
      const onWindowResize = () => fits.request();
      // Observe the host, not just the window: dragging the dashboard's rail
      // divider resizes the pane without any window resize event.
      const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => fits.request()) : null;
      if (observer) observer.observe(host);
      else window.addEventListener('resize', onWindowResize);
      shown.current = () => {
        // The renderer back before the fit (xterm.js's WebGL), so the grid is measured with the renderer that draws it.
        term.shown();
        // What it held while hidden is parsed at the grid it was made for, then the refit: never a stale screen.
        flushPace(() => {
          if (!disposed) applyGrid(true);
        });
        term.focus();
      };
      hidden.current = () => term.hidden();
      // A new font or size changes the grid: refit, and resize the PTY only if its columns or rows changed. Hidden in
      // the deck, applyGrid does nothing and `shown` refits when it is shown.
      restyle.current = (s) => {
        if (s === styled) return;
        styled = s;
        term.restyle(s);
        applyGrid();
      };
      // The terminal you type in sets the size.
      const onFocus = () => applyGrid(true);
      textarea?.addEventListener('focus', onFocus);
      // While you type, nothing else on the page animates: a spinner turning costs every key's echo a frame
      // (typing-quiet.ts). Any key counts, a held modifier too: it comes before the key it modifies.
      const typing = new TypingQuiet(document.documentElement);
      const onKeyDown = () => typing.key();
      const onBlur = () => typing.end();
      textarea?.addEventListener('keydown', onKeyDown, true);
      textarea?.addEventListener('blur', onBlur);

      return () => {
        disposed = true;
        clearTimeout(slowStart);
        clearTimeout(retryTimer);
        clearTimeout(reconnectTimer);
        clearTimeout(coverTimer);
        textarea?.removeEventListener('paste', onPaste, true);
        textarea?.removeEventListener('focus', onFocus);
        textarea?.removeEventListener('keydown', onKeyDown, true);
        textarea?.removeEventListener('blur', onBlur);
        typing.end();
        shown.current = null;
        hidden.current = null;
        restyle.current = null;
        typeText.current = null;
        focusTerm.current = null;
        fits.dispose();
        observer?.disconnect();
        window.removeEventListener('resize', onWindowResize);
        inputSub.dispose();
        renderSub.dispose();
        clearInterval(perfTimer);
        clearTimeout(paceTimer);
        stopFrames();
        sendPerf();
        clearTimeout(showLater);
        try {
          ws.close();
        } catch {
          /* */
        }
        term.dispose();
      };
    };

    // The engine that draws it: xterm.js, made here and now; libghostty-vt when picked (?terminalEngine=, or the
    // terminalEngine setting), loaded first — and xterm.js after all if it can't be, said in the corner.
    void readEngineSetting();
    let stop: (() => void) | undefined;
    let gone = false;
    const start = () => {
      if (engineChoice() === 'ghostty') {
        loadGhosttyEngine(options).then(
          (engine) => {
            if (gone) engine.dispose();
            else stop = connect(engine);
          },
          (err: unknown) => {
            if (gone) return;
            setEngineFailure(err instanceof Error ? err.message : String(err));
            stop = connect(createXtermEngine(options));
          },
        );
      } else stop = connect(createXtermEngine(options));
    };
    // A browser that has never read the setting waits for it (a second at most): the first terminal is the picked one too.
    const settled = engineSettled();
    if (settled)
      void settled.then(() => {
        if (!gone) start();
      });
    else start();
    return () => {
      gone = true;
      stop?.();
      host.removeEventListener('contextmenu', onContextMenu);
      host.title = '';
      pathCache.clear();
      hoveredPath.current = null;
      setPathMenu(null);
    };
  }, [sessionId, generation]);
  // After the connect effect: a style that changes while it is open restyles it in place, never reconnects.
  useEffect(() => {
    restyle.current?.(style);
  }, [style]);

  // Look again (the panel stays up meanwhile): attaches as soon as the other
  // Claude is gone — by itself every few seconds, or on "Check again".
  const checkAgain = () => {
    setChecking(true);
    setGeneration((g) => g + 1);
  };
  useEffect(() => {
    if (!elsewhere || !active) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') checkAgain();
    }, ELSEWHERE_RECHECK_MS);
    return () => clearInterval(t);
  }, [elsewhere, active]);
  const startHere = async () => {
    const ok = await ask(
      "Start this session's Claude here?\n\nIf it is still open in another terminal, both would write to the same conversation.",
      { ok: 'Start it here' },
    );
    if (!ok) return;
    force.current = true;
    setElsewhere(null);
    setGeneration((g) => g + 1);
  };
  const hostHint = target ? `dirigent tree ${target}${branch ? ` ${branch}` : ''}` : 'dirigent tree <target> <branch>';
  const badge = cornerBadge(latency, renderer, route, engineFailure);
  return (
    <>
      {elsewhere && (
        <div className="wd-pty-elsewhere" role="status">
          <p className="wd-pty-elsewhere-title">
            {elsewhere.confirmed
              ? 'This session’s Claude is open in another terminal'
              : 'This session’s Claude seems to be running in another terminal'}
            {elsewhere.lastActivity !== null && <> (last wrote {ago(elsewhere.lastActivity)})</>}
            {elsewhere.state === 'needs_input' && <>, waiting for your answer there</>}.
          </p>
          <p>
            Close it there (type <code>/exit</code>) and this tab attaches by itself — it checks every few seconds. To have both show the
            same screen instead, restart it with <code>{hostHint}</code> (Ctrl+] detaches, Claude keeps running).
          </p>
          <p className="wd-pty-elsewhere-actions">
            <button type="button" className="wd-btn-secondary" onClick={checkAgain} disabled={checking}>
              {checking ? 'Checking…' : 'Check again'}
            </button>
            {!elsewhere.confirmed && (
              // Only a guess from recent activity: it may have been closed.
              <button type="button" className="wd-link-button" onClick={() => void startHere()}>
                It&apos;s not running — start it here…
              </button>
            )}
          </p>
        </div>
      )}
      <div className="wd-pty-frame" style={elsewhere ? { display: 'none' } : undefined}>
        <div ref={hostRef} className="wd-pty-host" />
        {badge && (
          <span className={'wd-pty-latency' + (badge.slow ? ' wd-pty-latency-slow' : '')} title={badge.title}>
            {badge.text}
          </span>
        )}
        {dictating !== null && engine.current && (
          <DictationBox
            key={dictating}
            engine={engine.current}
            platform={platformOf(navigator.userAgent)}
            toggle={dictToggle}
            initialText={dictOpen.text}
            initialSpoken={dictOpen.spoken}
            listenAtOnce={dictOpen.listen}
            onDraft={(t, spoken) => {
              boxText.current = t;
              boxSpoken.current = spoken;
            }}
            onType={(text, submit, spoken) =>
              typeText.current ? typeText.current(text, submit, spoken) : 'The terminal is not connected yet.'
            }
            onClose={() => {
              boxText.current = '';
              boxSpoken.current = false;
              dropDraft(sessionId);
              setDictating(null);
              focusTerm.current?.();
            }}
          />
        )}
        {phase !== 'ready' && !elsewhere && !failed && (
          <div className="wd-pty-connecting" role="status">
            {phase === 'starting' ? 'Starting Claude — resuming the conversation…' : 'Connecting…'}
          </div>
        )}
        {phase !== 'ready' && !elsewhere && failed && (
          <div className="wd-pty-connecting wd-pty-failed" role="alert">
            <p>{settingUp ? failed.reason : `Couldn't start Claude: ${failed.reason}.`}</p>
            <p>
              {settingUp ? (
                'It connects by itself when the setup script ends.'
              ) : failed.retryAt !== null ? (
                <RetryCountdown at={failed.retryAt} />
              ) : (
                'Stopped trying on its own.'
              )}{' '}
              <button
                type="button"
                className="wd-btn-secondary"
                onClick={() => {
                  retries.current = 0;
                  setFailed(null);
                  setGeneration((g) => g + 1);
                }}
              >
                {failed.retryAt !== null ? 'Try now' : 'Try again'}
              </button>
            </p>
          </div>
        )}
      </div>
      {/* On the page's body: the terminal deck is a fixed layer of its own, which would keep both under the page. */}
      {pathMenu &&
        createPortal(
          <Menu
            x={pathMenu.x}
            y={pathMenu.y}
            items={pathMenuItems(pathMenu.link.result, platformOf(navigator.userAgent)).map((it, i): MenuItem => ({
              label: it.label,
              separated: it.id === 'copy' && i > 0,
              run: () => runPathAction(sessionId, it.id, pathMenu.link, showToast),
            }))}
            footer={pathMenu.link.result.path ?? undefined}
            onClose={() => setPathMenu(null)}
          />,
          document.body,
        )}
      {toast && createPortal(<Toast toast={toast} onClose={hideToast} />, document.body)}
    </>
  );
}

/** "Trying again in 8 s…", counting down. */
function RetryCountdown({ at }: { at: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <>Trying again in {Math.max(1, Math.ceil((at - now) / 1000))} s…</>;
}
