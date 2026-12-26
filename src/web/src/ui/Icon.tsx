/**
 * The icons: line drawings on a 16 px grid, in the colour of the text around them (styles: ui.css, `wd-icon`). A new one is a
 * path here, drawn with the same 1.5 px line. An icon says nothing to a screen reader: what it stands on has the words.
 */
const PATHS = {
  agent:
    'M4.25 5.5h7.5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM8 5.5V3M6.25 8.5v1M9.75 8.5v1M1.5 8.25v1.5M14.5 8.25v1.5',
  'arrow-down': 'M8 3v9.75M3.75 8.5 8 12.75l4.25-4.25',
  'arrow-up': 'M8 13V3.25M3.75 7.5 8 3.25l4.25 4.25',
  at: 'M10.5 8a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zm0 0v.9a1.8 1.8 0 0 0 3.6 0V8a6.1 6.1 0 1 0-2.4 4.85',
  bookmark: 'M4.5 2.5h7a.5.5 0 0 1 .5.5v10.5L8 10.75 4 13.5V3a.5.5 0 0 1 .5-.5z',
  branch:
    'M4.5 5.5v5M4.5 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM4.5 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM11.5 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM11.5 5.5c0 2.75-3.5 2.25-6 3.75',
  check: 'M3.25 8.5 6.5 11.75l6.25-7.5',
  'chevron-down': 'M4.5 6.25 8 9.75l3.5-3.5',
  'chevron-right': 'M6.25 4.5 9.75 8l-3.5 3.5',
  clock: 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0zM8 4.75V8l2.25 1.5',
  close: 'm4 4 8 8M12 4l-8 8',
  copy: 'M6.25 5.5h6a.75.75 0 0 1 .75.75v6a.75.75 0 0 1-.75.75h-6a.75.75 0 0 1-.75-.75v-6a.75.75 0 0 1 .75-.75zM10.5 5.5V3.75A.75.75 0 0 0 9.75 3h-6a.75.75 0 0 0-.75.75v6c0 .41.34.75.75.75H5.5',
  file: 'M4 2.25h4.75L12.25 5.75v7.25a.75.75 0 0 1-.75.75H4a.75.75 0 0 1-.75-.75V3A.75.75 0 0 1 4 2.25zM8.75 2.5v3.25H12',
  folder: 'M2 4.25a1 1 0 0 1 1-1h3.1a1 1 0 0 1 .77.36l1.03 1.24H13a1 1 0 0 1 1 1v5.9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z',
  globe: 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0zM2 8h12M8 2c1.7 1.7 2.5 3.7 2.5 6S9.7 12.3 8 14C6.3 12.3 5.5 10.3 5.5 8S6.3 3.7 8 2z',
  list: 'M5.5 4.25h8M5.5 8h8M5.5 11.75h8M2.5 4.25h.01M2.5 8h.01M2.5 11.75h.01',
  mic: 'M8 2.25a2 2 0 0 1 2 2v3.5a2 2 0 0 1-4 0v-3.5a2 2 0 0 1 2-2zM3.75 7.75a4.25 4.25 0 0 0 8.5 0M8 12v2',
  open: 'M9.5 2.75h3.75V6.5M13 3 7.75 8.25M11.5 9.25v3a1 1 0 0 1-1 1H3.75a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1h3',
  pencil: 'M10.9 2.9a1.3 1.3 0 0 1 1.85 0l.35.35a1.3 1.3 0 0 1 0 1.85L5.6 12.6l-3.1.9.9-3.1zM9.5 4.3l2.2 2.2',
  picture:
    'M3 3.25h10a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-7.5a1 1 0 0 1 1-1zM2.25 11.25 5.5 8 8 10.5l1.75-1.75 4 3.5M10.5 6.25h.01',
  plug: 'M6 2.25v3.25M10 2.25v3.25M4.25 5.5h7.5V7.5a3.75 3.75 0 0 1-7.5 0zM8 11.25v2.5',
  plus: 'M8 3.25v9.5M3.25 8h9.5',
  refresh: 'M13.25 8a5.25 5.25 0 1 1-1.55-3.7M13.25 2.25v3h-3',
  search: 'M11 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM10 10l3.25 3.25',
  slash: 'M10.25 2.75 5.75 13.25',
  stop: 'M5 5h6v6H5z',
  terminal:
    'M2.75 3h10.5a.75.75 0 0 1 .75.75v8.5a.75.75 0 0 1-.75.75H2.75a.75.75 0 0 1-.75-.75v-8.5A.75.75 0 0 1 2.75 3zM4.75 6l2 2-2 2M8.25 10.25h3',
  undo: 'M5.75 2.75 2.75 5.75l3 3M3 5.75h6.5a3.5 3.5 0 0 1 0 7H6',
  warning: 'M8 2.5 14 13H2zM8 6.5v3M8 11.25h.01',
  workflow: 'M2.75 2.75h3.5v3.5h-3.5zM9.75 9.75h3.5v3.5h-3.5zM4.5 6.25v3.5a1.75 1.75 0 0 0 1.75 1.75h3.5',
} as const;

export type IconName = keyof typeof PATHS;

/** Drawn full, not as a line. */
const FULL: readonly IconName[] = ['stop'];

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      className={['wd-icon', FULL.includes(name) ? 'wd-icon-full' : '', className ?? ''].filter(Boolean).join(' ')}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export const ICONS = Object.keys(PATHS) as IconName[];
