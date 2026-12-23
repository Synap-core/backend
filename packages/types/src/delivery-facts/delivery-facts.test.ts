import { describe, expect, it } from "vitest";
import { parseDeliveryFactMap } from "./index.js";

const rule = {
  event: "e",
  action: "a",
  fact: "f.x",
  subjectType: "t",
  subject: "{{id}}",
  occurredAt: "at",
  data: {
    a: "p.q",
    b: { path: "p", max: 5, ifSame: ["x", "y"] },
    c: { const: true },
    d: { same: ["x", "y"] },
    e: { fold: "k", map: { ok: "success" } },
  },
};

describe("parseDeliveryFactMap", () => {
  it("reads every field spec shape", () => {
    const r = parseDeliveryFactMap({ source: "s", rules: [rule] });
    expect(r.ok).toBe(true);
  });

  it.each([
    ["no rules", { source: "s", rules: [] }],
    ["no source", { rules: [rule] }],
    [
      "a misspelt field spec key",
      { source: "s", rules: [{ ...rule, data: { a: { pth: "x" } } }] },
    ],
    [
      "a rule with no fact",
      { source: "s", rules: [{ ...rule, fact: undefined }] },
    ],
    ["an unknown rule key", { source: "s", rules: [{ ...rule, extra: 1 }] }],
    ["not an object", "x"],
  ])("refuses %s with a reason, never throws", (_n, raw) => {
    const r = parseDeliveryFactMap(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
  });
});
