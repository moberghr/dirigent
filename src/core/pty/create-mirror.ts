import { loadConfig } from '../platform/config.js';
import { report } from '../platform/report.js';
import { bestEffort, logSwallowed } from '../platform/best-effort.js';
import { GhosttyMirror } from './ghostty-mirror.js';
import type { MirrorAnswers, SnapshotOptions, TerminalMirror } from './mirror.js';
import { ScreenMirror } from './screen-mirror.js';
import type { StreamSignal } from './stream-status.js';
import type { PromptScreen } from '../agents/types.js';
import type { WindowsPty } from './terminal-size.js';

export type TerminalEngine = 'xterm' | 'ghostty';

const isEngine = (v: unknown): v is TerminalEngine => v === 'xterm' || v === 'ghostty';

/** Config `terminalEngine` (undefined when config can't be read). */
function configuredEngine(): unknown {
  try {
    return loadConfig()?.terminalEngine;
  } catch {
    return undefined;
  }
}

/** `WORK_TERMINAL_ENGINE` (xterm | ghostty) wins, else config `terminalEngine`, else xterm. */
export function terminalEngine(env: NodeJS.ProcessEnv = process.env, configured: () => unknown = configuredEngine): TerminalEngine {
  const fromEnv = env.WORK_TERMINAL_ENGINE;
  if (isEngine(fromEnv)) return fromEnv;
  const fromConfig = configured();
  return isEngine(fromConfig) ? fromConfig : 'xterm';
}

let warned = false;
let warnedFailed = false;

/**
 * A libghostty-vt screen copy that an error in the module can't take the PTY host down with: a write or resize that
 * throws (a wasm trap leaves the instance unusable) frees it and goes on with xterm's at the same grid. The old screen
 * can't be read any more, so the new copy starts empty, with the output that failed, and fills as the agent redraws.
 */
class FallbackMirror implements TerminalMirror {
  private failed = false;
  private answers: MirrorAnswers | null = null;

  constructor(
    private inner: TerminalMirror,
    private cols: number,
    private rows: number,
    private readonly windowsPty?: WindowsPty,
  ) {}

  private fallBack(during: string, err: unknown): void {
    this.failed = true;
    logSwallowed(`libghostty-vt screen copy: ${during}`, err);
    if (!warnedFailed) {
      warnedFailed = true;
      report(
        'warn',
        `libghostty-vt failed (${err instanceof Error ? err.message : String(err)}); that terminal goes on with xterm's screen copy`,
      );
    }
    const broken = this.inner;
    this.inner = new ScreenMirror(this.cols, this.rows, undefined, { windowsPty: this.windowsPty });
    if (this.answers) this.inner.answerQueries(this.answers);
    bestEffort('libghostty-vt screen copy: free the failed one', () => broken.dispose());
  }

  write(data: string, done?: () => void): void {
    if (this.failed) return this.inner.write(data, done);
    try {
      this.inner.write(data, done);
    } catch (err) {
      this.fallBack('write', err);
      this.inner.write(data, done);
    }
  }
  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    if (this.failed) return this.inner.resize(cols, rows);
    try {
      this.inner.resize(cols, rows);
    } catch (err) {
      this.fallBack('resize', err);
    }
  }
  answerQueries(answers: MirrorAnswers): void {
    this.answers = answers;
    this.inner.answerQueries(answers);
  }
  snapshot(opts?: SnapshotOptions): string | null {
    return this.inner.snapshot(opts);
  }
  snapshotSettled(opts?: SnapshotOptions): Promise<string | null> {
    return this.inner.snapshotSettled(opts);
  }
  settled(): Promise<void> {
    return this.inner.settled();
  }
  screenText(): string {
    return this.inner.screenText();
  }
  promptScreen(): PromptScreen | null {
    return this.inner.promptScreen();
  }
  streamSignal(): StreamSignal | null {
    return this.inner.streamSignal();
  }
  dispose(): void {
    if (this.failed) this.inner.dispose();
    else bestEffort('libghostty-vt screen copy: dispose', () => this.inner.dispose());
  }
}

/**
 * A screen copy on the engine asked for (read now: once per terminal). If libghostty-vt can't be loaded, the copy is
 * xterm's and that is reported once per process; if it fails later, that terminal's copy becomes xterm's (FallbackMirror).
 * The PTY host never fails over it.
 */
export function createMirror(cols: number, rows: number, opts: { windowsPty?: WindowsPty; engine?: TerminalEngine } = {}): TerminalMirror {
  const engine = opts.engine ?? terminalEngine();
  if (engine === 'ghostty') {
    try {
      return new FallbackMirror(new GhosttyMirror(cols, rows, undefined, { windowsPty: opts.windowsPty }), cols, rows, opts.windowsPty);
    } catch (err) {
      if (!warned) {
        warned = true;
        report(
          'warn',
          `libghostty-vt could not be loaded (${err instanceof Error ? err.message : String(err)}); terminals use xterm's screen copy`,
        );
      }
    }
  }
  return new ScreenMirror(cols, rows, undefined, { windowsPty: opts.windowsPty });
}
