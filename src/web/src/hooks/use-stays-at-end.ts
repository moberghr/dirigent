import { useCallback, useLayoutEffect, useRef, type MouseEvent, type RefObject } from 'react';

/** This close to the end is the end. */
const NEAR_END_PX = 24;

export interface StaysAtEnd<Box extends HTMLElement> {
  box: RefObject<Box | null>;
  onScroll: () => void;
  /** What you unfold in it stays where it is: you want to read it, not what comes after it. */
  onClickCapture: (e: MouseEvent) => void;
}

/**
 * A box that scrolls within itself and is at its end while something is written in it, until you scroll up. `grown`: changes when
 * there is more in it; what its first element grows by itself (something unfolded in it) is seen too. `first`: what stands at its
 * start. Another one there: something came in above, and what you read keeps its place. For a box without the browser's own
 * scroll anchoring (`overflow-anchor: none`): two would move it twice, and the browser's does nothing at the very top.
 */
export function useStaysAtEnd<Box extends HTMLElement>(grown: unknown, first?: string): StaysAtEnd<Box> {
  const box = useRef<Box>(null);
  const stays = useRef(true);
  /** From the top of what you see to the end of it all. */
  const below = useRef(0);
  const wasFirst = useRef(first);

  const settle = useCallback(() => {
    const el = box.current;
    if (!el) return;
    if (stays.current) el.scrollTop = el.scrollHeight;
    below.current = el.scrollHeight - el.scrollTop;
  }, []);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && wasFirst.current !== first && !stays.current) el.scrollTop = el.scrollHeight - below.current;
    wasFirst.current = first;
    settle();
  }, [settle, grown, first]);

  useLayoutEffect(() => {
    const content = box.current?.firstElementChild;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(settle);
    sizes.observe(content);
    return () => sizes.disconnect();
  }, [settle]);

  return {
    box,
    onScroll: useCallback(() => {
      const el = box.current;
      if (!el) return;
      below.current = el.scrollHeight - el.scrollTop;
      stays.current = below.current - el.clientHeight < NEAR_END_PX;
    }, []),
    onClickCapture: useCallback((e) => {
      if ((e.target as Element).closest('[aria-expanded]')) stays.current = false;
    }, []),
  };
}
