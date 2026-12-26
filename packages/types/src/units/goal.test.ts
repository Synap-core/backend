/**
 * What a goal holds — the pure rules (work model W2). Each fixture names the
 * WRONG rule it rules out; a fixture that rules out nothing is decoration.
 */
import { describe, it, expect } from "vitest";
import {
  checkCriterionMeaning,
  checkGoalCriteriaCount,
  criterionMeaning,
  deriveGoalCriteria,
  deriveWaitingOn,
  goalAcceptanceRefusal,
  isPersonsOwnCheck,
  goalInReview,
  mayAcceptGoalCriterion,
  operationPeriodReading,
  operationWeekStart,
  pullRequestWaitingOn,
  WAITING_ON_REFS_MAX,
  readGoalCriterionAcceptance,
  criterionCheckDifference,
  sameCriterionCheck,
  type GoalCriterionAcceptance,
  type GoalRunFacts,
} from "./goal.js";
import { checkTrackClose } from "./track.js";

const T0 = "2026-10-20T10:00:00.000Z";
const T1 = "2026-10-21T10:00:00.000Z";
const T2 = "2026-10-22T10:00:00.000Z";

const measured = {
  key: "pages",
  statement: "All 12 pages migrated",
  check: { kind: "evidence" as const },
  checkKind: "measured",
};
const judged = {
  key: "tone",
  statement: "The tone fits the brand",
  check: { kind: "judge" as const },
};
const byPerson = {
  key: "signoff",
  statement: "Legal signed off",
  check: { kind: "human" as const },
};

function run(
  over: Partial<GoalRunFacts> & { evaluations?: GoalRunFacts["evaluations"] }
): GoalRunFacts {
  return {
    sessionId: "s1",
    open: false,
    criterionKeys: ["pages", "tone", "signoff"],
    authors: ["user-1", "agent-1"],
    evaluations: [],
    ...over,
  };
}
const row = (
  criterionKey: string,
  verdict: "pass" | "fail" | "unmeasured",
  evaluatorKind: "evidence" | "capability" | "judge" | "human",
  createdAt: string,
  evaluatorId: string | null = null,
  rationale: string | null = null
) => ({
  criterionKey,
  verdict,
  evaluatorKind,
  createdAt,
  evaluatorId,
  rationale,
});

/**
 * Runs whose grades were made against the criterion as given, unless a row
 * says otherwise (`checkedAs`): what the pod reads off each grade.
 */
const gradedAgainst = (
  c: Parameters<typeof deriveGoalCriteria>[0][number],
  runs: GoalRunFacts[]
): GoalRunFacts[] =>
  runs.map((r) => ({
    ...r,
    evaluations: r.evaluations.map((e) => ({
      checkedAs: { statement: c.statement, check: c.check },
      ...e,
    })),
  }));

/** The goal's judge in these fixtures (the owner, who also ran "a"). */
const JUDGE = "user-1";
const markOf = (
  c: Parameters<typeof deriveGoalCriteria>[0][number],
  runs: GoalRunFacts[],
  judgeId: string | null = JUDGE
) => deriveGoalCriteria([c], gradedAgainst(c, runs), { judgeId })[0]!;

