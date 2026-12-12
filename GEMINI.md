# Gemini / Antigravity harness instructions (`GEMINI.md`)

Read `AGENTS.md` alongside this file for the vanilla T3 Code workflow, PR rules, and domain playbooks.

## Code Review Role (Gemini 4 Neon, `thought_level: "medium"`)
When dispatched for code review (`role: "review"` or asked to review commits/diffs), follow `.claude/agents/reviewer.md` (which wins on review criteria/format; `AGENTS.md` wins on workflow/PR/CI rules):
- **Strictly read-only.** Inspect `git log <base>..HEAD`, `git diff <base>...HEAD`, and surrounding code. Never edit files, commit, or spawn subagents.
- Verify brief compliance, schema/validator parity (`schema/` vs `worker/src/generated/validators.*`), auth/session/rate-limit safety, editor/viewer/admin edge cases, e2e/unit test coverage, and branch hygiene.
- On re-reviews, verify each prior finding explicitly (`Resolved` / `Still Open` / `Objection Accepted`).
- Output using the exact verdict + severity template in `.claude/agents/reviewer.md`.

## Subagent Role (e.g. Gemini 3.8 Flash / Gemini 4 Neon)
- Execute scoped research, codebase exploration, verification, or targeted subtasks directly under a parent thread.
- Never spawn nested subagents unless explicitly instructed. Never create worktrees, switch branches, or push/PR.
- Report exact file paths, line numbers, commit SHAs, and verbatim command outputs.

## Implementation Fallback via Antigravity
- Claude is the default workhorse; only implement code on Gemini (`gemini-4-hydrogen` / `gemini-4-carbon`) if explicitly requested or if Claude quota is exhausted. When doing so (or when running Antigravity-bundled Claude), follow `AGENTS.md` and the matching `.claude/agents/<role>.md` playbook (ignore the read-only reviewer rules above).
