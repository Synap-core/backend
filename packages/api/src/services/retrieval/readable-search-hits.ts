/**
 * THE READ FLOOR over raw search hits: the doors that hand index hits to a
 * person or an app pass them through here.
 *
 * The index holds what a row was when it was last indexed; the database holds
 * what the reader may read now. `readableIds` (access/door.ts) reads it through
 * the table's registered rule, for the whole principal. So each hit is read
 * once more, one query per kind of row on the page, relevance order kept.
 *
 * Narrow-only: it can never add a hit. The count follows: for a person, the
 * engine's `found` less what this page lost. For a key narrower than its person
 * the engine's numbers are not its own, on any page: `found` is what is left of
 * THIS page and `facetCounts` always go, as in `withinGrantSearchHits`.
 *
 * `agents` has no row rule to ask (the engine's own filter is the catalogue's):
 * those hits stay for a person and go for a key whose grant narrows anything.
 *
 * A failed read THROWS: hiding every hit on a failure would read as "no
 * results" (empty is not failed).
 */
import { getRequestGrant } from "@synap/database";
import { channels, documents, entities, views } from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";
import { readableIds, type Principal } from "../../access/door.js";
import { isFencedGrant } from "../../access/grant-door-fence.js";

export interface HitLike {
  id: string;
  collection: string;
  document?: unknown;
}

const TABLES = { entities, documents, views, channels } as const;
const TABLE_NAMES = Object.keys(TABLES) as Array<keyof typeof TABLES>;

/** The row a hit names. */
export function rowIdOf(hit: HitLike): string {
  const doc = hit.document as { id?: unknown } | null | undefined;
  return typeof doc?.id === "string" ? doc.id : hit.id;
}

/** Who asks in this request: the person, and the key they ask through. */
export function searchPrincipal(ctx: {
  userId?: string | null;
  agentUserId?: string | null;
  keyWorkspaceId?: string | null;
}): Principal {
  const userId = ctx.userId as string;
  return {
    userId,
    ...(ctx.agentUserId ? { agentUserId: ctx.agentUserId } : {}),
    grant: getRequestGrant() ?? null,
    ...(ctx.keyWorkspaceId
      ? { key: { userId, workspaceId: ctx.keyWorkspaceId } }
      : {}),
  };
}

export async function withinReadFloor<
  R extends { results: HitLike[]; found: number },
>(response: R, principal: Principal): Promise<R> {
  const readable = new Map<string, Set<string>>();
  await Promise.all(
    TABLE_NAMES.map(async (name) => {
      const ids = new Set(
        response.results
          .filter((r) => r.collection === name)
          .map(rowIdOf)
          // An id that is not a uuid names no row, and would fail the read.
          .filter((id) => isUuid(id))
      );
      readable.set(name, await readableIds(principal, TABLES[name], [...ids]));
    })
  );
  const fenced = isFencedGrant(principal.grant);
  const results = response.results.filter((r) => {
    const ids = readable.get(r.collection);
    return ids ? ids.has(rowIdOf(r)) : !fenced;
  });
  const lost = response.results.length - results.length;
  const narrowed = fenced || Boolean(principal.key?.workspaceId);
  if (lost === 0 && !narrowed) return response;
  const { facetCounts: _counts, ...rest } = response as R & {
    facetCounts?: unknown;
  };
  return {
    ...rest,
    results,
    found: narrowed ? results.length : Math.max(0, response.found - lost),
  } as unknown as R;
}
