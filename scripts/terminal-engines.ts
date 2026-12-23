/**
 * xterm or libghostty-vt? Measures the PTY host's two screen copies (`ScreenMirror`, @xterm/headless, and
 * `GhosttyMirror`, libghostty-vt's wasm build) on identical input, built directly (not through
 * WORK_TERMINAL_ENGINE):
 *
 *   1 throughput   — MiB/s and CPU time over ten corpora (build log, plain text, an Ink agent's redraws, a full-screen
 *                    TUI, Unicode, CJK, a colour per cell, OSC 8 links, scroll regions, many tiny writes) on three grid
 *                    sizes; fresh mirror per run, warm-up first, the engines' order turned round every run
 *   2 snapshot     — time and size at 0 / 200 / 1000 / 2000 / 5000 lines of scrollback, and on the alternate screen: the
 *                    first after output (what an attach pays), and one taken again with nothing written since
 *   3 resize       — a grid made narrower and wider again with 2,000 lines of scrollback to wrap anew
 *   4 memory       — RSS and heap per mirror (1, 20 and 50), each case in a child process after gc
 *   5 construction — create + dispose, and the first (cold, wasm compile included) mirror in a fresh child
 *   6 loop stalls  — the longest write and the longest event-loop delay while feeding a build log (one loop runs
 *                    every session)
 *   7 fidelity     — each snapshot replayed into a fresh xterm.js terminal (Unicode 11, as the browser) against the
 *                    engine's own screen, and the engines' screens against xterm's (trailing spaces ignored)
 *
 *   npx tsx scripts/terminal-engines.ts [--out .bench] [--quick] [--only throughput,snapshot,…]
 *           [--also <ghostty-vt-1.0.1.wasm>,<ghostty-vt-1.1.0-small.wasm>,…]
 *
 * `--also` adds other builds of the library as engines of their own (named after the file): each gets a copy of
 * src/core under <out>/engines/ with that module in place of the shipped one. An older module is in git history:
 * `git show <commit>:vendor/libghostty-vt/ghostty-vt-1.0.1.wasm > <somewhere>/ghostty-vt-1.0.1.wasm`.
 *
 * Writes <out>/terminal-engines.json and prints a compact table. `--quick` shrinks everything (smoke test).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import v8 from 'node:v8';
import vm from 'node:vm';
import xtermHeadless from '@xterm/headless';
import xtermUnicode11 from '@xterm/addon-unicode11';
import { GhosttyMirror } from '../src/core/pty/ghostty-mirror.js';
import type { TerminalMirror } from '../src/core/pty/mirror.js';
import { REPLAY_SCROLLBACK } from '../src/core/pty/scrollback.js';
import { ScreenMirror } from '../src/core/pty/screen-mirror.js';
import { buildLog, chunked, corpus, CORPUS_NAMES, type CorpusName } from './terminal-bench/corpora.js';

const { Terminal } = xtermHeadless;
const { Unicode11Addon } = xtermUnicode11;

/** 'xterm', 'ghostty' (the module shipped), and the name of each file given with --also. */
type EngineName = string;
const ENGINES: EngineName[] = ['xterm', 'ghostty'];
type PerEngine<T> = Record<EngineName, T>;
const perEngine = <T>(value: (e: EngineName) => T): PerEngine<T> => Object.fromEntries(ENGINES.map((e) => [e, value(e)]));

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const arg = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const QUICK = flag('quick');
const OUT = path.resolve(arg('out', '.bench'));

const CHUNK = 16 * 1024;
const COLS = 200;
const ROWS = 50;
const MIB = 1024 * 1024;

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

type MirrorClass = new (cols: number, rows: number, scrollback: number) => TerminalMirror;
const CLASSES: Record<EngineName, MirrorClass> = { xterm: ScreenMirror, ghostty: GhosttyMirror };
const make = (engine: EngineName, cols: number, rows: number, scrollback: number): TerminalMirror =>
  new CLASSES[engine](cols, rows, scrollback);

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALSO = arg('also', '').split(',').filter(Boolean);

/**
 * Another build of the library as an engine: the binding finds its module by name and refuses another version's, so it
 * gets a copy of src/core with that version written in and the module beside it (its imports still find node_modules).
 */
