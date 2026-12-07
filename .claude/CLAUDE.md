@../AGENTS.md

# Claude harness instructions (`.claude/CLAUDE.md`)

Applies to Claude models running in `Flanz1/world-globe-embed` in vanilla T3 Code (all workflow, PR, CI, and review rules live in `AGENTS.md`).

- Same-provider subagents with default settings: use Claude `Agent` with `run_in_background: false` (never background `Agent`). Cross-provider or custom options: use `delegate_task` (call `orchestrator_capabilities` once per thread first).
