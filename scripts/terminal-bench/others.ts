/**
 * The Terminal tab's two engines beside other web terminals, each alone in a bare page (others-page.ts) in Chromium:
 * no app, no socket, no PTY. How fast each takes a flood of output and has it drawn, what an agent's repaints cost, how
 * much it downloads and holds.
 *
 *   npx tsx scripts/terminal-bench/others.ts --packages <dir> [--runs 5] [--only xterm,ghostty,…] [--mib 4]
 *           [--out file.json] [--shots <dir>]
 *
 * The others are not dependencies of this repo. Install them in a folder of their own first and give it as --packages:
 *
 *   npm install --ignore-scripts ghostty-web@0.4.0 restty@0.3.2 @wterm/dom@0.6.1 @wterm/ghostty@0.6.1
 *
 * Measure on mains power, as bench.ts says.
 *
 * --shots saves a picture of each after a build log: a fast terminal that drew nothing would show here.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { build } from 'vite';
import type { CorpusName } from './corpora.js';
import type { OthersPage } from './others-page.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const args = process.argv.slice(2);
const arg = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : dflt;
};
const ALL = ['xterm', 'ghostty', 'ghostty-web', 'restty', 'wterm', 'wterm-ghostty-webgl'];
const TERMINALS = arg('only', ALL.join(',')).split(',');
const RUNS = Number(arg('runs', '5'));
const MIB = 1024 * 1024;
const BYTES = Number(arg('mib', '4')) * MIB;
/** A quarter of the others' size for the two that take some terminal seconds a MiB. */
const bytesOf = (input: CorpusName) => (input === 'links' || input === 'true-colour' ? BYTES / 4 : BYTES);
const PACED_MS = 4000;
const INPUTS: readonly CorpusName[] = ['build-log', 'plain', 'agent-redraw', 'tui', 'true-colour', 'links', 'scroll-regions'];
/** restty reads its font itself, so it needs a file: one every Mac has, or --font. */
const FONT = arg('font', '/System/Library/Fonts/SFNSMono.ttf');

/** A real retina screen, not Playwright's emulated one: see bench.ts. */
const RETINA = ['--force-device-scale-factor=2', '--window-size=1420,967'];

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };

async function buildPage(packages: string, outDir: string): Promise<void> {
  const root = path.join(outDir, 'src');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'index.html'),
    `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#111}#terminal{width:1400px;height:860px;overflow:hidden}</style>
<div id="terminal"></div><script type="module" src="${path.join(HERE, 'others-page.ts')}"></script>`,
  );
  await build({
    configFile: false,
    root,
    logLevel: 'warn',
    plugins: [
      {
        name: 'others-packages',
        enforce: 'pre',
        // This repo's page importing them: resolved as if the page stood in the folder they are installed in.
        resolveId(id, importer) {
          if (!importer?.startsWith(REPO) || !/^(ghostty-web|restty|@wterm)\b/.test(id)) return null;
          return this.resolve(id, path.join(packages, 'page.js'), { skipSelf: true });
        },
      },
    ],
    server: { fs: { strict: false } },
    build: { outDir: path.join(outDir, 'site'), emptyOutDir: true, target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 1e6 },
  });
}

function serve(dir: string): Promise<{ url: string; close(): void }> {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    const file = name === '/font.ttf' ? FONT : path.join(dir, name === '/' ? 'index.html' : path.normalize(name));
    if (!fs.existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
  });
  return new Promise((r) =>
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      r({ url: `http://127.0.0.1:${port}`, close: () => server.close() });
    }),
  );
}

