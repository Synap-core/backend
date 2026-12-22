/**
 * Which types a list opened inside ONE space shows first (founder, 22 Dec
 * 2026): the space's own and used ones; the rest is folded behind "All
 * types". PURE, and the one home of the fold: a list of types inside a space
 * calls this, it never decides by itself.
 *
 * Nothing is ever hidden for good: `shown` and `folded` together are always
 * every item given. A pod-wide list, above all one that grants access, does
 * not fold.
 */
import type { KindRelevance } from "@synap-core/types/profiles/space-relevance";

/**
 * Type id → how it matters to the space, as `profiles.list` answered it
 * there. `null` = listed but not told ("cannot tell", never "other").
 */
export type TypeRelevances = ReadonlyMap<string, KindRelevance | null>;

/** The space's answer, by type id. */
export function typeRelevances(
  rows: ReadonlyArray<{ id: string; relevance?: KindRelevance }>
): TypeRelevances {
  return new Map(rows.map((r) => [r.id, r.relevance ?? null] as const));
}

export interface FoldedTypes<T> {
  /** Drawn at once, in the order given. */
  shown: T[];
  /** Behind "All types", in the order given. Empty = there is no fold. */
  folded: T[];
}

/**
 * Splits `items` (already narrowed by the page's own filters and search).
 * Everything is shown, with no fold, when:
 *   - there is no space, or its answer is not known (`relevances` null);
 *   - a search is in progress: it searches all types;
 *   - the answer labels no type at all (a pod that could not read them);
 *   - no type here is the space's own or used: a fold over nothing would
 *     read as an empty list.
 * A type the space's answer does not list lives in another space: folded. The
 * selected type is shown whatever it is.
 */
export function foldTypes<T>(
  items: readonly T[],
  opts: {
    relevances: TypeRelevances | null;
    searching: boolean;
    idOf: (item: T) => string;
    selectedId?: string | null;
  }
): FoldedTypes<T> {
  const { relevances, searching, idOf, selectedId = null } = opts;
  const whole = { shown: [...items], folded: [] };
  if (!relevances) return { shown: [], folded: [...items] };
  if (searching) return whole;
  if (![...relevances.values()].some((r) => r !== null)) return { shown: [], folded: [...items] };

  const isFolded = (item: T): boolean => {
    const relevance = relevances.get(idOf(item));
    return relevance === undefined || relevance === "other";
  };
  if (items.every(isFolded)) return whole;

  const shown: T[] = [];
  const folded: T[] = [];
  for (const item of items)
    (isFolded(item) && idOf(item) !== selectedId ? folded : shown).push(item);
  return { shown, folded };
}
