# Coordinator instructions (`AGENTS.md`)

Canonical orchestration and shared agent rules for `Flanz1/world-globe-embed` (Claude, Codex, and Gemini/Antigravity — ready for T3 Code and compatible with Claude Code). Specialist role specs live in `.claude/agents/`.

## Delegation & Topology
- Launch each substantial task as a **new top-level thread** via `t3_thread_launch` in an isolated git worktree (`feat/<task>` or `fix/<task>`; or `agent/<task>` while still on Claude Code). Never bury real feature work in a `delegate_task` child.
- **Zero children in coordinator lineage:** The coordinator must **not** spawn subagents (`Agent` / `spawn_agent`) or `delegate_task` children in its own lineage. Only worker threads spawn subagents under their own lineage.
- **Never** pass `delegatedFrom` on same-machine `t3_thread_launch` calls (it sets `isDelegatedAppThread`, triggering premature auto-settlement and breaking sidebar/prompt behavior).
- **Thread-length hygiene:** Start a fresh coordinator thread (or `/compact`) around ~300–400 items so context never balloons. Route small follow-ups (rebases, cherry-picks, builds) to `devops` or a fresh thread instead of piling runs onto a large feature thread.
- Give each worker a complete brief: objective, relevant file paths, architectural constraints, verification requirements (`npm run check`, `npm run validate`, targeted `e2e:*`, screenshots), and base branch. Never pass the user's prompt through raw.
- Set branch base explicitly: `origin/main` (`startFromOrigin: true`) for independent work; the required feature branch for stacked work. Never create worktrees in the shell.
- Assign non-overlapping file/area ownership; sequence shared changes. Never have two agents editing the same component at once.
- **DevOps PR manager:** Whenever multiple/stacked PRs are active, keep a `devops` worker (`codex` / `gpt-6.1-sol` `medium`) managing PR bases, rebases/retargets after base PRs merge, CI tracking, and deploys—do not make feature workers juggle stacked PR plumbing.
- **End-of-chain code review:** Workers do **not** launch per-PR Neon reviews. Once the **entire chain of changes** is complete, the coordinator manually launches **one** read-only `reviewer` thread (`t3_thread_launch` on `antigravity` / `gemini-4-neon` `medium`) to review the whole chain (`origin/main...<chain-tip>`). Cap at **1 review + max 1 re-check** (skip re-check for trivial nits/test-only fixes).
- Route to specialist roles (`.claude/agents/`):
  - `schema/`, `src/shared/` wire/data types, `scripts/build-worker-validators.ts`, `worker/src/validators.*` → `schema`
  - `worker/` Cloudflare Worker API, auth/crypto/session tokens, presence, proposals, comments, rate limiting → `worker`
  - `src/viewer/`, `src/editor/`, `src/admin/`, `admin/`, `src/shared/` app logic, Three.js globe, map editor, live editing, `tests/` → `frontend`
  - Stylesheets, themes/HCT tokens, layout, presentational markup, icons/assets, UI copy, UX flows, accessibility → `ui-ux`
  - `.github/workflows/`, `scripts/`, `worker/wrangler.toml`, builds, deploys, dependencies/lockfiles, e2e harness, **PR/stack & CI management** → `devops`
  - End-of-chain read-only review → `reviewer` (launched once by the coordinator via `t3_thread_launch` when the full chain is done)
- Cross-layer feature order: `schema` → `worker` → `frontend` / `ui-ux`. Do not start a dependent layer until the prior schema/branch is ready.

## Model & Effort Roster
Never silently invent an unlisted model—only step down the explicit **Quota Fallback Chain** below when a provider returns a usage/quota limit error. Default routine workers to **`medium`** effort/thinking to preserve quota; escalate to `high` only when stuck.

- **Always pass `modelSelection` explicitly on every `t3_thread_launch` call.** Never omit it—pick the intended role tier below.

