import { execFile } from 'node:child_process';
import { parseProcessTable, processName, processTable } from './process.js';
import { programPath } from './program-path.js';
import { timedSync } from './sync-work.js';

/**
 * Which program runs under each of a few pids: whether a remembered Claude is still one (agents/claude/live.ts).
 *
 * On Windows `tasklist` takes 0.3 to 0.7 s for one pid, and for every process 1.5 s on a quiet machine and more than 20 s
 * on a busy one (measured 2026-12). dirigent web listed them all for the three or four Claudes there are: its loop was
 * blocked for up to 8 s, the timeout (reported as lag: 197 such stalls in one week's log), and a Claude missing from what
 * had been printed by then read as not running. So there each pid is asked for by itself, and its last answer is used from
 * then on, asked again in the background once it is NAME_FRESH_MS old, since a pid can become another program's. Only a
 * caller that must know now (`now`: may another agent be started?) waits, for one never asked for; a view that is built
 * again in a moment (`soon`) never does. Elsewhere listing them all is cheap.
 */
export const NAME_FRESH_MS = 30_000;

export interface PidNamesIo {
  platform: NodeJS.Platform;
  /** Every process. */
  all: () => ReadonlyMap<number, string>;
  runs: (pid: number) => boolean;
  /** Its program, waited for; null: it couldn't be told. */
  ask: (pid: number) => string | null;
  /** The same without blocking; never rejects. */
  askLater: (pid: number) => Promise<string | null>;
  now: () => number;
}

/** What a program is looked up in, by its pid. */
export type PidTable = Pick<ReadonlyMap<number, string>, 'get'>;

/** The program of one that runs, when Windows didn't say in time which it is. No program is called this. */
export const UNTOLD = '?';

export interface PidNames {
  /** The programs of the ones that run. One that couldn't be told is `UNTOLD`: left out, it would read as not running, and a second agent be started beside it. */
  now: (pids: readonly number[]) => PidTable;
  /** The same as far as it is known, without waiting. `pending()`: one looked up in it runs, and isn't known yet. */
  soon: () => PidTable & { pending: () => boolean };
  /** These run and will be asked about: found out in the background, so that `now` needn't wait then. */
  ahead: (pids: Iterable<number>) => void;
}

interface Known {
  /** null: it couldn't be told, or hasn't been yet. */
  name: string | null;
  at: number;
  asking: boolean;
}

export function createPidNames(io: PidNamesIo): PidNames {
  const known = new Map<number, Known>();
  const refresh = (pid: number, k: Known): void => {
    k.asking = true;
    void io.askLater(pid).then((name) => {
      k.asking = false;
      // No answer (it was cut short): the last one stands, and the next look asks again.
      if (name !== null) Object.assign(k, { name, at: io.now() });
    });
  };
  /** `first`: what a pid never asked for starts with. */
  const nameOf = (pid: number, first: (pid: number) => string | null): string | undefined => {
    if (!io.runs(pid)) return void known.delete(pid);
    let k = known.get(pid);
    if (!k) known.set(pid, (k = { name: first(pid), at: io.now(), asking: false }));
    if (!k.asking && (k.name === null || io.now() - k.at >= NAME_FRESH_MS)) refresh(pid, k);
    return k.name ?? undefined;
  };
  const forgetEnded = () => {
    for (const pid of known.keys()) if (!io.runs(pid)) known.delete(pid);
  };
  return {
    now(pids) {
      if (io.platform !== 'win32') return io.all();
      forgetEnded();
      // Looked up here, not as they are read: what it waits for is over when this returns.
      return new Map(
        pids.flatMap((pid) => {
          // Asked for behind a view and not answered yet, or cut short: this caller can't go on without it.
          if (known.get(pid)?.name === null) known.delete(pid);
          const name = nameOf(pid, io.ask);
          return known.has(pid) ? [[pid, name ?? UNTOLD] as const] : [];
        }),
      );
    },
    soon() {
      forgetEnded();
      let missing = false;
      return {
        get(pid) {
          const name = nameOf(pid, () => null);
          if (name === undefined && known.has(pid)) missing = true;
          return name;
        },
        pending: () => missing,
      };
    },
    ahead(pids) {
      if (io.platform !== 'win32') return;
      for (const pid of pids) if (!known.has(pid)) nameOf(pid, () => null);
    },
  };
}

/** One of an administrator's (EPERM) runs too, though it may not be signalled. */
function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function askLater(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        programPath('tasklist'),
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        { encoding: 'utf-8', windowsHide: true, timeout: 20_000 },
        (err, stdout) => resolve(err ? null : (parseProcessTable(stdout, true).get(pid) ?? null)),
      );
    } catch {
      resolve(null); // it couldn't even be started (access denied): Node throws that here
    }
  });
}

export const pidNames = createPidNames({
  platform: process.platform,
  all: processTable,
  runs,
  ask: (pid) =>
    timedSync(
      () => `asking which program runs under pid ${pid} (tasklist)`,
      () => processName(pid),
    ),
  askLater,
  now: Date.now,
});
