import { logSwallowed } from '../platform/best-effort.js';

/**
 * The PTY host survives a terminal parse that throws (terminal-rendering.md, "A parse that throws").
 *
 * xterm's headless terminal parses a write later, in a timer, so a throw in its parser (or in a hook on it) is an
 * uncaught exception: no try/catch around `ScreenMirror.write` can see it. The process's handler (`src/bin.ts`) asks
 * here first. Nothing of xterm is imported: every `dirigent` start loads this module.
 */

/** What the guard needs of a screen copy (`ScreenMirror`). */
export interface GuardedMirror {
  /** A parse of its terminal threw and left its queue standing. */
  stuck(): boolean;
  /** Replace the terminal; `blank`: carry nothing of the old screen over. */
  rebuild(blank: boolean): void;
}

/** A second throw from one mirror this soon after a rebuild: what was carried over is what throws. */
export const BLANK_WITHIN_MS = 10_000;
/** A third within this is not survived: something is wrong that a rebuild does not cure. */
export const FATAL_WITHIN_MS = 60_000;

const mirrors = new Set<GuardedMirror>();
/** When each mirror was rebuilt, the last minute's only. */
const rebuilt = new WeakMap<GuardedMirror, number[]>();

export function guardMirror(mirror: GuardedMirror): void {
  mirrors.add(mirror);
}

export function unguardMirror(mirror: GuardedMirror): void {
  mirrors.delete(mirror);
}

/**
 * Thrown from inside xterm's parse: its frames are on the stack (a hook of ours that threw was called from them). By
 * the package's path, or with source maps on (`npm run dev`) by the path its map names: `webpack://xterm/…`.
 */
function fromXterm(err: unknown): boolean {
  const stack = err instanceof Error ? err.stack : undefined;
  return typeof stack === 'string' && /[\\/]@xterm[\\/]|xterm-headless|webpack:\/\/xterm\//.test(stack);
}

/**
 * Whether an uncaught error was a terminal parse that threw, now dealt with: true only when its stack is inside xterm
 * and a mirror's parse stands unfinished. Each such mirror gets a fresh terminal (`ScreenMirror.rebuild`): refilled the
 * first time, blank on a second within `BLANK_WITHIN_MS`. A third within `FATAL_WITHIN_MS`, a rebuild that fails, or
 * any other error: false, and the caller treats it as it always did.
 */
export function surviveParseThrow(err: unknown, now: number = Date.now()): boolean {
  if (!fromXterm(err)) return false;
  const stuck = [...mirrors].filter((m) => m.stuck());
  if (!stuck.length) return false;
  const recent = (m: GuardedMirror) => (rebuilt.get(m) ?? []).filter((at) => now - at < FATAL_WITHIN_MS);
  if (stuck.some((m) => recent(m).length >= 2)) return false;
  try {
    for (const m of stuck) {
      const times = recent(m);
      m.rebuild(times.some((at) => now - at < BLANK_WITHIN_MS));
      rebuilt.set(m, [...times, now]);
    }
  } catch (failed) {
    logSwallowed('screen copy: rebuild after a parse threw', failed);
    return false;
  }
  logSwallowed('screen copy: a parse threw, rebuilt', err);
  return true;
}
