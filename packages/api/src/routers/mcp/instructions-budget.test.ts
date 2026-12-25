/**
 * TRIPWIRE — the MCP `instructions` field (reflexes + grounding) fits
 * `INSTRUCTIONS_BUDGET_BYTES`. The reflexes are the real reflexes.md; the
 * grounding is the real `formatGrounding` on a deliberately hostile pod, and
 * the instructions are read back off a real `createMCPServer`, the object the
 * `initialize` response is built from. The DB half of `buildGrounding` is
 * driven on PGlite in `services/discover/usage-aggregate.pglite.test.ts`.
 */

import { describe, it, expect, vi } from "vitest";

// index.ts registers handlers whose modules import the database lazily; the
// composition itself never touches it. Keep module init DB-free.
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: {} };
});

import {
  composeInstructions,
  createMCPServer,
  groundingBudgetBytes,
  INSTRUCTIONS_BUDGET_BYTES,
  SYNAP_INSTRUCTIONS,
} from "./index.js";
import { formatGrounding } from "./http-handler.js";
import {
  POD_PURPOSE_SUBJECT_MAX,
  POD_SCOPE_UNSET_LINE,
  podScopeText,
} from "@synap-core/types/pod-purpose";

const bytes = (s: string) => Buffer.byteLength(s);

/** The field the SDK returns from `initialize` (`Server#_instructions`). */
const liveInstructions = (grounding?: string): string => {
  const server = createMCPServer(undefined, "u1", grounding) as unknown as {
    _instructions?: string;
  };
  if (typeof server._instructions !== "string") {
    throw new Error(
      "SDK Server no longer exposes _instructions — update this seam"
    );
  }
  return server._instructions;
};

const worstCasePod = Array.from({ length: 40 }, (_, i) => ({
  id: `${String(i).padStart(8, "0")}-aaaa-4bbb-8ccc-dddddddddddd`,
  // Long enough that the 12 named spaces alone overrun the 4,096 budget.
  name: `Operations and Revenue Workspace Number ${i} — ${"Émeraude ".repeat(30)}`,
  n: 10_000 - i,
}));
const projPart = `Projects (companies/initiatives): ${Array.from(
  { length: 6 },
  (_, i) => `Initiative with a long name ${i}`
).join(", ")}. `;

describe("MCP instructions budget", () => {
  it("the static reflexes are the real reflexes.md, not the fallback (non-vacuity)", () => {
    // The fallback is one sentence; the real file carries the numbered reflexes
    // and ends on the guides pointer (R5 P3: `catalog` lists them).
    expect(SYNAP_INSTRUCTIONS).toMatch(/1\. \*\*Recall first/);
    expect(SYNAP_INSTRUCTIONS).toContain("`catalog`");
    expect(SYNAP_INSTRUCTIONS.startsWith(POD_SCOPE_UNSET_LINE)).toBe(true);
    expect(bytes(SYNAP_INSTRUCTIONS)).toBeGreaterThan(400);
  });

  it(`reflexes alone fit in ${INSTRUCTIONS_BUDGET_BYTES} bytes with room left for grounding`, () => {
    expect(bytes(SYNAP_INSTRUCTIONS)).toBeLessThanOrEqual(
      INSTRUCTIONS_BUDGET_BYTES
    );
    // A reflexes file that eats the whole budget would starve grounding to
    // nothing while this test stayed green — keep a real grounding window.
    expect(groundingBudgetBytes()).toBeGreaterThanOrEqual(500);
  });

  it("the LIVE server's instructions (what initialize returns) fit, with worst-case grounding", () => {
    const unbounded = formatGrounding(projPart, worstCasePod);
    // Non-vacuity: this pod genuinely overflows, so the fitter is exercised.
    expect(bytes(unbounded)).toBeGreaterThan(groundingBudgetBytes());

    const fitted = formatGrounding(
      projPart,
      worstCasePod,
      groundingBudgetBytes()
    );
    const live = liveInstructions(fitted || undefined);
    expect(bytes(live)).toBeLessThanOrEqual(INSTRUCTIONS_BUDGET_BYTES);
    // …and the grounding actually made it in (a fitter that always returns ""
    // would pass the size check).
    expect(live).toContain("Spaces (workspaceId), busiest first:");
    expect(live).toContain(worstCasePod[0]!.id);
  });

  it("the LIVE server drops a grounding handed to it over budget", () => {
    expect(liveInstructions("x".repeat(INSTRUCTIONS_BUDGET_BYTES))).toBe(
      SYNAP_INSTRUCTIONS
    );
  });

  it("most important first: the reflexes lead, grounding follows", () => {
    const composed = composeInstructions(
      "Spaces (workspaceId), busiest first: X (id, 1 entities)."
    );
    expect(composed.indexOf("Recall first")).toBeLessThan(
      composed.indexOf("Spaces (workspaceId), busiest first")
    );
  });

  it("an over-budget grounding is DROPPED, never truncated into the field", () => {
    const huge = "x".repeat(INSTRUCTIONS_BUDGET_BYTES);
    expect(composeInstructions(huge)).toBe(SYNAP_INSTRUCTIONS);
  });

  // R5 P3 (founder 17 Dec 2026): four lines. The cut is the point: the
  // instructions are paid on every turn by every AI.
  it("the reflexes are four lines: purpose, recall, proposed, the next move", () => {
    const numbered = SYNAP_INSTRUCTIONS.split("\n").filter((l) =>
      /^\d+\. /.test(l)
    );
    expect(numbered).toHaveLength(3);
    expect(bytes(SYNAP_INSTRUCTIONS)).toBeLessThanOrEqual(900);
  });
});

