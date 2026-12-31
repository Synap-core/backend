/**
 * `intersectKeyGrants`: the reach of an outside AI's Synap AI turn (founder
 * decision 4) is what BOTH grants permit. Checked against the matcher itself
 * (`permits`), never against the function's own shape.
 *
 * Rows, each ruling out a wrong rule:
 *  - a request only one side permits is refused (rules out a union, and
 *    "the caller's grant alone" or "the ceiling alone");
 *  - places meet: the ceiling's space and the caller's object pin both hold;
 *  - an app's pod-wide read scope meets a space-pinned ceiling in that space
 *    only, and the caller's attribution (`clientId`) is kept;
 *  - no overlap is a deny-all scope, never an empty grant.
 *
 * `boundByAgentLimit` (decision 5): the outside AI's grant for its turn stays
 * within its ONE limit. A HELD AI (limited by its capabilities) with a legacy
 * `*` key reaches only its capabilities' writes (rules out "the key's grant
 * alone"); an AI whose key grant IS its limit keeps the key's grant as it is.
 */
import { describe, it, expect } from "vitest";
import { permits } from "@synap/governance-policy/grants";
import type { KeyGrant } from "@synap/database";
import { boundByAgentLimit, intersectKeyGrants } from "./grant-intersection.js";

const WS_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OBJ = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const grant = (
  permissions: string[],
  place: {
    workspaceIds?: string[] | null;
    entityIds?: string[] | null;
  } = {},
  clientId: string | null = null
): KeyGrant => ({
  scopes: [
    {
      permissions,
      workspaceIds: place.workspaceIds ?? null,
      projectIds: null,
      entityIds: place.entityIds ?? null,
    },
  ],
  clientId,
});

const allows = (g: KeyGrant, req: Parameters<typeof permits>[1]): boolean =>
  g.scopes.some((s) => permits(s, req));

describe("intersectKeyGrants", () => {
  it("permits only what both permit", () => {
    const ceiling = grant(["entity.read", "messaging.read"]);
    const caller = grant(["entity.read", "vault.read"]);
    const met = intersectKeyGrants(ceiling, caller);
    expect(allows(met, { subject: "entity", action: "read" })).toBe(true);
    // Only the ceiling holds it.
    expect(allows(met, { subject: "messaging", action: "read" })).toBe(false);
    // Only the caller holds it.
    expect(allows(met, { subject: "vault", action: "read" })).toBe(false);
  });

  it("places meet: the ceiling's space AND the caller's object", () => {
    const ceiling = grant(["entity.read"], { workspaceIds: [WS_A] });
    const caller = grant(["entity.read"], { entityIds: [OBJ] });
    const met = intersectKeyGrants(ceiling, caller);
    expect(
      allows(met, {
        subject: "entity",
        action: "read",
        workspaceId: WS_A,
        entityId: OBJ,
      })
    ).toBe(true);
    expect(
      allows(met, {
        subject: "entity",
        action: "read",
        workspaceId: WS_B,
        entityId: OBJ,
      })
    ).toBe(false);
    expect(
      allows(met, {
        subject: "entity",
        action: "read",
        workspaceId: WS_A,
        entityId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      })
    ).toBe(false);
  });

  it("a full-access ceiling leaves the caller's grant as it is", () => {
    const met = intersectKeyGrants(
      grant(["*"]),
      grant(["entity.note.read"], { workspaceIds: [WS_A] })
    );
    expect(
      allows(met, {
        subject: "entity",
        qualifier: "note",
        action: "read",
        workspaceId: WS_A,
      })
    ).toBe(true);
    expect(
      allows(met, {
        subject: "entity",
        qualifier: "note",
        action: "update",
        workspaceId: WS_A,
      })
    ).toBe(false);
  });

  it("an app's pod-wide read scope meets a space-pinned ceiling in that space only, and keeps the app's attribution", () => {
    const caller = grant(["entity.note.read"], {}, "app_public_x");
    const met = intersectKeyGrants(
      grant(["entity.read"], { workspaceIds: [WS_A] }),
      caller
    );
    const read = (workspaceId: string) =>
      allows(met, {
        subject: "entity",
        qualifier: "note",
        action: "read",
        workspaceId,
      });
    expect(read(WS_A)).toBe(true);
    expect(read(WS_B)).toBe(false);
    expect(met.clientId).toBe("app_public_x");
  });

  it("no overlap: one deny-all scope (permits nothing), never an empty grant", () => {
    const met = intersectKeyGrants(
      grant(["entity.read"]),
      grant(["vault.read"])
    );
    expect(met.scopes).toHaveLength(1);
    expect(met.scopes[0]!.permissions).toEqual([]);
    expect(allows(met, { subject: "entity", action: "read" })).toBe(false);
    expect(allows(met, { subject: "vault", action: "read" })).toBe(false);
  });
});

