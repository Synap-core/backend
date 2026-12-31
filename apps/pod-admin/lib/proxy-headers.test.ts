/**
 * No page ever reads an `x-pod-*` header a client wrote: only the proxy says
 * who reads and what they are shown. Behavioural, over every page the app
 * serves (derived from `app/`) and every path `proxy.ts` names itself, in each
 * state of the pod's answers: a new page, or a new early return for one, joins
 * by existing.
 *
 * Not covered: an early return keyed on something other than the path (a
 * header, a query). The source check below refuses a bare
 * `NextResponse.next()` wherever it is.
 *
 * Negative control: a bare `NextResponse.next()` for `/connection-requests/new`
 * (the state before this file) fails both.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ROOT = join(__dirname, "..");
const SOURCE = readFileSync(join(ROOT, "proxy.ts"), "utf8");

/** Every page's address: route groups dropped, each parameter filled in. */
function pagePaths(dir = join(ROOT, "app"), segments: string[] = []): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "page.tsx") return [`/${segments.join("/")}`];
    if (!e.isDirectory() || e.name.startsWith("_") || e.name === "api") {
      return [];
    }
    const next = /^\(.*\)$/.test(e.name)
      ? segments
      : [...segments, e.name.startsWith("[") ? "x1" : e.name];
    return pagePaths(join(dir, e.name), next);
  });
}

/** The paths the proxy compares with by name. */
const NAMED = [...SOURCE.matchAll(/path === "([^"]+)"/g)].map((m) => m[1]!);
const PATHS = [
  ...new Set([...pagePaths(), ...NAMED, "/open/proposal/x1", "/nowhere"]),
];

/** Every header name the proxy's side of the app spells, and one nobody does. */
const NAMES = [
  ...new Set(
    [
      SOURCE,
      ...["route-policy.ts", "public-copy.ts"].map((f) =>
        readFileSync(join(__dirname, f), "utf8")
      ),
    ].flatMap((s) => s.match(/x-pod-[a-z]+(?:-[a-z]+)*/g) ?? [])
  ),
  "x-pod-not-invented-yet",
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const whoami = () =>
  json({
    active: true,
    identity: { id: "u1", traits: { email: "a@b.c" } },
  });

const PODS: Record<string, (url: string) => Response> = {
  "a member": (url) => (url.includes("whoami") ? whoami() : json({}, 403)),
  "an admin": (url) => (url.includes("whoami") ? whoami() : json({})),
  "no role answer": (url) =>
    url.includes("whoami") ? whoami() : json({}, 503),
  "signed out": () => json({}, 401),
  "a busy pod": () => json({}, 429),
};

let proxy: (typeof import("../proxy"))["proxy"];
beforeEach(async () => {
  // A fresh gate per test: it remembers a session's answers for 30 s.
  vi.resetModules();
  ({ proxy } = await import("../proxy"));
});
afterEach(() => vi.unstubAllGlobals());

/**
 * The request headers the page receives, as Next applies the proxy's answer:
 * the overridden set when it names one, else the client's own. Null when the
 * proxy answered itself (a redirect, the 503).
 */
function received(res: Response, sent: Headers): Headers | null {
  if (res.headers.get("x-middleware-next") !== "1") return null;
  const names = res.headers.get("x-middleware-override-headers");
  if (names === null) return sent;
  return new Headers(
    names
      .split(",")
      .map((n): [string, string] => [
        n,
        res.headers.get(`x-middleware-request-${n}`) ?? "",
      ])
  );
}

describe("a client's own x-pod-* header reaches no page", () => {
  it("scans the app's pages, the proxy's named paths and its headers (non-vacuous)", () => {
    expect(PATHS.length).toBeGreaterThan(50);
    expect(PATHS).toEqual(
      expect.arrayContaining(["/login", "/home", "/settings/security"])
    );
    expect(NAMED).toContain("/connection-requests/new");
    expect(NAMES).toEqual(
      expect.arrayContaining([
        "x-pod-admin-id",
        "x-pod-console-role",
        "x-pod-public-page",
      ])
    );
  });

  it.each(Object.keys(PODS))("on every page, for %s", async (state) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => PODS[state]!(String(url)))
    );
    const leaks: string[] = [];
    let passed = 0;
    for (const path of PATHS) {
      const headers = new Headers({ cookie: "ory_kratos_session=abc" });
      for (const name of NAMES) headers.set(name, "forged");
      const page = received(
        await proxy(
          new NextRequest(new URL(path, "https://admin.pod.test"), { headers })
        ),
        headers
      );
      if (!page) continue;
      passed++;
      // The person's cookie still goes through: the set was read, not lost.
      expect(page.get("cookie"), path).toContain("ory_kratos_session");
      for (const [name, value] of page) {
        if (value === "forged") leaks.push(`${path}: ${name}`);
      }
    }
    expect(passed).toBeGreaterThan(3);
    expect(leaks).toEqual([]);
  });

  it("the proxy never passes a request on without naming its headers", () => {
    const calls = [
      ...SOURCE.matchAll(/NextResponse\.next\(\s*([^\s]*)\s*([^\s]*)/g),
    ];
    expect(calls.length).toBeGreaterThan(3);
    expect(
      calls
        .filter((m) => !(m[1] === "{" && m[2] === "request:"))
        .map((m) => m[0])
    ).toEqual([]);
  });
});
