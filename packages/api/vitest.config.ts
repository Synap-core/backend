import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import path from "path";
import { readFileSync } from "fs";

// Test files that run without per-file isolation (opt-in): see the file.
const noIsolate: string[] = JSON.parse(
  readFileSync(path.resolve(__dirname, "vitest.no-isolate.json"), "utf8")
).files;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, path.resolve(__dirname, "../.."), "");

  return {
    test: {
      globals: true,
      environment: "node",
      // `.claude/worktrees/**` — never run stale agent-worktree copies of the
      // suite (they inflate/forge the count). The backend worktree lives above
      // this package's root so it's usually out of scope already; exclude it
      // explicitly so the invariant holds no matter where vitest is invoked.
      exclude: ["**/node_modules/**", "**/dist/**", "**/.claude/worktrees/**"],
      // A bare `new PGlite()` boots from a template data dir, not initdb
      // (SYNAP_PGLITE_TEMPLATE=0 turns it off): see the file.
      setupFiles: ["./src/__tests__/pglite-template.setup.ts"],
      env: {
        DATABASE_URL: (
          process.env.DATABASE_URL ||
          env.DATABASE_URL ||
          "postgresql://postgres:synap_dev_password@localhost:5432/synap"
        ).replace(/^'|'$/g, ""),
        NODE_ENV: "test",
      },
      coverage: {
        provider: "v8",
        reporter: ["text", "json", "html"],
        exclude: ["node_modules/", "dist/", "**/*.test.ts", "**/__tests__/**"],
      },
      testTimeout: 30000,
      hookTimeout: 30000,
      // Two projects, each file in exactly one (both inherit everything above;
      // vite concatenates their include/exclude onto it):
      //   api                   every test file, isolated as always, except
      //   tripwires-no-isolate  the opt-in list of vitest.no-isolate.json, run
      //                         with isolate:false (one module registry per
      //                         worker instead of one per file).
      // Rollback: revert; one file out: delete its line in the JSON.
      projects: [
        { extends: true, test: { name: "api", exclude: noIsolate } },
        {
          extends: true,
          test: {
            name: "tripwires-no-isolate",
            include: noIsolate,
            isolate: false,
          },
        },
      ],
    },
  };
});
