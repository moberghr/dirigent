import { useEffect, useSyncExternalStore } from 'react';
import { isAppThemeId, resolveAppTheme, type AppThemeId, type ResolvedAppTheme } from '../../../core/settings/app-theme.js';
import { resolveTerminalStyle, type TerminalStyle } from '../../../core/settings/terminal-style.js';
import { asTaskDesign, type TaskDesign } from '../../../core/tasks/task-board.js';
import type { SettingsWire } from '../../../core/api-types.js';
import { fetchSettings, saveSetting } from '../api/panes.js';
import { useSse } from '../api/events.js';
import { takeKeysConfig } from './keyboard.js';

/**
 * How the page looks: the app's theme (Settings → Theme, or the theme menu) and the one style every terminal on
 * the page draws with, kept outside any component. Five terminals in the deck read the settings once, not five times,
 * and the whole page restyles together when a setting is saved.
 *
 * What it knows: the settings' values once the page has read them (dirigent web; `wd` never has them), the browser's cache
 * of the app theme (localStorage `wd:theme`) and the computer's light or dark mode. In dirigent web config.json wins once it
 * is read (absent is System); until then, and always in `wd`, the cache does. The terminal takes the palette the app's
 * theme maps to unless it is given one of its own.
 *
 * It stamps the result on `<html>`: `data-theme` (the light or dark base, for every stylesheet), `data-app-theme` (a
 * named theme's own colours in tokens.css) and `--term-bg` / `--term-fg` (what the stylesheets paint around a terminal:
 * its padding, the "Connecting…" cover, the deck's slot). The boot script in index.html paints the same from the cache
 * before the first frame, so nothing flashes; in dirigent web the cache mirrors config.json for the next load.
 *
 * The Tasks board's look (`tasks.design`, `tasks.tilt`) is kept here too: a choice of look made on its page, saved in
 * config.json as the theme is, and read with the same settings.
 */

const STORAGE_KEY = 'wd:theme';
const OS_DARK = '(prefers-color-scheme: dark)';

export interface AppThemeState {
  /** The theme drawn (never `system`). */
  app: ResolvedAppTheme;
  /** What was chosen: `system` follows the computer. */
  choice: AppThemeId;
  /** The theme is a setting (config.json): this page's settings answer. False in `wd`, where this browser keeps it. */
  setting: boolean;
}

/** How the Tasks board looks: its design (default Cards) and whether sticky notes tilt (default on). */
export interface TaskBoardState {
  design: TaskDesign;
  tilt: boolean;
}

// The last settings read (null until the page has them).
let values: Record<string, unknown> | null = null;
let colors: Record<string, string> | null = null;
// This page keeps its theme in config.json: its settings answered (dirigent web, the dashboard and its diff and review pages
// alike; `wd` has none, its server says 404).
let fromSettings = false;
// Saves not answered yet, per setting (the theme, the board's design and tilt): how many, and the latest one's value. A
// read that crosses them may predate them, so the value chosen stands until the last is answered, and the page settles
// from that answer (what config.json now holds).
const pending = new Map<string, { count: number; value: unknown }>();
// The browser's cache of the app theme; null when it has none (or none that fits).
let cached: AppThemeId | null = null;
let osDark = false;
let media: MediaQueryList | null = null;

let appState: AppThemeState = { app: resolveAppTheme('system', false), choice: 'system', setting: false };
let terminal: TerminalStyle = resolveTerminalStyle({});
let board: TaskBoardState = { design: 'cards', tilt: true };
const listeners = new Set<() => void>();

// This page has asked for the settings (at its start: DashboardApp), and no read has failed since — after one, the next
// terminal to mount asks again.
let requested = false;
// A read is running (`current` ends when it and the one more asked for meanwhile, `again`, are done).
let reading = false;
let current: Promise<void> = Promise.resolve();
let again = false;

function readCache(): AppThemeId | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return isAppThemeId(v) ? v : null;
  } catch {
    return null;
  }
}

/** Remember the theme for the next load's boot script; System is no entry (the boot script follows the OS). */
function writeCache(choice: AppThemeId): void {
  cached = choice === 'system' ? null : choice;
  try {
    if (cached) localStorage.setItem(STORAGE_KEY, cached);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private mode / quota: the choice just isn't remembered by this browser */
  }
}

function onOsChange(e: MediaQueryListEvent): void {
  osDark = e.matches;
  recompute();
}

