/**
 * How a session's worker run ENDED, in words (finding cfc61337, 0537): the
 * status row ("Ended: blocked") and, when the run gave its reason, the reason
 * beside it ("Ended: blocked (<reason>)"). English and French; the reason is
 * content, shown as the run wrote it.
 */
import { describe, it, expect } from "vitest";
import { resolveRunEndLabel } from "./index.js";

const WHY = "un environnement inscriptible est nécessaire";
const NBSP = "\u00a0";

describe("resolveRunEndLabel", () => {
  it("names the reason beside how the run ended, in English and French", () => {
    const blocked = { result: "blocked", reason: WHY } as const;
    expect(resolveRunEndLabel(blocked, "en")).toBe(`Ended: blocked (${WHY})`);
    expect(resolveRunEndLabel(blocked, "fr")).toBe(
      `Terminé${NBSP}: bloqué (${WHY})`
    );
    const failed = { result: "no_result", reason: "the tests failed" } as const;
    expect(resolveRunEndLabel(failed, "en")).toBe(
      "Ended: no result (the tests failed)"
    );
    const delivered = { result: "delivered", reason: "PR #9 is open" } as const;
    expect(resolveRunEndLabel(delivered, "fr")).toBe(
      `Terminé${NBSP}: livré (PR #9 is open)`
    );
  });

  it("without a reason (none, null, blank) it is the status row itself", () => {
    expect(resolveRunEndLabel({ result: "blocked" }, "en")).toBe(
      "Ended: blocked"
    );
    const none = { result: "blocked", reason: null } as const;
    expect(resolveRunEndLabel(none, "fr")).toBe(`Terminé${NBSP}: bloqué`);
    const blank = { result: "no_result", reason: "  " } as const;
    expect(resolveRunEndLabel(blank, "en")).toBe("Ended: no result");
  });

  it("a reason that looks like a message is shown as written, never parsed", () => {
    const odd = "needs {token} and it's 'quoted'";
    const end = { result: "blocked", reason: odd } as const;
    expect(resolveRunEndLabel(end, "en")).toBe(`Ended: blocked (${odd})`);
  });
});
