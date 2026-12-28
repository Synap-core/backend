/**
 * `openRequiredWork` — the pure rule behind the F11 close check. The PGlite
 * suite (`close-not-done.pglite.test.ts`) drives it through the real doors
 * and the real `pendingCriteria`; this pins the rows only the pure rule can
 * isolate.
 */
import { describe, it, expect } from "vitest";
import {
  boundReason,
  closeReasonFields,
  hasOpenRequiredWork,
  notDoneAtCloseError,
  openRequiredWork,
  ungradedLine,
} from "../close-not-done.js";

const criterion = { key: "tests-pass", statement: "Tests pass" };

describe("openRequiredWork", () => {
  it("an agent deliverable a criterion checks (outputKey) is judged by the criterion only", () => {
    const slot = {
      key: "tests",
      kind: "code",
      label: "Tests",
      status: "pending",
    };
    const checks = { ...criterion, outputKey: "tests" };
    const passing = openRequiredWork({
      criteria: [checks],
      latest: [{ criterionKey: "tests-pass", verdict: "pass" }],
      agentMovable: new Set(),
      expectedOutputs: [slot],
    });
    expect(hasOpenRequiredWork(passing)).toBe(false);

    const ungraded = openRequiredWork({
      criteria: [checks],
      latest: [],
      agentMovable: new Set(["tests-pass"]),
      expectedOutputs: [slot],
    });
    expect(ungraded.criteria.map((c) => c.key)).toEqual(["tests-pass"]);
    expect(ungraded.outcomes).toEqual([]);
  });

  it("sharing a key pairs nothing: the slot stays owed beside the criterion (W4)", () => {
    const w = openRequiredWork({
      criteria: [criterion],
      latest: [{ criterionKey: "tests-pass", verdict: "pass" }],
      agentMovable: new Set(),
      expectedOutputs: [
        { key: "tests-pass", kind: "code", label: "Tests", status: "pending" },
      ],
    });
    expect(w.outcomes.map((o) => o.key)).toEqual(["tests-pass"]);
  });

  it("an OPTIONAL criterion naming a slot does not take it off the owed list", () => {
    const w = openRequiredWork({
      criteria: [{ ...criterion, required: false, outputKey: "tests" }],
      latest: [],
      agentMovable: new Set(["tests-pass"]),
      expectedOutputs: [
        { key: "tests", kind: "code", label: "Tests", status: "pending" },
      ],
    });
    expect(w.outcomes.map((o) => o.key)).toEqual(["tests"]);
  });

  it("the refusal names what a check's evidence goes under, where it is not its key", () => {
    const evidence = (key: string, evidenceKey: string) => ({
      key,
      statement: key,
      check: { kind: "evidence", evidenceKey },
    });
    const work = openRequiredWork({
      criteria: [
        evidence("payment-matched", "payment-reference"),
        evidence("invoice", "invoice"),
        evidence("spent", "other-name"),
      ],
      latest: [],
      agentMovable: new Set(["payment-matched", "invoice"]),
      expectedOutputs: [],
    });
    const { message } = notDoneAtCloseError(work);
    expect(message).toContain(
      'payment-matched (evidence: "payment-reference") (not graded)'
    );
    expect(message).toContain("invoice (not graded)");
    // Its tries are spent: no evidence is asked for any more.
    expect(message).not.toContain("other-name");
  });

  it("a check's grade card is that check: it waits on the person, never holds", () => {
    const work = openRequiredWork({
      criteria: [{ ...criterion, check: { kind: "human" } }],
      latest: [],
      agentMovable: new Set(),
      expectedOutputs: [
        {
          key: "check-tests-pass",
          kind: "criterion",
          criterionKey: "tests-pass",
          label: "Check: Tests pass",
          owner: "human",
          status: "pending",
        },
        {
          key: "sign-off",
          label: "Sign-off",
          owner: "human",
          status: "pending",
        },
        {
          key: "disguised",
          kind: "criterion",
          // An agent asked it: without an asker it is a failed check's old card.
          askedBy: "agent-1",
          label: "Send the contract",
          owner: "human",
          status: "pending",
        },
      ],
    });
    expect(work.waiting.criteria.map((c) => c.key)).toEqual(["tests-pass"]);
    // What the person really owes still does, whatever kind an agent gave it.
    expect(work.owedByPerson.map((o) => o.key)).toEqual([
      "sign-off",
      "disguised",
    ]);
  });

  it("a criterion checking the person's own slot waits on the person", () => {
    const w = openRequiredWork({
      criteria: [{ ...criterion, outputKey: "sign-off" }],
      latest: [],
      agentMovable: new Set(["tests-pass"]),
      expectedOutputs: [
        {
          key: "sign-off",
          kind: "decision",
          label: "Sign-off",
          owner: "human",
          status: "pending",
        },
      ],
    });
    expect(w.criteria).toEqual([]);
    expect(w.waiting.criteria).toEqual([
      { key: "tests-pass", statement: "Tests pass", waitingOn: "person_check" },
    ]);
  });

  it("an `unmeasured` row is not a pass; with its checks spent it is still the agent's (472bad3b)", () => {
    const mine = openRequiredWork({
      criteria: [criterion],
      latest: [{ criterionKey: "tests-pass", verdict: "unmeasured" }],
      agentMovable: new Set(["tests-pass"]),
      expectedOutputs: [],
    });
    expect(mine.criteria).toEqual([
      { key: "tests-pass", statement: "Tests pass", verdict: "unmeasured" },
    ]);
    const spent = openRequiredWork({
      criteria: [criterion],
      latest: [{ criterionKey: "tests-pass", verdict: "fail" }],
      agentMovable: new Set(),
      expectedOutputs: [],
    });
    expect(spent.criteria).toEqual([
      {
        key: "tests-pass",
        statement: "Tests pass",
        verdict: "fail",
        checksSpent: true,
      },
    ]);
    expect(spent.waiting.criteria).toEqual([]);
    const message = notDoneAtCloseError(spent).message;
    expect(message).toContain("automatic checks spent");
    expect(message).toContain("`reason`");
    // Another check is refused, so it is not a way out.
    expect(message).not.toContain("synap_evaluate_session");
  });

  it("a failed check's old card is not something the person owes", () => {
    const card = {
      key: "check-tests-pass",
      kind: "criterion",
      label: "Check: Tests pass",
      criterionKey: "tests-pass",
      owner: "human",
      status: "pending",
    };
    const work = (slot: Record<string, unknown>) =>
      openRequiredWork({
        criteria: [],
        latest: [],
        agentMovable: new Set(),
        expectedOutputs: [slot],
      });
    expect(hasOpenRequiredWork(work(card))).toBe(false);
    // A grade addressed to them still is.
    expect(work({ ...card, outputKey: "tests" }).owedByPerson).toHaveLength(1);
  });

  it("malformed slots never throw", () => {
    const w = openRequiredWork({
      criteria: [],
      latest: [],
      agentMovable: new Set(),
      expectedOutputs: [null, 7, "x", { kind: "doc", status: "pending" }],
    });
    expect(Array.isArray(w.outcomes)).toBe(true);
  });

  it("the refusal sentence carries every key and only ways out that apply", () => {
    const err = notDoneAtCloseError({
      criteria: [
        { key: "tests-pass", statement: "Tests pass", verdict: "fail" },
      ],
      outcomes: [],
      owedByPerson: [{ key: "sign-off", label: "Founder sign-off" }],
      unreadMessages: [],
      waiting: { criteria: [], outcomes: [] },
    });
    expect(err.code).toBe("NOT_DONE");
    expect(err.message).toContain("tests-pass (failed)");
    expect(err.message).not.toContain("graded after the close");
    expect(err.message).toContain("sign-off");
    expect(err.message).toContain("synap_evaluate_session");
    expect(err.message).toContain("wait for the person");
    // No agent outcome listed: the claim/withdraw advice is not offered.
    expect(err.message).not.toContain("completeOutput");
    // No unread message listed: the read-and-answer advice is not offered.
    expect(err.message).not.toContain("synap_wait_for_answer");
    expect(err.message).toContain("`reason`");
  });
});