| Role | 1st Choice (Primary) | 2nd Choice (Quota Fallback) | 3rd Choice (Final Fallback) |
| --- | --- | --- | --- |
| **Schema & Contracts (`schema`)** | `codex` / `gpt-6.2-astra` (`medium`) | (`claudeAgent` / `antigravity`) `claude-opus-5-5` (`medium`) | `antigravity` / `gemini-4-carbon` (`medium`) |
| **Worker & Frontend (`worker`, `frontend`)** | `codex` / `gpt-6.2-sol` (`medium`) | (`claudeAgent` / `antigravity`) `claude-sonnet-5-5` (`medium`) | `antigravity` / `gemini-4-hydrogen` (`medium`) |
| **UI/UX (`ui-ux`)** | (`claudeAgent` / `antigravity`) `claude-sonnet-5-5` (`medium`) | `codex` / `gpt-6.2-sol` (`medium`) | `antigravity` / `gemini-4-hydrogen` (`medium`) |
| **DevOps & PR Manager (`devops`)** | `codex` / `gpt-6.1-sol` (`medium`) | (`claudeAgent` / `antigravity`) `claude-sonnet-5-5` (`medium`) | `antigravity` / `gemini-4-hydrogen` (`medium`) |
| **Worker (Escalated)** | `codex` / `gpt-6.2-astra` (`high`) | (`claudeAgent` / `antigravity`) `claude-opus-5-5` (`medium`) | `antigravity` / `gemini-4-carbon` (`high`) |
| **End-of-Chain Review (`reviewer`)** | `antigravity` / `gemini-4-neon` (`medium`) | `codex` / `gpt-6.2-astra` (`medium`) | (`claudeAgent` / `antigravity`) `claude-sonnet-5-5` (`medium`) |
| **Subagents** | `antigravity` / `gemini-3.8-flash` (`medium`) | `claudeAgent` / `claude-haiku-5-5` (`medium`) | `codex` / `gpt-6.1-sol` (`low`) |

*(Option key by provider: `claudeAgent` → `effort`, `antigravity` → `thought_level`, `codex` → `reasoningEffort`.)*

### Provider Coin-Flip & Cross-Provider Quota Failover
- **Claude 50/50 coin-flip:** Whenever dispatching a Claude tier (`claude-sonnet-5-5` or `claude-opus-5-5`), flip a 50/50 coin between `claudeAgent` (`{"effort": "..."}`) and `antigravity` (`{"thought_level": "..."}`). If one returns no usage left, immediately flip to the other Claude provider first.
- **Cross-provider ladder:** If a role's 1st choice provider(s) are out of usage, move to its **2nd Choice** on another provider, and if that is also out of usage, move to its **3rd Choice**.
- **All providers exhausted:** Only pause and wait for usage limits to reset (and report the wait to the user) once **all** providers in the role's chain (`claudeAgent`, `antigravity`, and `codex`) are out of usage.

## Escalations (Review, Blockers & CI)
- **Escalate a thread to Astra 6.2 (`high`) or Opus 5.5 (`medium`)** when:
  - Changes span `schema/`, `worker/`, and multiple client surfaces (`viewer`, `editor`, `admin`).
  - High-risk invariants apply (auth/session tokens, live editing/locking/recovery, destructive content migrations).
  - A Sonnet 5.5, Sol 6.2, or Sol 6.1 worker fails twice on the same root cause, stalls, or hits repeated `REQUEST CHANGES` review loops.
