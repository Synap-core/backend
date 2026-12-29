/**
 * The documents a Home may open on (founder, 29 Dec 2026: "if the home is
 * like an html file from the template or pod, then yes the system can draw
 * it"): an HTML page, which pod admin runs in its isolated frame with the
 * reads it declares, or a markdown document, which pod admin reads as it
 * reads any document. Nothing else (a PDF, a file, code) is a Home.
 *
 * ONE list, read by every door that sets a Home (the surface attach door, the
 * start-page door, the template install) and by the template validator.
 */

export const HOME_DOCUMENT_TYPES = ["html", "markdown"] as const;

export type HomeDocumentType = (typeof HOME_DOCUMENT_TYPES)[number];

export function isHomeDocumentType(type: unknown): type is HomeDocumentType {
  return (HOME_DOCUMENT_TYPES as readonly unknown[]).includes(type);
}

/** The plain sentence that refuses a document of `type` as a Home, or null. */
export function homeDocumentTypeProblem(
  type: string | null | undefined
): string | null {
  if (isHomeDocumentType(type)) return null;
  return `Only an HTML page or a markdown document can be a Home; this document is ${type ? `a "${type}" document` : "of no known type"}. Choose a page, a markdown document or a view.`;
}
