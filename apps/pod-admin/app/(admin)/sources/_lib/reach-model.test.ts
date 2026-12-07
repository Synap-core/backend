import { describe, expect, it } from "vitest";
import { describeReach, scopeLabel } from "./reach-model";
import { en, fr } from "./reach-copy";
import { catalogProblems } from "@synap-core/types/i18n";

describe("describeReach", () => {
  it("a read that named scopes lists them, capped, with the rest counted", () => {
    const view = describeReach({
      scopes: ["repo", "read:org", "user:email", "workflow"],
      scopesReadAt: "2026-12-07T10:00:00.000Z",
    });
    expect(view).toMatchObject({ state: "listed", hidden: 1 });
    if (view.state !== "listed") throw new Error("listed");
    expect(view.shown.map((s) => s.label)).toEqual([
      "repo",
      "read:org",
      "user:email",
    ]);
    expect(view.all).toHaveLength(4);
  });

  it("a read that named none is 'not reported' — never an empty list", () => {
    expect(
      describeReach({ scopes: null, scopesReadAt: "2026-12-07T10:00:00Z" })
    ).toEqual({ state: "not_reported" });
    expect(
      describeReach({ scopes: [], scopesReadAt: "2026-12-07T10:00:00Z" })
    ).toEqual({ state: "not_reported" });
  });

  it("no read yet is 'not read', a different fact from 'not reported'", () => {
    expect(describeReach({ scopes: null, scopesReadAt: null })).toEqual({
      state: "not_read",
    });
    // An older pod that does not send the fields at all.
    expect(describeReach({})).toEqual({ state: "not_read" });
  });
});

describe("scopeLabel", () => {
  it("a URL scope reads by its last path segment", () => {
    expect(scopeLabel("https://www.googleapis.com/auth/gmail.readonly")).toBe(
      "gmail.readonly"
    );
    expect(scopeLabel("https://graph.microsoft.com/Mail.Read")).toBe(
      "Mail.Read"
    );
    expect(scopeLabel("https://mail.google.com/")).toBe("mail.google.com");
  });

  it("any other scope reads as written", () => {
    expect(scopeLabel("channels:read")).toBe("channels:read");
    expect(scopeLabel("offline_access")).toBe("offline_access");
  });
});

describe("reach catalogs", () => {
  it("the French draft holds every English key and parses", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});
