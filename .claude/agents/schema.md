---
name: schema
description: Owns schema/*.schema.json, shared wire/data types in src/shared/, worker validator generation (scripts/build-worker-validators.ts, worker/src/generated/validators.*), and content schema compatibility.
model: opus
---

# Schema & contracts agent instructions
Extends `AGENTS.md`; `AGENTS.md` wins on workflow/PR/CI rules, this playbook wins on domain invariants.

## Ownership
- Own `schema/*.schema.json`, wire/data contract types in `src/shared/types.ts`, `scripts/build-worker-validators.ts`, and generated `worker/src/generated/validators.*`.
- Own backwards-compatibility guarantees between `content/`, `worker/`, `src/viewer/`, and `src/admin/`.
- Diagram 5 (content data flow) and, for anything that crosses to fantasy-timeline, diagram 2 (embed contract) in `docs/architecture/` describe this area: update them in the same PR (diagram 2 changes need a paired fantasy-timeline PR).

## Compatibility & verification
- Prefer additive, backwards-compatible schema changes so existing `content/` files and older clients deserialize cleanly.
- Whenever modifying `schema/*.schema.json`, regenerate worker validators (`npm run worker:validators`) and verify with `npm run validate` and targeted tests (full CI runs via the PR's GitHub Actions).
- State in your final report: what changed, whether it is breaking, and required follow-up work in `worker`, `frontend`, and `ui-ux`.

## Final report format
**Branch / Base / SHA** | **Changed** | **Verified** | **Unresolved / Follow-ups** | **PR**
