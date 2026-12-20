/**
 * The ONE input's ENTER RULE and its routes, pure (maps wave, founder
 * 17 Dec 2026, decision proposal 3f134399: "the routes/Enter rule moves to
 * @synap-core/types under a tripwire"; research e000f951 §A.3 "The Enter
 * rule"). Every palette that follows the rule reads it from here: the palette
 * brain (`@synap-core/headless/palette-brain`), the command bar cell, pod
 * admin's fallback bar. No host writes its own
 * (`one-enter-rule.tripwire.test.ts` beside this file).
 *
 * What a typed line offers, in three routes:
 *   open  a DOOR: a row that opens what it names (a record, a found thing, a
 *         kind's page, a host page, an action's preview);
 *   ask   the ANSWER row: one cited answer from the recall door (`ask.answer`);
 *   act   a row that WRITES (a rule, a new thing, work on it).
 *
 * Enter, with the cursor where the person has not moved it:
 *   - opens a STRONG match: the whole typed text (at least
 *     `PALETTE_STRONG_MATCH_MIN_CHARS` characters) is the door's title, or
 *     starts it, or starts one of its words ("acme" → "Acme renewal",
 *     "contract" → "Signed contract"); the first such door, in the drawn order;
 *   - otherwise ASKS: the answer row takes the cursor ("what did acme say about
 *     pricing" opens nothing);
 *   - never writes: an act is never Enter's default (the palette's armed write
 *     row still asks a second Enter when the person moves to one).
 * A scope (`e:`, `cmd:`, `?`, `#`) is one kind of result and keeps its first
 * row; with nothing typed there is nothing to ask.
 */

/** Which rule a host's palette follows for Enter. */
export type PaletteEnterRule =
  /** Enter takes the top row (the desktop app's, and every host's before the maps wave). */
  | "first-row"
  /** Enter opens a strong match, otherwise asks (the one input's rule). */
  | "strong-match-or-ask";

/** The route a row belongs to. */
export type PaletteEnterRoute = "open" | "ask" | "act";

/** Shortest typed text that can strongly match a title (the find door's floor). */
export const PALETTE_STRONG_MATCH_MIN_CHARS = 2;

/** The palette sections whose rows are doors (`PaletteSection`). */
export const PALETTE_DOOR_SECTIONS: readonly string[] = [
  "context",
  "actions",
  "things",
];
/** The section of the answer row. */
export const PALETTE_ANSWER_SECTION = "answer";

/** One row as the rule sees it: its title and the section it is drawn in. */
export interface PaletteEnterRow {
  title: string;
  section: string;
}

/** The route of a row, by its section: a door, the answer, or an act (the make section). */
export function paletteRouteOf(
  row: Pick<PaletteEnterRow, "section">
): PaletteEnterRoute {
  if (row.section === PALETTE_ANSWER_SECTION) return "ask";
  return PALETTE_DOOR_SECTIONS.includes(row.section) ? "open" : "act";
}

function normalized(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Whether the typed text strongly matches a title: equal to it, at its start,
 * or at the start of one of its words (case and spacing ignored).
 */
export function isStrongMatch(typed: string, title: string): boolean {
  const q = normalized(typed);
  if (q.length < PALETTE_STRONG_MATCH_MIN_CHARS) return false;
  const t = normalized(title);
  let at = t.indexOf(q);
  while (at >= 0) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(t[at - 1]!)) return true;
    at = t.indexOf(q, at + 1);
  }
  return false;
}

/**
 * Where the cursor rests under the rule, as an index into the drawn rows:
 * the first door that strongly matches; else the answer row; else the top row
 * (no answer row: nothing to ask). Nothing typed: the top row.
 */
export function paletteEnterIndex(
  rows: readonly PaletteEnterRow[],
  typed: string
): number {
  if (!typed.trim()) return 0;
  const opensStrongly = (row: PaletteEnterRow) =>
    paletteRouteOf(row) === "open" && isStrongMatch(typed, row.title);
  const strong = rows.findIndex(opensStrongly);
  if (strong >= 0) return strong;
  const answer = rows.findIndex((row) => paletteRouteOf(row) === "ask");
  return answer >= 0 ? answer : 0;
}
