/**
 * The confirm sheet's target read (`proposal-sheet-target.ts`). The trust rule
 * itself is `podAppTrusted`'s and has its own tests; this pins that the sheet
 * asks it, and sends nothing when it says no.
 *
 * Negative control: with `resolveSheetTarget` not asking the trust reader
 * (always trusted), the "untrusted" case fails.
 */
import { describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, { db: {} })
);
vi.mock("@synap/database/schema", () => ({ oauthClients: {} }));
vi.mock("../routers/oauth/app-client.js", () => ({ podAppTrusted: vi.fn() }));

import { resolveSheetTarget } from "./proposal-sheet-target.js";

const CLIENT = "https://app.example.com/client.json";
const URIS = ["https://app.example.com/cb"];

describe("resolveSheetTarget", () => {
  it("a trusted client returns only its registered redirect URIs", async () => {
    const trusted = vi.fn(async () => true);
    expect(
      await resolveSheetTarget(CLIENT, {
        trusted,
        redirectUris: async () => URIS,
      })
    ).toEqual({ trusted: true, redirectUris: URIS });
    expect(trusted).toHaveBeenCalledWith(CLIENT);
  });

  it("an untrusted client carries nothing, and its URIs are never read", async () => {
    const redirectUris = vi.fn(async () => URIS);
    expect(
      await resolveSheetTarget(CLIENT, {
        trusted: async () => false,
        redirectUris,
      })
    ).toEqual({ trusted: false });
    expect(redirectUris).not.toHaveBeenCalled();
  });

  it("a trusted client with no registered redirect URI carries nothing", async () => {
    expect(
      await resolveSheetTarget(CLIENT, {
        trusted: async () => true,
        redirectUris: async () => [],
      })
    ).toEqual({ trusted: false });
  });
});
