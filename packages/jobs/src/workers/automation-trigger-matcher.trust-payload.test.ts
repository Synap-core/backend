/**
 * An automation still RUNS on an `asserted` fact (it acts under its own grants
 * and governance), and its trigger payload carries the pod's trust so a flow
 * can check it (`{{trigger.payload.trust}}`). The trust rides TOP LEVEL, beside
 * `data`: the fingerprint takes its CLASS (acting or asserted) explicitly, so
 * an automation fires once on the asserted copy and once more when the keyed
 * copy supersedes it.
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

  it("the fingerprint carries the trust CLASS: once on the asserted copy, once more when the acting copy supersedes", () => {
    const fp = (trust: string | null) =>
      resolveAutomationEventFingerprintId({
        eventType: "dev.pr_merged",
        subjectId: "Synap-core/backend#12",
        data: eventTriggerPayload({ ...base, trust }).data as never,
        factKey: "k1",
        trust,
      });
    expect(fp("asserted")).not.toBe(fp("keyed"));
    // Acting levels (and a row stamped none) are ONE class, as before.
    expect(fp("keyed")).toBe(fp("system"));
    expect(fp("keyed")).toBe(fp(null));
    // An unknown level fails closed: the asserted class.
    expect(fp("somebody-else")).toBe(fp("asserted"));
    // The data stays trust-free: only the class changes the fingerprint.
    expect(
      eventTriggerPayload({ ...base, trust: "asserted" }).data
    ).not.toHaveProperty("trust");
  });
});
