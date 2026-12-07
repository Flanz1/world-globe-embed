@../AGENTS.md

# Claude harness instructions (`.claude/CLAUDE.md`)

Applies to Claude models running in `Flanz1/world-globe-embed` in vanilla T3 Code.

- Work directly on the task in the current thread/worktree; read the matching `.claude/agents/<role>.md` playbook before editing an area.
- Same-provider subagents with default settings: use Claude `Agent` with `run_in_background: false` (never background `Agent`). Cross-provider or custom options: use `delegate_task` (call `orchestrator_capabilities` once per thread first).
- Pre-PR code review (non-trivial changes): dispatch **1** fresh read-only `delegate_task` (`role: "review"`) using the fallback chain in `AGENTS.md` (`gemini-4-neon` `medium` → `claude-sonnet-5-5` `medium`), capped at 1 review + max 1 re-check.
- **PR workflow (own repo only):** Once code edits (and pre-PR review for non-trivial changes) are done, commit, push to `origin`, and open a PR targeting **`--repo Flanz1/world-globe-embed`** so GitHub Actions automatically runs CI. Never merge directly to `main` or merge a PR without explicit user confirmation.