/** Read the cache and the OS mode, and follow the OS from now on. At load, and again from the test hook. */
function init(): void {
  cached = readCache();
  media?.removeEventListener('change', onOsChange);
  media = null;
  osDark = false;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  try {
    media = window.matchMedia(OS_DARK);
    osDark = media.matches;
    media.addEventListener('change', onOsChange);
  } catch {
    media = null;
  }
}

function stamp(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = appState.app.base;
  // Light and Dark are their base; a named theme has its own block in tokens.css on top of the dark one.
  if (appState.app.id === appState.app.base) delete root.dataset.appTheme;
  else root.dataset.appTheme = appState.app.id;
  root.style.setProperty('--term-bg', terminal.theme.background);
  root.style.setProperty('--term-fg', terminal.theme.foreground);
  // What the page writes over a terminal ("Connecting…", a failed start) takes its dim grey and its red from the palette.
  root.style.setProperty('--term-dim', terminal.theme.brightBlack);
  root.style.setProperty('--term-error', terminal.theme.red);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A setting as the page shows it: a save not answered yet, else the last read (undefined until read). */
function shownValue(path: string): unknown {
  const p = pending.get(path);
  return p ? p.value : values?.[path];
}

/**
 * Derive the theme, the terminal's style and the Tasks board's look from what the page knows. A part that comes out the
 * same keeps its object (so `useSyncExternalStore` sees no change, and no terminal refits for an unrelated setting);
 * only a real change is told to the subscribers, and only one of the theme or the terminal is stamped on `<html>`.
 */
function recompute(force = false): void {
  // Until the settings are read the cache paints the theme, unless a save of it is pending.
  const theme = pending.has('theme') || values ? shownValue('theme') : (cached ?? 'system');
  const choice: AppThemeId = isAppThemeId(theme) ? theme : 'system';
  const nextApp: AppThemeState = { app: resolveAppTheme(choice, osDark), choice, setting: fromSettings };
  const nextTerminal = resolveTerminalStyle(values ?? {}, colors ?? undefined, nextApp.app.terminal);
  const nextBoard: TaskBoardState = { design: asTaskDesign(shownValue('tasks.design')), tilt: shownValue('tasks.tilt') !== false };
  const appChanged = !same(nextApp, appState);
  const terminalChanged = !same(nextTerminal, terminal);
  const boardChanged = !same(nextBoard, board);
  if (appChanged) appState = nextApp;
  if (terminalChanged) terminal = nextTerminal;
  if (boardChanged) board = nextBoard;
  if (!appChanged && !terminalChanged && !boardChanged && !force) return;
  if (appChanged || terminalChanged || force) stamp();
  for (const l of listeners) l();
}

/**
 * Read the settings and take the look they give. One read at a time: a call while one runs reads once more after it
 * (whatever the number of calls), so a `settings-changed` that lands meanwhile isn't lost to the older answer.
 */
export function loadAppearance(): Promise<void> {
  if (reading) {
    again = true;
    return current;
  }
  reading = true;
  current = readUntilCurrent();
  return current;
}

/**
 * Take the settings config.json holds (a read's, or a save's answer). A setting with a save pending keeps the value
 * chosen (`pending` stands over `values` in `recompute`); the cache mirrors the theme once no save of it is pending.
 */
function take(wire: SettingsWire): void {
  fromSettings = true;
  values = wire.values;
  colors = wire.terminalColors ?? null;
  // The keys ride on the same read (one per change for the page): state/keyboard.ts resolves them.
  takeKeysConfig(wire.keys);
  recompute();
  if (!pending.has('theme')) writeCache(appState.choice);
}

/**
 * Save one of the page's look settings: the page shows `value` at once and config.json is written. The page settles
 * from the last pending save's answer; a failed save takes the value back off the page (the last read's, or a later
 * save's still pending) and reads the settings again, so the page shows what is really kept.
 */
function saveLook(path: string, value: unknown): void {
  pending.set(path, { count: (pending.get(path)?.count ?? 0) + 1, value });
  recompute();
  const answered = (): boolean => {
    const p = pending.get(path);
    if (p && --p.count > 0) return false;
    pending.delete(path);
    return true;
  };
  saveSetting(path, value).then(
    (wire) => {
      if (answered()) take(wire);
    },
    () => {
      answered();
      recompute();
      void loadAppearance();
    },
  );
}

async function readUntilCurrent(): Promise<void> {
  try {
    do {
      again = false;
      // A display preference: a failed read keeps the look the page has (the Settings page shows the error).
      const wire = await fetchSettings().catch(() => null);
      if (wire) take(wire);
      requested = !!wire;
    } while (again);
  } finally {
    // In the same step as the last `again` check: no call can land between the two and be lost.
    reading = false;
  }
}

/**
 * Setting `dictation.marker` (default on): a dictated message to an agent says it was dictated (dictation.ts
 * `DICTATED_MARKER`). Not a look, but these are the page's settings as read; until they are, its default.
 */
export function dictationMarkerOn(): boolean {
  return values?.['dictation.marker'] !== false;
}

export function getTerminalStyle(): TerminalStyle {
  return terminal;
}

export function getAppTheme(): AppThemeState {
  return appState;
}

export function subscribeAppearance(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Ask for the settings once for the page; after a failed read, the next call asks again. */
export function preloadAppearance(): void {
  if (requested) return;
  requested = true;
  void loadAppearance();
}

/**
 * Choose the app's theme. In dirigent web it is a setting: the page changes at once and config.json is written; the page
 * settles from the save's answer (the cache with it, so another tab reads config.json only once it holds the choice),
 * and a failed save reads the settings again, so the page shows what is really kept. In `wd`, which has no settings,
 * this browser remembers it.
 */
export function setAppTheme(id: AppThemeId): void {
  if (fromSettings) {
    saveLook('theme', id);
    return;
  }
  writeCache(id);
  recompute();
}

/**
 * The page's one subscription (DashboardApp; one per terminal would read twice per change). It marks the page as one
 * whose theme is a setting before any read answers. The settings are read at the page's start, so they are in before a terminal's first replay
 * and the terminal is fitted once, at the user's size, not at today's and then again; read again whenever a setting is
 * saved, and when the event stream (re)connects: a `settings-changed` sent while it was down, or a first read that
 * failed while the server was starting, isn't lost.
 */
export function useAppearanceUpdates(): void {
  useEffect(() => {
    fromSettings = true;
    recompute();
    preloadAppearance();
  }, []);
  useSse('/events', { events: { 'settings-changed': () => void loadAppearance() }, onOpen: () => void loadAppearance() });
}

/** The style to draw with. A first read that failed is asked again by the next terminal to mount. */
export function useTerminalStyle(): TerminalStyle {
  useEffect(() => preloadAppearance(), []);
  return useSyncExternalStore(subscribeAppearance, getTerminalStyle);
}

/** The app's theme drawn now, and what was chosen. */
export function useAppTheme(): AppThemeState {
  return useSyncExternalStore(subscribeAppearance, getAppTheme);
}

/** The Tasks board's look now: a save not answered yet, else the settings as read, else the defaults (Cards, tilted). */
export function getTaskBoard(): TaskBoardState {
  return board;
}

/** The Tasks board's look, redrawn when it changes (a pick on the page, Settings, another tab's save). */
export function useTaskBoard(): TaskBoardState {
  return useSyncExternalStore(subscribeAppearance, getTaskBoard);
}

/**
 * Choose the Tasks board's design or tilt (the page's Design menu). Written as `setAppTheme` is in dirigent web: the page
 * changes at once and config.json is written (`tasks.design`, `tasks.tilt`); a failed save puts the old value back. A
 * value the board already has is not saved again. The board is a page of the dashboard, whose settings always answer.
 */
export function setTaskBoard(patch: Partial<TaskBoardState>): void {
  if (patch.design !== undefined && patch.design !== board.design) saveLook('tasks.design', patch.design);
  if (patch.tilt !== undefined && patch.tilt !== board.tilt) saveLook('tasks.tilt', patch.tilt);
}

// Another tab changed the cached theme (the `storage` event only fires in OTHER documents, and only on a real change,
// so no loop). A page whose theme is a setting asks config.json (a diff page has no event stream to hear the save on);
// in `wd` the cache is the choice.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY) return;
    if (fromSettings) {
      void loadAppearance();
      return;
    }
    cached = readCache();
    recompute();
  });
}

init();
recompute(true);

/** Test hook: a fresh page — nothing read, the cache and the OS mode read again, and `<html>` stamped from them. */
export function _resetAppearance(): void {
  values = null;
  colors = null;
  fromSettings = false;
  pending.clear();
  board = { design: 'cards', tilt: true };
  requested = false;
  reading = false;
  current = Promise.resolve();
  again = false;
  listeners.clear();
  init();
  recompute(true);
}