async function addBuild(file: string): Promise<void> {
  const name = path.basename(file, '.wasm').replace(/^ghostty-vt-/, 'ghostty-');
  const version = /(\d+\.\d+\.\d+)/.exec(name)?.[1];
  if (!version) throw new Error(`${file}: no version in its name`);
  const dir = path.join(OUT, 'engines', name);
  const binding = path.join(dir, 'src/core/pty/ghostty/wasm-core.ts');
  if (!arg('child', '')) {
    fs.cpSync(path.join(REPO, 'src/core'), path.join(dir, 'src/core'), { recursive: true });
    const source = fs.readFileSync(binding, 'utf-8');
    fs.writeFileSync(binding, source.replace(/LIBRARY_VERSION = '[^']+'/, `LIBRARY_VERSION = '${version}'`));
    fs.mkdirSync(path.join(dir, 'vendor/libghostty-vt'), { recursive: true });
    fs.copyFileSync(file, path.join(dir, `vendor/libghostty-vt/ghostty-vt-${version}.wasm`));
  }
  const m = (await import(pathToFileURL(path.join(dir, 'src/core/pty/ghostty-mirror.ts')).href)) as { GhosttyMirror: MirrorClass };
  CLASSES[name] = m.GhosttyMirror;
  ENGINES.push(name);
}

/** `gc()` without needing --expose-gc on the parent. */
const gc: () => void =
  typeof globalThis.gc === 'function'
    ? globalThis.gc
    : (() => {
        v8.setFlagsFromString('--expose-gc');
        const f: unknown = vm.runInNewContext('gc');
        return typeof f === 'function' ? () => void f() : () => {};
      })();

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
const stats = (xs: number[]) => ({
  median: r2(median(xs)),
  min: r2(Math.min(...xs)),
  max: r2(Math.max(...xs)),
  runs: xs.length,
  values: xs.map(r2),
});

/** Who goes when: one place later every other run, and that run turned round, so no engine always follows another. */
function order(i: number): EngineName[] {
  const from = (i >> 1) % ENGINES.length;
  const turned = [...ENGINES.slice(from), ...ENGINES.slice(0, from)];
  return i % 2 === 0 ? turned : turned.reverse();
}

const parsed = (m: TerminalMirror, data: string) => new Promise<void>((res) => m.write(data, res));
async function feed(m: TerminalMirror, chunks: string[]): Promise<void> {
  for (const c of chunks) await parsed(m, c);
}
async function timedFeed(m: TerminalMirror, chunks: string[]): Promise<number> {
  const t0 = performance.now();
  await feed(m, chunks);
  return performance.now() - t0;
}
const TINY = 64;
const chunksOf = (name: CorpusName, text: string) => chunked(text, name === 'tiny-writes' ? TINY : CHUNK);
/** Every chunk written at once, then the last one awaited: how the host feeds it (PTY reads don't wait for a parse). */
async function timedPipelined(m: TerminalMirror, chunks: string[]): Promise<number> {
  const t0 = performance.now();
  const last = chunks.length - 1;
  for (let i = 0; i < last; i++) m.write(chunks[i]);
  await parsed(m, chunks[last]);
  return performance.now() - t0;
}

// ---------------------------------------------------------------------------------------------------------------
// Sizes

const BYTES = QUICK ? 512 * 1024 : 6 * MIB;
const FIDELITY_BYTES = QUICK ? 128 * 1024 : 1 * MIB;
const RUNS = QUICK ? 2 : 7;
const SNAP_REPS = QUICK ? 3 : 15;
const RESIZE_REPS = QUICK ? 2 : 10;
const CONSTRUCT_REPS = QUICK ? 10 : 50;
const MEM_REPEATS = QUICK ? 1 : 3;
const MEM_MIRRORS = QUICK ? [1, 5] : [1, 20, 50];
const COLD_REPEATS = QUICK ? 2 : 7;
const STALL_RUNS = QUICK ? 1 : 5;
const SCROLL_LINES = 5100;

// ---------------------------------------------------------------------------------------------------------------
// 1 Throughput

interface ThroughputCase {
  corpus: CorpusName;
  cols: number;
  rows: number;
}
const GRIDS: readonly [cols: number, rows: number][] = [
  [COLS, ROWS],
  [80, 24],
  [320, 90],
];
const THROUGHPUT_CASES: ThroughputCase[] = GRIDS.flatMap(([cols, rows]) => CORPUS_NAMES.map((c) => ({ corpus: c, cols, rows })));

async function throughput(): Promise<unknown[]> {
  const results: unknown[] = [];
  for (const c of THROUGHPUT_CASES) {
    const text = corpus(c.corpus, BYTES, c.cols, c.rows);
    const bytes = Buffer.byteLength(text);
    const chunks = chunksOf(c.corpus, text);
    const piped = perEngine<number[]>(() => []);
    const cpu = perEngine<number[]>(() => []);
    // Awaited too, on the first grid only: November's figures were taken that way as well.
    const awaited = perEngine<number[]>(() => []);
    const both = c.cols === COLS && c.corpus !== 'tiny-writes';
    for (let i = -1; i < RUNS; i++) {
      for (const e of order(Math.max(i, 0))) {
        for (const mode of both ? (['awaited', 'pipelined'] as const) : (['pipelined'] as const)) {
          gc();
          const m = make(e, c.cols, c.rows, REPLAY_SCROLLBACK);
          const c0 = process.cpuUsage();
          const t = await (mode === 'awaited' ? timedFeed : timedPipelined)(m, chunks);
          const used = process.cpuUsage(c0);
          m.dispose();
          if (i < 0) continue;
          (mode === 'awaited' ? awaited : piped)[e].push(t);
          if (mode === 'pipelined') cpu[e].push((used.user + used.system) / 1000);
        }
      }
    }
    const row: Record<string, unknown> = { corpus: c.corpus, grid: `${c.cols}x${c.rows}`, bytes, writes: chunks.length };
    const rate = (ms: number[]) => stats(ms.map((t) => bytes / MIB / (t / 1000)));
    for (const e of ENGINES)
      row[e] = {
        pipelinedMibPerS: rate(piped[e]),
        cpuMsPerMiB: stats(cpu[e].map((t) => t / (bytes / MIB))),
        ...(both ? { mibPerS: rate(awaited[e]) } : {}),
      };
    results.push(row);
    console.error(`  throughput ${c.corpus} ${c.cols}x${c.rows} done`);
  }
  return results;
}

// ---------------------------------------------------------------------------------------------------------------
// 2 Snapshot

const SNAP_LIMITS = [0, 200, 1000, 2000, 5000];

async function snapshots(): Promise<unknown[]> {
  const fill = chunked(buildLog(0, SCROLL_LINES), CHUNK);
  const cases: { label: string; limit: number; opts: { scrollback: boolean }; alt: boolean }[] = [
    { label: '0 (screen only)', limit: REPLAY_SCROLLBACK, opts: { scrollback: false }, alt: false },
    ...SNAP_LIMITS.filter((l) => l > 0).map((l) => ({ label: String(l), limit: l, opts: { scrollback: true }, alt: false })),
    { label: 'alt screen + 2000 beneath', limit: REPLAY_SCROLLBACK, opts: { scrollback: true }, alt: true },
  ];
  const altFrame = corpus('tui', 1, COLS, ROWS); // enters the alternate screen and paints one whole frame
  const results: unknown[] = [];
  for (const c of cases) {
    const mirrors: PerEngine<TerminalMirror> = {};
    for (const e of ENGINES) {
      mirrors[e] = make(e, COLS, ROWS, c.limit);
      await feed(mirrors[e], fill);
      if (c.alt) await parsed(mirrors[e], altFrame);
    }
    const first = perEngine<number[]>(() => []);
    const again = perEngine<number[]>(() => []);
    const sizes = perEngine(() => 0);
    for (let i = -2; i < SNAP_REPS; i++) {
      for (const e of order(Math.max(i, 0))) {
        // Something written since the last one: ScreenMirror keeps the snapshot it made until then.
        await parsed(mirrors[e], '\x1b[0m');
        const t0 = performance.now();
        const s = mirrors[e].snapshot(c.opts) ?? '';
        const t1 = performance.now();
        mirrors[e].snapshot(c.opts);
        const t2 = performance.now();
        sizes[e] = Buffer.byteLength(s);
        if (i < 0) continue;
        first[e].push(t1 - t0);
        again[e].push(t2 - t1);
      }
    }
    for (const e of ENGINES) mirrors[e].dispose();
    results.push({
      scrollback: c.label,
      ...perEngine((e) => ({ ms: stats(first[e]), againMs: stats(again[e]), bytes: sizes[e] })),
    });
    console.error(`  snapshot ${c.label} done`);
  }
  return results;
}

// ---------------------------------------------------------------------------------------------------------------
// 3 Resize

/** The grid made narrower (every long line wraps) and wide again, with 2,000 lines above it: ms until it is done. */
async function resizes(): Promise<unknown> {
  const fill = chunked(buildLog(0, 2300), CHUNK);
  const mirrors: PerEngine<TerminalMirror> = {};
  for (const e of ENGINES) {
    mirrors[e] = make(e, COLS, ROWS, REPLAY_SCROLLBACK);
    await feed(mirrors[e], fill);
  }
  const narrower = perEngine<number[]>(() => []);
  const wider = perEngine<number[]>(() => []);
  const timed = async (m: TerminalMirror, cols: number) => {
    const t0 = performance.now();
    m.resize(cols, ROWS);
    await parsed(m, '\x1b[0m');
    return performance.now() - t0;
  };
  for (let i = -2; i < RESIZE_REPS; i++) {
    for (const e of order(Math.max(i, 0))) {
      const down = await timed(mirrors[e], 80);
      const up = await timed(mirrors[e], COLS);
      if (i < 0) continue;
      narrower[e].push(down);
      wider[e].push(up);
    }
  }
  for (const e of ENGINES) mirrors[e].dispose();
  return perEngine((e) => ({ narrowerMs: stats(narrower[e]), widerMs: stats(wider[e]) }));
}

// ---------------------------------------------------------------------------------------------------------------
// 4 Memory and 5 cold start: each in a child process

/** The wasm memory behind a GhosttyMirror, by looking at its private fields (no API is added for it); null if not reachable. */
function wasmBytes(m: unknown): number | null {
  let o: unknown = m;
  for (const k of ['term', 'e', 'g', 'memory']) {
    if (typeof o !== 'object' || o === null) return null;
    o = (o as Record<string, unknown>)[k];
  }
  return o instanceof WebAssembly.Memory ? o.buffer.byteLength : null;
}

const mem = () => {
  const u = process.memoryUsage();
  return { rss: u.rss, heapUsed: u.heapUsed, external: u.external, arrayBuffers: u.arrayBuffers };
};
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    gc();
    await new Promise((r) => setTimeout(r, 20));
  }
};

