/** Region ids: slugs from names, free ids (unique, random, copies) and the name shown for an id. Re-exported from region.ts. */

/* ── Ids ── */

export function slugify(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

/** A free id for a new region based on `base` (e.g. from its name). */
export function uniqueId(base: string, taken: Set<string>): string {
  const b = slugify(base) || "region";
  if (!taken.has(b)) return b;
  for (let i = 2; ; i++) {
    const suffix = `-${i}`;
    const id = b.slice(0, 64 - suffix.length).replace(/-+$/, "") + suffix;
    if (!taken.has(id)) return id;
  }
}

/** "kindly-lords" → "Kindly lords": the name shown for a region that has no name of its own. */
export const nameFromId = (id: string): string => {
  const t = id.replace(/-+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** What a region is called: its name as typed (capitals kept), else its id made readable. */
export const displayName = (p: { name?: string } | undefined, id: string): string => (typeof p?.name === "string" && p.name.trim()) || nameFromId(id);

const RANDOM_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** `region-k3x9q2`: an id for a region nobody named, free among `taken`. `rand` is Math.random unless a test passes its own. */
export function randomId(prefix: string, taken: Set<string>, rand: () => number = Math.random): string {
  for (;;) {
    let t = "";
    for (let i = 0; i < 6; i++) t += RANDOM_ALPHABET[Math.floor(rand() * RANDOM_ALPHABET.length)];
    const id = `${prefix}-${t}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * The permanent id for a new item called `name`: the name slugified ("Kindly Lords" → "kindly-lords") and made free
 * with -2, -3, … ; a random one (`region-k3x9q2`) when the name has nothing usable in it.
 */
export function idFromName(name: string, taken: Set<string>, prefix = "region", rand?: () => number): string {
  return slugify(name) ? uniqueId(name, taken) : randomId(prefix, taken, rand);
}

/** `<id>-copy`, `<id>-copy-2`, … */
export function copyId(id: string, taken: Set<string>): string {
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? "-copy" : `-copy-${i}`;
    const c = id.slice(0, 64 - suffix.length).replace(/-+$/, "") + suffix;
    if (!taken.has(c)) return c;
  }
}
