/**
 * What keeps a page made here inert: every text escaped, every address read.
 * On its own so a slide editor can carry it without the markdown reader.
 */

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escape text for an element body or a quoted attribute. */
export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

/** An address a page may link to; `null` = keep the words, drop the link. */
export function safeHref(raw: string): string | null {
  // Controls and whitespace inside a scheme are ignored by browsers
  // ("java\nscript:"), so judge the address with them removed.
  const url = [...raw]
    .filter((c) => {
      const code = c.codePointAt(0)!;
      return code > 0x20 && (code < 0x7f || code > 0x9f);
    })
    .join("");
  if (url === "") return null;
  if (/^https?:\/\/[^/]/i.test(url)) return url;
  if (/^mailto:[^/]/i.test(url)) return url;
  if (url.startsWith("#")) return url;
  // A pod path ("/open/<id>"), never a protocol-relative "//host".
  if (url.startsWith("/") && !url.startsWith("//") && !url.includes("\\")) {
    return url;
  }
  return null;
}
