/**
 * Runs the suites in the container image CI uses, for a Linux machine that can't start Chromium itself: a server without
 * the desktop libraries (libatk, libgbm, …) or without this Playwright release's browser. run.mjs asks inContainer() first;
 * nothing to set up or remember, `npm run e2e -- <name>` is the same command everywhere.
 *
 *   E2E_NATIVE=1 npm run e2e …   don't: run here whatever is missing
 *
 * The checkout is mounted at its own path, so logs, screenshots and stack traces have the paths they always have.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { playwrightVersion } from "../playwright-version.mjs";

/** The environment variables a suite or the runner reads. */
const PASSED = /^(E2E_\w+|TILES_\w+|UPLOAD_FILE|MAP_ENCODING)$/;
/** Those of them that name a file, which can be outside the checkout. */
const FILES = ["TILES_MAP", "UPLOAD_FILE"];

// LC_ALL: ldd's "not found" is translated otherwise.
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LC_ALL: "C" } });
/** What `fn` returns, or null if it throws. */
const orNull = (fn) => {
  try {
    return fn();
  } catch {
    return null;
  }
};

/** Why this machine can't start the browser the suites use, or "" when it can (or can't be asked: then the suites say it). */
function cantRunHere() {
  if (process.platform !== "linux" || process.env.CI || process.env.E2E_NATIVE || process.env.E2E_IN_CONTAINER) return "";
  const browser = createRequire(import.meta.url)("playwright").chromium.executablePath();
  // Headless runs use the smaller build beside it.
  const shells = browser.replace(/chromium-(\d+)\/.*$/, "chromium_headless_shell-$1");
  // Its folder is named after the platform (chrome-headless-shell-linux64).
  const file = [...(orNull(() => readdirSync(shells)) ?? []).map((d) => path.join(shells, d, "chrome-headless-shell")), browser].find((f) => existsSync(f));
  if (!file) return "this Playwright release's Chromium isn't installed";
  const missing = missingLibraries(run("ldd", [file]));
  return missing.length ? `Chromium's system libraries are missing: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ` and ${missing.length - 3} more` : ""}` : "";
}

/** The libraries `ldd` found no file for. */
export const missingLibraries = (ldd) => [...ldd.matchAll(/^\s*(\S+) => not found/gm)].map((m) => m[1]);

const inside = (root, file) => file === root || file.startsWith(root + path.sep);

/**
 * The files the environment names, as [file, the path it gets], each once: two mounts at one path are an error. Left out are
 * those the checkout's own mount brings along; a link from outside to a file in the checkout isn't one of them.
 */
export function namedFiles(root, env) {
  const at = FILES.map((k) => env[k]).filter(Boolean).map((f) => path.resolve(root, f)).filter((f) => existsSync(f));
  return [...new Set(at)].map((f) => [realpathSync(f), f]).filter(([real, f]) => !inside(root, real) || !inside(root, f));
}

/**
 * The arguments of `podman run` / `docker run` for run.mjs with `args`. `mounts`: folders mounted at their own path; `files`:
 * [file, the path it gets], read-only (the file itself, never its folder: that can be somebody's home). `user`: "uid:gid" when the container's root is really root (rootless()).
 */
export function containerArgs({ root, image, args, env, mounts = [], files = [], user = "" }) {
  return [
    "run", "--rm", "--init", "--ipc=host",
    // Fedora's SELinux keeps a container away from files that aren't labelled for it; relabelling a checkout would be worse.
    "--security-opt", "label=disable",
    // Real root would leave files behind that only root can remove.
    ...(user ? ["--user", user, "-e", "HOME=/tmp"] : []),
    ...[root, ...mounts].flatMap((dir) => ["-v", `${dir}:${dir}`]),
    ...files.flatMap(([file, at]) => ["-v", `${file}:${at}:ro`]),
    "-w", root,
    // As in e2e.yml: servers on "localhost" and Node's fetch() must agree on one address.
    "-e", "NODE_OPTIONS=--dns-result-order=ipv4first",
    "-e", "E2E_IN_CONTAINER=1",
    ...Object.keys(env).filter((k) => PASSED.test(k)).flatMap((k) => ["-e", k]),
    image, "node", "scripts/e2e/run.mjs", ...args,
  ];
}

/** Whether the engine runs without root rights, so that the container's root is the user outside. */
const rootless = (engine) =>
  engine === "podman" ? run(engine, ["info", "--format", "{{.Host.Security.Rootless}}"]).trim() === "true" : /name=rootless/.test(run(engine, ["info", "--format", "{{.SecurityOptions}}"]));

/**
 * Runs run.mjs with `args` in the container if this machine can't start the browser: resolves to its exit code, or to null
 * when the suites should run here.
 */
export async function inContainer(root, args) {
  let why;
  try {
    why = cantRunHere();
  } catch {
    return null; // no ldd, or Playwright isn't installed: the suites fail with their own message
  }
  if (!why) return null;
  const engine = ["podman", "docker"].find((c) => orNull(() => run(c, ["info"])) !== null);
  if (!engine) {
    console.log(`${why}, and there is no podman or docker to run the suites in. Trying anyway.`);
    return null;
  }
  const image = `mcr.microsoft.com/playwright:v${playwrightVersion(JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8")))}-noble`;
  console.log(`${why}, so the suites run in ${image} (${engine})${orNull(() => run(engine, ["image", "inspect", image])) ? "" : ": downloading it first, which takes a while"}`);
  // A worktree's git data is in the main checkout, and node_modules may be a link to another folder.
  const mounts = [orNull(() => path.resolve(root, run("git", ["rev-parse", "--git-common-dir"], root).trim())), orNull(() => realpathSync(path.join(root, "node_modules")))].filter((d) => d && !inside(root, d));
  const command = containerArgs({ root, image, args, env: process.env, mounts, files: namedFiles(root, process.env), user: rootless(engine) ? "" : `${process.getuid()}:${process.getgid()}` });
  const child = spawn(engine, command, { cwd: root, stdio: "inherit" });
  // The container goes when this process is told to.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  return new Promise((done) => {
    child.on("error", (e) => (console.log(`${engine} could not start: ${e.message}`), done(1)));
    child.on("close", (code) => done(code ?? 1));
  });
}
