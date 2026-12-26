/**
 * `formValuesToContext` and `answerContextWithQuestion` answer exactly as the
 * client's own `clarification.ts` (synap-app, hooks layer). The pinned outputs
 * and `chipToContext` are in `capture-clarification-serialisers.test.ts`.
 *
 * A file of its own because CI checks synap-app out without its packages, so
 * `clarification.ts` does not load there: this file is on
 * `scripts/test-ratchet-baseline.txt`, which excuses a whole file, so no other
 * rule may live beside it.
 */
import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  answerContextWithQuestion,
  formValuesToContext,
} from "../capture-clarification.js";
import { FORMS, QUESTION_ROWS } from "./capture-clarification.rows.js";

const PIPELINE_SRC = resolve(
  __dirname,
  "../../../../../../../synap-app/packages/hooks/src/capture-pipeline"
);

describe("sameness with the client's clarification.ts", () => {
  // Skip ONLY when the synap-app repo is absent: a moved file with the repo
  // present must fail at the import below, not skip.
  const appBeside = existsSync(resolve(PIPELINE_SRC, "../../../.."));
  const clarification = resolve(PIPELINE_SRC, "clarification.ts");

  it.skipIf(!appBeside)(
    "formValuesToContext matches clarification.ts (L2)",
    async () => {
      const client = (await import(clarification)) as {
        formValuesToContext?: typeof formValuesToContext;
      };
      expect(typeof client.formValuesToContext).toBe("function");
      expect(FORMS.map((f) => client.formValuesToContext!(f))).toEqual(
        FORMS.map((f) => formValuesToContext(f))
      );
    }
  );

  it.skipIf(!appBeside)(
    "answerContextWithQuestion matches clarification.ts (L2, lane LB)",
    async () => {
      const client = (await import(clarification)) as {
        answerContextWithQuestion?: typeof answerContextWithQuestion;
      };
      expect(
        typeof client.answerContextWithQuestion,
        "L2 has not landed answerContextWithQuestion yet"
      ).toBe("function");
      expect(
        QUESTION_ROWS.map(([q, b]) => client.answerContextWithQuestion!(q, b))
      ).toEqual(QUESTION_ROWS.map(([q, b]) => answerContextWithQuestion(q, b)));
    }
  );
});
