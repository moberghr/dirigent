import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** One entry of a row's menu. */
export interface MenuItem {
  label: string;
  /** A quieter line under the label: what picking it means (a model, a permission mode). */
  about?: string;
  hint?: string;
  run: () => void;
  /** Deletes or otherwise can't be undone in one click: shown in red. */
  danger?: boolean;
  /** A line above it, to set a group apart. */
  separated?: boolean;
  /** One of a set of which one is on (the theme menu's themes): a radio item, ✓ when it is the one. */
  checked?: boolean;
}

/** One pick of a row of swatches (the rail's colors): its name is its tooltip and what a screen reader says. */
export interface MenuSwatch {
  key: string;
  label: string;
  /** Sets its color (`wd-tag-<color>`); none: the "no color" swatch. */
  className?: string;
  /** What the session has now. */
  current?: boolean;
  run: () => void;
}

/** A key that moves through a menu: ↓ / j forward, ↑ / k back (j/k as in the rail; a menu has no typing). */
export function menuStep(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): 1 | -1 | 0 {
  if (e.ctrlKey || e.metaKey || e.altKey) return 0;
  if (e.key === 'ArrowDown' || e.key === 'j') return 1;
  if (e.key === 'ArrowUp' || e.key === 'k') return -1;
  return 0;
}

/** Move the focus one button on (`step` 1) or back (-1) among `buttons`, wrapping. */
export function focusStep(buttons: HTMLElement[], step: 1 | -1): void {
  if (buttons.length === 0) return;
  const i = buttons.indexOf(document.activeElement as HTMLElement);
  buttons[i < 0 ? (step > 0 ? 0 : buttons.length - 1) : (i + step + buttons.length) % buttons.length].focus();
}

/** A row of swatches in place of an item: "Color  ● ● ● ● ● ● ⊘". */
export interface MenuSwatches {
  label: string;
  swatches: MenuSwatch[];
  separated?: boolean;
}

/** What a menu lists: items, and rows of swatches. */
export type MenuEntry = MenuItem | MenuSwatches;

export interface MenuProps {
  x: number;
  y: number;
  items: MenuEntry[];
  onClose: () => void;
  /** A muted line under the items (the session header's: how full its context is). */
  footer?: string;
  /** 'right': x is the menu's right edge (opened from a button at the right). */
  anchor?: 'left' | 'right';
  /** y is the menu's bottom edge (opened from a button at the foot of a page). */
  up?: boolean;
  /** What a screen reader calls it. */
  label?: string;
  /** It opens on the item that is on, not on the first: a pick among a few. */
  startAtChecked?: boolean;
}

/**
 * The menu (a shared piece, ui/): a row's right-click menu (session rail, Tasks, the file tree) at the
 * pointer, or a button's (the session header's ⋯, the bulk bar's Snooze) — kept inside the window when opened
 * near an edge. ↑/↓ (and j/k) move (through a row of swatches one by one, ←/→ too),
 * Enter picks; closes on a pick, Esc, Tab, a click elsewhere, the window
 * losing focus or resizing.
 *
 * Focuses its first item once, on opening: the parent re-renders on every
 * background refresh, and re-running that would snap ↑/↓ back to the top.
 */
export function Menu({ x, y, items, onClose, footer, anchor = 'left', up, label, startAtChecked }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  // At the left edge until it has a size: near the right one it would be as narrow as what is left there.
  const [pos, setPos] = useState({ left: 0, top: y });
  // Opened near the bottom or right edge: shift it back in, once it has a size.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = anchor === 'right' ? x - r.width : x;
    const top = up ? y - r.height : y;
    setPos({
      left: Math.max(4, Math.min(left, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(top, window.innerHeight - r.height - 4)),
    });
  }, [x, y, anchor, up]);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const start = useRef(startAtChecked ? '[aria-checked="true"]' : 'button');
  useEffect(() => {
    const at = ref.current?.querySelector<HTMLButtonElement>(start.current) ?? ref.current?.querySelector('button');
    at?.focus();
  }, []);
  useEffect(() => {
    const onClose = () => closeRef.current();
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      // Tab would move focus behind the open menu: close it instead.
      if (e.key === 'Tab') {
        e.preventDefault();
        onClose();
      }
      // ←/→ only within a row of swatches.
      const sideways =
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        !!(document.activeElement as HTMLElement | null)?.closest('.wd-row-menu-swatches');
      const step = sideways ? (e.key === 'ArrowRight' ? 1 : -1) : menuStep(e);
      if (!step) return;
      const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
      if (buttons.length === 0) return;
      e.preventDefault();
      focusStep(buttons, step);
    };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', keys);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', keys);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, []);
  return (
    <div ref={ref} className="wd-row-menu" role="menu" aria-label={label} style={pos}>
      {items.map((it) =>
        'swatches' in it ? (
          <div
            key={it.label}
            className={'wd-row-menu-swatches' + (it.separated ? ' wd-row-menu-item-separated' : '')}
            role="group"
            aria-label={it.label}
          >
            <span className="wd-row-menu-swatches-label">{it.label}</span>
            {it.swatches.map((sw) => (
              <button
                key={sw.key}
                type="button"
                role="menuitemradio"
                aria-checked={!!sw.current}
                aria-label={sw.label}
                title={sw.label}
                className={
                  'wd-row-menu-swatch ' + (sw.className ?? 'wd-row-menu-swatch-none') + (sw.current ? ' wd-row-menu-swatch-current' : '')
                }
                onClick={() => {
                  onClose();
                  sw.run();
                }}
              />
            ))}
          </div>
        ) : (
          <button
            key={it.label}
            type="button"
            role={it.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={it.checked}
            className={
              'wd-row-menu-item' + (it.danger ? ' wd-row-menu-item-danger' : '') + (it.separated ? ' wd-row-menu-item-separated' : '')
            }
            onClick={() => {
              onClose();
              it.run();
            }}
          >
            {it.about ? (
              <span className="wd-row-menu-words">
                {it.label}
                <span className="wd-row-menu-about">{it.about}</span>
              </span>
            ) : (
              <span>{it.label}</span>
            )}
            {it.hint && <kbd className="wd-row-menu-hint">{it.hint}</kbd>}
            {it.checked && (
              <span className="wd-row-menu-check" aria-hidden="true">
                ✓
              </span>
            )}
          </button>
        ),
      )}
      {footer && <p className="wd-row-menu-footer">{footer}</p>}
    </div>
  );
}
