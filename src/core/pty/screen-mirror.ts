import xtermHeadless from '@xterm/headless';
import xtermSerialize from '@xterm/addon-serialize';
import xtermUnicode11 from '@xterm/addon-unicode11';
import { REPLAY_SCROLLBACK } from './scrollback.js';
import type { TerminalColors } from './terminal-colors.js';
import type { WindowsPty } from './terminal-size.js';
import { StreamStatus, type StreamSignal } from './stream-status.js';
import { logSwallowed } from '../platform/best-effort.js';
import { guardMirror, unguardMirror } from './parse-guard.js';
import type { PromptScreen } from '../agents/types.js';

const { Terminal } = xtermHeadless;
const { SerializeAddon } = xtermSerialize;
const { Unicode11Addon } = xtermUnicode11;

export type HeadlessTerminal = InstanceType<typeof Terminal>;
type Screen = 'normal' | 'alternate';
/** A CSI sequence's parameters as xterm passes them: a number, or the sub-parameters of the one before it. */
type Params = (number | number[])[];

const ESC = '\x1b';
const CSI = '\x1b[';
/** What the serialize addon writes before the alternate screen's content (0.14.0 and master alike). */
const ENTER_ALT = '\x1b[?1049h\x1b[H';
/**
 * Before the screen: the state the addon's output assumes — the normal screen (ESC 7 first, so the cursor 1049l
 * restores is where it is), cleared, with DECSTR's defaults (character sets, scroll region, origin mode, pen). A
 * fresh terminal is there already; a terminal that was written a snapshot before (or `dirigent attach`'s real one,
 * left in the line-drawing set by something) would draw this one through what the last one left.
 */
const START = '\x1b7\x1b[?1049l\x1b[H\x1b[2J\x1b[!p\x1b[0m';
const MOUSE_PROTOCOL = { x10: 9, vt200: 1000, drag: 1002, any: 1003 } as const;
const MOUSE_ENCODINGS = new Set([1005, 1006, 1015, 1016]);
const ALT_SCREEN = new Set([47, 1047, 1049]);
/** G0..G3, by the intermediate that designates each. */
const CHARSET_SLOTS = ['(', ')', '*', '+'] as const;
/** The character sets xterm.js knows (an unknown one is plain ASCII to it, and kept as written for a native terminal). */
const CHARSET_FINALS = '0AB4C5RQKYE6ZH7=';
/** kitty keeps 8 entries per screen; a push past that drops the oldest. */
const KEYBOARD_STACK_MAX = 8;
/** C0, DEL and C1: never let a remembered title end or start a sequence when it is written back. */
const CONTROL = /[\x00-\x1f\x7f-\x9f]/g;

/** Which snapshot: with the scrollback (the default), or the screen only (`scrollback: false`). */
export interface SnapshotOptions {
  /**
   * False: the screen only, no lines above it — a catch-up screen for a native terminal (`dirigent attach`), whose own
   * scrollback holds your shell's history and, already, the agent's. The state after it is the same either way.
   */
  scrollback?: boolean;
}

/** What the mirror keeps per screen: xterm.js keeps these per buffer, kitty keeps its key flags per screen. */
export interface ScreenState {
  /** DECSC (ESC 7, CSI s, 1048): the column, and the line counted from the top of the scrollback. */
  savedCursor: { x: number; line: number } | null;
  /** DECSTBM, 0-based and inclusive; null = the whole screen. */
  scrollRegion: { top: number; bottom: number } | null;
  /** kitty keyboard protocol flags, bottom of the stack first. */
  keyboardFlags: number[];
}

/** The state an attaching terminal needs that the serialize addon doesn't write (terminal-rendering.md). */
export interface MirrorState {
  /** DECTCEM (25) reset. */
  cursorHidden: boolean;
  /** DECSET 12 as the app last set it; null = never. */
  cursorBlink: boolean | null;
  /** DECSCUSR 1..6; null = the terminal's default (never set, or 0). */
  cursorStyle: number | null;
  /** OSC 0 / 2; null = never set. */
  title: string | null;
  /** DECSET / DECRST of 1005, 1006, 1015, 1016 in the order the app wrote them (one entry per mode, its last). */
  mouseEncoding: { mode: number; on: boolean }[];
  /** 1007; null = never set (terminals differ on the default). */
  alternateScroll: boolean | null;
  /** 2031 (colour-scheme change reports); null = never set. */
  colorSchemeUpdates: boolean | null;
  /** XTMODKEYS modifyOtherKeys (CSI > 4 ; n m); null = the default. */
  modifyOtherKeys: number | null;
  /** G0..G3 designations (final characters; B = ASCII). */
  charsets: string[];
  normal: ScreenState;
  alternate: ScreenState;
}

