/**
 * TRIPWIRE (apps/api has no `test` script; the ratchet runs tripwires only):
 * `GET /admin/code-host` on the pod host — where the Control Plane's GitHub
 * confirm page sends the person back — reaches THIS pod's console code-host
 * card, and never forwards a query.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";

const h = vi.hoisted(() => ({
  admin: { ok: true, base: new URL("https://console.example.org/") } as
    | { ok: true; base: URL }
    | { ok: false; code: "POD_ADMIN_URL_REQUIRED" | "POD_ADMIN_URL_INVALID" },
}));

vi.mock("./pod-admin-config.js", () => ({
  configuredPodAdminBase: () => h.admin,
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { registerCodeHostBounce } from "./code-host-bounce.js";

// The returnPath the pod hands the Control Plane, read from its one home (a
// source read: importing it would load the pod's database client).
const RETURN_PATH = /CODE_HOST_RETURN_PATH = "([^"]+)"/.exec(
  readFileSync(
    join(__dirname, "../../../packages/api/src/services/github/code-host.ts"),
    "utf8"
  )
)?.[1];

function app() {
  const a = new Hono();
  registerCodeHostBounce(a);
  return a;
}

beforeEach(() => {
  h.admin = { ok: true, base: new URL("https://console.example.org/") };
});

describe("GET /admin/code-host (pod host)", () => {
  it("is the path the pod hands the Control Plane as its returnPath", async () => {
    expect(RETURN_PATH).toBe("/admin/code-host");
    const res = await app().request(RETURN_PATH!);
    expect(res.status).toBe(302);
  });

  it("302s to this pod's console Sources by default", async () => {
    const res = await app().request("/admin/code-host");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "https://console.example.org/sources"
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("drops any query but returnTo: nothing else of the hop is forwarded", async () => {
    const res = await app().request(
      "/admin/code-host?code=leak&next=https://evil.example"
    );
    expect(res.headers.get("location")).toBe(
      "https://console.example.org/sources"
    );
  });

  it("forwards the CP's result (connected) onto the console URL", async () => {
    const res = await app().request("/admin/code-host?codeHost=connected");
    expect(res.headers.get("location")).toBe(
      "https://console.example.org/sources?codeHost=connected"
    );
  });

  it("forwards a refusal with its code, next to the returnTo query", async () => {
    const res = await app().request(
      "/admin/code-host?codeHost=error&codeHostError=INSTALL_NOT_VERIFIED&returnTo=" +
        encodeURIComponent("/marketplace/capability/github?tab=connect")
    );
    expect(res.headers.get("location")).toBe(
      "https://console.example.org/marketplace/capability/github?tab=connect&codeHost=error&codeHostError=INSTALL_NOT_VERIFIED"
    );
  });

  it.each([
    "codeHost=weird",
    "codeHost=error&codeHostError=lower_case",
    "codeHost=error&codeHostError=" + "A".repeat(65),
    "codeHost=error&codeHostError=A%20B",
    "codeHostError=ORPHAN",
  ])("refuses to forward %s", async (q) => {
    const res = await app().request("/admin/code-host?" + q);
    const loc = res.headers.get("location") ?? "";
    expect(loc).not.toContain("codeHost=weird");
    expect(loc).not.toContain("lower_case");
    expect(loc).not.toContain("ORPHAN");
    expect(loc).not.toMatch(/codeHostError=A{65}/);
    expect(loc).not.toContain("A+B");
    expect(loc).not.toContain("A%20B");
  });

  it("returns to the page the connect was started from", async () => {
    const res = await app().request(
      "/admin/code-host?returnTo=" +
        encodeURIComponent("/marketplace/capability/github?tab=connect")
    );
    expect(res.headers.get("location")).toBe(
      "https://console.example.org/marketplace/capability/github?tab=connect"
    );
  });

  it.each([
    "//evil.example/x",
    "https://evil.example",
    "/\\evil.example",
    "/sources//evil",
    "/not-an-area",
    "sources",
  ])("refuses %s as a return page and lands on Sources", async (bad) => {
    const res = await app().request(
      "/admin/code-host?returnTo=" + encodeURIComponent(bad)
    );
    expect(res.headers.get("location")).toBe(
      "https://console.example.org/sources"
    );
  });

  it("names no guessed console when the pod has none configured (503)", async () => {
    h.admin = { ok: false, code: "POD_ADMIN_URL_REQUIRED" };
    const res = await app().request("/admin/code-host");
    expect(res.status).toBe(503);
    expect(res.headers.get("location")).toBeNull();
  });
});
