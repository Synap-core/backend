/**
 * A TYPED YES OR NO in a room (founder, 28 Dec 2026): the room owner's reply
 * that is only a yes or a no answers the room's open confirm card, as a tap
 * on it would (`recordOwnerRoomReply`). A small fixed set, English and
 * French, case-insensitive, with nothing else in the message but
 * punctuation and spaces: "yes, but only for EU" is words, never a yes.
 */

const YES = new Set([
  "yes",
  "yep",
  "yeah",
  "y",
  "ok",
  "okay",
  "accept",
  "accepted",
  "oui",
  "ouais",
  "accepte",
  "accepté",
  "d'accord",
  "d’accord",
]);
const NO = new Set([
  "no",
  "nope",
  "n",
  "reject",
  "rejected",
  "non",
  "refuse",
  "refusé",
  "rejette",
  "rejeté",
]);

/** `true` (a yes), `false` (a no), else `null` (words). Pure. */
export function typedYesNo(text: string): boolean | null {
  const word = text
    .trim()
    .toLowerCase()
    // Two replaces, the trailing run started only at its first mark: one walk
    // per run, never one per mark (trailing-run-regex tripwire).
    .replace(/^[\s.!?,;:…"“”«»()-]+/u, "")
    .replace(/(?<![\s.!?,;:…"“”«»()-])[\s.!?,;:…"“”«»()-]+$/u, "");
  if (YES.has(word)) return true;
  if (NO.has(word)) return false;
  return null;
}
