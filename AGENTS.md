# Agent instructions (`AGENTS.md`)

Canonical instructions for `Flanz1/world-globe-embed` in vanilla T3 Code (Claude and Gemini/Antigravity — Claude is the workhorse, Gemini is the checker/reviewer). Domain playbooks live in `.claude/agents/`.

## Working Model (Vanilla T3 Code)
- Work directly on the user's request in the current thread and worktree—do **not** launch extra top-level threads via `t3_thread_launch` unless the user explicitly asks for a new thread.
- Before editing files in an area, read its matching playbook in `.claude/agents/` for domain invariants, security constraints, verification steps, and approval gates:
  - `schema/`, `src/shared/` wire/data types, `scripts/build-worker-validators.ts`, `worker/src/validators.*` → `.claude/agents/schema.md`
  - `worker/` Cloudflare Worker API, auth/crypto/session tokens, presence, proposals, comments, rate limiting → `.claude/agents/worker.md`
  - `src/viewer/`, `src/editor/`, `src/admin/`, `admin/`, `src/shared/` app logic, Three.js globe, map editor, live editing, `tests/` → `.claude/agents/frontend.md`
  - Stylesheets, themes/HCT tokens, layout, presentational markup, icons/assets, UI copy, UX flows, accessibility → `.claude/agents/ui-ux.md`
  - `.github/workflows/`, `scripts/`, `worker/wrangler.toml`, builds, deploys, dependencies/lockfiles, e2e harness → `.claude/agents/devops.md`
- For cross-layer features, implement and verify in order: `schema` → `worker` → `frontend` / `ui-ux`.

## Git, PRs & Security
- Work on your feature/fix branch in your worktree. Never commit or merge directly to `main`, switch branches, force-push, or delete others' branches.
- **PR workflow (own repo only):** Once code edits (and pre-PR review for non-trivial changes) are done, commit, push your branch to `origin`, and open a PR targeting **`Flanz1/world-globe-embed`** (`gh pr create --repo Flanz1/world-globe-embed --base <main-or-base-branch>`) so GitHub Actions automatically runs CI. Do **not** merge without explicit user confirmation.
- No Claude-Session trailers or internal session links in commits, PRs, or release notes.
- Never log, commit, or print auth tokens, session tokens, API keys, Cloudflare secrets, or GitHub tokens.

## Subagents & Code Review
- **Subagents:** Use native subagents for same-provider default subtasks (Claude `Agent` with `run_in_background: false`; Antigravity `invoke_subagent`), or `delegate_task` for cross-provider/custom options (call `orchestrator_capabilities` once per thread first). Prefer cheap models for lookups/smoke tests: `antigravity` / `gemini-3.8-flash` (`medium`) → `claudeAgent` / `claude-haiku-5-5` (`medium`). Subagents never spawn nested subagents, create worktrees, or push commits.
- **Pre-PR code review:** For non-trivial changes (skip fast-track JSON, trivial CSS/copy tweaks, docs-only, or tiny <30-line diffs), launch **1** fresh read-only `delegate_task` (`role: "review"`, following `.claude/agents/reviewer.md`):
  - Fallback chain on quota limits: `antigravity` / `gemini-4-neon` (`thought_level: "medium"`) → (`claudeAgent` / `antigravity`) `claude-sonnet-5-5` (`medium`).
  - Cap at **1 review + max 1 re-check** (fresh `delegate_task`, never `t3_thread_send`; skip re-check for trivial nits/test-only fixes).

## Verification, CI & Fast-Tracks
- **PR / GitHub Actions CI & targeted testing:** Full CI testing is owned by **PRs and GitHub Actions** (already configured in `.github/workflows/`). Locally, run **only** the targeted checks/tests strictly necessary for the code you edited (e.g. specific unit test file, targeted typecheck/lint, `npm run validate` for `content/`/`schema/`, or a single affected `npm run e2e:<suite>`)—never run full repo-wide suites locally when GitHub Actions covers them. After opening the PR, verify that GitHub Actions runs only the checks/tests necessary for your diff (flag unnecessary unrelated workflows) and watch them to green.
- **Local CI host policy & remote load balancing (PC idle gate):** On the user's Windows PC, do **not** run local CI or heavy test/build suites while the user is active—offload them to a linked remote machine (**home server** `markoserver` or **VPS** `fedora-8gb-nbg1-1` via `t3_environment_links`). Running them on the PC is allowed **only** when the PC has been idle for **≥ 10 minutes** (verify in PowerShell via Win32 `GetLastInputInfo`: `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; } public static class Idle { [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO l); public static double Mins() { var i = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) }; return GetLastInputInfo(ref i) ? unchecked((uint)Environment.TickCount - i.dwTime) / 60000.0 : 0; } }'; [Idle]::Mins()`). If the PC is active (`< 10` min idle) and neither remote can run the check, defer or ask the user (trivial checks like `jq empty` are exempt).
  - **Load balancing (`markoserver` vs. `fedora-8gb-nbg1-1`):** Never blindly default to the VPS. Before offloading local CI or remote work, check active runs on both reachable hosts via `t3_thread_list({ environmentId, allProjects: true, statuses: ["preparing", "queued", "starting", "running"] })` and pick the **least-loaded** host. On a tie (e.g. both idle), **prefer the home server (`markoserver`) first** so it doesn't sit unused; when dispatching multiple concurrent remote jobs, spread them evenly across both hosts and spill over if one is busy or unreachable.
- **CI failure:** You get **1 self-fix attempt** when clearly in your own code/tests. If outside scope, flaky/infra, or failing again, stop and report the failing check, error, and diagnosis.
- **Fast-track JSON:** Value-only edits in `content/` JSON data/config (never `package.json`, lockfiles, CI config, or `schema/`). Skip local tests and code review; verify with `npm run validate` (or `jq empty <file>`) and open PR.
- **Fast-track main-page layout:** Main page CSS/layout/spacing/copy only (never editor, routing, data, or logic). Wait for user confirmation before merging; watch e2e to completion—if it fails, immediately revert on `main` and report (no forward-fix). No deploys while e2e is pending/failed.

## Reporting
- Concise only: decisions, results, blockers, material risks.
- Final handoff format: **Branch / Base / SHA** | **Changed** | **Verified** (checks, tests, screenshots) | **Unresolved / Follow-ups** | **PR**
