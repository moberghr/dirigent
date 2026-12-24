import { useRef, useState } from 'react';
import { Icon, type IconName } from './Icon.js';
import { Menu } from './Menu.js';

export interface PillOption<T extends string> {
  value: T;
  label: string;
  /** A quieter line under it: what it is for. */
  about?: string;
}

/**
 * A setting in a row of tools: what it is now, with no frame until it is pointed at, and a click opens the list to pick from
 * (a message box's model, effort and mode). Where there is room for a box, or the list is long, a `Select`.
 * `value` that isn't among the options is shown as `shown`.
 */
export function PillMenu<T extends string>({
  label,
  options,
  value,
  shown,
  icon,
  off,
  next,
  up,
  className,
  onChange,
}: {
  /** What is being picked: "Model". */
  label: string;
  options: ReadonlyArray<PillOption<T>>;
  value: T | null;
  /** What stands there for a value that isn't an option, or for none. */
  shown?: string;
  icon?: IconName;
  /** Why it can't be picked now, in words; its tooltip says so. */
  off?: string | null;
  /** The key that picks the next one without the list, as its tooltip says it. */
  next?: string;
  /** The list opens over it, not under it: at the foot of a page. */
  up?: boolean;
  className?: string;
  onChange: (value: T) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const here = options.find((o) => o.value === value);
  const words = here?.label ?? shown ?? label;
  const toggle = (): void => {
    const box = button.current?.getBoundingClientRect();
    setAt(at || !box ? null : { x: box.right, y: up ? box.top - 4 : box.bottom + 4 });
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className={['wd-pill', className ?? ''].filter(Boolean).join(' ')}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={words === label ? label : `${label}: ${words}`}
        title={off ? `${label}: ${off}` : `${here?.about ?? label}${next ? ` (${next} for the next one)` : ''}`}
        disabled={!!off || options.length === 0}
        // The menu closes on any press outside itself: this one would open it again.
        onMouseDown={(e) => at && e.stopPropagation()}
        onClick={toggle}
      >
        {icon && <Icon name={icon} />}
        <span className="wd-pill-text">{words}</span>
        <Icon name="chevron-down" className="wd-pill-mark" />
      </button>
      {at && (
        <Menu
          {...at}
          anchor="right"
          up={up}
          label={label}
          startAtChecked
          items={options.map((o) => ({ label: o.label, about: o.about, checked: o.value === value, run: () => onChange(o.value) }))}
          onClose={() => {
            setAt(null);
            button.current?.focus();
          }}
        />
      )}
    </>
  );
}
