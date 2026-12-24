import { describe, expect, it } from "vitest";
import { healthFromLedger, thresholdFromEnv } from "./console-health";
import { createErrorLedger } from "./error-ledger";

const render = { routeType: "render" as const, routePath: "/(admin)/x" };

describe("healthFromLedger", () => {
  it("is 200 with an empty ledger", () => {
    const h = healthFromLedger(createErrorLedger(), 1_000_000, 3);
    expect(h.status).toBe(200);
    expect(h.body).toEqual({
      ok: true,
      app: "pod-admin",
      errors: { renderLast60s: 0, lastDigest: null, lastAt: null },
    });
  });

  it("stays 200 below the threshold", () => {
    const l = createErrorLedger();
    l.record(new Error("a"), render, 1_000);
    l.record(new Error("b"), render, 2_000);
    const h = healthFromLedger(l, 3_000, 3);
    expect(h.status).toBe(200);
    expect(h.body.errors.renderLast60s).toBe(2);
  });

  it("is 503 degraded at the threshold, with the count and the last digest", () => {
    const l = createErrorLedger();
    for (const [i, d] of ["1", "2", "1921144643"].entries())
      l.record(Object.assign(new Error("e"), { digest: d }), render, 1_000 + i);
    const h = healthFromLedger(l, 5_000, 3);
    expect(h.status).toBe(503);
    expect(h.body.ok).toBe(false);
    expect(h.body.degraded).toBe("render-errors");
    expect(h.body.errors).toEqual({
      renderLast60s: 3,
      lastDigest: "1921144643",
      lastAt: new Date(1_002).toISOString(),
    });
  });

  it("recovers by itself when the window slides past, no latch", () => {
    const l = createErrorLedger();
    for (let i = 0; i < 3; i++) l.record(new Error("e"), render, 1_000);
    expect(healthFromLedger(l, 30_000, 3).status).toBe(503);
    const later = healthFromLedger(l, 1_000 + 60_000 + 1, 3);
    expect(later.status).toBe(200);
    expect(later.body.errors.renderLast60s).toBe(0);
  });

  it("route and action errors are recorded but do not degrade the console", () => {
    const l = createErrorLedger();
    for (let i = 0; i < 5; i++)
      l.record(
        new Error("e"),
        { routeType: "route", routePath: "/api/x" },
        1_000
      );
    expect(healthFromLedger(l, 2_000, 3).status).toBe(200);
  });

  it("proxy errors count", () => {
    const l = createErrorLedger();
    for (let i = 0; i < 3; i++)
      l.record(new Error("e"), { routeType: "proxy", routePath: "/" }, 1_000);
    expect(healthFromLedger(l, 2_000, 3).status).toBe(503);
  });
});

describe("thresholdFromEnv", () => {
  it.each([
    [undefined, 3],
    ["", 3],
    ["abc", 3],
    ["0", 3],
    ["2.5", 3],
    ["51", 3],
    ["5", 5],
  ])("%s -> %s", (raw, want) => {
    expect(thresholdFromEnv(raw)).toBe(want);
  });
});
