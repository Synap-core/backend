/**
 * The confirm sheet is never framed: `frame-ancestors 'none'` on
 * `/proposal/<id>?sheet=1`, whatever the stored-page switch says.
 *
 * Negative control: with `frameCspHeaders` dropping the sheet policy (or the
 * proxy not passing the request in), every "sheet" case fails: no header.
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { proxy } from "../proxy";
import {
  FRAME_CSP_ENV,
  FRAME_CSP_POLICY,
  frameAncestorsRule,
  frameCspHeaders,
  isSheetRequest,
} from "./frame-csp";

const ANCESTORS = "frame-ancestors 'none'";
const ORDINARY = frameAncestorsRule(undefined);

describe("isSheetRequest", () => {
  it("is the proposal page with sheet=1, nothing else", () => {
    const q = (s: string) => new URLSearchParams(s);
    expect(isSheetRequest("/proposal/abc", q("sheet=1&client_id=x"))).toBe(
      true
    );
    expect(isSheetRequest("/proposal/abc", q(""))).toBe(false);
    expect(isSheetRequest("/proposal/abc", q("sheet=0"))).toBe(false);
    expect(isSheetRequest("/home", q("sheet=1"))).toBe(false);
  });

  it("is also the card of a script run once, framed by nobody, with or without a query", () => {
    const q = (s: string) => new URLSearchParams(s);
    expect(isSheetRequest("/script-once/abc", q(""))).toBe(true);
    expect(isSheetRequest("/script-once/abc/", q("x=1"))).toBe(true);
    expect(isSheetRequest("/script-once", q(""))).toBe(false);
    expect(isSheetRequest("/script-once/a/b", q(""))).toBe(false);
  });
});

describe("frameCspHeaders", () => {
  const header = (value: string) => ({
    name: "Content-Security-Policy",
    value,
  });

  it("folds the sheet policy into the enforced header", () => {
    expect(frameCspHeaders("enforce", true, ORDINARY)).toEqual([
      header(`${FRAME_CSP_POLICY}; ${ANCESTORS}`),
    ]);
  });

  it("keeps it enforced when the stored-page policy is report-only or off", () => {
    expect(frameCspHeaders("report-only", true, ORDINARY)).toContainEqual(
      header(ANCESTORS)
    );
    expect(frameCspHeaders("off", true, ORDINARY)).toEqual([header(ANCESTORS)]);
  });

  it("gives an ordinary page the console's frame-ancestors, off included", () => {
    expect(frameCspHeaders("enforce", false, ORDINARY)).toEqual([
      header(`${FRAME_CSP_POLICY}; ${ORDINARY}`),
    ]);
    expect(frameCspHeaders("off", false, ORDINARY)).toEqual([header(ORDINARY)]);
  });
});

describe("the proxy sends frame-ancestors on the sheet", () => {
  const saved = process.env[FRAME_CSP_ENV];
  afterEach(() => {
    vi.unstubAllGlobals();
    if (saved === undefined) delete process.env[FRAME_CSP_ENV];
    else process.env[FRAME_CSP_ENV] = saved;
  });

  // The gate asks the pod for a session; an unreachable pod still answers
  // through the same header door as every other response.
  const run = (path: string) => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    return proxy(new NextRequest(new URL(path, "https://admin.pod.test")));
  };

  it("is on the sheet, under every mode of the stored-page switch", async () => {
    for (const mode of [undefined, "enforce", "report-only", "off"]) {
      if (mode === undefined) delete process.env[FRAME_CSP_ENV];
      else process.env[FRAME_CSP_ENV] = mode;
      const res = await run("/proposal/abc?sheet=1&client_id=app_x");
      expect(
        res.headers.get("content-security-policy"),
        String(mode)
      ).toContain(ANCESTORS);
    }
  });

  it("is not on the ordinary proposal page", async () => {
    delete process.env[FRAME_CSP_ENV];
    const res = await run("/proposal/abc");
    expect(res.headers.get("content-security-policy") ?? "").not.toContain(
      ANCESTORS
    );
  });
});