async function childMemory(engine: EngineName, n: number): Promise<void> {
  const fill = chunked(buildLog(0, 2300), CHUNK);
  // One throwaway mirror, so one-time costs (wasm compile, JIT, lazy module state) are not charged to the mirrors.
  const warm = make(engine, COLS, ROWS, REPLAY_SCROLLBACK);
  await feed(warm, fill);
  warm.dispose();
  await settle();
  const before = mem();
  const mirrors: TerminalMirror[] = [];
  for (let i = 0; i < n; i++) {
    const m = make(engine, COLS, ROWS, REPLAY_SCROLLBACK);
    await feed(m, fill);
    mirrors.push(m);
  }
  await settle();
  const after = mem();
  const wasm = mirrors.map(wasmBytes);
  const wasmTotal = wasm.every((w) => w !== null) ? wasm.reduce((a: number, w) => a + (w ?? 0), 0) : null;
  console.log(
    JSON.stringify({
      rss: after.rss - before.rss,
      // arrayBuffers is a subset of external (Node docs), so adding it too would count it twice
      tracked: after.heapUsed + after.external - (before.heapUsed + before.external),
      heapUsed: after.heapUsed - before.heapUsed,
      external: after.external - before.external,
      arrayBuffers: after.arrayBuffers - before.arrayBuffers,
      wasmBytes: wasmTotal,
    }),
  );
}