const freshScreen = (): ScreenState => ({ savedCursor: null, scrollRegion: null, keyboardFlags: [] });
const freshState = (title: string | null = null): MirrorState => ({
  cursorHidden: false,
  cursorBlink: null,
  cursorStyle: null,
  title,
  mouseEncoding: [],
  alternateScroll: null,
  colorSchemeUpdates: null,
  modifyOtherKeys: null,
  charsets: ['B', 'B', 'B', 'B'],
  normal: freshScreen(),
  alternate: freshScreen(),
});

/** The main parameters (sub-parameters dropped: none of the sequences tracked here has any). */
const nums = (params: Params): number[] => params.filter((p): p is number => typeof p === 'number');
const decModes = (modes: number[], final: 'h' | 'l'): string => (modes.length ? `${CSI}?${modes.join(';')}${final}` : '');
const cup = (row: number, col: number): string => `${CSI}${row + 1};${col + 1}H`;

/**
 * What waits to be parsed, in order: output (with whether the mirror answers its queries, decided as it arrived), or a
 * resize behind the output before it. Kept here as well as in xterm's own queue so that a terminal whose parse threw
 * can be replaced without losing what was behind the piece that threw (`rebuild`).
 */
type QueuedOp = { data: string; answer: boolean; done?: () => void } | { resize: { cols: number; rows: number } };

/** The OSC colour queries xterm.js leaves to its renderer (CoreBrowserTerminal), which a headless one never answers. */
const SPECIAL_COLORS = ['10', '11', '12'] as const;

/** How the mirror answers the agent's queries in the output it is written while no client is attached (`answerQueries`). */
export interface MirrorAnswers {
  /** Whether the mirror answers the queries in output written now: decided as it arrives, not when it is parsed. */
  now(): boolean;
  /** Where the answers go: the PTY. */
  send(reply: string): void;
  /** The colours colour queries are answered with. */
  colors: Pick<TerminalColors, 'reply'>;
}

/**
 * The PTY host's copy of a terminal's screen: an @xterm/headless terminal fed everything the PTY prints, and the
 * snapshot a newly attached client is sent first (`replay`). The serialize addon draws the screen and scrollback
 * but leaves out state a full-screen agent depends on — the mouse encoding, a hidden cursor, the cursor's shape,
 * the title, the scroll region, the kitty keyboard flags — and places the cursor wrong after origin mode or a
 * full row. That state is followed here with xterm's own parser hooks (each returns false, so xterm still handles
 * the sequence; a sequence split across writes reaches them whole) and written after the addon's output, so a
 * fresh terminal written the snapshot ends in the same state. Uses Unicode 11 widths, as the browser does. In output
 * that arrived with no client attached, it answers the agent's queries too (`answerQueries`, terminal-rendering.md).
 * It also keeps what the agent says about itself in-band — OSC 9;4 progress, OSC 7501 program status (`streamSignal`,
 * stream-status.ts) — for a status where no hook reports one.
 */
export class ScreenMirror {
  /** The terminal now: another one after a parse threw (`rebuild`), so never kept by a caller. */
  private term!: HeadlessTerminal;
  private serializer!: InstanceType<typeof SerializeAddon>;
  private readonly make: (cols: number, rows: number) => HeadlessTerminal;
  private st: MirrorState = freshState();
  /** OSC 9;4 and OSC 7501, as the agent last said them (stream-status.ts). */
  private readonly stream = new StreamStatus();
  private answers: MirrorAnswers | null = null;
  /** The chunk being parsed is one the mirror answers the queries in (set and cleared by the write queue's callbacks). */
  private answering = false;
  /** Writes and resizes queued and not applied yet, the next one first: a resize waits behind them (`resize`). */
  private ops: QueuedOp[] = [];
  /**
   * The first of `ops` is being parsed (set by an empty write before it, cleared by its own callback). Still true
   * outside xterm's parse: that parse threw, and xterm will never parse this terminal's queue again (`stuck`).
   */
  private parsing = false;
  /** The grid as last asked for: the terminal's own once every queued resize is applied. */
  private grid: { cols: number; rows: number };
  /** What waits for the writes before it to be parsed (`snapshotSettled`, `settled`): run by dispose, moved by `rebuild`. */
  private readonly settling = new Set<() => void>();
  /**
   * The last snapshots taken, kept until the screen changes (a write, a resize): attaching again to a session that
   * printed nothing since — a reload, switching back to it — is then sent the same text without serializing 2000
   * lines again (~10 ms of the attach, terminal-rendering.md). Only ever kept or used with nothing queued: xterm
   * parses a long write in slices, and a snapshot between two of them is of a screen that is still changing.
   */
  private kept: { full?: string; screen?: string } = {};
  private disposed = false;
  /** Its parses kept throwing (`retire`): it parses nothing more and has no screen to give. */
  private retired = false;

