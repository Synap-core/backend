/**
 * `resolveServiceIdFor`: the service an action on the outside world lands on,
 * from what the pod knows of its destination (plan 3.7, design §4.3), and the
 * mark coverage of the destinations the pod sends to today.
 */
import { describe, expect, it } from "vitest";
import { resolveServiceIdFor, resolveServiceMark } from "./index.js";

describe("resolveServiceIdFor", () => {
  it("a connector or tool name, whole, dashed or by its first word", () => {
    expect(resolveServiceIdFor({ provider: "WhatsApp" })).toBe("whatsapp");
    expect(resolveServiceIdFor({ provider: "hcloud" })).toBe("hetzner");
    expect(resolveServiceIdFor({ provider: "hetzner_cloud" })).toBe("hetzner");
    expect(resolveServiceIdFor({ provider: "Cal.com" })).toBe("calcom");
    expect(resolveServiceIdFor({ provider: "stalwart" })).toBe("email");
    // The catalog's Spotify source (app-bases #231) is named by its mark.
    expect(resolveServiceIdFor({ provider: "spotify" })).toBe("spotify");
  });

  it("a connection's credential names its service; a secret's reference names none", () => {
    expect(resolveServiceIdFor({ credentialRef: "nango://github" })).toBe(
      "github"
    );
    expect(resolveServiceIdFor({ credentialRef: "nango://stripe" })).toBe(
      "stripe"
    );
    expect(
      resolveServiceIdFor({ credentialRef: "vault://5a0c1d2e-secret-ref" })
    ).toBeNull();
  });

  it("a web address names the service it belongs to", () => {
    expect(resolveServiceIdFor({ host: "api.stripe.com" })).toBe("stripe");
    expect(resolveServiceIdFor({ host: "https://api.hetzner.cloud/v1" })).toBe(
      "hetzner"
    );
    expect(resolveServiceIdFor({ host: "landing.vercel.app" })).toBe("vercel");
    // A bare word or a label with no domain is not a host.
    expect(resolveServiceIdFor({ host: "pod-prod (eve)" })).toBeNull();
  });

  it("the name first, then the credential, then the address", () => {
    expect(
      resolveServiceIdFor({
        provider: "stripe",
        credentialRef: "nango://github",
        host: "api.hetzner.cloud",
      })
    ).toBe("stripe");
    expect(
      resolveServiceIdFor({
        provider: "my-own-tool",
        credentialRef: "nango://github",
        host: "api.hetzner.cloud",
      })
    ).toBe("github");
    expect(
      resolveServiceIdFor({
        provider: "my-own-tool",
        host: "api.hetzner.cloud",
      })
    ).toBe("hetzner");
  });

  it("nothing known is null, never a guess", () => {
    expect(resolveServiceIdFor({})).toBeNull();
    expect(resolveServiceIdFor({ provider: "acme-crm" })).toBeNull();
    expect(resolveServiceIdFor({ host: "internal.example.org" })).toBeNull();
  });
});

/**
 * Where the pod sends today: the messaging tools a message goes out through,
 * the hosts a webhook is wired to (`inbound_source.connect`: vercel, github),
 * the deploy and tool hosts. Each must draw a mark of its own, never the
 * neutral glyph by accident.
 */
const DESTINATIONS_IN_USE = [
  // messages sent outside
  "whatsapp",
  "linkedin",
  "telegram",
  "discord",
  "gmail",
  "email",
  "stalwart",
  "smtp",
  "instagram",
  "messenger",
  "slack",
  // webhook hosts
  "vercel",
  "github",
  // deploys and tools
  "coolify",
  "hetzner",
  "hcloud",
  "stripe",
  "n8n",
  "resend",
  "cal.com",
  "apify",
  "notion",
  "linear",
  "google-calendar",
  // a call with no known service, a hook
  "http",
  "webhook",
] as const;

describe("mark coverage of the destinations in use", () => {
  it.each(DESTINATIONS_IN_USE)("%s resolves to a known service", (dest) => {
    const id = resolveServiceIdFor({ provider: dest });
    expect(id, dest).not.toBeNull();
    const mark = resolveServiceMark(id);
    expect(mark.known).toBe(true);
    expect(mark.name.trim()).not.toBe("");
  });
});
