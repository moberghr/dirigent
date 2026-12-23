# Agents: Claude accounts

Part of `agents.md` (the adapter interface). Moving a session to another account is in `agents-account-switch.md`.

## What an account is, and who reaches it

**Accounts** (Claude's: `agents/claude/accounts.ts`, `account-admin.ts`, `account-move.ts`; core sees the optional adapter part `accounts` — `list()`, `defaultName()`, `has(name)`, `current(session)`, `switchFiles(session, to)` (the move, putting back what it moved when it fails), `folders(session)` (where a switch moves conversations) and `admin` (`add`, `setDefault`, `remove(name, usedBy)`, `login(name)` — the agent's own CLI in this terminal, config `aiCommand` respected when it is Claude —, `installSkills(name)`) —, the policy is `core/sessions/account-switch.ts`).

Core and commands reach it only through `agentFor(config, session?).accounts`: `history.ts` records an account only for an agent that has accounts (a plain agent's session records none), `worktree.ts` checks a new session's with `accountRefusal` (`has`; an agent without accounts takes only `default`, which a fork passes), `dirigent account` does everything through it;
the registry re-exports nothing of Claude's (`tests/architecture/agents.test.ts`), and the dashboard is told `SessionAgentWire.can.accounts` (`agentWire`), which the SPA reads with `agentCan(s, 'accounts')` (`state/accounts.ts`), never the agent's id.

### The config: `claudeAccounts`, `claudeAccount`

An account is a Claude Code config folder (`CLAUDE_CONFIG_DIR`): its own login, settings, transcripts and process files.
Config `claudeAccounts: { <name>: <folder> }` and `claudeAccount: <name>` (the default for new sessions, work's own runs and the Ctrl+K assistant); `default` is reserved: `~/.claude`, always there, never the folder of another name; names are plain words, folders absolute (`~` expanded) and never equal to or inside the worktrees root, a repo or `~/.work` (`accountProblem` with `accountForbiddenRoots`). config.ts passes `claudeAccounts` / `claudeAccount` through as written (typed, strings only);
the rules are Claude's (`agents/claude/accounts.ts`), applied by its reader over the shared config cache (`configView`, `core/platform/config-cache.ts`: config.json read and parsed again only when it changed, the same cache `agentSettings()` uses) — a bad entry is dropped with a warning said once per change of config.json, not on every lookup; `dirigent account add` (`account-admin.ts`) applies the same rules.

(config.ts no longer reports anything, and the status-line hook loads neither it nor report.ts: `tests/architecture/hook-imports.test.ts`.)

### A session's account, and its environment

A session records its account (`WorktreeSession.account`, `SessionWire.account`: absent = `default`; `dirigent tree --account`, New worktree's More options; a fork inherits its parent's).

Each launch path gets the folder as an `EnvDelta` (`core/platform/env-delta.ts`) from `accountEnv` — `spawnSpecFor` (the PTY host), `dirigent tree --no-host`, `dirigent resume`, the restarter, a restore — set for a non-default account and **unset for the default one while accounts exist** (a parent shell's own `CLAUDE_CONFIG_DIR` can't send a default session elsewhere), and `agentEnv` (`Entry.env`; `CLAUDE_CONFIG_DIR` is always kept in the restore entry, like `hostEnv`: not a secret).
Without accounts nothing is set: today's launch, byte for byte. The resume gate (`hasClaudeConversation`) looks in the session's account folder.

### Readers, hooks and skills per account

**Readers cover every account** (transcripts for status, tokens, work time, search, archive, timeline, catch-up; Claude's `sessions/<pid>.json` for live state and background agents; the activity watch): a session's files are looked up in its own account first, then the others (a switch that failed half-way still finds them).

**Hooks and the status line need nothing per account**: they come with each Claude work starts (`--settings`, whatever its `CLAUDE_CONFIG_DIR`), and the status-line hook runs the user's line from that account's own settings.

**The skills install is per account folder**: only a folder that exists counts (`setUpAccounts`; installing would make the folder); `dirigent account add` installs the plugin into the new folder after the login (`installClaudeSkillsFor`).

The clean-up of what older builds wrote covers every account's `settings.json` (`editSettings(mutate, file?)`; a wrap's saved original was kept per folder, `~/.work/statusline-<account>.json`, the default's `statusline.json`; an account with nothing saved whose settings still run work's line — a settings.json copied from the default's — runs the default account's saved original meanwhile, `originalStatusLine`), and the plugin install runs once per folder; usage readings carry the account's config name and `isDefault`.

## The Accounts page

**The Accounts page** (`#/accounts`, `g a`, `AccountsTab`; from the Usage panel's "Claude accounts…" and the version menu): every account with its folder, logged in or not, its last usage reading (`usageText`, `core/usage/usage.ts`, shared with `dirigent account list`), the default, and the live / archived sessions on it (`accountOverview`, `core/sessions/account-admin.ts`, the one overview the CLI's list uses too; `AccountWire.liveSessions` / `archivedSessions` / `usage`, `accountPageRows`).

**One card per account, facts first, actions apart** (asked for: "all the buttons are together, and I don't have an easy way to see which one is default and how many sessions each has"): the default first, then by name (`accountPageRows`); the name, a **Default** badge, the login as a status pill (`loginState`: ok / bad / unknown), the counts as numbers ("12 live · 1 archived", the live one large; a click lists the sessions), the usage line and the folder small and muted.

On the right at most one main action for its state — **Log in** (not logged in, the primary button) or **Make default** (logged in, not the default) —, **Move all sessions here** where offered, and ⋯ (the shared `Menu`) with the rest: Log in again, Make default when Log in is the main one, each Copy setup from…, and **Remove** last (danger; absent on `default`; on an account live sessions run on it says why in the row and asks the server nothing). Narrow (the desktop app's side panel): the actions go under the facts.

**Add account…** (a name checked as you type by `accountNameProblem`, `core/sessions/account-names.ts`, pure, the rule `accountProblem` applies too; an optional folder, default `~/.claude-<name>`), **Log in / Log in again**, **Make default**, **Remove** (never the default, never with live sessions on it; archived ones: "Remove anyway" = `?force=1`; never deletes the folder) — through the same core as `dirigent account` (`addAgentAccount`, `setDefaultAgentAccount`, `removeAgentAccount`).

### The login terminal

**The login terminal** (`AccountLoginPanel`) is the agent's own CLI on the account (`admin.loginLaunch`: what `dirigent account add` runs in your terminal — config `aiCommand` when it is Claude — with `accountEnv`), started in the PTY host as `account-login:<name>` (`core/pty/account-login-id.ts`, `accountLoginSpec` in `core/pty/account-login.ts`: `fresh`, in `~/.work/account-login/`, the agent's normal permission mode;
`startAccountLogin` / `stopAccountLogin`, `pty-pool.ts`; never restored by a host restart, `PtyRegistry.restore`), shown with the Terminal tab's component and stopped when the panel closes (Done; not Esc, which the terminal needs).

After an account's first login closes, work's skills go into its folder in a child (`createAccountLogins`, `accountSkillsInChild` → `dirigent account skills <name>`; once per dirigent web, a failure tried again at the next close and said in Activity, kind `accounts`).

### Routes, demo, and the chip on a session

Routes (`account-routes.ts`): `POST /api/accounts {name, folder?}` (`AccountAddWire`), `POST /api/accounts/:name/default`, `DELETE /api/accounts/:name[?force=1]` (409 `AccountRefusalWire` with `sessions` and `kind`), `POST|DELETE /api/accounts/:name/login` (`AccountLoginWire`: the id for `/ws/sessions/<id>/terminal`) — also `dirigent account login <name> [--stop]` (it opens the terminal and says to use the Accounts page's Log in to see it; `--here` runs it in your own terminal instead; an agent never types into it);
each broadcasts `accounts-changed` (`useAccounts` listens); `GET /api/accounts` says `canManage` (false, with `manageNote`, on the dev server, which refuses the changes, and for an agent work doesn't manage).

The demo has a made-up set it changes the same way and a pretend login terminal where `/login` logs in (`DemoAccounts`, `demo-accounts.ts`).
The dashboard (`useAccounts`, which also says why a read failed; read once in `DashboardApp` and handed down as `accounts` — a component never fetches them) shows a session's account as a chip in the header and in the rail tooltip: a non-default one always, the default one too once several accounts exist (`showsAccountChip`, `accountLabel(account, several, identity)`; with one account nothing shows, nor for a session whose agent has no accounts: `hasAccounts`), and names each account in the Usage panel and its lists (`accountName`: the default marked "(default)" unless its name is `default`).

### Removing an account; `dirigent move import`

`dirigent account remove` is refused while a live session uses the account, and while archived ones do unless `--force` (their Restore would start on the default account) — `removeAgentAccount` / `sessionsOnAccount` (`core/sessions/account-users.ts`), the sessions read under the config's lock right before the write. `dirigent move import` moves `claudeAccounts` folders like the worktrees root and repos (to the new home); their logins don't travel, and the import says to log in to each again (`ImportReport.accounts`).

The demo serves three accounts, one nobody is logged in to (`demo-accounts.ts`), records the account New worktree picks (`POST /api/worktrees {account}`), and its Usage panel has a reading for two of them, the default marked.

## Who an account is

**Who an account is** (reported: `default` and a named account held the same login, and nothing on screen said so): `readAccountIdentity(dir)` (`agents/claude/account-identity.ts`) reads `oauthAccount.emailAddress` and `organizationName` from the account's global config — `globalConfigFile`: `~/.claude.json` for the default folder, `<folder>/.claude.json` for another (measured on Claude Code 2.1.341: under `CLAUDE_CONFIG_DIR` the file is inside that folder) —
as `AccountIdentity { email?, organization? }` (`core/sessions/account-identity.ts`, pure, shared with the SPA), absent when the file, the key or both fields are missing or the file isn't JSON; it never throws.

It rides on `AccountInfo.identity` → `AccountOverview.identity` → `AccountWire.identity` and `dirigent account list` (text after the login word; `--json` `identity`, null when not known). Shown: the dialog row (`whoText`, email · organisation), the chip (`default · Acme`, the organisation; its tooltip "Logged in as <email> (<organisation>)."), the rail tooltip (`account default (Acme)`).
Two accounts with the same email (case-blind) and organisation are one login — switching between them changes nothing about limits: each one's dialog row says `same login as <the other>` (`sameLoginAs`, `sameLoginNote`).

### The login word

**The login word** (`loginWord(loggedIn, identity)`): an account whose login can't be checked (`loggedIn: null`, macOS) but whose identity is known reads "logged in" in the dialog, on the Accounts page and in `dirigent account list`.

- § That word is inferred from a file, not a credential check: `loggedIn` keeps its three values on the wire and in `--json`, and everything that gates (`accountRow`, `switchRefusal`, `sessionsElsewhere`, `needsLogin`, New worktree's option, `usage-ask`) reads `loggedIn` alone — an identity never blocks or unblocks a switch.

- § The email goes to the local page and your terminal only: the reader imports neither `report` nor the logger, nothing passes an identity to Activity, and `dirigent account list` writes its lines with `process.stdout.write` — not `console.log`, which `installConsoleLogger` mirrors into `~/.work/debug.log`. The demo's accounts carry made-up identities, and its `/login` gives an account the default one's (so the dialog shows the same-login note).
  A new account folder has no trust state; the folder a session starts in is trusted on its account at every start (agents-launch-environment.md, **Folder trust**).

## An account's setup copied to another

**An account's setup copied to another** (reported: a second account starts empty — none of the first one's MCP servers, plugins, CLAUDE.md, agents, commands or permissions — so a session moved to it lost its tools): `dirigent account copy-setup <to> --from <from> [--dry-run]`, and **Copy setup from <default>…** on an account's row of the Accounts page, which shows the plan first (`GET /api/accounts/:name/setup?from=`, a read) and copies on your click (`POST` the same; `AccountSetupWire`).
The agent's own: `AgentAccountAdmin.setupPlan` / `copySetup`, Claude's in `core/agents/claude/setup-copy.ts`:

- **files, copied**: `CLAUDE.md`, `agents/`, `commands/`, each of `skills/` but `synced` (Claude Code's own), the status line's script;
- **settings, merged** (`mergeSettings`, under the file's lock): rule lists joined, maps (`enabledPlugins`, `extraKnownMarketplaces`, `env`, …) with the source's entries over the target's, your own hooks added — never `statusLine` nor a hook of work's (`_workHookOwner`), which work sets up per account; merging twice changes nothing;
- **MCP servers, marketplaces, enabled plugins: through the `claude` CLI run AS the target account** (`setupEnv`: `CLAUDE_CONFIG_DIR`) — `mcp add-json <name> - --scope user` with the definition on stdin (it may hold a key: never on a command line), `plugin marketplace add`, `plugin install … -y` — so Claude Code's own locking and install logic write its `.claude.json` (rewritten by every running Claude) and fetch a plugin's files.

**Found on the first real use, and fixed:** only what a copy would change is listed — a file or folder the target has with the same content isn't (`alreadyThere`), so a second copy has nothing to do; a marketplace is the same when it comes from the same place, whatever each account calls it (`marketplaceKey`: Claude Code names one after its own manifest);
and the page offers **Copy setup from <each other account>…** on every row (`setupSources`), the copy going INTO the row's account — it used to be always from the default account, so making the new account the default left only the wrong direction.

- § **Never copied:** logins and tokens (`.credentials.json`, an MCP server's sign-in — a remote server's item says it needs its own on the target), conversations, history, usage, caches. Nothing on the target is deleted; only what differs is listed, so a second copy has nothing to do. One thing that fails is said (Claude Code's last line) and the rest still go.

- § Claude Code refuses `mcp add-json -` from inside a running session (its permission prompt wouldn't show the server): the copy says so for that server and work doesn't work around it — run it from the app or a terminal, not from an agent.

### The folders an account trusts go with it

**The folders an account trusts go with it** (reported: on a second account every session stopped at "do you trust this folder?"): the copy lists one item, `trusted folders` (`kind: 'trust'`), for the folders the source said yes to (its global config's `projects[<folder>].hasTrustDialogAccepted`, `trustedFolders`) that the target hasn't and that still exist (`trustToCopy`). Applying it marks them in the target's global config under its lock (`withTrusted`: only that mark is added; each folder's other state, the login and the servers stay; an unreadable file is left alone and said).