  /**
   * `windowsPty`: the PTY is ConPTY's (terminal-size.ts `windowsPtyFor`), which reflows lines itself on a resize: the
   * copy then resizes as the Terminal tab's xterm.js does with the same option, not reflowing them a second time.
   */
  constructor(cols: number, rows: number, scrollback: number = REPLAY_SCROLLBACK, opts: { windowsPty?: WindowsPty } = {}) {
    this.make = (c, r) =>
      new Terminal({
        cols: c,
        rows: r,
        scrollback,
        allowProposedApi: true,
        ...(opts.windowsPty ? { windowsPty: opts.windowsPty } : {}),
      });
    this.grid = { cols, rows };
    this.open(cols, rows);
    guardMirror(this);
  }

  /** The headless terminal the screen is kept in now. Read it each time: `rebuild` replaces it. */
  get terminal(): HeadlessTerminal {
    return this.term;
  }

  /** A fresh terminal with everything the mirror hangs on one: the addons, the parser hooks, the answers. */
  private open(cols: number, rows: number): void {
    this.term = this.make(cols, rows);
    this.serializer = new SerializeAddon();
    this.terminal.loadAddon(this.serializer);
    // Emoji and symbols (👍 ⭐ ✅ ⏳ 🚀) are 2 columns in the browser, which uses Unicode 11 (PtyView): 1 here
    // laid every replayed line out for the wrong columns.
    this.terminal.loadAddon(new Unicode11Addon());
    this.terminal.unicode.activeVersion = '11';
    this.track();
    // xterm answers DA, DSR / CPR, DECRQM and DECRQSS itself, through onData, while it parses the query.
    this.terminal.onData((reply) => {
      if (this.answering) this.answers?.send(reply);
    });
    this.answerColors();
  }

  /**
   * From now on, the agent's queries in output written while `answers.now()` says so (no client attached) are
   * answered here: what xterm answers itself, and the colour queries it leaves to a renderer (OSC 10, 11, 12 and 4).
   */
  answerQueries(answers: MirrorAnswers): void {
    this.answers = answers;
  }

  /**
   * Output, queued for parsing. Whether its queries are answered here is decided now, as it arrives: xterm parses it a
   * moment later, by when a client may have attached (and been sent a screen with no query in it) or detached. A
   * write's callback runs once it is parsed and before the next write is, so an empty write before it marks the chunk.
   */
  write(data: string, done?: () => void): void {
    if (this.retired) return this.ran(done);
    this.kept = {};
    this.enqueue({ data, answer: !!this.answers?.now(), done });
  }

  private enqueue(op: QueuedOp): void {
    this.ops.push(op);
    // xterm's dispose leaves its parse timer and the callbacks queued in it: a terminal `rebuild` or `retire` replaced
    // may still run these, against a queue that is no longer its own. Each one is the terminal of now's, or nothing.
    const t = this.term;
    if ('resize' in op) {
      t.write('', () => {
        if (this.term !== t) return;
        this.ops.shift();
        this.applyResize(op.resize.cols, op.resize.rows);
      });
      return;
    }
    t.write('', () => {
      if (this.term !== t) return;
      this.parsing = true;
      this.answering = op.answer;
    });
    t.write(op.data, () => {
      if (this.term !== t) return;
      this.parsing = false;
      this.answering = false;
      this.ops.shift();
      this.ran(op.done);
    });
  }

  /** A caller's callback, run inside xterm's write queue: one that threw would stop that queue for good. */
  private ran(done?: () => void): void {
    try {
      done?.();
    } catch (err) {
      logSwallowed('screen copy: a write callback', err);
    }
  }

  /** A parse of this mirror's threw and left its terminal's queue standing (parse-guard.ts asks, from the process's uncaught-exception handler). */
  stuck(): boolean {
    return !this.disposed && !this.retired && this.parsing;
  }

