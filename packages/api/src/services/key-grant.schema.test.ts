/** The mint door's cap is the ONE constant the editor validates against. */
import { describe, expect, it } from "vitest";
import { MAX_GRANT_PERMISSIONS } from "@synap-core/types/grants";
import { GrantInputSchema } from "./key-grant.js";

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
