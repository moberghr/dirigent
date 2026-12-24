// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useState, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ICONS } from '../../src/web/src/ui/Icon.js';
import { Menu } from '../../src/web/src/ui/Menu.js';
import { FoldCard, Icon, IconButton, PillMenu, Ring } from '../../src/web/src/ui/index.js';
import { Popover } from '../../src/web/src/ui/Popover.js';

/** The shared pieces that came with Chat: icons, a pill that opens a menu, a ring, a panel over its place, a card that folds. */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});
const render = (el: ReturnType<typeof createElement>) => act(() => root.render(el));
const $ = <E extends Element = HTMLElement>(selector: string) => container.querySelector<E>(selector);
const $$ = <E extends Element = HTMLElement>(selector: string) => [...container.querySelectorAll<E>(selector)];
const click = (el: Element) => act(() => (el as HTMLElement).click());
const press = (key: string, at: EventTarget = document.activeElement ?? window) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  act(() => void at.dispatchEvent(e));
  return e;
};
const mouseDown = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));

describe('Icon, IconButton', () => {
  it('each is one path on the 16 px grid, in the text’s colour, and says nothing to a screen reader', () => {
    for (const name of ICONS) {
      render(createElement(Icon, { name, className: 'mine' }));
      const svg = $<SVGElement>('svg')!;
      expect([svg.getAttribute('viewBox'), svg.getAttribute('aria-hidden')], name).toEqual(['0 0 16 16', 'true']);
      expect(svg.getAttribute('class')).toBe(name === 'stop' ? 'wd-icon wd-icon-full mine' : 'wd-icon mine');
      expect(svg.querySelectorAll('path')).toHaveLength(1);
      expect(svg.querySelector('path')!.getAttribute('d')).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9 .,-]+$/);
    }
  });

  it('a button that is one has its words as its name and its tooltip; what it opens is open: it looks on', () => {
    const onClick = vi.fn();
    render(createElement(IconButton, { icon: 'stop', label: 'Stop', onClick, on: true, className: 'mine' }));
    const b = $<HTMLButtonElement>('button')!;
    expect([b.getAttribute('aria-label'), b.title, b.textContent]).toEqual(['Stop', 'Stop', '']);
    expect(b.className).toBe('wd-topnav-btn wd-btn-icon wd-topnav-btn-on mine');
    click(b);
    expect(onClick).toHaveBeenCalledTimes(1);
    render(createElement(IconButton, { icon: 'stop', label: 'Stop', title: 'End its turn (Esc)', variant: 'primary', size: 'sm' }));
    expect([$('button')!.title, $('button')!.className]).toEqual([
      'End its turn (Esc)',
      'wd-btn-primary wd-btn-sm wd-btn-icon wd-btn-icon-sm',
    ]);
  });
});