describe("a pass counts by itself only against the check the goal asks now", () => {
  const coverage = (threshold: number) => ({
    key: "cov",
    statement: "Coverage holds",
    check: {
      kind: "capability" as const,
      capability: "measure.check",
      params: { op: "coverage", threshold },
    },
  });
  const at = (threshold: number, when: string, verdict: "pass" | "fail") => ({
    ...row("cov", verdict, "capability", when),
    checkedAs: coverage(threshold),
  });
  const stands = (evaluations: GoalRunFacts["evaluations"]) =>
    markOf(coverage(90), [run({ criterionKeys: ["cov"], evaluations })]);

  it("the goal's own check passed → met; an easier one under the same key → a claim that says what was checked", () => {
    expect(stands([at(90, T1, "pass")])).toMatchObject({
      mark: "met",
      claim: { sameCheck: true, checkedAs: null, askedAs: null },
    });
    expect(stands([at(50, T1, "pass")])).toMatchObject({
      mark: "claimed",
      acceptanceState: "waiting",
      // Only what differs: the words are the same, the bar is not.
      claim: {
        sameCheck: false,
        checkedAs: "threshold 50",
        askedAs: "threshold 90",
      },
    });
    // An evidence check's bar is its words.
    expect(
      markOf(measured, [
        run({
          evaluations: [
            {
              ...row("pages", "pass", "evidence", T1, "ci"),
              checkedAs: { ...measured, statement: "Half the pages migrated" },
            },
          ],
        }),
      ]).mark
    ).toBe("claimed");
  });

  it("the judge's own grade of another check is not their word on this one; a grade of something unknown neither", () => {
    const pass = row("signoff", "pass", "human", T1, JUDGE);
    expect(markOf(byPerson, [run({ evaluations: [pass] })]).mark).toBe("met");
    for (const checkedAs of [
      { ...byPerson, statement: "A draft exists" },
      null,
    ])
      expect(
        markOf(byPerson, [run({ evaluations: [{ ...pass, checkedAs }] })]).mark
      ).toBe("claimed");
  });

  it("an easier pass never takes a met criterion back, nor hides a failure of its own check", () => {
    expect(stands([at(90, T0, "pass"), at(50, T2, "pass")]).mark).toBe("met");
    // Failed at 90, then passed at 50: claimed, never met.
    expect(stands([at(90, T0, "fail"), at(50, T2, "pass")]).mark).toBe(
      "claimed"
    );
    expect(stands([at(50, T0, "pass"), at(90, T2, "fail")]).mark).toBe(
      "not_met"
    );
  });

  it("the same check written in another key order, or with its evidence key left out, is the same", () => {
    const c = coverage(90);
    expect(
      sameCriterionCheck("cov", c, {
        ...c,
        check: { ...c.check, params: { threshold: 90, op: "coverage" } },
      })
    ).toBe(true);
    expect(
      sameCriterionCheck("pages", measured, {
        ...measured,
        check: { kind: "evidence", evidenceKey: "pages" },
      })
    ).toBe(true);
  });

  it("an operation's week is met only by the check it asks", () => {
    const week = { from: new Date(T0), to: new Date("2026-10-27T00:00:00Z") };
    const read = (threshold: number) =>
      operationPeriodReading(
        [coverage(90)],
        [
          run({
            criterionKeys: ["cov"],
            evaluations: [at(threshold, T1, "pass")],
          }),
        ],
        week,
        { judgeId: JUDGE }
      ).mark;
    expect(read(90)).toBe("met");
    expect(read(50)).toBe("unmeasured");
  });

  it("an operation's week counts another check once ITS judge says so in that week", () => {
    const week = { from: new Date(T1), to: new Date("2026-10-28T00:00:00Z") };
    const read = (
      evaluations: GoalRunFacts["evaluations"],
      acceptance: GoalCriterionAcceptance | null = null
    ) =>
      operationPeriodReading(
        [{ ...coverage(90), acceptance }],
        [run({ criterionKeys: ["cov"], evaluations })],
        week,
        { judgeId: JUDGE }
      ).mark;
    const own = (evaluatorId: string) => ({
      ...at(50, T2, "pass"),
      evaluatorKind: "human" as const,
      evaluatorId,
    });
    expect(read([own(JUDGE)])).toBe("met");
    expect(read([own("someone-else")])).toBe("unmeasured");
    const yes = (when: string): GoalCriterionAcceptance => ({
      decision: "accepted",
      by: JUDGE,
      at: when,
    });
    const LATER = "2026-10-23T10:00:00.000Z";
    expect(read([at(50, T2, "pass")], yes(LATER))).toBe("met");
    // A yes from before this week's pass is not about it; a failure after the
    // yes undoes it.
    expect(read([at(50, T2, "pass")], yes(T0))).toBe("unmeasured");
    expect(read([at(50, LATER, "fail")], yes(T2))).toBe("not_met");
    expect(
      read([at(50, T2, "pass")], { ...yes(LATER), decision: "rejected" })
    ).toBe("unmeasured");
  });

  describe("an operation: a yes is for the week of the pass it accepts", () => {
    // Weeks of Mon 12, 19 and 26 Oct; the 23rd is a Friday, the 26th a Monday.
    const FRIDAY = "2026-10-23T16:00:00.000Z";
    const MONDAY = "2026-10-26T08:00:00.000Z";
    const NEXT_WEDNESDAY = "2026-10-28T08:00:00.000Z";
    const yes = (when: string): GoalCriterionAcceptance => ({
      decision: "accepted",
      by: JUDGE,
      at: when,
    });
    const goalOf = (
      evaluations: GoalRunFacts["evaluations"],
      acceptance: GoalCriterionAcceptance | null
    ) => {
      const c = { ...coverage(90), acceptance };
      const runs = [run({ criterionKeys: ["cov"], evaluations })];
      const week = (monday: string) => {
        const from = new Date(monday);
        const to = new Date(from.getTime() + 7 * 86_400_000);
        return operationPeriodReading(
          [c],
          runs,
          { from, to },
          {
            judgeId: JUDGE,
          }
        ).mark;
      };
      return {
        fridays: week("2026-10-19T00:00:00.000Z"),
        mondays: week("2026-10-26T00:00:00.000Z"),
        mark: (operation: boolean) =>
          deriveGoalCriteria([c], runs, { judgeId: JUDGE, operation })[0]!.mark,
      };
    };

    it("Friday's pass accepted on Monday: Friday's week is met, the new one has no run", () => {
      const g = goalOf([at(50, FRIDAY, "pass")], yes(MONDAY));
      expect(g.fridays).toBe("met");
      expect(g.mondays).toBe("unmeasured");
      expect(g.mark(true)).toBe("met");
    });

    it("an older yes never answers a newer week's claim, however long it waits", () => {
      const g = goalOf(
        [at(50, "2026-10-14T08:00:00.000Z", "pass"), at(50, FRIDAY, "pass")],
        yes("2026-10-15T08:00:00.000Z")
      );
      expect(g.fridays).toBe("unmeasured");
      expect(g.mark(true)).toBe("claimed");
      // Any other goal: a yes stands until the work regresses.
      expect(g.mark(false)).toBe("met");
    });

    it("a second pass in the week already accepted asks nothing more", () => {
      const g = goalOf([at(50, T1, "pass"), at(50, FRIDAY, "pass")], yes(T2));
      expect(g.fridays).toBe("met");
      expect(g.mark(true)).toBe("met");
    });

    it("an older week's own pass or person's grade does not hide the new week's claim", () => {
      const older = "2026-10-14T08:00:00.000Z";
      for (const first of [
        at(90, older, "pass"),
        { ...at(50, older, "fail"), evaluatorKind: "human" as const },
      ])
        expect(goalOf([first, at(50, FRIDAY, "pass")], null).mark(true)).toBe(
          "claimed"
        );
    });

    it("a decision with no run counts by its own date", () => {
      const g = goalOf([], yes(MONDAY));
      expect(g.mondays).toBe("met");
      expect(g.fridays).toBe("unmeasured");
      // ...and one after Friday's was answered is about nothing newer.
      expect(
        goalOf(
          [at(50, FRIDAY, "pass"), at(50, NEXT_WEDNESDAY, "pass")],
          yes(MONDAY)
        )
      ).toMatchObject({ fridays: "met", mondays: "unmeasured" });
    });
  });

  it("a grade older than the record counts as it always did, until the criterion is changed", () => {
    const old = {
      ...row("cov", "pass", "capability", T1),
      checkedAs: "unrecorded" as const,
    };
    const mark = (askedSince?: string) =>
      deriveGoalCriteria(
        [{ ...coverage(90), ...(askedSince ? { askedSince } : {}) }],
        [run({ criterionKeys: ["cov"], evaluations: [old] })],
        { judgeId: JUDGE }
      )[0]!.mark;
    expect(mark()).toBe("met");
    expect(mark(T0)).toBe("met");
    expect(mark(T2)).toBe("claimed");
  });

  it("the difference names the words, the kind of check or the setting, never what is the same", () => {
    const c = coverage(90);
    const diff = (over: object) =>
      criterionCheckDifference("cov", c, { ...c, ...over });
    expect(diff({})).toEqual({ asked: "", checked: "" });
    expect(diff({ statement: "A test exists" })).toEqual({
      asked: "Coverage holds",
      checked: "A test exists",
    });
    expect(
      diff({ check: { ...c.check, params: { op: "coverage", minCount: 3 } } })
    ).toEqual({
      asked: "threshold 90, no min count",
      checked: "no threshold, min count 3",
    });
    expect(
      criterionCheckDifference("signoff", byPerson, {
        ...byPerson,
        check: { kind: "evidence" },
      })
    ).toEqual({
      asked: "checked by a person, no evidence",
      checked: "checked by evidence, evidence signoff",
    });
  });
});

