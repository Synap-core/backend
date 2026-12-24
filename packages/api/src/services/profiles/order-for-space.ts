/**
 * THE order of a kind list read through ONE space: the space's own kinds, then
 * the ones it uses, then every other, by display name inside each group
 * (`kindRelevanceIn`, the one rule). Each row carries its `relevance` when it
 * can be told.
 *
 * Why: a pod-wide kind is listed in EVERY space (`kindVisibleWhere`) and the
 * read returns rows by id, so a space's own kinds could land on page 3 of a
 * paged list. ORDER only: it never adds or drops a row, so it says nothing
 * about which kinds the space may read or write.
 *
 * Call it BEFORE paging. Both listing doors (MCP `synap_list_profiles`, Hub
 * REST `GET /profiles`) come through here. Not `rankProfilesByUsage` (discover,
 * orient): that one reads the usage aggregate and orders by use.
 */
import {
  KIND_RELEVANCES,
  type KindRelevance,
} from "@synap-core/types/profiles/space-relevance";
import {
  withKindRelevance,
  type KindRelevanceReader,
} from "./space-relevance.js";

export async function orderProfilesForSpace<
  P extends { workspaceId?: unknown; displayName?: unknown; slug?: unknown },
>(
  reader: KindRelevanceReader,
  workspaceId: string,
  profiles: readonly P[]
): Promise<{
  profiles: Array<P & { relevance?: KindRelevance }>;
  relevanceError?: string;
  hiddenByExtensions?: number;
}> {
  const read = await withKindRelevance(reader, workspaceId, profiles);
  // The rule's answer decides, always. Only an UNTOLD row falls back: to its
  // home, which is on the row itself (so the space's own kinds still lead when
  // the facts could not be read), else with "other".
  const group = (p: P & { relevance?: KindRelevance }) =>
    KIND_RELEVANCES.indexOf(
      p.relevance ?? (p.workspaceId === workspaceId ? "own" : "other")
    );
  const name = (p: P) => String(p.displayName ?? p.slug ?? "");
  return {
    ...read,
    // `sort` is stable: equal names keep the read's own (id) order.
    profiles: [...read.profiles].sort(
      (a, b) => group(a) - group(b) || name(a).localeCompare(name(b))
    ),
  };
}