async function childCold(engine: EngineName): Promise<void> {
  const t0 = performance.now();
  const m = make(engine, COLS, ROWS, REPLAY_SCROLLBACK);
  const t1 = performance.now();
  await parsed(m, buildLog(0, 20));
  const t2 = performance.now();
  m.snapshot();
  const t3 = performance.now();
  m.dispose();
  const t4 = performance.now();
  const m2 = make(engine, COLS, ROWS, REPLAY_SCROLLBACK);
  const t5 = performance.now();
  m2.dispose();
  console.log(
    JSON.stringify({ firstCreate: t1 - t0, firstWrite: t2 - t1, firstSnapshot: t3 - t2, firstDispose: t4 - t3, secondCreate: t5 - t4 }),
  );
}

function runChild(mode: string, engine: EngineName, extra: string[] = []): Record<string, number | null> {
  const r = spawnSync(
    process.execPath,
    [
      ...process.execArgv,
      '--expose-gc',
      process.argv[1],
      '--child',
      mode,
      '--engine',
      engine,
      '--out',
      OUT,
      '--also',
      ALSO.join(','),
      ...extra,
    ],
    {
      encoding: 'utf8',
      maxBuffer: 16 * MIB,
    },
  );
  if (r.status !== 0) throw new Error(`child ${mode} ${engine} failed: ${r.stderr || r.error?.message}`);
  const line = r.stdout.trim().split('\n').pop() ?? '';
  return JSON.parse(line) as Record<string, number | null>;
}

