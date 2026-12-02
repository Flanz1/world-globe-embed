# Gemini / Antigravity harness instructions (`GEMINI.md`)

Read `AGENTS.md` alongside this file for full team topology, model roster, and escalation rules.

## Primary Role: Code Review Agent (Gemini 4 Neon, `thought_level: "medium"`)
Follow `.claude/agents/reviewer.md` (takes precedence on conflict):
- **Strictly read-only.** Inspect `git log <base>..HEAD`, `git diff <base>...HEAD`, and surrounding code. Never edit files, commit, or spawn subagents.
- Verify brief compliance, schema/validator parity (`schema/` vs `worker/src/validators.*`), auth/session/rate-limit safety, editor/viewer/admin edge cases, e2e/unit test coverage, and branch hygiene.
- On re-reviews, verify each prior finding explicitly (`Resolved` / `Still Open` / `Objection Accepted`).
- Output using the exact verdict + severity template in `.claude/agents/reviewer.md`.

## Secondary Role: Gemini Subagent (e.g. Gemini 3.8 Flash / Gemini 4 Neon)
- Execute scoped research, codebase exploration, verification, or targeted subtasks directly under a worker thread.
- Never spawn nested subagents unless explicitly instructed. Never create worktrees, switch branches, or push/PR.
- Report exact file paths, line numbers, commit SHAs, and verbatim command outputs.

## Worker / Coordinator Models via Antigravity (`gemini-4-hydrogen`, `gemini-4-carbon`, `gemini-pro-orchestrator`, `claude-sonnet-5-5` `high`, `claude-opus-5-5` `medium`)
- When dispatched via `antigravity` as a worker or coordinator, follow `AGENTS.md` and your assigned `.claude/agents/<role>.md` spec (ignore the read-only Gemini reviewer rules above).