  /**
   * After a parse that threw (`stuck`): xterm parses in a timer and never picks its queue up again, so every later
   * write and every snapshot behind it would wait for ever. The terminal is replaced by a fresh one at the same grid,
   * with the same hooks and answers; it is written the screen the old one had come to (a snapshot of it, its queries
   * never answered: none is in one), then what was queued behind the piece that threw. That piece is dropped.
   * `blank`: no cell of the old screen is carried over (what it held is what throws); the agent's next repaint fills
   * it. Its modes still are — which screen, the mouse, bracketed paste, the keyboard flags (`modesOnly`): an agent
   * states those once, not with every repaint, and a client attaching later would be put in the wrong ones.
   */
  rebuild(blank = false): void {
    if (this.disposed || this.retired) return;
    const old = this.term;
    const { cols, rows } = old;
    const refill = blank ? this.modesOnly() : this.serialize({});
    const [threw, ...behind] = this.ops;
    const waiting = [...this.settling];
    try {
      old.dispose();
    } catch (err) {
      logSwallowed('screen copy: dispose the terminal a parse threw in', err);
    }
    this.ops = [];
    this.parsing = false;
    this.answering = false;
    this.kept = {};
    // The refill states it again through the hooks.
    this.st = freshState(this.st.title);
    this.open(cols, rows);
    if (refill) this.enqueue({ data: refill, answer: false });
    for (const op of behind) this.enqueue(op);
    for (const settle of waiting) this.term.write('', settle);
    if (threw && 'data' in threw) this.ran(threw.done);
  }

  /** The old screen's modes with none of its cells: an empty screen, the alternate one if that was shown, then `rehydrate`, the cursor at home. */
  private modesOnly(): string | null {
    try {
      // The cursor at home: where it stood belongs to cells that are gone.
      if (this.screen !== 'alternate') return START + this.rehydrate(false) + cup(0, 0);
      const normal = this.normalUnderAlt();
      return START + normal.text + ENTER_ALT + this.rehydrate(normal.region) + cup(0, 0);
    } catch (err) {
      logSwallowed('screen copy: read the modes of the terminal a parse threw in', err);
      return null;
    }
  }

  /**
   * After a parse that threw again and again (parse-guard.ts): this copy stops. It parses nothing more, has no
   * snapshot (a client attaching is sent the raw output kept instead, pty-registry.ts), no prompt screen and no
   * status of its own; what was queued and what waited is answered now. The terminal itself goes on — the agent, its
   * PTY, what a client is sent live — and so does every other terminal of the host. A restart of the terminal makes
   * a new copy.
   */
  retire(): void {
    if (this.disposed || this.retired) return;
    this.retired = true;
    const old = this.term;
    const { cols, rows } = old;
    const queued = this.ops;
    const waiting = [...this.settling];
    try {
      old.dispose();
    } catch (err) {
      logSwallowed('screen copy: dispose the terminal a parse threw in', err);
    }
    this.ops = [];
    this.parsing = false;
    this.answering = false;
    this.kept = {};
    this.settling.clear();
    // An empty terminal nothing is written to: what still reads `terminal` finds one.
    this.open(cols, rows);
    for (const settle of waiting) settle();
    for (const op of queued) if ('data' in op) this.ran(op.done);
  }

  /**
   * In order with the writes around it: output that arrived before the resize was drawn for the old grid and is parsed
   * at it, output after it at the new one. xterm parses writes later, so a resize applied at once would lay out what is
   * still queued for a grid it was never drawn for — and every snapshot after would carry it. With nothing queued it is
   * applied now; else behind an empty write, whose callback runs once all before it is parsed. `snapshotSettled` waits
   * the same way, so a snapshot asked for after a resize is at the new grid.
   */
  resize(cols: number, rows: number): void {
    if (cols === this.grid.cols && rows === this.grid.rows) return;
    this.grid = { cols, rows };
    if (this.retired) return;
    if (!this.ops.length) {
      this.applyResize(cols, rows);
      return;
    }
    try {
      this.enqueue({ resize: { cols, rows } });
    } catch {
      this.ops.pop(); // disposed: nothing to resize
    }
  }

