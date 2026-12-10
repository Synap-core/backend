/**
 * `documents.exportPdf`'s answer, narrowed from the capability door's outcome
 * (`documentPdfAnswer`): a refusal's code is READ from its field
 * (`reasonCode`, the verb's `VerbRefusal.code`), never parsed out of the
 * sentence, and only one of the PDF verbs' codes (`refusal-codes.ts`) is
 * passed on, so the page's table of words per code stays complete.
 *
 * The procedures themselves are not driven here (their reads are the
 * runner's: `pdf-placement.pglite.test.ts`); `../trpc.js` is stubbed only so
 * the module loads without a server.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../trpc.js", () => {
  const procedure = {
    input: () => procedure,
    query: (fn: unknown) => fn,
    mutation: (fn: unknown) => fn,
  };
  return { protectedProcedure: procedure };
});

import { documentPdfAnswer } from "./document-export.js";
import { PDF_REFUSAL_CODES } from "../services/pdf/refusal-codes.js";

describe("documentPdfAnswer: a refusal's code is a field", () => {
  it("a verb refusal: the code from reasonCode, the sentence whole as the detail", () => {
    expect(
      documentPdfAnswer({
        kind: "error",
        message:
          "You can read the space the result would be kept in, but not add to it.",
        reasonCode: "PDF_RESULT_NOT_KEPT",
      })
    ).toEqual({
      status: "failed",
      code: PDF_REFUSAL_CODES.resultNotKept,
      detail:
        "You can read the space the result would be kept in, but not add to it.",
    });
  });

  it("a code written in the sentence is NOT read back: no field, no code", () => {
    expect(
      documentPdfAnswer({
        kind: "error",
        message: "The PDF engine is off on this pod. [PDF_ENGINE_OFF]",
      })
    ).toMatchObject({ status: "failed", code: null });
  });

  it("a code that is not one of the PDF verbs' is not passed on", () => {
    expect(
      documentPdfAnswer({
        kind: "deny",
        reason: "Never run by this agent",
        reasonCode: "DENIED_BY_RULE",
      })
    ).toEqual({
      status: "failed",
      code: null,
      detail: "Never run by this agent",
    });
  });

  it("a deny carrying a PDF code keeps it", () => {
    expect(
      documentPdfAnswer({
        kind: "deny",
        reason: "x",
        reasonCode: "PDF_ENGINE_DOWN",
      })
    ).toMatchObject({ code: "PDF_ENGINE_DOWN" });
  });
});
