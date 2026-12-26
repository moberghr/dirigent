import { useRef } from 'react';
import type { RunsIn } from '../../../../core/api-types.js';
import { FORM_NAME } from '../../hooks/use-runs-in.js';
import { Button, Segmented } from '../../ui/index.js';

const FORMS: ReadonlyArray<{ value: RunsIn; title: string }> = [
  { value: 'terminal', title: 'Its agent in a terminal, on the same conversation. Switching starts the agent again.' },
  { value: 'chat', title: 'The same conversation as messages, without a terminal. Switching starts the agent again.' },
];

interface Props {
  form: RunsIn;
  /** Being switched, and to where: nothing can be pressed meanwhile. */
  switching: RunsIn | null;
  /** Why it wasn't switched. */
  error: string | null;
  onSwitch: (to: RunsIn) => void;
  /** Close the error. */
  onDismiss: () => void;
}

/**
 * Terminal | Chat, in the session's strip. What it says hangs under it: a line of its own, or a longer strip that no longer
 * fits its line, would change the terminal's size, and with it what its agent draws.
 */
export function RunsInSwitch({ form, switching, error, onSwitch, onDismiss }: Props) {
  const said = useRef<HTMLDivElement>(null);
  const close = () => {
    // The × goes, and the focus with it: back to the switch, which stands after `said`, on the form it is in.
    said.current?.nextElementSibling?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    onDismiss();
  };
  return (
    <>
      {/* Always there, so a screen reader hears what comes into it. */}
      <div className="wd-runs-in-said" role="status" ref={said}>
        {switching && `Switching to ${FORM_NAME[switching]}…`}
      </div>
      <Segmented
        label="Its agent runs in"
        className="wd-runs-in"
        // Dimmed and not disabled: a browser takes the focus from a disabled button, and a switch you cancel, or that is
        // refused, would leave you nowhere. A press meanwhile does nothing (`switchTo`).
        options={FORMS.map((f) => ({ ...f, label: FORM_NAME[f.value], muted: switching !== null }))}
        value={form}
        onChange={(to) => {
          if (to !== form) onSwitch(to);
        }}
      />
      {error && (
        <div className="wd-runs-in-said wd-runs-in-error" role="alert">
          <p>{error}</p>
          <Button variant="quiet" icon aria-label="Close" onClick={close}>
            ×
          </Button>
        </div>
      )}
    </>
  );
}
