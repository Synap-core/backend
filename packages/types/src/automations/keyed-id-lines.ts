/**
 * THE keyed-id line grammar: the record ids a text names on its `<Key>:`
 * lines. One grammar for every reader: the `move_named` automation step
 * (`@synap/jobs` `steps/move-named.ts`, e.g. a merged pull request body's
 * `Fixes-finding:` line, configured in a stored automation) and the control
 * plane's `Fixes-report:` (finding 5a32ead4: switch it to this).
 *
 * A line STARTS the line (list marks `-` `*`, quotes `>` and spaces allowed,
 * any case), then `<Key>:`, then ids separated by commas, semicolons or
 * spaces: a full uuid or a hex prefix of at least {@link KEYED_ID_MIN_PREFIX}
 * characters. Backticks, emphasis and closing punctuation around an id are
 * ignored; any other token is skipped. A line whose value starts with `none`
 * (`Fixes-finding: none (<reason>)`) names no id. Prose that merely mentions
 * an id, or a key mid-line, does not count.
 */

/** The shortest id prefix a keyed line may name. */
export const KEYED_ID_MIN_PREFIX = 6;

/** A key is a word: letters, digits, `-` and `_`, starting with a letter. */
const KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const ID_TOKEN_RE = /^[0-9a-f][0-9a-f-]*$/;

const LEAD_MARKS = new Set(["`", "*", "_", "("]);
const TRAIL_MARKS = new Set(["`", "*", "_", ")", "."]);

/**
 * The token without the backticks, emphasis and brackets around it: one pass
 * from each end. Not a regex: an unanchored `[...]+$` is retried from every
 * position, so one long token of marks took time in the square of its length
 * (security review 24 Dec, finding f37c7b95: 65k backticks in a merged PR
 * body held the jobs worker about 6.6 s).
 */
function stripMarks(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && LEAD_MARKS.has(raw[start] as string)) start++;
  while (end > start && TRAIL_MARKS.has(raw[end - 1] as string)) end--;
  return raw.slice(start, end);
}

/** Is `key` a key the grammar can read? */
export function isKeyedLineKey(key: unknown): key is string {
  return typeof key === "string" && KEY_RE.test(key);
}

/**
 * The ids `text` names on its `<key>:` lines, lowercased, deduplicated, in
 * order. An unreadable key names nothing (never a regex built from it).
 */
export function parseKeyedIdLines(
  text: string | null | undefined,
  key: string
): string[] {
  if (!text || !isKeyedLineKey(key)) return [];
  // The key passed KEY_RE: it holds no regex metacharacter but `-`, which is
  // literal outside a character class.
  const line = new RegExp(`^[ \\t>*-]*${key}:[ \\t]*(.*)$`, "gim");
  const ids = new Set<string>();
  for (const match of text.matchAll(line)) {
    // `none (<reason>)` says there is no id: its reason is prose, never an id
    // (a reason that is all hex, like "decade", would read as one).
    if (/^none\b/i.test((match[1] ?? "").replace(/^[*_`\s]+/, ""))) continue;
    for (const raw of (match[1] ?? "").split(/[\s,;]+/)) {
      const token = stripMarks(raw).toLowerCase();
      if (
        token.length >= KEYED_ID_MIN_PREFIX &&
        token.length <= 36 &&
        ID_TOKEN_RE.test(token)
      ) {
        ids.add(token);
      }
    }
  }
  return [...ids];
}

/** The two ends of the uuid range a hex prefix covers (an index-friendly read, never `::text`). */
export function uuidPrefixRange(
  prefix: string
): { low: string; high: string } | null {
  const hex = prefix.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{1,32}$/.test(hex)) return null;
  const fmt = (h: string) =>
    `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  return { low: fmt(hex.padEnd(32, "0")), high: fmt(hex.padEnd(32, "f")) };
}

/** Does `id` (a uuid) start with the hex `prefix`, hyphens ignored? */
export function idHasPrefix(id: string, prefix: string): boolean {
  return id
    .replace(/-/g, "")
    .toLowerCase()
    .startsWith(prefix.replace(/-/g, "").toLowerCase());
}
