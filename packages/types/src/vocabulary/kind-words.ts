/**
 * THE kind-word parser: which words of a search name a KIND of thing
 * ("people", "findings", "decision") or a TYPE of view ("whiteboards",
 * "kanban"), and which words are left to search by. Search plan f3ddf5ae,
 * phase 1: it replaces the copies of kind-word matching the palette's
 * doors grew (listed in the lane report; they are deleted in phase 4).
 *
 * Pure and dependency-free (the vocabulary contract): the client runs it on
 * every keystroke with no network ("whiteboards road" becomes a Whiteboards
 * chip plus "road"), and the pod runs the SAME function for the door's
 * filter (`palette.search`).
 *
 * The words of a kind come from the catalog it is given (slug, display name,
 * declared plural, declared synonyms: data, never a hard-coded list of
 * kinds). The words of a view type come from `VIEW_TYPE_KEYS`; a view-type
 * word that is also a common word ("list", "map", "graph", "flow", "grid")
 * counts only in its plural ("maps"), so "list of tasks" names no view.
 *
 * It matches whole words, singular or plural ("finding" / "findings"), and
 * phrases of up to three words ("action items"); never a substring ("prevent"
 * is not `event`). A word that names both a kind and a view type names the
 * kind.
 */

import {
  VIEW_TYPE_COMMON_WORDS,
  VIEW_TYPE_KEYS,
} from "../renderables/types.js";

/** A kind as the parser needs it: the words people use for it. */
export interface KindWordEntry {
  slug: string;
  displayName?: string | null;
  /** The display name's plural ("people" for Person). */
  plural?: string | null;
  /** Other words that mean it ("contact" for person). */
  synonyms?: readonly string[] | null;
}

export interface KindWordsParse {
  /** The kind slugs the words name, in the order they were typed. */
  kinds: string[];
  /** The view types the words name, in the order they were typed. */
  viewTypes: string[];
  /** The words left, original spelling and order; "" when nothing is left. */
  rest: string;
  /** Each word group that matched, and what it named. */
  matched: Array<
    { words: string; kind: string } | { words: string; viewType: string }
  >;
}

/** View-type words that are also common words: only their plural counts (the catalog declares them). */
const PLURAL_ONLY_VIEW_WORDS: ReadonlySet<string> = new Set<string>(
  VIEW_TYPE_COMMON_WORDS
);

/** The most words one kind word may span ("action items"). */
const MAX_PHRASE_WORDS = 3;

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Singular and plural readings of one word, itself first. */
function forms(word: string): string[] {
  const out = [word];
  if (word.endsWith("ies") && word.length > 4)
    out.push(`${word.slice(0, -3)}y`);
  if (word.endsWith("es") && word.length > 3) out.push(word.slice(0, -2));
  if (word.endsWith("s") && word.length > 2) out.push(word.slice(0, -1));
  return out;
}

/** word key → what it names, from the kind catalog (first kind wins a word). */
function kindWordTable(catalog: readonly KindWordEntry[]): Map<string, string> {
  const table = new Map<string, string>();
  const add = (phrase: string | null | undefined, slug: string) => {
    if (!phrase) return;
    const key = words(phrase).join(" ");
    if (key && !table.has(key)) table.set(key, slug);
  };
  for (const kind of catalog) {
    add(kind.slug.replace(/[-_]+/g, " "), kind.slug);
    add(kind.displayName, kind.slug);
    add(kind.plural, kind.slug);
    for (const synonym of kind.synonyms ?? []) add(synonym, kind.slug);
  }
  return table;
}

/** word key → view type, from `VIEW_TYPE_KEYS`; plural-only words flagged. */
function viewWordTable(): Map<
  string,
  { viewType: string; pluralOnly: boolean }
> {
  const table = new Map<string, { viewType: string; pluralOnly: boolean }>();
  for (const viewType of VIEW_TYPE_KEYS) {
    const key = viewType.replace(/_/g, " ");
    table.set(key, { viewType, pluralOnly: PLURAL_ONLY_VIEW_WORDS.has(key) });
  }
  // How people say two of them.
  table.set("mind map", { viewType: "mindmap", pluralOnly: false });
  table.set("zoom map", { viewType: "zoom_map", pluralOnly: false });
  return table;
}

const VIEW_WORDS = viewWordTable();

/**
 * Split `query` into the kinds and view types its words name and the words
 * left. `catalog` is the kinds the caller may name (the lens's profiles); an
 * empty catalog still finds view types.
 */
export function parseKindWords(
  query: string,
  catalog: readonly KindWordEntry[]
): KindWordsParse {
  const kindTable = kindWordTable(catalog);
  // Original words, with the lowercase key each is matched by.
  const tokens = query
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((original) => ({ original, key: original.toLowerCase() }));

  const kinds: string[] = [];
  const viewTypes: string[] = [];
  const matched: KindWordsParse["matched"] = [];
  const taken = new Set<number>();

  let i = 0;
  while (i < tokens.length) {
    let hit = false;
    for (
      let span = Math.min(MAX_PHRASE_WORDS, tokens.length - i);
      span >= 1;
      span--
    ) {
      const slice = tokens.slice(i, i + span);
      // A phrase matches as typed, or with its LAST word singular or plural.
      const head = slice.slice(0, -1).map((t) => t.key);
      const last = slice[slice.length - 1]!.key;
      const candidates = forms(last).map((f) => [...head, f].join(" "));

      const slug = candidates.map((c) => kindTable.get(c)).find(Boolean);
      const view = slug
        ? undefined
        : candidates
            .map((c, index) => ({
              entry: VIEW_WORDS.get(c),
              plural: index > 0,
            }))
            .find(
              (c) =>
                c.entry &&
                (!c.entry.pluralOnly || (c.plural && last.endsWith("s")))
            )?.entry;

      if (!slug && !view) continue;
      const spoken = slice.map((t) => t.original).join(" ");
      if (slug) {
        if (!kinds.includes(slug)) kinds.push(slug);
        matched.push({ words: spoken, kind: slug });
      } else if (view) {
        if (!viewTypes.includes(view.viewType)) viewTypes.push(view.viewType);
        matched.push({ words: spoken, viewType: view.viewType });
      }
      for (let k = i; k < i + span; k++) taken.add(k);
      i += span;
      hit = true;
      break;
    }
    if (!hit) i += 1;
  }

  return {
    kinds,
    viewTypes,
    rest: tokens
      .filter((_, index) => !taken.has(index))
      .map((t) => t.original)
      .join(" "),
    matched,
  };
}
