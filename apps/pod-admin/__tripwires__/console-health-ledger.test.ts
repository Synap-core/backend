/**
 * The console's health reads the errors Next reports, through ONE ledger.
 *
 * 10 Dec 2026: every page returned 500 for hours while `/api/health` stayed
 * green. The signal needs two ends that nothing type-checks together: the
 * hook (`instrumentation.ts` exporting `onRequestError`, which Next finds by
 * file name and export name) and the route reading the same ledger module.
 * Rename either and health goes green again without a test failing. Derived
 * from the files, not a hand-kept list.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

describe("console health ledger wiring", () => {
  it("instrumentation.ts exports onRequestError and writes the ledger", () => {
    const src = read("instrumentation.ts");
    expect(src).toMatch(
      /export const onRequestError\b|export (async )?function onRequestError\b/
    );
    expect(src).toMatch(/from "\.\/lib\/error-ledger"/);
    expect(src).toMatch(/getErrorLedger\(\)\s*\.record\(/);
  });

  it("/api/health reads the same ledger module, and is not static", () => {
    const src = read("app/api/health/route.ts");
    expect(src).toMatch(/from "(\.\.\/)+lib\/error-ledger"/);
    expect(src).toMatch(/getErrorLedger\(\)/);
    expect(src).not.toMatch(/force-static/);
  });

  it("the ledger is one process-wide slot, not a module variable (instrumentation is bundled apart)", () => {
    const src = read("lib/error-ledger.ts");
    expect(src).toMatch(/Symbol\.for\("synap\.pod-admin\.error-ledger"\)/);
    expect(src).toMatch(/globalThis/);
  });
});