describe("boundByAgentLimit: an outside AI's turn stays within its one limit", () => {
  const star = grant(["*"]);

  it("a HELD AI's legacy `*` key reaches only its capabilities' writes (and every AI read)", () => {
    const bounded = boundByAgentLimit(star, {
      source: "capabilities",
      permissions: ["entity.note.create"],
    })!;
    const can = (action: string) =>
      allows(bounded, { subject: "entity", qualifier: "note", action });
    expect(can("create")).toBe(true);
    expect(can("read")).toBe(true);
    expect(can("update")).toBe(false);
    expect(can("delete")).toBe(false);
    expect(allows(bounded, { subject: "vault", action: "read" })).toBe(false);
  });

  it("a held AI's narrower key keeps the key's places: both bounds hold", () => {
    const bounded = boundByAgentLimit(
      grant(["entity.*"], { workspaceIds: [WS_A] }),
      { source: "capabilities", permissions: ["entity.note.create"] }
    )!;
    const create = (workspaceId: string) =>
      allows(bounded, {
        subject: "entity",
        qualifier: "note",
        action: "create",
        workspaceId,
      });
    expect(create(WS_A)).toBe(true);
    expect(create(WS_B)).toBe(false);
  });

  it("an AI whose key grant is its limit keeps the key's grant as it is", () => {
    const key = grant(["entity.note.update"], { workspaceIds: [WS_A] });
    expect(
      boundByAgentLimit(key, { source: "grant", permissions: ["*"] })
    ).toBe(key);
  });

  it("capabilities that bound nothing leave the key's grant; a key with no grant takes the limit", () => {
    expect(
      boundByAgentLimit(star, { source: "capabilities", permissions: [] })
    ).toBe(star);
    const alone = boundByAgentLimit(null, {
      source: "capabilities",
      permissions: ["entity.note.create"],
    })!;
    expect(
      allows(alone, { subject: "entity", qualifier: "note", action: "update" })
    ).toBe(false);
    expect(
      allows(alone, { subject: "entity", qualifier: "note", action: "create" })
    ).toBe(true);
  });
});

describe("the pod place never meets a pin (decision 097415a5)", () => {
  const NIL = "00000000-0000-0000-0000-000000000000";
  it("an app's pod-place scope met with a project-pinned ceiling is left out, never a scope no check can parse", () => {
    const met = intersectKeyGrants(
      {
        clientId: null,
        scopes: [
          {
            permissions: ["entity.person.create"],
            projectIds: ["2b1c2a4e-5b6d-4e8f-9a0b-1c2d3e4f5a6b"],
          },
        ],
      },
      {
        clientId: "app_x",
        scopes: [
          { permissions: ["entity.person.create"], workspaceIds: [NIL] },
        ],
      }
    );
    expect(met.scopes.some((s) => s.workspaceIds?.includes(NIL))).toBe(false);
    expect(met.scopes).toEqual([
      {
        permissions: [],
        workspaceIds: null,
        projectIds: null,
        entityIds: null,
      },
    ]);
  });

  it("met with an unpinned ceiling it stays the pod place", () => {
    const met = intersectKeyGrants(
      { clientId: null, scopes: [{ permissions: ["entity.person.create"] }] },
      {
        clientId: "app_x",
        scopes: [
          { permissions: ["entity.person.create"], workspaceIds: [NIL] },
        ],
      }
    );
    expect(met.scopes.map((s) => s.workspaceIds)).toEqual([[NIL]]);
  });
});
