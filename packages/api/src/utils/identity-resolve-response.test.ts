/**
 * buildIdentityResolveResponse — unit tests (no DB): how a resolution is put
 * on the wire. What a person is answered about a record they may not read is
 * tested on the real floor in `identity-resolve-response.pglite.test.ts`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const { findFirstMock } = vi.hoisted(() => ({ findFirstMock: vi.fn() }));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db: { query: { entities: { findFirst: findFirstMock } } },
  entities: { id: {}, deletedAt: {}, workspaceId: {}, userId: {} },
}));
// entityReadVisibleWhere only builds the (stubbed-away) `where` predicate —
// no-op it so this unit test doesn't pull in the workspace-membership query
// chain. The load-bearing logic under test is the findFirst-result → strip/keep
// branch, not the SQL the floor emits.
vi.mock("../access/entity-read-floor.js", () => ({
  entityReadVisibleWhere: vi.fn(() => ({})),
}));

import { buildIdentityResolveResponse } from "./identity-resolve-response.js";

type Resolution = Awaited<
  ReturnType<Parameters<typeof buildIdentityResolveResponse>[0]>
>;

const strongResolution = (): Resolution =>
  ({
    match: "strong",
    entity: {
      id: "entity-1",
      title: "Alice's Private Contact",
      type: "person",
    },
    candidates: [],
  }) as unknown as Resolution;

describe("buildIdentityResolveResponse", () => {
  beforeEach(() => findFirstMock.mockReset());

  it("strong + VISIBLE match → includes title/kind", async () => {
    findFirstMock.mockResolvedValue({ id: "entity-1" }); // visible
    const out = await buildIdentityResolveResponse(
      async () => strongResolution(),
      "alice-user-id"
    );
    expect(out.match).toBe("strong");
    expect(out.entityId).toBe("entity-1");
    expect(out.entityTitle).toBe("Alice's Private Contact");
    expect(out.entityKind).toBe("person");
  });

  it("weak-path candidates are passed through (already caller-scoped by the resolver)", async () => {
    const resolution = {
      match: "weak",
      entity: undefined,
      candidates: [{ id: "c1", title: "Cand One", type: "company" }],
    } as unknown as Resolution;
    const out = await buildIdentityResolveResponse(
      async () => resolution,
      "any-user"
    );
    expect(out.match).toBe("weak");
    // No strong entity → no visibility probe fired.
    expect(findFirstMock).not.toHaveBeenCalled();
    expect(out.candidates).toEqual([
      { entityId: "c1", title: "Cand One", kind: "company" },
    ]);
  });
});
