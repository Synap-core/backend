/**
 * A WITHDRAWN slot is never claimed by an approval: it would be marked done
 * while the live namesake stays pending. Pure: the real rung resolver.
 */
import { describe, it, expect, vi } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});

const { resolveSessionSlotClaimIndex } = await import("./permission-check.js");

const slot = (over: Record<string, unknown>): ExpectedOutput =>
  ({ kind: "document", label: "Board memo", ...over }) as ExpectedOutput;
const gone = { retiredAt: "2026-12-01T00:00:00.000Z" };

describe("resolveSessionSlotClaimIndex skips withdrawn slots", () => {
  it("rung 0 (declared label): the live namesake, not the record", () => {
    const slots = [slot({ key: "old", ...gone }), slot({ key: "new" })];
    expect(
      resolveSessionSlotClaimIndex(
        slots,
        undefined,
        "document",
        undefined,
        "Board memo"
      )
    ).toBe(1);
  });

  it("rung 1 (the change names the slot): the live namesake, not the record", () => {
    const slots = [slot({ key: "old", ...gone }), slot({ key: "new" })];
    expect(
      resolveSessionSlotClaimIndex(slots, { title: "Board memo" }, "document")
    ).toBe(1);
  });

  it("rung 1: only a withdrawn namesake claims nothing", () => {
    const slots = [slot({ key: "old", ...gone })];
    expect(
      resolveSessionSlotClaimIndex(slots, { title: "Board memo" }, "document")
    ).toBe(-1);
  });

  it("rung 2 (delegation): a withdrawn delegated slot is not claimed", () => {
    const slots = [
      slot({ key: "old", label: "Other", delegatedTo: "writer", ...gone }),
      slot({ key: "new", label: "Another", delegatedTo: "writer" }),
    ];
    expect(
      resolveSessionSlotClaimIndex(slots, { title: "x" }, "document", "writer")
    ).toBe(1);
  });
});
