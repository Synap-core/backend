/**
 * Document format words: one word per `documents.type`, the registry's noun
 * for html (one name), French for each, never the raw token.
 */
import { describe, expect, it } from "vitest";
import {
  DOCUMENT_FORMATS,
  isDocumentFormat,
  resolveDocumentFormatLabel,
  resolveObjectNoun,
} from "./index.js";

describe("document format words", () => {
  it("names each format in English", () => {
    expect(
      DOCUMENT_FORMATS.map((f) => resolveDocumentFormatLabel(f, "en"))
    ).toEqual([
      "Text",
      "Plain text",
      "Code",
      "HTML artifact",
      "PDF",
      "Word document",
    ]);
  });

  it("says html with the registry's noun, in both languages", () => {
    for (const locale of ["en", "fr"] as const) {
      expect(resolveDocumentFormatLabel("html", locale)).toBe(
        resolveObjectNoun("html", locale)
      );
    }
  });

  it("speaks French", () => {
    expect(resolveDocumentFormatLabel("markdown", "fr")).toBe("Texte");
    expect(resolveDocumentFormatLabel("docx", "fr")).toBe("Document Word");
  });

  it("never shows a raw token", () => {
    expect(resolveDocumentFormatLabel("exe", "en")).toBe("File");
    expect(resolveDocumentFormatLabel(null, "en")).toBe("File");
    expect(isDocumentFormat("exe")).toBe(false);
    expect(isDocumentFormat("pdf")).toBe(true);
  });
});