describe("deriveGoalCriteria — one mark per criterion", () => {
  it("no run ever carried it → not_started; an open run carries it → under_way; a closed one → not_met", () => {
    expect(markOf(judged, []).mark).toBe("not_started");
    // Rules out "a run in the goal means under way" — the run must CARRY the key.
    expect(
      markOf(judged, [run({ open: true, criterionKeys: ["other"] })]).mark
    ).toBe("not_started");
    expect(markOf(judged, [run({ open: true })]).mark).toBe("under_way");
    expect(markOf(judged, [run({ open: false })]).mark).toBe("not_met");
  });

  it("an AI judge's pass is a CLAIM waiting on the goal's judge, never met (R9)", () => {
    const s = markOf(judged, [
      run({ evaluations: [row("tone", "pass", "judge", T1, "model-x")] }),
    ]);
    expect(s).toMatchObject({ mark: "claimed", acceptanceState: "waiting" });
  });

  it("a person's pass is met — and wins over a NEWER non-human fail (as for a session)", () => {
    const s = markOf(byPerson, [
      run({
        sessionId: "a",
        evaluations: [row("signoff", "pass", "human", T0, "user-1")],
      }),
      run({
        sessionId: "b",
        evaluations: [row("signoff", "fail", "judge", T2, "model-x")],
      }),
    ]);
    expect(s).toMatchObject({ mark: "met", acceptanceState: "accepted" });
  });

  it("ANOTHER person's pass is a claim waiting on the judge, never their own acceptance (F2)", () => {
    // Rules out "any person's grade accepts": a delegate grading their own
    // run would accept their own work and bypass the judge.
    const delegates = markOf(byPerson, [
      run({ evaluations: [row("signoff", "pass", "human", T1, "delegate-9")] }),
    ]);
    expect(delegates).toMatchObject({
      mark: "claimed",
      acceptanceState: "waiting",
    });
    // The judge's own grade is their acceptance.
    expect(
      markOf(byPerson, [
        run({ evaluations: [row("signoff", "pass", "human", T1, JUDGE)] }),
      ]).mark
    ).toBe("met");
    // An unknown judge accepts nothing on anyone's behalf.
    expect(
      markOf(
        byPerson,
        [run({ evaluations: [row("signoff", "pass", "human", T1, JUDGE)] })],
        null
      ).mark
    ).toBe("claimed");
  });

  it("a MEASURED pass by a capability is accepted automatically", () => {
    const c = { ...measured, check: { kind: "capability" as const } };
    expect(
      markOf(c, [
        run({
          evaluations: [row("pages", "pass", "capability", T1, "verify")],
        }),
      ]).mark
    ).toBe("met");
  });

  it("a measured EVIDENCE pass posted by the author stays a claim; by someone else it is met (R9)", () => {
    // Rules out "every measured pass auto-accepts".
    expect(
      markOf(measured, [
        run({ evaluations: [row("pages", "pass", "evidence", T1, "agent-1")] }),
      ]).mark
    ).toBe("claimed");
    expect(
      markOf(measured, [
        run({ evaluations: [row("pages", "pass", "evidence", T1, "ci-bot")] }),
      ]).mark
    ).toBe("met");
  });

  it("an evidence pass on a criterion that is NOT measured never auto-accepts", () => {
    // Rules out "an automatic evaluator accepts whatever it checks".
    const handed = { ...measured, checkKind: "handed_over" };
    expect(
      markOf(handed, [
        run({ evaluations: [row("pages", "pass", "evidence", T1, "ci-bot")] }),
      ]).mark
    ).toBe("claimed");
  });

  it("what a person accepted is taken back by a person or a count, never by the AI judge", () => {
    const accepted: GoalCriterionAcceptance = {
      decision: "accepted",
      by: "user-1",
      at: T1,
    };
    const claim = row("tone", "pass", "judge", T0, "model-x");
    expect(
      markOf({ ...judged, acceptance: accepted }, [
        run({ evaluations: [claim] }),
      ])
    ).toMatchObject({ mark: "met", acceptanceState: "accepted" });
    const later = (
      verdict: "fail" | "unmeasured",
      kind: "judge" | "capability" | "human",
      operation = false
    ) =>
      deriveGoalCriteria(
        [{ ...judged, acceptance: accepted }],
        [run({ evaluations: [claim, row("tone", verdict, kind, T2, "x")] })],
        { judgeId: "user-1", operation }
      )[0]!;
    for (const verdict of ["fail", "unmeasured"] as const) {
      // Still met, and still shown with the pass the person accepted.
      expect(later(verdict, "judge")).toMatchObject({
        mark: "met",
        acceptanceState: "accepted",
        claim: { evaluatorKind: "judge" },
      });
    }
    expect(later("fail", "capability").mark).toBe("not_met");
    expect(later("fail", "human").mark).toBe("not_met");
    // An operation is judged anew each week: its own rule, as before.
    expect(later("fail", "judge", true).mark).toBe("not_met");
  });

  describe("a count that could not be made never takes a person's yes back", () => {
    const NEXT_WEEK = "2026-10-28T10:00:00.000Z";
    const count = (
      verdict: "pass" | "fail" | "unmeasured",
      at: string,
      why: string | null = null
    ) => row("invoices", verdict, "capability", at, "measure.check", why);
    const stateOf = (
      evaluations: GoalRunFacts["evaluations"],
      over: { operation?: boolean; accepted?: boolean } = {}
    ) =>
      deriveGoalCriteria(
        [
          {
            key: "invoices",
            statement: "All invoices are paid",
            check: { kind: "capability" as const },
            checkKind: "measured",
            acceptance:
              over.accepted === false
                ? null
                : { decision: "accepted", by: "user-1", at: T1 },
          },
        ],
        [run({ criterionKeys: ["invoices"], evaluations })],
        { judgeId: "user-1", operation: over.operation ?? false }
      )[0]!;

    it("the yes stands, the last real count is shown, and why there is none now", () => {
      expect(
        stateOf([
          count("pass", T0, "0 left"),
          count("unmeasured", T2, "Records not visible"),
        ])
      ).toMatchObject({
        mark: "met",
        acceptanceState: "accepted",
        currentValue: "0 left",
        uncounted: { at: T2, note: "Records not visible", sessionId: "s1" },
      });
    });

    it("a clear no before it is not hidden: the check opens, as for the no alone", () => {
      const no = count("fail", "2026-10-21T12:00:00.000Z", "2 left");
      for (const rows of [[no], [no, count("unmeasured", T2)]]) {
        expect(stateOf([count("pass", T0), ...rows])).toMatchObject({
          mark: "not_met",
          uncounted: null,
        });
      }
    });

    it("counted again since: nothing more to say", () => {
      expect(
        stateOf([
          count("pass", T0),
          count("unmeasured", "2026-10-21T12:00:00.000Z"),
          count("pass", T2, "0 left"),
        ])
      ).toMatchObject({ mark: "met", uncounted: null });
    });

    it("nobody said yes: it is not met, as before", () => {
      expect(
        stateOf([count("pass", T0), count("unmeasured", T2)], {
          accepted: false,
        })
      ).toMatchObject({ mark: "not_met", uncounted: null });
    });

    it("an operation: kept in the week of the yes, anew in the next", () => {
      const at = (when: string) =>
        stateOf([count("pass", T0), count("unmeasured", when)], {
          operation: true,
        });
      expect(at(T2)).toMatchObject({ mark: "met", uncounted: { at: T2 } });
      expect(at(NEXT_WEEK)).toMatchObject({ mark: "not_met", uncounted: null });
    });

    it("so the goal may still close as met", () => {
      const s = stateOf([count("pass", T0), count("unmeasured", T2)]);
      expect(
        checkTrackClose("completed", { verdict: "met" }, [
          { key: s.key, mark: s.mark },
        ])
      ).toBeNull();
    });
  });

  it("a later grade that could not tell takes no yes back, nor hides a fail that did; an operation asks anew", () => {
    const accepted: GoalCriterionAcceptance = {
      decision: "accepted",
      by: "user-1",
      at: T1,
    };
    const claim = row("tone", "pass", "judge", T0, "model-x");
    const fail = row("tone", "fail", "capability", T2, "measure.check");
    const cannotTell = (at: string) =>
      row("tone", "unmeasured", "capability", at, "measure.check");
    const goal = { ...judged, acceptance: accepted };
    const marked = (evaluations: ReturnType<typeof row>[], operation = false) =>
      deriveGoalCriteria([goal], [run({ evaluations })], {
        judgeId: "user-1",
        operation,
      })[0]!.mark;
    const later = "2026-12-31T08:00:00.000Z";
    expect(marked([claim, cannotTell(T2)])).toBe("met");
    // Decided on an outside fact, with no grade before it.
    expect(marked([cannotTell(T2)])).toBe("met");
    expect(marked([claim, fail])).toBe("not_met");
    expect(marked([claim, fail, cannotTell(later)])).toBe("not_met");
    expect(marked([claim, cannotTell(later)], true)).toBe("not_met");
  });

  it("sent back: stands until a NEWER claim reopens review", () => {
    const back: GoalCriterionAcceptance = {
      decision: "changes_asked",
      by: "user-1",
      at: T1,
      note: "Warmer",
    };
    const old = row("tone", "pass", "judge", T0, "model-x");
    expect(
      markOf({ ...judged, acceptance: back }, [
        run({ open: true, evaluations: [old] }),
      ])
    ).toMatchObject({ mark: "under_way", acceptanceState: "changes_asked" });
    expect(
      markOf({ ...judged, acceptance: back }, [
        run({
          evaluations: [old, row("tone", "pass", "judge", T2, "model-x")],
        }),
      ])
    ).toMatchObject({ mark: "claimed", acceptanceState: "waiting" });
  });

  it("the claim names who, which run and the check's words; null when nothing passes", () => {
    const s = markOf(judged, [
      run({
        sessionId: "run-7",
        ownerId: "user-3",
        evaluations: [
          {
            ...row("tone", "pass", "judge", T1, "model-x", "Warm, on brand"),
            id: "ev-1",
          },
        ],
      }),
    ]);
    // An AI judge's pass: the RUN claims it (its owner), not the model.
    expect(s.claim).toEqual({
      by: "user-3",
      sessionId: "run-7",
      evaluationId: "ev-1",
      evaluatorKind: "judge",
      sameCheck: true,
      checkedAs: null,
      askedAs: null,
      note: "Warm, on brand",
      at: T1,
    });
    // An agent's evidence: the agent claims it.
    expect(
      markOf(measured, [
        run({ evaluations: [row("pages", "pass", "evidence", T1, "agent-1")] }),
      ]).claim?.by
    ).toBe("agent-1");
    expect(markOf(judged, [run({ open: true })]).claim).toBeNull();
  });

  it("a measured criterion carries its latest measured value; others never do", () => {
    const s = markOf(measured, [
      run({
        evaluations: [
          row("pages", "fail", "evidence", T0, "agent-1", "6 of 12"),
          row("pages", "fail", "evidence", T1, "agent-1", "9 of 12"),
        ],
      }),
    ]);
    expect(s.currentValue).toBe("9 of 12");
    expect(
      markOf(judged, [
        run({
          evaluations: [row("tone", "fail", "judge", T1, "m", "too cold")],
        }),
      ]).currentValue
    ).toBeNull();
  });
});

