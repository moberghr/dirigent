# Agents: what a started agent gets (plugins, PATH, folder trust, updates)

Part of `agents.md` (the adapter interface).

## Dirigent's own skills ride with each Claude it starts

**Dirigent's own skills also ride with each Claude it starts** (reported: "installing work … messes up with their root claude skills" — a user-wide install loads them in every Claude on the machine): `launch.sessionTool` puts `--plugin-dir ~/.work/claude-plugin/dirigent` first in its arguments, before `--settings` (`withSessionPlugin`, `agents/claude/session-settings.ts`; `agents/claude/session-plugin.ts`).

That folder is Dirigent's copy of the package's `plugins/dirigent`, mirrored when its content differs (`syncSessionPlugin`: by a hash of the files, built beside it and swapped in; a file the package dropped goes) — one fixed path, so a stored spec's flag is recognised (`isSessionPluginPath`), the desktop app pruning `~/.work/runtime/<version>` takes nothing from a running Claude, and the dev server names the installed Dirigent's copy (`write: false`). Two Dirigents of different versions each write theirs at their starts, as with `claude-settings.json`.

`sessionTool` is told the environment the agent will really run with (`SessionToolOptions.env`: the PTY host's `launchEnv` result, a terminal launch's with the account applied — so a `CLAUDE_CONFIG_DIR` you set yourself counts): a config folder where `dirigent@moberg-plugins` (or `work-tree@moberg-plugins`, its name before the rename) is installed at user scope, its files there, AND enabled in that folder's `settings.json` gets no flag (`userWideInstallActive`; a stored flag is taken out) — an install you keep is the one in use.
Turned off, another scope, or unreadable: the flag is given. A repo's own settings are not read.

A Claude Code known to be older than 2.1.76 gets no flag (`PLUGIN_DIR_MIN_VERSION`: before it `--plugin-dir` took several paths; `knownClaudeVersion`, `claude/version.ts` — the last version read in this process, at once; the PTY host and dirigent web ask at start with `launch.warm` / `warmAgents`, and again in the background after 10 minutes; a one-launch command never runs `claude --version`, and an unknown version gets the flag).

- § The copy step never throws and never costs a session its hooks: a sync that fails is logged and the copy that is there, or no flag, is used. Measured on Claude Code 2.1.352: `--settings` with `--plugin-dir` in a real run; a missing folder doesn't stop it; with the user-wide install enabled as well, only the `--plugin-dir` copy loads (its changelog: since 2.1.74).

## The plugins shipped with Dirigent, on in its sessions only

**The plugins shipped with Dirigent, on in its sessions only** (`agents/skills.ts` `installSkills` → each adapter's `skills.install`; Claude's: `agents/claude/skills.ts`). Reported: "installing work and mtk with it messes up with their root claude skills" — both were installed and turned on for every Claude on the machine.

Now: Dirigent's own plugin is **not installed** (each Claude it starts gets it with `--plugin-dir`, above), and the plugins named in the setting `claudePlugins` (default `['mtk']`, the Moberg toolkit; names of the moberg-plugins marketplace only, `pluginSpecs`, never Dirigent's own under either name;
asked for: "can we make our moberg toolkit be shipped with work?", then "for mtk, session-only") are installed into every Claude account but left **off user-wide**: `installFor` reads `claude plugin list --json`, installs one that is not there and at once runs `claude plugin disable <spec> --scope user`; one installed before is only `claude plugin update`d (the marketplace refreshed first) and its on/off left as it is.

A list that can't be read fails the run (never "nothing is installed": that would install again), and one that can't be turned off is uninstalled again, so the next run starts over. They are turned on for Dirigent's Claudes by its settings file (`claudeSessionSettings` `enabledPlugins`, written from the config each time the file is written).
Measured on Claude Code 2.1.352: a `--settings` file turns on a plugin the user's settings have off; naming one that isn't installed is silent; `plugin install` of a disabled plugin turns it ON again (so never installed twice), `plugin update` leaves it off, `plugin disable` of one already off succeeds.

Nothing configured: nothing is run and no marketplace is registered. Run by npm's postinstall, the desktop app's first start, `dirigent account add`, `dirigent install-skills` — and by **dirigent web itself** (`agents/skills-refresh.ts`): a child `dirigent install-skills` 90 s after start and every 3 h when due — the version or the plugin list changed (`skillsKey`), or a day since the last one that worked (`SKILLS_REFRESH_MS`) — an Activity run (kind `updates`).

### What earlier builds left on for every Claude

**What earlier builds left on for every Claude**: `dirigent install-skills --session-only` lists, per config folder (each account, and the folder your own `CLAUDE_CONFIG_DIR` names: `userWideSetups`), Dirigent's own plugin installed user-wide (under its name now, `dirigent`, or the one before the rename, `work-tree`: `OWN_PLUGIN_SPECS`) and the configured plugins turned on in that folder's `settings.json`, asks (default No;
no terminal: No), then uninstalls the first and disables the others (`makeSessionOnlyWith`), and, after that uninstall, removes the moberg-plugins marketplace when `installed_plugins.json` says nothing of it is installed there for any scope or project (`marketplaceUnused`; unreadable: it stays — measured: removing a marketplace uninstalls every plugin of it).

A plugin a repo turns on in its own settings is not touched, and the question says so. dirigent web does the plugins half **itself, once per machine** (asked for: "Dirigent's next refresh turns it off by itself"): before its first refresh it runs `install-skills --session-only --configured --yes` (only the configured plugins, no question; `--yes` skips the question only with `--configured`) and records it (`skills:sessionOnly` in `meta`), so someone who then turns mtk on for every Claude keeps it; a failure is not recorded and is tried again.

