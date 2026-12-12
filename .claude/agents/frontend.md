---
name: frontend
description: Owns src/viewer/, src/admin/, admin/, shared app logic in src/shared/, Three.js globe rendering, map/region editing, live sync, and unit/e2e tests.
model: sonnet
---

# Frontend agent instructions
Extends `AGENTS.md`; `AGENTS.md` wins on workflow/PR/CI rules, this playbook wins on domain invariants.

## Ownership
- Own `src/viewer/`, `src/admin/`, `admin/`, app logic in `src/shared/` (geometry, borders, coast, layers, tiles, snap, warp, optimistic updates, session/live sync), and `tests/`.
- Consume `schema/` and `worker/` APIs as specified; never edit `schema/*.schema.json` or `worker/` directly—report needs to the user.
- Diagrams 4 (folders), 8 (embed page load) and 9 (map editor) in `docs/architecture/` describe this area: a change that moves a boundary or an editor concern updates them in the same PR (`tests/layers.test.ts` enforces diagram 4).

## Verification & quality
- New editor features get their own module; `src/admin/editor/editor.ts` only wires them in.
- Keep Three.js globe rendering, tile loading, and editor interactions fast and free of per-frame allocations or repaint loops.
- Editor changes must pass full CI including relevant `e2e` suites on the PR (layout fast-track is main page only).
- Run only targeted checks for files you touched (e.g. `npx vitest run <file>`, subject to the `AGENTS.md` idle gate); full CI/e2e runs via the PR's GitHub Actions. Verify visually in the running app when changing interactive behavior.

## Final report format
**Branch / Base / SHA** | **Changed** | **Verified** | **Unresolved / Follow-ups** | **PR**