  /** Never throws: it runs inside xterm's write queue, which a throw would stop for good. */
  private applyResize(cols: number, rows: number): void {
    if (cols === this.terminal.cols && rows === this.terminal.rows) return;
    // xterm.js sets both buffers' scroll regions back to the whole screen on a resize.
    this.st.normal.scrollRegion = null;
    this.st.alternate.scrollRegion = null;
    this.kept = {};
    try {
      this.terminal.resize(cols, rows);
    } catch (err) {
      logSwallowed('screen copy: resize', err);
    }
  }

  /** What the agent last said about itself in its output (OSC 7501, else OSC 9;4), as far as it is parsed; null: nothing. */
  streamSignal(): StreamSignal | null {
    return this.stream.signal();
  }

  /** A copy of the tracked state (tests, diagnostics). */
  state(): MirrorState {
    return structuredClone(this.st);
  }

  /**
   * The screen and scrollback as escape sequences that redraw it, then the state that puts a fresh terminal in
   * the same modes (`rehydrate`). What a client attaching is sent instead of raw output — raw bytes can start
   * mid-sequence and were drawn for another client's grid. Null if it can't be taken (logged): never an empty screen
   * in its place, which a client would draw over the one it has (pty-registry.ts decides what it is sent instead).
   * `scrollback: false`: the screen only (SnapshotOptions). The positions written after it (the saved cursor, the
   * cursor, the normal screen's under the alternate one) count from the screen's top, so they are the same either way.
   */
  snapshot(opts: SnapshotOptions = {}): string | null {
    if (this.retired) return null;
    const which = opts.scrollback === false ? 'screen' : 'full';
    const kept = this.ops.length ? undefined : this.kept[which];
    if (kept !== undefined) return kept;
    const taken = this.serialize(opts);
    if (taken !== null && !this.ops.length) this.kept[which] = taken;
    return taken;
  }

  private serialize(opts: SnapshotOptions): string | null {
    let body: string;
    try {
      body = this.serializer.serialize(opts.scrollback === false ? { scrollback: 0 } : undefined);
    } catch (err) {
      logSwallowed('screen copy: take a snapshot', err);
      return null;
    }
    let regionBeforeAlt = false;
    if (this.terminal.buffer.active.type === 'alternate') {
      // What belongs to the normal screen goes before the addon switches to the alternate one.
      const at = body.indexOf(ENTER_ALT);
      if (at >= 0) {
        const normal = this.normalUnderAlt();
        regionBeforeAlt = normal.region;
        body = body.slice(0, at) + normal.text + body.slice(at);
      }
    }
    return START + body + this.rehydrate(regionBeforeAlt);
  }

  /** snapshot(), once everything written so far is parsed: xterm queues writes, and a write's callback runs once it is. */
  snapshotSettled(opts: SnapshotOptions = {}): Promise<string | null> {
    return new Promise((resolve) => {
      if (this.disposed) return resolve('');
      if (this.retired) return resolve(null);
      const settle = () => {
        this.settling.delete(settle);
        resolve(this.disposed ? '' : this.snapshot(opts));
      };
      this.settling.add(settle);
      try {
        this.terminal.write('', settle);
      } catch {
        settle();
      }
    });
  }

  /** Resolves once everything written so far is parsed (a write's callback runs once it is). */
  settled(): Promise<void> {
    return new Promise((resolve) => {
      if (this.disposed || this.retired) return resolve();
      const settle = () => {
        this.settling.delete(settle);
        resolve();
      };
      this.settling.add(settle);
      try {
        this.terminal.write('', settle);
      } catch {
        settle();
      }
    });
  }

  /**
   * The visible screen for an agent to read its prompt from (`PromptScreen`, agents/types.ts): each row, the same row with
   * its dim cells blanked, and the cursor (null while hidden). Null when it can't be read.
   */
  promptScreen(): PromptScreen | null {
    if (this.retired) return null;
    try {
      const buf = this.terminal.buffer.active;
      const rows: string[] = [];
      const bright: string[] = [];
      for (let y = buf.viewportY; y < buf.viewportY + this.terminal.rows; y++) {
        const line = buf.getLine(y);
        let all = '';
        let lit = '';
        for (let x = 0; line && x < this.terminal.cols; x++) {
          const cell = line.getCell(x);
          if (!cell || cell.getWidth() === 0) continue;
          const ch = cell.getChars() || ' ';
          all += ch;
          lit += cell.isDim() ? ' '.repeat(cell.getWidth()) : ch;
        }
        rows.push(all.trimEnd());
        bright.push(lit.trimEnd());
      }
      return { rows, bright, cursor: this.st.cursorHidden ? null : { x: buf.cursorX, y: buf.cursorY } };
    } catch {
      return null;
    }
  }