Dirigent's own old install is never removed without the question: an account that has it keeps using it (no `--plugin-dir` there) until you run the command. `dirigent account copy-setup` never carries the on/off of these plugins (`isManagedPlugin`: its own and the configured ones) — neither as a plugin to install nor in `enabledPlugins`. Found while adding the refresh: the Homebrew formula allows install scripts only for better-sqlite3 and node-pty, so our postinstall never ran there.

## Keeping the tool up to date

**Keeping the tool up to date** (optional adapter part `selfUpdate`: `enabled(config)`, `run()` → one Activity line, failed, updated; Claude's is `agents/claude/tool-update.ts`, setting `claudeCode.autoUpdate`): dirigent web runs it hourly for each agent that has it and then moves outdated agents onto the new binary (pty-host-sleep-and-restarts.md, **work keeps Claude Code up to date**); dirigent web reaches it only through `knownAgents()`, never Claude's module by name.

## The `dirigent` an agent types is this work

**The `dirigent` an agent types is this work** (`core/platform/own-work-path.ts`). Reported (macOS, 2.28): an agent ran `work review session prepare` and got "Unknown argument" — its PATH had `/opt/homebrew/bin` first, where Homebrew's `work` was 2.20.2, and the desktop app's launcher (`~/.work/bin`, APPENDED to the user's PATH: desktop-app.md) came later. work's hooks were fine (they name work by its full path, `workCommand`); the plain `work …` the dirigent-sessions skill and the session intro tell an agent to run was not.

So every agent work starts gets the folder of this work's `dirigent` / `wd` first on its PATH: the PTY host's spawns (`PtyRegistry.launchEnv`: a spawn from a shell, a restore with `--continue`, a respawn, the Ctrl+K assistant, child sessions, `dirigent attach`) and an agent started in your terminal (`launchAi`: `dirigent tree --no-host`, `resume`, `recent`).

Which folder (`ownWorkDir`): the desktop app's runtime copy on macOS/Linux → `~/.work/bin` (its `dirigent` and `wd` launchers run `runtime/current`, so a session restored after an update runs the new version — the same choice `workInvocation` makes for the hooks);
anything else (npm global, `npm link`, Homebrew, a checkout, every Windows install) → `~/.work/agent-bin/<hash of node + bin.js>/`, two scripts of ours (`dirigent`, `wd`) that exec node on this work's `bin.js` / `wd-bin.js`, plus a `.cmd` of each on Windows (cmd.exe and PowerShell start the `.cmd`; Git Bash, which Claude Code's Bash tool runs, only the extensionless sh script — and the app's `~/.work/bin` holds only `.cmd`s there).

The scripts, not the folder of the `dirigent` link on PATH, because the PTY host runs from the real `dist/bin.js` (`spawnDetachedWork`) and can't tell which link started it; the hash keeps two works on one machine (a checkout and the app) out of each other's folder; written only when the text differs, atomically. Run from TypeScript (`npm run dev`): none, PATH as it was.

- § Already first: PATH unchanged; elsewhere in it: moved first, never twice, the rest in order (`pathWithFirst`; Windows: `;`, case-blind, the env's own spelling `Path`).

- § Nothing in the scripts comes from a user or a branch: two of our own paths, quoted (`shQuote`; a `.cmd`'s `%` doubled). A host started before this keeps its agents' PATH until `dirigent pty-host --restart`; an agent's PATH is the HOST's work (the one that started it), which under the app is the launcher.

## Folder trust

**Folder trust** (reported: a new worktree, or a session switched to another account, stopped at Claude Code's "Is this a project you created or one you trust?" — "we are spawning those folders, of course it's ok to trust them"): before work starts a session's agent, the folder it starts in is marked trusted on the session's account (`AgentLaunch.trustFolder`, Claude's `claude/folder-trust.ts`: `projects[<cwd>].hasTrustDialogAccepted` in `~/.claude.json` for the default folder, `<dir>/.claude.json` for another), through `trustAgentFolder` (`core/agents/index.ts`;
a failure is logged and the agent starts anyway) at every launch path: `spawnSpecFor` (the PTY host, so every start, restart, restore, wake and account switch), `dirigent tree --no-host`, `dirigent resume`, `dirigent recent`.

Trusting the folder your repos are in once doesn't work: Claude Code's walk up stops at the git repo's root, and each repo and worktree is its own (measured on 2.1.323). Written only when missing, under the file's lock, the rest of the file as Claude Code left it; a file that doesn't exist yet (an account never started) or can't be read is never written.

A child session's coordinator's scratch folders, which it is started with besides its own (`--add-dir`, `coordinatorFolders`), are trusted the same way in `spawnSpecFor` (reported: children sat at 2.1.33x's "Adding a new directory: … Is this a directory you trust?", default "No, exit"; measured on 2.1.331: a folder trusted on the account skips it).

- § Only a folder work starts a session in (its worktree, a repo you added, a group's root) or adds to it (a child's coordinator's scratch folders: `sessionTempFolders`, real folders under a root only you can write to or read) is trusted this way — never one a path, a link or a command names. The trust question is still recognised as the session's status (needs you) when it shows anyway (`claudeStartupQuestion`: both layouts, numbered "1. Yes" over "2. No, exit", 2.1.3xx's unnumbered "No, exit" over "❯ Yes, I trust this folder", and 2.1.33x's "No, exit" over "Yes, add it" for an added folder).
