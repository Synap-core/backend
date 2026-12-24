/**
 * A replicated view's category is DERIVED from its type (one derivation,
 * `getViewCategory`), never copied from the peer: a peer row carrying
 * category 'structured' for a pipeline would otherwise be stored wrong.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  values: vi.fn(),
  set: vi.fn(),
}));

vi.mock("../../client-pg.js", () => {
  const insert = () => ({
    values: (v: unknown) => {
      h.values(v);
      return {
        onConflictDoUpdate: (o: { set: unknown }) => {
          h.set(o.set);
          return Promise.resolve();
        },
      };
    },
  });
  return { db: { insert, query: {} } };
});

const { materializeEvent } = await import("../sync-materializer.js");

const ID = "22222222-2222-4222-8222-222222222222";
const ev = (data: Record<string, unknown>) => ({
  id: "e1",
  type: "view.update.completed",
  subjectType: "view",
  subjectId: ID,
  data,
  timestamp: new Date().toISOString(),
});

beforeEach(() => {
  h.values.mockReset();
  h.set.mockReset();
});

describe("materializeView derives category from type", () => {
  it.each([
    ["pipeline", "structured", "composite"],
    ["whiteboard", "structured", "canvas"],
    ["table", "composite", "structured"],
  ])("type %s with peer category %s is stored %s", async (type, peer, want) => {
    const r = await materializeEvent(ev({ type, category: peer }), {
      checkConflicts: false,
    });
    expect(r).toBe("applied");
    expect(h.values.mock.calls[0]![0].category).toBe(want);
    expect(h.set.mock.calls[0]![0].category).toBe(want);
  });

  it("an update with no type leaves the stored category alone", async () => {
    await materializeEvent(ev({ name: "x", category: "canvas" }), {
      checkConflicts: false,
    });
    expect(h.set.mock.calls[0]![0].category).toBeUndefined();
  });
});
