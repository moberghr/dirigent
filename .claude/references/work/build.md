# Build

tsup bundles three entry points: `src/bin.ts` → `dist/bin.js` (the `dirigent` binary, also under its old name `work`), `src/wd-bin.ts` → `dist/wd-bin.js` (the `dg` shim, also `wd`, that forwards argv to the `diff` subcommand) and `src/install-skills-bin.ts` (what npm's postinstall runs). All ship as ESM with shebangs. Vite builds the dashboard to `dist/web` (`npm run build:web`).

All npm dependencies the Node side imports are **external** (not bundled) — resolved from `node_modules` at runtime. This is important: adding a dependency requires both `npm install` and rebuild.

The lockfile is `npm-shrinkwrap.json` (in `files`, so it is published): a global install gets the versions CI tested, not whatever the ranges resolve to that day. `package.json` declares both binaries, each under its new and old name, in `"bin"`, so `npm link` registers `dirigent`, `dg`, `work` and `wd` globally.
