/**
 * A DURABLE event's fingerprint is its fact id (durable-events plan E2).
 *
 * In shadow mode a fact reaches the matcher twice: the door's older emit and
 * the owed delivery (`dispatchOwed`), with data that may differ (the owed
 * copy is built in the transaction). Both carry the fact's id as a durable
 * `eventId`, so both must claim ONE key, and a rule fires once. Two facts are
 * two keys even with byte-identical data. A plain emit's id never feeds the
 * fingerprint (`automation-trigger-matcher.fingerprint-provenance.test.ts`).
 */
import { describe, it, expect } from "vitest";
import { resolveAutomationEventFingerprintId } from "./automation-trigger-matcher.js";

const FACT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FACT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const BASE = {
  eventType: "focus_session.closed.completed",
  subjectId: "11111111-1111-4111-8111-111111111111",
  data: { sessionId: "s", status: "closed", verdict: { met: 1 } },
};

describe("durable fingerprint", () => {
  it("the two emits of one fact claim one key, whatever their data", () => {
    const older = resolveAutomationEventFingerprintId({
      ...BASE,
      durableEventId: FACT_A,
    });
    const owed = resolveAutomationEventFingerprintId({
      ...BASE,
      data: { sessionId: "s", status: "closed" },
      durableEventId: FACT_A,
    });
    expect(owed).toBe(older);
    expect(older).toBe(`event:${FACT_A}`);
  });

  it("it wins over every data candidate (a data id, a transition id)", () => {
    expect(
      resolveAutomationEventFingerprintId({
        ...BASE,
        data: { ...BASE.data, id: "x", transitionId: "t" },
        durableEventId: FACT_A,
      })
    ).toBe(`event:${FACT_A}`);
  });

  it("two facts with identical data are two keys", () => {
    expect(
      resolveAutomationEventFingerprintId({ ...BASE, durableEventId: FACT_A })
    ).not.toBe(
      resolveAutomationEventFingerprintId({ ...BASE, durableEventId: FACT_B })
    );
  });

  it("no durable id: the fingerprint is what it was (non-vacuity)", () => {
    const plain = resolveAutomationEventFingerprintId({ ...BASE });
    expect(plain).not.toMatch(/^event:/);
    expect(
      resolveAutomationEventFingerprintId({ ...BASE, durableEventId: null })
    ).toBe(plain);
    expect(
      resolveAutomationEventFingerprintId({ ...BASE, durableEventId: "  " })
    ).toBe(plain);
  });
});
