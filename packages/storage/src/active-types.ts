/**
 * THE stored types a browser can RUN, in two kinds, read by the serve path
 * (`servedContentTypeOverride`, utils.ts), by the api's tripwire
 * `active-mime-needs-attachment-disposition` and by the one door for outside
 * media (a connector's attachments refuse every one of them). Pure: no
 * provider, no AWS SDK, so `@synap/storage/active-types` is cheap to import.
 */

/**
 * Types a browser executes as a DOCUMENT when navigated to (stored XSS on the
 * pod origin unless every signed GET is `attachment`, decision D10).
 */
export const DOCUMENT_ACTIVE_MIME_TYPES: readonly string[] = [
  "text/html",
  "image/svg+xml",
  "application/xhtml+xml",
  "text/xml",
  "application/xml",
];

/**
 * Types a page RUNS or APPLIES when it includes them: every JavaScript MIME
 * type essence (WHATWG MIME Sniffing, "JavaScript MIME type") and CSS.
 * `attachment` does not help here: a `<script src>` / `<link rel=stylesheet>`
 * subresource ignores the disposition, and a blob served on the pod origin
 * passes a `script-src 'self'` policy. So a signed GET serves these as plain
 * text; with `nosniff` the browser then refuses to run or apply them (ticket
 * 15bc541d).
 */
export const SCRIPT_OR_STYLE_MIME_TYPES: readonly string[] = [
  "application/ecmascript",
  "application/javascript",
  "application/x-ecmascript",
  "application/x-javascript",
  "text/ecmascript",
  "text/javascript",
  "text/javascript1.0",
  "text/javascript1.1",
  "text/javascript1.2",
  "text/javascript1.3",
  "text/javascript1.4",
  "text/javascript1.5",
  "text/jscript",
  "text/livescript",
  "text/x-ecmascript",
  "text/x-javascript",
  "text/css",
];

/** The essence of a content type: no parameters, lower case. */
export function mimeEssence(contentType: string | null | undefined): string {
  return (contentType ?? "").split(";")[0]!.trim().toLowerCase();
}

/** Can a browser run this type, as a document or as a subresource? */
export function isActiveMimeType(
  contentType: string | null | undefined
): boolean {
  const essence = mimeEssence(contentType);
  return (
    DOCUMENT_ACTIVE_MIME_TYPES.includes(essence) ||
    SCRIPT_OR_STYLE_MIME_TYPES.includes(essence)
  );
}
