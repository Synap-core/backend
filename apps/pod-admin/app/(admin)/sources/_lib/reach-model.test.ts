import { describe, expect, it } from "vitest";
import { describeReach, scopeArea } from "./reach-model";
import { en, fr } from "./reach-copy";
import { catalogProblems } from "@synap-core/types/i18n";

describe("describeReach", () => {
  it("a read that named scopes says the areas, the scopes kept as written", () => {
    const scopes = [
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/calendar",
      "https://graph.microsoft.com/Mail.Read",
    ];
    expect(
      describeReach({ scopes, scopesReadAt: "2026-12-07T10:00:00.000Z" })
    ).toEqual({
      state: "listed",
      areas: [
        { area: "mail", readOnly: true },
        { area: "calendar", readOnly: false },
      ],
      scopes,
    });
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

describe("scopeArea", () => {
  it("never claims read only for a scope that changes things", () => {
    expect(scopeArea("Mail.ReadWrite").readOnly).toBe(false);
    expect(scopeArea("Mail.Send").readOnly).toBe(false);
    expect(scopeArea("channels:read")).toEqual({
      area: "messages",
      readOnly: true,
    });
  });

  it("says an unknown scope as other, never guessed", () => {
    expect(scopeArea("zoho.crm.ALL").area).toBe("other");
    expect(scopeArea("https://mail.google.com/").area).toBe("mail");
    expect(scopeArea("offline_access").area).toBe("stay");
  });
});

describe("reach catalogs", () => {
  it("the French draft holds every English key and parses", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});
