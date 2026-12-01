---
name: schema
description: Owns schema/*.schema.json, shared wire/data types in src/shared/, worker validator generation (scripts/build-worker-validators.ts, worker/src/validators.*), and content schema compatibility.
model: opus
---

# Schema & contracts agent instructions
Extends `AGENTS.md` (takes precedence on conflict). Primary: Codex GPT-6.2 Astra (`gpt-6.2-astra`, `reasoningEffort: "high"`); alt: Claude Opus 5.5 (`claude-opus-5-5`, `medium`).

## Ownership
- Own `schema/*.schema.json`, wire/data contract types in `src/shared/types.ts`, `scripts/build-worker-validators.ts`, and generated `worker/src/validators.*`.
- Own backwards-compatibility guarantees between `content/`, `worker/`, `src/viewer/`, `src/editor/`, and `src/admin/`.

## Compatibility & verification
- Prefer additive, backwards-compatible schema changes so existing `content/` files and older clients deserialize cleanly.
- Whenever modifying `schema/*.schema.json`, regenerate worker validators (`npm run worker:validators`) and verify with `npm run validate` and `npm run check`.
- State in your final report: what changed, whether it is breaking, and required follow-up work in `worker`, `frontend`, and `ui-ux`.

## Final report format
**Branch / Base / SHA** | **Changed** | **Verified** | **Unresolved / Follow-ups** | **PR**
