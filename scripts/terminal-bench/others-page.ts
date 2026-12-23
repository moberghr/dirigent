/**
 * The page of others.ts: one terminal, alone, fed what the host benchmark feeds. Which one is `?terminal=`; each is a
 * chunk of its own, so what the page downloads is that terminal and nothing of the others. ghostty-web, restty and
 * wterm are not dependencies of this repo: others.ts builds this page against the folder they were installed in.
 */
import { DEFAULT_TERMINAL_STYLE } from '../../src/core/settings/terminal-style.js';
import { VIEW_SCROLLBACK } from '../../src/core/pty/scrollback.js';
import type { EngineOptions, TerminalEngine } from '../../src/web/src/components/Terminal/engine/terminal-engine.js';
import { chunked, corpus, type CorpusName } from './corpora.js';

const COLS = 160;
const ROWS = 48;
const FONT = 'Menlo, monospace';
const SIZE = 13;
const style = { ...DEFAULT_TERMINAL_STYLE, fontFamily: FONT, fontSize: SIZE };

interface Terminal {
  /** Resolves once `data` is parsed. */
  write(data: string): Promise<void> | void;
  /** How it draws, as it says itself. */
  renderer(): string;
}

const host = document.getElementById('terminal')!;
const theme = { background: style.theme.background, foreground: style.theme.foreground };

/** The Terminal tab's own two engines, as PtyView makes them. */
async function ours(make: (o: EngineOptions) => TerminalEngine | Promise<TerminalEngine>): Promise<Terminal> {
  let label = '';
  const engine = await make({
    host,
    active: true,
    style,
    label: (l) => (label = l),
    refit: () => {},
    event: () => {},
    links: { lookup: async () => new Map(), activate: () => {}, hover: () => {}, openFile: () => {} },
  });
  engine.resize(COLS, ROWS);
  const bytes = new TextEncoder();
  return { write: (data) => new Promise((r) => engine.writeOutput(bytes.encode(data), r)), renderer: () => label };
}

async function wterm(core: 'its own' | 'ghostty', renderer: 'dom' | 'webgl'): Promise<Terminal> {
  const { WTerm } = await import('@wterm/dom');
  await import('@wterm/dom/css');
  host.style.setProperty('--term-font-family', FONT);
  host.style.setProperty('--term-font-size', `${SIZE}px`);
  let ghostty;
  if (core === 'ghostty') {
    const [{ GhosttyCore }, wasm] = await Promise.all([import('@wterm/ghostty'), import('@wterm/ghostty/ghostty-vt.wasm?url')]);
    ghostty = await GhosttyCore.load({ wasmPath: wasm.default, scrollbackLines: VIEW_SCROLLBACK });
  }
  const term = new WTerm(host, { cols: COLS, rows: ROWS, autoResize: false, renderer, core: ghostty, scrollbackLines: VIEW_SCROLLBACK });
  await term.init();
  return { write: (data) => term.write(data), renderer: () => `${core} core, ${renderer}` };
}

const TERMINALS: Record<string, () => Promise<Terminal>> = {
  xterm: async () => ours((await import('../../src/web/src/components/Terminal/engine/xterm-engine.js')).createXtermEngine),
  ghostty: async () => ours((await import('../../src/web/src/components/Terminal/engine/ghostty-engine.js')).createGhosttyEngine),
  'ghostty-web': async () => {
    const { init, Terminal } = await import('ghostty-web');
    await init();
    const term = new Terminal({ cols: COLS, rows: ROWS, fontFamily: FONT, fontSize: SIZE, scrollback: VIEW_SCROLLBACK, theme });
    term.open(host);
    return { write: (data) => term.write(data), renderer: () => '2D canvas' };
  },
  restty: async () => {
    const { Terminal } = await import('restty/xterm');
    // A font of this machine's: by default it fetches some from a CDN, which a benchmark should neither time nor do.
    const fonts = [{ url: '/font.ttf', name: 'bench' }];
    const term = new Terminal({
      cols: COLS,
      rows: ROWS,
      terminal: { fonts, fontSize: SIZE, autoResize: false, showResizeOverlay: false },
    });
    term.open(host);
    // Its size takes only once it has read its font, and nothing says when that is.
    for (let i = 0; i < 100 && (host.querySelector('canvas')?.width ?? 0) < 100; i++) {
      await new Promise((r) => setTimeout(r, 50));
      term.resize(COLS, ROWS);
    }
    return { write: (data) => term.write(data), renderer: () => String(term.restty?.activePane()?.getBackend()) };
  },
  wterm: () => wterm('its own', 'dom'),
  'wterm-ghostty-webgl': () => wterm('ghostty', 'webgl'),
};

const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
/** The event loop's turn, without a timer's 4 ms: output reaches a page as separate socket messages. */
const turn = () =>
  new Promise<void>((r) => {
    const c = new MessageChannel();
    c.port1.onmessage = () => (c.port1.close(), r());
    c.port2.postMessage(0);
  });

async function start() {
  const name = new URLSearchParams(location.search).get('terminal') ?? 'xterm';
  const t0 = performance.now();
  const term = await TERMINALS[name]!();
  await term.write('ready\r\n');
  await frame();
  await frame();
  const readyMs = performance.now() - t0;
  return {
    readyMs,
    renderer: () => term.renderer(),
    /** Each canvas's own pixels, to see that all of them draw the same screen at the same sharpness. */
    pixels: () => [...host.querySelectorAll('canvas')].map((c) => `${c.width}×${c.height}`),
    /** `bytes` of a corpus as fast as it takes them, 32 KiB at a time: until all of it is parsed, and until it is drawn. */
    async flood(input: CorpusName, bytes: number) {
      const chunks = chunked(corpus(input, bytes, COLS, ROWS), 32 * 1024);
      await frame();
      const from = performance.now();
      for (const c of chunks) {
        await term.write(c);
        await turn();
      }
      const parsed = performance.now() - from;
      await frame();
      await frame();
      return { parsedMs: parsed, drawnMs: performance.now() - from };
    },
    /** An agent repainting its status area every 16 ms for `ms`. */
    async paced(ms: number) {
      const all = corpus('agent-redraw', 1_500_000, COLS, ROWS).split(/(?<=\x1b\[\?2026l)/);
      const gaps: number[] = [];
      let last = 0;
      let on = true;
      const watch = (t: number) => {
        if (last) gaps.push(t - last);
        last = t;
        if (on) requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
      const from = performance.now();
      let i = 0;
      while (performance.now() - from < ms) {
        void term.write(all[i++ % all.length]!);
        await new Promise((r) => setTimeout(r, Math.max(0, from + i * 16 - performance.now())));
      }
      on = false;
      await frame();
      return { frames: gaps.length, late: gaps.filter((g) => g > 33).length, worstMs: Math.max(...gaps), repaints: i };
    },
    /** The alternate screen left, the screen cleared: what the next input starts from. */
    async clear() {
      await term.write('\x1b[?1049l\x1b[r\x1b[0m\x1b[2J\x1b[H');
      await frame();
    },
  };
}

export type OthersPage = Awaited<ReturnType<typeof start>>;
(window as unknown as { __others: Promise<OthersPage> }).__others = start();
