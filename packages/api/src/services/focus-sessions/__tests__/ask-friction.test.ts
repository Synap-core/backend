/**
 * A5 friction (plan b4e8769a §11.4): a session's questions counted
 * (`questionCountsOf`, what `evaluate_session` says), the cost of asking said
 * against the soft caps (`askCostWarning`), and the pod's asks a day
 * (`work.asks_per_day`).
 *
 * Negative control: counting every owed slot as open (parked included), a
 * cost line under the caps, or the metric never reading attention turns the
 * matching row red.
 */
import { describe, expect, it } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  ASK_OPEN_PER_SESSION_CAP,
  ASK_PER_AGENT_PER_DAY_CAP,
} from "@synap-core/types/ask/envelope";
import { questionCountsOf } from "../question-counts.js";
import {
  fileAskList,
  foldedBeforeFiling,
  foldedMessage,
  withMoreLine,
  type FileAskContext,
} from "../file-ask-list.js";
import { newlyOwedSlots } from "../notify-needs-you.js";
import { projectOwedSlots } from "../owed-outputs.js";
import { askCostWarning } from "../file-ask-context.js";
import {
  ASKS_PER_DAY_ATTENTION,
  shapeAsksPerDay,
} from "../../health/metrics/work/asks-per-day.js";

const q = (extra: Partial<ExpectedOutput> = {}): ExpectedOutput =>
  ({
    kind: "decision",
    label: `Q ${Math.random()}`,
    owner: "human",
    blockedReason: "decision",
    ask: { mode: "confirm" },
    ...extra,
  }) as ExpectedOutput;

describe("questionCountsOf: where each question went", () => {
  it("counts open, parked, folded, answered, not asked, merged, resolved, lapsed", () => {
    const at = "2026-12-14T09:00:00.000Z";
    const counts = questionCountsOf([
      q(),
      q(),
      // A head still asked, one question folded under it (A5): counted folded.
      q({ key: "head" }),
      q({ foldedInto: { key: "head", at } } as Partial<ExpectedOutput>),
      q({ parkedAt: at } as Partial<ExpectedOutput>),
      q({
        answer: {
          text: "Yes",
          messageId: null,
          answeredBy: "p",
          answeredAt: at,
        },
      } as Partial<ExpectedOutput>),
      q({ retiredAt: at, retiredReason: "answered_elsewhere" }),
      q({ retiredAt: at, retiredReason: "merged" }),
      q({ retiredAt: at, retiredReason: "resolved" }),
      q({ retiredAt: at, retiredReason: "lapsed" }),
      // The agent's own deliverable is no question.
      { kind: "document", label: "Report" } as ExpectedOutput,
    ]);
    expect(counts).toEqual({
      asked: 10,
      open: 3,
      parked: 1,
      folded: 1,
      answered: 1,
      notAsked: 1,
      merged: 1,
      resolved: 1,
      lapsed: 1,
    });
  });
});

describe("askCostWarning: the soft caps, said", () => {
  const cost = (open: number, today: number) => ({
    openInSession: open,
    openPerSessionCap: ASK_OPEN_PER_SESSION_CAP,
    askedTodayByAgent: today,
    perAgentPerDayCap: ASK_PER_AGENT_PER_DAY_CAP,
  });

  it("is silent at the caps, and names each cap passed", () => {
    expect(ASK_OPEN_PER_SESSION_CAP).toBe(3);
    expect(ASK_PER_AGENT_PER_DAY_CAP).toBe(8);
    expect(askCostWarning(cost(3, 8))).toBeNull();
    expect(askCostWarning(cost(4, 1))).toMatch(
      /4 questions are open in this session \(soft cap 3\)/
    );
    expect(askCostWarning(cost(1, 9))).toMatch(
      /you asked 9 questions today \(soft cap 8\)/
    );
  });
});

describe("work.asks_per_day", () => {
  it("reads agents' asks a day over the window, attention at the default", () => {
    const quiet = shapeAsksPerDay({
      byAgent: new Map([
        ["a1", 10],
        ["a2", 4],
      ]),
      days: 7,
    });
    expect(quiet).toMatchObject({
      value: 2,
      mark: "neutral",
      breakdown: { asked: 14, agents: 2, topAgent: 10 },
    });
    const busy = shapeAsksPerDay({
      byAgent: new Map([["a1", ASKS_PER_DAY_ATTENTION * 7]]),
      days: 7,
    });
    expect(busy.mark).toBe("attention");
    expect(shapeAsksPerDay({ byAgent: new Map(), days: 7 })).toMatchObject({
      value: 0,
      mark: "neutral",
    });
  });
});

