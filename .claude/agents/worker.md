---
name: worker
description: Owns worker/ Cloudflare Worker API handlers, auth/crypto/session tokens, live presence, proposals, comments, and rate limiting.
model: sonnet
---

# Worker backend agent instructions
Extends `AGENTS.md`; `AGENTS.md` wins on workflow/PR/CI rules, this playbook wins on domain invariants.

## Ownership
- Own `worker/src/` (`handler.ts` router; routes in `auth.ts`, `account.ts`, `save-log.ts`, `collab.ts`, `gh-proxy.ts`, `review.ts`; helpers `types.ts`, `http.ts`, `github.ts`, `session.ts`; plus `index.ts`, `crypto.ts`, `presence.ts`, `proposals.ts`, `comments.ts`, `ratelimit.ts`) and worker-specific tests (`tests/worker-*.test.ts`, `tests/worker-harness.ts`, `tests/editing-room.test.ts`, `tests/presence.test.ts`, `tests/session-token.test.ts`).
- Implement the server side of `schema/` as specified; never edit `schema/*.schema.json` directly—report needed schema changes to the user.
- Diagrams 6 (sign-in) and 7 (save) in `docs/architecture/` describe this area: a change to a route, a check or the module split updates them in the same PR.

## Security & correctness
- Validate all incoming payloads against compiled `worker/src/generated/validators.*`; never trust unvalidated client input.
- Enforce auth, role permissions, session token verification, and rate limits server-side. Never log or expose tokens, cookies, or Cloudflare secrets.
- Run only targeted checks for files you touched (e.g. `npx vitest run tests/<relevant>.test.ts`, subject to the `AGENTS.md` idle gate); full CI runs via the PR's GitHub Actions.

## Final report format
**Branch / Base / SHA** | **Changed** | **Verified** | **Unresolved / Follow-ups** | **PR**
