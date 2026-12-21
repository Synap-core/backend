/**
 * tRPC `runs.list` / `runs.get` input: `since` is refused beyond 365 days back
 * (a future one is allowed), and `runs.get` takes an optional `startedAt`.
 * The REST door shares `runsSinceSchema`, so the same bound answers a 400 there.
 */

import { describe, it, expect } from "vitest";
import { DAY_MS } from "@synap-core/types/time";
import { runsRouter } from "./runs.js";

type Proc = {
  _def: { inputs: Array<{ safeParse(v: unknown): { success: boolean } }> };
};
const parse = (name: "list" | "get", v: unknown) =>
  (runsRouter._def.procedures as unknown as Record<string, Proc>)[
    name
  ]!._def.inputs[0]!.safeParse(v).success;

const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

describe("runs.list since", () => {
  it("accepts 60 days back and a future instant", () => {
    expect(parse("list", { since: iso(-60 * DAY_MS) })).toBe(true);
    expect(parse("list", { since: iso(DAY_MS) })).toBe(true);
  });

  it("refuses more than 365 days back, and a non-datetime", () => {
    expect(parse("list", { since: iso(-400 * DAY_MS) })).toBe(false);
    expect(parse("list", { since: "yesterday" })).toBe(false);
  });
});

describe("runs.get startedAt", () => {
  const base = { flowType: "capability", id: "x" };
  it("takes an optional ISO startedAt", () => {
    expect(parse("get", base)).toBe(true);
    expect(parse("get", { ...base, startedAt: iso(-DAY_MS) })).toBe(true);
    expect(parse("get", { ...base, startedAt: "nope" })).toBe(false);
  });
});
