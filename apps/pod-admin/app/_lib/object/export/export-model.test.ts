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
    expect(en["download.pdf.off"]).toMatch(
      /aren’t made here.*opens a print view.*your browser can save it as a PDF/
    );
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
      /read this document.*can’t add to the space.*opens a print view/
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

  it("every item and line carries words in both locales, with no jargon (pod, engine, export)", () => {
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
    const JARGON = /\bpod\b|engine|moteur|export/i;
    let seen = 0;
    for (const d of docs) {
      for (const e of engines) {
        for (const keep of ["ok", "read_only", "unread", undefined] as const) {
          for (const running of [false, true]) {
            const state = stateOf(d, e, running, keep);
            const keys = [
              ...state.items.flatMap((i) => [i.label, i.description]),
              ...(state.unavailable ? [state.unavailable] : []),
            ];
            for (const key of keys) {
              seen++;
              for (const words of [en[key], fr[key]]) {
                expect(words, key).toBeTruthy();
                expect(words, key).not.toMatch(JARGON);
              }
            }
          }
        }
      }
    }
    // A text document: 3 items x (label + line); any other: 1 line.
    expect(seen).toBe(5 * 4 * 2 * (6 + 4 * 1));
    // Every word the popover and its toasts say, jargon-free in both.
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      if (!/^(share|download|export)\./.test(key)) continue;
      expect(en[key], key).not.toMatch(JARGON);
      expect(fr[key], key).not.toMatch(JARGON);
    }
  });
});

describe("a page made from a document: the pod's PDF, and nothing else", () => {
  const page = (engine: PdfEngineRead, keep?: PdfKeepRead) =>
    downloadState({
      document: { state: "read", type: "html" },
      madePage: true,
      engine,
      running: false,
      keep,
    });

  it("one item, made on the pod", () => {
    expect(page("ok", "ok")).toMatchObject({
      unavailable: null,
      pdfRoute: "pod",
      items: [{ key: "pdf", description: "download.page.pod" }],
    });
    expect(page("ok", "ok").items).toHaveLength(1);
  });

  it("when the pod cannot: no item and why, never a print view that cannot draw it", () => {
    const why = (engine: PdfEngineRead, keep?: PdfKeepRead) => {
      const s = page(engine, keep);
      expect(s.items).toEqual([]);
      return s.unavailable;
    };
    expect(why("off", "ok")).toBe("download.page.off");
    expect(why("down", "ok")).toBe("download.page.down");
    expect(why("ok", "unread")).toBe("download.page.down");
    expect(why("off", "read_only")).toBe("download.page.readOnly");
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

  it("a web page: no item at all (none can apply), one line saying why", () => {
    const s = stateOf({ state: "read", type: "html" }, "ok");
    expect(s.items).toEqual([]);
    expect(s.unavailable).toBe("export.page");
  });

  it("a stored file left in storage, or a binary type: no item, 'not text'", () => {
    for (const d of [
      { state: "read", type: "text", omitted: true },
      { state: "read", type: "pdf" },
      { state: "read", type: "markdown", mimeType: "image/png" },
    ] as ExportDocumentRead[]) {
      const s = stateOf(d, "ok");
      expect(s.items).toEqual([]);
      expect(s.unavailable).toBe("export.notText");
    }
  });

  it("while read, or a failed read: no item, its own line (never 'not text')", () => {
    expect(stateOf({ state: "loading" }, "ok")).toMatchObject({
      items: [],
      unavailable: "export.loading",
    });
    expect(stateOf({ state: "failed" }, "ok")).toMatchObject({
      items: [],
      unavailable: "export.unread",
    });
    expect(stateOf(TEXT, "ok").unavailable).toBeNull();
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
    // Cut by code points: an emoji is never cut in half.
    const emoji = copyFileName(`${"a".repeat(99)}😀😀`, "md", "x");
    expect(emoji).toBe(`${"a".repeat(99)}😀.md`);
  });

  it("never a name Windows reserves; nothing left: the fallback", () => {
    expect(copyFileName("CON", "md", "x")).toBe("CON (1).md");
    // The device is the stem: whatever follows the first dot.
    expect(copyFileName("con.notes", "md", "x")).toBe("con (1).notes.md");
    expect(copyFileName("LPT1.txt", "md", "x")).toBe("LPT1 (1).txt.md");
    expect(copyFileName("Console", "md", "x")).toBe("Console.md");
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