/**
 * ONE rule with the outcome projection: a decision the person answered, whose
 * decision the pod filed, is delivered (`isDecidedByAnswer`, through the
 * shared floor), so it neither refuses nor waits. The fixture is session
 * 2c9791ac as the pod stored it, minus the claims the agent had to add to get
 * past NOT_DONE (2 Nov 2026).
 */
describe("an answered decision does not hold the close", () => {
  const answered = (key: string, label: string) => ({
    key,
    kind: "decision",
    label,
    answer: {
      text: "Advisory only",
      question: "Decides whether rung 4 of the proof ladder can close anything",
      answeredAt: "2026-11-02T02:04:16.803Z",
      answeredBy: "u1",
      askSnapshot: { mode: "choose", chosenKey: "Advisory only" },
    },
    decisionId: `dec-${key}`,
  });
  const slots = [
    {
      key: "options-doc",
      kind: "document",
      label: "Proof-first options document",
      status: "done",
    },
    answered("d1-close-on-proof", "Closing on proof"),
    answered("d2-judge-as-proof", "AI judge as proof"),
    answered("d3-playbooks", "Playbooks: explain or bind"),
    answered("d4-tasks", "Tasks model"),
  ];

  it("closes with nothing open and nothing waiting", () => {
    const work = openRequiredWork({
      criteria: [],
      latest: [],
      agentMovable: new Set(),
      expectedOutputs: slots,
    });
    expect(hasOpenRequiredWork(work)).toBe(false);
    expect(work.waiting).toEqual({ criteria: [], outcomes: [] });
  });

  it("an answer whose decision was never filed still holds it, as the agent's", () => {
    const { decisionId: _d, ...unfiled } = answered("d4-tasks", "Tasks model");
    const work = openRequiredWork({
      criteria: [],
      latest: [],
      agentMovable: new Set(),
      expectedOutputs: [unfiled],
    });
    expect(work.outcomes.map((o) => o.key)).toEqual(["d4-tasks"]);
  });
});