  /** The visible screen as plain text, one line per row. */
  screenText(): string {
    try {
      const buf = this.terminal.buffer.active;
      const lines: string[] = [];
      for (let y = buf.viewportY; y < buf.viewportY + this.terminal.rows; y++) {
        lines.push(buf.getLine(y)?.translateToString(true) ?? '');
      }
      return lines.join('\n');
    } catch {
      return '';
    }
  }

  /**
   * A snapshot still waiting is answered '' here, never left hanging: xterm's dispose does not run the callbacks of
   * its queued writes (and may still parse what was queued, in its timer — those callbacks find `disposed`).
   */
  dispose(): void {
    this.disposed = true;
    unguardMirror(this);
    const waiting = [...this.settling];
    this.settling.clear();
    this.terminal.dispose();
    for (const settle of waiting) settle();
  }

  private get screen(): Screen {
    return this.terminal.buffer.active.type;
  }

  /** The normal screen's own state while the alternate one is shown: its scroll region (then its cursor again,
   *  which DECSTBM homes and 1049 saves) and its keyboard flags. */
  private normalUnderAlt(): { text: string; region: boolean } {
    const n = this.st.normal;
    const cur = this.terminal.buffer.normal;
    let text = '';
    if (n.scrollRegion) text += `${CSI}${n.scrollRegion.top + 1};${n.scrollRegion.bottom + 1}r`;
    // Where leaving the alternate screen puts the cursor back: the same rule as the cursor at the end (rehydrate).
    if (n.scrollRegion || cur.cursorX < this.terminal.cols) text += cup(cur.cursorY, Math.min(cur.cursorX, this.terminal.cols - 1));
    text += n.keyboardFlags.map((f) => `${CSI}>${f}u`).join('');
    return { text, region: !!n.scrollRegion };
  }

  /**
   * Everything after the addon's output, in an order that matters: the saved cursor first (it needs an absolute
   * position), the modes, then the scroll region and origin mode — both move the cursor — and the cursor last.
   * Each mode is stated whatever the addon wrote, so one it already wrote (or a later addon version writes) is
   * only said twice; modes with a universal default are stated either way, so a native terminal that `dirigent attach`
   * writes into ends in them even if something left it otherwise. Never 2026 (synchronized output): a snapshot
   * with it on would hold the client's screen until the app happened to turn it off.
   */
  private rehydrate(regionBeforeAlt: boolean): string {
    const t = this.terminal;
    const m = t.modes;
    const s = this.st;
    const buf = t.buffer.active;
    const screen = s[this.screen];
    let out = '';
    let moved = false;

    if (m.originMode) {
      out += `${CSI}?6l`; // positions below are absolute; set again before the cursor
      moved = true;
    }
    if (screen.savedCursor) {
      out += cup(Math.max(screen.savedCursor.line - buf.baseY, 0), Math.min(screen.savedCursor.x, t.cols - 1)) + `${ESC}7`;
      moved = true;
    }

    // Mouse: off, then on as the app has it — xterm.js turns any protocol off with any reset, and an encoding
    // with 1006l / 1016l alike, so resets must come first. The encodings are replayed in the app's order: a
    // terminal that supports only some of them ends where it would have.
    out += `${CSI}?9;1000;1002;1003l`;
    if (m.mouseTrackingMode !== 'none') out += `${CSI}?${MOUSE_PROTOCOL[m.mouseTrackingMode]}h`;
    out += `${CSI}?1005;1006;1015;1016l`;
    for (const e of s.mouseEncoding) out += `${CSI}?${e.mode}${e.on ? 'h' : 'l'}`;

    const on: number[] = [];
    const off: number[] = [];
    const state = (mode: number, value: boolean | null) => {
      if (value !== null) (value ? on : off).push(mode);
    };
    state(1, m.applicationCursorKeysMode);
    state(7, m.wraparoundMode);
    state(12, s.cursorBlink);
    state(25, !s.cursorHidden);
    state(45, m.reverseWraparoundMode);
    state(1004, m.sendFocusMode);
    state(1007, s.alternateScroll);
    state(2004, m.bracketedPasteMode);
    state(2031, s.colorSchemeUpdates);
    out += decModes(off, 'l') + decModes(on, 'h');
    out += m.applicationKeypadMode ? `${ESC}=` : `${ESC}>`;
    out += m.insertMode ? `${CSI}4h` : `${CSI}4l`;

    if (s.cursorStyle !== null) out += `${CSI}${s.cursorStyle} q`;
    if (s.title !== null) out += `${ESC}]2;${s.title.replace(CONTROL, '')}\x07`;
    out += screen.keyboardFlags.map((f) => `${CSI}>${f}u`).join('');
    if (s.modifyOtherKeys !== null) out += `${CSI}>4;${s.modifyOtherKeys}m`;
    s.charsets.forEach((f, i) => {
      if (f !== 'B') out += `${ESC}${CHARSET_SLOTS[i]}${f}`;
    });

    const region = screen.scrollRegion;
    // A region stated for the normal screen first would carry into this one on a terminal that keeps one region.
    if (region || regionBeforeAlt) {
      out += region ? `${CSI}${region.top + 1};${region.bottom + 1}r` : `${CSI}r`;
      moved = true;
    }
    if (m.originMode) out += `${CSI}?6h`;
    // The cursor last, absolute: the addon's relative moves land one column short from a full row (xterm.js
    // #6165), and origin mode / DECSTBM home it. Except a cursor waiting to wrap after the last column, which
    // no position can say: there the addon's output already leaves it, unless something above moved it.
    const pendingWrap = buf.cursorX >= t.cols;
    if (moved || !pendingWrap) {
      const top = m.originMode && region ? region.top : 0;
      out += cup(buf.cursorY - top, Math.min(buf.cursorX, t.cols - 1));
    }
    return out;
  }