function memory(): unknown[] {
  const results: unknown[] = [];
  for (const n of MEM_MIRRORS) {
    const runs = perEngine<Record<string, number | null>[]>(() => []);
    for (let i = 0; i < MEM_REPEATS; i++) for (const e of order(i)) runs[e].push(runChild('mem', e, ['--n', String(n)]));
    const row: Record<string, unknown> = { mirrors: n };
    for (const e of ENGINES) {
      const med = (k: string) => median(runs[e].map((r) => r[k] ?? 0));
      const wasm = runs[e].map((r) => r.wasmBytes);
      row[e] = {
        rssMiB: r2(med('rss') / MIB),
        rssRunsMiB: runs[e].map((r) => r2((r.rss ?? 0) / MIB)),
        trackedMiB: r2(med('tracked') / MIB),
        heapUsedMiB: r2(med('heapUsed') / MIB),
        externalMiB: r2(med('external') / MIB),
        arrayBuffersMiB: r2(med('arrayBuffers') / MIB),
        rssPerMirrorMiB: r2(med('rss') / MIB / n),
        trackedPerMirrorMiB: r2(med('tracked') / MIB / n),
        wasmMemoryMiB: e !== 'xterm' && wasm.every((w) => w !== null) ? r2(median(wasm as number[]) / MIB) : 'n/a',
        repeats: runs[e].length,
      };
    }
    results.push(row);
    console.error(`  memory x${n} done`);
  }
  return results;
}

