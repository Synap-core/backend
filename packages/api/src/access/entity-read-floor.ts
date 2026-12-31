/**
 * The entity READ floors — moved verbatim out of `routers/entities/helpers.ts`
 * (which re-exports them) so a service (`services/lifecycle/*`) reads the same
 * floor without importing a router module.
 */
import { and, inArray, not, type SQL } from "drizzle-orm";
import { unlistableEntityIds, type RelationFilterFloor } from "@synap/database";
import { entities } from "@synap/database/schema";
import {
  accessScopeWhere,
  BELONGS_TO_PROJECT,
} from "../utils/project-scope.js";
import { entityReadFloorArgs } from "./entity-read-floor-args.js";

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

/**
 * What a `relation` filter's OTHER end must meet to count, for this reader:
 * the same read floor, on the aliased row the compiler joins, and the listing
 * rule (a demo or probe record never meets a real thing's clause), as the
 * requirement link count reads them (`requirement-sources.ts` `countLinks`).
 */
export function relationFilterFloor(userId: string): RelationFilterFloor {
  return (other) =>
    and(
      accessScopeWhere({
        ...entityReadFloorArgs(userId),
        workspaceIdColumn: other.workspaceId,
        entityIdColumn: other.id,
        ownerColumn: other.userId,
      }),
      not(inArray(other.id, unlistableEntityIds()))
    ) as SQL;
}

// The entity WRITE floor — what a caller may TARGET for a mutation. It is the
// floor above minus `visible_to`: sharing a record with a project grants READ,
// never write, to anyone who reaches it only through that share (a guest, or a
// project member). Narrowing the exposure branch to `belongs_to_project` also
// drops the guest-anchor branch entirely (guests only ever hold `visible_to`),
// and a project editor keeps writing the project's own filed entities.
export function entityWriteVisibleWhere(userId: string) {
  return accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
    exposureRelationTypes: [BELONGS_TO_PROJECT],
  });
}
