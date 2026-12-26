import { fetchSettings } from '../../../api/panes.js';
import type { WindowsPty } from '../../../../../core/pty/terminal-size.js';
import type { TerminalStyle } from '../../../../../core/settings/terminal-style.js';
import type { TerminalPathWire } from '../../../../../core/api-types.js';
import type { PickedLink } from '../../../state/terminal-links.js';

/**
 * What PtyView needs from the terminal that draws a session (terminal-rendering.md, "The Terminal tab's engines"):
 * xterm.js (xterm-engine.ts, the default) or libghostty-vt drawn on a canvas (ghostty-engine.ts, loaded only when
 * picked). PtyView keeps the socket, the frames and their acks, the replay gate, reconnects, latency, the perf log and
 * when to fit; an engine parses, draws, measures, and turns the keyboard into what the PTY is sent.
 */

export interface Disposable {
  dispose(): void;
}

/** Which renderer draws (the corner badge): xterm.js's WebGL or DOM one, or libghostty-vt's canvas. */
export type RendererLabel = 'webgl' | 'retrying' | 'dom' | 'ghostty';

/** The links an engine shows besides web addresses: what PtyView does with them. */
export interface EngineLinks {
  /** What each path-looking text of the screen is (terminal-links.ts): only those that exist are links. */
  lookup(raws: string[]): Promise<Map<string, TerminalPathWire>>;
  /** A plain left click on a path. */
  activate(link: PickedLink): void;
  /** The path under the pointer now, null once it leaves. */
  hover(link: PickedLink | null): void;
  /** A left click on a terminal hyperlink (OSC 8) whose target is a `file://` address. */
  openFile(uri: string): void;
}

/** Cmd+ these keys, as macOS terminals send them (iTerm2's natural text editing, Ghostty): delete the line you are typing
 *  (^U), go to its start (^A) or end (^E). On a Mac only: elsewhere `metaKey` is the Windows / Super key, which means
 *  nothing of the kind there. */
const LINE_KEYS: ReadonlyMap<string, string> = new Map([
  ['Backspace', '\x15'],
  ['ArrowLeft', '\x01'],
  ['ArrowRight', '\x05'],
]);
export function lineKey(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>, mac: boolean): string | undefined {
  return mac && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey ? LINE_KEYS.get(e.key) : undefined;
}

export interface EngineOptions {
  /** The element it draws in. */
  host: HTMLElement;
  /** Shown when made (kept in the deck hidden, it holds back what it can). */
  active: boolean;
  /** Its colours, font, size and line height (Settings → Theme: core/settings/terminal-style.ts). */
  style: TerminalStyle;
  /** Which renderer draws, now and whenever it changes. */
  label(renderer: RendererLabel): void;
  /** What a cell measures changed (a font arrived, the renderer changed): fit again. */
  refit(): void;
  /** A WebGL context lost (and what happens next), or got back: for the debug log. */
  event(what: 'webgl-lost' | 'webgl-restored', detail: string): void;
  links: EngineLinks;
}

export interface TerminalEngine {
  readonly kind: EngineKind;
  readonly cols: number;
  readonly rows: number;
  /** Where the keyboard goes: PtyView listens to it for focus and pastes. */
  readonly textarea: HTMLTextAreaElement | undefined;
  /** `data` parsed and drawn, in order with every other write; `done` once it has been parsed. */
  write(data: string | Uint8Array, done?: () => void): void;
  /** The PTY's output (not a screen): the same, and a view scrolled up stays on what you were reading. */
  writeOutput(data: Uint8Array, done: () => void): void;
  resize(cols: number, rows: number): void;
  /** Resized with the view kept: scrolled up, on the line it showed; at the bottom, at the bottom. */
  resizeKeepingView(cols: number, rows: number): void;
  /** The grid its element holds at its font (FitAddon's measure), or undefined when it can't be told. */
  proposeDimensions(): { cols: number; rows: number } | undefined;
  /** Another style, on the terminal as it is: the grid is fitted by the caller. */
  restyle(style: TerminalStyle): void;
  /** `data` as if typed (the dictation box's text): it comes out of `onData`. */
  input(data: string): void;
  /** The program asked for pastes to be marked (mode 2004). */
  readonly bracketedPaste: boolean;
  /** The host is about to send a screen: each one after the first (a reconnect) may find what the renderer keeps gone stale. */
  screenSent(): void;
  focus(): void;
  scrollToBottom(): void;
  /** The PTY host's terminals are ConPTY's (a host on Windows says so). */
  setWindowsPty(info: WindowsPty): void;
  /** What the keyboard (or a paste) sends the PTY. */
  onData(listener: (data: string) => void): Disposable;
  /** A frame was drawn. */
  onRender(listener: () => void): Disposable;
  /** Shown again in the deck / hidden in it. */
  shown(): void;
  hidden(): void;
  dispose(): void;
}