describe("the close reason", () => {
  it("is trimmed, blank is none, and clipped at 1000", () => {
    expect(boundReason("  ok  ")).toBe("ok");
    expect(boundReason("   ")).toBeUndefined();
    expect(boundReason(42)).toBeUndefined();
    expect(boundReason("x".repeat(1500))?.length).toBe(1000);
  });

  it("is routed by the exit, never both", () => {
    expect(closeReasonFields(undefined, "r")).toEqual({ notDoneReason: "r" });
    expect(closeReasonFields("closed", "r")).toEqual({ notDoneReason: "r" });
    expect(closeReasonFields("cancelled", "r")).toEqual({ cancelReason: "r" });
    expect(closeReasonFields("failed", "r")).toEqual({});
    expect(closeReasonFields("closed", undefined)).toEqual({});
  });
});

describe("what the closer tells the person about grades on their way", () => {
  const open = (key: string) => ({
    key,
    statement: key,
    verdict: "unmeasured" as const,
  });
  const work = {
    criteria: [open("a"), open("b"), open("later")],
    gradedAfterClose: ["a", "b"],
  };

  it("how many, that it is now, and where; what nobody grades stays apart", () => {
    const said = ungradedLine(work, "https://pod.test/open/s1")!;
    expect(said).toContain(
      "Tell the person that these 2 checks are being graded right now and that the result will be on the session's page, https://pod.test/open/s1; never call them open or unmeasured."
    );
    expect(said).toContain("Not graded after the close: later.");
  });

  it("before the close, or with nothing to grade: no such promise", () => {
    expect(ungradedLine(work, null)).not.toContain("Tell the person");
    expect(
      ungradedLine({ criteria: [open("later")] }, "https://pod.test/open/s1")
    ).not.toContain("being graded");
  });
});