describe("the fold (A5): past a soft cap, a routine question waits under its head", () => {
  const AGENT = "agent-1";
  const NOW = new Date("2026-12-14T12:00:00.000Z");
  const open = (key: string, hoursAgo: number, extra: object = {}) =>
    ({
      key,
      label: `${key}?`,
      kind: "decision",
      owner: "human",
      blockedReason: "decision",
      owedSince: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
      askedBy: AGENT,
      ask: { mode: "confirm" },
      ...extra,
    }) as unknown as ExpectedOutput;
  const posed = (label: string, extra: object = {}) =>
    ({
      label,
      kind: "decision",
      owner: "human",
      blockedReason: "decision",
      ask: { mode: "confirm" },
      ...extra,
    }) as unknown as ExpectedOutput;
  const file = (
    before: ExpectedOutput[],
    q: ExpectedOutput,
    extra: Partial<FileAskContext> = {}
  ) =>
    fileAskList(before, [...before, q], {
      door: "output_mutations",
      provenance: { askedBy: AGENT },
      context: { now: NOW, ...extra },
    });

  it("the 4th open question folds under the agent's oldest; nothing is written on the head", () => {
    const before = [open("a", 3), open("b", 2), open("c", 1)];
    const after = file(before, posed("Fourth?"));
    const fourth = after.find((o) => o.label === "Fourth?")!;
    expect(fourth.foldedInto).toEqual({ key: "a", at: NOW.toISOString() });
    expect(after.find((o) => o.key === "a")!.why).toBeUndefined();
    expect(foldedBeforeFiling(before, after)).toEqual([
      { label: "Fourth?", head: "a?" },
    ]);
    expect(foldedMessage({ label: "Fourth?", head: "a?" })).toMatch(
      /folded under "a\?"/
    );
  });

  it("CONTROLS: under the cap, a commitment, no head of this agent: filed as asked", () => {
    expect(
      file([open("a", 3), open("b", 2)], posed("Third?")).find(
        (o) => o.label === "Third?"
      )!.foldedInto
    ).toBeUndefined();
    const three = [open("a", 3), open("b", 2), open("c", 1)];
    expect(
      file(
        three,
        posed("Deploy?", { ask: { mode: "confirm", stakes: "commitment" } })
      ).find((o) => o.label === "Deploy?")!.foldedInto
    ).toBeUndefined();
    const others = three.map((o) => ({ ...o, askedBy: "someone-else" }));
    expect(
      file(others, posed("Fourth?")).find((o) => o.label === "Fourth?")!
        .foldedInto
    ).toBeUndefined();
  });

  it("the day cap folds too, when the door read the agent's asks today", () => {
    const after = file([open("a", 3)], posed("Ninth today?"), {
      askedTodayByAgent: 8,
    });
    expect(after.find((o) => o.label === "Ninth today?")!.foldedInto?.key).toBe(
      "a"
    );
  });

  it("a RE-POSE of an open question (same dedupeKey, new words) costs no unit of the day cap", () => {
    const head = open("a", 3);
    const was = open("b", 2, {
      ask: { mode: "confirm", prompt: "Ship it?", dedupeKey: "ship" },
    });
    const again = {
      ...was,
      ask: { mode: "confirm", prompt: "Ship it today?", dedupeKey: "ship" },
    } as unknown as ExpectedOutput;
    // At the cap: a NEW question would be the 9th and fold; the re-pose is
    // still the 8th, so it stands where the person sees it.
    const after = fileAskList([head, was], [head, again], {
      door: "output_mutations",
      provenance: { askedBy: AGENT },
      context: { now: NOW, askedTodayByAgent: 8 },
    });
    expect(after.find((o) => o.key === "b")!.foldedInto).toBeUndefined();
    // CONTROL: the same words as a NEW question at the cap fold.
    const fresh = file([head], posed("New?", { ask: again.ask }), {
      askedTodayByAgent: 8,
    });
    expect(fresh.find((o) => o.label === "New?")!.foldedInto?.key).toBe("a");
  });

  it("folded: never pushed, counted, and the head line is kept current", () => {
    const head = open("a", 3);
    const folded = open("f", 1, { foldedInto: { key: "a", at: "x" } });
    expect(newlyOwedSlots([head], [head, folded])).toEqual([]);
    expect(questionCountsOf([head, folded])).toMatchObject({
      open: 1,
      folded: 1,
    });
    expect(
      withMoreLine(
        "Why.\n\n+1 more question from this agent: open the session.",
        2
      )
    ).toBe("Why.\n\n+2 more questions from this agent: open the session.");
    expect(
      withMoreLine(
        "Why.\n\n+1 more question from this agent: open the session.",
        0
      )
    ).toBe("Why.");
  });
});

