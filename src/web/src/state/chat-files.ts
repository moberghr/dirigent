import type { TerminalPathWire } from '../../../core/api-types.js';
import { createPathCache } from './terminal-links.js';

/** What a conversation shows at the same time is asked about in one request. */
export const GATHER_MS = 50;
/** No path is longer. The server refuses one that is, and with it all it was asked about together. */
const LONGEST = 4096;

/** Which of the files that a conversation names are there. The server alone says so (security.md §1.5b). */
export interface NamedFiles {
  /** What was last said of it; undefined: it wasn't asked. */
  known: (raw: string) => TerminalPathWire | undefined;
  ask: (raw: string) => Promise<TerminalPathWire>;
}

export function namedFiles(resolve: (raws: string[]) => Promise<TerminalPathWire[]>): NamedFiles {
  const cache = createPathCache(resolve);
  const known = new Map<string, TerminalPathWire>();
  let asked = new Set<string>();
  let answer: Promise<Map<string, TerminalPathWire>> | null = null;
  return {
    known: (raw) => known.get(raw),
    ask: async (raw) => {
      if (raw.length > LONGEST) return { raw, path: null, kind: 'missing', opens: null };
      asked.add(raw);
      answer ??= new Promise((done) =>
        setTimeout(() => {
          const raws = [...asked];
          asked = new Set();
          answer = null;
          done(cache.lookup(raws));
        }, GATHER_MS),
      );
      const is = (await answer).get(raw)!;
      known.set(raw, is);
      return is;
    },
  };
}
