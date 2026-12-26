// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WASM_NAME } from '../../src/core/pty/ghostty/wasm-core.js';
import { DEFAULT_TERMINAL_STYLE } from '../../src/core/settings/terminal-style.js';
import { createGhosttyEngine } from '../../src/web/src/components/Terminal/engine/ghostty-engine.js';
import type { EngineOptions, TerminalEngine } from '../../src/web/src/components/Terminal/engine/terminal-engine.js';

/**
 * The Terminal tab's ghostty engine on the real module, with a canvas that draws nothing (jsdom has none) and made-up
 * browser events: what a key, a paste, a click or a change of screen does. Real keyboards, input methods and the menu
 * itself are not covered here.
 */

const CW = 8;
let engine: TerminalEngine;
let host: HTMLElement;
let sent: string[];
let fonts: string[];
let copied: string[];
let refits: number;
const NOT_SUPPORTED = { value: undefined, configurable: true };

/** A 2D context that measures and forgets. */
function fakeContext(): unknown {
  const state: Record<string, unknown> = {};
  return new Proxy(state, {
    get: (_t, key) => {
      if (key === 'measureText') return (s: string) => ({ width: s.length * CW, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 });
      return key in state ? state[key as string] : () => {};
    },
    set: (_t, key, value) => {
      state[key as string] = value;
      if (key === 'font') fonts.push(value as string);
      return true;
    },
  });
}

/** matchMedia as a browser has it for the scale: each query's listeners, called by `changeScale`. */
let queries: { media: string; listeners: Set<() => void> }[];
const changeScale = (to: number) => {
  const before = queries.filter((q) => q.listeners.size && !q.media.includes(`${to}dppx`));
  vi.stubGlobal('devicePixelRatio', to);
  for (const q of before) for (const l of [...q.listeners]) l();
};

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
const key = (k: string, init: KeyboardEventInit = {}, type = 'keydown') => {
  const e = new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true, ...init });
  engine.textarea!.dispatchEvent(e);
  return e;
};
const mouse = (type: string, init: MouseEventInit = {}) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  host.querySelector('.wd-ghostty')!.dispatchEvent(e);
  return e;
};
/** Drags over the first `cells` cells of the first row. */
const select = (cells: number) => {
  mouse('pointerdown', { button: 0, clientX: 1, clientY: 4 });
  mouse('pointermove', { button: 0, buttons: 1, clientX: cells * CW - 1, clientY: 4 });
  mouse('pointerup', { button: 0, clientX: cells * CW - 1, clientY: 4 });
};
const paste = (text: string) => {
  const e = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'clipboardData', { value: { getData: () => text } });
  engine.textarea!.dispatchEvent(e);
};
const composition = (type: string, data: string) => engine.textarea!.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));

beforeEach(async () => {
  sent = [];
  fonts = [];
  copied = [];
  queries = [];
  refits = 0;
  const wasm = fs.readFileSync(path.join(process.cwd(), 'vendor/libghostty-vt', WASM_NAME));
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(wasm)));
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('matchMedia', (media: string) => {
    const listeners = new Set<() => void>();
    queries.push({ media, listeners });
    return {
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    };
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(fakeContext as never);
  Object.assign(HTMLElement.prototype, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: (t: string) => (copied.push(t), Promise.resolve()) },
  });
  host = document.createElement('div');
  document.body.append(host);
  const options: EngineOptions = {
    host,
    active: true,
    style: DEFAULT_TERMINAL_STYLE,
    label: () => {},
    refit: () => void refits++,
    event: () => {},
    links: { lookup: () => Promise.resolve(new Map()), activate: () => {}, hover: () => {}, openFile: () => {} },
  };
  engine = await createGhosttyEngine(options);
  engine.onData((d) => sent.push(d));
  engine.textarea!.focus();
  engine.write('hello world\r\nsecond');
  await frame();
  sent.length = 0;
});

