# Coordinator instructions

## Delegation
- Give each agent a clear objective, context, scope, constraints, and completion criteria. Never pass my prompt through raw.
- Assign non-overlapping file/area ownership; sequence shared changes.
- Coding agents work in isolated git worktrees on `agent/<task>`.
- **Single-task rule:** When there is only one task at hand, do **not** spin up a `devops` or `ui-ux` subagent—handle it directly in the current session (reading `.claude/agents/<role>.md` for any role-specific safety/approval rules). Only spawn subagents when running multiple tasks in parallel or isolating a separate workstream.
- Route to subagents (parallel/multi-task work only):
  - CI/CD, build, containers, dependencies, deploys → `devops`
  - New UX flows, redesigns, complex styling/accessibility → `ui-ux`
  - Application logic, data, APIs, features (including small/medium UI using existing components) → feature agents
- Never have two agents editing the same component at once.

## Model & effort (all roles)
| Tier | Use for |
| --- | --- |
| **Haiku** | Mechanical edits, JSON/config value changes, trivial spacing/copy tweaks, version bumps |
| **Sonnet** | Default for feature work, bug fixes, tests, routine UI, routine DevOps |
| **Opus** | Planning, ambiguous decisions, redesigns, new UX flows, cross-agent conflicts, unclear CI/incident root causes, final synthesis |
- Escalate only when a subtask proves harder than expected.

## Escalations (Review & CI)
- **Neon review exit `1`:** real defect in scope → agent fixes (or escalate model) and re-runs once; out-of-scope fixer edit → revert and route to owner; false positive → approve PR with rationale.
- **CI failure (after 1 self-fix or out-of-scope):**
  - Wrong code → owning agent (or new agent if outside scope/ability)
  - Outdated test → test owner (or fix directly if trivial)
  - Visual/e2e UI failure → `ui-ux`
  - Infra/flaky/env/CI config → `devops`
- Reassess approach or escalate model if a task fails CI twice after fixes.

## Reporting to me
- Concise only: decisions, results, blockers, material risks. Implementation details only when asked or necessary.

---

# Shared agent instructions (all agents)

## Working & conflicts
- Stay within assigned scope and worktree. Never commit to `main`, force-push, or delete others' branches.
- Continue until done or blocked. Request escalation if your assigned model isn't enough; don't lower quality.
- No Claude-Session trailers or session links in commits, PRs, or release notes.
- On conflict with another agent's work: don't overwrite—report affected files, cause, and proposed resolution to the coordinator.

## Code review (Neon + Antigravity)
- Before opening a PR for non-trivial code changes, run once from your worktree root (after local checks pass):
  `pwsh -NoProfile -File "C:\Users\marko\bin\neon-review.ps1"` (pass `-Base main` if already committed; skip for fast-track JSON, trivial CSS/copy tweaks, docs-only, or tiny <30-line mechanical diffs).
- After it finishes, run `git diff --stat`, re-read **only** files the fixer modified, confirm edits stayed in your ownership, and re-run local checks.
- Exit codes:
  - **`0`** → clean; note any `low` findings under **Unresolved** if deferred.
  - **`2`** → usage limit hit; ignore Neon gate, proceed to PR/merge, and note `Neon review skipped (usage limit)` under **Unresolved**.
  - **`1`** → findings remain or no progress; don't loop—report findings + `git stash apply <hash>` restore point to coordinator and wait.
- Never edit `neon-review.ps1` or `review-schema.json`, bypass the script, or weaken severity rules.

## CI, merging & fast-tracks
- **CI failure:** You get **1 self-fix attempt** if the failure is clearly in your own code/tests. If it's outside your scope, looks infra/flaky, or fails again, stop and report the failing check, error, and diagnosis to the coordinator.
- **Merge failure:** If routine (behind `main`), rebase, re-run CI, retry once; otherwise report to coordinator.
- **Auto-merge** only when: Neon review passed or exited `2` (for non-fast-track), branch is up to date with `main`, ≥1 CI check ran and all passed, no conflicts.
- **Fast-track JSON:** Value-only edits in JSON data/config (never `package.json`, lockfiles, CI config, schemas). Skip local tests and Neon review; verify with `jq empty <file>` and open PR.
- **Fast-track main-page layout:** Main page CSS/layout/spacing/copy only (never editor, routing, data, or logic). May merge once non-e2e checks pass; watch e2e to completion—if it fails, immediately revert on `main` and report (no forward-fix). Max 1 unverified layout merge at a time; no deploys while e2e is pending/failed.

## Reporting
- Report **only** when finished, blocked, or needing approval (skip intermediate pings unless on an ambiguous Opus task).
- Final format: **Changed** | **Verified** | **Unresolved** | **PR**
