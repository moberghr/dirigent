import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodeFilesWire } from '../../../core/api-types.js';
import { fetchCodeFiles } from '../api/client.js';
import { fileList, findFiles, hasLetters, slashed, type FileList } from '../state/chat-composer.js';
import { codeEntries } from '../state/code-tree.js';
import { useChatPage } from './use-chat-page.js';

/** As many as are worth reading: more letters find it sooner. */
const MOST_FILES = 30;
/** Its agent may be busy: Dirigent's own list then, from there on until the next `@`. */
const AGENT_MS = 1500;

interface Found {
  query: string;
  files: readonly string[];
  /** Why there are none, in words. */
  error: string | null;
}

/**
 * The files and folders for what is typed after an `@` (null: no `@`): what its agent suggests, as in a terminal; asleep, or
 * when it doesn't answer or names none, Dirigent's own list of the session's files. One question at a time, and the next is
 * always the newest: however fast you type, nothing waits in a queue.
 */
export function useChatFiles(query: string | null): Pick<Found, 'files' | 'error'> {
  const { session, store } = useChatPage();
  const [found, setFound] = useState<Found | null>(null);
  const wanted = useRef<string | null>(null);
  const looking = useRef(false);
  const ownList = useRef(false);

  const find = useCallback(
    async (typed: string): Promise<Omit<Found, 'query'>> => {
      const { state, ask } = store.view();
      if (!ownList.current && (state?.work === 'idle' || state?.work === 'working')) {
        const late = new Promise<null>((done) => setTimeout(done, AGENT_MS, null));
        const heard = await Promise.race([ask({ ask: 'files', query: typed }), late]);
        if (heard?.ok && heard.answer.files.length) return { files: heard.answer.files.slice(0, MOST_FILES).map(slashed), error: null };
        // None can also be that it hasn't listed them yet, just started: at the next letter it may have.
        ownList.current = !heard?.ok;
      }
      try {
        const list = await listOf(session.id);
        // The letter you typed is drawn first: looking through a large repo takes some milliseconds.
        await new Promise((drawn) => setTimeout(drawn));
        return { files: findFiles(list, typed, MOST_FILES), error: null };
      } catch {
        return { files: [], error: "The files can't be listed now." };
      }
    },
    [session.id, store],
  );
  const look = useCallback(async () => {
    if (looking.current) return;
    looking.current = true;
    for (let typed: string | null = null; wanted.current !== null && wanted.current !== typed;) {
      typed = wanted.current;
      const answer = await find(typed);
      if (wanted.current !== null) setFound({ query: typed, ...answer });
    }
    looking.current = false;
  }, [find]);

  useEffect(() => {
    wanted.current = query;
    if (query !== null) return void look();
    ownList.current = false;
    setFound(null);
  }, [query, look]);
  useEffect(
    () => () => {
      wanted.current = null;
    },
    [],
  );

  return useMemo(() => {
    if (query === null || !found) return { files: [], error: null };
    if (found.query === query) return found;
    // The answer to what you had typed a moment ago, without what can't be meant any more.
    return { files: found.files.filter((f) => hasLetters(f.toLowerCase(), query.toLowerCase())), error: null };
  }, [query, found]);
}

const lists = new WeakMap<CodeFilesWire, FileList>();

async function listOf(sessionId: string): Promise<FileList> {
  const wire = await fetchCodeFiles(sessionId);
  let list = lists.get(wire);
  if (!list) lists.set(wire, (list = fileList(codeEntries(wire).map((e) => e.display))));
  return list;
}
