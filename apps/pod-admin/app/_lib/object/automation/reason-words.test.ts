/**
 * A failed run's reason in words (`reasonWords`): a run whose process failed
 * reads as that process's own error, never as "1 of 1 playbook run this run
 * started failed." (cd806df5, 19 Dec 2026).
 */
import { describe, expect, it } from "vitest";
import {
  childBudgetStopMessage,
  childFailureMessage,
} from "@synap-core/types/automations";
import { createT } from "@synap-core/types/i18n";
import { CATALOGS } from "./copy";
import { failureReason, reasonWords } from "./runs-model";

const t = createT("en", CATALOGS);
const words = (errorMessage: string | null) =>
  reasonWords(failureReason({ errorMessage }), t);

describe("reasonWords", () => {
  it("a process it started failed with an error: that error, said as the process's", () => {
    expect(words(childFailureMessage(1, 1, "No source answered"))).toBe(
      "The playbook it started failed: No source answered"
    );
  });

  it("a process that failed without an error says so, and where to look", () => {
    const text = words(childFailureMessage(1, 1, null));
    expect(text).toBe(
      "The playbook it started failed without saying why. Open the run to see what it did."
    );
    expect(text).not.toMatch(/playbook run this run started/);
  });

  it("several processes, a budget stop, and the run's own error", () => {
    expect(words(childFailureMessage(2, 3, "Boom"))).toBe(
      "2 of the 3 playbooks it started failed. The first: Boom"
    );
    expect(words(childBudgetStopMessage(1, 1, null))).toBe(
      "The playbook it started stopped at its budget before finishing."
    );
    expect(words("Webhook answered 500")).toBe("Webhook answered 500");
    expect(words(null)).toBeNull();
  });
});
