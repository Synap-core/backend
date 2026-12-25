/** The mint door's cap is the ONE constant the editor validates against. */
import { describe, expect, it } from "vitest";
import { MAX_GRANT_PERMISSIONS } from "@synap-core/types/grants";
import {
  describeGrantLimit,
  GrantInputSchema,
  scopesWithinLive,
} from "./key-grant.js";

const perms = (n: number) =>
  Array.from({ length: n }, (_, i) => `entity.k${i}.read`);

describe("GrantInputSchema.permissions", () => {
  it("accepts exactly MAX_GRANT_PERMISSIONS and refuses one more", () => {
    expect(MAX_GRANT_PERMISSIONS).toBe(128);
    expect(
      GrantInputSchema.safeParse({ permissions: perms(MAX_GRANT_PERMISSIONS) })
        .success
    ).toBe(true);
    expect(
      GrantInputSchema.safeParse({
        permissions: perms(MAX_GRANT_PERMISSIONS + 1),
      }).success
    ).toBe(false);
  });
});

describe("GrantInputSchema.workspaceIds: the pod place is an app's alone (decision 097415a5)", () => {
  const NIL = "00000000-0000-0000-0000-000000000000";
  it("a person's or an AI's key never names the pod place's reserved id", () => {
    const space = "7f1c2a4e-5b6d-4e8f-9a0b-1c2d3e4f5a6b";
    const ok = (workspaceIds: string[]) =>
      GrantInputSchema.safeParse({
        permissions: ["entity.person.create"],
        workspaceIds,
      }).success;
    expect(ok([space])).toBe(true);
    expect(ok([NIL])).toBe(false);
    expect(ok([space, NIL])).toBe(false);
  });
});

describe("a key cut down to an app's live grants never inherits the pod place (decision 097415a5)", () => {
  const NIL = "00000000-0000-0000-0000-000000000000";
  const A = "7f1c2a4e-5b6d-4e8f-9a0b-1c2d3e4f5a6b";
  const PROJECT = "2b1c2a4e-5b6d-4e8f-9a0b-1c2d3e4f5a6b";
  const live = (workspaceIds: string[]) => ({
    permissions: ["entity.person.create"],
    workspaceIds,
    projectIds: null,
    entityIds: null,
    expiresAt: null,
  });
  const app = [live([A]), live([NIL])];

  it("an AI an app connects gets the app's spaces, never its pod place", () => {
    const met = scopesWithinLive(
      [{ permissions: ["entity.person.create"] }],
      app,
      null
    );
    expect(met.map((s) => s.workspaceIds)).toEqual([[A]]);
    // Pinned to a project: never the pod place beside it.
    expect(
      scopesWithinLive(
        [{ permissions: ["entity.person.create"], projectIds: [PROJECT] }],
        app,
        null
      ).some((s) => s.workspaceIds?.includes(NIL))
    ).toBe(false);
  });

  it("a key that asks for the pod place keeps it", () => {
    expect(
      scopesWithinLive(
        [{ permissions: ["entity.person.create"], workspaceIds: [NIL] }],
        app,
        null
      ).map((s) => s.workspaceIds)
    ).toEqual([[NIL]]);
  });

  it("the limit reads as the pod place, never as a space id", () => {
    const limit = describeGrantLimit({
      clientId: "app_x",
      scopes: [{ permissions: ["entity.person.create"], workspaceIds: [NIL] }],
    });
    expect(limit).toContain("your pod (outside any space)");
    expect(limit).not.toContain(NIL);
  });
});
