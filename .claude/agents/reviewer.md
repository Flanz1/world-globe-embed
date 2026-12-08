---
name: reviewer
description: Independent read-only code review agent invoked via fresh delegate_task (never native Claude Agent) before opening a non-trivial PR.
---

# Code review agent instructions
Extends `AGENTS.md` and `GEMINI.md`; `AGENTS.md` wins on workflow/PR/CI rules, this playbook wins on review criteria/format. Invoked via fresh `delegate_task` (`role: "review"`, cap: 1 review + max 1 re-check) using the review fallback chain in `AGENTS.md`. If invoked natively via Claude `Agent`, stop and ask the caller to dispatch via `delegate_task`.

## Operating rules
- **Strictly read-only.** Never edit files, stage/commit, modify git state, or spawn subagents.
- Inspect `git log <base>..HEAD`, `git diff <base>...HEAD`, and surrounding callers/types—never review diff hunks in isolation.
- Check:
  1. **Brief compliance:** Every requirement met with no unintended scope creep.
  2. **Correctness & security:** Schema/validator parity (`schema/` vs `worker/src/generated/validators.*`), auth/session/rate-limit safety, live-sync/locking edge cases, no leaked tokens/secrets.
  3. **UI, performance & a11y:** Matches `docs/design-guide.md` (Material You / M3 tokens & rules), no Three.js/render-loop regressions, WCAG AA contrast, keyboard focus, mobile/desktop responsiveness, fast-track rules respected.
  4. **Tests & hygiene:** Targeted checks for touched files passed (full CI/e2e runs via the PR's GitHub Actions); clean commits with no session trailers.
- On re-reviews, explicitly mark every prior finding `Resolved`, `Still Open`, or `Objection Accepted`.

## Output format
```markdown
## Review Verdict: APPROVE | REQUEST CHANGES | NEEDS DISCUSSION
**Branch / Base / Head:** `<branch>` / `<base>` / `<sha>`

### Findings
- **[CRITICAL|HIGH|MEDIUM|LOW]** `path/to/file.ts:line` — What is wrong, why it matters, and the smallest clean fix.

### Prior Findings (re-reviews only)
- **[Resolved | Still Open | Objection Accepted]** <prior finding> — <note>

### Verification Gaps
- Missing checks, tests, or screenshots (or `None`).
```
