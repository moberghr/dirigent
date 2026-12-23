import { Terminal, type ILink, type ILinkProvider } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { VIEW_SCROLLBACK } from '../../../../../core/pty/scrollback.js';
import type { WindowsPty } from '../../../../../core/pty/terminal-size.js';
import { WEBGL_RELEASE_MS, WebglRenderer } from '../../../state/webgl-renderer.js';
import { createAtlasHeal, pageAtlas } from '../../../state/atlas-heal.js';
import { pageWebglRefusal } from '../../../state/webgl-gate.js';
import { onFontsSettled } from '../../../state/font-settle.js';
import { selectionText, terminalCopy } from '../../../state/terminal-copy.js';
import { clipboardHtml, writeRich } from '../../../state/rich-copy.js';
import { osc52Text } from '../../../state/agent-copy.js';
import { pickLinks, platformOf, readRow, rowLinkCandidates, toXtermRange } from '../../../state/terminal-links.js';
import { RepaintScroll } from '../../../state/repaint-scroll.js';
import { followAgentCopy } from './agent-copy-events.js';
import { lineKey, openLink, type Disposable, type EngineLinks, type EngineOptions, type TerminalEngine } from './terminal-engine.js';
import '@xterm/xterm/css/xterm.css';

/** xterm's links for the paths on a row (terminal-links.ts): only those the server says exist. A plain left click opens. */
function pathLinkProvider(term: Terminal, links: EngineLinks): ILinkProvider {
  const row = (y: number) => readRow(term.buffer.active.getLine(y));
  return {
    provideLinks(lineNumber, callback) {
      // xterm waits for the callback before it asks about another row: every way out of here calls it.
      try {
        // xterm numbers buffer lines from 1, getLine from 0.
        const candidates = rowLinkCandidates(row, lineNumber - 1, term.cols);
        if (candidates.length === 0) {
          callback(undefined);
          return;
        }
        void links.lookup(candidates.map((c) => c.raw)).then(
          (results) => {
            const found = pickLinks(candidates, results).map((link): ILink => ({
              range: toXtermRange(link.range),
              text: link.raw,
              activate: (e) => {
                if (e.button === 0) links.activate(link);
              },
              hover: () => links.hover(link),
              leave: () => links.hover(null),
            }));
            callback(found.length > 0 ? found : undefined);
          },
          () => callback(undefined),
        );
      } catch {
        callback(undefined);
      }
    },
  };
}