describe("the fold's '+N more' is derived on read: the current head says it (A5)", () => {
  const at = (h: number) =>
    new Date(Date.UTC(2026, 11, 14, 12 - h)).toISOString();
  const head = {
    key: "head",
    label: "Head?",
    kind: "decision",
    owner: "human",
    blockedReason: "decision",
    owedSince: at(3),
    askedBy: "agent-1",
    ask: { mode: "confirm" },
  };
  const fold = (key: string, h: number) => ({
    ...head,
    key,
    label: `${key}?`,
    owedSince: at(h),
    foldedInto: { key: "head", at: at(h) },
  });
  const answered = <T extends object>(o: T) => ({
    ...o,
    answer: {
      text: "Yes",
      messageId: null,
      answeredBy: "p",
      answeredAt: at(0),
    },
  });
  const whyOf = (slots: object[], key: string) =>
    projectOwedSlots({
      id: "s1",
      goal: "g",
      status: "active",
      workspaceId: null,
      projectId: null,
      expectedOutputs: slots as ExpectedOutput[],
    } as never).find(
      (r) => r.label === `${key}?` || (key === "head" && r.label === "Head?")
    )?.why;
  const f1 = fold("first", 2);
  const f2 = fold("second", 1);

  it("the head says +2; answered, the promoted one says +1; answered too, the last says nothing", () => {
    expect(whyOf([head, f1, f2], "head")).toBe(
      "+2 more questions from this agent: open the session."
    );
    expect(whyOf([head, f1, f2], "first")).toBeUndefined();
    expect(whyOf([answered(head), f1, f2], "first")).toBe(
      "+1 more question from this agent: open the session."
    );
    expect(whyOf([answered(head), f1, f2], "second")).toBeUndefined();
    expect(whyOf([answered(head), answered(f1), f2], "second")).toBeUndefined();
  });
});

/**
 * L6b, one question, one card (plan 25a50ba4, finding 49e4efca): the Minerve
 * case filed "États lisibles à 34 px" as a question AND, from the evaluator,
 * as a criterion grade: two cards for one judgement. A grade that repeats an
 * open question waits under it (A5's fold), and gets its card once the
 * question is answered. Negative control: without `foldGradeUnderQuestion`
 * in `fileAskList` the grade is filed as asked, and the first two rows go red.
 */
