/**
 * Which host the pod frames, the frame policy of the ONE route that gets it,
 * and which messages count.
 *
 * Negative control: with `isConnectFrameRequest` true for every path, or
 * `trustedFrameOrigin` accepting any https host, the CSP-on-other-routes and
 * foreign-host cases fail.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proxy } from "../proxy";
import {
  CONNECT_FRAME_SANDBOX,
  connectFramePolicy,
  connectFrameSources,
  connectFrameTrust,
  isConnectFrameRequest,
  parentDomainOf,
  parseConnectFrameTrust,
  readConnectFrameMessage,
  trustedFrameOrigin,
} from "./connect-frame";
import {
  FRAME_CSP_ENV,
  FRAME_CSP_POLICY,
  frameAncestorsRule,
  frameCspHeaders,
} from "./frame-csp";

const cp = connectFrameTrust({ CONTROL_PLANE_URL: "https://api.synap.live" });

describe("the origin the pod trusts", () => {
  it("a Control Plane trusts its parent domain: connect.synap.live", () => {
    expect(cp).toEqual({ exact: [], parent: "synap.live" });
    expect(trustedFrameOrigin("https://connect.synap.live/?t=1", cp)).toBe(
      "https://connect.synap.live"
    );
  });
  it("a pod's own broker trusts that exact origin only", () => {
    const own = connectFrameTrust({
      NANGO_CONNECT_URL: "https://connect.example.org/",
    });
    expect(own.exact).toEqual(["https://connect.example.org"]);
    expect(trustedFrameOrigin("https://connect.example.org/x", own)).toBe(
      "https://connect.example.org"
    );
    expect(trustedFrameOrigin("https://other.example.org/x", own)).toBeNull();
  });
  it("refuses http, other domains, lookalikes, ports, credentials, IPs, junk", () => {
    for (const link of [
      "http://connect.synap.live/",
      "https://connect.evil.example/",
      "https://connect.synap.live.evil.example/",
      "https://evilsynap.live/",
      "https://connect.synap.live:8443/",
      "https://user:pw@connect.synap.live/",
      "https://synap.live/",
      "https://127.0.0.1/",
      "javascript:alert(1)",
      "not a url",
      null,
      undefined,
      42,
    ]) {
      expect(trustedFrameOrigin(link, cp), String(link)).toBeNull();
    }
  });
  it("trusts nothing without a deploy that says so, or with an http or IP one", () => {
    expect(connectFrameTrust({})).toEqual({ exact: [], parent: null });
    expect(connectFrameTrust({ CONTROL_PLANE_URL: "http://cp.test" })).toEqual({
      exact: [],
      parent: null,
    });
    expect(
      connectFrameTrust({ CONTROL_PLANE_URL: "https://10.0.0.1" })
    ).toEqual({ exact: [], parent: null });
  });
  it("one label up, never a whole public suffix", () => {
    expect(parentDomainOf("api.synap.live")).toBe("synap.live");
    expect(parentDomainOf("synap.live")).toBe("synap.live");
    expect(parentDomainOf("cp.example.co.uk")).toBe("cp.example.co.uk");
    expect(parentDomainOf("co.uk")).toBeNull();
    expect(parentDomainOf("localhost")).toBeNull();
  });
  it("reads back what the route sends, anything odd as none", () => {
    expect(parseConnectFrameTrust(cp)).toEqual(cp);
    expect(parseConnectFrameTrust(null)).toEqual({ exact: [], parent: null });
    expect(
      parseConnectFrameTrust({ exact: ["http://x.test", 1], parent: "com" })
    ).toEqual({ exact: [], parent: null });
  });
});

describe("the frame policy", () => {
  it("names the trusted sources; 'none' when there are none", () => {
    expect(connectFrameSources(cp)).toEqual(["https://*.synap.live"]);
    expect(connectFramePolicy(cp)).toBe("frame-src https://*.synap.live");
    expect(connectFramePolicy({ exact: [], parent: null })).toBe(
      "frame-src 'none'"
    );
  });
  it("only the connect page of a person from an app", () => {
    const q = (s: string) => new URLSearchParams(s);
    const ok = "app=app_1&return=https%3A%2F%2Fapp.example%2Fdone";
    expect(isConnectFrameRequest("/sources/add", q(ok))).toBe(true);
    expect(isConnectFrameRequest("/sources/add/", q(ok))).toBe(true);
    expect(isConnectFrameRequest("/sources/add", q(""))).toBe(false);
    expect(isConnectFrameRequest("/sources/add", q("app=app_1"))).toBe(false);
    expect(
      isConnectFrameRequest("/sources/add", q("app=a&return=http://x"))
    ).toBe(false);
    expect(isConnectFrameRequest("/sources", q(ok))).toBe(false);
    expect(isConnectFrameRequest("/sources/add/other", q(ok))).toBe(false);
    expect(isConnectFrameRequest("/home", q(ok))).toBe(false);
  });
  it("frameCspHeaders puts it in the enforced header; the default stays 'none'", () => {
    const anc = frameAncestorsRule(undefined);
    expect(
      frameCspHeaders("enforce", false, anc, "frame-src https://*.synap.live")
    ).toEqual([
      {
        name: "Content-Security-Policy",
        value: `frame-src https://*.synap.live; ${anc}`,
      },
    ]);
    expect(frameCspHeaders("enforce", false, anc)).toEqual([
      { name: "Content-Security-Policy", value: `${FRAME_CSP_POLICY}; ${anc}` },
    ]);
  });
  it("the sandbox lets the popup work and not the page move", () => {
    const s = CONNECT_FRAME_SANDBOX.split(" ");
    expect(s).toEqual(
      expect.arrayContaining([
        "allow-scripts",
        "allow-same-origin",
        "allow-popups",
        "allow-popups-to-escape-sandbox",
      ])
    );
    for (const never of ["allow-top-navigation", "allow-modals"]) {
      expect(s).not.toContain(never);
    }
  });
});

describe("the proxy", () => {
  const saved = {
    csp: process.env[FRAME_CSP_ENV],
    cp: process.env.CONTROL_PLANE_URL,
  };
  // The gated routes ask the pod who this is: an unreachable pod answers 503
  // from the proxy, which still carries the frame policy.
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [k, v] of [
      [FRAME_CSP_ENV, saved.csp],
      ["CONTROL_PLANE_URL", saved.cp],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const run = (path: string) =>
    proxy(new NextRequest(new URL(path, "https://admin.pod.test")));
  const ancestors = frameAncestorsRule(undefined);
  const fromApp =
    "/sources/add?step=connect&app=app_1&return=https%3A%2F%2Fapp.example%2Fdone";

  it("this route, from an app: frame-src is the Connect UI's host and nothing else", async () => {
    delete process.env[FRAME_CSP_ENV];
    process.env.CONTROL_PLANE_URL = "https://api.synap.live";
    const res = await run(fromApp);
    expect(res.headers.get("content-security-policy")).toBe(
      `frame-src https://*.synap.live; ${ancestors}`
    );
  });

  it("every other route keeps frame-src 'none', this page without an app too", async () => {
    delete process.env[FRAME_CSP_ENV];
    process.env.CONTROL_PLANE_URL = "https://api.synap.live";
    for (const path of [
      "/login",
      "/home",
      "/sources",
      "/sources/add?step=connect",
      "/sources/add?app=app_1&return=http%3A%2F%2Fapp.example",
      "/settings",
    ]) {
      const csp = (await run(path)).headers.get("content-security-policy")!;
      expect(csp, path).toBe(`${FRAME_CSP_POLICY}; ${ancestors}`);
    }
  });

  it("without a trusted host the route is 'none' too", async () => {
    delete process.env[FRAME_CSP_ENV];
    delete process.env.CONTROL_PLANE_URL;
    const res = await run(fromApp);
    expect(res.headers.get("content-security-policy")).toBe(
      `${FRAME_CSP_POLICY}; ${ancestors}`
    );
  });
});

describe("readConnectFrameMessage", () => {
  const win = {};
  const expected = { origin: "https://connect.synap.live", source: win };
  const ev = (over: object) => ({
    origin: expected.origin,
    source: win,
    data: { type: "close" },
    ...over,
  });
  it("takes the four known types from that origin and window", () => {
    for (const type of ["ready", "connect", "error", "close"] as const) {
      expect(readConnectFrameMessage(ev({ data: { type } }), expected)).toEqual(
        { type }
      );
    }
  });
  it("drops a foreign origin, another window, no window, junk", () => {
    expect(
      readConnectFrameMessage(ev({ origin: "https://x.test" }), expected)
    ).toBeNull();
    expect(readConnectFrameMessage(ev({ source: {} }), expected)).toBeNull();
    expect(
      readConnectFrameMessage(ev({}), { origin: expected.origin, source: null })
    ).toBeNull();
    for (const data of ["close", null, [], 1, {}, { type: "go" }]) {
      expect(readConnectFrameMessage(ev({ data }), expected)).toBeNull();
    }
  });
});
