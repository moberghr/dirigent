// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { whenNear } from '../../src/web/src/hooks/use-near.js';

/** A browser's IntersectionObserver, told by the test what comes near. jsdom has none. */
class FakeObserver {
  static all: FakeObserver[] = [];
  readonly watched = new Set<Element>();
  constructor(
    private readonly tell: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void,
    readonly options: { root: Element | null; rootMargin: string },
  ) {
    FakeObserver.all.push(this);
  }
  observe = (el: Element) => void this.watched.add(el);
  unobserve = (el: Element) => void this.watched.delete(el);
  comes = (target: Element, isIntersecting = true) => this.tell([{ target, isIntersecting }]);
}

let list: HTMLElement;
const [item, text, other] = ['.wd-chat-item', '.words', '.wd-chat-item + .wd-chat-item'].map((s) => () => list.querySelector(s)!);
beforeEach(() => {
  FakeObserver.all = [];
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  document.body.innerHTML =
    '<div class="wd-chat-list"><div class="wd-chat-item"><p class="words"></p></div><div class="wd-chat-item"></div></div>';
  list = document.querySelector('.wd-chat-list')!;
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('whenNear', () => {
  it('once its item comes near, and only once; one observer for all of a list', () => {
    const [a, b, c] = [vi.fn(), vi.fn(), vi.fn()];
    whenNear(text(), a);
    whenNear(item(), b);
    whenNear(other(), c);
    expect(FakeObserver.all).toHaveLength(1);
    const [sees] = FakeObserver.all;
    expect(sees.options.root).toBe(list);
    expect([...sees.watched]).toEqual([item(), other()]);

    sees.comes(item(), false);
    expect(a).not.toHaveBeenCalled();
    sees.comes(item());
    sees.comes(item());
    expect([a, b, c].map((f) => f.mock.calls.length)).toEqual([1, 1, 0]);
    expect([...sees.watched]).toEqual([other()]);
  });

  it('one that is gone before then isn’t called, and its item is watched only as long as another waits for it', () => {
    const [a, b] = [vi.fn(), vi.fn()];
    const gone = [whenNear(item(), a), whenNear(text(), b)];
    const [sees] = FakeObserver.all;
    gone[0]();
    expect(sees.watched.has(item())).toBe(true);
    gone[1]();
    expect(sees.watched.size).toBe(0);
    sees.comes(item());
    expect([a, b].map((f) => f.mock.calls.length)).toEqual([0, 0]);

    // Asked for again: watched again, and the one from before takes nothing of it away.
    whenNear(item(), a);
    gone[1]();
    sees.comes(item());
    expect(a).toHaveBeenCalledTimes(1);
  });

  it('at once where the browser can’t tell', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const then = vi.fn();
    whenNear(item(), then)();
    expect(then).toHaveBeenCalledTimes(1);
  });
});
