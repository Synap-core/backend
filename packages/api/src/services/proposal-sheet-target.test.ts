/**
 * The confirm sheet's trust read (`proposal-sheet-target.ts`).
 *
 * Negative control: with `isTrustedEntryFor` matching on a prefix or ignoring
 * the document hash, the "exact client_id" and "document changed" cases fail.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@synap/database", () => ({ db: {}, eq: vi.fn() }));
vi.mock("@synap/database/schema", () => ({
  oauthClients: {},
  podSettings: {},
}));
vi.mock("../routers/oauth/app-client.js", () => ({
  isAppClientId: vi.fn(),
  loadLiveApp: vi.fn(),
}));

import { isTrustedEntryFor, sheetTargetOf } from "./proposal-sheet-target.js";

const CLIENT = "https://app.example.com/client.json";
const reg = {
  redirectUris: ["https://app.example.com/cb"],
  documentSha256: "aaa",
};

describe("isTrustedEntryFor", () => {
  it("matches the exact client_id", () => {
    expect(isTrustedEntryFor([{ clientId: CLIENT }], CLIENT, "aaa")).toBe(true);
    expect(isTrustedEntryFor([{ clientId: CLIENT }], `${CLIENT}x`, "aaa")).toBe(
      false
    );
    expect(isTrustedEntryFor([{ clientId: `${CLIENT}/` }], CLIENT, "aaa")).toBe(
      false
    );
  });

  it("lapses when the document changed", () => {
    const entries = [{ clientId: CLIENT, documentSha256: "aaa" }];
    expect(isTrustedEntryFor(entries, CLIENT, "aaa")).toBe(true);
    expect(isTrustedEntryFor(entries, CLIENT, "bbb")).toBe(false);
    expect(isTrustedEntryFor(entries, CLIENT, null)).toBe(false);
  });

  it("reads nothing as untrusted", () => {
    for (const bad of [
      undefined,
      null,
      "x",
      {},
      [null],
      [{}],
      [{ clientId: 3 }],
    ]) {
      expect(isTrustedEntryFor(bad, CLIENT, "aaa")).toBe(false);
    }
  });
});

describe("sheetTargetOf", () => {
  it("a trusted client returns only its registered redirect URIs", () => {
    expect(
      sheetTargetOf({
        clientId: CLIENT,
        trustedEntries: [{ clientId: CLIENT, documentSha256: "aaa" }],
        client: reg,
      })
    ).toEqual({ trusted: true, redirectUris: reg.redirectUris });
  });

  it("an untrusted, unknown or unregistered client carries nothing", () => {
    const entries = [{ clientId: CLIENT }];
    expect(
      sheetTargetOf({ clientId: CLIENT, trustedEntries: [], client: reg })
    ).toEqual({ trusted: false });
    expect(
      sheetTargetOf({ clientId: CLIENT, trustedEntries: entries, client: null })
    ).toEqual({ trusted: false });
    expect(
      sheetTargetOf({
        clientId: CLIENT,
        trustedEntries: entries,
        client: { ...reg, redirectUris: [] },
      })
    ).toEqual({ trusted: false });
  });
});