async function construction(): Promise<unknown> {
  const times = perEngine<number[]>(() => []);
  for (let i = -5; i < CONSTRUCT_REPS; i++) {
    for (const e of order(Math.max(i, 0))) {
      const t0 = performance.now();
      make(e, COLS, ROWS, REPLAY_SCROLLBACK).dispose();
      const t = performance.now() - t0;
      if (i >= 0) times[e].push(t);
    }
  }
  const cold = perEngine<Record<string, number>[]>(() => []);
  for (let i = 0; i < COLD_REPEATS; i++) {
    for (const e of order(i)) cold[e].push(runChild('cold', e) as Record<string, number>);
  }
  const coldMed = (e: EngineName) => {
    const out: Record<string, number> = {};
    for (const k of Object.keys(cold[e][0])) out[k] = r2(median(cold[e].map((r) => r[k])));
    return out;
  };
  return {
    createDisposeMs: perEngine((e) => stats(times[e])),
    coldChildMs: { ...perEngine(coldMed), repeats: COLD_REPEATS },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// 6 Event-loop blocking

async function stalls(): Promise<unknown> {
  const chunks = chunked(buildLog(BYTES), CHUNK);
  const runs = perEngine<Record<string, number>[]>(() => []);
  for (let i = 0; i < STALL_RUNS; i++) {
    for (const e of order(i)) {
      gc();
      const m = make(e, COLS, ROWS, REPLAY_SCROLLBACK);
      const h = monitorEventLoopDelay({ resolution: 1 });
      let maxSync = 0;
      let maxDone = 0;
      h.enable();
      for (const c of chunks) {
        const t0 = performance.now();
        const done = parsed(m, c);
        const sync = performance.now() - t0;
        await done;
        maxSync = Math.max(maxSync, sync);
        maxDone = Math.max(maxDone, performance.now() - t0);
        // Output reaches the host in separate events, not one microtask chain: let the loop turn between chunks.
        await new Promise<void>((r) => setImmediate(r));
      }
      h.disable();
      m.dispose();
      runs[e].push({
        maxSyncWriteMs: maxSync,
        maxWriteToDoneMs: maxDone,
        loopDelayMaxMs: h.max / 1e6,
        loopDelayP99Ms: h.percentile(99) / 1e6,
      });
    }
  }
  const out: Record<string, unknown> = { chunks: chunks.length, runs: STALL_RUNS };
  for (const e of ENGINES) {
    const sum: Record<string, number> = {};
    for (const k of Object.keys(runs[e][0])) {
      sum[`${k}Median`] = r2(median(runs[e].map((r) => r[k])));
      sum[`${k}Worst`] = r2(Math.max(...runs[e].map((r) => r[k])));
    }
    out[e] = sum;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// 7 Fidelity

type Headless = InstanceType<typeof Terminal>;
function freshTerminal(cols: number, rows: number): Headless {
  const t = new Terminal({ cols, rows, scrollback: REPLAY_SCROLLBACK, allowProposedApi: true });
  t.loadAddon(new Unicode11Addon());
  t.unicode.activeVersion = '11';
  return t;
}
const termWrite = (t: Headless, s: string) => new Promise<void>((res) => t.write(s, res));
function termScreen(t: Headless): string[] {
  const buf = t.buffer.active;
  const lines: string[] = [];
  for (let y = buf.viewportY; y < buf.viewportY + t.rows; y++) lines.push((buf.getLine(y)?.translateToString(true) ?? '').trimEnd());
  return lines;
}
/** 120 characters of `s`, starting a little before the first place it differs from `other`. */
function cut(s: string, other: string): string {
  let i = 0;
  while (i < s.length && s[i] === other[i]) i++;
  const from = Math.max(0, i - 20);
  const t = s.slice(from, from + 120);
  return `${from > 0 ? '...' : ''}${t.length < s.length - from ? t.slice(0, 117) + '...' : t}`;
}

function diffRows(a: string[], b: string[]): { count: number; examples: { row: number; a: string; b: string }[] } {
  const examples: { row: number; a: string; b: string }[] = [];
  let count = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? '') !== (b[i] ?? '')) {
      count++;
      if (examples.length < 3) examples.push({ row: i, a: cut(a[i] ?? '', b[i] ?? ''), b: cut(b[i] ?? '', a[i] ?? '') });
    }
  }
  return { count, examples };
}

async function fidelity(): Promise<unknown[]> {
  const results: unknown[] = [];
  for (const c of THROUGHPUT_CASES) {
    const chunks = chunksOf(c.corpus, corpus(c.corpus, FIDELITY_BYTES, c.cols, c.rows));
    const ref = freshTerminal(c.cols, c.rows);
    for (const ch of chunks) await termWrite(ref, ch);
    const refScreen = termScreen(ref);
    const refCursor = { x: ref.buffer.active.cursorX, y: ref.buffer.active.cursorY };
    ref.dispose();
    const row: Record<string, unknown> = { corpus: c.corpus, grid: `${c.cols}x${c.rows}`, rows: c.rows };
    const own: PerEngine<string[]> = {};
    const replayedScreens: PerEngine<string[]> = {};
    for (const e of ENGINES) {
      const m = make(e, c.cols, c.rows, REPLAY_SCROLLBACK);
      await feed(m, chunks);
      // Trailing spaces left out on both sides: written ones and empty cells look the same, and the engines' texts differ in them.
      own[e] = m
        .screenText()
        .split('\n')
        .map((l) => l.trimEnd());
      const snap = m.snapshot() ?? '';
      m.dispose();
      const fresh = freshTerminal(c.cols, c.rows);
      await termWrite(fresh, snap);
      const replayed = termScreen(fresh);
      replayedScreens[e] = replayed;
      const cursor = { x: fresh.buffer.active.cursorX, y: fresh.buffer.active.cursorY };
      fresh.dispose();
      const vsOwn = diffRows(replayed, own[e]);
      const vsRaw = diffRows(replayed, refScreen);
      row[e] = {
        mismatchedRowsVsOwnScreen: vsOwn.count,
        mismatchedRowsVsRawReplay: vsRaw.count,
        cursorMatchesRawReplay: cursor.x === refCursor.x && cursor.y === refCursor.y,
        cursor,
        rawReplayCursor: refCursor,
        examples: vsOwn.examples.map((x) => ({ row: x.row, replayed: x.a, own: x.b })),
      };
    }
    // Each other engine's screen against xterm's: as it says it is, and as the browser draws its snapshot.
    row.againstXterm = Object.fromEntries(
      ENGINES.filter((e) => e !== 'xterm').map((e) => {
        const said = diffRows(own.xterm, own[e]);
        const drawn = diffRows(replayedScreens.xterm, replayedScreens[e]);
        const shown = (x: { row: number; a: string; b: string }) => ({ row: x.row, xterm: x.a, engine: x.b });
        return [
          e,
          {
            screenRows: said.count,
            replayedRows: drawn.count,
            examples: { screen: said.examples.map(shown), replayed: drawn.examples.map(shown) },
          },
        ];
      }),
    );
    results.push(row);
    console.error(`  fidelity ${c.corpus} ${c.cols}x${c.rows} done`);
  }
  return results;
}

// ---------------------------------------------------------------------------------------------------------------
// Main

type Stat = { median: number; min: number; max: number };
function table(rows: string[][]): string {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('  ')).join('\n');
}

