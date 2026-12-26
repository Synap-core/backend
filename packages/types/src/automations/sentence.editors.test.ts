/**
 * SOURCE-SCAN tripwire: no editor may OFFER an operator the runtime cannot
 * evaluate.
 *
 * `contains`, `starts_with` and `changed_to` compile to `undefined`
 * (`conditionToFilterValue`), and `toBackendTrigger` folds with
 * `if (compiled !== undefined)` — so a row using one is dropped in silence and
 * the rule WIDENS, firing on exactly the events its author excluded.
 *
 * This cannot be caught server-side. `automations.create` accepts an
 * already-compiled `triggerConfig: z.record(z.string(), z.unknown())`, so the
 * operator does not exist by the time the pod is called. Only `skills.createRule`
 * sees a sentence and refuses by name (`services/rules/compile.ts`). The two
 * editors are therefore the ONLY guard for the automations door, which makes
 * their operator menus load-bearing.
 *
 * `UNEVALUABLE_CONDITION_OPERATORS` was exported for exactly this and had ZERO
 * frontend consumers — built and severed, this codebase's dominant defect. The
 * scan requires each editor to REFERENCE it rather than to re-list the safe
 * operators by hand, because a hand-kept subset is a second vocabulary that
 * drifts the moment the matcher learns a new operator.
 *
 * A file of its own because CI has no browser checkout: this file is on
 * `scripts/test-ratchet-baseline.txt`, which excuses a whole file, so no other
 * rule may live beside it.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

import { stripComments } from "../../../../scripts/strip-comments.mjs";

describe("no editor offers an unevaluable operator", () => {
  const REPO = path.resolve(__dirname, "../../../../..");
  // synap-app's second WHERE editor (features/automations-heroui WhereClause.tsx)
  // was deleted by the 2026-10 layer consolidation (the package had no
  // importers); its operator list is now only re-exported from
  // headless/automation-intent. Browser's RuleSentence is the editor left.
  const EDITORS = [
    "browser/electron/renderer/src/shared/rule-sentence/RuleSentence.tsx",
  ];

  it("finds the editors it claims to guard", () => {
    // A scan whose paths have moved passes by checking nothing. Two surfaces
    // render a WHERE row today; if a third appears, add it here.
    for (const rel of EDITORS) {
      expect(fs.existsSync(path.join(REPO, rel)), `missing: ${rel}`).toBe(true);
    }
  });

  for (const rel of EDITORS) {
    it(`${rel.split("/").pop()} derives its menu from the SSOT`, () => {
      const src = stripComments(
        fs.readFileSync(path.join(REPO, rel), "utf8"),
        "ts"
      );
      // A CALL or a member access, not a bare mention — an import line alone
      // has satisfied a scan in this repo twice.
      expect(
        /UNEVALUABLE_CONDITION_OPERATORS\s*[.[(]/.test(src),
        `${rel} must filter its operator menu through ` +
          "UNEVALUABLE_CONDITION_OPERATORS. Offering `contains` / `starts_with` " +
          "/ `changed_to` silently widens the rule the user just narrowed."
      ).toBe(true);
    });
  }
});