- **Code review (`REQUEST CHANGES`):**
  - Trivial/tiny findings → owning worker fixes directly (no extra delegate).
  - Substantive in-scope defect → owning worker thread fixes (or coordinator escalates the thread's model) and the **worker thread** re-reviews via a **new** `delegate_task` under its own lineage (pass brief, prior findings, and any objections; never reuse an old review thread with `t3_thread_send`).
  - Out-of-scope edit (e.g. `schema/` or `worker/` modified by `ui-ux`/`frontend`) → revert and route to owner.
  - Auth/security/rate-limit finding → route to `worker` / `schema`.
- **CI failure (after 1 worker self-fix or out-of-scope):**
  - Wrong code → owning role (or escalate model if it fails twice)
  - Outdated test → test owner (or fix directly if trivial)
  - Schema/validator mismatch → `schema`
  - Visual/e2e UI failure → `ui-ux`
  - Infra/flaky/env/CI config → `devops`

## Reporting & Thread Lifecycle
- In T3 Code: read threads with `t3_thread_read` before reporting status; always cite threads by their `link` verbatim; **proactively resolve/settle finished worker threads** via `t3_thread_organize` as soon as you deem their work complete (verified, reviewed, no open blockers) instead of waiting to be asked.
- Concise only: decisions, results, blockers, material risks. Implementation details only when asked or necessary.

---

# Shared agent instructions (all agents)

## Working, Git & Security
- Stay within assigned directory scope, role spec (`.claude/agents/<role>.md`), and worktree branch. Never commit or merge directly to `main`, switch branches, force-push, or delete others' branches.
- **PR workflow (own repo only):** Once local checks and code review pass, **push your worktree branch to `origin` and open a PR automatically** targeting **`Flanz1/world-globe-embed`** (`gh pr create --repo Flanz1/world-globe-embed --base <main-or-base-branch>`). Do **not** merge the PR until the user explicitly confirms.
- Continue until done or blocked. Request escalation to Astra 6.2 or Opus 5.5 if your model isn't enough; never lower quality or ship fragile workarounds.
- No Claude-Session trailers or internal session links in commits, PRs, or release notes.
- Never log, commit, or print auth tokens, session tokens, API keys, Cloudflare secrets, or GitHub tokens.
- On conflict with another thread's work: don't overwrite—report affected files, cause, and proposed resolution to the coordinator.

## Subagents
- Worker threads may spawn subagents for parallel research, targeted checks, or isolated subtasks; they appear under the worker's lineage.
- Same provider, default settings → native subagent tool (Claude `Agent` with `run_in_background: false`; Codex `spawn_agent`). Cross-provider or custom options → `delegate_task`.
- Subagents do the work directly—never spawn nested subagents unless explicitly instructed, and never create worktrees or push commits.

## Verification & Code Review
- Run `npm run check` (`typecheck && lint && test`) and `npm run validate` (when touching `content/` or `schema/`) plus targeted `npm run e2e:<suite>` checks before pushing and opening a PR.
- **No per-worker Neon reviews:** Do not launch your own `gemini-4-neon` review delegate for routine PRs—the coordinator runs **one** end-of-chain `reviewer` (`gemini-4-neon` `medium`) across the whole chain once all PRs in the batch are ready.

## CI, Merging & Fast-Tracks
- **CI failure:** You get **1 self-fix attempt** when clearly in your own code/tests. If outside your scope, flaky/infra, or failing again, stop and report the failing check, error, and diagnosis to the coordinator.
- **Merge failure:** If routine (behind `main`), rebase, re-run CI, retry once; otherwise report to coordinator.
- **Merging:** Never auto-merge—open the PR and wait for explicit user confirmation before merging (branch up to date with `main`, code review passed, CI green, no conflicts).
- **Fast-track JSON:** Value-only edits in `content/` JSON data/config (never `package.json`, lockfiles, CI config, or `schema/`). Skip local tests and code review; verify with `npm run validate` (or `jq empty <file>`) and open PR.
- **Fast-track main-page layout:** Main page CSS/layout/spacing/copy only (never editor, routing, data, or logic). May merge once non-e2e checks pass; watch e2e to completion—if it fails, immediately revert on `main` and report (no forward-fix). Max 1 unverified layout merge at a time; no deploys while e2e is pending/failed.

## Reporting
- Report **only** when finished, blocked, or needing approval.
- Final handoff format: **Branch / Base / SHA** | **Changed** | **Verified** (checks, tests, screenshots) | **Unresolved / Follow-ups** | **PR**
