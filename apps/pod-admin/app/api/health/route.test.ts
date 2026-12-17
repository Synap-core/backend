import { afterEach, describe, expect, it, vi } from "vitest";
import { getErrorLedger } from "../../../lib/error-ledger";
import { GET } from "./route";

const req = (q = "") => new Request(`http://localhost:3000/api/health${q}`);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("GET /api/health", () => {
  it("keeps ok and app and adds errors, never cached", async () => {
    const res = GET(req());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, app: "pod-admin" });
    expect(Object.keys(body.errors).sort()).toEqual([
      "lastAt",
      "lastDigest",
      "renderLast60s",
    ]);
  });

  it("is 503 degraded at the env threshold, and the liveness door stays 200", async () => {
    vi.stubEnv("POD_ADMIN_HEALTH_ERROR_THRESHOLD", "2");
    const l = getErrorLedger();
    const ctx = {
      routeType: "render" as const,
      routePath: "/(admin)/route-test",
    };
    l.record(new Error("a"), ctx);
    l.record(new Error("b"), ctx);
    const res = GET(req());
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      ok: false,
      degraded: "render-errors",
    });
    expect(GET(req("?probe=liveness")).status).toBe(200);
  });
});
