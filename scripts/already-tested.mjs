// What the pull request already proved about the commit a deploy is about to publish, so the deploy doesn't run it again
// (.github/workflows/deploy.yml, job "target"). A pull request's checks run on its merge with main, and when nothing else was
// merged in between, the merge commit on main holds exactly the same files: the same git tree.
//
//   GH_TOKEN=… REPO=owner/name node scripts/already-tested.mjs   prints it; in GitHub Actions also writes the outputs
//     suites   the e2e suites that passed on this tree, space separated
//     checked  true when `npm run check` passed on it
//
// ci.yml and e2e.yml leave the tree they ran on as the name of a tiny artifact: checked-<tree>, once the check has passed, and
// e2e-tree-<tree>, before the suites start. Which suites passed is read from that run's steps ("Run <suites>", e2e.yml), so a
// suite counts only if it ran and passed. Runs from forks never count. Anything unclear (no artifact, an expired one, an API
// error) counts as not tested, and the deploy runs it.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ALL } from "./e2e/select.mjs";

/** The pull request runs of `workflow` in this repository that left an artifact called `name`. */
async function runs(get, name, workflow) {
  const { artifacts } = await get(`actions/artifacts?per_page=20&name=${name}`);
  const ids = new Set(artifacts.filter((a) => a.name === name && !a.expired && a.workflow_run.head_repository_id === a.workflow_run.repository_id).map((a) => a.workflow_run.id));
  const found = await Promise.all([...ids].map((id) => get(`actions/runs/${id}`)));
  return found.filter((r) => r.event === "pull_request" && r.path.split("@")[0] === `.github/workflows/${workflow}`);
}

/** The suites the successful "Run …" steps of these jobs named (a step that names anything else isn't one of e2e.yml's). */
export function passedSuites(jobs) {
  const names = jobs.flatMap((j) => j.steps ?? []).filter((s) => s.conclusion === "success" && s.name.startsWith("Run ")).map((s) => s.name.slice(4).split(" "));
  return names.filter((suites) => suites.every((s) => ALL.includes(s))).flat();
}

/** What passed on `tree`. `get(path)` reads the repository's REST API. */
export async function alreadyTested(tree, get) {
  const out = { suites: [], checked: false };
  try {
    // The artifact outlives a re-run that then fails, so the run's latest attempt must have succeeded too.
    out.checked = (await runs(get, `checked-${tree}`, "ci.yml")).some((r) => r.conclusion === "success");
    const passed = new Set();
    for (const r of await runs(get, `e2e-tree-${tree}`, "e2e.yml")) for (const s of passedSuites((await get(`actions/runs/${r.id}/jobs?per_page=100`)).jobs)) passed.add(s);
    out.suites = ALL.filter((s) => passed.has(s));
  } catch (e) {
    console.log(`Couldn't read what was tested before: ${e.message}`);
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();
  const { suites, checked } = await alreadyTested(tree, async (path) => {
    const res = await fetch(`https://api.github.com/repos/${process.env.REPO}/${path}`, { headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  });
  console.log(`On these files (tree ${tree}) a pull request already passed ${checked ? "the typecheck, lint and unit tests" : "no typecheck, lint and unit tests"} and ${suites.length} e2e suite(s)${suites.length ? `: ${suites.join(" ")}` : ""}.`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `suites=${suites.join(" ")}\nchecked=${checked}\n`);
}
