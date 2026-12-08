import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  // public/ is copied as is (map textures, coast files), but the admin page's theme boot script is code.
  { ignores: ["dist/", "node_modules/", ".e2e/", "public/*", "!public/admin-theme-boot.js"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "no-console": ["error", { allow: ["warn", "error", "log"] }],
    },
  },
  // Each runtime gets only its own globals, so a browser-only or Node-only name used in the wrong place is caught (in .js/.mjs
  // files: for TypeScript, typescript-eslint leaves undefined names to tsc). Tests and scripts span both (Node, plus
  // page.evaluate callbacks that run in the browser).
  { files: ["src/**", "admin/**", "public/**", "docs/**"], languageOptions: { globals: globals.browser } },
  { files: ["worker/**"], languageOptions: { globals: globals.serviceworker } },
  { files: ["tests/**", "scripts/**"], languageOptions: { globals: { ...globals.browser, ...globals.node } } },
  { files: ["*.js", "*.ts"], languageOptions: { globals: globals.node } },
  { files: ["public/admin-theme-boot.js"], languageOptions: { sourceType: "script" } },
  {
    // The admin page handles a personal access token: never log anything there.
    files: ["src/admin/**"],
    rules: { "no-console": "error" },
  },
  {
    // Tests and scripts get their temp folders from tempDir(), which removes them again (tests/temp.ts, scripts/e2e/temp.mjs).
    files: ["tests/**", "scripts/**"],
    ignores: ["scripts/e2e/temp.mjs"],
    rules: {
      "no-restricted-imports": ["error", { paths: ["node:fs", "node:fs/promises"].map((name) => ({ name, importNames: ["mkdtemp", "mkdtempSync"], message: "Use tempDir() instead: it removes the folder afterwards." })) }],
    },
  },
);
