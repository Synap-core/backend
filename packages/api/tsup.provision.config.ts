import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    "scripts/create-admin-cli": "src/scripts/create-admin-cli.ts",
    "scripts/user-admin-cli": "src/scripts/user-admin-cli.ts",
    "scripts/field-crypto": "src/scripts/field-crypto-cli.ts",
    "scripts/run-conversions": "src/scripts/run-conversions-cli.ts",
    "scripts/backfill-session-spaces":
      "src/scripts/backfill-session-spaces-cli.ts",
    "scripts/backfill-app-access": "src/scripts/backfill-app-access-cli.ts",
    "scripts/backfill-fal-bookmarks":
      "src/scripts/backfill-fal-bookmarks-cli.ts",
    "scripts/enqueue-entity-embeddings":
      "src/scripts/enqueue-entity-embeddings-cli.ts",
    "scripts/grade-old-runs": "src/scripts/grade-old-runs-cli.ts",
  },
  format: ["esm"],
  sourcemap: true,
  outDir: "dist",
  splitting: false,
  // The bundles are ESM and inline CommonJS packages (pino, through
  // `@synap-core/core`) whose `require("os")` esbuild turns into a throwing
  // `__require`. Give them a real `require`: the fal backfill CLI died on the
  // pod with "Dynamic require of "os" is not supported" without it.
  banner: {
    js: "import { createRequire as __synapCreateRequire } from 'node:module'; const require = __synapCreateRequire(import.meta.url);",
  },
  noExternal: [
    "@synap-core/types",
    "@synap-core/core",
    "@synap-core/hub-protocol",
  ],
  external: [
    "@synap/database",
    "@synap/database/schema",
    "@synap/storage",
    "@synap/jobs",
    "@synap/auth",
    "@synap/events",
    "drizzle-orm",
    "bcrypt",
    "dotenv",
    "dotenv/config",
  ],
});
