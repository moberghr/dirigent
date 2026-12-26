/**
 * A process with the uncaught-exception handling `src/bin.ts` has for a parse that throws, and a screen copy whose
 * parse throws (parse-throw.test.ts). Prints what it saw as one JSON line (`copy`: the mirror still has a screen to
 * give) and exits 0; an error not survived exits 1, as bin.ts does.
 */
import { ScreenMirror } from '../../../src/core/pty/screen-mirror.js';
import { surviveParseThrow } from '../../../src/core/pty/parse-guard.js';

let survived = 0;
process.on('uncaughtException', (err) => {
  if (surviveParseThrow(err)) {
    survived++;
    return;
  }
  process.stderr.write(`FATAL ${String(err)}\n`);
  process.exit(1);
});

const throws = Number(process.argv[2] ?? 1);
const mirror = new ScreenMirror(20, 4);
const arm = () =>
  mirror.terminal.parser.registerCsiHandler({ final: 'z' }, () => {
    throw new Error('made-up parse error');
  });
const until = async (cond: () => boolean) => {
  while (!cond()) await new Promise((r) => setTimeout(r, 5));
};

mirror.write('kept ');
for (let i = 1; i <= throws; i++) {
  arm(); // on the terminal of now: each rebuild makes a fresh one
  mirror.write('\x1b[z');
  mirror.write(`after${i} `);
  await until(() => survived === i);
}
await mirror.settled();
process.stdout.write(
  JSON.stringify({ survived, screen: mirror.screenText().split('\n')[0].trimEnd(), copy: mirror.snapshot() !== null }) + '\n',
);
mirror.dispose();
