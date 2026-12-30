/**
 * Does a comment ASK THE PERSON something? (founder, 30 Dec 2026: "refusals
 * and one link".) An agent's plain comment that is really a question for the
 * person is buried: the person cannot answer it on a card. `postComment`
 * refuses it and names the fix (`kind: "question"`).
 *
 * High precision on purpose, a miss costs nothing and a false refusal blocks a
 * legitimate comment: the comment's LAST sentence must end with "?" AND address
 * the person ("you", "your", "should I", "want me to", and the French forms).
 * A rhetorical or descriptive question ("Why does this loop?") never matches.
 */

const CLOSERS = new Set([
  " ",
  "\t",
  "\n",
  "\r",
  '"',
  "'",
  ")",
  "]",
  "*",
  "_",
  "`",
  "”",
  "»",
]);

const ADDRESSES_PERSON = new RegExp(
  [
    String.raw`\b(you|your|yours|vous|votre|vos|tu|ton|tes|toi)\b`,
    String.raw`^(should|shall|can|could|may|do) i\b`,
    String.raw`\b(want|like) me to\b`,
    String.raw`\b(dois-je|puis-je|veux-tu|voulez-vous|je dois|je peux)\b`,
  ].join("|"),
  "i"
);

/** The question the comment ends on, or null when it is not one for the person. */
export function questionForThePerson(content: string): string | null {
  let end = content.length;
  while (end > 0 && CLOSERS.has(content[end - 1]!)) end -= 1;
  if (end === 0 || content[end - 1] !== "?") return null;
  const body = content.slice(0, end - 1);
  let start = 0;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    if (".!?\n".includes(body[i]!)) {
      start = i + 1;
      break;
    }
  }
  const sentence = body.slice(start).trim();
  if (sentence.length < 8) return null;
  return ADDRESSES_PERSON.test(sentence) ? `${sentence}?` : null;
}
