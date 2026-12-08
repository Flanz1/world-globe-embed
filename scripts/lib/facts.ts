import { DEFAULT_VIEW } from "../../src/shared/types.ts";
import { computeFacts, FACTS_NAME_MAX, nameFromId, type FactsFile, type FactsPin, type FactsRegion } from "../../src/shared/facts.ts";
import { categoryRoots } from "../../src/shared/categories.ts";
import { isYear } from "../../src/shared/timeline.ts";
import { groupEnds } from "../../src/shared/eras.ts";
import type { Content } from "./content.ts";

/** Kept here for the scripts that import it from this file (the function itself is shared with the health check). */
export { categoryRoots };

/** facts/<region>.json for every region: area share, bordering regions and the pins inside each part. */
export function generateFactsFiles(content: Content): { path: string; json: string }[] {
  const roots = categoryRoots(content.categories);
  // A map of a group (eras.ts) ends when the group's next map starts.
  const ends = groupEnds(content.regions ?? new Map());
  const until = (r: { id: string | number; properties: { to?: number } }) => ends.get(String(r.id)) ?? r.properties.to;
  const out: { path: string; json: string }[] = [];
  for (const [slug, slot] of Object.entries(content.slots.slots)) {
    const frame = { north: slot.north ?? DEFAULT_VIEW.north, south: slot.south ?? DEFAULT_VIEW.south, shift: slot.shift ?? DEFAULT_VIEW.shift };
    const regions: FactsRegion[] = [...(content.regions?.values() ?? [])]
      .filter((r) => r.properties.slot === slug)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((r) => ({
        id: r.id,
        name: (r.properties.name?.trim() || nameFromId(r.id)).slice(0, FACTS_NAME_MAX),
        geometry: r.geometry,
        // A combined region repeats its members' borders: it is its own group, so it neither shows up as a neighbour nor sees one.
        // An era that isn't in a folder of its own is in its base's.
        group: r.properties.linked?.length ? `linked:${r.id}` : (roots.get(r.id) ?? (r.properties.eraOf ? roots.get(r.properties.eraOf) : undefined) ?? ""),
        // Regions whose years never overlap aren't neighbours.
        ...(isYear(r.properties.from) ? { from: r.properties.from } : {}),
        ...(isYear(until(r)) ? { to: until(r) } : {}),
      }));
    const pins: FactsPin[] = [...(content.pins?.values() ?? [])]
      .filter((p) => p.properties.slot === slug)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((p) => ({ name: p.properties.name, kind: p.properties.kind, ...(p.properties.region ? { region: p.properties.region } : {}), at: p.geometry.coordinates }));
    const facts: Map<string, FactsFile> = computeFacts(regions, pins, frame);
    for (const [id, f] of facts) out.push({ path: `facts/${id}.json`, json: JSON.stringify(f) });
  }
  return out;
}
