/**
 * A source failure has exactly ONE remedy from a closed set (Sources wave
 * 9783abbc, defect 5). The remedy table is total over every failure class:
 * the build already stops on a class the `Record` leaves out; this proves the
 * VALUES (each is a known remedy) and the two rules the table cannot say.
 */
import { describe, expect, it } from "vitest";
import {
  FAILURE_ERROR_CLASSES,
  SOURCE_REMEDIES,
  isSourceRemedy,
  remedyOf,
  remedyWaits,
} from "./index.js";

describe("remedyOf", () => {
  it("is non-vacuous: it reads every class this build knows", () => {
    expect(FAILURE_ERROR_CLASSES.length).toBeGreaterThanOrEqual(15);
    expect(FAILURE_ERROR_CLASSES).toContain("rate_limited");
    expect(FAILURE_ERROR_CLASSES).toContain("provider_setup");
  });

  it.each(FAILURE_ERROR_CLASSES.map((c) => [c]))(
    "%s has one remedy from the closed set, with or without a door",
    (errorClass) => {
      for (const hasDoor of [true, false]) {
        const remedy = remedyOf(errorClass, { hasDoor });
        expect(SOURCE_REMEDIES).toContain(remedy);
        expect(isSourceRemedy(remedy)).toBe(true);
      }
    }
  );

  it("names the remedy a person can act on", () => {
    expect(remedyOf("auth", { hasDoor: false })).toBe("reconnect");
    expect(remedyOf("no_connection", { hasDoor: false })).toBe("reconnect");
    expect(remedyOf("provider_setup", { hasDoor: false })).toBe(
      "provider_setup"
    );
    expect(remedyOf("rate_limited", { hasDoor: false })).toBe("rate_limit");
    expect(remedyOf("transient", { hasDoor: false })).toBe("temporary");
    expect(remedyOf("space_choice", { hasDoor: false })).toBe("choose_space");
  });

  it("a conflict stays ours: only a space to choose has its own remedy", () => {
    expect(remedyOf("conflict", { hasDoor: false })).toBe("our_bug");
    expect(remedyOf("conflict", { hasDoor: true })).toBe("our_bug");
  });

  it("a permission refusal with no door to fix it is ours, never 'ask for a permission'", () => {
    expect(remedyOf("permission", { hasDoor: true })).toBe("permission");
    expect(remedyOf("permission", { hasDoor: false })).toBe("our_bug");
  });

  it("a failure nobody classified is ours (founder default 1)", () => {
    expect(remedyOf("unknown", { hasDoor: false })).toBe("our_bug");
    expect(remedyOf("provider", { hasDoor: false })).toBe("our_bug");
  });

  it("refuses a value that is not a remedy", () => {
    expect(isSourceRemedy("retry")).toBe(false);
    expect(isSourceRemedy(undefined)).toBe(false);
  });
});

describe("remedyWaits", () => {
  it("a wait the pod clears by itself is waiting; a remedy someone must act on is a failure", () => {
    expect(SOURCE_REMEDIES.filter(remedyWaits)).toEqual([
      "rate_limit",
      "temporary",
    ]);
    expect(remedyWaits("reconnect")).toBe(false);
    expect(remedyWaits("provider_setup")).toBe(false);
    expect(remedyWaits("permission")).toBe(false);
    expect(remedyWaits("choose_space")).toBe(false);
    expect(remedyWaits("our_bug")).toBe(false);
  });
});
