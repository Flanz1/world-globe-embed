/**
 * Content files that couldn't be downloaded in the latest load (the network or GitHub failed, not the file). Nothing is
 * known about them, so they don't count as Health problems, and what depends on every file being read has to wait.
 */
import { checkHealth, type HealthInput, type HealthIssue } from "../shared/health.ts";
import { plural } from "./helpers.ts";
import { pinEntries } from "./pins.ts";
import { regionEntries } from "./regions-store.ts";
import { routeEntries } from "./routes.ts";

/** "2 maps and 1 pin", or "" when everything was read. */
export function unreadText(): string {
  const n = (list: { unread?: boolean }[], what: string) => ((k) => (k ? plural(k, what) : ""))(list.filter((e) => e.unread).length);
  const parts = [n(regionEntries(), "map"), n(pinEntries(), "pin"), n(routeEntries(), "route")].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : (parts[0] ?? "");
}

/** The content health check without the files that didn't download. Pins on a map that didn't are still on a map that exists. */
export function checkRead(input: HealthInput, opts?: Parameters<typeof checkHealth>[1]): HealthIssue[] {
  const skip = new Set<string>();
  const note = (kind: HealthIssue["subject"]["kind"], list: { id: string; unread?: boolean }[] = []) => {
    for (const e of list) if (e.unread) skip.add(`${kind}:${e.id}`);
  };
  note("region", input.regions);
  note("pin", input.pins);
  note("route", input.routes);
  const issues = checkHealth(input, opts);
  return skip.size ? issues.filter((i) => i.code !== "unreadable" || !skip.has(`${i.subject.kind}:${i.subject.id}`)) : issues;
}
