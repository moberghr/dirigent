import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { knownAgents } from '../core/agents/index.js';
import { installSkills } from '../core/agents/skills.js';
import type { AgentAdapter, UserWideSetup } from '../core/agents/types.js';

/** Install what each agent needs installed (core/agents/skills.ts) and say how it went, a line per agent. Best-effort: never throws. */
export async function runInstallSkills(): Promise<void> {
  for (const r of await installSkills()) console.log(`dirigent: ${r.agent}: ${r.ok ? r.message : chalk.yellow(r.message)}`);
}

/** What one folder would lose, in words. */
function described(s: UserWideSetup): string[] {
  return [
    ...(s.ownPlugins.length ? ["Dirigent's own plugin is installed for every Claude: it is removed (Dirigent's sessions carry it)"] : []),
    ...s.enabled.map((p) => `${p} is on for every Claude: it is turned off there and stays on in Dirigent's sessions`),
  ];
}

export interface SessionOnlyDeps {
  agents?: AgentAdapter[];
  /** The user's yes (default: a prompt in this terminal, No when there is none). */
  confirm?: (question: string) => Promise<boolean>;
  log?: (line: string) => void;
}

async function ask(question: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const { confirm } = await import('@inquirer/prompts');
  return confirm({ message: question, default: false });
}

/**
 * `dirigent install-skills --session-only`: what earlier builds installed for EVERY Claude on the machine becomes
 * Dirigent's sessions' alone — its own plugin uninstalled, the configured ones (mtk) turned off user-wide — after a yes.
 * `configuredOnly` (dirigent web's one-time step, `--configured --yes`): only the configured plugins, no question; Dirigent's
 * own plugin is left for the user to remove. True when nothing failed.
 */
export async function runSessionOnly(o: { yes?: boolean; configuredOnly?: boolean } = {}, deps: SessionOnlyDeps = {}): Promise<boolean> {
  const log = deps.log ?? ((line: string) => console.log(line));
  let ok = true;
  let found = false;
  for (const agent of deps.agents ?? knownAgents()) {
    const skills = agent.skills;
    if (!skills?.userWide || !skills.makeSessionOnly) continue;
    const setups = skills
      .userWide()
      .map((s) => (o.configuredOnly ? { ...s, ownPlugins: [] } : s))
      .filter((s) => s.ownPlugins.length || s.enabled.length);
    if (!setups.length) continue;
    found = true;
    log(`${agent.name}:`);
    for (const s of setups) {
      log(`  ${s.name}  ${chalk.gray(s.dir)}`);
      for (const line of described(s)) log(`    ${line}`);
    }
    log(chalk.gray('  A plugin a repo turns on in its own settings is not touched. `claude plugin enable <plugin>` turns one back on.'));
    const yes =
      o.yes ||
      (await (deps.confirm ?? ask)(`Make ${setups.length === 1 ? 'this folder' : `these ${setups.length} folders`} session-only?`));
    if (!yes) {
      log(chalk.yellow('Nothing changed.'));
      continue;
    }
    for (const s of setups) {
      const r = skills.makeSessionOnly(s, { ownPlugin: !o.configuredOnly });
      if (!r.ok) ok = false;
      log(`  ${s.name}: ${r.ok ? r.message : chalk.yellow(r.message)}`);
    }
  }
  if (!found) log("Nothing is installed for every Claude: Dirigent's skills and plugins are its sessions' alone.");
  return ok;
}

/**
 * `dirigent install-skills` — install and update the plugins shipped with Dirigent (setting `claudePlugins`), on in
 * its sessions only. npm's postinstall and the desktop app's first start run dist/install-skills-bin.js, which is only
 * `runInstallSkills`: not the whole CLI (no logger, nothing written to ~/.work). `--session-only`: see `runSessionOnly`.
 */
export const installSkillsCommand: CommandModule<object, { 'session-only'?: boolean; configured?: boolean; yes?: boolean }> = {
  command: 'install-skills',
  describe: 'Install the plugins shipped with Dirigent (on in its sessions only); --session-only moves an older install over',
  builder: (y) =>
    y
      .option('session-only', {
        type: 'boolean',
        describe: "Remove Dirigent's plugin and turn the shipped ones off for other Claudes, after a yes",
      })
      .option('configured', { type: 'boolean', hidden: true, describe: 'With --session-only: only the shipped plugins' })
      .option('yes', { type: 'boolean', hidden: true, describe: 'With --session-only --configured: no question' }),
  handler: async (argv) => {
    if (!argv['session-only']) return runInstallSkills();
    // No question only for the shipped plugins (dirigent web's own step): removing an install is always asked.
    const ok = await runSessionOnly({ configuredOnly: !!argv.configured, yes: !!argv.yes && !!argv.configured });
    if (!ok) process.exitCode = 1;
  },
};