function print(res: Record<string, any>): void {
  const title = (text: string) => console.log(`\n${text}`);
  const ms = (s: Stat) => `${s.median} [${s.min}-${s.max}]`;
  if (res.throughput) {
    title('Parse throughput, MiB/s, everything written and the last write awaited: median [min-max]; CPU ms per MiB');
    console.log(
      table([
        ['corpus', 'grid', ...ENGINES, ...ENGINES.map((e) => `${e} CPU`)],
        ...res.throughput.map((r: any) => [
          r.corpus,
          r.grid,
          ...ENGINES.map((e) => ms(r[e].pipelinedMibPerS)),
          ...ENGINES.map((e) => String(r[e].cpuMsPerMiB.median)),
        ]),
      ]),
    );
  }
  if (res.snapshot) {
    title('Snapshot at 200x50, ms: the first after output / again with nothing written since; KiB');
    console.log(
      table([
        ['scrollback', ...ENGINES, ...ENGINES.map((e) => `${e} KiB`)],
        ...res.snapshot.map((r: any) => [
          r.scrollback,
          ...ENGINES.map((e) => `${ms(r[e].ms)} / ${r[e].againMs.median}`),
          ...ENGINES.map((e) => String(r2(r[e].bytes / 1024))),
        ]),
      ]),
    );
  }
  if (res.resize) {
    title('Resize with 2,000 lines above, ms');
    console.log(
      table([
        ['', ...ENGINES],
        ['200 -> 80 columns', ...ENGINES.map((e) => ms(res.resize[e].narrowerMs))],
        ['80 -> 200 columns', ...ENGINES.map((e) => ms(res.resize[e].widerMs))],
      ]),
    );
  }
  if (res.memory) {
    title('Memory (2000 lines each, 200x50, after gc), RSS in MiB');
    console.log(
      table([['mirrors', ...ENGINES], ...res.memory.map((r: any) => [String(r.mirrors), ...ENGINES.map((e) => String(r[e].rssMiB))])]),
    );
  }
  if (res.construction) {
    const c = res.construction;
    title('Construction, ms');
    console.log(
      table([
        ['', ...ENGINES],
        ['create + dispose', ...ENGINES.map((e) => ms(c.createDisposeMs[e]))],
        ['first of a process', ...ENGINES.map((e) => String(c.coldChildMs[e].firstCreate))],
        ['its first write', ...ENGINES.map((e) => String(c.coldChildMs[e].firstWrite))],
      ]),
    );
  }
  if (res.eventLoop) {
    const l = res.eventLoop;
    title(`Event-loop blocking feeding a build log (${l.chunks} chunks), ms: median / worst of ${l.runs}`);
    console.log(
      table([
        ['', ...ENGINES],
        ...(
          [
            ['longest sync write()', 'maxSyncWriteMs'],
            ['longest write -> done', 'maxWriteToDoneMs'],
            ['loop delay max', 'loopDelayMaxMs'],
            ['loop delay p99', 'loopDelayP99Ms'],
          ] as const
        ).map(([label, k]) => [label, ...ENGINES.map((e) => `${l[e][`${k}Median`]} / ${l[e][`${k}Worst`]}`)]),
      ]),
    );
  }
  if (res.fidelity) {
    title('Replay fidelity: rows that differ from its own screen / from what xterm’s snapshot draws; cursor right');
    console.log(
      table([
        ['corpus', 'grid', ...ENGINES],
        ...res.fidelity.map((r: any) => [
          r.corpus,
          r.grid,
          ...ENGINES.map(
            (e) =>
              `${r[e].mismatchedRowsVsOwnScreen} / ${e === 'xterm' ? '-' : r.againstXterm[e].replayedRows} ${r[e].cursorMatchesRawReplay ? 'ok' : 'CURSOR'}`,
          ),
        ]),
      ]),
    );
  }
}