/** Open a link from the terminal: web addresses only, in a new tab (the
 *  desktop app hands those to the default browser). Both engines' links. */
export function openLink(uri: string): void {
  if (!/^https?:\/\//i.test(uri)) return;
  window.open(uri, '_blank', 'noopener');
}

export type EngineKind = 'xterm' | 'ghostty';

const isKind = (v: unknown): v is EngineKind => v === 'xterm' || v === 'ghostty';
/** `?terminalEngine=` kept for this browser: a try of the other engine outlives a reload. */
const OVERRIDE_KEY = 'work.terminalEngine';
/** The setting (config `terminalEngine`) as last read: the first terminal of the next page load knows it at once. */
const SETTING_KEY = 'work.terminalEngine.setting';

function stored(key: string): EngineKind | null {
  try {
    const v = localStorage.getItem(key);
    return isKind(v) ? v : null;
  } catch {
    return null;
  }
}

function store(key: string, v: EngineKind | null): void {
  try {
    if (v) localStorage.setItem(key, v);
    else localStorage.removeItem(key);
  } catch {
    /* storage blocked: the choice lasts this page only */
  }
}

let setting: EngineKind | null = null;
let settingRead: Promise<void> | null = null;

/**
 * Reads the `terminalEngine` setting (the one the PTY host uses) once per page, in the background: the terminals made
 * after it arrives use it, and it is remembered for the next page load.
 */
export function readEngineSetting(load: () => Promise<{ values: Record<string, unknown> }> = fetchSettings): Promise<void> {
  settingRead ??= load().then(
    (s) => {
      const v = s.values.terminalEngine;
      setting = isKind(v) ? v : 'xterm';
      store(SETTING_KEY, setting);
    },
    () => {
      /* no setting to be had (an older server, offline): the last known one, else xterm.js */
    },
  );
  return settingRead;
}

/**
 * The engine a terminal made now uses: `?terminalEngine=ghostty|xterm` on the page's address (remembered in this
 * browser; `?terminalEngine=` alone forgets it), else the one remembered, else the setting, else xterm.js.
 */
export function engineChoice(search = typeof location === 'undefined' ? '' : location.search): EngineKind {
  const params = new URLSearchParams(search);
  if (params.has('terminalEngine')) {
    const asked = params.get('terminalEngine');
    store(OVERRIDE_KEY, isKind(asked) ? asked : null);
  }
  return stored(OVERRIDE_KEY) ?? setting ?? stored(SETTING_KEY) ?? 'xterm';
}

/** The longest a browser's first terminal waits for the setting. */
export const SETTING_WAIT_MS = 1000;

/**
 * What a terminal made now must wait for before `engineChoice` is the user's: null when this browser knows (an
 * override, or the setting read now or on an earlier page), else the setting's first read, for at most SETTING_WAIT_MS.
 */
export function engineSettled(): Promise<void> | null {
  engineChoice(); // an override on the page's address is kept first
  if (stored(OVERRIDE_KEY) ?? setting ?? stored(SETTING_KEY)) return null;
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, SETTING_WAIT_MS);
    void readEngineSetting().then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** For tests: forget the setting read. */
export function resetEngineSetting(): void {
  setting = null;
  settingRead = null;
}

/** The libghostty-vt engine, its code and the module loaded on first use (a chunk of their own: nobody on xterm.js pays for them). */
export async function loadGhosttyEngine(options: EngineOptions): Promise<TerminalEngine> {
  const { createGhosttyEngine } = await import('./ghostty-engine.js');
  return createGhosttyEngine(options);
}
