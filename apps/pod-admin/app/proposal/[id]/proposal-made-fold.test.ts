/**
 * "What it made" never repeats the object the header names (founder, 29 Nov
 * 2026): the one landed row that IS the subject, and asks nothing, folds into
 * the outcome's door. The rows that would rule out a looser rule: another
 * object, two objects, and the subject with a next step to take.
 */
import { describe, expect, it } from "vitest";
import { landedOnlySubject } from "./proposal-review-model";

const SUBJECT = "0b6c2d1e-4f3a-4b5c-8d7e-9f0a1b2c3d4e";
const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "entity",
  name: "lab/dev-flow-lab#7",
  role: "updated" as const,
  profileSlug: "dev_flow_lab_change",
  ...extra,
});

describe("landedOnlySubject", () => {
  it("folds the one landed row that is the subject", () => {
    expect(landedOnlySubject([row(SUBJECT)], SUBJECT)?.id).toBe(SUBJECT);
    // An unmeasured next step ("Not checked") says nothing worth a row.
    expect(landedOnlySubject([row(SUBJECT, { next: null })], SUBJECT)?.id).toBe(
      SUBJECT
    );
  });
  it("keeps the section for another object, or several", () => {
    expect(landedOnlySubject([row("other")], SUBJECT)).toBeNull();
    expect(landedOnlySubject([row(SUBJECT), row("other")], SUBJECT)).toBeNull();
    expect(landedOnlySubject([], SUBJECT)).toBeNull();
    expect(landedOnlySubject([row(SUBJECT)], null)).toBeNull();
  });
  it("keeps the section when the subject still has a step to take", () => {
    expect(
      landedOnlySubject(
        [row(SUBJECT, { next: { action: "turn_on", reason: "draft" } })],
        SUBJECT
      )
    ).toBeNull();
  });
});
