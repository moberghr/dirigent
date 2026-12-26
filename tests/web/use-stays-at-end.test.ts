// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useStaysAtEnd } from '../../src/web/src/hooks/use-stays-at-end.js';

/** A box that scrolls within itself, stays at its end while something is written in it, and else keeps what you read in its place. */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LINE = 100;
const HIGH = 200;
function Box({ lines }: { lines: string[] }) {
  const { box, onScroll, onClickCapture } = useStaysAtEnd<HTMLDivElement>(lines.length, lines[0]);
  return createElement('div', { ref: box, onScroll, onClickCapture }, createElement('button', { 'aria-expanded': false }, 'more'));
}

let container: HTMLDivElement;
let root: Root;
let lines: string[];
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const box = () => container.firstElementChild as HTMLDivElement;
/** jsdom lays nothing out: each line is 100 px here, and the box 200. */
const draw = (of: string[]) => {
  lines = of;
  if (!box()) act(() => root.render(createElement(Box, { lines: [] })));
  Object.defineProperty(box(), 'scrollHeight', { configurable: true, get: () => lines.length * LINE });
  Object.defineProperty(box(), 'clientHeight', { configurable: true, get: () => HIGH });
  act(() => root.render(createElement(Box, { lines })));
};
const scrollTo = (top: number) => {
  box().scrollTop = top;
  act(() => void box().dispatchEvent(new Event('scroll', { bubbles: true })));
};

it('is at its end as it grows, not once you scrolled up, and again when you are back there', () => {
  draw(['a', 'b', 'c']);
  expect(box().scrollTop).toBe(300);
  draw(['a', 'b', 'c', 'd']);
  expect(box().scrollTop).toBe(400);
  scrollTo(50);
  draw(['a', 'b', 'c', 'd', 'e']);
  expect(box().scrollTop).toBe(50);
  scrollTo(290);
  draw(['a', 'b', 'c', 'd', 'e', 'f']);
  expect(box().scrollTop).toBe(600);
});

it('what comes in above what you read doesn’t move it', () => {
  draw(['c', 'd', 'e', 'f']);
  scrollTo(0);
  draw(['a', 'b', 'c', 'd', 'e', 'f']);
  // `c` is where it was: at the top of what you see.
  expect(box().scrollTop).toBe(200);
  // Something at the end meanwhile moves nothing, and is no part of what stands above.
  draw(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  expect(box().scrollTop).toBe(200);
  draw(['0', 'a', 'b', 'c', 'd', 'e', 'f', 'g']);
  expect(box().scrollTop).toBe(300);
});

it('what you unfold stays where it is, also at the end', () => {
  draw(['a', 'b', 'c']);
  act(() => box().querySelector('button')!.click());
  draw(['a', 'b', 'c', 'd', 'e']);
  expect(box().scrollTop).toBe(300);
});
