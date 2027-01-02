/**
 * The entity READ floors — moved verbatim out of `routers/entities/helpers.ts`
 * (which re-exports them) so a service (`services/lifecycle/*`) reads the same
 * floor without importing a router module.
 */
import { and, eq, exists, inArray, not, sql, type SQL } from "drizzle-orm";
import {
  db,
  getRequestGrant,
  unlistableEntityIds,
  type RelationFilterFloor,
} from "@synap/database";
import { entities } from "@synap/database/schema";
import { patternMatches } from "@synap/governance-policy/grants";
import { accessScopeWhere } from "../utils/project-scope.js";
import { entityReadFloorArgs } from "./entity-read-floor-args.js";
import { relationVisibleWhere } from "./relation-visibility.js";

// READ variant of the entity floor — the SAME resolver as `entityWriteVisibleWhere`
// (`routers/entities/helpers.ts`) PLUS the
// role-as-lens branch (a pod-wide entity is visible when it carries a facet in a
// workspace the caller is a member of). Used ONLY on READ paths (get/list/search/
// context); the mutation & dedup EXISTENCE gates keep `entityWriteVisibleWhere` (no
// facetLens) so that widening what a member can SEE never widens what they can
// TARGET for a write — write-targetability stays exactly as before.
export function entityReadVisibleWhere(userId: string) {
  return accessScopeWhere(entityReadFloorArgs(userId));
}

// The read floor UNDER a workspace/pod lens. Routed through the one door so the
// 3-state lens + `includePodWide` union AND the role-as-lens widening are all
// expressed by `accessScopeWhere` params (never a hand-rolled predicate):
//   lens undefined → user-wide floor (+ role-lens)
//   lens null      → pod-personal only (owner-gated; role-lens AND-ed out)
//   lens "<id>"    → that workspace + entities role-attached there
//                    (+ pod-wide globals when includePodWide)
export function entityLensWhere(
  userId: string,
  lens?: string | null,
  opts?: { includePodWide?: boolean }
) {
  return accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
    workspaceLens: lens,
    facetLens: true,
    includeGlobalsInLens: opts?.includePodWide ?? false,
  });
}

/** Does the calling key read links at all? No key: the person does. */
function readsLinks(): boolean {
  const grant = getRequestGrant();
  return (
    !grant ||
    grant.scopes.some(
      (scope) =>
        // Held to named objects, it names no link.
        !scope.entityIds &&
        scope.permissions.some((p) =>
          patternMatches(p, { subject: "relation", action: "read" })
        )
    )
  );
}

/**
 * What a link of a `relation` filter must meet to count, for this reader.
 *
 * The OTHER end: the same read floor, and the listing rule (a demo or probe
 * record never meets a real thing's clause), as the requirement link count
 * reads them (`requirement-sources.ts` `countLinks`). Asked of `entities`
 * itself, by the joined row's id, never of the alias the compiler joins: a
 * key's limit is found by table (`GRANT_READ_SPECS`), and the home-space share
 * reads `entities.home_workspace_id`, which under an alias is the LISTED
 * record's.
 *
 * The LINK: the rule of every door that reads one (`relationVisibleWhere`,
 * which adds a key's own limit); the compiler reads `relations` by its name. A
 * key that reads no link is refused: "has none" would be a wrong answer, and
 * "has one" something it may not know.
 */
export function relationFilterFloor(userId: string): RelationFilterFloor {
  return (other) => {
    if (!readsLinks())
      throw new Error(
        "This key may not read links between records, so it cannot list by them. Leave that filter out, or ask the pod's owner."
      );
    return and(
      exists(
        db
          .select({ one: sql`1` })
          .from(entities)
          .where(
            and(
              eq(entities.id, other.id),
              entityReadVisibleWhere(userId),
              not(inArray(entities.id, unlistableEntityIds()))
            )
          )
      ),
      relationVisibleWhere(userId)
    ) as SQL;
  };
}
