import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  accessRequestReviewUrl,
  sourcesConnectUrl,
  agentApprovalPageUrl,
  isPodAdminOrigin,
  toPodAdminOrigin,
} from "./pod-admin-origin.js";

const KEYS = ["POD_ADMIN_URL", "POD_ADMIN_DOMAIN", "PUBLIC_URL", "NODE_ENV"];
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

describe("toPodAdminOrigin", () => {
  it("a <name>.pod.synap.live pod's console is admin.<name>.pod.synap.live", () => {
    expect(toPodAdminOrigin("https://alice.pod.synap.live")).toBe(
      "https://admin.alice.pod.synap.live"
    );
  });

  it("a tenant zone names no console: the origin comes back unchanged", () => {
    expect(toPodAdminOrigin("https://pod.synap.live")).toBe(
      "https://pod.synap.live"
    );
  });

  it("a nested pod's console is pod-admin.<name>", () => {
    expect(toPodAdminOrigin("https://pod.alice.synap.live")).toBe(
      "https://pod-admin.alice.synap.live"
    );
  });

  it("a legacy flat pod's console is <name>-admin, never pod-admin.<zone>", () => {
    expect(toPodAdminOrigin("https://alice.synap.live")).toBe(
      "https://alice-admin.synap.live"
    );
    expect(toPodAdminOrigin("https://alice.synap.live")).not.toBe(
      "https://pod-admin.synap.live"
    );
  });

  it("the configured console wins over any convention", () => {
    process.env.POD_ADMIN_URL = "https://console.mycorp.io";
    process.env.POD_ADMIN_DOMAIN = "console.mycorp.io";
    expect(toPodAdminOrigin("https://synap.mycorp.io")).toBe(
      "https://console.mycorp.io"
    );
    expect(toPodAdminOrigin("https://alice.synap.live")).toBe(
      "https://console.mycorp.io"
    );
  });

  it("an invalid POD_ADMIN_URL is ignored, not followed", () => {
    process.env.POD_ADMIN_URL = "https://console.mycorp.io/path";
    expect(toPodAdminOrigin("https://pod.alice.synap.live")).toBe(
      "https://pod-admin.alice.synap.live"
    );
  });

  it("localhost goes to the local console dev server", () => {
    expect(toPodAdminOrigin("http://localhost:4000")).toBe(
      "http://localhost:4040"
    );
  });
});

describe("approval links and the console origin check", () => {
  it("a <name>.pod.synap.live pod's approval link names admin.<name>.pod.synap.live", () => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    expect(
      agentApprovalPageUrl("http://backend:4000/x", "k1", "claude-code")
    ).toBe(
      "https://admin.alice.pod.synap.live/approve-agent/k1?agentType=claude-code"
    );
  });

  it("a <name>.pod.synap.live pod: only its own console passes, not another tenant's nor its old name", () => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    const req = "http://backend:4000/x";
    expect(isPodAdminOrigin("https://admin.alice.pod.synap.live", req)).toBe(
      true
    );
    expect(isPodAdminOrigin("https://admin.bob.pod.synap.live", req)).toBe(
      false
    );
    expect(isPodAdminOrigin("https://pod-admin.alice.synap.live", req)).toBe(
      false
    );
    expect(isPodAdminOrigin("https://shop.alice.pod.synap.live", req)).toBe(
      false
    );
    // A UI lab's preview slots run unreleased pod-admin builds: they may read,
    // never approve a key or an OAuth consent.
    for (const n of [1, 2, 3]) {
      expect(
        isPodAdminOrigin(`https://preview-${n}.alice.pod.synap.live`, req)
      ).toBe(false);
    }
  });

  it("a flat pod's approval link names its own console", () => {
    process.env.PUBLIC_URL = "https://alice.synap.live";
    expect(
      agentApprovalPageUrl("http://backend:4000/x", "k1", "claude-code")
    ).toBe(
      "https://alice-admin.synap.live/approve-agent/k1?agentType=claude-code"
    );
  });

  it("only this pod's console passes the origin check", () => {
    process.env.PUBLIC_URL = "https://alice.synap.live";
    const req = "http://backend:4000/x";
    expect(isPodAdminOrigin("https://alice-admin.synap.live", req)).toBe(true);
    expect(isPodAdminOrigin("https://pod-admin.synap.live", req)).toBe(false);
    expect(isPodAdminOrigin("https://bob-admin.synap.live", req)).toBe(false);
  });
});

describe("accessRequestReviewUrl", () => {
  it("is the request's page in the pod's console, on its public URL", () => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    expect(accessRequestReviewUrl("req-1")).toBe(
      "https://admin.alice.pod.synap.live/access/requests/req-1"
    );
  });

  it("is null when the pod has no public URL (no host is invented)", () => {
    expect(accessRequestReviewUrl("abc")).toBeNull();
  });
});

describe("sourcesConnectUrl (the Sources step an AI's connect ask links)", () => {
  const ADMIN = "https://admin.alice.pod.synap.live";
  beforeEach(() => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
  });

  it("is /sources/add?step=service&service=<id> in the pod's console: not /connect, not /accounts/connect", () => {
    expect(sourcesConnectUrl({ service: "gmail" })).toBe(
      `${ADMIN}/sources/add?step=service&service=gmail`
    );
  });

  it("encodes the service id", () => {
    expect(sourcesConnectUrl({ service: "a b&c" })).toBe(
      `${ADMIN}/sources/add?step=service&service=a+b%26c`
    );
  });

  it("carries the owed ask, an install proposal and Back, in the connect page's own names", () => {
    const url = new URL(
      sourcesConnectUrl({
        service: "gmail",
        ask: {
          sessionId: "3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8",
          expectedLabel: "Gmail",
          askFingerprint: "fp-1",
        },
        proposalId: "4f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8",
        returnTo: "/sessions/s-1?tab=room",
      })!
    );
    expect(url.origin + url.pathname).toBe(`${ADMIN}/sources/add`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      step: "service",
      service: "gmail",
      session: "3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8",
      label: "Gmail",
      fp: "fp-1",
      proposal: "4f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8",
      return: "/sessions/s-1?tab=room",
    });
  });

  it.each(["https://evil.example/x", "//evil.example", "/\\evil", "relative"])(
    "drops a Back that is not a same-site path (%s)",
    (returnTo) => {
      expect(sourcesConnectUrl({ service: "gmail", returnTo })).toBe(
        `${ADMIN}/sources/add?step=service&service=gmail`
      );
    }
  );

  it("carries an app's already-checked https address with the app's id, never beside a path", () => {
    const url = new URL(
      sourcesConnectUrl({
        service: "gmail",
        appReturn: { appId: "app_1", url: "https://menteo.example/after" },
      })!
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      step: "service",
      service: "gmail",
      return: "https://menteo.example/after",
      app: "app_1",
    });
    const both = new URL(
      sourcesConnectUrl({
        service: "gmail",
        returnTo: "/sources",
        appReturn: { appId: "app_1", url: "https://menteo.example/after" },
      })!
    );
    expect(both.searchParams.get("return")).toBe("/sources");
    expect(both.searchParams.has("app")).toBe(false);
  });

  it("is null when the pod has no public URL", () => {
    delete process.env.PUBLIC_URL;
    expect(sourcesConnectUrl({ service: "gmail" })).toBeNull();
  });
});
