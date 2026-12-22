import yargs from 'yargs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withDb } from '../../src/core/platform/db.js';
import { addTask, completeTask, getTasks, moveTask, setTaskColor } from '../../src/core/tasks.js';
import { todoCommand } from '../../src/commands/todo.js';

/** `dirigent todo`: parsed by yargs as cli.ts does, over the store of this file's own temp HOME. */

const out: string[] = [];
let failure: string | undefined;

/** Runs `dirigent todo <args>`; a refusal by yargs lands in `failure` and sets the exit code, as cli.ts's fail handler would. */
async function todo(...args: string[]): Promise<void> {
  failure = undefined;
  await yargs(['todo', ...args])
    .command(todoCommand)
    .strict()
    .exitProcess(false)
    .fail((msg) => {
      failure = msg;
      process.exitCode = 1;
    })
    .parseAsync();
}

// chalk adds no colour codes with no terminal, but strip them in case a CI sets FORCE_COLOR.
const plain = (lines: string[]) => lines.map((l) => l.replace(/\u001b\[[0-9;]*m/g, ''));

beforeEach(() => {
  withDb((d) => {
    d.prepare('DELETE FROM tasks').run();
  });
  out.length = 0;
  process.exitCode = undefined;
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('dirigent todo add --color', () => {
  it('stores the colour it is given', async () => {
    await todo('add', 'water the plants', '--color', 'blue');
    const [task] = getTasks();
    expect(task.text).toBe('water the plants');
    expect(task.color).toBe('blue');
    expect(process.exitCode).toBeUndefined();
  });

  it('without --color stores none (the note reads yellow)', async () => {
    await todo('add', 'plain one');
    expect(getTasks()[0].color).toBeUndefined();
  });

  it('a colour that is not one of the six adds nothing and exits 1', async () => {
    await todo('add', 'x', '--color', 'orange');
    expect(getTasks()).toEqual([]);
    expect(failure).toMatch(/orange/);
    expect(process.exitCode).toBe(1);
  });
});

describe('dirigent todo (the list)', () => {
  it("lists in the board's order, the newest first", async () => {
    await addTask('first');
    await addTask('second');
    await todo();
    const lines = plain(out);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('second');
    expect(lines[1]).toContain('first');
  });

  it("follows a note's place after a move", async () => {
    const a = await addTask('a');
    await addTask('b');
    await moveTask(a.id, null);
    await todo();
    const lines = plain(out);
    expect(lines[0]).toMatch(/ b$/);
    expect(lines[1]).toMatch(/ a$/);
  });

  it('names a colour after the text when it is not yellow, and says nothing for yellow', async () => {
    const yellow = await addTask('keep it yellow');
    const blue = await addTask('go blue');
    await setTaskColor(blue.id, 'blue');
    await setTaskColor(yellow.id, 'yellow');
    await todo();
    const lines = plain(out);
    expect(lines.find((l) => l.includes('go blue'))).toMatch(/go blue \(blue\)$/);
    expect(lines.find((l) => l.includes('keep it yellow'))).toMatch(/keep it yellow$/);
  });

  it('--all still shows the done ones', async () => {
    const t = await addTask('finished');
    await completeTask(t.id);
    await todo();
    expect(plain(out).join('\n')).toContain('No open tasks');
    out.length = 0;
    await todo('--all');
    expect(plain(out)[0]).toContain('finished');
  });
});
