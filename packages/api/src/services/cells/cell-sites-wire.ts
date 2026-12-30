/**
 * What a client is told when a cell save needs a person's yes: the websites to
 * ask about (`cell-sites.ts` decides). Its own file, importing nothing, because
 * the tRPC error formatter reads it.
 */

/** What to ask the person (`error.data.cellSites`). */
export interface CellSitesAsk {
  /** Every site the cell would reach once saved. */
  sites: string[];
  /** Those of them it may not reach today. */
  added: string[];
  /** Sent back as `approvedContentSha256` with the yes. Null: this caller cannot say yes. */
  contentSha256: string | null;
}

/** The ask a thrown cause carries, or undefined. */
export function readCellSitesWire(cause: unknown): CellSitesAsk | undefined {
  const ask = (cause as { cellSites?: CellSitesAsk } | null | undefined)
    ?.cellSites;
  if (!ask || !Array.isArray(ask.sites) || !Array.isArray(ask.added)) {
    return undefined;
  }
  return {
    sites: ask.sites,
    added: ask.added,
    contentSha256: ask.contentSha256 ?? null,
  };
}
