/**
 * A param slot retires when its value arrives (decision a93a7086 Q4, finding
 * 08c8dd19) — the pure rule every door shares (`retireSuppliedParamSlots`).
 * The doors themselves are driven on PGlite: the follow in
 * `follow-playbook.pglite.test.ts`, the answer in `ask-converge-w5`, the
 * goal's params in `track-stages`.
 */
import { describe, expect, it } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  missingParamsRefusal,
  paramOwedSlots,
  retireSuppliedParamSlots,
  suppliedParamNames,
} from "./param-slots.js";

const NOW = new Date("2026-12-08T12:00:00.000Z");
const [audience, budget] = paramOwedSlots(
  [
    { name: "audience", label: "Audience", type: "text", required: true },
    { name: "budget", label: "Budget", type: "number", required: true },
  ],
  "Billing launch",
  "2026-12-01T00:00:00.000Z"
) as [ExpectedOutput, ExpectedOutput];

describe("retireSuppliedParamSlots", () => {
  it("retires the owed slot whose param now has a value, and only that one", () => {
    const next = retireSuppliedParamSlots(
      [audience, budget],
      ["audience"],
      NOW
    );
    expect(next).not.toBeNull();
    expect(next![0]).toMatchObject({
      paramName: "audience",
      retiredAt: NOW.toISOString(),
      retiredReason: "param_supplied",
    });
    expect(next![1]).toBe(budget);
  });

  it("never touches an answered, done, already retired or non-param slot", () => {
    const answered = {
      ...audience,
      answer: { text: "founders", answeredAt: "x", answeredBy: "u" },
    } as ExpectedOutput;
    const done = { ...audience, status: "done" } as ExpectedOutput;
    const retired = {
      ...audience,
      retiredAt: "2026-12-02T00:00:00.000Z",
      retiredReason: "withdrawn",
    } as ExpectedOutput;
    const handedBack = { ...audience, owner: "agent" } as ExpectedOutput;
    const plain = {
      kind: "decision",
      label: "Answer: Audience",
      owner: "human",
      paramName: "audience",
    } as ExpectedOutput;
    expect(
      retireSuppliedParamSlots(
        [answered, done, retired, handedBack, plain],
        ["audience"],
        NOW
      )
    ).toBeNull();
  });

  it("returns null when no name is supplied", () => {
    expect(retireSuppliedParamSlots([audience], [], NOW)).toBeNull();
  });
});

describe("suppliedParamNames", () => {
  it("counts a value, never an empty string, null or undefined", () => {
    expect(
      suppliedParamNames({
        audience: "founders",
        budget: 0,
        dryRun: false,
        blank: "  ",
        none: null,
        gone: undefined,
      })
    ).toEqual(["audience", "budget", "dryRun"]);
    expect(suppliedParamNames(undefined)).toEqual([]);
    expect(suppliedParamNames(["audience"])).toEqual([]);
  });
});

describe("missingParamsRefusal", () => {
  const missing = [{ name: "audience", type: "text" as const, required: true }];
  it("a start says nothing was started (E3, unchanged)", () => {
    expect(missingParamsRefusal(missing, "Billing launch")).toBe(
      '"Billing launch" needs "audience" (text). Nothing was started: pass it in params and start again.'
    );
  });
  it("a follow says nothing was changed and how to follow again (Q4)", () => {
    expect(missingParamsRefusal(missing, "Billing launch", "follow")).toBe(
      '"Billing launch" needs "audience" (text). Nothing was changed: pass it in params with followPlaybookId and follow again.'
    );
  });
});
