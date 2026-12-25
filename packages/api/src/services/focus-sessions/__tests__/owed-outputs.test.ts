/**
 * The owed-slot read — its predicate, its twin, and its retirement stamp.
 *
 * The defect these guard against is a read that ships GREEN and EMPTY: `status`
 * is absent on most owed slots, so the natural spellings of "not done" evaluate
 * to Unknown on a missing key and drop the row. Half the results vanish with no
 * error anywhere. Both halves of the predicate — the SQL and its TypeScript
 * twin — are tested for exactly that case.
 */
import { describe, it, expect } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql as drizzleSql } from "drizzle-orm";
import { gradeAwaitsOutputSql } from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import { deliverableOwedBy } from "@synap-core/types/units";
import {
  askCardSlotOf,
  askCardView,
  askFate,
  type AskCardSlot,
} from "@synap-core/types/ask";
import { signalFromOwedSlot } from "../../signals/needs-you-union.js";
import {
  OWED_SLOT_CLAUSES,
  isOwedSlot,
  MISSING_OWED_SINCE,
  owedSlotOrder,
  owedSlotWhere,
  projectOwedSlots,
  retirementForClose,
  stampRetired,
} from "../owed-outputs.js";

const OWED: ExpectedOutput = {
  kind: "credential",
  label: "Stripe live key",
  owner: "human",
  blockedReason: "credential",
  why: "The restricted key for the live account",
  owedSince: "2026-09-01T09:00:00.000Z",
};

describe("isOwedSlot — the TypeScript twin", () => {
  it("counts a slot with NO `status` key — the majority case on the live pod", () => {
    expect(OWED.status).toBeUndefined();
    expect(isOwedSlot(OWED, [])).toBe(true);
  });

  it("counts an explicitly pending slot", () => {
    expect(isOwedSlot({ ...OWED, status: "pending" }, [])).toBe(true);
  });

  it("drops a delivered slot", () => {
    expect(isOwedSlot({ ...OWED, status: "done" }, [])).toBe(false);
  });

  it("drops an agent-owned slot — absent `owner` means agent", () => {
    const { owner: _o, ...agentOwned } = OWED;
    expect(isOwedSlot(agentOwned as ExpectedOutput, [])).toBe(false);
    expect(isOwedSlot({ ...OWED, owner: "agent" }, [])).toBe(false);
  });

  it("drops a RETIRED slot — the cancelled-session receipt", () => {
    expect(
      isOwedSlot(
        {
          ...OWED,
          retiredAt: "2026-09-08T13:00:00.000Z",
          retiredReason: "session_cancelled",
        },
        []
      )
    ).toBe(false);
  });

  it("still counts a slot the agent merely CLAIMED it did", () => {
    // A claim is evidence to show the human, never proof — the slot is owed
    // until the human says otherwise.
    expect(isOwedSlot({ ...OWED, claimedDone: true }, [])).toBe(true);
  });
});

