/** Its colour by what it means, as a Badge's: plain, careful, bad. */
export type RingTone = 'neutral' | 'warn' | 'danger';

const R = 6;
const AROUND = 2 * Math.PI * R;

/**
 * How full something is, as a ring the size of an icon (`used`: 0 to 1). It says nothing to a screen reader, nor how much
 * exactly: the number stands beside it, or in the words of the button it is on.
 */
export function Ring({ used, tone = 'neutral', className }: { used: number; tone?: RingTone; className?: string }) {
  const full = Math.max(0, Math.min(1, used));
  return (
    <svg
      className={['wd-ring', tone === 'neutral' ? '' : `wd-ring-${tone}`, className ?? ''].filter(Boolean).join(' ')}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <circle className="wd-ring-whole" cx="8" cy="8" r={R} />
      {/* From the top, clockwise. Nothing used: no dot of the line's round end either. */}
      {full > 0 && (
        <circle className="wd-ring-used" cx="8" cy="8" r={R} strokeDasharray={`${full * AROUND} ${AROUND}`} transform="rotate(-90 8 8)" />
      )}
    </svg>
  );
}