describe("goalInReview — every REQUIRED criterion met or claimed, one at least claimed", () => {
  const criteria = [judged, { ...byPerson, required: false }];
  it("all required claimed → in review; an optional one does not hold it back", () => {
    expect(
      goalInReview(criteria, [
        { key: "tone", mark: "claimed" },
        { key: "signoff", mark: "not_started" },
      ])
    ).toBe(true);
  });
  it("one required met and one claimed → STILL in review (F1: mixed goals, a first acceptance)", () => {
    // Rules out "every required claimed": a measured criterion that passed,
    // or the judge's first acceptance, would hide the claim still waiting.
    expect(
      goalInReview(
        [judged, byPerson],
        [
          { key: "tone", mark: "claimed" },
          { key: "signoff", mark: "met" },
        ]
      )
    ).toBe(true);
  });
  it("all met (nothing waits on the judge), or one required not claimed → not in review; no criteria → never", () => {
    expect(
      goalInReview(
        [judged, byPerson],
        [
          { key: "tone", mark: "met" },
          { key: "signoff", mark: "met" },
        ]
      )
    ).toBe(false);
    expect(
      goalInReview(
        [judged, byPerson],
        [
          { key: "tone", mark: "claimed" },
          { key: "signoff", mark: "under_way" },
        ]
      )
    ).toBe(false);
    expect(goalInReview([], [])).toBe(false);
  });
  it("an optional claimed criterion counts as the one waiting", () => {
    expect(
      goalInReview(criteria, [
        { key: "tone", mark: "met" },
        { key: "signoff", mark: "claimed" },
      ])
    ).toBe(true);
  });
});