  private track(): void {
    const t = this.terminal;
    const p = t.parser;
    t.onTitleChange((title) => (this.st.title = title));
    p.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => this.decset(nums(params), true));
    p.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => this.decset(nums(params), false));
    p.registerCsiHandler({ intermediates: ' ', final: 'q' }, (params) => {
      const n = nums(params)[0] ?? 0;
      if (n >= 0 && n <= 6) this.st.cursorStyle = n === 0 ? null : n;
      return false;
    });
    p.registerCsiHandler({ final: 'r' }, (params) => {
      // xterm.js's setScrollRegion: a bottom past the screen (or 0) is the last row; a region of one row is ignored.
      const [first = 0, second = 0] = nums(params);
      const top = first || 1;
      const bottom = params.length < 2 || second > t.rows || second === 0 ? t.rows : second;
      if (bottom > top) this.st[this.screen].scrollRegion = top === 1 && bottom === t.rows ? null : { top: top - 1, bottom: bottom - 1 };
      return false;
    });
    p.registerEscHandler({ final: '7' }, () => this.saveCursor(this.screen));
    p.registerCsiHandler({ final: 's' }, () => this.saveCursor(this.screen));
    // DECSTR: what xterm.js's soft reset puts back that is followed here.
    p.registerCsiHandler({ intermediates: '!', final: 'p' }, () => {
      const screen = this.st[this.screen];
      screen.savedCursor = null;
      screen.scrollRegion = null;
      this.st.cursorHidden = false;
      this.st.cursorStyle = null;
      this.st.charsets = ['B', 'B', 'B', 'B'];
      return false;
    });
    // RIS: everything, but what xterm.js 6 keeps through it: the title, DECSET 12 (an option to it) and a hidden cursor.
    p.registerEscHandler({ final: 'c' }, () => {
      this.st = { ...freshState(this.st.title), cursorBlink: this.st.cursorBlink, cursorHidden: this.st.cursorHidden };
      this.stream.reset(); // the spec: a full reset removes every record
      return false;
    });
    // In-band status (stream-status.ts). xterm itself does nothing with either; false leaves them to any other handler.
    p.registerOscHandler(9, (data) => {
      this.stream.osc9(data);
      return false;
    });
    p.registerOscHandler(7501, (data) => {
      this.stream.osc7501(data);
      return false;
    });
    for (const [i, slot] of CHARSET_SLOTS.entries())
      for (const final of CHARSET_FINALS)
        p.registerEscHandler({ intermediates: slot, final }, () => {
          this.st.charsets[i] = final;
          return false;
        });
    // kitty keyboard protocol: push, pop, set (CSI > f u, CSI < n u, CSI = f ; mode u), per screen.
    p.registerCsiHandler({ prefix: '>', final: 'u' }, (params) => {
      const stack = this.st[this.screen].keyboardFlags;
      stack.push(nums(params)[0] ?? 0);
      if (stack.length > KEYBOARD_STACK_MAX) stack.shift();
      return false;
    });
    p.registerCsiHandler({ prefix: '<', final: 'u' }, (params) => {
      const stack = this.st[this.screen].keyboardFlags;
      stack.splice(Math.max(stack.length - (nums(params)[0] || 1), 0));
      return false;
    });
    p.registerCsiHandler({ prefix: '=', final: 'u' }, (params) => {
      const stack = this.st[this.screen].keyboardFlags;
      const [flags = 0, mode = 1] = nums(params);
      const current = stack.at(-1) ?? 0;
      const next = mode === 2 ? current | flags : mode === 3 ? current & ~flags : flags;
      if (stack.length) stack[stack.length - 1] = next;
      else if (next) stack.push(next); // flags 0 on an empty stack is where it already is
      return false;
    });
    // XTMODKEYS: CSI > 4 ; n m sets modifyOtherKeys, CSI > 4 m and CSI > 4 n put it back.
    p.registerCsiHandler({ prefix: '>', final: 'm' }, (params) => {
      const [resource = 0, value] = nums(params);
      if (resource === 4 || params.length <= 1) this.st.modifyOtherKeys = resource === 4 && value ? value : null;
      return false;
    });
    p.registerCsiHandler({ prefix: '>', final: 'n' }, (params) => {
      const resource = nums(params)[0] ?? 0;
      if (resource === 4 || resource === 0) this.st.modifyOtherKeys = null;
      return false;
    });
  }

  /**
   * OSC 10 / 11 / 12 / 4 with `?`: xterm.js leaves the answer to its renderer, so a headless one stays silent. Answered
   * as the browser's xterm.js does (`_setOrReportSpecialColor`, `setOrReportIndexedColor`): OSC 10 ; ? ; ? asks for 10
   * and 11, OSC 4 takes index ; ? pairs. Each handler returns false: xterm still handles a colour being set.
   */
  private answerColors(): void {
    const p = this.terminal.parser;
    SPECIAL_COLORS.forEach((first, offset) =>
      p.registerOscHandler(Number(first), (data) => {
        const a = this.answering ? this.answers : null;
        data.split(';').forEach((spec, i) => {
          const slot = SPECIAL_COLORS[offset + i];
          if (a && slot && spec === '?') a.send(a.colors.reply(slot));
        });
        return false;
      }),
    );
    p.registerOscHandler(4, (data) => {
      const a = this.answering ? this.answers : null;
      const slots = data.split(';');
      for (let i = 0; a && i + 1 < slots.length; i += 2) {
        const index = /^\d+$/.test(slots[i]) ? Number(slots[i]) : -1;
        if (index >= 0 && index <= 255 && slots[i + 1] === '?') a.send(a.colors.reply(`4;${index}`));
      }
      return false;
    });
  }

  private saveCursor(screen: Screen): boolean {
    const buf = this.terminal.buffer.active;
    this.st[screen].savedCursor = { x: buf.cursorX, line: buf.baseY + buf.cursorY };
    return false;
  }

  private decset(modes: number[], on: boolean): boolean {
    const s = this.st;
    // A sequence may switch screens part-way (CSI ? 1049 ; 1000 h): follow it.
    let screen = this.screen;
    for (const mode of modes) {
      if (mode === 12) s.cursorBlink = on;
      else if (mode === 25) s.cursorHidden = !on;
      else if (mode === 1007) s.alternateScroll = on;
      else if (mode === 2031) s.colorSchemeUpdates = on;
      else if (MOUSE_ENCODINGS.has(mode)) {
        s.mouseEncoding = [...s.mouseEncoding.filter((e) => e.mode !== mode), { mode, on }];
        // Only resets left: every terminal is back at its default encoding.
        if (s.mouseEncoding.every((e) => !e.on)) s.mouseEncoding = [];
      } else if (mode === 1048 && on) this.saveCursor(screen);
      else if (ALT_SCREEN.has(mode)) {
        // 1049 saves the normal screen's cursor on the way in (the snapshot's own 1049h does that again) and puts
        // it back on the way out: what ESC 7 saved before is gone, and the one restored is where the cursor is.
        if (on) screen = 'alternate';
        else if (screen === 'alternate') {
          // Leaving it clears the alternate buffer (its region with it); its saved cursor stays, as in xterm.js.
          s.alternate.scrollRegion = null;
          s.alternate.keyboardFlags = [];
          if (mode === 1049) s.normal.savedCursor = null;
          screen = 'normal';
        }
      }
    }
    return false;
  }
}
