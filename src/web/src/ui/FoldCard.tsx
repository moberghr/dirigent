import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon.js';

/**
 * A card with a head that folds it: a line that says what it is, and the rest once you open it (what an agent runs, a step of
 * its work). `actions` stand at the head's right and don't fold it. Its body isn't made until it is open.
 */
export function FoldCard({
  head,
  icon,
  actions,
  open,
  onToggle,
  children,
  className,
}: {
  /** Its line. Text only: it is a button's. */
  head: ReactNode;
  icon?: IconName;
  actions?: ReactNode;
  open: boolean;
  onToggle: (open: boolean) => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={['wd-card', className ?? ''].filter(Boolean).join(' ')}>
      <div className="wd-card-head">
        <button type="button" className="wd-card-fold" aria-expanded={open} onClick={() => onToggle(!open)}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} className="wd-card-mark" />
          {icon && <Icon name={icon} />}
          <span className="wd-card-title">{head}</span>
        </button>
        {actions && <span className="wd-card-actions">{actions}</span>}
      </div>
      {open && <div className="wd-card-body">{children}</div>}
    </div>
  );
}
