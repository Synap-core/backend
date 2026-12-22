/**
 * Which marketplace sources a caller may read the catalog of, and which of
 * them list right now. One rule for `marketplace.list` and every other read of
 * the catalog copy made on a person's behalf.
 */

import type { MarketSourceView } from "./market-sources.js";

export interface CatalogCaller {
  agentUserId?: string | null;
  session?: unknown;
  keyType?: string | null;
  isHubProtocol?: boolean;
}

/** A signed-in PERSON — not an agent, not an API key, not a Hub key. */
export function isPersonSession(ctx: CatalogCaller): boolean {
  return !(ctx.agentUserId || !ctx.session || ctx.keyType || ctx.isHubProtocol);
}

/**
 * Which sources a caller may read the catalog of: a person, every source; an
 * agent, an app or any key, only Synap's and the trusted sources that let
 * agents propose (the same rule as `market.search`).
 */
export function readableBy(
  ctx: CatalogCaller,
  view: MarketSourceView
): boolean {
  return (
    isPersonSession(ctx) || view.source.official || view.source.agentsMayPropose
  );
}

/**
 * A source that is off, awaiting a key re-approval or past its index's expiry
 * lists nothing; Synap's catalog stays listed through a signature freeze (only
 * its installs pause). Off is off.
 */
export function listsNow(view: MarketSourceView): boolean {
  return !view.gate.blocked || (view.source.official && view.source.enabled);
}
