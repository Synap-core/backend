/**
 * A plain-text email as the bytes a mail service takes (RFC 5322 / 2047). The
 * ONE place that writes mail headers: a subject with accents is encoded, never
 * sent raw, and no value can add a header line of its own.
 */

/** Letters a header may carry as they are. */
const PLAIN = /^[\x20-\x7e]*$/;

/** One header line's worth: no line break or control character survives. */
const oneLine = (value: string): string =>
  // eslint-disable-next-line no-control-regex
  value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

/**
 * A header's text ("Relance : facture échue"). Plain ASCII stays as it is;
 * anything else becomes RFC 2047 encoded words, each at most 75 characters and
 * never cut inside a letter.
 */
export function encodeMailHeader(value: string): string {
  const text = oneLine(value);
  if (PLAIN.test(text) && !text.includes("=?")) return text;
  const words: string[] = [];
  let chunk = "";
  for (const letter of text) {
    // 45 bytes make 60 base64 characters, 72 with `=?UTF-8?B?` and `?=`.
    if (Buffer.byteLength(chunk + letter, "utf8") > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += letter;
  }
  if (chunk) words.push(chunk);
  return words
    .map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`)
    .join("\r\n ");
}

const ADDRESS =
  /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/;

/** Is this ONE plain address (no name, no list)? */
export const isMailAddress = (value: string): boolean => ADDRESS.test(value);

export interface PlainMail {
  to: string;
  subject: string;
  body: string;
  /** The message this answers (its `Message-ID`), for a reply. */
  inReplyTo?: string | null;
  references?: string | null;
}

/** The message, base64url encoded (what Gmail's `raw` takes). */
export function plainMailRaw(mail: PlainMail): string {
  if (!isMailAddress(mail.to)) {
    throw new Error("plainMailRaw: the recipient is not one plain address");
  }
  const lines = [
    `To: ${mail.to}`,
    `Subject: ${encodeMailHeader(mail.subject)}`,
    ...(mail.inReplyTo ? [`In-Reply-To: ${oneLine(mail.inReplyTo)}`] : []),
    ...(mail.references || mail.inReplyTo
      ? [`References: ${oneLine(mail.references ?? mail.inReplyTo!)}`]
      : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(mail.body.replace(/\r?\n/g, "\r\n"), "utf8")
      .toString("base64")
      .replace(/.{76}/g, "$&\r\n"),
  ];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}
