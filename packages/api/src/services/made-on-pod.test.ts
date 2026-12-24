/**
 * The pure parts of "Made on your pod" offers (backend#1704 review): an
 * address-less connection leaves the offers once a record of the reader names
 * it (so it is never recorded twice), and the sign-in door's "(host)" and
 * collision tails are trimmed from the name.
 */
import { describe, expect, it } from "vitest";
import {
  appNameWithoutHost,
  claimableApps,
  toClaimableApp,
} from "./made-on-pod.js";

const keyApp = (publicId: string, name: string, redirect?: string) =>
  toClaimableApp({
    publicId,
    name,
    mode: "key",
    oauthClientId: null,
    redirectUris: redirect ? [redirect] : [],
  });

describe("claimableApps", () => {
  it("an address-less key app is offered until a record of the reader carries its name", () => {
    const studio = keyApp("app_1", "Content Studio");
    expect(studio.address).toBeNull();
    expect(claimableApps([studio], [])).toHaveLength(1);
    // What "Record it as yours" wrote: its title is the offer's name.
    expect(
      claimableApps([studio], [{ address: null, title: studio.record.title }])
    ).toEqual([]);
    // A record of another name leaves it offered.
    expect(
      claimableApps([studio], [{ address: null, title: "Other app" }])
    ).toHaveLength(1);
  });

  it("an app with an address leaves once a record names its host", () => {
    const chat = keyApp("app_2", "Chat", "https://www.chat.example/cb");
    expect(
      claimableApps([chat], [{ address: "https://chat.example", title: "x" }])
    ).toEqual([]);
  });
});

describe("appNameWithoutHost", () => {
  it("trims the sign-in door's (host) tail, www. kept or not", () => {
    expect(
      appNameWithoutHost("Chat (chat.example)", "https://chat.example")
    ).toBe("Chat");
    expect(
      appNameWithoutHost("Chat (www.chat.example)", "https://www.chat.example")
    ).toBe("Chat");
  });
  it("trims the collision tail too", () => {
    expect(
      appNameWithoutHost(
        "Chat (chat.example) — https://chat.example/client.json",
        "https://chat.example"
      )
    ).toBe("Chat");
  });
  it("keeps a name with no address as written", () => {
    expect(appNameWithoutHost("  CRM  ", null)).toBe("CRM");
  });
});
