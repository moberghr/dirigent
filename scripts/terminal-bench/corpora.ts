/**
 * What the terminal benchmarks feed a terminal: made-up output of the kinds a session's terminal gets, the same bytes
 * every time. Shared by terminal-engines.ts (the host's screen copies) and others-page.ts (whole terminals in a page),
 * so nothing here may need Node.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pieces of `size` characters, never between a surrogate pair. */
export function chunked(s: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length;) {
    let end = Math.min(s.length, i + size);
    if (end < s.length && s.charCodeAt(end - 1) >= 0xd800 && s.charCodeAt(end - 1) <= 0xdbff) end++;
    out.push(s.slice(i, end));
    i = end;
  }
  return out;
}

const WORDS = (
  'compile link resolve cache module bundle worker session socket render parse emit queue flush retry timeout ' +
  'watch lint test deploy build target config schema router handler token stream buffer frame chunk batch'
).split(' ');
const word = (r: () => number) => WORDS[Math.floor(r() * WORDS.length)];
const words = (r: () => number, n: number) => Array.from({ length: n }, () => word(r)).join(' ');
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function buildLogLine(i: number, r: () => number): string {
  const levels: [string, number][] = [
    ['INFO', 34],
    ['WARN', 33],
    ['ERROR', 31],
    ['DEBUG', 90],
  ];
  const [lvl, col] = levels[Math.floor(r() * 4)];
  const ts = `\x1b[38;5;${240 + (i % 16)}m${pad(i % 24)}:${pad(i % 60)}:${pad((i * 7) % 60)}.${pad(Math.floor(r() * 1000), 3)}\x1b[0m`;
  const rgb = `\x1b[38;2;${Math.floor(r() * 256)};${Math.floor(r() * 256)};${Math.floor(r() * 256)}m`;
  const file = `${rgb}src/${word(r)}/${word(r)}.ts:${Math.floor(r() * 900)}\x1b[0m`;
  const mark = ['', ' ✓', ' ⚠️', ' 🚀', ' ✅'][Math.floor(r() * 5)];
  const tree = r() < 0.15 ? `${r() < 0.5 ? '├── ' : '└── '}` : r() < 0.1 ? '│   ' : '';
  const bg = r() < 0.1 ? `\x1b[48;5;${16 + Math.floor(r() * 216)}m` : '';
  return `${ts} \x1b[1;${col}m${lvl.padEnd(5)}\x1b[0m ${file} ${tree}${bg}${words(r, 4 + Math.floor(r() * 12))}${mark}\x1b[0m\r\n`;
}

export function buildLog(bytes: number, lines?: number): string {
  const r = mulberry32(1);
  const out: string[] = [];
  let n = 0;
  for (let i = 0; lines === undefined ? n < bytes : i < lines; i++) {
    const l = buildLogLine(i, r);
    out.push(l);
    n += l.length;
  }
  return out.join('');
}

function plain(bytes: number): string {
  const r = mulberry32(2);
  const out: string[] = [];
  let n = 0;
  while (n < bytes) {
    const l = `${words(r, 40 + Math.floor(r() * 50))}\r\n`;
    out.push(l);
    n += l.length;
  }
  return out.join('');
}

function agentRedraw(bytes: number): string {
  const r = mulberry32(3);
  const spin = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
  const N = 20;
  const out: string[] = ['\r\n'.repeat(30)];
  let n = 0;
  for (let f = 0; n < bytes; f++) {
    const lines: string[] = [];
    for (let i = 0; i < N; i++) {
      const colour =
        i % 3 === 0 ? `\x1b[38;2;${100 + ((f + i) % 150)};${120 + i * 5};${200 - i * 4}m` : `\x1b[38;5;${30 + ((f + i) % 200)}m`;
      const head = i === N - 1 ? `\x1b[1;36m${spin[f % spin.length]}\x1b[0m ` : '  ';
      lines.push(`${head}${colour}${words(r, 6 + (i % 9))} ${(f * 17 + i) % 1000}\x1b[0m`);
    }
    const frame =
      '\x1b[?2026h' +
      `\x1b[2K\x1b[1A`.repeat(N) +
      '\x1b[2K\x1b[G' +
      lines.join('\r\n') +
      `\r\n\x1b[2m(esc to interrupt · ${f}s)\x1b[0m` +
      '\x1b[?2026l';
    out.push(frame);
    n += frame.length;
  }
  return out.join('');
}

function tui(bytes: number, cols: number, rows: number): string {
  const r = mulberry32(4);
  const out: string[] = ['\x1b[?1049h\x1b[2J\x1b[?25l'];
  let n = 0;
  for (let f = 0; n < bytes; f++) {
    const parts: string[] = [];
    for (let y = 1; y < rows; y++) {
      const hot = (y + f) % rows;
      const body = `${words(r, 18)} ${'.'.repeat(cols)}`.slice(0, cols - 12).padEnd(cols - 12);
      const bar = `\x1b[38;2;${(y * 5) % 256};${200 - y};${(f * 3) % 256}m${'█'.repeat(1 + (hot % 10))}\x1b[0m`;
      const sel = y === (f % (rows - 1)) + 1 ? '\x1b[7m' : '\x1b[0m';
      parts.push(`\x1b[${y};1H${sel}${body}\x1b[0m ${bar}${' '.repeat(10 - (1 + (hot % 10)))}\x1b[K`);
    }
    parts.push(`\x1b[${rows};1H\x1b[7m ${('frame ' + f).padEnd(cols - 1)}\x1b[0m`);
    const frame = parts.join('');
    out.push(frame);
    n += frame.length;
  }
  return out.join('');
}

