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
  conventionConnectOrigin,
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
  it("a Control Plane api.<domain> trusts exactly https://connect.<domain>", () => {
    expect(cp).toEqual({ exact: ["https://connect.synap.live"] });
    expect(trustedFrameOrigin("https://connect.synap.live/?t=1", cp)).toBe(
      "https://connect.synap.live"
    );
  });
  it("a pod's own broker trusts that exact origin, and it wins over the convention", () => {
    const own = connectFrameTrust({
      NANGO_CONNECT_URL: "https://connect.example.org/",
      CONTROL_PLANE_URL: "https://api.synap.live",
    });
    expect(own.exact).toEqual(["https://connect.example.org"]);
    expect(trustedFrameOrigin("https://connect.example.org/x", own)).toBe(
      "https://connect.example.org"
    );
    expect(trustedFrameOrigin("https://connect.synap.live/x", own)).toBeNull();
  });
  it("refuses a client pod, a sibling host, http, lookalikes, ports, credentials, IPs, junk", () => {
    for (const link of [
      "https://x.pod.synap.live/",
      "https://admin.x.pod.synap.live/",
      "https://api.synap.live/",
      "https://app.synap.live/",
      "https://nango.synap.live/",
      "https://connect.pod.synap.live/",
      "http://connect.synap.live/",
      "https://connect.evil.example/",
      "https://connect.synap.live.evil.example/",
      "https://evilconnect.synap.live/",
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
  it("a Control Plane host that does not fit the convention frames nothing", () => {
    for (const url of [
      "https://cp.example.com",
      "https://synap.live",
      "https://api.localhost",
      "https://apis.example.com",
      "http://api.synap.live",
      "https://api.synap.live:8443",
      "https://10.0.0.1",
      "https://api.10.0.0.1",
    ]) {
      expect(connectFrameTrust({ CONTROL_PLANE_URL: url }), url).toEqual({
        exact: [],
      });
    }
    expect(connectFrameTrust({})).toEqual({ exact: [] });
    expect(
      connectFrameTrust({ NANGO_CONNECT_URL: "http://connect.example.org" })
    ).toEqual({ exact: [] });
  });
  it("conventionConnectOrigin: api.<domain> only", () => {
    expect(conventionConnectOrigin("api.synap.live")).toBe(
      "https://connect.synap.live"
    );
    expect(conventionConnectOrigin("api.example.co.uk")).toBe(
      "https://connect.example.co.uk"
    );
    expect(conventionConnectOrigin("cp.synap.live")).toBeNull();
  });
  it("reads back what the route sends, anything odd as none", () => {
    const here = "https://pod-admin.example.org";
    expect(parseConnectFrameTrust(cp, here)).toEqual(cp);
    // Never the console itself: the sandbox would mean nothing there.
    expect(parseConnectFrameTrust({ exact: [here] }, here)).toEqual({
      exact: [],
    });
    expect(parseConnectFrameTrust(null, here)).toEqual({ exact: [] });
    expect(
      parseConnectFrameTrust({ exact: ["http://x.test", 1] }, here)
    ).toEqual({
      exact: [],
    });
  });
});

describe("the frame policy", () => {
  it("names the one trusted origin, never a wildcard; 'none' when there is none", () => {
    expect(connectFrameSources(cp)).toEqual(["https://connect.synap.live"]);
    expect(connectFramePolicy(cp)).toBe("frame-src https://connect.synap.live");
    expect(connectFramePolicy(cp)).not.toContain("*");
    expect(connectFramePolicy({ exact: [] })).toBe("frame-src 'none'");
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
      frameCspHeaders(
        "enforce",
        false,
        anc,
        "frame-src https://connect.synap.live"
      )
    ).toEqual([
      {
        name: "Content-Security-Policy",
        value: `frame-src https://connect.synap.live; ${anc}`,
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
      `frame-src https://connect.synap.live; ${ancestors}`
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
  it("drops a client pod and a sibling host of the same domain", () => {
    for (const origin of [
      "https://x.pod.synap.live",
      "https://admin.x.pod.synap.live",
      "https://api.synap.live",
      "https://nango.synap.live",
    ]) {
      expect(
        readConnectFrameMessage(ev({ origin }), expected),
        origin
      ).toBeNull();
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
