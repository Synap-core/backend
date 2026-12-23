import type { CatalogEntry } from "../../(admin)/marketplace/_lib/types";

/** A marketplace tile's identity in a step's "added" set: the catalog's own key. */
export const keyOf = (e: Pick<CatalogEntry, "source" | "kind" | "slug">) =>
  `${e.source}|${e.kind}|${e.slug}`;
