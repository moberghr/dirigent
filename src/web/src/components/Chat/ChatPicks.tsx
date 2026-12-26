import { useRef, useState } from 'react';
import type { ChatSetting } from '../../../../core/chat/chat-live.js';
import type { Told } from '../../hooks/use-chat.js';
import { useChatActs, useChatPage, useChatPart } from '../../hooks/use-chat-page.js';
import { currentModel, effortAbout, effortName, modeAbout, modeName } from '../../state/chat-status.js';
import { PillMenu } from '../../ui/index.js';

/** The model, the effort and the permission mode its agent works with, in the box's foot. Effort only for a model that takes one. */
export function ChatPicks() {
  const { closed, say } = useChatPage();
  const { set } = useChatActs();
  const { about, ...now } = useChatPart(({ about, state }) => ({
    about,
    runs: !!state && state.work !== 'starting',
    model: state?.model ?? null,
    effort: state?.effort ?? null,
    mode: state?.mode ?? null,
  }));
  const told = async (setting: ChatSetting): Promise<Told> => {
    say(null);
    const answer = await set(setting);
    if (!answer.ok) say(answer.error);
    return answer;
  };
  const model = usePick(now.model, (value) => told({ model: value }));
  const effort = usePick(now.effort, (value) => told({ effort: value }));
  const mode = usePick(now.mode, (value) => told({ mode: value }));

  // Asleep while it is switched: nothing to set.
  if (closed && !now.runs) return null;

  // Why none can be picked now.
  const off = closed ?? (now.runs && about ? null : 'can be set once its agent runs');
  const models = about?.models ?? [];
  const chosen = model.waiting ?? currentModel(models, now.model, model.last);
  const efforts = models.find((m) => m.value === chosen)?.efforts ?? [];
  return (
    <>
      <PillMenu
        up
        label="Model"
        off={off}
        options={models.map((m) => ({ value: m.value, label: m.name, about: m.description }))}
        value={chosen}
        shown={now.model ?? undefined}
        onChange={(v) => void model.pick(v)}
      />
      {efforts.length > 0 && (
        <PillMenu
          up
          label="Effort"
          off={off}
          options={efforts.map((e) => ({ value: e, label: effortName(e), about: effortAbout(e) }))}
          value={effort.waiting ?? now.effort}
          onChange={(v) => void effort.pick(v)}
        />
      )}
      <PillMenu
        up
        label="Permission mode"
        next="Shift+Tab"
        off={off}
        options={(about?.modes ?? []).map((m) => ({ value: m, label: modeName(m), about: modeAbout(m) }))}
        value={mode.waiting ?? now.mode}
        shown={now.mode === null ? 'Mode' : modeName(now.mode)}
        onChange={(v) => void mode.pick(v)}
      />
    </>
  );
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
