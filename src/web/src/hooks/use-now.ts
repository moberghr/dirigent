import { useEffect, useState } from 'react';

/**
 * The time, read again every so many milliseconds; null: it stands still. No timer runs while the page isn't seen (another
 * window, a minimized one): it is read as you come back.
 */
export function useNow(everyMs: number | null): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (everyMs === null) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const read = (): void => setNow(Date.now());
    const seen = (): void => {
      clearInterval(timer);
      if (document.hidden) return;
      read();
      timer = setInterval(read, everyMs);
    };
    seen();
    document.addEventListener('visibilitychange', seen);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [everyMs]);
  return now;
}
