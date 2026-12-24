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
  const [back, setBack] = useState(0);
  const place = useRef<HTMLDivElement>(null);
  const roots = session.paths.join('\n');
  const found = useMemo(() => itemsWith(items, words, roots.split('\n')), [items, words, roots]);
  const at = found.length ? found.length - 1 - (back % found.length) : -1;
  const key = found[at];
  useEffect(() => {
    const page = place.current?.closest('.wd-chat');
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
      mark(item, words);
      if (item) changed.observe(item, { childList: true, subtree: true });
    };
    go();
    return () => {
      clearTimeout(timer);
      changed.disconnect();
      mark(null, '');
    };
  }, [key, words, toItem]);
  const go = (by: number): void => setBack((n) => (n + by + found.length) % Math.max(1, found.length));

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
          setBack(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') go(e.shiftKey ? -1 : 1);
          else if (e.key === 'Escape') onClose();
          else return;
          e.preventDefault();
        }}
      />
      <span className="wd-chat-quiet" role="status">
        {words.trim() && (found.length ? `${at + 1} of ${found.length}` : hasOlder ? 'Not in what is loaded' : 'Not found')}
      </span>
      <IconButton icon="arrow-up" size="sm" label="The one before (Enter)" disabled={!found.length} onClick={() => go(1)} />
      <IconButton icon="arrow-down" size="sm" label="The next one (Shift+Enter)" disabled={!found.length} onClick={() => go(-1)} />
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
  return 'there';
}

/** The words are marked where they stand (`::highlight(wd-chat-found)`), without a change to what is there; not where the browser can't. */
function mark(item: Element | null, words: string): void {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return;
  const ranges = item ? rangesOf(item, words.replace(/[*`]/g, '').trim().toLowerCase()) : [];
  if (ranges.length) CSS.highlights.set('wd-chat-found', new Highlight(...ranges));
  else CSS.highlights.delete('wd-chat-found');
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
