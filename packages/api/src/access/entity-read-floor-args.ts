/**
 * THE arguments of the entity READ floor (`entityReadVisibleWhere`): one
 * definition for its two builders, `entity-read-floor.ts` and the grant clause
 * of a pod-wide edge's ends (`grant-read.ts` `podWideLinkWhere`, review N3).
 *
 * Its own module, importing nothing but the schema, so `grant-read.ts` (which
 * `utils/project-scope.ts` imports) never imports `entity-read-floor.ts`: that
 * edge loaded the floor inside project-scope's import cycle and bound it to
 * the real `accessScopeWhere` before a test's mock of project-scope could
 * (relations.get-connections.test.ts went red on it).
 */
import { entities } from "@synap/database/schema";
import type { accessScopeWhere } from "../utils/project-scope.js";

export function entityReadFloorArgs(
  userId: string
): Parameters<typeof accessScopeWhere>[0] {
  return {
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
    facetLens: true,
  };
}
