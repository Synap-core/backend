/**
 * buildIdentityResolveResponse — unit tests (no DB): how a resolution is put
 * on the wire. What a person is answered about a record they may not read is
 * the resolver's, tested in `identity-resolve-response.pglite.test.ts`.
 */

import { describe, it, expect } from "vitest";

import { buildIdentityResolveResponse } from "./identity-resolve-response.js";

type Resolution = Parameters<typeof buildIdentityResolveResponse>[0];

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
  it("a strong match → includes title/kind", async () => {
    const out = await buildIdentityResolveResponse(
      strongResolution(),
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
    const out = await buildIdentityResolveResponse(resolution, "any-user");
    expect(out.match).toBe("weak");
    expect(out.candidates).toEqual([
      { entityId: "c1", title: "Cand One", kind: "company" },
    ]);
  });
});