describe('PillMenu', () => {
  const options = [
    { value: 'a', label: 'One', about: 'The first' },
    { value: 'b', label: 'Two' },
  ];
  type Props = ComponentProps<typeof PillMenu<string>>;
  const pill = (over: Partial<Props> = {}) => {
    const onChange = vi.fn();
    render(createElement(PillMenu<string>, { label: 'Model', options, value: 'b', onChange, ...over }));
    return onChange;
  };
  const items = () => $$<HTMLButtonElement>('[role="menuitemradio"]');

  it('says what it is and what it is now; open, the keyboard is on that one, and a pick closes it', () => {
    const onChange = pill();
    const b = $<HTMLButtonElement>('.wd-pill')!;
    expect([b.textContent, b.getAttribute('aria-label'), b.getAttribute('aria-expanded')]).toEqual(['Two', 'Model: Two', 'false']);
    click(b);
    expect(b.getAttribute('aria-expanded')).toBe('true');
    expect($('[role="menu"]')!.getAttribute('aria-label')).toBe('Model');
    expect(items().map((i) => [i.getAttribute('aria-checked'), i.textContent])).toEqual([
      ['false', 'OneThe first'],
      ['true', 'Two✓'],
    ]);
    expect(document.activeElement).toBe(items()[1]);
    press('ArrowUp');
    expect(document.activeElement).toBe(items()[0]);
    click(items()[0]);
    expect(onChange).toHaveBeenCalledExactlyOnceWith('a');
    expect($('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(b);
  });

  it('a press on it while it is open closes it, and Esc does', () => {
    pill();
    const b = $<HTMLButtonElement>('.wd-pill')!;
    click(b);
    mouseDown(b);
    click(b);
    expect($('[role="menu"]')).toBeNull();
    click(b);
    press('Escape');
    expect([$('[role="menu"]'), document.activeElement]).toEqual([null, b]);
  });

  it('a value that is no option is shown in the words given for it; none, by its name; off, it says why', () => {
    pill({ value: 'z', shown: 'old-1' });
    expect($('.wd-pill')!.textContent).toBe('old-1');
    pill({ value: null });
    expect([$('.wd-pill')!.textContent, $('.wd-pill')!.getAttribute('aria-label')]).toEqual(['Model', 'Model']);
    pill({ off: 'once it runs' });
    expect([$<HTMLButtonElement>('.wd-pill')!.disabled, $('.wd-pill')!.title]).toEqual([true, 'Model: once it runs']);
    pill({ value: 'a', next: 'Shift+Tab' });
    expect($('.wd-pill')!.title).toBe('The first (Shift+Tab for the next one)');
    pill({ options: [] });
    expect($<HTMLButtonElement>('.wd-pill')!.disabled).toBe(true);
  });
});

it('a Menu opens over its place when told to, its end at x when anchored right, and always inside the window', () => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 200, height: 120 } as DOMRect);
  const at = (over: Partial<ComponentProps<typeof Menu>>) => {
    render(
      createElement(Menu, {
        key: JSON.stringify(over),
        x: 300,
        y: 400,
        items: [{ label: 'x', run: () => {} }],
        onClose: () => {},
        ...over,
      }),
    );
    const { left, top } = $('[role="menu"]')!.style;
    return [left, top];
  };
  expect(at({})).toEqual(['300px', '400px']);
  expect(at({ up: true, anchor: 'right' })).toEqual(['100px', '280px']);
  expect(at({ up: true, y: 50 })).toEqual(['300px', '4px']);
  expect($('[role="menuitem"]')!.textContent).toBe('x');
});

it('a Ring is full by its share, never by more than all of it or less than none', () => {
  const used = (share: number) => {
    render(createElement(Ring, { used: share }));
    return $('.wd-ring-used')?.getAttribute('stroke-dasharray')?.split(' ').map(Number);
  };
  const [half, around] = used(0.5)!;
  expect(half / around).toBeCloseTo(0.5);
  const [all] = used(1.4)!;
  expect(all).toBeCloseTo(around);
  expect(used(0)).toBeUndefined();
  expect(used(-1)).toBeUndefined();
  render(createElement(Ring, { used: 0.9, tone: 'warn', className: 'mine' }));
  expect($('svg')!.getAttribute('class')).toBe('wd-ring wd-ring-warn mine');
});

