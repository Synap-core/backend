import { describe, expect, it } from "vitest";
import {
  LEDGER_CAPACITY,
  createErrorLedger,
  getErrorLedger,
  isUncountedError,
} from "./error-ledger";

const ctx = { routeType: "render" as const, routePath: "/(admin)/items/[id]" };

describe("error ledger", () => {
  it("records only at, kind, routePath and digest: no message, no stack", () => {
    const l = createErrorLedger();
    const err = Object.assign(new Error("secret user@example.com"), {
      digest: "1921144643",
    });
    expect(l.record(err, ctx, 1_000)).toBe(true);
    expect(l.entries()).toEqual([
      {
        at: 1_000,
        kind: "render",
        routePath: ctx.routePath,
        digest: "1921144643",
      },
    ]);
    expect(JSON.stringify(l.entries())).not.toMatch(/secret|stack/);
  });

  it("drops a digest that is free text", () => {
    const l = createErrorLedger();
    l.record(
      Object.assign(new Error("x"), { digest: "has spaces and a message" }),
      ctx,
      1
    );
    expect(l.entries()[0]?.digest).toBeNull();
  });

  it("is bounded to the last 50", () => {
    const l = createErrorLedger();
    for (let i = 0; i < LEDGER_CAPACITY + 10; i++)
      l.record(new Error("e"), ctx, i);
    expect(l.entries()).toHaveLength(50);
    expect(l.entries()[0]?.at).toBe(10);
  });

  it("counts per minute and forgets minutes older than an hour", () => {
    const l = createErrorLedger();
    l.record(new Error("a"), ctx, 0);
    l.record(new Error("b"), ctx, 30_000);
    l.record(new Error("c"), ctx, 60_000);
    expect(l.perMinute()).toEqual({ 0: 2, 1: 1 });
    l.record(new Error("d"), ctx, 61 * 60_000);
    expect(Object.keys(l.perMinute())).toEqual(["1", "61"]);
  });

  it("countSince filters by time and kind", () => {
    const l = createErrorLedger();
    l.record(new Error("a"), ctx, 100);
    l.record(new Error("b"), { ...ctx, routeType: "route" }, 200);
    expect(l.countSince(["render"], 0)).toBe(1);
    expect(l.countSince(["render", "route"], 150)).toBe(1);
  });

  it("shares one ledger per process", () => {
    expect(getErrorLedger()).toBe(getErrorLedger());
  });
});

describe("what is never counted", () => {
  const redirect = Object.assign(new Error("NEXT_REDIRECT"), {
    digest: "NEXT_REDIRECT;replace;/login;307;",
  });
  const notFound = Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), {
    digest: "NEXT_HTTP_ERROR_FALLBACK;404",
  });
  const legacyNotFound = Object.assign(new Error("NEXT_NOT_FOUND"), {
    digest: "NEXT_NOT_FOUND",
  });
  const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
  const reset = Object.assign(new Error("read ECONNRESET"), {
    code: "ECONNRESET",
  });

  it.each([
    ["redirect", redirect],
    ["notFound", notFound],
    ["legacy notFound", legacyNotFound],
    ["abort", abort],
    ["client disconnect", reset],
  ])("%s", (_n, err) => {
    const l = createErrorLedger();
    expect(isUncountedError(err, ctx.routePath)).toBe(true);
    expect(l.record(err, ctx, 1)).toBe(false);
    expect(l.entries()).toHaveLength(0);
  });

  it("a real Error is counted", () => {
    const l = createErrorLedger();
    expect(
      l.record(
        new ReferenceError("Cannot access 'l' before initialization"),
        ctx,
        1
      )
    ).toBe(true);
    expect(l.entries()).toHaveLength(1);
  });
});
