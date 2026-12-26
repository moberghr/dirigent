// Runs in the page before the app (bench.ts adds it as an init script): wraps the socket and the draw calls, and
// keeps what it saw in window.__bench. Plain JavaScript on purpose: it is given to the browser as it is.
//
// window.__benchPage, set by an init script before this one, says what kind of page it is: `bare` leaves the draw
// calls unwrapped (a page whose CPU time is measured), `noWebgl` refuses WebGL (the tab then uses xterm's DOM renderer).
(() => {
  const b = {
    sends: [],
    echo: [],
    draws: 0,
    lastDraw: 0,
    frames: [],
    long: [],
    bytes: 0,
    done: [],
    firstMessage: 0,
    firstScreen: 0,
    firstDraw: 0,
    recording: false,
    // Every socket the page opens: its path, when it was made, when it opened, when its first message came.
    sockets: [],
  };
  window.__bench = b;
  let sent = 0;
  let arrived = 0;
  const drew = () => {
    const now = performance.now();
    b.draws++;
    b.lastDraw = now;
    if (!b.firstDraw && b.firstScreen) b.firstDraw = now;
    if (arrived) {
      b.echo.push({ sent, arrived, drawn: now });
      sent = arrived = 0;
    }
  };
  const MARK = [...'BENCH-DONE'].map((c) => c.charCodeAt(0));
  // Its own write, so it is whole in one frame, near the end.
  const hasMark = (u) => {
    outer: for (let i = Math.max(0, u.length - 64); i <= u.length - MARK.length; i++) {
      for (let j = 0; j < MARK.length; j++) if (u[i + j] !== MARK[j]) continue outer;
      return true;
    }
    return false;
  };
  const Real = window.WebSocket;
  class Wrapped extends Real {
    constructor(url, protocols) {
      super(url, protocols);
      const rec = {
        path: String(url)
          .replace(/^wss?:\/\/[^/]+/, '')
          .replace(/[?].*$/, ''),
        made: performance.now(),
        open: 0,
        first: 0,
      };
      b.sockets.push(rec);
      this.addEventListener('open', () => (rec.open = performance.now()));
      this.addEventListener('message', () => (rec.first ||= performance.now()));
      this.addEventListener('message', (e) => {
        const now = performance.now();
        if (!b.firstMessage) b.firstMessage = now;
        if (typeof e.data === 'string') {
          if (!b.firstScreen && e.data.startsWith('{"type":"replay"')) b.firstScreen = now;
          return;
        }
        if (!(e.data instanceof ArrayBuffer)) return;
        b.bytes += e.data.byteLength;
        if (sent && !arrived) arrived = now;
        if (hasMark(new Uint8Array(e.data))) b.done.push(now);
      });
    }
    send(data) {
      if (typeof data === 'string' && data.startsWith('{"type":"input"')) {
        const now = performance.now();
        b.sends.push(now);
        if (!sent) sent = now;
      }
      super.send(data);
    }
  }
  window.WebSocket = Wrapped;
  const kind = window.__benchPage ?? {};
  if (kind.noWebgl) {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...a) {
      return /webgl/.test(type) ? null : getContext.call(this, type, ...a);
    };
  }
  if (!kind.bare) wrapDraws();

  function wrapDraws() {
    if (kind.noWebgl) {
      // xterm's DOM renderer draws a row by replacing its spans.
      new MutationObserver((records) => {
        if (records.some((r) => r.target.closest?.('.xterm-rows'))) drew();
      }).observe(document, { childList: true, subtree: true });
      return;
    }
    // libghostty's canvas: every row it draws starts with one fillRect.
    const ours = new WeakMap();
    const isTerminal = (canvas) => {
      let is = ours.get(canvas);
      if (is === undefined && canvas.isConnected) ours.set(canvas, (is = Boolean(canvas.closest('.wd-ghostty'))));
      return is;
    };
    const fillRect = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function (x, y, w, h) {
      if (isTerminal(this.canvas)) drew();
      return fillRect.call(this, x, y, w, h);
    };
    wrapWebgl();
  }

  function wrapWebgl() {
    for (const proto of [window.WebGL2RenderingContext?.prototype, window.WebGLRenderingContext?.prototype]) {
      if (!proto) continue;
      for (const name of ['drawElementsInstanced', 'drawArraysInstanced', 'drawElements', 'drawArrays']) {
        const real = proto[name];
        if (!real) continue;
        proto[name] = function (...a) {
          drew();
          return real.apply(this, a);
        };
      }
    }
  }
  // Frames are counted only while asked to (`frames`): a page that draws every frame is handed a key's echo later
  // (Chromium runs the frame that follows an input event before the socket's message), which is what is measured.
  let looping = false;
  const frame = (t) => {
    if (!b.frames_on) return void (looping = false);
    b.frames.push(t);
    requestAnimationFrame(frame);
  };
  b.countFrames = (on) => {
    b.frames_on = on;
    if (on && !looping) {
      looping = true;
      requestAnimationFrame(frame);
    }
  };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (b.recording) b.long.push(e.duration);
    }).observe({ entryTypes: ['longtask'] });
  } catch {
    /* no long-task timing here */
  }
})();