describe("goalAcceptanceRefusal — F14, the judge decides about CLAIMS", () => {
  const ask = (
    decision: "accepted" | "changes_asked" | "rejected",
    mark: Parameters<typeof goalAcceptanceRefusal>[0]["mark"],
    meaning: Parameters<typeof goalAcceptanceRefusal>[0]["meaning"],
    note: string | null = null,
    ownCheck = false,
    signedIn = true
  ) =>
    goalAcceptanceRefusal({
      decision,
      mark,
      meaning,
      note,
      ownCheck,
      signedIn,
    });
  it("accepting needs a claim — not a criterion nobody worked or already met", () => {
    expect(ask("accepted", "claimed", "judged")).toBeNull();
    expect(ask("accepted", "not_started", "judged")).toMatch(/Nothing claims/);
    expect(ask("accepted", "under_way", "handed_over")).toMatch(
      /Nothing claims/
    );
    expect(ask("accepted", "met", "judged")).toMatch(/already met/);
  });
  it("an outside party's decision or a certificate: recorded with its source, claim or not", () => {
    expect(ask("accepted", "not_started", "decided_outside")).toMatch(/source/);
    expect(
      ask("accepted", "not_started", "decided_outside", "Board vote, 3 Oct")
    ).toBeNull();
    expect(ask("accepted", "not_met", "certified", "ISO cert #42")).toBeNull();
  });
  it("a person's own check: their word answers it, a note or none, claim or not", () => {
    for (const mark of ["not_started", "not_met", "under_way"] as const) {
      expect(ask("accepted", mark, "judged", null, true)).toBeNull();
    }
    // By a key of theirs it still waits for a run, and a claim is theirs to take.
    expect(ask("accepted", "not_started", "judged", null, true, false)).toMatch(
      /^Nothing claims this criterion yet.+signed in, on the goal's page/
    );
    expect(ask("accepted", "claimed", "judged", null, true, false)).toBeNull();
    // Decided outside: the source is still asked, whoever records it.
    expect(
      ask("accepted", "not_started", "decided_outside", null, true)
    ).toMatch(/source/);
    expect(ask("accepted", "met", "judged", null, true)).toMatch(/already met/);
  });
  it("own is only a check a person grades, and never one of a weekly goal", () => {
    const own = (kind: "human" | "judge" | "evidence" | "capability") =>
      isPersonsOwnCheck({ check: { kind } }, "project");
    expect(own("human")).toBe(true);
    for (const kind of ["judge", "evidence", "capability"] as const)
      expect(own(kind), kind).toBe(false);
    expect(isPersonsOwnCheck({ check: { kind: "human" } }, null)).toBe(true);
    expect(isPersonsOwnCheck({ check: { kind: "human" } }, "operation")).toBe(
      false
    );
  });
  it("sending back needs a note; rejecting stays open", () => {
    expect(ask("changes_asked", "claimed", "judged")).toMatch(/needs a note/);
    expect(ask("changes_asked", "claimed", "judged", "Warmer")).toBeNull();
    expect(ask("rejected", "not_started", "judged")).toBeNull();
  });
});

