import { describe, it, expect } from "vitest";
import type { PlaybookParam } from "@synap/playbooks";
import {
  unfilledPlaceholderRefusal,
  unfilledPlaceholders,
} from "../param-slots.js";
import {
  runInputsLine,
  usedRunInputs,
} from "../../playbooks/announce-run-inputs.js";

const P = (over: Partial<PlaybookParam> & { name: string }): PlaybookParam =>
  ({ type: "text", ...over }) as PlaybookParam;
const DECLARED = [
  P({ name: "audience", type: "entity", required: true }),
  P({ name: "count", type: "number", label: "How many", default: 25 }),
  P({ name: "market", default: "France" }),
];

describe("unfilledPlaceholders", () => {
  it("names each declared param still written as {name} or @{arg:name:type}", () => {
    expect(
      unfilledPlaceholders(
        ["Prospects for {audience}", "about @{arg:count:number}"],
        DECLARED
      ).map((p) => p.name)
    ).toEqual(["audience", "count"]);
  });
  it("ignores {{mustache}}, undeclared names and plain prose", () => {
    expect(
      unfilledPlaceholders(["{{audience}} {other} audience count"], DECLARED)
    ).toEqual([]);
  });
  it("the refusal names the input and how to give it", () => {
    const msg = unfilledPlaceholderRefusal([DECLARED[0]!], "Prospect list");
    expect(msg).toMatch(/still reads \{audience\}/);
    expect(msg).toMatch(/Nothing was started/);
    expect(msg).toMatch(/pass it in params/);
  });
});

describe("what a run announces", () => {
  const fill = {
    values: { audience: "a-1", market: "Spain" },
    filledNames: ["market"],
  };
  it("a declared default and a subject-filled value, not what the caller gave", () => {
    const used = usedRunInputs(DECLARED, { audience: "a-1" }, fill);
    expect(used.map((u) => [u.name, u.value, u.source])).toEqual([
      ["count", "25", "default"],
      ["market", "Spain", "subject"],
    ]);
    expect(runInputsLine(used, "Acme")).toBe(
      "Started with How many: 25 (default), market: Spain (from Acme). To use other values, run it again with them."
    );
  });
  it("says nothing when the caller gave everything", () => {
    expect(
      usedRunInputs(
        DECLARED,
        { audience: "a", count: 3, market: "x" },
        {
          values: { audience: "a", count: 3, market: "x" },
          filledNames: [],
        }
      )
    ).toEqual([]);
    expect(runInputsLine([], null)).toBeNull();
  });
  it("never prints a credential-named param", () => {
    const d = [P({ name: "apiKey", default: "sk-secret" })];
    expect(usedRunInputs(d, {}, { values: {}, filledNames: [] })).toEqual([]);
  });
});
