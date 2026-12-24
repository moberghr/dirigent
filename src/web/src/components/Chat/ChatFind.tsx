import { useEffect, useMemo, useRef, useState } from 'react';
import { useChatPage, useChatPart } from '../../hooks/use-chat-page.js';
import { itemsWith } from '../../state/chat-items.js';
import { IconButton, Input } from '../../ui/index.js';

/** A line that isn't drawn yet (a long conversation, just opened) is looked for again after this long. */
const NOT_YET_MS = 150;

/** Find words in the conversation, as far as it is loaded (Ctrl+F while you are in Chat): the newest place first, Enter goes up. */
export function ChatFind({ onClose }: { onClose: () => void }) {
  const { toItem, session } = useChatPage();
  const { items, hasOlder } = useChatPart((chat) => ({ items: chat.items, hasOlder: chat.hasOlder }));
  const [words, setWords] = useState('');
  /** The item you went to: it stays that one, whatever comes. Another object each time you go, also to the same one. */
  const [went, setWent] = useState<{ to?: string }>();
  const place = useRef<HTMLDivElement>(null);
  const roots = session.paths.join('\n');
  const found = useMemo(() => itemsWith(items, words, roots.split('\n')), [items, words, roots]);
  const at = went?.to === undefined ? -1 : found.indexOf(went.to);
  // Other words: to the newest that has them. What comes later never takes you there by itself: you may be reading elsewhere.
  if (!went) setWent({ to: found.at(-1) });
  useEffect(() => {
    const page = place.current?.closest('.wd-chat');
    const key = went?.to;
    if (key === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    // Its code gets its colours, and its files their links, a moment after it is shown: other elements, to be marked again.
    const changed = new MutationObserver(() => mark(itemIn(page, key), words));
    const go = (): void => {
      const is = showItem(page, key, toItem);
      if (is !== 'there') {
        timer = setTimeout(go, is === 'opened' ? 0 : NOT_YET_MS);
        return;
      }
      const item = itemIn(page, key);
      const [first] = mark(item, words);
      if (first) bringIntoView(first);
      if (item) changed.observe(item, { childList: true, subtree: true });
    };
    go();
    return () => {
      clearTimeout(timer);
      changed.disconnect();
      mark(null, '');
    };
  }, [went, words, toItem]);
  const go = (by: number): void => {
    const from = at < 0 && by < 0 ? 0 : at;
    setWent({ to: found[(from + by + found.length) % found.length] });
  };

  return (
    <div className="wd-chat-find" role="search" ref={place}>
      <Input
        compact
        autoFocus
        aria-label="Find in the conversation"
        placeholder="Find in the conversation"
        value={words}
        onChange={(e) => {
          setWords(e.target.value);
          setWent(undefined);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') go(e.shiftKey ? 1 : -1);
          else if (e.key === 'Escape') onClose();
          else return;
          e.preventDefault();
        }}
      />
      <span className="wd-chat-quiet" role="status">
        {words.trim() &&
          (at >= 0
            ? `${at + 1} of ${found.length}`
            : found.length
              ? `${found.length} found`
              : hasOlder
                ? 'Not in what is loaded'
                : 'Not found')}
      </span>
      <IconButton icon="arrow-up" size="sm" label="The one before (Enter)" disabled={!found.length} onClick={() => go(-1)} />
      <IconButton icon="arrow-down" size="sm" label="The next one (Shift+Enter)" disabled={!found.length} onClick={() => go(1)} />
      <IconButton icon="close" size="sm" label="Close the search" onClick={onClose} />
    </div>
  );
}

/** The conversation's own lines: not those of a subagent's, whose keys can be the same. */
const linesIn = (page: Element | null | undefined): HTMLElement[] =>
  [...(page?.querySelector('.wd-chat-messages')?.children ?? [])].filter((el) => el instanceof HTMLElement);

/** The line that shows this item: its own, or the run it is folded into. */
const lineOf = (page: Element | null | undefined, key: string): HTMLElement | undefined =>
  linesIn(page).find((el) => el.dataset.key === key || el.dataset.holds?.split(' ').includes(key));

const itemIn = (page: Element | null | undefined, key: string): HTMLElement | null => {
  const line = lineOf(page, key);
  return (line?.dataset.holds && line.querySelector<HTMLElement>(`[data-key="${key}"]`)) || line || null;
};

/** `opened`: it is in a run, or it is what was thought. That unfolds first, and is shown the next time. */
function showItem(page: Element | null | undefined, key: string, toItem: (key: string) => boolean): 'there' | 'opened' | 'not yet' {
  const line = lineOf(page, key);
  if (!toItem(line?.dataset.key ?? key)) return 'not yet';
  const item = itemIn(page, key);
  for (const folded of [line?.dataset.holds ? line : null, item?.querySelector('.wd-chat-thinking')]) {
    const fold = folded?.querySelector<HTMLElement>('[aria-expanded]');
    if (fold?.getAttribute('aria-expanded') !== 'false') continue;
    fold.click();
    return 'opened';
  }
  if (item !== line) item?.scrollIntoView?.({ block: 'center' });
  // As your click on it: a call stays a line of its own while its agent goes on (ChatMessages, `onTouch`).
  line?.click();
  return 'there';
}

/**
 * The words are marked where they stand (`::highlight(wd-chat-found)`), without a change to what is there; not where the browser
 * can't. Returned: their places.
 */
function mark(item: Element | null, words: string): Range[] {
  const ranges = item ? rangesOf(item, words.replace(/[*`]/g, '').trim().toLowerCase()) : [];
  if (typeof Highlight !== 'undefined' && CSS.highlights) {
    if (ranges.length) CSS.highlights.set('wd-chat-found', new Highlight(...ranges));
    else CSS.highlights.delete('wd-chat-found');
  }
  return ranges;
}

/** In the middle of the window its item can be too high for that, and so can an output for its box: these go on to the words. */
function bringIntoView(place: Range): void {
  const from = place.startContainer.parentElement;
  for (const box of [from?.closest('.wd-chat-pre'), from?.closest('.wd-chat-list')]) {
    const at = place.getBoundingClientRect?.();
    if (!box || !at) continue;
    const { top, bottom } = box.getBoundingClientRect();
    if (at.top < top || at.bottom > bottom) box.scrollTop += (at.top + at.bottom - top - bottom) / 2;
  }
}

/** Where these words stand in it, also when they run over several elements (`npm <b>test</b>`). */
function rangesOf(item: Element, words: string): Range[] {
  const texts: Array<{ node: Node; from: number }> = [];
  let all = '';
  const walk = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    texts.push({ node, from: all.length });
    all += node.nodeValue ?? '';
  }
  const lower = all.toLowerCase();
  // In a few languages a letter has another length in lower case: the places would be wrong.
  if (!words || lower.length !== all.length) return [];
  const ranges: Range[] = [];
  const place = (at: number) => {
    const { node, from } = texts.filter((t) => t.from <= at).at(-1)!;
    return [node, at - from] as const;
  };
  for (let at = lower.indexOf(words); at >= 0; at = lower.indexOf(words, at + words.length)) {
    const range = document.createRange();
    range.setStart(...place(at));
    const [node, offset] = place(at + words.length - 1);
    range.setEnd(node, offset + 1);
    ranges.push(range);
  }
  return ranges;
}
