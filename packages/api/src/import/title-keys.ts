/** How titles are compared by the import. Pure. */

/** Canonical title normalization — shared by within-batch dedup AND the
 *  graph-merge resolver so "same entity" means the same thing in both. */
export const normTitle = (s: unknown): string =>
  String(s ?? "")
    .normalize("NFC")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 120);

/**
 * The key that makes two drawn-out records of one kind ONE record: their
 * titles are variants of one another (finding 6dfcf36d, round 16 on S3:
 * "Fond d'investissement étatique", "Fonds d'investissement Etatique" and a
 * third spelling were three records). Accents, case, apostrophes and other
 * punctuation, and a plural s or x at the end of a word of four letters or
 * more, do not make another record. Used only to merge a run's drawn records
 * (here and across chunks, `SharedGraphResolver`), never for a note's own
 * title, an alias or a wikilink, which keep `normTitle`.
 */
export const variantTitleKey = (s: unknown): string => {
  const exact = normTitle(s);
  const folded = exact
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .map((w) => (w.length > 3 ? w.replace(/[sx]$/, "") : w))
    .join(" ");
  // A title of punctuation only folds to nothing: it keeps its own key.
  return folded || exact;
};
