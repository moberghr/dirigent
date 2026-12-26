# libghostty-vt 1.1.0 (WebAssembly)

The terminal emulator library of [Ghostty](https://ghostty.org), as its official prebuilt WebAssembly modules. Dirigent
uses it as an optional engine for the PTY host's copy of each terminal's screen (`src/core/pty/ghostty-mirror.ts`,
bound in `src/core/pty/ghostty/`) and for the Terminal tab, picked with config `terminalEngine: "ghostty"` (the host
also by `WORK_TERMINAL_ENGINE=ghostty`, the tab by `?terminalEngine=ghostty`; `.claude/references/work/configuration.md`).
The default engine is xterm.js, in both; nothing here is read unless ghostty is picked.

| File | What | SHA-256 |
|---|---|---|
| `ghostty-vt-1.1.0.wasm` | the fast build (ReleaseFast) — the one Dirigent loads | `9f8d64ca39a1a74391dcf3bfff0eb4f6899c51a613b499581b5566ba64120acf` |
| `ghostty-vt-1.1.0-small.wasm` | the small build (ReleaseSmall) — kept for size/speed comparisons, not loaded | `88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b` |
| `LICENSE` | Ghostty's licence: MIT | |

Source: <https://release.files.ghostty.org/libghostty-vt/1.1.0/> (the release's `.wasm` assets; its C headers,
`include/ghostty/vt/*.h`, document the API the binding calls). The SHA-256s are the ones in the release's
`SHA256SUMS`, and the files' minisign signatures verify against Ghostty's release key
(`RWQlAjJC23149WL2sEpT/l0QKy7hMIFhYdQOFy0Z7z7PbneUgvlsnYcV`).

## How it ships

- **Dev** (`npm run dev`, tests): `src/core/pty/ghostty/wasm.ts` finds the module here, relative to its own
  `import.meta.url`.
- **Built CLI**: `tsup.config.ts` (`onSuccess`) copies `ghostty-vt-1.1.0.wasm` and the licence (as
  `ghostty-vt-1.1.0.LICENSE`) into `dist/`, next to the chunks; the loader looks there first. `dist` is in the npm
  package's `files`, so npm installs carry it.
- **Browser** (the Terminal tab's ghostty engine, `src/web/.../Terminal/engine/ghostty-engine.ts`): Vite emits the
  module as a hashed asset (`new URL('…/ghostty-vt-1.1.0.wasm', import.meta.url)`, so its version is in that path too);
  `dirigent web` serves it as `application/wasm`. Fetched only when that engine is picked.
- **Desktop app**: `desktop/scripts/stage-cli.mjs` copies the package's `files` (so `dist/`, wasm included); it needs
  no change of its own.

The module has no imports and is compiled once per process, the first time a ghostty screen is made; each terminal
gets its own instance of it.

## Updating

1. Download the new version's `.wasm` files and the licence from `https://release.files.ghostty.org/libghostty-vt/<version>/`.
2. Check them against the release's `SHA256SUMS` and their `.minisig` signatures (`minisign -Vm <file> -P <key above>`), and
   record the new SHA-256s in the table above
   (`shasum -a 256 *.wasm`).
3. Replace the files here (the names carry the version), and change the version in `src/core/pty/ghostty/wasm-core.ts`
   (`LIBRARY_VERSION`), in `tsup.config.ts` and in `ghostty-engine.ts`'s `WASM_URL`.
4. The loader checks every export it uses (name and parameter count) and reads every struct offset from the module's
   own `ghostty_type_json()`; the option and data numbers in `src/core/pty/ghostty/terminal.ts` come from the headers —
   check them against the new ones. Then run `npx vitest run tests/core/pty/ghostty tests/core/pty/ghostty-mirror.test.ts`.
