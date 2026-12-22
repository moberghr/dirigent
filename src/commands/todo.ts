import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { getTasks, addTask, completeTask, uncompleteTask, removeTask, editTask } from '../core/tasks.js';
import { TASK_COLORS, isTaskColor, taskColor } from '../core/tasks/task-board.js';

export const todoCommand: CommandModule = {
  command: 'todo [action]',
  describe: 'Manage tasks',
  builder: (yargs) =>
    yargs
      .positional('action', {
        describe: 'Action: add, done, undo, rm, edit (omit to list)',
        type: 'string',
      })
      .option('all', {
        describe: 'Show completed tasks too',
        type: 'boolean',
        default: false,
        alias: 'a',
      })
      .option('color', {
        describe: "The new task's colour (with add)",
        choices: TASK_COLORS,
        type: 'string',
      })
      .strict(false),
  handler: async (argv) => {
    const action = argv.action as string | undefined;
    const rest = (argv._ as string[]).slice(1);

    if (!action || action === 'list') {
      const showAll = argv.all as boolean;
      const tasks = getTasks();
      const filtered = showAll ? tasks : tasks.filter((t) => !t.done);
      if (filtered.length === 0) {
        console.log(chalk.gray(showAll ? 'No tasks.' : 'No open tasks. Use --all to show completed.'));
        return;
      }
      for (const t of filtered) {
        const check = t.done ? chalk.green('✓') : chalk.gray('○');
        const text = t.done ? chalk.strikethrough.gray(t.text) : t.text;
        const color = taskColor(t);
        const colorName = color === 'yellow' ? '' : chalk.gray(` (${color})`);
        const link = t.link ? chalk.blue(` [${t.link}]`) : '';
        console.log(`  ${check} ${chalk.gray(`#${t.id}`)} ${text}${colorName}${link}`);
      }
      return;
    }

    if (action === 'add') {
      const text = rest.join(' ');
      if (!text) {
        console.error('Usage: dirigent todo add <text> [--color <yellow|blue|green|pink|purple|white>]');
        process.exitCode = 1;
        return;
      }
      // yargs refuses a colour outside `choices` before we get here; this is for a caller that skips it.
      const color = argv.color === undefined ? undefined : isTaskColor(argv.color) ? argv.color : null;
      if (color === null) {
        console.error(`Unknown colour: ${String(argv.color)}. Colours: ${TASK_COLORS.join(', ')}`);
        process.exitCode = 1;
        return;
      }
      const task = await addTask(text, undefined, color);
      console.log(chalk.green(`Added #${task.id}: ${task.text}`));
      return;
    }

    if (action === 'done') {
      if (!/^\d+$/.test(rest[0] ?? '')) {
        console.error('Invalid task id');
        process.exitCode = 1;
        return;
      }
      const id = parseInt(rest[0], 10);
      if (isNaN(id)) {
        console.error('Usage: dirigent todo done <id>');
        process.exitCode = 1;
        return;
      }
      const task = await completeTask(id);
      if (!task) {
        console.error(`Task #${id} not found`);
        process.exitCode = 1;
      } else {
        console.log(chalk.green(`✓ #${id}: ${task.text}`));
      }
      return;
    }

    if (action === 'undo') {
      if (!/^\d+$/.test(rest[0] ?? '')) {
        console.error('Invalid task id');
        process.exitCode = 1;
        return;
      }
      const id = parseInt(rest[0], 10);
      if (isNaN(id)) {
        console.error('Usage: dirigent todo undo <id>');
        process.exitCode = 1;
        return;
      }
      const task = await uncompleteTask(id);
      if (!task) {
        console.error(`Task #${id} not found`);
        process.exitCode = 1;
      } else {
        console.log(chalk.yellow(`○ #${id}: ${task.text}`));
      }
      return;
    }

    if (action === 'rm') {
      if (!/^\d+$/.test(rest[0] ?? '')) {
        console.error('Invalid task id');
        process.exitCode = 1;
        return;
      }
      const id = parseInt(rest[0], 10);
      if (isNaN(id)) {
        console.error('Usage: dirigent todo rm <id>');
        process.exitCode = 1;
        return;
      }
      const task = await removeTask(id);
      if (!task) {
        console.error(`Task #${id} not found`);
        process.exitCode = 1;
      } else {
        console.log(chalk.red(`Removed #${id}: ${task.text}`));
      }
      return;
    }

    if (action === 'edit') {
      if (!/^\d+$/.test(rest[0] ?? '')) {
        console.error('Invalid task id');
        process.exitCode = 1;
        return;
      }
      const id = parseInt(rest[0], 10);
      const text = rest.slice(1).join(' ');
      if (isNaN(id) || !text) {
        console.error('Usage: dirigent todo edit <id> <new text>');
        process.exitCode = 1;
        return;
      }
      const task = await editTask(id, text);
      if (!task) {
        console.error(`Task #${id} not found`);
        process.exitCode = 1;
      } else {
        console.log(chalk.cyan(`Updated #${id}: ${task.text}`));
      }
      return;
    }

    console.error(`Unknown action: ${action}`);
    console.log(chalk.yellow('Actions: add, done, undo, rm, edit'));
    process.exitCode = 1;
  },
};
