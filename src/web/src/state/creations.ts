import { useCallback, useEffect, useRef, useState } from 'react';
import { createWorktree, fetchWorktreeProgress, type CreateWorktreeRequest, type CreateWorktreeResponse } from '../api/panes.js';
import { errorText } from './api-error.js';
import type { SetupLogLine, SetupProgress } from '../../../core/api-types.js';

/**
 * Worktrees being made in the background. A big group takes half a minute and
 * more (a fetch, pull and `worktree add` per repo), so New worktree doesn't wait
 * for it: Create hands the request here and the dialog closes. Each creation
 * shows in the rail as a row with a bar until its session exists; what it is
 * doing is asked of the server under the creation's own id (setup-progress.ts).
 * Kept in this window only: reloaded, the row is gone, and the session appears
 * in the rail when the server is done.
 */

export interface Creation {
  opId: string;
  target: string;
  branch: string;
  progress: Partial<SetupProgress> | null;
  /** Not sent yet: `MAX_IN_FLIGHT` others hold the page's connections. */
  waiting?: boolean;
}

export const CREATION_POLL_MS = 400;
/** A window nobody looks at asks this seldom (and nothing is asked while it is hidden at the moment of asking). */
export const HIDDEN_POLL_MS = 3000;
/**
 * How many creations are sent at once. Each holds its POST open until the worktree is made, and the page has about six
 * connections to the server (HTTP/1.1, shared between windows) of which the event stream takes one and the progress
 * question one: more would leave no answer for the sessions list or any action. The rest wait here, in the rail.
 */
export const MAX_IN_FLIGHT = 2;

/**
 * Where a finished creation leaves you. You are taken to its terminal only if you are still where you were when you
 * pressed Create (`was`, `here`: the tab and session the page was on), or when Claude didn't start (the page must
 * say why); elsewhere a toast says it is in the rail. Pure.
 */
export function afterCreation(was: string | undefined, here: string, startError?: string): { open: boolean; toast: 'rail' | 'none' } {
  const stayed = was === here;
  return { open: stayed || !!startError, toast: !stayed && !startError ? 'rail' : 'none' };
}

/** The creations to draw: one whose session has already come (over the event stream, while its POST is still starting Claude) is its session's row, not a second one. Pure. */
export function visibleCreations<C extends Pick<Creation, 'target' | 'branch'>>(
  creations: C[],
  sessions: { target: string; branch: string }[],
): C[] {
  return creations.filter((c) => !c.branch || !sessions.some((s) => s.target === c.target && s.branch === c.branch));
}

/** The row's name: "mobile · feat/csv-export"; the project alone when it has no branch (its own checkout). Pure. */
export function creationTitle(c: Pick<Creation, 'target' | 'branch'>): string {
  return c.branch ? `${c.target} · ${c.branch}` : c.target;
}

/** The headline under the name: "Creating worktree for api (3 of 12 done)"; no count before a repo's turn has come. Pure. */
export function progressLabel(p: Partial<SetupProgress> | null, waiting = false): string {
  if (waiting) return 'Waiting for another creation to finish';
  const text = p?.text?.trim() || 'Creating the worktree';
  return p?.total && p.total > 1 && p.done !== undefined ? `${text} (${p.done} of ${p.total} done)` : text;
}

/** The mark before a log line: a repo starting, something finished, a problem, or nothing. Pure. */
export function logMark(kind: SetupLogLine['kind']): string {
  return kind === 'done' ? '✓' : kind === 'step' ? '▸' : kind === 'warn' ? '!' : '·';
}

/**
 * How far along, 0 to 1, for the bar: each repo whose worktree is made is 1/N (10 repos: 10% each). Null when it can't be
 * told (a single repo, or before the first repo's turn: the fetch and the preparing), and the bar then just moves. Pure.
 */
export function creationFraction(p: Partial<SetupProgress> | null): number | null {
  if (!p?.total || p.total < 2 || p.done === undefined) return null;
  return Math.min(1, p.done / p.total);
}

interface Handlers {
  /** The server made it (`res.startError`: Claude didn't start). */
  onDone: (c: Creation, res: CreateWorktreeResponse) => void;
  onFail: (c: Creation, message: string) => void;
}

interface Seams {
  create?: typeof createWorktree;
  load?: typeof fetchWorktreeProgress;
  pollMs?: number;
}

/** The creations in flight, and `start` to begin one (it returns the creation's id). */
export function useCreations(handlers: Handlers, seams: Seams = {}) {
  const { create = createWorktree, load = fetchWorktreeProgress, pollMs = CREATION_POLL_MS } = seams;
  const [creations, setCreations] = useState<Creation[]>([]);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const seamsRef = useRef({ create, load });
  seamsRef.current = { create, load };
  const queue = useRef<{ c: Creation; req: CreateWorktreeRequest }[]>([]);
  const inFlight = useRef(0);

  const pump = useCallback(() => {
    while (inFlight.current < MAX_IN_FLIGHT && queue.current.length > 0) {
      const { c, req } = queue.current.shift()!;
      inFlight.current++;
      setCreations((list) => list.map((x) => (x.opId === c.opId ? { ...x, waiting: false } : x)));
      const settle = () => {
        inFlight.current--;
        setCreations((list) => list.filter((x) => x.opId !== c.opId));
      };
      seamsRef.current.create({ ...req, opId: c.opId }).then(
        (res) => {
          settle();
          handlersRef.current.onDone(c, res);
          pump();
        },
        (err: Error) => {
          settle();
          handlersRef.current.onFail(c, errorText(err.message));
          pump();
        },
      );
    }
  }, []);

  const start = useCallback(
    (req: CreateWorktreeRequest): string => {
      const c: Creation = { opId: crypto.randomUUID(), target: req.target, branch: req.branch, progress: null, waiting: true };
      setCreations((list) => [...list, c]);
      queue.current.push({ c, req });
      pump();
      return c.opId;
    },
    [pump],
  );

  // While any is being made, ask what each is doing: one question at a time, the next only after the last was answered
  // (answers that are slow must not pile up on the connections the page needs), and not while the window is hidden.
  const active = creations.some((c) => !c.waiting);
  const idsRef = useRef<string[]>([]);
  idsRef.current = creations.filter((c) => !c.waiting).map((c) => c.opId);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (typeof document === 'undefined' || !document.hidden) {
        for (const opId of idsRef.current) {
          if (!live) return;
          await seamsRef.current.load(opId).then(
            (progress) => setCreations((list) => list.map((x) => (x.opId === opId ? { ...x, progress } : x))),
            () => {
              /* no answer: the row keeps what it had */
            },
          );
        }
      }
      if (live) timer = setTimeout(() => void tick(), typeof document !== 'undefined' && document.hidden ? HIDDEN_POLL_MS : pollMs);
    };
    timer = setTimeout(() => void tick(), pollMs);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, pollMs]);

  return { creations, start };
}
