/**
 * The Download section's state (Share popover): ONE PDF item that goes to
 * the pod when the pod makes PDFs and the person may keep the file, and to
 * the print view otherwise, saying why; an item is never off without its
 * reason; a document that is not text (a web page, a file) offers none of
 * the three. A failed read is never shown as "the pod does not make PDFs".
 */
import { describe, expect, it } from "vitest";
import { en, fr } from "./copy";
import {
  copyFileName,
  downloadState,
  pdfExportReceipt,
  printHref,
  type DownloadItemKey,
  type ExportDocumentRead,
  type PdfEngineRead,
  type PdfKeepRead,
} from "./export-model";

const TEXT: ExportDocumentRead = {
  state: "read",
  type: "markdown",
  mimeType: "text/markdown",
};
const stateOf = (
  document: ExportDocumentRead,
  engine: PdfEngineRead,
  running = false,
  keep?: PdfKeepRead
) => downloadState({ document, engine, running, keep });
const item = (
  key: DownloadItemKey,
  document: ExportDocumentRead,
  engine: PdfEngineRead,
  running = false,
  keep?: PdfKeepRead
) => stateOf(document, engine, running, keep).items.find((i) => i.key === key)!;

describe("the Download section offers PDF, Markdown and Print, in that order", () => {
  it("one PDF item, never two", () => {
    expect(stateOf(TEXT, "ok").items.map((i) => i.key)).toEqual([
      "pdf",
      "markdown",
      "print",
    ]);
    expect(en["download.pdf"]).toBe("PDF");
    expect(en["download.markdown"]).toBe("Markdown (.md)");
    expect(en["download.print"]).toBe("Print");
    expect(fr["download.print"]).toBe("Imprimer");
  });
});

describe("PDF: the pod when it can, the browser otherwise, saying why", () => {
  it("the pod makes PDFs and the person may keep it: the pod, saying what it makes", () => {
    const s = stateOf(TEXT, "ok", false, "ok");
    expect(s.pdfRoute).toBe("pod");
    expect(s.items[0]).toMatchObject({
      disabled: false,
      description: "download.pdf.pod",
    });
  });

  it("engine OFF, DOWN, or the check failed: the print view, each with its OWN reason", () => {
    const cases: [PdfEngineRead, string][] = [
      ["off", "download.pdf.off"],
      ["down", "download.pdf.down"],
      ["unread", "download.pdf.unchecked"],
    ];
    for (const [engine, reason] of cases) {
      const s = stateOf(TEXT, engine);
      expect(s.pdfRoute, engine).toBe("print");
      expect(s.items[0], engine).toMatchObject({
        disabled: false,
        description: reason,
      });
    }
    expect(en["download.pdf.off"]).toMatch(/doesn’t make PDFs.*your browser/);
  });

  it("a person who only READS the document's space: the print view WITH that reason, whatever the engine says", () => {
    for (const engine of ["ok", "off"] as const) {
      const s = stateOf(TEXT, engine, false, "read_only");
      expect(s.pdfRoute).toBe("print");
      expect(s.items[0]).toMatchObject({
        disabled: false,
        description: "download.pdf.readOnly",
      });
    }
    expect(en["download.pdf.readOnly"]).toMatch(
      /read this document.*can’t add to the space.*your browser/
    );
  });

  it("the keep read failed: the print view with its own words (a failed read is not a no); the engine's reason comes first", () => {
    const s = stateOf(TEXT, "ok", false, "unread");
    expect(s.pdfRoute).toBe("print");
    expect(s.items[0]).toMatchObject({
      description: "download.pdf.keepUnchecked",
      disabled: false,
    });
    expect(stateOf(TEXT, "off", false, "unread").items[0]!.description).toBe(
      "download.pdf.off"
    );
  });

  it("not yet asked: off, saying it is checking (a press must not pick the way before the answer)", () => {
    expect(item("pdf", TEXT, "checking")).toMatchObject({
      disabled: true,
      description: "download.pdf.checking",
    });
  });

  it("while one runs: off, saying it is making the PDF", () => {
    expect(item("pdf", TEXT, "ok", true)).toMatchObject({
      disabled: true,
      description: "download.pdf.running",
    });
  });

  it("every item carries words in both locales, and none says 'engine' (no jargon in the popover)", () => {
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
    let seen = 0;
    for (const d of docs) {
      for (const e of engines) {
        for (const keep of ["ok", "read_only", "unread", undefined] as const) {
          for (const running of [false, true]) {
            for (const i of stateOf(d, e, running, keep).items) {
              seen++;
              for (const words of [en[i.description], fr[i.description]]) {
                expect(words).toBeTruthy();
                expect(words).not.toMatch(/engine|moteur|export/i);
              }
            }
          }
        }
      }
    }
    expect(seen).toBe(5 * 5 * 4 * 2 * 3);
  });
});

