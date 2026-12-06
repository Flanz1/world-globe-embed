import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", ".e2e/", "public/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      "no-console": ["error", { allow: ["warn", "error", "log"] }],
    },
  },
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