function unicodeText(bytes: number): string {
  const r = mulberry32(5);
  const pieces = [
    '日本語のテキストと中文字符串，한국어 문장입니다。',
    '👨‍👩‍👧‍👦 👩🏽‍💻 🏳️‍🌈 ❤️ ✔️ ☺️ 🚀 👍🏿 🇭🇷🇯🇵',
    'é ä ñ Z͑ͫ̓ͪ̂ͫ̽ ū́',
    'Ｆｕｌｌｗｉｄｔｈ ｔｅｘｔ ａｎｄ ｈａｌｆ－ｗｉｄｔｈ ｶﾀｶﾅ',
    '├── src │ └── lib ─┼─ ┌──┐ ░▒▓█',
    'Ελληνικά, русский, العربية, עברית, हिन्दी',
  ];
  const out: string[] = [];
  let n = 0;
  while (n < bytes) {
    let l = '';
    const k = 4 + Math.floor(r() * 8);
    for (let i = 0; i < k; i++) l += `${pieces[Math.floor(r() * pieces.length)]} `;
    if (r() < 0.3) l = `\x1b[38;5;${Math.floor(r() * 256)}m${l}\x1b[0m`;
    l += '\r\n';
    out.push(l);
    n += l.length;
  }
  return out.join('');
}

/** Lines of `make` until there are `bytes` characters of them. */
function linesOf(bytes: number, seed: number, make: (r: () => number, i: number) => string): string {
  const r = mulberry32(seed);
  const out: string[] = [];
  for (let n = 0, i = 0; n < bytes; i++) {
    const l = make(r, i);
    out.push(l);
    n += l.length;
  }
  return out.join('');
}

const HAN =
  '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经';
const HANGUL = '가나다라마바사아자차카타파하한글문장입니다테스트빌드완료';

/** Chinese and Korean prose: every character two cells wide. */
const cjk = (bytes: number): string =>
  linesOf(bytes, 6, (r) => {
    const from = r() < 0.7 ? HAN : HANGUL;
    let l = '';
    for (let i = 0, n = 30 + Math.floor(r() * 60); i < n; i++) l += r() < 0.08 ? '，' : from[Math.floor(r() * from.length)];
    return `${l}。\r\n`;
  });

/** A foreground and a background of its own for every cell (chafa, a gradient, lolcat). */
const trueColour = (bytes: number, cols: number): string =>
  linesOf(bytes, 7, (r, i) => {
    let l = '';
    for (let x = 0; x < cols; x++)
      l += `\x1b[38;2;${(x * 3 + i) % 256};${(i * 5) % 256};${Math.floor(r() * 256)};48;2;${(i + x) % 256};${x % 256};90m▀`;
    return `${l}\x1b[0m\r\n`;
  });

/** Lines with OSC 8 links in them (ls --hyperlink, an agent's file links). */
const links = (bytes: number): string =>
  linesOf(bytes, 8, (r, i) => {
    let l = '';
    for (let k = 0; k < 4; k++) {
      const file = `src/${word(r)}/${word(r)}-${i % 500}.ts`;
      l += `\x1b]8;;file:///repo/${file}\x1b\\${file}\x1b]8;;\x1b\\ ${word(r)} `;
    }
    return `${l}\r\n`;
  });

/** Lines inserted and deleted inside a scroll region (vim, less, tmux): the screen moved by the terminal, not redrawn. */
function scrollRegions(bytes: number, rows: number): string {
  const top = 3;
  const bottom = rows - 3;
  return (
    `\x1b[?1049h\x1b[2J\x1b[${top};${bottom}r` +
    linesOf(bytes, 9, (r, i) =>
      i % 40 < 20
        ? `\x1b[${top};1H\x1b[L\x1b[3${1 + (i % 6)}m${words(r, 9)}\x1b[0m`
        : i % 40 < 30
          ? `\x1b[${top + 4};1H\x1b[2M\x1b[${bottom - 1};1H${words(r, 9)}\r\n${words(r, 6)}`
          : `\x1b[${bottom};1H\n${words(r, 12)}`,
    )
  );
}

export type CorpusName =
  'build-log' | 'plain' | 'agent-redraw' | 'tui' | 'unicode' | 'cjk' | 'true-colour' | 'links' | 'scroll-regions' | 'tiny-writes';
export const CORPUS_NAMES: readonly CorpusName[] = [
  'build-log',
  'plain',
  'agent-redraw',
  'tui',
  'unicode',
  'cjk',
  'true-colour',
  'links',
  'scroll-regions',
  'tiny-writes',
];

export function corpus(name: CorpusName, bytes: number, cols: number, rows: number): string {
  switch (name) {
    case 'build-log':
      return buildLog(bytes);
    case 'plain':
      return plain(bytes);
    case 'agent-redraw':
      return agentRedraw(bytes);
    case 'tui':
      return tui(bytes, cols, rows);
    case 'unicode':
      return unicodeText(bytes);
    case 'cjk':
      return cjk(bytes);
    case 'true-colour':
      return trueColour(bytes, cols);
    case 'links':
      return links(bytes);
    case 'scroll-regions':
      return scrollRegions(bytes, rows);
    case 'tiny-writes':
      // A tenth of the others' size: the same redraws, one 64-character write at a time (chunksOf).
      return agentRedraw(bytes / 10);
  }
}
