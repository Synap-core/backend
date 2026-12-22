/**
 * THE EVALUATOR (Waits plan W1): `waitMet` switches on the parsed `until` and
 * calls today's rules — the clock, `holdSettled`, `aiHoldMet`, the subject
 * rule and the answer / proposal rules hold-resume calls too. And the
 * look-back table is PINNED against those rules: a fact recorded before the
 * Wait began meets it exactly when its row is not `edge`.
 */
import { describe, expect, it } from "vitest";
import { DEV_LOOP_EVENT_TYPES as T } from "../events/dev-loop.js";
import {
  UNTIL_TO_ENDED,
  WAIT_LOOK_BACK,
  answerWaitMet,
  parseWaitUntil,
  proposalWaitMet,
  subjectWaitMet,
  waitLookBack,
  waitMet,
  waitUntilOf,
  type WaitFacts,
  type WaitToJudge,
} from "./index.js";

const OWNER = "user-1";
const SID = "11111111-1111-4111-8111-111111111111";
const PID = "22222222-2222-4222-8222-222222222222";
const EID = "33333333-3333-4333-8333-333333333333";
const SINCE = "2026-12-01T12:00:00.000Z";
const at = (min: number) =>
  new Date(Date.parse(SINCE) + min * 60_000).toISOString();
const NOW = new Date(at(60 * 24));

/** A Wait as the door stores it. */
const wait = (moves: string, to?: string): WaitToJudge => {
  const stored = waitUntilOf({ moves, ...(to != null ? { to } : {}) });
  if (!stored) throw new Error(`fixture: ${moves} does not parse`);
  return {
    userId: OWNER,
    untilRef: stored.ref,
    untilTo: stored.to,
    since: SINCE,
  };
};
const facts = (over: Partial<WaitFacts> = {}): WaitFacts => ({
  now: NOW,
  ...over,
});

const REPO = "Synap-core/backend";
const pr = (type: string, min: number, over = {}) => ({
  id: `ev-${type}-${min}`,
  type,
  timestamp: at(min),
  data: { repo: REPO, number: 47, ...over },
});
const run = (min: number, status: string, verdict: string) => ({
  type: T.ciFinished,
  timestamp: at(min),
  data: {
    repo: REPO,
    sha: "b".repeat(40),
    status,
    pr: 47,
    workflow: "CI",
    requiredChecks: { verdict },
  },
});
const snap = (observedMin: number) => ({
  type: T.repoSnapshot,
  timestamp: at(observedMin),
  data: { repo: REPO, observedAt: at(observedMin), main: { health: "ok" } },
});
const jobRun = (min: number, status: string) => ({
  type: T.ciFinished,
  timestamp: at(min),
  data: { repo: REPO, sha: "a".repeat(40), status, workflow: "devbox kit-h" },
});
const hostRun = (min: number) => ({
  type: "host.health",
  timestamp: at(min),
  data: { host: "devbox", healthy: true },
});
const move = (min: number, to: string, category: string) => ({
  to,
  category,
  recordedAt: at(min),
});
const session = (over: Record<string, unknown> = {}) => ({
  userId: OWNER,
  status: "active",
  expectedOutputs: [{ key: "plan", label: "Which plan" }],
  ...over,
});
const answered = {
  expectedOutputs: [
    {
      key: "plan",
      label: "Which plan",
      answer: { answeredAt: at(-30), answeredBy: OWNER },
    },
  ],
};

