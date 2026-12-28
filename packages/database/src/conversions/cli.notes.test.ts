/**
 * What the runner says beside its counts: making the records of a kind pod-wide
 * changes who reads and edits them, so the operator reads that in words, in the
 * dry run and after the apply. The engine and the connection are stood in.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ moved: 0 }));
vi.mock("postgres", () => ({ default: () => ({ end: async () => {} }) }));
vi.mock("./engine.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runConversions: async (_sql: unknown, manifest: { ops: unknown[] }) => ({
    hadError: false,
    results: (manifest.ops as Array<{ op: string; opKey: string }>).map(
      (o) => ({
        op: o.op,
        opKey: o.opKey,
        status: "dry-run",
        counts: h.moved ? { entitiesRescoped: h.moved } : {},
      })
    ),
  }),
}));

import { runConversionsCli } from "./cli.js";

async function said(opKey: string): Promise<string> {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  expect(
    await runConversionsCli(["--only", opKey], { DATABASE_URL: "postgres://x" })
  ).toBe(0);
  return log.mock.calls.flat().join("\n");
}

describe("what the runner says about records made pod-wide", () => {
  afterEach(() => vi.restoreAllMocks());

  it("says who reads and edits them afterwards, and that search lags", async () => {
    h.moved = 2;
    const text = await said("w2b.reconcile.person");
    expect(text).toContain("the members of its space still read it");
    expect(text).toContain("being on the pod is no longer enough");
    expect(text).toContain("Search keeps the old copy");
  });

  it("says nothing when no record moves, nor for another step", async () => {
    h.moved = 0;
    expect(await said("w2b.reconcile.person")).not.toContain("Search keeps");
    h.moved = 2;
    expect(await said("w10.declare.note")).not.toContain("Search keeps");
  });
});
