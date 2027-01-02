import { defineConfig } from "vitest/config";

// The providers import `@synap-core/core`, whose config validates DATABASE_URL
// at import time. Nothing here connects; a placeholder satisfies the validation
// (the same one packages/search uses).
export default defineConfig({
  test: {
    environment: "node",
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      // Written for a source read with a plain `fetch`: it stubs the global one,
      // which the guarded fetch does not call. It needs a rewrite to run.
      "src/__tests__/integration.test.ts",
    ],
    env: {
      DATABASE_URL:
        process.env.DATABASE_URL ||
        "postgresql://postgres:synap_dev_password@localhost:5432/synap",
      NODE_ENV: "test",
    },
  },
});