describe("owedSlotWhere — the SQL half", () => {
  /**
   * A SOURCE-shaped assertion, deliberately: the trap is a single operator, and
   * there is no local postgres in this suite to run the query against. `!=` and
   * `<>` both yield NULL on a missing key, so the row is rejected and half the
   * owed slots disappear with no error. `IS DISTINCT FROM` is the operator that
   * means what it says.
   */
  const sql = new PgDialect().sqlToQuery(owedSlotWhere()).sql;

  it("tests `status` with IS DISTINCT FROM, never a plain inequality", () => {
    expect(sql).toContain("IS DISTINCT FROM");
    expect(sql).not.toMatch(/!=\s*.?'?done/);
    expect(sql).not.toMatch(/<>\s*.?'?done/);
  });

  it("matches `owner` positively — it is always written explicitly", () => {
    expect(sql).toContain("'human'");
  });

  it("guards jsonb_array_elements against a non-array value", () => {
    // `jsonb_array_elements` ERRORS on a scalar, and `expected_outputs` is
    // untyped JSONB a legacy row can hold anything in.
    expect(sql).toContain("jsonb_typeof");
  });
});

describe("owedSlotOrder — the SQL ordering must agree with the TS sort", () => {
  /**
   * THE BUG. `min()` skips NULLs. A session with one UNSTAMPED owed slot and one
   * stamped `2026-09-01` therefore ranked by September, while `projectOwedSlots`
   * substitutes `MISSING_OWED_SINCE` and the TypeScript sort puts that same slot
   * FIRST of everything. This ORDER BY decides which rows survive `.limit()`, so
   * the disagreement could drop the globally-oldest slot off the page silently.
   *
   * Source-shaped for the same reason the `owedSlotWhere` block above is: no
   * local postgres in this suite. What it CANNOT see is whether postgres agrees
   * that the sentinel sorts below every ISO stamp — that is a property of the
   * text collation, asserted in TypeScript below instead.
   */
  const sql = new PgDialect().sqlToQuery(owedSlotOrder()).sql;

  it("substitutes the sentinel rather than letting min() skip NULLs", () => {
    expect(sql).toContain("coalesce");
    expect(sql).toMatch(/min\(coalesce\(slot->>'owedSince'/);
  });

  it("binds the SAME sentinel `projectOwedSlots` substitutes", () => {
    const { params } = new PgDialect().sqlToQuery(owedSlotOrder());
    expect(params).toContain(MISSING_OWED_SINCE);
  });

  it("shares the owed predicate with the WHERE clause, verbatim", () => {
    // Ordering on a different population than you filtered on is its own bug.
    const where = new PgDialect().sqlToQuery(owedSlotWhere()).sql;
    expect(OWED_SLOT_CLAUSES.length).toBe(6);
    for (const clause of OWED_SLOT_CLAUSES) {
      expect(where).toContain(clause);
      expect(sql).toContain(clause);
    }
  });

  it("the sentinel sorts BEFORE every real stamp", () => {
    // The property both orderings depend on, in the comparison the TS sort uses.
    expect(MISSING_OWED_SINCE < "1970-01-01T00:00:00.000Z").toBe(true);
    expect(MISSING_OWED_SINCE < "2026-09-01T09:00:00.000Z").toBe(true);
  });
});

describe("projectOwedSlots — flattening a session's array", () => {
  const row = {
    id: "11111111-1111-1111-1111-111111111111",
    goal: "Ship the billing cutover",
    status: "closed",
    workspaceId: "22222222-2222-2222-2222-222222222222",
    projectId: null,
    expectedOutputs: [
      OWED,
      { kind: "doc", label: "Runbook" },
      { ...OWED, label: "Signed DPA", status: "done" as const },
    ],
  };

  it("returns only the owed slots, carrying the session that names them", () => {
    const slots = projectOwedSlots(row);
    expect(slots.map((s) => s.label)).toEqual(["Stripe live key"]);
    expect(slots[0]).toMatchObject({
      sessionId: row.id,
      sessionGoal: "Ship the billing cutover",
      // A slot OUTLIVES its session — this one is owed on a CLOSED session,
      // which is the population `list` could never reach.
      sessionStatus: "closed",
      blockedReason: "credential",
      owedSince: "2026-09-01T09:00:00.000Z",
    });
  });

  it("a PLANNED step (forming) owes nothing until it starts (P2)", () => {
    // The TypeScript twin of `sessionOwesWhere` in the read's WHERE.
    expect(projectOwedSlots({ ...row, status: "forming" })).toEqual([]);
    expect(
      projectOwedSlots({ ...row, status: "active" }).map((s) => s.label)
    ).toEqual(["Stripe live key"]);
  });

  it("the slot's ask version reaches the needs-you row; none stored, none sent", () => {
    const [revised, plain] = projectOwedSlots({
      ...row,
      expectedOutputs: [
        { ...OWED, label: "Revised", askVersion: 2 },
        { ...OWED, label: "Plain" },
      ],
    });
    expect(signalFromOwedSlot(revised!).askVersion).toBe(2);
    expect(plain).not.toHaveProperty("askVersion");
    // Never a defaulted 1.
    expect(signalFromOwedSlot(plain!)).not.toHaveProperty("askVersion");
  });

  it("survives a non-array `expected_outputs`", () => {
    expect(projectOwedSlots({ ...row, expectedOutputs: null })).toEqual([]);
    expect(projectOwedSlots({ ...row, expectedOutputs: "nope" })).toEqual([]);
  });

  it("sorts an unstamped slot to the TOP rather than hiding or burying it", () => {
    const { owedSince: _drop, ...unstamped } = OWED;
    const [slot] = projectOwedSlots({
      ...row,
      expectedOutputs: [{ ...unstamped, label: "Anomaly" }],
    });
    // Not "now" — that would bury the oldest work behind an anomaly.
    expect(slot!.owedSince < "2026-09-01T09:00:00.000Z").toBe(true);
  });
});

describe("stampRetired — the cancelled-session receipt", () => {
  const outputs: ExpectedOutput[] = [
    OWED,
    { kind: "doc", label: "Runbook" },
    { ...OWED, label: "Signed DPA", status: "done" },
  ];

  it("stamps the owed slots and NEVER deletes one", () => {
    const next = stampRetired(outputs, "session_cancelled");
    expect(next).toHaveLength(outputs.length);
    expect(next[0]).toMatchObject({
      retiredReason: "session_cancelled",
      // The receipt is additive: the blocker, the why and the clock all remain.
      blockedReason: "credential",
      owedSince: "2026-09-01T09:00:00.000Z",
      owner: "human",
    });
    expect(next[0]!.retiredAt).toEqual(expect.any(String));
  });

  it("leaves agent-owned and already-delivered slots untouched", () => {
    const next = stampRetired(outputs, "session_cancelled");
    expect(next[1]).toEqual(outputs[1]);
    expect(next[2]).toEqual(outputs[2]);
  });

  it("makes the slot stop being owed — the point of the stamp", () => {
    const [retired] = stampRetired([OWED], "session_cancelled");
    expect(isOwedSlot(retired!, [])).toBe(false);
    // Reversible in the way a delete is not: clear the receipt, it is owed again.
    const { retiredAt: _a, retiredReason: _r, ...restored } = retired!;
    expect(isOwedSlot(restored as ExpectedOutput, [])).toBe(true);
  });
});

describe("retirementForClose — which exit ends the obligation", () => {
  const outputs: ExpectedOutput[] = [OWED, { kind: "doc", label: "Runbook" }];

  it("CANCELLED retires the owed slots and reports how many", () => {
    const result = retirementForClose(outputs, "cancelled");
    expect(result?.retiredSlots).toBe(1);
    expect(isOwedSlot(result!.outputs[0]!, [])).toBe(false);
  });

  it("CLOSED leaves them owed — the work outlives the session", () => {
    expect(retirementForClose(outputs, "closed")).toBeNull();
    expect(isOwedSlot(outputs[0]!, [])).toBe(true);
  });

  it("FAILED leaves them owed too", () => {
    expect(retirementForClose(outputs, "failed")).toBeNull();
  });

  // The agent's own asks end with the session, the person's deliverables do
  // not (founder, 2026-10-26). The rows are the inputs where "retire on
  // cancel only" and "retire every owed slot" disagree with the rule.
  const ASKS: ExpectedOutput[] = [
    { ...OWED, label: "confirm", ask: { mode: "confirm" } },
    { ...OWED, label: "choose", ask: { mode: "choose", options: [] } as never },
    // No ask on a decision slot IS a confirm (`effectiveSlotAsk`).
    { ...OWED, label: "bare decision", blockedReason: "decision" },
    { ...OWED, label: "act", ask: { mode: "act" } },
    { ...OWED, label: "form", ask: { mode: "form" } as never },
    { ...OWED, label: "provide", ask: { mode: "provide" } as never },
    OWED,
  ];

  it.each(["closed", "failed"] as const)(
    "%s retires the confirm/choose asks as session_ended and keeps the rest owed",
    (status) => {
      const result = retirementForClose(ASKS, status)!;
      expect(result.retiredSlots).toBe(3);
      const reasons = result.outputs.map((o) => [o.label, o.retiredReason]);
      expect(reasons).toEqual([
        ["confirm", "session_ended"],
        ["choose", "session_ended"],
        ["bare decision", "session_ended"],
        ["act", undefined],
        ["form", undefined],
        ["provide", undefined],
        [OWED.label, undefined],
      ]);
    }
  );

  it("a criterion grade outlives the close: its choose is the person's verdict, not the agent's need", () => {
    const grade: ExpectedOutput = {
      ...OWED,
      kind: "criterion",
      label: "Tests pass",
      criterionKey: "tests-pass",
      outputKey: "tests",
      ask: {
        mode: "choose",
        options: [
          { label: "Pass", value: "pass" },
          { label: "Fail", value: "fail" },
        ],
      } as never,
    };
    for (const status of ["closed", "failed"] as const) {
      expect(retirementForClose([grade], status)).toBeNull();
    }
    // Cancel still ends every obligation.
    expect(retirementForClose([grade], "cancelled")?.retiredSlots).toBe(1);
  });

  it("a slot the closing agent kept owed is never retired, on any exit", () => {
    const keep = new Set(["confirm"]);
    expect(
      retirementForClose(ASKS, "closed", new Date(), keep)!.outputs.find(
        (o) => o.label === "confirm"
      )!.retiredAt
    ).toBeUndefined();
    expect(
      retirementForClose(ASKS, "cancelled", new Date(), keep)!.outputs.find(
        (o) => o.label === "confirm"
      )!.retiredAt
    ).toBeUndefined();
  });

  it("a kept slot is matched like every slot door matches a label, and its fate stops claiming the session's end", () => {
    // The stored label as the agent typed it; the close names it as the
    // slot door returned it (case and spacing folded).
    const asks: ExpectedOutput[] = [
      {
        ...OWED,
        label: "  Ship it?  ",
        ask: { mode: "confirm" },
        owedSince: "2026-10-26T10:00:00.000Z",
      },
    ];
    const now = new Date("2026-10-27T10:00:00.000Z");
    const result = retirementForClose(
      asks,
      "closed",
      now,
      new Set(["ship it?"])
    )!;
    const kept = result.outputs[0]!;
    expect(kept.retiredAt).toBeUndefined();
    expect(kept.keptOwedAt).toBe(now.toISOString());
    expect(result.retiredSlots).toBe(0);
    // The card's fate reads the stamp: no longer "ends with the session".
    expect(askFate(kept as AskCardSlot, now).kind).toBe("until_decided");
    expect(
      askFate({ ...kept, keptOwedAt: undefined } as AskCardSlot, now).kind
    ).toBe("ends_with_session");
    // And the needs-you row carries it to every surface.
    const [row] = projectOwedSlots({
      id: "s1",
      goal: "Ship",
      status: "closed",
      workspaceId: null,
      projectId: null,
      expectedOutputs: result.outputs,
    });
    expect(row!.keptOwedAt).toBe(now.toISOString());
    expect(signalFromOwedSlot(row!, now).keptOwedAt).toBe(now.toISOString());
  });

  it("a param slot's param reaches the needs-you row, and the one card adapter names its cause", () => {
    const [row] = projectOwedSlots({
      id: "s1",
      goal: "Ship",
      status: "active",
      workspaceId: null,
      projectId: null,
      expectedOutputs: [{ ...OWED, label: "Channel", paramName: "channel" }],
    });
    expect(row!.paramName).toBe("channel");
    const signal = signalFromOwedSlot(row!);
    expect(signal.paramName).toBe("channel");
    expect(askCardView(askCardSlotOf(signal)).asker).toMatchObject({
      kind: "cause",
      cause: { kind: "param" },
    });
  });

  it("is a no-op when nothing was owed", () => {
    expect(
      retirementForClose([{ kind: "doc", label: "Runbook" }], "cancelled")
    ).toBeNull();
  });
});

/**
 * THE PREDICATE IS A SET, AND THE SET IS WHAT IS GUARDED.
 *
 * The suite above asserts membership — `toContain("IS DISTINCT FROM")`, and two
 * negatives for `!=` / `<>`. Membership cannot see an ADDED clause. Verified by
 * mutation: appending `AND slot->>'kind' = 'doc'` to both SQL builders narrowed
 * the pod-wide "blocked on you" read to documents only — hiding every other
 * blocked slot from the one screen built to show them — and all 23 tests stayed
 * GREEN. The mutation was confirmed present in the file before the run.
 *
 * Two assertions close it, and they fail for different reasons on purpose: the
 * COUNT catches a clause added to the rendered SQL, and the FIELD PARITY catches
 * the SQL and its TypeScript twin drifting apart — which no assertion anywhere
 * previously compared, though the file's own docblock says they "cannot drift"
 * because they sit side by side. Adjacency is not a guard.
 */
describe("the owed predicate is a SET, not three strings that happen to appear", () => {
  /**
   * Only the PREDICATE half. `owedSlotOrder` also reads `owedSince` inside its
   * `min(coalesce(...))` — that is the sort key, not a filter, and folding it in
   * made this guard fail on correct code the first time it ran. Slicing at
   * `WHERE` is what separates "which slots count" from "how they are ranked".
   */
  const predicateOf = (rendered: string): string => {
    const at = rendered.indexOf("WHERE");
    expect(at, "every builder must have a WHERE to slice at").toBeGreaterThan(
      -1
    );
    return rendered.slice(at);
  };

  const whereSql = predicateOf(new PgDialect().sqlToQuery(owedSlotWhere()).sql);
  const orderSql = predicateOf(new PgDialect().sqlToQuery(owedSlotOrder()).sql);

  /** Every `slot->>'x'` / `slot->'x'` key named in a blob of SQL. */
  const keysIn = (text: string): Set<string> =>
    new Set([...text.matchAll(/slot->>?'([A-Za-z]+)'/g)].map((m) => m[1]));

  it("the constant is not vacuous and names the fields the rule is about", () => {
    expect(OWED_SLOT_CLAUSES.length).toBe(6);
    expect(keysIn(OWED_SLOT_CLAUSES.join(" "))).toEqual(
      new Set([
        "owner",
        "status",
        "retiredAt",
        "optional",
        // A decision the person answered is delivered (`isDecidedByAnswer`).
        "decisionId",
        "kind",
        "criterionKey",
        "answer",
        // A failed check is the agent's (`isCheckTheAgentKeeps`).
        "outputKey",
        "askedBy",
      ])
    );
  });

  it("both builders carry EXACTLY these clauses — a fourth fails here", () => {
    // Counting the keys, not the string, so reformatting the SQL cannot break
    // this while adding a clause still does. The slot-only clauses plus the
    // one read in the session (a grade waiting on its output).
    const expected = keysIn(
      `${OWED_SLOT_CLAUSES.join(" ")} ${
        new PgDialect().sqlToQuery(gradeAwaitsOutputSql(drizzleSql`x`)).sql
      }`
    );
    expect(expected.has("outputKey")).toBe(true);
    for (const [label, rendered] of [
      ["WHERE", whereSql],
      ["ORDER BY", orderSql],
    ] as const) {
      expect(
        keysIn(rendered),
        `${label} must test exactly the owed-slot fields`
      ).toEqual(expected);
    }
  });

  it("the TypeScript side IS the shared rule, on every discriminating input", () => {
    // `isOwedSlot` calls `deliverableOwedBy`; a local body re-introduced here
    // would disagree on one of these rows (`retiredAt: ""` split the pod's old
    // body from the shared rule).
    // The SQL half is held to the same rule on PGlite, in @synap/database
    // (`owed-slot-predicate.parity.pglite.test.ts`).
    const rows: Partial<ExpectedOutput>[] = [
      {},
      { owner: "human" },
      { owner: "agent" },
      { owner: "human", status: "done" },
      { owner: "human", status: null as never },
      { owner: "human", retiredAt: "2026-09-08T13:00:00.000Z" },
      { owner: "human", retiredAt: "" },
      { owner: "human", retiredAt: null as never },
      { owner: "agent", retiredAt: "2026-09-08T13:00:00.000Z" },
      { owner: "human", optional: true },
      { owner: "human", optional: false },
    ];
    for (const row of rows) {
      const slot = { kind: "text", label: "x", ...row } as ExpectedOutput;
      expect({ row, owed: isOwedSlot(slot, []) }).toEqual({
        row,
        owed: deliverableOwedBy(slot) === "you",
      });
    }
  });
});
