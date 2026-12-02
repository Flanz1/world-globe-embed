@../AGENTS.md

# Claude harness instructions (`.claude/CLAUDE.md`)

Applies to Claude models running in `Flanz1/world-globe-embed` (both Claude Code now and T3 Code after migration). Specialist role specs live in `.claude/agents/`.

## Coordinator
- **Always pass `modelSelection` explicitly on every `t3_thread_launch` call** (and `model` on `Agent` while on Claude Code). Follow each role's ordered fallback chain from `AGENTS.md`:
  - `schema`: `codex` / `gpt-6.2-astra` (`high`) → `claude-opus-5-5` (`medium`) → `antigravity` / `gemini-4-carbon` (`high`)
  - `worker`: `codex` / `gpt-6.2-sol` (`medium`) → `claude-sonnet-5-5` (`high`) → `antigravity` / `gemini-4-hydrogen` (`high`)
  - `frontend`: `claude-sonnet-5-5` (`high`) → `codex` / `gpt-6.2-sol` (`medium`) → `antigravity` / `gemini-4-hydrogen` (`high`)
  - `ui-ux`: `claude-sonnet-5-5` (`high`) → `antigravity` / `gemini-4-hydrogen` (`high`) → `codex` / `gpt-6.2-sol` (`medium`)
  - `devops`: `codex` / `gpt-6.1-sol` (`medium`) → `claude-sonnet-5-5` (`medium`) → `antigravity` / `gemini-4-hydrogen` (`medium`)
  - Escalations: `codex` / `gpt-6.2-astra` (`high`) → `claude-opus-5-5` (`medium`) → `antigravity` / `gemini-4-carbon` (`high`)
- In T3 Code: start implementation work with `t3_thread_launch` + `workspaceStrategy` (worktree)—never `delegate_task` and never `delegatedFrom` on same-machine launches.
- **Zero children in coordinator lineage (T3 Code):** Never spawn `Agent` subagents or `delegate_task` children (not even code reviews) in the coordinator's own lineage. Only worker threads spawn subagents and launch their own code reviews under their lineage.
- **Proactively resolve finished threads (T3 Code):** Once you verify a worker thread's work is finished (checks and code review passed, no open blockers), resolve/settle it immediately via `t3_thread_organize` instead of leaving it open.
- **Provider coin-flip & cross-provider quota failover:** On any Claude tier, flip 50/50 between `claudeAgent` (`effort`) and `antigravity` (`thought_level`), flipping to the other Claude provider first on quota exhaustion. If a role's primary provider(s) are out of usage, step down its fallback chain above; only wait when **all** providers (`claudeAgent`, `antigravity`, `codex`) are exhausted.

## Worker Agents (Sonnet 5.5 / Escalated Opus 5.5)
- Load and follow your assigned `.claude/agents/<role>.md` spec (takes precedence on conflict).
- Same-provider subagents with default settings: use Claude `Agent` with `run_in_background: false` (never background `Agent`). Cross-provider or custom options: use `delegate_task` (call `orchestrator_capabilities` once per thread first).
- **Launch your own code review (T3 Code):** Dispatch a fresh read-only `delegate_task` (`antigravity` / `gemini-4-neon`, `{"thought_level": "medium"}`, `role: "review"`) from your own thread lineage before handoff (fresh `delegate_task` for every re-check, never `t3_thread_send`).
- **PR workflow (own repo only):** Once checks and code review pass, push your worktree branch to `origin` and open a PR targeting **`--repo Flanz1/world-globe-embed`**. Never merge directly to `main` or merge a PR without explicit user confirmation.

## Claude Subagents (e.g. Haiku 5.5 / Sonnet 5.5)
- Do the scoped work directly. No nested subagents, no worktrees, no pushes. Return exact paths, line numbers, SHAs, and command results.
