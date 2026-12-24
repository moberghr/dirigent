import { useEffect, useState, type RefObject } from 'react';
import { waitAfter } from '../api/chat-api.js';
import { outputShown } from '../state/chat-tasks.js';
import { useChatPage } from './use-chat-page.js';

/** What a command printed, as far as it was read. */
export interface TaskOutput {
  /** Null until it was read once. */
  text: string | null;
  /** There is more above it. */
  cut: boolean;
  /** Why it can't be read, while there is no more to show for it; null: fine. */
  error: string | null;
}

/** How often a command that runs is asked for: nobody tells the page when it prints. */
export const OUTPUT_EVERY_MS = 2000;

const selectingIn = (box: Element | null): boolean => {
  const selected = document.getSelection();
  return !!box && !!selected && !selected.isCollapsed && box.contains(selected.anchorNode);
};

/**
 * What a command prints, read again while it runs and this is seen, and once more when it ended. `box` shows it: while you select
 * something in it, it stays as it is, or what you selected would be gone.
 */
export function useTaskOutput(taskId: string, running: boolean, box: RefObject<Element | null>): TaskOutput {
  const { store, shown } = useChatPage();
  const [output, setOutput] = useState<TaskOutput>({ text: null, cut: false, error: null });

  useEffect(() => {
    if (!shown) return;
    let gone = false;
    let asking = false;
    let failed = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lookIn = (ms: number): void => {
      clearTimeout(timer);
      timer = setTimeout(() => void look(), ms);
    };
    const look = async (): Promise<void> => {
      // Hidden: it is asked once it is shown.
      if (asking || document.hidden) return;
      if (selectingIn(box.current)) return lookIn(OUTPUT_EVERY_MS);
      asking = true;
      const told = await store.view().ask({ ask: 'output', taskId });
      asking = false;
      if (gone) return;
      failed = told.ok ? 0 : failed + 1;
      setOutput((was) => {
        // One that ended may not be known any more: what it printed last is still that.
        if (!told.ok) return running || was.text === null ? { ...was, error: told.error } : was;
        const now = outputShown(told.answer);
        return was.text === now.text && was.cut === now.cut && !was.error ? was : { ...now, error: null };
      });
      if (running) lookIn(told.ok ? OUTPUT_EVERY_MS : Math.max(OUTPUT_EVERY_MS, waitAfter(failed)));
    };
    const seen = (): void => {
      if (!document.hidden) void look();
    };
    document.addEventListener('visibilitychange', seen);
    void look();
    return () => {
      gone = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [store, shown, taskId, running, box]);

  return output;
}