const rssMb = (pid: number) => Number(spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf-8' }).stdout.trim()) / 1024;

/** One terminal in a browser of its own, so its processes' time and memory are its own. */
async function measure(name: string, url: string, shots: string): Promise<Record<string, unknown>> {
  const browser = await chromium.launch({
    channel: 'chromium',
    args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', ...RETINA],
  });
  try {
    const context = await browser.newContext({ viewport: null });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Nothing but this machine: a terminal that wants a CDN's fonts goes without them, and is named here.
    const refused: string[] = [];
    await context.route('**/*', (route) => {
      const to = route.request().url();
      if (to.startsWith(url) || /^(data|blob):/.test(to)) return route.continue();
      refused.push(to);
      return route.abort();
    });
    const files: { bytes: number; gzip: number }[] = [];
    page.on('response', async (r) => {
      if (r.url().endsWith('/font.ttf')) return;
      const body = await r.body().catch(() => Buffer.alloc(0));
      files.push({ bytes: body.length, gzip: gzipSync(body).length });
    });
    const all = await browser.newBrowserCDPSession();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const spent = async () => {
      const { processInfo } = await all.send('SystemInfo.getProcessInfo');
      const cpu = (type: string) => processInfo.filter((p) => p.type === type).reduce((sum, p) => sum + p.cpuTime * 1000, 0);
      const { metrics } = await cdp.send('Performance.getMetrics');
      return {
        main: (metrics.find((m) => m.name === 'TaskDuration')?.value ?? 0) * 1000,
        page: cpu('renderer'),
        gpu: cpu('GPU'),
        pid: processInfo.filter((p) => p.type === 'renderer').map((p) => p.id),
      };
    };
    type Api = { __others: Promise<OthersPage> };
    const open = async (): Promise<number> => {
      await page.goto(`${url}/?terminal=${name}`);
      const ready = await page.evaluate(async () => (await (window as unknown as Api).__others).readyMs);
      await page.waitForTimeout(1500); // fonts, atlases, idle work
      return ready;
    };
    const flood = (input: CorpusName, bytes: number) =>
      page.evaluate(async ([i, n]) => (await (window as unknown as Api).__others).flood(i, n), [input, bytes] as const);
    const pixels = () => page.evaluate(async () => (await (window as unknown as Api).__others).pixels());
    const clear = () => page.evaluate(async () => (await (window as unknown as Api).__others).clear());
    const out: Record<string, unknown> = { terminal: name, readyMs: round(await open()), pixels: await pixels() };
    out.download = {
      kb: round(files.reduce((n, f) => n + f.bytes, 0) / 1000, 0),
      gzipKb: round(files.reduce((n, f) => n + f.gzip, 0) / 1000, 0),
    };
    const floods: Record<string, unknown> = {};
    for (const input of INPUTS) {
      const bytes = bytesOf(input);
      try {
        await flood(input, 200_000); // once unmeasured: code compiled, glyphs drawn before
        await clear();
        const before = await spent();
        const t = await flood(input, bytes);
        await page.waitForTimeout(150);
        const after = await spent();
        const mib = bytes / MIB;
        floods[input] = {
          mibPerS: round(mib / (t.drawnMs / 1000)),
          drawnMs: round(t.drawnMs),
          parsedMs: round(t.parsedMs),
          cpuMsPerMib: round((after.page - before.page + after.gpu - before.gpu) / mib),
        };
        if (input === 'build-log' && shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
        await clear();
      } catch (err) {
        // A terminal that breaks on an input is a result too; the next one starts on a fresh page.
        floods[input] = { failed: String(err).split('\n')[0] };
        await open();
      }
    }
    out.flood = floods;
    const before = await spent();
    const paced = await page.evaluate(async (ms) => (await (window as unknown as Api).__others).paced(ms), PACED_MS);
    const after = await spent();
    const perSecond = (ms: number) => round(ms / (PACED_MS / 1000));
    out.repaints = {
      ...paced,
      worstMs: round(paced.worstMs),
      mainMsPerS: perSecond(after.main - before.main),
      pageMsPerS: perSecond(after.page - before.page),
      gpuMsPerS: perSecond(after.gpu - before.gpu),
    };
    await cdp.send('HeapProfiler.collectGarbage');
    out.memory = {
      heapMb: round((await cdp.send('Runtime.getHeapUsage')).usedSize / 1e6),
      rssMb: round(Math.max(...(await spent()).pid.map(rssMb))),
    };
    out.renderer = await page.evaluate(async () => (await (window as unknown as Api).__others).renderer());
    if (errors.length) out.errors = [...new Set(errors)].slice(0, 5);
    if (refused.length) out.refused = [...new Set(refused)];
    return out;
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const packages = arg('packages', '');
  if (!packages) throw new Error('--packages <dir>: where ghostty-web, restty and wterm are installed (see the top of this file)');
  const shots = arg('shots', '');
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const dir = path.join(REPO, '.bench', 'others');
  await buildPage(path.resolve(packages), dir);
  const site = await serve(path.join(dir, 'site'));
  const results: Record<string, unknown>[] = [];
  const loadBefore = os.loadavg().map((n) => round(n));
  try {
    for (let run = 0; run < RUNS; run++) {
      const from = run % TERMINALS.length;
      const turned = [...TERMINALS.slice(from), ...TERMINALS.slice(0, from)];
      for (const name of run % 2 ? turned.reverse() : turned) {
        const r = await measure(name, site.url, run === 0 ? shots : '');
        results.push({ run, ...r });
        console.log(JSON.stringify(r));
      }
    }
  } finally {
    site.close();
  }
  const out = arg('out', '');
  const load = { before: loadBefore, after: os.loadavg().map((n) => round(n)) };
  if (out) fs.writeFileSync(out, JSON.stringify({ runs: RUNS, bytes: BYTES, load, results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