describe("waitMet: one switch, today's rules", () => {
  it("a date: an instant, or a day's start in the owner's zone", () => {
    expect(waitMet(wait("date:2026-12-02T12:00:00Z"), facts())).toEqual({
      by: "date",
      at: new Date("2026-12-02T12:00:00Z"),
    });
    expect(waitMet(wait("date:2026-12-31T12:00:00Z"), facts())).toBeNull();
    // 2 Dec starts at 1 Dec 23:00Z in Paris: met at 1 Dec 23:30Z there, not in UTC.
    const at2330 = new Date("2026-12-01T23:30:00Z");
    expect(
      waitMet(wait("date:2026-12-02"), {
        now: at2330,
        timeZone: "Europe/Paris",
      })
    ).toMatchObject({ by: "date" });
    expect(waitMet(wait("date:2026-12-02"), { now: at2330 })).toBeNull();
  });

  it("a producer fact: holdSettled over the owner's rows, with the fact that ended it", () => {
    const merged = pr(T.prMerged, 5, { intoDefault: true });
    expect(
      waitMet(wait("pr:Synap-core/backend#47"), facts({ factRows: [merged] }))
    ).toMatchObject({
      by: "fact",
      settled: { by: "merged" },
      eventId: merged.id,
    });
    expect(
      waitMet(wait("pr:Synap-core/backend#47"), facts({ factRows: [] }))
    ).toBeNull();
  });

  it("ai:available: aiHoldMet over the pod's reading", () => {
    expect(
      waitMet(
        wait("ai:available"),
        facts({ ai: { availableSince: at(1), checkedAt: at(2) } })
      )
    ).toEqual({ by: "ai" });
    expect(waitMet(wait("ai:available"), facts({ ai: null }))).toBeNull();
  });

  it("another thing's move: moved after the Wait began, or already there", () => {
    expect(
      waitMet(
        wait(`entity:${EID}`, "done"),
        facts({ moves: [move(5, "done", "done")] })
      )
    ).toMatchObject({ by: "moved", move: { to: "done" } });
    expect(
      waitMet(
        wait(`entity:${EID}`, "done"),
        facts({ moves: [move(-5, "done", "done")] })
      )
    ).toMatchObject({ by: "stands" });
    expect(
      waitMet(
        wait(`entity:${EID}`, "done"),
        facts({ moves: [move(5, "review", "active")] })
      )
    ).toBeNull();
    expect(waitMet(wait(`entity:${EID}`), facts({ moves: [] }))).toBeNull();
  });

  it("the person's answer, or its session ended; a proposal decided — the owner's only", () => {
    const w = wait(`answer:${SID}/Which plan`);
    expect(waitMet(w, facts({ session: session(answered) }))).toEqual({
      by: "answered",
    });
    expect(
      waitMet(w, facts({ session: session({ status: "closed" }) }))
    ).toEqual({ by: "ended" });
    expect(waitMet(w, facts({ session: session() }))).toBeNull();
    expect(waitMet(w, facts({ session: null }))).toBeNull();
    expect(
      waitMet(w, facts({ session: session({ ...answered, userId: "other" }) }))
    ).toBeNull();
    const p = wait(`proposal:${PID}`);
    expect(
      waitMet(p, facts({ proposal: { status: "approved", ownerId: OWNER } }))
    ).toEqual({ by: "decided" });
    expect(
      waitMet(p, facts({ proposal: { status: "pending", ownerId: OWNER } }))
    ).toBeNull();
    expect(
      waitMet(p, facts({ proposal: { status: "approved", ownerId: "other" } }))
    ).toBeNull();
  });

  it("a fact the caller did not read is an error, never 'not met'", () => {
    expect(() => waitMet(wait("pr:a/b#1"), facts())).toThrow(/factRows/);
    expect(() => waitMet(wait("ai:available"), facts())).toThrow(/ai/);
    expect(() => waitMet(wait(`entity:${EID}`), facts())).toThrow(/moves/);
    expect(() => waitMet(wait(`answer:${SID}/x`), facts())).toThrow(/session/);
    expect(() => waitMet(wait(`proposal:${PID}`), facts())).toThrow(/proposal/);
    expect(() =>
      waitMet(
        { userId: OWNER, untilRef: "nothing", untilTo: null, since: SINCE },
        facts()
      )
    ).toThrow(/not a Wait's until/);
  });
});

describe("the shared rules, as hold-resume reads them", () => {
  it("subjectWaitMet: a move before the Wait began never wakes it; an end with no `to` does", () => {
    const until = { moves: `entity:${EID}` };
    expect(
      subjectWaitMet(until, SINCE, [move(-5, "review", "active")])
    ).toBeNull();
    expect(
      subjectWaitMet(until, SINCE, [move(5, "review", "active")])
    ).toMatchObject({
      by: "moved",
    });
    expect(
      subjectWaitMet(until, SINCE, [move(-5, "won", "done")])
    ).toMatchObject({
      by: "stands",
    });
    // Not a subject ref: nothing to judge.
    expect(subjectWaitMet({ moves: "main:a/b" }, SINCE, [])).toBeNull();
  });

  it(`subjectWaitMet with to "ended" (W5a): only a move into done or lost wakes it, and an end that stands meets it`, () => {
    const until = { moves: `entity:${EID}`, to: UNTIL_TO_ENDED };
    // A pause, a move into review: not an end.
    expect(
      subjectWaitMet(until, SINCE, [
        move(5, "review", "active"),
        move(6, "on_hold", "paused"),
      ])
    ).toBeNull();
    expect(
      subjectWaitMet(until, SINCE, [
        move(5, "review", "active"),
        move(6, "lost_it", "lost"),
      ])
    ).toMatchObject({ by: "moved", move: { to: "lost_it" } });
    expect(
      subjectWaitMet(until, SINCE, [move(7, "won", "done")])
    ).toMatchObject({ by: "moved", move: { to: "won" } });
    // Ended before the Wait began: it stands where the Wait wants it.
    expect(
      subjectWaitMet(until, SINCE, [move(-5, "won", "done")])
    ).toMatchObject({ by: "stands" });
    expect(
      subjectWaitMet(until, SINCE, [move(-5, "review", "active")])
    ).toBeNull();
  });

  it("answerWaitMet matches the slot by key or label, answered by the owner", () => {
    expect(answerWaitMet("plan", OWNER, session(answered))).toBe("answered");
    expect(answerWaitMet("WHICH PLAN", OWNER, session(answered))).toBe(
      "answered"
    );
    expect(
      answerWaitMet("plan", OWNER, {
        ...session(),
        expectedOutputs: [
          { key: "plan", answer: { answeredAt: at(1), answeredBy: "agent" } },
        ],
      })
    ).toBeNull();
    expect(answerWaitMet("plan", OWNER, session({ status: "failed" }))).toBe(
      "ended"
    );
  });

  it("answerWaitMet: the owner's attestation (\"I did this\" on an act ask) is the answer; another's is not", () => {
    const attested = (by: string) => ({
      ...session(),
      expectedOutputs: [
        { key: "plan", status: "done", attestedBy: by, attestedAt: at(1) },
      ],
    });
    expect(answerWaitMet("plan", OWNER, attested(OWNER))).toBe("answered");
    expect(answerWaitMet("plan", OWNER, attested("agent"))).toBeNull();
  });

  it("answerWaitMet: a slot retired without an answer ends the wait (closed on its own, lapsed, or withdrawn by its asker)", () => {
    for (const retiredReason of ["resolved", "lapsed", "withdrawn"]) {
      expect(
        answerWaitMet(
          "plan",
          OWNER,
          session({
            expectedOutputs: [
              {
                key: "plan",
                label: "Which plan",
                retiredAt: at(1),
                retiredReason,
              },
            ],
          })
        ),
        retiredReason
      ).toBe("ended");
    }
    // An answer given before it retired is still the answer.
    expect(
      answerWaitMet("plan", OWNER, {
        ...session(),
        expectedOutputs: [
          {
            ...answered.expectedOutputs[0],
            retiredAt: at(1),
          },
        ],
      })
    ).toBe("answered");
    // Another slot retired: this one still waits.
    expect(
      answerWaitMet(
        "plan",
        OWNER,
        session({
          expectedOutputs: [
            { key: "plan", label: "Which plan" },
            { key: "other", label: "Other", retiredAt: at(1) },
          ],
        })
      )
    ).toBeNull();
  });

  it("proposalWaitMet: no longer pending, under the owner's session", () => {
    expect(proposalWaitMet(OWNER, { status: "expired", ownerId: OWNER })).toBe(
      true
    );
    expect(proposalWaitMet(OWNER, { status: "pending", ownerId: OWNER })).toBe(
      false
    );
    expect(proposalWaitMet(OWNER, null)).toBe(false);
  });
});

/**
 * Per look-back row: a fact that meets the Wait when recorded AFTER it began,
 * and the same fact recorded BEFORE. The rows are DERIVED from the table's
 * leaves, so a new row with no fixture fails here.
 */
const PINS: Record<
  string,
  {
    moves: string;
    to?: string;
    before: Partial<WaitFacts>;
    after: Partial<WaitFacts>;
  }
> = {
  date: {
    moves: "date:2026-12-02T00:00:00Z",
    before: {},
    after: {},
  },
  // A state: judged by what stands now, whenever the Wait began.
  moot: {
    moves: `moot:${SID}`,
    before: { moot: "target_gone" },
    after: { moot: "target_gone" },
  },
  subject: {
    moves: `entity:${EID}`,
    to: "done",
    before: { moves: [move(-5, "done", "done")] },
    after: { moves: [move(5, "done", "done")] },
  },
  "wait.answer": {
    moves: `answer:${SID}/plan`,
    before: { session: session(answered) },
    after: {
      session: session({
        expectedOutputs: [
          { key: "plan", answer: { answeredAt: at(5), answeredBy: OWNER } },
        ],
      }),
    },
  },
  "wait.proposal": {
    moves: `proposal:${PID}`,
    before: { proposal: { status: "approved", ownerId: OWNER } },
    after: { proposal: { status: "approved", ownerId: OWNER } },
  },
  "fact.pr.default": {
    moves: "pr:Synap-core/backend#47",
    before: { factRows: [pr(T.prMerged, -5, { intoDefault: true })] },
    after: { factRows: [pr(T.prMerged, 5, { intoDefault: true })] },
  },
  "fact.pr.merged": {
    moves: "pr:Synap-core/backend#47",
    to: "merged",
    before: { factRows: [pr(T.prMerged, -5, { intoDefault: true })] },
    after: { factRows: [pr(T.prMerged, 5, { intoDefault: true })] },
  },
  "fact.pr.closed": {
    moves: "pr:Synap-core/backend#47",
    to: "closed",
    before: { factRows: [pr(T.prClosed, -5)] },
    after: { factRows: [pr(T.prClosed, 5)] },
  },
  "fact.pr.checks_failed": {
    moves: "pr:Synap-core/backend#47",
    to: "checks_failed",
    before: { factRows: [run(-5, "failure", "red")] },
    after: { factRows: [run(5, "failure", "red")] },
  },
  "fact.pr.checks_green": {
    moves: "pr:Synap-core/backend#47",
    to: "checks_green",
    before: { factRows: [run(-5, "success", "green")] },
    after: { factRows: [run(5, "success", "green")] },
  },
  // `both`: its STATE half (merged) counts whenever; its edge half below.
  "fact.pr.settles": {
    moves: "pr:Synap-core/backend#47",
    to: "settles",
    before: { factRows: [pr(T.prMerged, -5, { intoDefault: true })] },
    after: { factRows: [run(5, "failure", "red")] },
  },
  "fact.main.default": {
    moves: "main:Synap-core/backend",
    before: { factRows: [snap(-5)] },
    after: { factRows: [snap(5)] },
  },
  "fact.job.default": {
    moves: "job:kit-h",
    before: { factRows: [jobRun(-5, "success")] },
    after: { factRows: [jobRun(5, "success")] },
  },
  "fact.job.passed": {
    moves: "job:kit-h",
    to: "passed",
    before: { factRows: [jobRun(-5, "success")] },
    after: { factRows: [jobRun(5, "success")] },
  },
  "fact.job.failed": {
    moves: "job:kit-h",
    to: "failed",
    before: { factRows: [jobRun(-5, "failure")] },
    after: { factRows: [jobRun(5, "failure")] },
  },
  "fact.host.default": {
    moves: "host:devbox",
    before: { factRows: [hostRun(-5)] },
    after: { factRows: [hostRun(5)] },
  },
  "fact.host.healthy": {
    moves: "host:devbox",
    to: "healthy",
    before: { factRows: [hostRun(-5)] },
    after: { factRows: [hostRun(5)] },
  },
  "fact.ai.default": {
    moves: "ai:available",
    before: { ai: { availableSince: at(-10), checkedAt: at(-5) } },
    after: { ai: { availableSince: at(-10), checkedAt: at(5) } },
  },
};

function leaves(v: unknown, path: string[] = []): string[] {
  return typeof v === "string"
    ? [path.join(".")]
    : Object.entries(v as object).flatMap(([k, x]) => leaves(x, [...path, k]));
}

describe("the look-back table, pinned against the rules", () => {
  it("has a pin for every row (derived from the table)", () => {
    const rows = leaves(WAIT_LOOK_BACK).sort();
    expect(rows.length).toBeGreaterThanOrEqual(15);
    expect(Object.keys(PINS).sort()).toEqual(rows);
  });

  for (const [row, pin] of Object.entries(PINS)) {
    it(`${row}: met by a fact after the Wait began; by one before it exactly when not 'edge'`, () => {
      const w = wait(pin.moves, pin.to);
      const target = parseWaitUntil({
        moves: pin.moves,
        ...(pin.to != null ? { to: pin.to } : {}),
      })!;
      const lookBack = waitLookBack(target);
      // The pin is for this row: the parsed form reads it.
      expect(
        row === "date" || row === "moot" || row === "subject"
          ? lookBack
          : row
              .split(".")
              .reduce<unknown>(
                (v, k) => (v as Record<string, unknown>)[k],
                WAIT_LOOK_BACK
              )
      ).toBe(lookBack);
      expect(waitMet(w, facts(pin.after)), "after").not.toBeNull();
      expect(waitMet(w, facts(pin.before)) !== null, "before").toBe(
        lookBack !== "edge"
      );
    });
  }

  it("`both` is two rules: a pr's red BEFORE the Wait does not settle it, a merge does", () => {
    const w = wait("pr:Synap-core/backend#47", "settles");
    expect(
      waitMet(w, facts({ factRows: [run(-5, "failure", "red")] }))
    ).toBeNull();
    const s = wait(`entity:${EID}`);
    // A subject with no `to`: a move before it began that is no end does not count.
    expect(
      waitMet(s, facts({ moves: [move(-5, "review", "active")] }))
    ).toBeNull();
  });
});
