/// <reference types="vitest/config" />
import type { ServerResponse } from "node:http";
import { defineConfig, type Connect, type Plugin } from "vite";
import { buildBoot } from "./scripts/lib/build-boot.ts";
import { loadContent } from "./scripts/lib/content.ts";
import { renderLanding } from "./scripts/lib/landing.ts";
import { room } from "./scripts/lib/room.mjs";
import { generatePinFiles, generatePreviewPage, generateRouteFiles, generateRegionFiles, generateSlotPages, type ViewerModules } from "./scripts/lib/pages.ts";

const DEV_MODULES: ViewerModules = { globe: "/src/viewer/globe.ts", flat: "/src/viewer/flat.ts" };

/** Dev server only: serves /v/<slug>/, /preview/, /regions/<id>.json, /pins/, /routes/ and / from content/ on the fly. */
function devSlotPages(): Plugin {
  return {
    name: "dev-slot-pages",
    apply: "serve",
    configureServer(server) {
      // Connect doesn't await handlers: a failure (a content script throwing) goes to next(), which shows it, instead of an unhandled rejection.
      server.middlewares.use((req, res, next) => void serve(req, res, next).catch(next));
      async function serve(req: Connect.IncomingMessage, res: ServerResponse, next: Connect.NextFunction): Promise<unknown> {
        const url = new URL(req.url ?? "/", "http://x");
        const m = /^\/v\/([a-z0-9-]+)\/?$/.exec(url.pathname);
        const preview = url.pathname === "/preview/";
        const pin = /^\/pins\/([a-z0-9][a-z0-9-]{0,63})\.json$/.exec(url.pathname);
        const region = /^\/regions\/([a-z0-9][a-z0-9-]{0,63})\.json$/.exec(url.pathname);
        const route = /^\/routes\/([a-z0-9][a-z0-9-]{0,63})\.json$/.exec(url.pathname);
        if (!m && !preview && !region && !pin && !route && url.pathname !== "/" && url.pathname !== "/index.html") return next();
        const { content, errors } = loadContent();
        if (region) {
          const f = content && generateRegionFiles(content).find((r) => r.path === `regions/${region[1]}.json`);
          if (!f) return next();
          res.setHeader("Content-Type", "application/json");
          return res.end(f.json);
        }
        if (pin) {
          const f = content && generatePinFiles(content).find((p) => p.path === `pins/${pin[1]}.json`);
          if (!f) return next();
          res.setHeader("Content-Type", "application/json");
          return res.end(f.json);
        }
        if (route) {
          const f = content && generateRouteFiles(content).find((p) => p.path === `routes/${route[1]}.json`);
          if (!f) return next();
          res.setHeader("Content-Type", "application/json");
          return res.end(f.json);
        }
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        if (!content) {
          res.statusCode = 500;
          return res.end(`<pre>${errors.join("\n").replace(/</g, "&lt;")}</pre>`);
        }
        if (preview) return res.end(generatePreviewPage(content, await buildBoot(), DEV_MODULES).html);
        if (!m) return res.end(renderLanding(content));
        if (!url.pathname.endsWith("/")) {
          res.statusCode = 302;
          res.setHeader("Location", `${url.pathname}/${url.search}`);
          return res.end();
        }
        const page = generateSlotPages(content, await buildBoot(), DEV_MODULES).find(
          (p) => p.path === `v/${m[1]}/index.html`,
        );
        if (!page) return next();
        res.end(page.html);
      }
    },
  };
}

/**
 * Production build only: a strict Content-Security-Policy for the admin page. GitHub Pages can't send
 * headers, so it goes in a <meta> tag (which can't express frame-ancestors; main.ts refuses to run framed).
 * The dev server is left alone because Vite's client needs inline scripts and a websocket.
 */
/** The admin API's origin (worker/), the only other place the admin page may talk to. */
function adminApiOrigin(): string {
  const api = (process.env.VITE_ADMIN_API ?? "").trim();
  if (!api) return "";
  const u = new URL(api);
  if (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1") throw new Error("VITE_ADMIN_API must be an https:// address.");
  return u.origin;
}

export const ADMIN_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  // The editor fetches the map's coast file from this site; everything else goes through the admin API
  // (plus its WebSocket for "X is editing", listed as wss:// too for browsers that don't match it from https://).
  `connect-src 'self'${adminApiOrigin() ? ` ${adminApiOrigin()} ${adminApiOrigin().replace(/^http/, "ws")}` : ""}`,
  // The preview dialog shows this site's own preview/ page.
  "frame-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join("; ");

function adminCsp(): Plugin {
  return {
    name: "admin-csp",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!/(^|[\\/])admin[\\/]index\.html$/.test(ctx.filename)) return html;
        const out = html.replace(/<meta charset="utf-8">/i, (m) => `${m}\n<meta http-equiv="Content-Security-Policy" content="${ADMIN_CSP}">`);
        // Never ship the admin page without its policy because the charset tag it goes after was changed.
        if (out === html) throw new Error('admin/index.html: no <meta charset="utf-8"> to put the Content-Security-Policy after.');
        return out;
      },
    },
  };
}

export default defineConfig({
  // Relative by default so the same build works on flanz1.github.io/world-globe-embed/ and on a custom domain.
  base: process.env.BASE_PATH || "./",
  define: {
    __REPO__: JSON.stringify(process.env.GITHUB_REPOSITORY || "Flanz1/world-globe-embed"),
  },
  plugins: [devSlotPages(), adminCsp()],
  // The image-processing tests share the CPUs with the rest of the suite: vitest's 5 s limit fails them on a busy machine.
  // On a shared machine a run takes at most half the cores, and only what is idle (npx vitest --maxWorkers N for another number).
  test: { testTimeout: 20_000, ...(process.env.CI ? {} : { maxWorkers: room() }) },
  build: {
    target: "es2022",
    manifest: true,
    // The admin page's HTML names its script's imports, so they load alongside it (slot pages have a list of their own, see
    // preloadList in features.ts). No polyfill: a browser without modulepreload just finds them later.
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      input: { globe: "src/viewer/globe.ts", flat: "src/viewer/flat.ts", admin: "admin/index.html" },
      preserveEntrySignatures: "exports-only",
      output: { entryFileNames: "assets/[name]-[hash].js" },
    },
  },
});
