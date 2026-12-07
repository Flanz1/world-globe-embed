/**
 * CLI: the content health check (src/shared/health.ts) over content/. Prints a Markdown report, also to the
 * job summary when run by GitHub Actions. Always exits 0 unless --fail is given and a "problem" was found
 * (gaps and slivers between regions are notices, so they never fail it).
 *
 * Exit codes: 0 fine, PROBLEMS_EXIT (3) content problems found (with --fail) or content that fails to load,
 * anything else (1 for an uncaught error) the script itself crashed. health.yml tells them apart.
 */
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { loadContent } from "./lib/content.ts";
import { contentPaths } from "./lib/paths.ts";
import { checkHealth, healthMarkdown } from "../src/shared/health.ts";
import type { CategoriesFile } from "../src/shared/categories.ts";
import type { PinFeature } from "../src/shared/pins.ts";
import type { RegionFeature } from "../src/shared/region.ts";
import type { RouteFeature } from "../src/shared/routes.ts";

/** Exit code for "the content has problems" (never 1, which is what Node exits with on an uncaught error). */
const PROBLEMS_EXIT = 3;

const paths = contentPaths();
const { content, errors } = loadContent(paths);
if (!content) {
  console.error(errors.join("\n"));
  process.exit(PROBLEMS_EXIT);
}

const dir = (sub: string) => path.join(paths.content, sub);
function readAll<T>(sub: string): { id: string; feature: T | null; problem?: string }[] {
  if (!existsSync(dir(sub))) return [];
  return readdirSync(dir(sub))
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const id = f.slice(0, -5);
      try {
        return { id, feature: JSON.parse(readFileSync(path.join(dir(sub), f), "utf8")) as T };
      } catch (e) {
        return { id, feature: null, problem: (e as Error).message };
      }
    });
}
const categoriesFile = path.join(paths.content, "categories.json");
const categories = existsSync(categoriesFile) ? (JSON.parse(readFileSync(categoriesFile, "utf8")) as CategoriesFile) : null;

const issues = checkHealth({
  regions: readAll<RegionFeature>("regions"),
  pins: readAll<PinFeature>("pins"),
  routes: readAll<RouteFeature>("routes"),
  categories,
  slots: content.slots,
}, { spots: true });
const report = healthMarkdown(issues);
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n");
if (process.argv.includes("--fail") && issues.some((i) => i.severity === "problem")) process.exit(PROBLEMS_EXIT);
