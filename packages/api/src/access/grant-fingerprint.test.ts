import { describe, expect, it } from "vitest";
import type { KeyGrant } from "@synap/database";
import { grantFingerprint } from "./grant-fingerprint.js";

const grant = (
  over: Partial<KeyGrant["scopes"][number]> = {},
  clientId: string | null = null
) =>
  ({
    scopes: [
      {
        permissions: ["entity.finding.read", "document.read"],
        workspaceIds: ["w1", "w2"],
        projectIds: null,
        entityIds: null,
        ...over,
      },
    ],
    clientId,
  }) as unknown as KeyGrant;

describe("grantFingerprint", () => {
  it("is equal for the same grant in any order", () => {
    expect(grantFingerprint(grant())).toBe(
      grantFingerprint(
        grant({
          permissions: ["document.read", "entity.finding.read"],
          workspaceIds: ["w2", "w1"],
        })
      )
    );
  });

  it("differs as soon as a permission, a pin or the client differs", () => {
    const base = grantFingerprint(grant());
    expect(
      grantFingerprint(grant({ permissions: ["document.read"] }))
    ).not.toBe(base);
    expect(grantFingerprint(grant({ workspaceIds: ["w1"] }))).not.toBe(base);
    expect(grantFingerprint(grant({ workspaceIds: null }))).not.toBe(base);
    expect(grantFingerprint(grant({ projectIds: ["p1"] }))).not.toBe(base);
    expect(grantFingerprint(grant({}, "app-a"))).not.toBe(base);
  });

  it("a deny-all scope (revoked grant) is not the live grant", () => {
    expect(grantFingerprint(grant({ permissions: [] }))).not.toBe(
      grantFingerprint(grant())
    );
  });
});
