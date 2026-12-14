/**
 * The PDF verbs' refusal codes (PDF tools W1): the one list. Each refusal
 * carries one as `VerbRefusal.code`, which the capability door passes on as
 * the error result's `reasonCode`; `documents.exportPdf` narrows it to
 * {@link PdfRefusalCode}, the type pod admin infers from that door's answer
 * (so a page's table of words per code is complete or does not compile).
 *
 * No imports on purpose: the router reads it without loading the engine
 * client.
 */
export const PDF_REFUSAL_CODES = {
  engineOff: "PDF_ENGINE_OFF",
  engineDown: "PDF_ENGINE_DOWN",
  engineTimeout: "PDF_ENGINE_TIMEOUT",
  engineRefused: "PDF_ENGINE_REFUSED",
  badOutput: "PDF_ENGINE_BAD_OUTPUT",
  resultTooLarge: "RESULT_TOO_LARGE",
  fileNotFound: "FILE_NOT_FOUND",
  fileNotReadable: "FILE_NOT_READABLE",
  fileNoBytes: "FILE_NO_BYTES",
  fileTooLarge: "FILE_TOO_LARGE",
  storageUnreadable: "STORAGE_UNREADABLE",
  notAPdf: "NOT_A_PDF",
  unsupportedType: "UNSUPPORTED_TYPE",
  documentNotReadable: "DOCUMENT_NOT_READABLE",
  notATextDocument: "NOT_A_TEXT_DOCUMENT",
  resultNotKept: "PDF_RESULT_NOT_KEPT",
} as const;

export type PdfRefusalCode =
  (typeof PDF_REFUSAL_CODES)[keyof typeof PDF_REFUSAL_CODES];

const CODES: ReadonlySet<string> = new Set(Object.values(PDF_REFUSAL_CODES));

/** Is this one of the PDF verbs' refusal codes? */
export function isPdfRefusalCode(code: unknown): code is PdfRefusalCode {
  return typeof code === "string" && CODES.has(code);
}