describe("who may accept (R2, R9)", () => {
  it("an agent never; a person only as judge; a check only a measured criterion, not its author's", () => {
    expect(mayAcceptGoalCriterion(judged, { kind: "agent" })).toMatch(/agent/);
    expect(
      mayAcceptGoalCriterion(judged, { kind: "person", isJudge: false })
    ).toMatch(/judge/);
    expect(
      mayAcceptGoalCriterion(judged, { kind: "person", isJudge: true })
    ).toBeNull();
    expect(
      mayAcceptGoalCriterion(judged, { kind: "automatic", isAuthor: false })
    ).toMatch(/not a measured/);
    expect(
      mayAcceptGoalCriterion(measured, { kind: "automatic", isAuthor: true })
    ).toMatch(/did the work/);
    expect(
      mayAcceptGoalCriterion(measured, { kind: "automatic", isAuthor: false })
    ).toBeNull();
  });
});

describe("criteria rules", () => {
  it("none, or 2 to 5", () => {
    expect(checkGoalCriteriaCount(0)).toBeNull();
    expect(checkGoalCriteriaCount(1)).toMatch(/2 to 5/);
    expect(checkGoalCriteriaCount(2)).toBeNull();
    expect(checkGoalCriteriaCount(5)).toBeNull();
    expect(checkGoalCriteriaCount(6)).toMatch(/not 6/);
  });
  it("a meaning its check cannot carry is refused; learning is about the method", () => {
    expect(
      checkCriterionMeaning({ ...byPerson, checkKind: "measured" })
    ).toMatch(/checked by evidence or capability/);
    expect(
      checkCriterionMeaning({ ...byPerson, checkKind: "certified" })
    ).toBeNull();
    expect(
      checkCriterionMeaning({
        ...judged,
        checkKind: "learning",
        about: "result",
      })
    ).toMatch(/method/);
    expect(criterionMeaning({ ...judged, about: "method" })).toBe("learning");
    expect(criterionMeaning({ ...measured, checkKind: undefined })).toBe(
      "measured"
    );
  });
  it("a stored acceptance is read tolerantly", () => {
    expect(
      readGoalCriterionAcceptance({ decision: "nope", by: "u", at: T0 })
    ).toBeNull();
    expect(
      readGoalCriterionAcceptance({
        decision: "accepted",
        by: "u",
        at: T0,
        note: " ",
      })
    ).toEqual({
      decision: "accepted",
      by: "u",
      at: T0,
    });
  });
});

