@../AGENTS.md

# Claude harness instructions (`.claude/CLAUDE.md`)

Applies to Claude models running in `Flanz1/world-globe-embed` (both Claude Code now and T3 Code after migration). Specialist role specs live in `.claude/agents/`.

## Coordinator
- **Always pass `modelSelection` explicitly on every `t3_thread_launch` call** (and `model` on `Agent` while on Claude Code). Default routine workers to **`medium`** effort/thinking and follow each role's ordered fallback chain from `AGENTS.md`:
  - `schema`: `codex` / `gpt-6.2-astra` (`medium`) → `claude-opus-5-5` (`medium`) → `antigravity` / `gemini-4-carbon` (`medium`)
  - `worker`, `frontend`: `codex` / `gpt-6.2-sol` (`medium`) → `claude-sonnet-5-5` (`medium`) → `antigravity` / `gemini-4-hydrogen` (`medium`)
  - `ui-ux`: `claude-sonnet-5-5` (`medium`) → `codex` / `gpt-6.2-sol` (`medium`) → `antigravity` / `gemini-4-hydrogen` (`medium`)
  - `devops` (also PR/stack manager): `codex` / `gpt-6.1-sol` (`medium`) → `claude-sonnet-5-5` (`medium`) → `antigravity` / `gemini-4-hydrogen` (`medium`)
  - Escalations: `codex` / `gpt-6.2-astra` (`high`) → `claude-opus-5-5` (`medium`) → `antigravity` / `gemini-4-carbon` (`high`)
- In T3 Code: start implementation work with `t3_thread_launch` + `workspaceStrategy` (worktree)—never `delegate_task` and never `delegatedFrom` on same-machine launches.
- **Zero children in coordinator lineage (T3 Code):** Never spawn `Agent` subagents or `delegate_task` children in the coordinator's own lineage.
- **DevOps PR manager & end-of-chain Neon review:** Keep a `devops` thread managing stacked PR bases, rebases, CI, and deploys. Workers do not run per-PR Neon reviews; once the full chain of changes is done, launch **one** read-only `reviewer` thread (`t3_thread_launch` on `antigravity` / `gemini-4-neon` `medium`) over the entire chain (max 1 review + 1 re-check).
- **Thread-length hygiene:** Start a fresh coordinator thread (or `/compact`) around ~300–400 items; proactively resolve/settle finished worker threads via `t3_thread_organize`.
- **Provider coin-flip & cross-provider quota failover:** On any Claude tier, flip 50/50 between `claudeAgent` (`effort`) and `antigravity` (`thought_level`), flipping to the other Claude provider first on quota exhaustion. If a role's primary provider(s) are out of usage, step down its fallback chain above; only wait when **all** providers (`claudeAgent`, `antigravity`, `codex`) are exhausted.

## Worker Agents (Sonnet 5.5 / Escalated Opus 5.5)
- Load and follow your assigned `.claude/agents/<role>.md` spec (takes precedence on conflict).
- Same-provider subagents with default settings: use Claude `Agent` with `run_in_background: false` (never background `Agent`). Cross-provider or custom options: use `delegate_task` (call `orchestrator_capabilities` once per thread first).
- **No per-worker Neon reviews:** Focus on implementation + local checks; the coordinator runs one end-of-chain `gemini-4-neon` review once the whole chain is done.
- **PR workflow (own repo only):** Once local checks pass, push your worktree branch to `origin` and open a PR targeting **`--repo Flanz1/world-globe-embed`**. Never merge directly to `main` or merge a PR without explicit user confirmation.

## Claude Subagents (e.g. Haiku 5.5 / Sonnet 5.5)
- Do the scoped work directly. No nested subagents, no worktrees, no pushes. Return exact paths, line numbers, SHAs, and command results.
