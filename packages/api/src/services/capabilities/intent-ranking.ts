/**
 * How the intent registry is ranked against a person's words — ONE function,
 * so `findByIntent`'s intents arm and the tests that measure it rank the same
 * way. Pure: the rows come from `listIntentRows` (seed ∪ `capability_intents`).
 * It also holds the ONE test of whether a catalog row serves an intent.
 *
 * A row is ranked on its slug AND its own words: "remove my background" is
 * `edit_video` only through its synonym "remove background", and "transcribe
 * this video" reaches `transcribe_media` through its slug. Before, only the
 * slug ranked, so a synonym stored on a row was never read (audit 732371eb
 * §4, finding 9463e6b3).
 */
import { rankByTerms } from "../../utils/term-match.js";
import type { IntentRow } from "./intent-registry.js";

/** Words for an intent slug, so "send a message" reaches `send_message`. */
export function intentText(slug: string): string {
  return slug.replace(/_/g, " ");
}

/** The registry ranked against `query`, best first; zero-score rows dropped. */
export function rankIntentRows(query: string, rows: readonly IntentRow[]) {
  return rankByTerms(
    query,
    rows,
    (v) => ({
      primary: [v.slug, intentText(v.slug)],
      secondary: v.synonyms,
      tertiary: v.statement || null,
    }),
    { primary: "intent", secondary: "synonyms", tertiary: "statement" }
  );
}

/**
 * Does this catalog row serve the intent? FIRST by what it declares
 * (`provides`, the fact: media-transcribe provides `transcribe_media`), then,
 * for a row that declares nothing, by its words: catalog search is per word,
 * so "post" alone hits unrelated packages, and a row is kept only when its
 * slug, name, or description contains the raw slug or the full spaced phrase.
 * Fields are not joined. No survivor means `matches: []`, never the loose hits.
 */
export function marketplaceEntryServesIntent(
  entry: { slug: string; name: string; description: string | null },
  slug: string,
  declared: ReadonlySet<string>
): boolean {
  if (declared.has(slug)) return true;
  const needles = [...new Set([slug, intentText(slug)])]
    .map((needle) => needle.toLowerCase())
    .filter((needle) => needle.length > 0);
  if (needles.length === 0) return false;
  return [entry.slug, entry.name, entry.description ?? ""].some((field) => {
    const haystack = field.toLowerCase();
    return needles.some((needle) => haystack.includes(needle));
  });
}

/**
 * The catalog rows that serve `slug` (`marketplaceEntryServesIntent`), in
 * their given order except that a row which DECLARES the intent comes before
 * a word match (the fact outranks the words). ONE door for both readers:
 * `findByIntent`'s marketplace arm and `marketplace.list`'s `intent` filter.
 * `declaredOf` is the caller's reader of a row's `provides`
 * (`declaredProvides`), passed in so this stays pure.
 */
export function catalogRowsServingIntent<
  E extends { slug: string; name: string; description: string | null },
>(
  entries: readonly E[],
  slug: string,
  declaredOf: (entry: E) => readonly string[] | null
): E[] {
  return entries
    .map((entry) => ({ entry, declared: new Set(declaredOf(entry) ?? []) }))
    .filter(({ entry, declared }) =>
      marketplaceEntryServesIntent(entry, slug, declared)
    )
    .sort((a, b) => Number(b.declared.has(slug)) - Number(a.declared.has(slug)))
    .map(({ entry }) => entry);
}
