@../AGENTS.md

# Claude harness instructions (`.claude/CLAUDE.md`)

Applies to Claude models running in `Flanz1/world-globe-embed` (both Claude Code now and T3 Code after migration). Specialist role specs live in `.claude/agents/`.

## Coordinator (Claude Opus 5.5, `effort: "medium"` / `thought_level: "medium"`)
- **Always pass `modelSelection` explicitly on every `t3_thread_launch` call** (and `model` on `Agent` while on Claude Code). Pick each role's tier from `AGENTS.md`:
  - `schema`: `codex` / `gpt-6.2-astra` (`reasoningEffort: "high"`) — alt: `claude-opus-5-5` (`medium`)
  - `worker`: `codex` / `gpt-6.2-sol` (`reasoningEffort: "medium"`)
  - `frontend`, `ui-ux`: `claude-sonnet-5-5` (`high`, 50/50 `claudeAgent` / `antigravity`)
  - `devops`: `codex` / `gpt-6.1-sol` (`reasoningEffort: "medium"`)
  - Escalations: `codex` / `gpt-6.2-astra` (`high`) or `claude-opus-5-5` (`medium`, `high` only if strictly needed)
- In T3 Code: start implementation work with `t3_thread_launch` + `workspaceStrategy` (worktree)—never `delegate_task` and never `delegatedFrom` on same-machine launches.
- **Zero children in coordinator lineage (T3 Code):** Never spawn `Agent` subagents or `delegate_task` children (not even code reviews) in the coordinator's own lineage. Only worker threads spawn subagents and launch their own code reviews under their lineage.
- **Proactively resolve finished threads (T3 Code):** Once you verify a worker thread's work is finished (checks and code review passed, no open blockers), resolve/settle it immediately via `t3_thread_organize` instead of leaving it open.
- **Claude provider coin-flip & quota failover:** For any Claude dispatch (`claude-sonnet-5-5` at `high`, or `claude-opus-5-5` at `medium`), flip a 50/50 coin between `claudeAgent` (`{"effort": "..."}`) and `antigravity` (`{"thought_level": "..."}`). If one returns no usage left, flip to the other; if both are exhausted, wait for the usage limit to come back.

## Worker Agents (Sonnet 5.5 / Escalated Opus 5.5)
- Load and follow your assigned `.claude/agents/<role>.md` spec (takes precedence on conflict).
- Same-provider subagents with default settings: use Claude `Agent` with `run_in_background: false` (never background `Agent`). Cross-provider or custom options: use `delegate_task` (call `orchestrator_capabilities` once per thread first).
- **Launch your own code review (T3 Code):** Dispatch a fresh read-only `delegate_task` (`antigravity` / `gemini-4-neon`, `{"thought_level": "medium"}`, `role: "review"`) from your own thread lineage before handoff (fresh `delegate_task` for every re-check, never `t3_thread_send`).

## Claude Subagents (e.g. Haiku 5.5 / Sonnet 5.5)
- Do the scoped work directly. No nested subagents, no worktrees, no pushes. Return exact paths, line numbers, SHAs, and command results.
