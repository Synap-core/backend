/**
 * The page a stranger opens for a published copy (`sharePageUrl`): with no
 * showcase site configured, the pod's OWN console serves it
 * (`apps/pod-admin/app/d/[token]`), so a hosted and a self-hosted pod both
 * hand out a working link (before: an unset `SYNAP_SHARE_PAGE_URL`, the
 * compose default and what the control plane leaves, meant no link at all).
 *
 * The discriminating rows: an UNSET showcase with a public URL (the old rule
 * gave nothing), a showcase that is set (it must still win), a host that
 * names no console (the console rule hands it back unchanged: the pod's API,
 * which serves no `/d/` page, must not be handed out), and no public URL.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sharePageBase, sharePageUrl } from "./deep-links.js";

const KEYS = [
  "SYNAP_SHARE_PAGE_URL",
  "PUBLIC_URL",
  "POD_ADMIN_URL",
  "POD_ADMIN_DOMAIN",
  "NODE_ENV",
];
let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("sharePageUrl: where a published copy is read", () => {
  it("no showcase site: the pod's own console serves /d/<token> (hosted)", () => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    expect(sharePageBase()).toBe("https://admin.alice.pod.synap.live");
    expect(sharePageUrl("tok_A-1")).toBe(
      "https://admin.alice.pod.synap.live/d/tok_A-1"
    );
  });

  it("no showcase site: the pod's own console, self-hosted and configured", () => {
    process.env.PUBLIC_URL = "https://pod.acme.io";
    expect(sharePageUrl("t")).toBe("https://pod-admin.acme.io/d/t");
    process.env.POD_ADMIN_URL = "https://console.acme.io";
    process.env.POD_ADMIN_DOMAIN = "console.acme.io";
    expect(sharePageUrl("t")).toBe("https://console.acme.io/d/t");
  });

  it("a showcase site that is set still wins, and an unusable one is ignored", () => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    process.env.SYNAP_SHARE_PAGE_URL = "https://share.example.com/";
    expect(sharePageUrl("t")).toBe("https://share.example.com/d/t");
    process.env.SYNAP_SHARE_PAGE_URL = "ftp://share.example.com";
    expect(sharePageUrl("t")).toBe("https://admin.alice.pod.synap.live/d/t");
  });

  it("the token is encoded into the path", () => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    expect(sharePageUrl("a/b c")).toBe(
      "https://admin.alice.pod.synap.live/d/a%2Fb%20c"
    );
  });

  it("no page: no public URL, or a host that names no console (the API itself)", () => {
    expect(sharePageBase()).toBeUndefined();
    expect(sharePageUrl("t")).toBeUndefined();
    // `pod.synap.live` is a tenant zone: the console rule returns it as is.
    process.env.PUBLIC_URL = "https://pod.synap.live";
    expect(sharePageUrl("t")).toBeUndefined();
  });
});
