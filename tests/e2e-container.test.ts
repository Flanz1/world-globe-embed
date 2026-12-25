import { describe, expect, it } from "vitest";
import { containerArgs, missingLibraries } from "../scripts/e2e/container.mjs";

const base = { root: "/work/repo", image: "img", args: ["--jobs", "1", "view"], env: {} };

describe("the e2e container", () => {
  it("reads the missing libraries from ldd", () => {
    expect(missingLibraries("\tlinux-vdso.so.1 (0x0)\n\tlibatk-1.0.so.0 => not found\n\tlibc.so.6 => /lib64/libc.so.6 (0x0)\n\tlibgbm.so.1 => not found\n")).toEqual(["libatk-1.0.so.0", "libgbm.so.1"]);
    expect(missingLibraries("\tlibc.so.6 => /lib64/libc.so.6 (0x0)\n")).toEqual([]);
  });
  it("mounts the checkout at its own path and runs the runner with the same arguments", () => {
    const a = containerArgs({ ...base, mounts: ["/work/main/.git"] });
    expect(a.join(" ")).toContain("-v /work/repo:/work/repo -v /work/main/.git:/work/main/.git -w /work/repo");
    expect(a.slice(a.indexOf("img"))).toEqual(["img", "node", "scripts/e2e/run.mjs", "--jobs", "1", "view"]);
  });
  it("passes on only the suites' own settings, by name", () => {
    const a = containerArgs({ ...base, env: { E2E_MAX_RETRIES: "0", TILES_MAP: "/x/map.jpg", GITHUB_TOKEN: "secret", HOME: "/home/me" } });
    const env = a.filter((_, i) => a[i - 1] === "-e");
    expect(env).toEqual(["NODE_OPTIONS=--dns-result-order=ipv4first", "E2E_IN_CONTAINER=1", "E2E_MAX_RETRIES", "TILES_MAP"]);
    expect(a.join(" ")).not.toContain("secret");
  });
  it("mounts a named file by itself and read-only", () => {
    expect(containerArgs({ ...base, files: [["/data/real.jpg", "/home/me/map.jpg"]] }).filter((x) => x.includes("/home/me"))).toEqual(["/data/real.jpg:/home/me/map.jpg:ro"]);
  });
  it("runs as the given user, or as the container's root", () => {
    expect(containerArgs({ ...base, user: "1000:1000" }).join(" ")).toContain("--user 1000:1000");
    expect(containerArgs(base)).not.toContain("--user");
  });
});