describe('Popover', () => {
  /** As a page has it: a button that opens it, something else, and the panel. */
  const Page = ({ closed, heard }: { closed: () => void; heard?: () => void }) => {
    const [open, setOpen] = useState(false);
    const [other, setOther] = useState(false);
    const close = () => {
      closed();
      setOpen(false);
    };
    return createElement(
      'div',
      null,
      createElement('button', {
        ...{ id: 'opens', 'aria-haspopup': 'dialog', 'aria-expanded': open, onFocus: heard },
        onClick: () => (open ? close() : setOpen(true)),
      }),
      createElement('input', { id: 'elsewhere' }),
      open &&
        createElement(Popover, {
          ...{ key: String(other), title: other ? 'Usage' : 'Context', onClose: close, footer: 'its foot' },
          children: createElement('button', { id: 'in', onClick: () => setOther(true) }),
        }),
    );
  };
  const show = () => {
    const [closed, heard] = [vi.fn(), vi.fn()];
    render(createElement(Page, { closed, heard }));
    const opens = $<HTMLButtonElement>('#opens')!;
    act(() => opens.focus());
    click(opens);
    heard.mockClear();
    return { closed, heard, opens, panel: $('[role="dialog"]')! };
  };

  /** The focus goes back once React is through. */
  const settled = () => act(async () => {});

  it('has the keyboard as it opens, and gives it back; its name, its foot, and no hold on the page', async () => {
    const { closed, heard, opens, panel } = show();
    expect([panel.getAttribute('aria-label'), panel.getAttribute('aria-modal')]).toEqual(['Context', null]);
    expect(panel.hasAttribute('data-popover')).toBe(true);
    expect($('.wd-popover-foot')!.textContent).toBe('its foot');
    expect(document.activeElement).toBe(panel);
    expect(press('Escape').defaultPrevented).toBe(true);
    await settled();
    expect([closed.mock.calls.length, $('[role="dialog"]'), document.activeElement]).toEqual([1, null, opens]);
    // What has it back is told so: a message box offers its commands only while it is written in.
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('another one in its place takes the keyboard over, and gives it back where the first one had it from', async () => {
    const { opens } = show();
    act(() => $('#in')!.focus());
    click($('#in')!);
    await settled();
    expect(document.activeElement).toBe($('[aria-label="Usage"]'));
    press('Escape');
    await settled();
    expect(document.activeElement).toBe(opens);
  });

  it('goes on a press elsewhere, and leaves the keyboard where that put it; not on one in it, nor on its own button', async () => {
    const { closed, opens } = show();
    mouseDown($('#in')!);
    mouseDown(opens);
    expect(closed).not.toHaveBeenCalled();
    click(opens); // that one closes it itself
    expect([closed.mock.calls.length, $('[role="dialog"]')]).toEqual([1, null]);
    click(opens);
    act(() => $('#elsewhere')!.focus());
    mouseDown($('#elsewhere')!);
    await settled();
    expect([closed.mock.calls.length, document.activeElement]).toEqual([2, $('#elsewhere')]);
  });

  it('is at most as high as there is room over its place, up to the window’s edge or that of a part that cuts it off', () => {
    const parent = vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
      return this.parentElement;
    });
    let top = 500;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: this === container ? 260 : top } as DOMRect;
    });
    const roomOf = () => $('[role="dialog"]')!.style.getPropertyValue('--wd-popover-room');
    show();
    expect(roomOf()).toBe('492px');
    render(createElement('div'));
    container.style.overflowY = 'hidden';
    show();
    expect(roomOf()).toBe('232px');
    top = 300;
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(roomOf()).toBe('120px');
    parent.mockRestore();
  });

  it('stays while a dialog or a menu it opened is pressed, and its × closes it', () => {
    const { closed } = show();
    const over = document.body.appendChild(document.createElement('div'));
    over.setAttribute('aria-modal', 'true');
    mouseDown(over);
    over.remove();
    expect(closed).not.toHaveBeenCalled();
    click($('[aria-label="Close"]')!);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

it('a FoldCard has its line and what can be done with it; the rest is made only once it is open', () => {
  const [onToggle, stop, body] = [vi.fn(), vi.fn(), vi.fn(() => 'the rest')];
  const Body = () => body();
  const card = (open: boolean) =>
    createElement(FoldCard, {
      ...{ head: '2 running', icon: 'terminal' as const, open, onToggle, className: 'mine' },
      actions: createElement('button', { id: 'stop', onClick: stop }),
      children: createElement(Body),
    });
  render(card(false));
  const head = $<HTMLButtonElement>('.wd-card-fold')!;
  expect([head.textContent, head.getAttribute('aria-expanded')]).toEqual(['2 running', 'false']);
  expect(body).not.toHaveBeenCalled();
  click($('#stop')!);
  expect([stop.mock.calls.length, onToggle.mock.calls.length]).toEqual([1, 0]);
  click(head);
  expect(onToggle).toHaveBeenCalledExactlyOnceWith(true);
  render(card(true));
  expect($('.wd-card.mine .wd-card-body')!.textContent).toBe('the rest');
  click($('.wd-card-fold')!);
  expect(onToggle).toHaveBeenLastCalledWith(false);
});
