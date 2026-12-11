/**
 * The Export menu's state: an item is never off without its reason, the pod
 * item follows the engine, and a document that is not text (a web page, a
 * file) offers neither. A failed read is never shown as "the engine is off".
 */
import { describe, expect, it } from "vitest";
import { en, fr } from "./copy";
import {
  exportMenuState,
  pdfExportReceipt,
  printHref,
  type ExportDocumentRead,
  type PdfEngineRead,
} from "./export-model";

const TEXT: ExportDocumentRead = {
  state: "read",
  type: "markdown",
  mimeType: "text/markdown",
};
const item = (
  key: "pod" | "print",
  document: ExportDocumentRead,
  engine: PdfEngineRead,
  running = false
) =>
  exportMenuState({ document, engine, running }).items.find(
    (i) => i.key === key
  )!;

describe("PDF on the pod follows the engine, with its reason", () => {
  it("engine OFF: disabled, and it says the engine is off (pointing to Print)", () => {
    expect(item("pod", TEXT, "off")).toMatchObject({
      disabled: true,
      description: "export.pod.off",
    });
    expect(en["export.pod.off"]).toMatch(/off on this pod.*Print/);
  });

  it("engine OK: enabled, and it says what it makes", () => {
    expect(item("pod", TEXT, "ok")).toMatchObject({
      disabled: false,
      description: "export.pod.desc",
    });
  });

  it("down, not checked yet, or a failed check: each disabled with its OWN words", () => {
    expect(item("pod", TEXT, "down").description).toBe("export.pod.down");
    expect(item("pod", TEXT, "checking").description).toBe(
      "export.pod.checking"
    );
    expect(item("pod", TEXT, "unread").description).toBe(
      "export.pod.unchecked"
    );
    for (const e of ["down", "checking", "unread"] as const) {
      expect(item("pod", TEXT, e).disabled).toBe(true);
    }
  });

  it("a person who only READS the document's space: disabled WITH its reason, and Print stays offered", () => {
    const state = exportMenuState({
      document: TEXT,
      engine: "ok",
      running: false,
      keep: "read_only",
    });
    expect(state.items.find((i) => i.key === "pod")).toMatchObject({
      disabled: true,
      description: "export.pod.readOnly",
    });
    expect(state.items.find((i) => i.key === "print")).toMatchObject({
      disabled: false,
      description: "export.print.desc",
    });
    expect(en["export.pod.readOnly"]).toMatch(
      /read this document.*can’t add to the space.*Print/
    );
    // Kept: the engine decides as before.
    expect(
      exportMenuState({
        document: TEXT,
        engine: "ok",
        running: false,
        keep: "ok",
      }).items[0]!.disabled
    ).toBe(false);
  });

  it("the keep read failed: off WITH its own words (a failed read is not a no); the engine's reason comes first", () => {
    expect(
      exportMenuState({
        document: TEXT,
        engine: "ok",
        running: false,
        keep: "unread",
      }).items[0]
    ).toMatchObject({
      disabled: true,
      description: "export.pod.keepUnchecked",
    });
    expect(
      exportMenuState({
        document: TEXT,
        engine: "off",
        running: false,
        keep: "unread",
      }).items[0]!.description
    ).toBe("export.pod.off");
  });

  it("while one runs: disabled, and it says it is making the PDF", () => {
    expect(item("pod", TEXT, "ok", true)).toMatchObject({
      disabled: true,
      description: "export.pod.running",
    });
  });

  it("every disabled item carries a reason (no silent off), in both locales", () => {
    const docs: ExportDocumentRead[] = [
      TEXT,
      { state: "loading" },
      { state: "failed" },
      { state: "read", type: "html" },
      { state: "read", type: "pdf" },
    ];
    const engines: PdfEngineRead[] = [
      "off",
      "ok",
      "down",
      "checking",
      "unread",
    ];
    for (const d of docs) {
      for (const e of engines) {
        for (const keep of ["ok", "read_only", "unread", undefined] as const) {
          for (const i of exportMenuState({
            document: d,
            engine: e,
            running: false,
            keep,
          }).items) {
            expect(en[i.description]).toBeTruthy();
            expect(fr[i.description]).toBeTruthy();
          }
        }
      }
    }
  });
});

describe("Print or save as PDF needs no engine", () => {
  it("is enabled for a text document whatever the engine says", () => {
    for (const e of ["off", "down", "unread"] as const) {
      expect(item("print", TEXT, e).disabled).toBe(false);
    }
    expect(printHref("d 1")).toBe("/open/document/d%201?print=1");
  });

  it("a web page: both off, and it says a sandboxed frame cannot print", () => {
    const page: ExportDocumentRead = { state: "read", type: "html" };
    expect(item("print", page, "ok")).toMatchObject({
      disabled: true,
      description: "export.page",
    });
    expect(item("pod", page, "ok").description).toBe("export.page");
  });

  it("a stored file left in storage, or a binary type: not text", () => {
    expect(
      item("print", { state: "read", type: "text", omitted: true }, "ok")
        .description
    ).toBe("export.notText");
    expect(item("pod", { state: "read", type: "pdf" }, "ok").description).toBe(
      "export.notText"
    );
    expect(
      item(
        "pod",
        { state: "read", type: "markdown", mimeType: "image/png" },
        "ok"
      ).disabled
    ).toBe(true);
  });

  it("a failed document read says so: never 'not text', never enabled", () => {
    expect(item("print", { state: "failed" }, "ok")).toMatchObject({
      disabled: true,
      description: "export.unread",
    });
  });
});

describe("the answer of PDF on the pod", () => {
  it("made: a mark that opens the file; proposed: the review", () => {
    expect(
      pdfExportReceipt({ status: "created", fileEntityId: "f1", title: "Q" })
    ).toEqual({ kind: "ready", fileEntityId: "f1", title: "Q" });
    expect(
      pdfExportReceipt({
        status: "proposed",
        proposalId: "p1",
        reviewUrl: null,
      })
    ).toEqual({ kind: "sent", proposalId: "p1" });
  });

  it("a typed refusal gets its own words; no code gets the generic words, the detail kept", () => {
    expect(
      pdfExportReceipt({
        status: "failed",
        code: "PDF_ENGINE_OFF",
        detail: "The PDF engine is off on this pod.",
      })
    ).toEqual({
      kind: "failed",
      words: "export.failed.engineOff",
      detail: "The PDF engine is off on this pod.",
    });
    expect(
      pdfExportReceipt({ status: "failed", code: null, detail: "d" })
    ).toMatchObject({ words: "export.failed.other", detail: "d" });
  });

  it("a reader refused because the PDF would not be kept: their own words (read, not add, Print), no code in them", () => {
    const out = pdfExportReceipt({
      status: "failed",
      code: "PDF_RESULT_NOT_KEPT",
      detail: "You can read the space the result would be kept in.",
    });
    expect(out).toMatchObject({
      kind: "failed",
      words: "export.failed.notKept",
    });
    expect(en["export.failed.notKept"]).toMatch(
      /read this document.*can’t add to the space.*Print/
    );
    for (const words of [
      en["export.failed.notKept"],
      fr["export.failed.notKept"],
    ]) {
      expect(words).not.toMatch(/[A-Z]{3,}_[A-Z_]+/);
    }
  });
});