afterEach(() => {
  engine.dispose();
  host.remove();
  Object.defineProperty(navigator, 'clipboard', NOT_SUPPORTED);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('keys', () => {
  it('AltGr’s character is sent as it is; Ctrl+Alt+letter without it is still Alt and Ctrl', () => {
    key('@', { code: 'KeyV', ctrlKey: true, altKey: true, modifierAltGraph: true });
    expect(sent).toEqual(['@']);
    sent.length = 0;
    key('a', { code: 'KeyA', ctrlKey: true, altKey: true });
    expect(sent).toEqual(['\x1b\x01']);
  });

  it.each([
    ['Ctrl+C', 'c', { code: 'KeyC', ctrlKey: true }],
    ['Ctrl+Shift+C', 'C', { code: 'KeyC', ctrlKey: true, shiftKey: true }],
    ['Ctrl+Insert', 'Insert', { code: 'Insert', ctrlKey: true }],
  ])('%s copies the selection and sends nothing', async (_name, k, init) => {
    select(5);
    const e = key(k, init);
    expect(e.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(copied).toEqual(['hello']));
    expect(sent).toEqual([]);
  });

  it('Ctrl+C with nothing selected is an interrupt', () => {
    key('c', { code: 'KeyC', ctrlKey: true });
    expect(sent).toEqual(['\x03']);
  });

  it.each(['0', '1', '9', '+', '=', '-'])('Ctrl+%s is left to the browser', (k) => {
    const e = key(k, { code: 'Digit1', ctrlKey: true });
    key(k, { code: 'Digit1', ctrlKey: true }, 'keyup');
    expect(e.defaultPrevented).toBe(false);
    expect(sent).toEqual([]);
  });

  it('a dead key is left to the browser to compose, pressed and released, also for a program with kitty keys', () => {
    engine.write('\x1b[>31u');
    const e = key('Dead', { code: 'KeyE', altKey: true });
    key('Dead', { code: 'KeyE', altKey: true }, 'keyup');
    expect(e.defaultPrevented).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe('composed text', () => {
  it('is shown at the cursor while it is composed, then sent once and hidden', async () => {
    const ta = engine.textarea!;
    composition('compositionstart', '');
    composition('compositionupdate', 'にほ');
    expect(ta.style.opacity).toBe('1');
    expect(ta.style.left).toBe(`${'second'.length * CW}px`);
    expect(ta.style.top).toBe('16px');
    expect(parseFloat(ta.style.width)).toBeGreaterThanOrEqual(2 * CW);
    // The output of a program meanwhile: it follows the cursor, still shown.
    engine.write('!!');
    await frame();
    expect(ta.style.left).toBe(`${'second!!'.length * CW}px`);
    composition('compositionend', '日本');
    expect(sent).toEqual(['日本']);
    expect(ta.style.opacity).toBe('0');
    expect(ta.style.width).toBe('1px');
    expect(ta.value).toBe('');
  });

  it('stays inside the terminal at its right edge', () => {
    engine.write(`\x1b[1;${engine.cols}H`);
    return frame().then(() => {
      composition('compositionupdate', 'abcd');
      const ta = engine.textarea!;
      expect(parseFloat(ta.style.left) + parseFloat(ta.style.width)).toBeLessThanOrEqual(engine.cols * CW);
    });
  });
});

describe('paste', () => {
  it('each line’s end is one Enter, whatever the text’s own are', () => {
    paste('a\r\nb\nc');
    expect(sent).toEqual(['a\rb\rc']);
  });

  it('inside the marks of a program that asked for them too', () => {
    engine.write('\x1b[?2004h');
    paste('a\r\nb');
    expect(sent).toEqual(['\x1b[200~a\rb\x1b[201~']);
  });
});

describe('the pointer', () => {
  it.each([0, 1, 2])('button %i keeps the keyboard in the terminal', (button) => {
    engine.textarea!.blur();
    const e = mouse('mousedown', { button });
    expect(document.activeElement).toBe(engine.textarea);
    expect(e.defaultPrevented).toBe(true);
  });

  it('a right-click puts the textarea under the pointer with the selection in it; the next move puts it back', async () => {
    const ta = engine.textarea!;
    select(5);
    const e = mouse('contextmenu', { button: 2, clientX: 100, clientY: 50 });
    expect(e.defaultPrevented).toBe(false);
    expect([ta.value, ta.selectionStart, ta.selectionEnd]).toEqual(['hello', 0, 5]);
    expect([ta.style.left, ta.style.top, ta.style.width]).toEqual(['90px', '40px', '20px']);
    // Output meanwhile leaves it there: the menu is open over it.
    engine.write('x');
    await frame();
    expect(ta.style.left).toBe('90px');
    mouse('pointermove', { clientX: 101, clientY: 50 });
    expect([ta.value, ta.style.width]).toEqual(['', '1px']);
    expect(ta.style.left).toBe(`${'secondx'.length * CW}px`);
  });
});

describe('another screen’s scale', () => {
  it('is measured and drawn again at once, and after each change', async () => {
    const canvas = host.querySelector('canvas')!;
    const px = () => fonts.map((f) => /([\d.]+)px/.exec(f)![1]);
    const size = DEFAULT_TERMINAL_STYLE.fontSize;
    fonts.length = 0;
    changeScale(2);
    expect(px()).toContain(String(size * 2));
    expect(refits).toBe(1);
    await frame();
    expect(canvas.style.width).toBe(`${canvas.width / 2}px`);
    fonts.length = 0;
    changeScale(1.5);
    expect(px()).toContain(String(size * 1.5));
    expect(refits).toBe(2);
  });

  it('is no longer listened for once closed', () => {
    engine.dispose();
    expect(queries.every((q) => q.listeners.size === 0)).toBe(true);
  });
});
