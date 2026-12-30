/**
 * The ONE mark a review card draws for WHY a write waits: a reason's short
 * label, its sentence behind it. Every engine code has both (the type makes a
 * missing label a compile error; this pins the words a reviewer reads), and a
 * stored text that is not a code draws no mark.
 */
import { describe, expect, it } from "vitest";
import {
  GOVERNANCE_POLICY_SENTENCES,
  GOVERNANCE_REASON_SHORT_LABELS,
  governanceReasonMark,
} from "../governance-policy-sentences.js";

describe("governanceReasonMark", () => {
  it("a duplicate reads as the reason, not as the ladder's reach", () => {
    expect(governanceReasonMark("POSSIBLE_DUPLICATE")).toEqual({
      code: "POSSIBLE_DUPLICATE",
      label: "Possible duplicate",
      sentence: GOVERNANCE_POLICY_SENTENCES.POSSIBLE_DUPLICATE,
    });
  });

  it("every code is classified: a few words, or explicitly no mark", () => {
    expect(Object.keys(GOVERNANCE_REASON_SHORT_LABELS).sort()).toEqual(
      Object.keys(GOVERNANCE_POLICY_SENTENCES).sort()
    );
    for (const label of Object.values(GOVERNANCE_REASON_SHORT_LABELS)) {
      if (label === null) continue;
      expect(label.split(" ").length, label).toBeLessThanOrEqual(5);
      expect(label, label).not.toMatch(/[.,;]$/);
    }
  });

  it("a reason that only says 'this waits for you' draws no mark", () => {
    // The default, a rule of yours that asks, a human gate: a pending
    // proposal already waits on the person.
    for (const code of [
      "WRITES_REQUIRE_PROPOSAL",
      "GOVERNANCE_RULE",
      "HUMAN_GATE",
    ]) {
      expect(governanceReasonMark(code), code).toBeNull();
    }
    // …while a reason about THIS change keeps its mark.
    expect(governanceReasonMark("DESTRUCTIVE_HARD_FLOOR")?.label).toBe(
      "Removes something"
    );
  });

  // Finding 6dada149: a decision captured as accepted is created final, it
  // closes nothing. Its mark says so; a real close keeps "Closes it".
  it("a row born final reads as starting final, not as closing", () => {
    expect(governanceReasonMark("BORN_FINAL")).toEqual({
      code: "BORN_FINAL",
      label: "Starts as final",
      sentence: GOVERNANCE_POLICY_SENTENCES.BORN_FINAL,
    });
    expect(GOVERNANCE_POLICY_SENTENCES.BORN_FINAL).not.toMatch(/close/i);
    expect(governanceReasonMark("LIFECYCLE_TERMINAL")?.label).toBe("Closes it");
  });

  it("an agent taking a finished thing back reads as reopening it", () => {
    expect(governanceReasonMark("REOPENS_FINISHED")).toEqual({
      code: "REOPENS_FINISHED",
      label: "Reopens it",
      sentence: GOVERNANCE_POLICY_SENTENCES.REOPENS_FINISHED,
    });
  });

  it("absent, unknown and inherited names draw no mark", () => {
    expect(governanceReasonMark(null)).toBeNull();
    expect(governanceReasonMark("")).toBeNull();
    expect(governanceReasonMark("NOT_A_CODE")).toBeNull();
    expect(governanceReasonMark("toString")).toBeNull();
  });

  it("a share that waits is not called a pod setting, in both languages", () => {
    expect(
      governanceReasonMark("ADMIN", { targetType: "share", locale: "en" })
    ).toEqual({
      code: "ADMIN",
      label: "Sends it outside",
      sentence: "This sends something outside, so it waits for you.",
    });
    expect(
      governanceReasonMark("ADMIN", { targetType: "share", locale: "fr" })
        ?.sentence
    ).toBe(
      "Ceci envoie quelque chose à l’extérieur : votre accord est nécessaire."
    );
    // Anything else an admin decides, and a share asked for another reason.
    expect(governanceReasonMark("ADMIN", { targetType: "rule" })).toEqual(
      governanceReasonMark("ADMIN")
    );
    expect(
      governanceReasonMark("UNTRUSTED_ORIGIN", { targetType: "share" })
    ).toEqual(governanceReasonMark("UNTRUSTED_ORIGIN"));
  });
});
