---
paths:
  - "src/core/plan/**"
  - "src/commands/{plan,hook}.ts"
  - "src/server/routes/session-plan-routes.ts"
  - "src/core/agents/claude/{hooks,session-settings}.ts"
  - "src/web/src/components/Plan/**"
  - "src/web/src/components/Dashboard/tabs/SessionPlanTab.tsx"
  - "src/web/src/state/plan/**"
  - "plugins/dirigent/skills/dirigent-plan/**"
  - "tests/core/plan/**"
---

# Security: plan review and the edit gate (§1.8)

- **§1.8** [CONVENTION] A session's plan review (`core/plan/`, `.claude/references/work/plan-review.md`).
  - The **edit gate** is a hook Dirigent installs in every session's settings file (`dirigent hook edit-gate`, PreToolUse on `Edit|Write|NotebookEdit`, `session-settings.ts`):
    - it only ever **denies** — it prints a refusal or nothing, never "allow", so Claude Code's own permission prompt stays in front of every edit — and
    - it **fails open** (an error of its own lets the edit through, logged: a broken hook must not stop every session's edits) — except on a plan record this Dirigent can't read (a newer Dirigent's): the repo's or global mode then holds as if no plan were handed in, the refusal says why, and nothing writes over that record.
    - It holds the agent's Edit / Write / NotebookEdit inside the session's folders until the plan is approved (in `data-model` mode only paths matching the data-model patterns);
    - it compares the path and the session's folders as given and with their links followed, and asks the session the file is in as well as the one the agent's cwd is in (either may refuse);
    - it does not hold shell writes, an agent other than Claude Code, or a session whose agent started before it was installed.
    - What a payload holds and how a refusal is said are the adapter's (`AgentEvents.editGate`); the refusal's reason holds no text a user or a plan wrote.
  - `dirigent plan approve | request-changes | mode` are the user's: refused when run from an agent's shell (`runByAgent`, `core/platform/agent-shell.ts`: a guard against an agent doing your act by habit, not a boundary) and never on an allow list (`SESSION_ALLOW` is unchanged);
    - their routes, like every route only the user should use, take any local request with no Origin (§1.5), an agent's `curl` included — what stands in front of that is Claude Code's permission prompt for that shell command, and none of it is on an allow list;
    - Approve and Request changes hand the agent their note before the record is written, so the agent never holds an approval the record doesn't, and act only on the revision the user read (`{rev}`, refused once another was handed in).
  - `dirigent plan submit | status | reply | schema | export` are the agent's.
  - The **critic** is the read-only run of §1.7 in the session's own folder (`localTreeRun`, the repos' read-deny rules, no write, no fetch, no run): its prompt carries the plan inside a fence it cannot close and says it is data; what it answers is read strictly (`parseDoubts`) and goes on to the session's agent only as fenced data, inside your note when you request changes.
  - **Plan text is untrusted wherever it is shown** — an agent wrote it: as text or through the sanitizing `Markdown` component, never as HTML (the diagram is SVG built from numbers and escaped text by React).
  - The plan routes' GETs change nothing (§1.5); every mutating one is a POST.
  - WHEN changing the gate or these routes, keep all of these.
