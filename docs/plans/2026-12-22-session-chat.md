# Plan: Terminal or Chat, per session

Spec: `docs/specs/2026-12-22-session-chat.md`. Files per batch: its sidecar, `plan.batches`.

Each batch ends green: its own tests, `tests/architecture`, typecheck. Tests are written with the code they cover. Nothing is committed or pushed until asked.

## Before the first edit

Node.js 24 (what CI uses), `npm ci`, then the baseline (typecheck, lint, tests, build) at `221471bc`, so an older failure isn't taken for a new one.

## Batch 1. The conversation: read it, and resume the right one

1. `chat-view.ts` and Claude's lines (`claude/chat.ts`) from `ca6ca09b~1`, without the stream-only cases. Tested on every line shape: your text, several blocks, a picture, thinking, tool call, result as a string and as blocks, error, interrupted, `!` and `/` commands, compaction, subagent, meta, unknown. A result whose call is on an older page waits and is paired when that page loads.
2. `chat-page.ts`: the newest page (a window of 512 KB, at least one whole line however long), `before`, `after`, `reset`. A last line without its line break is left for the next read.
3. The hooks record the session's conversation (`session-start`, `turn-start`); `claude/conversation.ts` holds the one rule of which to resume and show. Used by the host's start and restart, `dirigent resume`, `recent` and `tree`. Without a Chat conversation every one of them starts exactly as today: the existing tests stay as they are.
4. `runsIn` and `conversation` on the session, each written in one `tx()`.
5. `--no-session-persistence` on the read-only run, before `--disallowedTools` (`local-review-tree.test.ts` reads the last arguments). `agent-events.test.ts` compares those arguments exactly: updated here. Checked once on the installed Claude: it answers, and no file appears.

Done when: SC1, SC2, SC3. Boundary: nothing runs without a terminal yet.

## Batch 2. Claude without a terminal, in the host

1. **Live check: done (2026-12-22), passed.** A terminal conversation resumed with `-p --resume <id>` keeps its id and file, and opens in the terminal again. The rest of what the protocol needs is in the spec's table.
2. `claude/chat-protocol.ts`, pure, from the messages measured on 2.1.355.
3. The stand-in `fake-claude-stream.cjs`, then `chat-process.ts` on it: starts as a terminal's agent does, without the PTY (`cleanEnv`, `PORT`, `launchFor`, `spawn.ts`, low priority); first message and pictures from the spec; holds what is asked and the text being written; a first line of stderr as the reason when it dies; ends by an interrupt, then closing its input, then `killTree` after 1.5 s; at once on host shutdown. Every message and event is reported as activity.
4. The registry picks the form from the spec; restart, halt, resume and restore keep it. `type` sends a message; `answer` takes the decision; screen, resize and redraw have nothing to do. A message for a terminal entry is refused. `lastOutputAt` moves on activity.
5. Host routes and the `/chat` WebSocket (a ticket, or the token): the state at once, then each change. It takes nothing from the page. Followers aren't counted in `clients`, so an open Chat doesn't keep Claude awake.
6. `spawnSpecFor` sets the form from `runsIn`. `ensurePty` refuses a Chat start on a host without the feature (as `OLD_HOST_LOGINS`), on a Claude Code below `CHAT_MIN_VERSION`, and in a folder that is not trusted; and, with `terminal: true`, any terminal for a Chat session.

Done when: SC4, SC5, SC6. Boundary: nothing sets `runsIn` yet.

## Batch 3. Send, answer, stop, switch: routes, commands, demo

1. `chat-send.ts`, `run-in.ts`: deps passed in, one at a time per session.
2. `chat-routes.ts` with injectable deps, as `session-control-routes.ts`. The settings route takes only models and modes Claude named, never `bypassPermissions`.
3. `POST …/chat/answer` answers a request by its id. The existing `POST …/answer` (Inbox, `dirigent answer`) matches the prompt you saw onto a request the host holds; several choices allowed for a Chat.
4. Account switch and `dirigent screen` refused in Chat, with the reason; the ticket route (`web-server.ts`) and the relay (`terminal-ws.ts`) pass `terminal: true`, so nothing starts.
5. `attach`, `tree`, `resume`, `recent` on a session in Chat: say so and start nothing, checked before any spawn; `attach --terminal` switches it first.
6. The demo's routes in the same batch (`demo-separation.test.ts`), importing only types from core.

Done when: SC7, SC8, SC9, SC10. Boundary: no page.

## Batch 4. The Chat page and the switch

1. `Markdown`'s `plain` option, with a test that nothing changes without it.
2. `state/chat.ts`, pure: pages and live text merged with no double, a sent message until the conversation has it, drafts per session, `/` suggestions.
3. `chat-api.ts`, `use-chat.ts`: the live connection, reconnecting with a new ticket; without it, `sessions-changed`.
4. The components. Long results folded; the list keeps its place when older messages load above.
5. The switch in the agent's tab, asking while Claude works. An archived session shows its conversation with no composer; a gone folder shows `FolderGone`.
6. The deck leaves out a session in Chat. Demo e2e.

Done when: SC11, SC12, SC13, SC15. Boundary: new sessions still start in Terminal.

## Batch 5. The setting, the docs, a real session

1. `chat.newSessions` in the schema and `config.ts`; a session made in the dashboard takes it, first message and pictures included.
2. Docs: `chat.md` and its line in `CLAUDE.md`, §1.9 in `security.md`, the other area files, ADR 0004's note, the changelog.
3. Every check.
4. SC17 by hand on a scratch session, with this build's own host.

Done when: SC14, SC16, SC17. **Then review, and a pull request if asked.**

## Order

1 → 2 → 3 → 4 → 5, one after another: each uses the one before.
