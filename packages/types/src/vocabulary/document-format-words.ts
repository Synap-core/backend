/**
 * What a document's format (`documents.type`) is called: the ONE source of
 * the words a list, a chip or a row uses for it (pod admin › Data ›
 * Documents first). Before it, each page kept its own map.
 *
 * `html` keeps the registry's noun for a page made of HTML ("HTML artifact",
 * `OBJECT_NOUNS.html`, the surfaces rule's word): one name everywhere.
 *
 * Pure + dependency-free (the vocabulary contract).
 */

import type { Locale } from "../i18n/locale.js";
import { resolveObjectNoun } from "./index.js";
import { catalogLocaleOf, sentences } from "./translate.js";

/** The formats `documents.type` holds (the documents router's enum). */
export const DOCUMENT_FORMATS = [
  "markdown",
  "text",
  "code",
  "html",
  "pdf",
  "docx",
] as const;
export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number];

export function isDocumentFormat(value: unknown): value is DocumentFormat {
  return (
    typeof value === "string" &&
    (DOCUMENT_FORMATS as readonly string[]).includes(value)
  );
}

/**
 * A document's format in words: "Text", "Plain text", "Code", "HTML
 * artifact", "PDF", "Word document"; a format this door does not know reads
 * "File", never the raw token.
 */
export function resolveDocumentFormatLabel(
  type: string | null | undefined,
  locale?: Locale
): string {
  const loc = catalogLocaleOf(locale);
  if (type === "html") return resolveObjectNoun("html", loc);
  const t = sentences(loc);
  switch (type) {
    case "markdown":
      return t("vocabulary.documentFormat.markdown");
    case "text":
      return t("vocabulary.documentFormat.text");
    case "code":
      return t("vocabulary.documentFormat.code");
    case "pdf":
      return t("vocabulary.documentFormat.pdf");
    case "docx":
      return t("vocabulary.documentFormat.docx");
    default:
      return t("vocabulary.documentFormat.other");
  }
}