/** xterm.js: the Terminal tab's default engine, with its WebGL renderer, its fonts, copy and links. */
export function createXtermEngine({ host, active, style, label, refit, event, links }: EngineOptions): TerminalEngine {
  const term = new Terminal({
    cursorBlink: true,
    fontSize: style.fontSize,
    fontFamily: style.fontFamily,
    lineHeight: style.lineHeight,
    // A copy: xterm keeps the object it is given.
    theme: { ...style.theme },
    convertEol: false,
    // Kept while connected; a reattach brings back the PTY host's REPLAY_SCROLLBACK (core/pty/scrollback.ts).
    scrollback: VIEW_SCROLLBACK,
    // Required by the unicode11 addon (proposed API in xterm 6).
    allowProposedApi: true,
    // Block and box glyphs drawn to the cell by xterm, not taken from the font: Claude Code's logo and its boxes stay
    // whole (with the font's glyphs they show gaps between cells). A glyph wider than its one cell (Ⅻ) is narrowed
    // to it rather than drawn over the next. minimumContrastRatio stays 1: the agent's colours as it sent them.
    // Measured: terminal-rendering.md, "Fonts and the renderer".
    customGlyphs: true,
    rescaleOverlappingGlyphs: true,
    // Links Claude prints as terminal hyperlinks (OSC 8). xterm's default
    // asks "could be dangerous?" and then opens a BLANK window it navigates
    // afterwards — the desktop app only sees about:blank and opens nothing.
    // Open the real address instead, web links only; hovering shows where
    // it goes (the text of such a link can differ from its target).
    // A `file://` target goes as a path printed in the terminal does, on a left click only: xterm activates a link on
    // any button's release, a right-click's too.
    linkHandler: {
      activate: (e, uri) => {
        if (!/^file:\/\//i.test(uri)) openLink(uri);
        else if (e.button === 0) links.openFile(uri);
      },
      hover: (_e, uri) => {
        host.title = uri;
      },
      leave: () => {
        host.title = '';
      },
    },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  // Claude's UI is full of emoji / box-drawing / spinner glyphs; xterm's
  // default Unicode 6 width table mis-measures many of them, shifting
  // the rest of the line. Unicode 11 widths match real terminals.
  const unicode = new Unicode11Addon();
  term.loadAddon(unicode);
  term.unicode.activeVersion = '11';
  term.loadAddon(new WebLinksAddon((_e, uri) => openLink(uri)));
  term.open(host);
  // The class both engines' elements carry (ghostty-engine.ts): what the page and the e2e specs find a terminal by.
  term.element?.classList.add('wd-terminal');
  // A view scrolled up stays on what you were reading when the agent reprints its transcript (repaint-scroll.ts).
  const repaint = new RepaintScroll(term);
  const pathLinks = term.registerLinkProvider(pathLinkProvider(term, links));
  // GPU renderer: the DOM renderer is what makes a busy Claude feel sluggish (every spinner frame re-lays out spans).
  // Loaded after open(), unless this is a software rasterizer (webgl-gate.ts). A lost context is tried again after a
  // pause; hidden in the deck the terminal lets its context go and gets a new one when shown (webgl-renderer.ts).
  const webgl = new WebglRenderer<WebglAddon>(
    {
      create: () => new WebglAddon(),
      load: (addon) => term.loadAddon(addon),
      canvases: () => term.element?.querySelectorAll('canvas') ?? [],
      label,
      // The two renderers measure a cell differently: refit after a swap, or the grid is a column off until the next resize.
      refit,
      event,
    },
    active,
    pageWebglRefusal(),
  );
  // The glyph atlas drawn again where it goes stale (atlas-heal.ts): back from hidden or asleep, after a reconnect.
  // The atlas is the page's: this terminal's clear is every terminal's (pageAtlas), or the others keep glyph places
  // that now hold other glyphs (reported after a PTY host restart: the shown terminal in pieces of wrong glyphs).
  const leaveAtlas = pageAtlas.join(() => {
    term.clearTextureAtlas();
    term.refresh(0, term.rows - 1);
  });
  const heal = createAtlasHeal({ clear: () => pageAtlas.clearAll() });
  // A GPU reset while the page stays visible (Chromium blanks the atlas's canvases, then restores the context).
  // Captured here: the event, fired on xterm's canvas, doesn't bubble. The clear waits for xterm to rebuild.
  const onGpuRestored = () => pageAtlas.clearAll();
  term.element?.addEventListener('webglcontextrestored', onGpuRestored, true);
  const onVisibility = () => (document.visibilityState === 'hidden' ? heal.pageHidden() : heal.pageVisible());
  document.addEventListener('visibilitychange', onVisibility);
  // When this terminal was last hidden in the deck (null: shown).
  let deckHiddenAt: number | null = null;
  // Its first screen is drawn on a fresh atlas; each one after (a reconnect) asks for the atlas drawn again.
  let screens = 0;
  // A web font of the stack that arrives after open(): the cell measured again (xterm does only when the option
  // changes, so through a generic family and back), the atlas redrawn, the grid fitted — shown only (font-settle.ts).
  const stopFonts = onFontsSettled(
    document.fonts,
    () => term.options.fontFamily ?? '',
    () => {
      const family = term.options.fontFamily;
      term.options.fontFamily = 'monospace';
      term.options.fontFamily = family;
      // The page's atlas, every terminal's (pageAtlas): one terminal's own clear leaves the others' glyphs wrong.
      pageAtlas.clearAll();
      refit();
    },
  );

  // What a key sends that xterm itself doesn't (Shift+Enter): to the same listeners as its onData.
  const listeners = new Set<(data: string) => void>();
  const send = (data: string) => {
    for (const l of listeners) l(data);
  };

  // Keys a real terminal handles that xterm-in-a-browser doesn't:
  //  - Shift+Enter → newline in Claude's prompt (ESC CR, what Claude
  //    Code's /terminal-setup binds) instead of submitting.
  //  - Ctrl+C with a selection → copy, like Windows Terminal; without a
  //    selection it stays an interrupt.
  //  - Cmd+Backspace / Cmd+← / Cmd+→ → delete the line you are typing, go to its start / end (`lineKey`).
  // Every copy is put back together first (terminal-copy.ts): Claude Code's
  // wrapping, indent and padding taken out.
  // A table, bold or italic in it goes as HTML too, so Teams or Outlook paste it formatted (rich-copy.ts).
  const selected = () => terminalCopy(selectionText(term), term.cols, term.getSelectionPosition()?.start.x ?? 0);
  const onMac = platformOf(navigator.userAgent) === 'mac';
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      send('\x1b\r');
      return false;
    }
    const line = lineKey(e, onMac);
    if (line) {
      e.preventDefault();
      send(line);
      return false;
    }
    if (e.key === 'c' && e.ctrlKey && !e.shiftKey && term.hasSelection()) {
      void writeRich(selected()).catch(() => {});
      term.clearSelection();
      return false;
    }
    // Paste: xterm turns Ctrl+V into ^V and swallows the key, so the browser
    // never pasted. Leave these to the browser; its paste event reaches
    // xterm, which sends the text (bracketed when Claude asked for it).
    if ((e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'v') || (e.shiftKey && e.key === 'Insert')) return false;
    return true;
  });
  // What the agent copied when you dragged over it: kept right after your mouse-up, for your Cmd+C to copy again with its
  // HTML (agent-copy.ts).
  const agents = term.element && term.textarea ? followAgentCopy(term.element, term.textarea) : null;
  const osc52 = term.parser.registerOscHandler(52, (data) => {
    const text = osc52Text(data);
    if (text) agents?.copy.received(text, Date.now());
    return true;
  });
  // The browser's own copy (Cmd+C, Ctrl+Shift+C, the menu's Copy, the desktop app's): the same text.
  const onCopy = (ev: ClipboardEvent) => {
    if (!ev.clipboardData) return;
    const kept = term.hasSelection() ? null : (agents?.copy.current(Date.now()) ?? null);
    if (!term.hasSelection() && kept === null) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    const { text, html } = kept === null ? selected() : terminalCopy(kept, term.cols);
    ev.clipboardData.setData('text/plain', text);
    if (html) ev.clipboardData.setData('text/html', clipboardHtml(html));
  };
  const element = term.element;
  element?.addEventListener('copy', onCopy, true);

  return {
    kind: 'xterm',
    get cols() {
      return term.cols;
    },
    get rows() {
      return term.rows;
    },
    get textarea() {
      return term.textarea;
    },
    write: (data, done) => term.write(data, done),
    writeOutput: (data, done) =>
      term.write(data, () => {
        done();
        repaint.written();
      }),
    resize: (cols, rows) => term.resize(cols, rows),
    // The line at the top of the view stays there when you had scrolled up (a marker follows it through the reflow),
    // and the view stays at the bottom when it was there.
    resizeKeepingView(cols, rows) {
      const buf = term.buffer.active;
      const atBottom = buf.viewportY >= buf.baseY;
      const marker = atBottom ? undefined : term.registerMarker(buf.viewportY - (buf.baseY + buf.cursorY));
      term.resize(cols, rows);
      if (atBottom) term.scrollToBottom();
      else if (marker && !marker.isDisposed && marker.line >= 0) term.scrollToLine(marker.line);
      marker?.dispose();
    },
    proposeDimensions: () => fit.proposeDimensions(),
    restyle(s) {
      term.options.theme = { ...s.theme };
      term.options.fontFamily = s.fontFamily;
      term.options.fontSize = s.fontSize;
      term.options.lineHeight = s.lineHeight;
    },
    // Through xterm's own input, as a paste goes: it scrolls to the bottom and comes out of its onData.
    input: (data) => term.input(data),
    get bracketedPaste() {
      return term.modes.bracketedPasteMode;
    },
    screenSent() {
      if (screens++ > 0) heal.redrawn();
    },
    focus: () => term.focus(),
    scrollToBottom: () => term.scrollToBottom(),
    // ConPTY reflows lines itself on a resize: xterm.js must not reflow them again (VS Code sets the same; terminal-size.ts).
    setWindowsPty(info: WindowsPty) {
      term.options.windowsPty = info;
    },
    onData(listener): Disposable {
      const sub = term.onData(listener);
      listeners.add(listener);
      return {
        dispose() {
          sub.dispose();
          listeners.delete(listener);
        },
      };
    },
    onRender: (listener) => term.onRender(() => listener()),
    // WebGL back before the fit, so the grid is measured with the renderer that draws it.
    shown() {
      webgl.shown();
      // Hidden long enough to have let its context go: its new one reads the shared atlas — drawn again (atlas-heal.ts).
      // A quick flip between sessions clears nothing.
      if (deckHiddenAt !== null && Date.now() - deckHiddenAt >= WEBGL_RELEASE_MS) heal.redrawn();
      deckHiddenAt = null;
    },
    hidden() {
      deckHiddenAt ??= Date.now();
      webgl.hidden();
    },
    dispose() {
      element?.removeEventListener('copy', onCopy, true);
      agents?.dispose();
      osc52.dispose();
      pathLinks.dispose();
      stopFonts();
      repaint.dispose();
      // Before the terminal goes: its context lost, not left to the garbage collector (webgl-renderer.ts).
      webgl.dispose();
      heal.dispose();
      leaveAtlas();
      element?.removeEventListener('webglcontextrestored', onGpuRestored, true);
      document.removeEventListener('visibilitychange', onVisibility);
      term.dispose();
    },
  };
}
