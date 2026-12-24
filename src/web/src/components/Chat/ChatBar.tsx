import { useEffect, useRef, useState } from 'react';
import type { RunsIn } from '../../../../core/api-types.js';
import type { ChatAbout, ChatState } from '../../../../core/chat/chat-live.js';
import { SETTING_UP } from '../../../../core/pty/start-refused.js';
import type { Chat, Told } from '../../hooks/use-chat.js';
import { currentModel, modeName } from '../../state/chat.js';
import { Button, Select } from '../../ui/index.js';

interface Props {
  /** Null: no agent of it runs in Chat. */
  state: ChatState | null;
  /** How its agent runs: with no `state`, it can still be the one in its terminal. */
  runs: RunsIn | null;
  /** False: with no `state` it isn't known yet whether one runs. */
  heard: boolean;
  about: ChatAbout | null;
  /** Its setup script runs: until that ends nothing starts its agent, a message neither. */
  settingUp: boolean;
  /** Why nothing can be done here now. */
  closed: string | null;
  onStop: Chat['stop'];
  /** Its agent was told to stop. The button is off from then on and goes with the turn, so it can't keep the focus. */
  onStopped: () => void;
  onSet: Chat['set'];
}

/** The line over the message box: what its agent does, the model and the permission mode it does it with, and Stop. */
export function ChatBar({ state, runs, heard, about, settingUp, closed, onStop, onStopped, onSet }: Props) {
  const [error, setError] = useState<string | null>(null);
  const told = async (asked: Promise<Told>): Promise<Told> => {
    setError(null);
    const answer = await asked;
    if (!answer.ok) setError(answer.error);
    return answer;
  };
  const model = usePick(state?.model ?? null, (value) => told(onSet({ model: value })));
  const mode = usePick(state?.mode ?? null, (value) => told(onSet({ mode: value })));

  // Asleep while it is switched: nothing to say of it, nothing to set.
  if (closed && !state) return null;

  const models = about?.models ?? [];
  const chosen = model.waiting ?? currentModel(models, state?.model ?? null, model.last);
  // Why neither can be picked now.
  const off = closed ?? (state && state.work !== 'starting' && about ? null : 'can be set once its agent runs');
  return (
    <>
      <div className="wd-chat-bar">
        <div className="wd-chat-bar-work">
          <p className={'wd-chat-bar-now' + (state?.asks.length ? ' wd-chat-bar-waits' : '')} role="status">
            {inWords(state, runs, heard, settingUp)}
          </p>
          {state?.work === 'working' && <Stop off={!!closed} queued={state.queued} onStop={() => told(onStop())} onStopped={onStopped} />}
        </div>
        <div className="wd-chat-bar-picks">
          <Pick
            label="Model"
            off={off}
            options={models.map((m) => ({ value: m.value, name: m.name, title: m.description }))}
            value={chosen ?? state?.model ?? null}
            onPick={model.pick}
          />
          <Pick
            label="Permission mode"
            off={off}
            options={(about?.modes ?? []).map((m) => ({ value: m, name: modeName(m) }))}
            value={mode.waiting ?? state?.mode ?? null}
            nameOf={modeName}
            onPick={mode.pick}
          />
        </div>
      </div>
      {error && (
        <p className="wd-chat-bad" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** What it does now, in a few words; none while that isn't known. */
function inWords(state: ChatState | null, runs: RunsIn | null, heard: boolean, settingUp: boolean): string {
  if (!state && runs === 'terminal') return 'Runs in its terminal';
  if (!state || state.work === 'ended') return settingUp ? SETTING_UP : heard ? 'Asleep: starts with your next message' : '';
  const now = state.asks.length
    ? 'Waits for you'
    : state.work === 'starting'
      ? 'Starting…'
      : state.work === 'working'
        ? 'Working…'
        : 'Idle';
  const { queued } = state;
  return queued ? `${now} · ${queued} message${queued === 1 ? ' waits' : 's wait'}` : now;
}

/**
 * What you picked is shown at once (`waiting`): until its agent says another one than it did then, whose word counts from
 * there on. Refused, the one before is back. `last`: what you picked last, for a model that goes by two names.
 */
function usePick(current: string | null, set: (value: string) => Promise<Told>) {
  /** Every one that wasn't refused, the last at the end: the one before may be refused too, while another is on its way. */
  const [picks, setPicks] = useState<Array<{ n: number; value: string; was: string | null; heard: boolean }>>([]);
  const made = useRef(0);
  const picked = picks.at(-1);
  if (picked && !picked.heard && picked.was !== current) setPicks(picks.map((p) => (p === picked ? { ...p, heard: true } : p)));
  const pick = async (value: string): Promise<void> => {
    const n = ++made.current;
    setPicks((all) => [...all, { n, value, was: current, heard: false }]);
    const answer = await set(value);
    if (!answer.ok) setPicks((all) => all.filter((p) => p.n !== n));
  };
  return { waiting: picked && !picked.heard && picked.was === current ? picked.value : null, last: picked?.value ?? null, pick };
}

/** A setting's pick. A current one that isn't among the options (another version's, set elsewhere) is shown as itself. */
function Pick({
  label,
  off,
  options,
  value,
  nameOf = (v) => v,
  onPick,
}: {
  label: string;
  /** Why it can't be picked now. */
  off: string | null;
  options: Array<{ value: string; name: string; title?: string }>;
  value: string | null;
  /** What one that isn't among the options is called. */
  nameOf?: (value: string) => string;
  onPick: (value: string) => Promise<void>;
}) {
  const here = options.find((o) => o.value === value);
  return (
    <Select
      compact
      className="wd-chat-bar-pick"
      aria-label={label}
      title={off ? `${label}: ${off}` : (here?.title ?? label)}
      disabled={!!off}
      value={value ?? ''}
      onChange={(e) => void onPick(e.target.value)}
    >
      {!here && <option value={value ?? ''}>{value === null ? label : nameOf(value)}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value} title={o.title}>
          {o.name}
        </option>
      ))}
    </Select>
  );
}

/** How long a turn may still go on after Stop before it can be pressed again. */
export const STOP_AGAIN_MS = 5000;

/** Ends its turn. Here only while one runs, so it goes with the turn; `queued`: how many messages wait for its end. */
function Stop({ off, queued, onStop, onStopped }: { off: boolean; queued: number; onStop: () => Promise<Told>; onStopped: () => void }) {
  const [stopping, setStopping] = useState(false);
  const [waited, setWaited] = useState(queued);
  if (queued !== waited) {
    setWaited(queued);
    // One that waited has its turn: that is another one than you stopped.
    if (queued < waited) setStopping(false);
  }
  useEffect(() => {
    if (!stopping) return;
    const timer = setTimeout(() => setStopping(false), STOP_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [stopping]);
  const stop = async (): Promise<void> => {
    setStopping(true);
    if ((await onStop()).ok) onStopped();
    else setStopping(false);
  };
  return (
    <Button size="sm" title="End its turn (Esc)" disabled={off || stopping} onClick={() => void stop()}>
      {stopping ? 'Stopping…' : 'Stop'}
    </Button>
  );
}
