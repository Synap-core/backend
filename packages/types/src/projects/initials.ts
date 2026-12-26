/**
 * A PLACE'S INITIALS: the plate's fallback when a project or a space has no
 * icon (`parseProjectIcon` → null), one rule for every surface.
 *
 * The first letters of the first two words that carry the name ("Sail &
 * harbour" → "SH", "Launch The Architech" → "LA"): signs and small words are
 * passed over. One word left: its first two letters. A name of small words
 * only keeps them; "P" for a name without a letter or a digit, so a plate is
 * never empty.
 *
 * Pure and dependency-free: the browser, relay and the CLI draw the same plate.
 */

/** English and French words that join a name, never carry it. */
const SMALL_WORDS: ReadonlySet<string> = new Set(
  "and the of for et de du des le la les pour".split(" ")
);

export function projectInitials(name: string | null | undefined): string {
  const words =
    (name ?? "")
      // French elision ("L'atelier" → "atelier"), then "Tom's" → "Toms".
      .replace(/(?<![\p{L}\p{N}])(?:l|d|qu)['’](?=\p{L})/giu, "")
      .replace(/['’]/g, "")
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const carrying = words.filter((w) => !SMALL_WORDS.has(w.toLowerCase()));
  const [first, second] = carrying.length > 0 ? carrying : words;
  const value = second
    ? [...first!][0]! + [...second][0]!
    : [...(first ?? "")].slice(0, 2).join("");
  return value.toUpperCase() || "P";
}
