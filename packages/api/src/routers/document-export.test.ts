/**
 * `documents.exportPdf`'s answer, narrowed from the capability door's outcome
 * (`documentPdfAnswer`): a refusal's code is READ from its field
 * (`reasonCode`, the verb's `VerbRefusal.code`), never parsed out of the
 * sentence, and only one of the PDF verbs' codes (`refusal-codes.ts`) is
 * passed on, so the page's table of words per code stays complete.
 *
 * `documents.exportStatus` is driven with its two reads stubbed (their own
 * behaviour is the runner's: `pdf-placement.pglite.test.ts`): they are
 * independent, so a failed keep read says `unread` and never hides the
 * engine's answer. `../trpc.js` is stubbed so a procedure is its resolver.
 */
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  probe: vi.fn(),
  keep: vi.fn(),
}));

vi.mock("../trpc.js", () => {
  const procedure = {
    input: () => procedure,
    query: (fn: unknown) => fn,
    mutation: (fn: unknown) => fn,
  };
  return { protectedProcedure: procedure };
});
vi.mock("../services/pdf/run-pdf-verb.js", () => ({
  pdfOfDocumentEngine: h.probe,
  pdfOfDocumentKeep: h.keep,
}));

import {
  documentExportProcedures,
  documentPdfAnswer,
} from "./document-export.js";
import { VerbRefusal } from "../services/capabilities/verb-refusal.js";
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

describe("documents.exportStatus: two independent reads", () => {
  const status = documentExportProcedures.exportStatus as unknown as (opts: {
    ctx: { userId: string };
    input: { documentId: string };
  }) => Promise<unknown>;
  const DOC = "11111111-1111-4111-8111-111111111111";

  it("both read: the engine and the keep answer", async () => {
    h.probe.mockResolvedValueOnce("ok");
    h.keep.mockResolvedValueOnce("read_only");
    expect(
      await status({ ctx: { userId: "u1" }, input: { documentId: DOC } })
    ).toEqual({ pdfEngine: "ok", keep: "read_only" });
    expect(h.keep).toHaveBeenCalledWith("u1", DOC);
    expect(h.probe).toHaveBeenCalledWith("u1", DOC);
  });

  it("a failed keep read says unread and keeps the engine's answer", async () => {
    h.probe.mockResolvedValueOnce("ok");
    h.keep.mockRejectedValueOnce(new Error("db down"));
    expect(
      await status({ ctx: { userId: "u1" }, input: { documentId: DOC } })
    ).toEqual({ pdfEngine: "ok", keep: "unread" });
  });

  it("a document they cannot read is not found, never a fault", async () => {
    h.probe.mockRejectedValueOnce(
      new VerbRefusal("no", "permission", "DOCUMENT_NOT_READABLE")
    );
    h.keep.mockRejectedValueOnce(new Error("no"));
    await expect(
      status({ ctx: { userId: "u1" }, input: { documentId: DOC } })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
