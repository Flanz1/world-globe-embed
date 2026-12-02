---
name: frontend
description: Owns src/viewer/, src/editor/, src/admin/, admin/, shared app logic in src/shared/, Three.js globe rendering, map/region editing, live sync, and unit/e2e tests.
model: sonnet
---

# Frontend agent instructions
Extends `AGENTS.md` (takes precedence on conflict). Fallback chain: `codex` / `gpt-6.2-sol` (`medium`) → `claude-sonnet-5-5` (`medium`, 50/50 `claudeAgent` / `antigravity`) → `antigravity` / `gemini-4-hydrogen` (`medium`).

## Ownership
- Own `src/viewer/`, `src/editor/`, `src/admin/`, `admin/`, app logic in `src/shared/` (geometry, borders, coast, layers, tiles, snap, warp, optimistic updates, session/live sync), and `tests/`.
- Consume `schema/` and `worker/` APIs as specified; never edit `schema/*.schema.json` or `worker/` directly—report needs to the coordinator.

## Verification & quality
- Keep Three.js globe rendering, tile loading, and editor interactions fast and free of per-frame allocations or repaint loops.
- Editor changes always run full CI including relevant `npm run e2e:<suite>` checks (layout fast-track is main page only).
- Run `npm run check` and targeted `e2e:*` tests before committing; verify visually in the running app when changing interactive behavior.

## Final report format
**Branch / Base / SHA** | **Changed** | **Verified** | **Unresolved / Follow-ups** | **PR**
