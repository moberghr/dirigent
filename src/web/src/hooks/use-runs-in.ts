import { useCallback, useState, useSyncExternalStore } from 'react';
import type { RunsIn } from '../../../core/api-types.js';
import { switchRunsIn } from '../api/chat-api.js';
import type { SessionSummary } from '../api/client.js';
import { ask } from '../state/ask.js';

/** The two forms, as they are called everywhere on the page. */
export const FORM_NAME: Record<RunsIn, string> = { terminal: 'Terminal', chat: 'Chat' };

/** Where a session's agent runs, as its row says. One whose agent can't Chat stays in its terminal, whatever is recorded. */
export function formOf({ runsIn, agent }: Pick<SessionSummary, 'runsIn' | 'agent'>): RunsIn {
  return runsIn === 'chat' && agent?.can.chat !== false ? 'chat' : 'terminal';
}

/** What is beside a session's side pane, in words. */
export const itsPlace = (form: RunsIn): string => (form === 'chat' ? 'the Chat' : 'the terminal');

/** A switch on its way, or why the last one didn't go. */
interface Switch {
  switching: RunsIn | null;
  error: string | null;
}
const NONE: Switch = { switching: null, error: null };

/**
 * By session, kept outside any component, as archives are (archive-pending.ts): a switch takes seconds, and one you leave
 * and come back to must still say so.
 */
const switches = new Map<string, Switch>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function put(id: string, now: Switch): void {
  if (now === NONE) switches.delete(id);
  else switches.set(id, now);
  for (const l of listeners) l();
}

/**
 * Terminal or Chat, for one session: the form it is in, and the switch. `form` is what its row says, or what a switch here
 * just made it, until the row says so too: from then on the row's word counts again.
 */
export function useRunsIn(session: SessionSummary): {
  form: RunsIn;
  switching: RunsIn | null;
  error: string | null;
  /** Resolves once it is done, refused, or you said no. */
  switchTo: (to: RunsIn) => Promise<void>;
  /** You read the error. */
  dismiss: () => void;
} {
  const { id } = session;
  const row = formOf(session);
  const { switching, error } = useSyncExternalStore(subscribe, () => switches.get(id) ?? NONE);
  const [made, setMade] = useState<{ id: string; from: RunsIn; to: RunsIn } | null>(null);
  const holds = made?.id === id && made.from === row;
  // Dropped for good: a row that says the old form again later means it.
  if (made && !holds) setMade(null);

  const switchTo = useCallback(
    async (to: RunsIn): Promise<void> => {
      if (switches.get(id)?.switching) return;
      const go = (force: boolean) => {
        put(id, { switching: to, error: null });
        return switchRunsIn(id, to, force);
      };
      let done = await go(false);
      if (!done.ok && done.working) {
        put(id, NONE);
        const why = `${done.error[0].toUpperCase()}${done.error.slice(1)}.`;
        if (!(await ask(why, { title: `Switch to ${FORM_NAME[to]} anyway?`, ok: 'Switch anyway', danger: true }))) return;
        done = await go(true);
      }
      if (done.ok) setMade({ id, from: row, to: done.wire.in });
      put(id, done.ok ? NONE : { switching: null, error: done.error });
    },
    [id, row],
  );
  const dismiss = useCallback(() => put(id, NONE), [id]);

  return { form: holds ? made.to : row, switching, error, switchTo, dismiss };
}