describe("one question, one card: a grade that repeats an open question folds under it (L6b)", () => {
  const NOW = new Date("2026-12-17T12:29:31.000Z");
  const question = (extra: object = {}) =>
    ({
      key: "lisible-34px",
      label: "États lisibles à 34 px",
      kind: "decision",
      owner: "human",
      blockedReason: "decision",
      owedSince: "2026-12-17T02:29:07.000Z",
      askedBy: "hermes",
      ask: { mode: "confirm", prompt: "Les états sont-ils lisibles à 34 px ?" },
      ...extra,
    }) as unknown as ExpectedOutput;
  const grade = (statement: string, extra: object = {}) =>
    ({
      kind: "criterion",
      label: `Check: ${statement}`,
      criterionKey: "check-etats",
      // Addressed to the person: a failed check is never a card.
      askedBy: "hermes",
      owner: "human",
      blockedReason: "decision",
      status: "pending",
      owedSince: NOW.toISOString(),
      why: `You grade this one: mark "${statement}" pass or fail.`,
      ask: {
        mode: "choose",
        allowOther: false,
        options: [{ label: "pass" }, { label: "fail" }],
      },
      ...extra,
    }) as unknown as ExpectedOutput;
  const escalate = (before: ExpectedOutput[], g: ExpectedOutput) =>
    fileAskList(before, [...before, g], {
      door: "criterion_grade",
      context: { now: NOW },
    }).find((o) => o.kind === "criterion")!;

  it("the same words (the grade's statement is the question's label): folded under it", () => {
    const g = escalate([question()], grade("États lisibles à 34 px"));
    expect(g.foldedInto).toEqual({
      key: "lisible-34px",
      at: NOW.toISOString(),
    });
  });

  it("the same subject key, or the question's prompt: folded too", () => {
    expect(
      escalate(
        [question({ subjectKey: "minerve:legibility" })],
        grade("Readable at small size", { subjectKey: "minerve:legibility" })
      ).foldedInto
    ).toMatchObject({ key: "lisible-34px" });
    expect(
      escalate([question()], grade("Les états sont-ils lisibles à 34 px"))
        .foldedInto
    ).toMatchObject({ key: "lisible-34px" });
  });

  it("CONTROLS: another question, an answered one, no question: filed as asked", () => {
    expect(
      escalate([question()], grade("Palette respected")).foldedInto
    ).toBeUndefined();
    expect(
      escalate(
        [
          question({
            answer: {
              text: "Oui",
              messageId: null,
              answeredBy: "p",
              answeredAt: "2026-12-17T10:00:00.000Z",
            },
          }),
        ],
        grade("États lisibles à 34 px")
      ).foldedInto
    ).toBeUndefined();
    expect(escalate([], grade("États lisibles à 34 px")).foldedInto).toBe(
      undefined
    );
  });

  it("folded, it has no card while the question is asked; answered, the grade is the card", () => {
    const g = escalate([question()], grade("États lisibles à 34 px"));
    expect(newlyOwedSlots([question()], [question(), g])).toEqual([]);
    const answered = question({
      answer: {
        text: "Oui",
        messageId: null,
        answeredBy: "p",
        answeredAt: "2026-12-17T13:00:00.000Z",
      },
    });
    expect(
      newlyOwedSlots([answered], [answered, g]).map((o) => o.label)
    ).toEqual(["Check: États lisibles à 34 px"]);
  });
});

/**
 * The needs-you read projects NO row for a slot the rule puts in no list
 * (finding 70f4b9fd): live, a grade folded under its question (L6b) still
 * drew its own headline card while `count.folds.needsYou` said 1. The SQL
 * count gives such a slot no class (`foldedHiddenSql`); the page gave it no
 * class either, and a row with no class is drawn in the headline
 * (`owedSlotClassOf`). Negative control: without the skip in
 * `projectOwedSlots`, the folded and the parked slots come back here.
 */
describe("the needs-you page has no row for a folded or parked ask (finding 70f4b9fd)", () => {
  const NOW = new Date("2026-12-18T09:00:00.000Z");
  const owed = (label: string, extra: object = {}) =>
    ({
      label,
      kind: "decision",
      owner: "human",
      status: "pending",
      blockedReason: "decision",
      askedBy: "agent-1",
      owedSince: "2026-12-18T08:00:00.000Z",
      ask: { mode: "confirm" },
      ...extra,
    }) as unknown as ExpectedOutput;
  const outputs = [
    owed("États lisibles à 34 px", { key: "lisible-34px" }),
    owed("Check: États lisibles à 34 px", {
      kind: "criterion",
      criterionKey: "check-etats",
      foldedInto: { key: "lisible-34px", at: "2026-12-18T08:30:00.000Z" },
    }),
    owed("Deploy when CI is green?", { parkedAt: "2026-12-18T08:10:00.000Z" }),
  ];
  const row = (lens: boolean) =>
    ({
      id: "s1",
      goal: "g",
      status: "active",
      workspaceId: null,
      projectId: null,
      expectedOutputs: outputs,
      ...(lens
        ? {
            startedAt: "2026-12-18T07:00:00.000Z",
            turnInFlight: false,
            lastAgentActivityAt: null,
            lastAgentWorkAt: null,
          }
        : {}),
    }) as never;

  it("on the needs-you read: only the head, classed", () => {
    const rows = projectOwedSlots(row(true), NOW);
    expect(rows.map((r) => [r.label, r.needsYouClass])).toEqual([
      ["États lisibles à 34 px", "needs_you"],
    ]);
  });

  it("CONTROL: any other owed read still lists every owed slot, unclassed", () => {
    const rows = projectOwedSlots(row(false), NOW);
    expect(rows.map((r) => r.label)).toEqual(outputs.map((o) => o.label));
    expect(rows.every((r) => r.needsYouClass === undefined)).toBe(true);
  });
});
