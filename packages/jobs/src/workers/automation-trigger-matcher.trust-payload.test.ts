/**
 * An automation still RUNS on an `asserted` fact (it acts under its own grants
 * and governance), and its trigger payload carries the pod's trust so a flow
 * can check it (`{{trigger.payload.trust}}`). The trust rides TOP LEVEL, beside
 * `data`: inside `data` it would change the exactly-once fingerprint.
 */

import { describe, it, expect } from "vitest";
import {
  eventTriggerPayload,
  resolveAutomationEventFingerprintId,
} from "./automation-trigger-matcher.js";

const view = {
  eventType: "dev.pr_merged",
  data: { repo: "Synap-core/backend", number: 12 },
} as never;
const base = {
  view,
  subjectId: "Synap-core/backend#12",
  userId: "u1",
  messageEnvelope: undefined,
  timestamp: "2026-12-21T10:00:00.000Z",
};

describe("eventTriggerPayload — the trust of an observation", () => {
  it("carries trust at the top level, never inside data", () => {
    const p = eventTriggerPayload({ ...base, trust: "asserted" });
    expect(p.trust).toBe("asserted");
    expect(p.data).not.toHaveProperty("trust");
  });

  it("a payload with no trust (every other event) is unchanged", () => {
    expect(eventTriggerPayload({ ...base })).not.toHaveProperty("trust");
    expect(eventTriggerPayload({ ...base, trust: null })).not.toHaveProperty(
      "trust"
    );
  });

  it("the fingerprint ignores it: the same fact fires once, asserted or keyed", () => {
    const fp = (trust: string) =>
      resolveAutomationEventFingerprintId({
        eventType: "dev.pr_merged",
        subjectId: "Synap-core/backend#12",
        data: eventTriggerPayload({ ...base, trust }).data as never,
        factKey: "k1",
      });
    expect(fp("asserted")).toBe(fp("keyed"));
  });
});
