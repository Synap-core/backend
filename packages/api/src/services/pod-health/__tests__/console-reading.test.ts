/**
 * The console reading: what pod admin's `/api/health` says about the console,
 * and what the backend does when it cannot be asked. The mapping table is in
 * the header of `../console-reading.ts`; each row is pinned here, and the
 * request itself (a GET, one try, a hard timeout, no credential, no redirect
 * followed) is asserted against a real local server.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  CONSOLE_BODY_MAX_BYTES,
  interpretConsoleHealth,
  readConsoleHealth,
} from "../console-reading.js";

const ok = (n = 0, digest: string | null = null) =>
  JSON.stringify({
    ok: true,
    app: "pod-admin",
    errors: { renderLast60s: n, lastDigest: digest, lastAt: null },
  });
const degraded = (n = 4, digest: string | null = "1234567890") =>
  JSON.stringify({
    ok: false,
    app: "pod-admin",
    degraded: "render-errors",
    errors: {
      renderLast60s: n,
      lastDigest: digest,
      lastAt: "2026-12-15T10:00:00.000Z",
    },
  });

describe("interpretConsoleHealth: the mapping", () => {
  it("200 ok:true with no errors is ok", () => {
    expect(interpretConsoleHealth(200, ok(0))).toEqual({
      state: "ok",
      renderLast60s: 0,
      lastDigest: null,
      lastAt: null,
    });
  });

  it("200 with errors below the console's threshold is still ok, the count kept", () => {
    expect(interpretConsoleHealth(200, ok(2, "abc"))).toMatchObject({
      state: "ok",
      renderLast60s: 2,
      lastDigest: "abc",
    });
  });

  it("503 render-errors is degraded, with the count and the last digest", () => {
    expect(interpretConsoleHealth(503, degraded(4, "9876"))).toEqual({
      state: "degraded",
      renderLast60s: 4,
      lastDigest: "9876",
      lastAt: "2026-12-15T10:00:00.000Z",
    });
  });

  it("a 5xx that is not our 503 shape is cannot_tell, with the status", () => {
    expect(interpretConsoleHealth(500, "Internal Server Error")).toEqual({
      state: "cannot_tell",
      reason: "http_status",
      status: 500,
    });
    expect(interpretConsoleHealth(502, "<html>bad gateway</html>")).toEqual({
      state: "cannot_tell",
      reason: "http_status",
      status: 502,
    });
    // a 503 with another reason or without the digest block is not ours either
    expect(
      interpretConsoleHealth(
        503,
        JSON.stringify({ ok: false, app: "pod-admin", degraded: "other" })
      )
    ).toMatchObject({ state: "cannot_tell", status: 503 });
    expect(
      interpretConsoleHealth(
        503,
        JSON.stringify({
          ok: false,
          app: "pod-admin",
          degraded: "other",
          errors: { renderLast60s: 5, lastDigest: null, lastAt: null },
        })
      )
    ).toMatchObject({ state: "cannot_tell", reason: "unknown_shape" });
  });

  it("a redirect or a 4xx is cannot_tell, never ok", () => {
    expect(interpretConsoleHealth(302, "")).toMatchObject({
      state: "cannot_tell",
      status: 302,
    });
    expect(interpretConsoleHealth(404, ok())).toMatchObject({
      state: "cannot_tell",
      status: 404,
    });
  });

  it("a non-JSON body is cannot_tell", () => {
    expect(interpretConsoleHealth(200, "<html>login</html>")).toEqual({
      state: "cannot_tell",
      reason: "bad_body",
      status: 200,
    });
  });

  it("an unknown shape is cannot_tell: another app, a missing block, a wrong type", () => {
    for (const body of [
      JSON.stringify({ ok: true }),
      JSON.stringify({ ok: true, app: "something-else", errors: {} }),
      JSON.stringify({
        ok: true,
        app: "pod-admin",
        errors: { renderLast60s: "0", lastDigest: null, lastAt: null },
      }),
      JSON.stringify({
        ok: true,
        app: "pod-admin",
        errors: { renderLast60s: -1, lastDigest: null, lastAt: null },
      }),
      JSON.stringify([1, 2]),
      "null",
    ]) {
      expect(interpretConsoleHealth(200, body), body).toMatchObject({
        state: "cannot_tell",
        reason: "unknown_shape",
      });
    }
  });

  it("a 200 that says ok:false, or ok:true with degraded, is not ok", () => {
    const base = {
      app: "pod-admin",
      errors: { renderLast60s: 0, lastDigest: null, lastAt: null },
    };
    expect(
      interpretConsoleHealth(200, JSON.stringify({ ...base, ok: false }))
    ).toMatchObject({ state: "cannot_tell" });
    expect(
      interpretConsoleHealth(
        200,
        JSON.stringify({ ...base, ok: true, degraded: "render-errors" })
      )
    ).toMatchObject({ state: "cannot_tell" });
  });

  it("a digest is bounded, so a wrong body cannot flood a finding", () => {
    const r = interpretConsoleHealth(503, degraded(3, "x".repeat(5000)));
    expect(r.state === "degraded" && r.lastDigest?.length).toBe(64);
  });
});

describe("readConsoleHealth: the request", () => {
  let server: Server | null = null;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = null;
  });

  async function listen(
    handler: (
      req: IncomingMessage,
      res: import("node:http").ServerResponse
    ) => void
  ): Promise<string> {
    server = createServer(handler);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  }

  it("is a plain GET of /api/health with no cookie and no authorization", async () => {
    const seen: IncomingMessage[] = [];
    const url = await listen((req, res) => {
      seen.push(req);
      res.setHeader("content-type", "application/json");
      res.end(ok(0));
    });
    // Ambient credentials that must never travel: a fetch wrapper that adds
    // them would be caught here (the server sees every header it was sent).
    const r = await readConsoleHealth({ url });
    expect(r.state).toBe("ok");
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe("GET");
    expect(seen[0].url).toBe("/api/health");
    expect(seen[0].headers.cookie).toBeUndefined();
    expect(seen[0].headers.authorization).toBeUndefined();
    expect(seen[0].headers["proxy-authorization"]).toBeUndefined();
  });

  it("503 from a real server is degraded", async () => {
    const url = await listen((_req, res) => {
      res.statusCode = 503;
      res.end(degraded(5, "555"));
    });
    expect(await readConsoleHealth({ url })).toMatchObject({
      state: "degraded",
      renderLast60s: 5,
      lastDigest: "555",
    });
  });

  it("does not follow a redirect, and tries once", async () => {
    let hits = 0;
    const url = await listen((_req, res) => {
      hits++;
      res.statusCode = 307;
      res.setHeader("location", "/login");
      res.end();
    });
    const r = await readConsoleHealth({ url });
    expect(r).toEqual({
      state: "cannot_tell",
      reason: "http_status",
      status: 307,
    });
    expect(hits).toBe(1);
  });

  it("a server that never answers is cannot_tell(timeout) within the bound, one try", async () => {
    let hits = 0;
    const url = await listen(() => {
      hits++; // never responds
    });
    const t0 = Date.now();
    const r = await readConsoleHealth({ url, timeoutMs: 150 });
    expect(r).toEqual({ state: "cannot_tell", reason: "timeout" });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(hits).toBe(1);
  });

  it("headers that arrive but a body that never finishes is a timeout too", async () => {
    const url = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"ok":');
    });
    expect(await readConsoleHealth({ url, timeoutMs: 150 })).toEqual({
      state: "cannot_tell",
      reason: "timeout",
    });
  });

  it("a body over the cap is cannot_tell, not parsed", async () => {
    const url = await listen((_req, res) => {
      res.end(" ".repeat(CONSOLE_BODY_MAX_BYTES + 1) + ok(0));
    });
    expect(await readConsoleHealth({ url })).toMatchObject({
      state: "cannot_tell",
      reason: "bad_body",
    });
  });

  it("an address that is set but refuses the connection is cannot_tell, never not_applicable", async () => {
    const url = await listen((_req, res) => res.end(ok()));
    await new Promise<void>((r) => server!.close(() => r()));
    expect(await readConsoleHealth({ url })).toEqual({
      state: "cannot_tell",
      reason: "unreachable",
    });
  });
});

describe("readConsoleHealth: a pod with no console", () => {
  const refused = (code: string) =>
    (async () => {
      throw Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error(code), { code }),
      });
    }) as unknown as typeof fetch;

  it("env unset + the default host refuses or does not resolve is not_applicable", async () => {
    for (const code of ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]) {
      expect(
        await readConsoleHealth({ url: undefined, fetch: refused(code) }),
        code
      ).toEqual({ state: "not_applicable" });
    }
  });

  it("reads the default compose address when the env is unset", async () => {
    let asked = "";
    const f = (async (u: URL) => {
      asked = String(u);
      return new Response(ok(0), { status: 200 });
    }) as unknown as typeof fetch;
    expect((await readConsoleHealth({ url: "", fetch: f })).state).toBe("ok");
    expect(asked).toBe("http://pod-admin:3000/api/health");
  });

  it("env set + the same refusal is cannot_tell: the console should be there", async () => {
    expect(
      await readConsoleHealth({
        url: "http://console.internal:3000",
        fetch: refused("ECONNREFUSED"),
      })
    ).toEqual({ state: "cannot_tell", reason: "unreachable" });
  });

  it("env unset + another failure (a reset) is cannot_tell, not 'no console'", async () => {
    expect(
      await readConsoleHealth({ url: undefined, fetch: refused("ECONNRESET") })
    ).toEqual({ state: "cannot_tell", reason: "unreachable" });
  });
});
