/**
 * The email's files off Mailgun's parsed multipart form: the `attachment-<n>`
 * FILE parts (n from 1) beside `attachment-count`
 * (https://documentation.mailgun.com/docs/mailgun/user-manual/receive-forward-store/receive-http).
 * PURE (no I/O, no heavy imports): the route reads them here, the holder
 * (`hold-mailgun-attachments.ts`) hands them to the one door for outside media.
 */

/** The recorder's own cap on an inbound message's attachments. */
export const MAILGUN_MAX_ATTACHMENTS = 8;

/** A file part of the parsed form (a `File` off Hono's `parseBody`). */
export interface MailgunFilePart {
  name: string;
  type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface CollectedMailgunAttachments {
  /** In `attachment-<n>` order, at most MAILGUN_MAX_ATTACHMENTS. */
  files: MailgunFilePart[];
  /** File parts past the cap: refused, counted, never silent. */
  overCap: number;
}

const FIELD = /^attachment-(\d+)$/;

/** The `attachment-<n>` FILE parts of a parsed Mailgun form (strings are not files). */
export function collectMailgunAttachments(
  form: Record<string, unknown>
): CollectedMailgunAttachments {
  const parts: Array<{ n: number; file: MailgunFilePart }> = [];
  for (const [key, value] of Object.entries(form)) {
    const m = FIELD.exec(key);
    if (!m || typeof value === "string" || value == null) continue;
    if (typeof (value as MailgunFilePart).arrayBuffer !== "function") continue;
    parts.push({ n: Number(m[1]), file: value as MailgunFilePart });
  }
  parts.sort((a, b) => a.n - b.n);
  return {
    files: parts.slice(0, MAILGUN_MAX_ATTACHMENTS).map((p) => p.file),
    overCap: Math.max(0, parts.length - MAILGUN_MAX_ATTACHMENTS),
  };
}
