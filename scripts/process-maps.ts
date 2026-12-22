/**
 * CLI used by process-maps.yml: joins split uploads, validates every file in content/incoming/,
 * deletes any rejected upload (reporting why in the log and job summary), and continues converting
 * each valid image to WebP textures + metadata before deleting the original.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, rmSync } from "node:fs";
import path from "node:path";
import { inspect, joinParts, listIncoming, orphanSidecars, processImage, sidecarFor } from "./lib/process.ts";
import { AlignRejected, describeOutcome } from "./lib/realign.ts";
import { RollbackFailed } from "./lib/replace-files.ts";

// Big uploads arrive in parts: join them first. Who uploaded a joined file = who committed its manifest.
const { joined, errors: partErrors, rejected: rejectedParts } = joinParts();

function uploader(file: string): string {
  file = joined.get(file) ?? file;
  try {
    const name = execFileSync("git", ["log", "-1", "--format=%an", "--", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (name) return name;
  } catch {
    /* not a git checkout */
  }
  return process.env.GITHUB_ACTOR || process.env.USER || "unknown";
}

const summary = (md: string) => process.env.GITHUB_STEP_SUMMARY && appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");

const files = listIncoming();
const orphans = orphanSidecars();
if (!files.length && !partErrors.length && !orphans.errors.length) {
  console.log("No images in content/incoming/. Nothing to do.");
  process.exit(0);
}

const inspected = await Promise.all(files.map(inspect));
const errors = [...partErrors, ...orphans.errors, ...inspected.flatMap((c) => c.errors)];
const rejected = new Set<string>([...rejectedParts, ...orphans.files]);
const seen = new Map<string, string>();
const checks = inspected.filter((c) => {
  if (c.errors.length) {
    rejected.add(c.file);
    return false;
  }
  const other = seen.get(c.id);
  if (other) {
    errors.push(`${path.basename(c.file)} and ${other} would both become map "${c.id}". Rename one of them.`);
    rejected.add(c.file);
    return false;
  }
  seen.set(c.id, path.basename(c.file));
  return true;
});
const reportRejected = (errs: string[], filesToRemove: Iterable<string>) => {
  // A rejected upload is removed from content/incoming/ (and the removal is committed), so one bad file can't hold up every deploy after it.
  // The people who uploaded it see why in the run's summary; the good uploads of the same push are still processed.
  console.error("\nThese uploads can't be processed, so they are removed (upload them again once fixed):\n");
  for (const e of errs) console.error(`  ✗ ${e}`);
  if (process.env.GITHUB_ACTIONS) for (const e of errs) console.log(`::error title=Map upload rejected::${e}`);
  summary(`### Map upload rejected\n\n${errs.map((e) => `- ${e}`).join("\n")}\n\nThe rejected file(s) were removed from content/incoming/.`);
  // An image's alignment sidecar goes with it, on every path.
  for (const f of filesToRemove) {
    rmSync(f, { force: true });
    rmSync(sidecarFor(f), { force: true });
  }
};

if (errors.length) reportRejected(errors, rejected);

const processErrors: string[] = [];
const processRejected: string[] = [];
const aligned: string[][] = [];
/** SVG uploads: what couldn't be carried over into the vector map, listed under the table. */
const vectorNotes: string[] = [];
summary("### Processed maps\n\n| Map id | Source | Sizes |\n|---|---|---|");
for (const c of checks) {
  try {
    const meta = await processImage(c.file, {
      uploadedBy: uploader(c.file),
      onWarnings: (w) => {
        for (const x of w) console.warn(`  ! ${path.basename(c.file)}: ${x}`);
        vectorNotes.push(`- **${path.basename(c.file)}**: ${w.join("; ")}.`);
      },
      onAlign: (o) => {
        const lines = describeOutcome(o);
        for (const l of lines) console.log(l);
        aligned.push(lines);
      },
    });
    const sizes = Object.keys(meta.sizes).join(", ");
    console.log(`✓ ${path.basename(c.file)} → map "${meta.id}" (${c.width}×${c.height}; ${sizes}px; uploaded by ${meta.uploadedBy})`);
    summary(`| \`${meta.id}\` | ${path.basename(c.file)} (${c.width}×${c.height}) | ${sizes} |`);
  } catch (err) {
    // What is on disk is half old, half new: the run has to fail, or the workflow would commit it.
    if (err instanceof RollbackFailed) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    // A refusal to move content already says which upload it is and what to do.
    processErrors.push(err instanceof AlignRejected ? msg : `${path.basename(c.file)}: could not process image (${msg})`);
    processRejected.push(c.file);
  }
}
if (processErrors.length) reportRejected(processErrors, processRejected);
if (vectorNotes.length) summary(`\n### Vector maps: left out\n\n${vectorNotes.join("\n")}\n`);

if (aligned.length) summary(`\n### Re-uploaded maps: content moved\n\n\`\`\`text\n${aligned.map((lines) => lines.join("\n")).join("\n\n")}\n\`\`\`\n`);