describe("Markdown and Print need nothing on the pod", () => {
  it("are offered for a text document whatever the engine says", () => {
    for (const e of ["off", "down", "unread", "checking"] as const) {
      expect(item("print", TEXT, e).disabled).toBe(false);
      expect(item("markdown", TEXT, e)).toMatchObject({
        disabled: false,
        description: "download.markdown.desc",
      });
    }
    expect(printHref("d 1")).toBe("/open/document/d%201?print=1");
  });

  it("a web page: all three off, each saying a web page can't be copied from here", () => {
    const page: ExportDocumentRead = { state: "read", type: "html" };
    for (const key of ["pdf", "markdown", "print"] as const) {
      expect(item(key, page, "ok")).toMatchObject({
        disabled: true,
        description: "export.page",
      });
    }
  });

  it("a stored file left in storage, or a binary type: not text, all three off", () => {
    for (const key of ["pdf", "markdown", "print"] as const) {
      expect(
        item(key, { state: "read", type: "text", omitted: true }, "ok")
      ).toMatchObject({ disabled: true, description: "export.notText" });
      expect(item(key, { state: "read", type: "pdf" }, "ok").disabled).toBe(
        true
      );
      expect(
        item(
          key,
          { state: "read", type: "markdown", mimeType: "image/png" },
          "ok"
        ).disabled
      ).toBe(true);
    }
  });

  it("a failed document read says so: never 'not text', never offered", () => {
    for (const key of ["pdf", "markdown", "print"] as const) {
      expect(item(key, { state: "failed" }, "ok")).toMatchObject({
        disabled: true,
        description: "export.unread",
      });
    }
  });
});

describe("a downloaded copy's file name", () => {
  it("is the title with the extension", () => {
    expect(copyFileName("Quarterly plan", "md", "Untitled document")).toBe(
      "Quarterly plan.md"
    );
    expect(copyFileName("Plan d’été", "md", "x")).toBe("Plan d’été.md");
  });

  it("drops what a file system refuses: separators, reserved characters, control characters", () => {
    expect(copyFileName('a/b\\c:d*e?f"g<h>i|j', "md", "x")).toBe(
      "a b c d e f g h i j.md"
    );
    expect(copyFileName("line\nbreak\ttab", "md", "x")).toBe(
      "line break tab.md"
    );
    expect(copyFileName("../../etc/passwd", "md", "x")).toBe("etc passwd.md");
  });

  it("no hidden file, no trailing dot or space, at most 100 characters", () => {
    expect(copyFileName(".env", "md", "x")).toBe("env.md");
    expect(copyFileName("Notes. ", "md", "x")).toBe("Notes.md");
    const long = copyFileName("a".repeat(300), "md", "x");
    expect(long).toBe(`${"a".repeat(100)}.md`);
  });

  it("never a name Windows reserves; nothing left: the fallback", () => {
    expect(copyFileName("CON", "md", "x")).toBe("CON (1).md");
    expect(copyFileName("  ///  ", "md", "Untitled document")).toBe(
      "Untitled document.md"
    );
    expect(copyFileName(null, "md", "Document sans titre")).toBe(
      "Document sans titre.md"
    );
    expect(copyFileName("", "md", "")).toBe("document.md");
  });
});

describe("the answer of the pod's PDF", () => {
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
