import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TASK_COLORS } from '../../src/core/tasks/task-board.js';

/** The Tasks page's stylesheet: the papers' contrast, Cards and List from the theme, no shared piece restyled. */
const SRC = path.join(__dirname, '../../src/web/src');
const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const css = read('styles/pages/tasks.css').replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = read('styles/tokens.css');

/** Every `selector { declarations }` pair, innermost (a rule inside @media or @container by itself). */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] }));
/** A rule's custom properties and declarations by name. */
const decls = (body: string): Record<string, string> =>
  Object.fromEntries([...body.matchAll(/([\w-]+)\s*:\s*([^;]+);?/g)].map((m) => [m[1], m[2].trim()]));
const ruleFor = (selector: string) => {
  const r = rules.find((x) => x.selector === selector);
  expect(r, selector).toBeDefined();
  return decls(r!.body);
};

const luminance = (hex: string): number => {
  expect(hex, 'a paper and its ink are six-digit hex').toMatch(/^#[0-9a-f]{6}$/i);
  const n = parseInt(hex.slice(1), 16);
  const channel = (v: number): number => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** The custom properties every theme's block of tokens.css defines (the dark block: theme-tokens.test.ts holds the rest to it). */
const themeTokens = (() => {
  const at = tokens.indexOf(":root[data-theme='dark'] {");
  const body = tokens.slice(at, tokens.indexOf('}', at));
  return new Set([...body.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
})();

describe('Sticky notes: the six papers', () => {
  it.each(TASK_COLORS)('%s: its ink reads at 4.5:1 or better on the top, the paper and the strip', (color) => {
    const p = ruleFor(`.wd-note-${color}`);
    for (const surface of ['--note-paper-top', '--note-paper', '--note-strip']) {
      expect(contrast(p['--note-ink'], p[surface]), `${color} ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('a paper is the same in every app theme: no theme selector sets one', () => {
    for (const r of rules.filter((x) => /--note-(paper|strip|ink)/.test(x.body))) {
      expect(r.selector).not.toMatch(/data-theme|data-app-theme/);
    }
  });

  it('the menu’s swatch of each colour gets --tag from a class of the page’s own', () => {
    for (const color of TASK_COLORS) expect(ruleFor(`.wd-note-swatch-${color}`)['--tag'], color).toBeTruthy();
  });

  it('the handwriting face is a token of the shared :root block, in no theme’s, and no font is shipped', () => {
    const shared = tokens.slice(tokens.indexOf(':root {'), tokens.indexOf('}', tokens.indexOf(':root {')));
    expect(shared).toMatch(/--font-hand:\s*'Segoe Print'[^;]*cursive;/);
    expect(tokens.match(/--font-hand:/g)).toHaveLength(1);
    expect(ruleFor('.wd-task-board-sticky .wd-task-note-text')['font-family']).toBe('var(--font-hand)');
    expect(css).not.toMatch(/@font-face|url\(/);
  });
});

describe('Cards and List: the theme’s own surface and text', () => {
  /** A colour a rule sets: color, background, border, box-shadow, outline. */
  const COLOURED = /^(color|background(-color)?|border(-(top|right|bottom|left))?(-color)?|box-shadow|outline(-color)?)$/;

  it('every colour in their rules is a theme token or the note’s edge, never a colour of their own', () => {
    const own = rules.filter((r) => /wd-task-board-(cards|list)/.test(r.selector));
    expect(own.length).toBeGreaterThan(5);
    for (const r of own) {
      for (const [name, value] of Object.entries(decls(r.body))) {
        if (!COLOURED.test(name)) continue;
        expect(value, `${r.selector} ${name}`).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
        for (const v of value.matchAll(/var\((--[\w-]+)/g)) {
          expect(themeTokens.has(v[1]) || v[1] === '--note-edge', `${r.selector} ${name}: ${v[1]}`).toBe(true);
        }
      }
    }
  });

  it('the edge is the theme’s session colour, the page’s pink or the border; the pink set for the light and the dark base', () => {
    for (const color of TASK_COLORS) {
      const edge = ruleFor(`.wd-note-${color}`)['--note-edge'];
      const name = /^var\((--[\w-]+)\)$/.exec(edge)?.[1];
      expect(name === '--task-pink' || (name !== undefined && themeTokens.has(name)), `${color}: ${edge}`).toBe(true);
    }
    expect(ruleFor('.wd-tab-tasks')['--task-pink']).toMatch(/^#[0-9a-f]{6}$/i);
    expect(ruleFor(":root[data-theme='dark'] .wd-tab-tasks")['--task-pink']).toMatch(/^#[0-9a-f]{6}$/i);
    // Not a token: no theme block of tokens.css gains a property for the page.
    expect(tokens).not.toContain('--task-pink');
  });
});

describe('what the browser showed wrong', () => {
  it('List: a note’s text shows whole lines (three at most, its space above and below outside the capped box)', () => {
    const lineHeight = Number(ruleFor('.wd-task-board-list .wd-task-note')['line-height']);
    const text = ruleFor('.wd-task-board-list .wd-task-note-text');
    const cap = /^([\d.]+)em$/.exec(text['max-height'])?.[1];
    expect(cap, 'the cap is in em').toBeDefined();
    expect(Number(cap) / lineHeight).toBe(3);
    // No padding inside the cap (a padding there cuts the third line in the middle).
    expect(text.padding).toBe('0');
    expect(text['padding-top'] ?? '0').toBe('0');
    expect(text['padding-bottom'] ?? '0').toBe('0');
    expect(text['overflow-y'] ?? ruleFor('.wd-task-note-text')['overflow-y']).toBe('auto');
  });

  it('Link to a session: a row’s status icon is centred on its name’s line, by the dialog’s own class', () => {
    const name = ruleFor('.wd-task-link-row-name');
    expect(name.display).toBe('inline-flex');
    expect(name['align-items']).toBe('center');
  });
});

describe('the page’s own classes only', () => {
  it('no selector of tasks.css names a shared piece (it places them from the page’s own classes)', () => {
    const shared =
      /\.wd-(btn|row-action|link-button|topnav-btn|segmented|tab-header|tab(?![\w-])|tab-on|badge|chip|list-row|section-title|input|textarea|select|modal|row-menu)/;
    for (const r of rules) expect(r.selector, r.selector).not.toMatch(shared);
  });

  it('the old list’s rules left dashboard.css, and tasks.css loads after it', () => {
    const dashboard = read('styles/dashboard.css');
    expect(dashboard).not.toMatch(/\.wd-task-(list|row|add|text|edit|action|remove)\b/);
    const main = read('main.tsx');
    expect(main.indexOf("'./styles/pages/tasks.css'")).toBeGreaterThan(main.indexOf("'./styles/dashboard.css'"));
  });
});
