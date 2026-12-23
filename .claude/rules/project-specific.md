---
paths:
  - "package.json"
  - "npm-shrinkwrap.json"
  - "tsup.config.ts"
  - "src/{bin,wd-bin,cli,install-skills-bin}.ts"
  - "src/commands/hook.ts"
  - "src/core/agents/**"
  - "scripts/**"
  - "tests/packaging/**"
---

# Project-Specific (§9)

- **§9.1** [CONVENTION] Two binaries ship from this package: `dirigent` (`src/bin.ts` → `src/cli.ts`) and `dg` (`src/wd-bin.ts`, the diff viewer), each under its old name too (`work`, `wd`: `bin` in `package.json`). `src/install-skills-bin.ts` is built beside them for npm's postinstall only. Changes to CLI wiring may need both entry points.
- **§9.3** [ENFORCED] Build with `tsup` (`npm run build`); dev-run with `tsx` (`npm run dev`). WHEN Node-side code (all of `src/` but `src/web/`) imports a package, put it in `dependencies`: a global install gets nothing else, and tsup leaves everything listed there out of the bundle. What only the SPA uses is a `devDependency` (Vite bundles it). Enforced by `tests/packaging/runtime-dependencies.test.ts`. The lockfile is `npm-shrinkwrap.json`, not `package-lock.json`.
- **§9.4** [CONVENTION] Generated `CLAUDE.md` files for managed worktrees are produced by `src/core/agents/group-instructions.ts` — do not confuse those with THIS repo's root `CLAUDE.md`.
- **§9.5** [CONVENTION] Global error handling in `src/bin.ts` intentionally swallows node-pty "already exited" errors and inquirer `ExitPromptError`, and lets the PTY host survive a terminal parse that throws (`surviveParseThrow`, `core/pty/parse-guard.ts`). Preserve that behavior when touching startup/shutdown. `dirigent hook` runs several times per Claude turn: `bin.ts` loads only that hook's module, never the whole CLI — keep it so.
