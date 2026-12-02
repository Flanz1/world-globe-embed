---
name: worker
description: Owns worker/ Cloudflare Worker API handlers, auth/crypto/session tokens, live presence, proposals, comments, and rate limiting.
model: sonnet
---

# Worker backend agent instructions
Extends `AGENTS.md` (takes precedence on conflict). Fallback chain: `codex` / `gpt-6.2-sol` (`medium`) → `claude-sonnet-5-5` (`medium`, 50/50 `claudeAgent` / `antigravity`) → `antigravity` / `gemini-4-hydrogen` (`medium`); escalate to Astra 6.2 (`high`) / Opus 5.5 (`medium`) for auth/crypto/session or live-presence invariants.

## Ownership
- Own `worker/src/` (`handler.ts`, `index.ts`, `crypto.ts`, `presence.ts`, `proposals.ts`, `comments.ts`, `ratelimit.ts`) and worker-specific tests (`tests/session-token.test.ts`, `tests/presence.test.ts`, `tests/live*.test.ts`, etc.).
- Implement the server side of `schema/` as specified; never edit `schema/*.schema.json` directly—report needed schema changes to the coordinator.

## Security & correctness
- Validate all incoming payloads against compiled `worker/src/validators.*`; never trust unvalidated client input.
- Enforce auth, role permissions, session token verification, and rate limits server-side. Never log or expose tokens, cookies, or Cloudflare secrets.
- Run `npm run check` and relevant live/worker tests before committing.

## Final report format
**Branch / Base / SHA** | **Changed** | **Verified** | **Unresolved / Follow-ups** | **PR**
