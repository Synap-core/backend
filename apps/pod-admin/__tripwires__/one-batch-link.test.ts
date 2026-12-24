/**
 * Pod admin's tRPC client batches through the SDK's own links
 * (`@synap-core/sdk/links` `podBatchLinks`): reads stream, so one slow read
 * never holds the fast ones batched with it, and writes stay one plain batch
 * (finding edf5e543, rules/read-performance "stream query batches", "never
 * copy a read path into an app"). A plain `httpBatchLink` for reads, or a
 * copied stream link, turns this red.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  join(__dirname, "..", "app", "providers.tsx"),
  "utf8"
);

describe("one batch link: the SDK's", () => {
  it("batches through podBatchLinks from @synap-core/sdk/links", () => {
    expect(source).toMatch(
      /import\s*\{[^}]*\bpodBatchLinks\b[^}]*\}\s*from\s*"@synap-core\/sdk\/links"/
    );
    expect(source).toMatch(/podBatchLinks\(\s*\{/);
  });

  it("builds no batch or stream link of its own", () => {
    expect(source).not.toMatch(/\bhttpBatchLink\s*\(/);
    expect(source).not.toMatch(/\bhttpBatchStreamLink\b/);
  });
});
