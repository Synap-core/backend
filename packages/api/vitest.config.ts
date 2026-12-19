import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import path from "path";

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
        SYNAP_PGLITE_TEMPLATE: "0", // BENCH: BEFORE condition
      },
      coverage: {
        provider: "v8",
        reporter: ["text", "json", "html"],
        exclude: ["node_modules/", "dist/", "**/*.test.ts", "**/__tests__/**"],
      },
      // BENCH ONLY (nonce commits): per-file wall split.
      reporters: ["default", "./bench-reporter.ts"],
      testTimeout: 30000,
      hookTimeout: 30000,
    },
  };
});
