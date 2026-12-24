/** This far above and below what you see counts as near it: what is done for it then is done by the time you are there. */
const NEAR = '600px 0px';

interface Watch {
  sees: IntersectionObserver;
  waits: Map<Element, Set<() => void>>;
}
/** One for each list: thousands of items share it. */
const watches = new WeakMap<Element | Document, Watch>();

/**
 * Calls `then`, once, when `el` comes near what you see of the conversation; at once where the browser can't tell. What only
 * matters for what is seen costs nothing for the rest of a long conversation. Returned: it needs to be called no more.
 */
export function whenNear(el: Element, then: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    then();
    return () => {};
  }
  // The item and not what is in it: a browser doesn't lay that out while it is out of view (`content-visibility`).
  const item = el.closest('.wd-chat-item') ?? el;
  const list = el.closest('.wd-chat-list');
  const watch = watchOf(list);
  const all = watch.waits.get(item) ?? new Set();
  watch.waits.set(item, all.add(then));
  watch.sees.observe(item);
  return () => {
    all.delete(then);
    if (all.size || watch.waits.get(item) !== all) return;
    watch.waits.delete(item);
    watch.sees.unobserve(item);
  };
}

function watchOf(list: Element | null): Watch {
  const known = watches.get(list ?? document);
  if (known) return known;
  const waits: Watch['waits'] = new Map();
  const sees = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const all = waits.get(target);
        if (!isIntersecting || !all) continue;
        waits.delete(target);
        sees.unobserve(target);
        all.forEach((then) => then());
      }
    },
    { root: list, rootMargin: NEAR },
  );
  const watch = { sees, waits };
  watches.set(list ?? document, watch);
  return watch;
}
