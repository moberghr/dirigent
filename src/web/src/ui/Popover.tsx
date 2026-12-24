import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { IconButton } from './index.js';

/** Between its top edge and what is over it. */
const EDGE_PX = 8;
/** It is never lower than this: its head and a line or two. */
const LEAST_PX = 120;
/** Where the focus goes back to, handed on when another one opens as this one goes. */
let goesBackTo: Element | null = null;

/**
 * A panel that opens over what it belongs to: the message box's menus (context, MCP servers…). It stands on the top edge of
 * its container (which is `position: relative`), as wide as that and at most as high as there is room, and scrolls within
 * itself. The page behind it stays as it was, and its shortcuts work (`data-popover`, state/modal-open.ts): for a question
 * that must be answered first, a Dialog.
 *
 * Esc, its × and a press outside it close it; not a press on the button that opened it (one with `aria-haspopup="dialog"` and
 * `aria-expanded`), which closes it itself. The focus goes into it on opening, and back where it was.
 */
export function Popover({
  title,
  children,
  footer,
  onClose,
  className,
}: {
  title: string;
  children: ReactNode;
  /** Its buttons, on the right. */
  footer?: ReactNode;
  onClose: () => void;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  useLayoutEffect(() => {
    const el = box.current;
    const before = goesBackTo ?? document.activeElement;
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
    return () => {
      if (document.activeElement !== document.body && !el?.contains(document.activeElement)) return;
      goesBackTo = before;
      // Not while React still changes the page: it hears of no focus then, nor would what waits for one.
      queueMicrotask(() => {
        goesBackTo = null;
        if (document.activeElement === document.body && before instanceof HTMLElement && before.isConnected)
          before.focus({ preventScroll: true });
      });
    };
  }, []);

  // The room there is ends at the window's edge, or where a part of the page around it cuts off: on a low page its head would go first.
  useLayoutEffect(() => {
    const el = box.current;
    const place = el?.offsetParent;
    if (!el || !place) return;
    const fit = (): void => {
      let edge = 0;
      for (let at = place.parentElement; at; at = at.parentElement)
        if (getComputedStyle(at).overflowY !== 'visible') edge = Math.max(edge, at.getBoundingClientRect().top);
      const room = place.getBoundingClientRect().top - edge - EDGE_PX;
      el.style.setProperty('--wd-popover-room', `${Math.max(LEAST_PX, Math.floor(room))}px`);
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  useEffect(() => {
    const away = (e: MouseEvent): void => {
      const at = e.target as Element;
      // A dialog, or a menu, that was opened from it is in front of it.
      if (box.current?.contains(at) || at.closest?.('[aria-haspopup="dialog"][aria-expanded="true"], [role="menu"], [aria-modal="true"]'))
        return;
      close.current();
    };
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, []);

  return (
    <div
      ref={box}
      className={['wd-popover', className ?? ''].filter(Boolean).join(' ')}
      role="dialog"
      data-popover
      aria-label={title}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <header className="wd-popover-head">
        <h2>{title}</h2>
        <IconButton icon="close" label="Close" size="sm" onClick={onClose} />
      </header>
      <div className="wd-popover-body">{children}</div>
      {footer && <footer className="wd-popover-foot">{footer}</footer>}
    </div>
  );
}