/** The longest purpose line a pod can have: the longest name, two bytes a character. */
const longestLine = (kind: "team" | "personal") =>
  podScopeText({ kind, subject: { name: "É".repeat(POD_PURPOSE_SUBJECT_MAX) } })
    .line;

describe("MCP instructions lead with what the pod is for (R4)", () => {
  const live = (scopeLine?: string, grounding?: string): string => {
    const server = createMCPServer(
      undefined,
      "u1",
      grounding,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "full",
      undefined,
      undefined,
      scopeLine
    ) as unknown as { _instructions?: string };
    if (typeof server._instructions !== "string") {
      throw new Error("SDK Server no longer exposes _instructions");
    }
    return server._instructions;
  };

  it.each(["team", "personal"] as const)(
    "%s: the purpose line is the first thing, and the CP's stems sentence follows it",
    (kind) => {
      const line = podScopeText({ kind, subject: { name: "Sillage" } }).line;
      const text = live(line);
      expect(text.startsWith(line)).toBe(true);
      expect(text).not.toContain(POD_SCOPE_UNSET_LINE);
      // synap-control-plane-api gen-pod-tools.ts rewrites exactly this.
      expect(text).toMatch(
        /^[^\n]*Tool names below are stems; your door may prefix them \([^)]*\)\./
      );
    }
  );

  it("an unset purpose reads today's words", () => {
    expect(live(podScopeText(null).line)).toBe(SYNAP_INSTRUCTIONS);
    expect(live(undefined)).toBe(SYNAP_INSTRUCTIONS);
  });

  it("the longest purpose line and its stems sentence sit in the first 512 characters", () => {
    for (const kind of ["team", "personal"] as const) {
      const firstLine = live(longestLine(kind)).split("\n")[0]!;
      expect(firstLine).toContain("Tool names below are stems");
      expect(firstLine.length).toBeLessThanOrEqual(512);
    }
  });

  it("with the longest purpose line, a worst-case grounding is fitted, not dropped, and the whole fits", () => {
    for (const kind of ["team", "personal"] as const) {
      const line = longestLine(kind);
      const fitted = formatGrounding(
        projPart,
        worstCasePod,
        groundingBudgetBytes(undefined, line)
      );
      for (const profile of ["full", "entry"] as const) {
        const text = composeInstructions(fitted, profile, line);
        expect(bytes(text)).toBeLessThanOrEqual(INSTRUCTIONS_BUDGET_BYTES);
        expect(text).toContain(worstCasePod[0]!.id);
        expect(text.startsWith(line)).toBe(true);
      }
    }
  });
});

// K2 W5 (founder, 25 Dec 2026): the budget is 4,096, and one line says standing
// rules are waiting. It comes BEFORE the grounding, so a cut drops grounding.
describe("the standing rules pointer line", () => {
  const pointer =
    "12 standing rules apply to you: they come in orient and start_session as standing.";

  it("the budget is the 4,096 Claude Code keeps", () => {
    expect(INSTRUCTIONS_BUDGET_BYTES).toBe(4096);
  });

  it("reflexes, pointer, then a worst-case grounding fit together, in that order", () => {
    for (const kind of ["team", "personal"] as const) {
      const line = longestLine(kind);
      const fitted = formatGrounding(
        projPart,
        worstCasePod,
        groundingBudgetBytes(undefined, line, pointer)
      );
      for (const profile of ["full", "entry"] as const) {
        const text = composeInstructions(fitted, profile, line, pointer);
        expect(bytes(text)).toBeLessThanOrEqual(INSTRUCTIONS_BUDGET_BYTES);
        expect(text.indexOf(pointer)).toBeGreaterThan(0);
        expect(text.indexOf(pointer)).toBeLessThan(
          text.indexOf("Spaces (workspaceId), busiest first")
        );
      }
    }
  });

  it("the grounding's room counts the pointer, so it is never pushed over", () => {
    expect(groundingBudgetBytes("full", undefined, pointer)).toBe(
      groundingBudgetBytes("full") - bytes(`\n\n${pointer}`)
    );
    const exact = "x".repeat(
      groundingBudgetBytes("full", undefined, pointer) + 1
    );
    expect(composeInstructions(exact, "full", undefined, pointer)).toBe(
      `${SYNAP_INSTRUCTIONS}\n\n${pointer}`
    );
  });
});