describe("waiting on (R4)", () => {
  it("one mark per reason, in reason order, with counts", () => {
    expect(
      deriveWaitingOn([
        { kind: "blocked_by" },
        { kind: "owed_slot", blockedReason: "credential" },
        { kind: "pending_proposal" },
        { kind: "owed_slot" },
        { kind: "owed_slot", blockedReason: "permission" },
      ])
    ).toEqual([
      { reason: "input", count: 1 },
      { reason: "approval", count: 1 },
      { reason: "access", count: 2 },
      { reason: "another_work", count: 1 },
    ]);
    expect(deriveWaitingOn([])).toEqual([]);
  });
  it("a hold, an open PR and an open sub-session each make their mark", () => {
    expect(
      deriveWaitingOn([
        { kind: "hold", on: "date" },
        { kind: "hold", on: "external" },
        { kind: "hold", on: "person" },
        { kind: "work_unit", state: "open", checks: "passed" },
        { kind: "work_unit", state: "open" },
        { kind: "child_session" },
      ])
    ).toEqual([
      { reason: "input", count: 1 },
      { reason: "another_work", count: 1 },
      { reason: "external", count: 3 },
      { reason: "date", count: 1 },
    ]);
  });
  it("a hold on nobody, an unspecified hold, a red / merged / closed PR make no mark", () => {
    // Rules out counting every source: these name nothing anyone waits on.
    expect(
      deriveWaitingOn([
        { kind: "hold", on: "nobody" },
        { kind: "hold", on: "unspecified" },
        { kind: "work_unit", state: "open", checks: "failed" },
        { kind: "work_unit", state: "merged", checks: "passed" },
        { kind: "work_unit", state: "closed" },
      ])
    ).toEqual([]);
    expect(pullRequestWaitingOn({ state: "open" })).toBe("external");
    // A green PR waits on the merge queue (the bot enqueues it), not a person.
    expect(pullRequestWaitingOn({ state: "open", checks: "passed" })).toBe(
      "external"
    );
  });
  it("refs say WHAT is waited on, capped per mark; the count stays whole", () => {
    const refs = Array.from({ length: WAITING_ON_REFS_MAX + 2 }, (_, i) => ({
      kind: "session" as const,
      id: `s${i}`,
      label: `Lane ${i}`,
    }));
    const [mark] = deriveWaitingOn([
      ...refs.map((ref) => ({ kind: "child_session" as const, ref })),
      { kind: "blocked_by" },
    ]);
    expect(mark!.count).toBe(WAITING_ON_REFS_MAX + 3);
    expect(mark!.refs).toEqual(
      refs
        .slice(0, WAITING_ON_REFS_MAX)
        .map((r) => ({ ...r, waitKind: "another_work" }))
    );
    // A mark no source named carries no refs at all (never `[]`).
    expect(deriveWaitingOn([{ kind: "pending_proposal" }])).toEqual([
      { reason: "approval", count: 1 },
    ]);
  });
  it("the same thing named twice under one reason is ONE wait (a blocker that is also a sub-session)", () => {
    const b = { kind: "session" as const, id: "b", label: "Deploy" };
    const c = { kind: "session" as const, id: "c", label: "Docs" };
    // Live 19 Dec 2026: the blocker was listed twice. Main: count 3, refs [b, b, c].
    expect(
      deriveWaitingOn([
        { kind: "blocked_by", ref: b },
        { kind: "child_session", ref: b },
        { kind: "child_session", ref: c },
        // A source that names nothing is still a wait of its own.
        { kind: "blocked_by" },
      ])
    ).toEqual([
      {
        reason: "another_work",
        count: 3,
        refs: [
          { ...b, waitKind: "another_work" },
          { ...c, waitKind: "another_work" },
        ],
      },
    ]);
    // A slot ref carries the id of the session that OWES it: two owed slots
    // of one session are two waits (waiting-on.pglite.test.ts, 100 slots).
    const slot = (label: string) => ({
      kind: "owed_slot" as const,
      ref: { kind: "slot" as const, id: "s1", label },
    });
    expect(deriveWaitingOn([slot("Plan"), slot("Review")])).toEqual([
      expect.objectContaining({ reason: "input", count: 2 }),
    ]);
  });
});