async function main(): Promise<void> {
  for (const file of ALSO) await addBuild(path.resolve(file));
  const childMode = arg('child', '');
  if (childMode) {
    const engine = arg('engine', 'xterm');
    if (childMode === 'mem') await childMemory(engine, Number(arg('n', '1')));
    else await childCold(engine);
    return;
  }

  const started = Date.now();
  console.error(`terminal-engines${QUICK ? ' (quick)' : ''}: ${BYTES / MIB} MiB corpora, ${RUNS} runs`);
  const machine = {
    node: process.version,
    platform: `${process.platform} ${os.release()} ${process.arch}`,
    cpu: os.cpus()[0]?.model ?? 'unknown',
    cpus: os.cpus().length,
    totalMemGiB: r2(os.totalmem() / 1024 ** 3),
    date: new Date().toISOString(),
  };
  const load = () => os.loadavg().map(r2);
  const loadBefore = load();
  const wanted = arg('only', '').split(',').filter(Boolean);
  const run = async <T>(name: string, fn: () => T | Promise<T>): Promise<T | undefined> =>
    !wanted.length || wanted.includes(name) ? await fn() : undefined;
  // Construction first: before this process has grown, and its cold numbers come from children anyway.
  const construct = await run('construction', construction);
  const res: Record<string, unknown> = {
    machine,
    engines: ENGINES,
    config: { quick: QUICK, corpusBytes: BYTES, runs: RUNS, chunkChars: CHUNK, grid: `${COLS}x${ROWS}`, scrollback: REPLAY_SCROLLBACK },
    throughput: await run('throughput', throughput),
    snapshot: await run('snapshot', snapshots),
    resize: await run('resize', resizes),
    memory: await run('memory', memory),
    construction: construct,
    eventLoop: await run('stalls', stalls),
    fidelity: await run('fidelity', fidelity),
    load: { before: loadBefore, after: load() },
    caveats: [
      'Every engine is timed through the same TerminalMirror interface, as the host uses it: ScreenMirror queues writes and xterm parses them in timer slices, GhosttyMirror parses inside write(). Throughput is what the host sees, not a bare parser benchmark.',
      'pipelinedMibPerS writes everything and awaits the last write, as the host does (PTY reads do not wait for a parse). mibPerS awaits every write, which charges xterm.js a timer hop per 16 KiB; it is kept, on the first grid, to compare with earlier runs.',
      'A write is 16,384 UTF-16 characters (tiny-writes: 64), never splitting a surrogate pair; MiB counts UTF-8 bytes. Escape sequences are split across writes, at the same places for every engine.',
      'CPU time is the whole process, garbage collection threads included; it is steadier than wall time on a busy machine.',
      'GhosttyMirror asks for twice the scrollback limit (libghostty drops whole pages), so it holds more lines than xterm at the same nominal scrollback.',
      'Time is measured in one process, the order of engines turned round every run; memory and cold start each in a child process of their own.',
      'Memory: compare RSS. The tracked figure (heapUsed + external) leaves out wasm memory, which Node counts in neither. One throwaway mirror is warmed first, so one-time costs are in the cold-start numbers instead.',
      'Fidelity compares text only, trailing spaces ignored, replayed into @xterm/headless with Unicode 11 standing in for the browser: not colours, not attributes.',
      'Event-loop numbers let the loop turn between writes, as separate PTY reads would; the host also does socket work, so they are a lower bound.',
    ],

    elapsedSeconds: r2((Date.now() - started) / 1000),
  };
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, 'terminal-engines.json');
  fs.writeFileSync(file, JSON.stringify(res, null, 2));
  print(res);
  console.log(`\nwrote ${file} (${res.elapsedSeconds} s)`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