describe("the close rule with criteria (checkTrackClose)", () => {
  const marks = (m: Record<string, string>, optional: string[] = []) =>
    Object.entries(m).map(([key, mark]) => ({
      key,
      mark,
      ...(optional.includes(key) ? { required: false } : {}),
    }));
  it("met needs every REQUIRED criterion met; an optional one may stay open", () => {
    expect(
      checkTrackClose(
        "completed",
        { verdict: "met" },
        marks({ a: "met", b: "claimed" })
      )
    ).toMatch(/not yet: b/);
    expect(
      checkTrackClose(
        "completed",
        { verdict: "met" },
        marks({ a: "met", b: "under_way" }, ["b"])
      )
    ).toBeNull();
  });
  it("partly_met / not_met need one criterion not met", () => {
    expect(
      checkTrackClose(
        "completed",
        { verdict: "partly_met" },
        marks({ a: "met", b: "met" })
      )
    ).toMatch(/close it as met/);
    expect(
      checkTrackClose(
        "completed",
        { verdict: "not_met" },
        marks({ a: "met", b: "not_met" })
      )
    ).toBeNull();
  });
  it("a lasting goal (no criteria) closes on its judge's word", () => {
    expect(checkTrackClose("completed", { verdict: "met" }, [])).toBeNull();
    expect(checkTrackClose("completed", { verdict: "met" })).toBeNull();
  });
});

describe("R6 — an operation is read per period", () => {
  // T1/T2 fall in the week of Mon 19 Oct; a Sunday-night row is last week's.
  const SUNDAY = "2026-10-18T22:00:00.000Z";
  const week = {
    from: operationWeekStart(new Date(T2)),
    to: new Date("2026-10-26T00:00:00.000Z"),
  };
  const criteria = [judged, { ...byPerson, required: false }];

  it("the week starts Monday 00:00 UTC", () => {
    expect(operationWeekStart(new Date(T2)).toISOString()).toBe(
      "2026-10-19T00:00:00.000Z"
    );
    expect(
      operationWeekStart(new Date("2026-10-19T00:00:00.000Z")).toISOString()
    ).toBe("2026-10-19T00:00:00.000Z");
  });

  it("met when every required criterion's grade IN the period passes", () => {
    const r = operationPeriodReading(
      criteria,
      gradedAgainst(judged, [
        run({ evaluations: [row("tone", "pass", "judge", T1)] }),
      ]),
      week,
      { judgeId: JUDGE }
    );
    expect(r).toEqual({
      from: "2026-10-19T00:00:00.000Z",
      to: "2026-10-26T00:00:00.000Z",
      mark: "met",
    });
  });

  it("a pass from LAST week does not make this week met — unmeasured", () => {
    // Rules out reading the latest grade regardless of the period.
    expect(
      operationPeriodReading(
        criteria,
        [run({ evaluations: [row("tone", "pass", "judge", SUNDAY)] })],
        week,
        { judgeId: JUDGE }
      ).mark
    ).toBe("unmeasured");
  });

  it("the latest grade in the period wins: a later fail is not met; unmeasured is not a fail", () => {
    expect(
      operationPeriodReading(
        criteria,
        [
          run({
            evaluations: [
              row("tone", "pass", "judge", T1),
              row("tone", "fail", "judge", T2),
            ],
          }),
        ],
        week,
        { judgeId: JUDGE }
      ).mark
    ).toBe("not_met");
    expect(
      operationPeriodReading(
        criteria,
        [run({ evaluations: [row("tone", "unmeasured", "judge", T1)] })],
        week,
        { judgeId: JUDGE }
      ).mark
    ).toBe("unmeasured");
  });
});
