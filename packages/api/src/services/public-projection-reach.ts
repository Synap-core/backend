/**
 * Which records a workspace's PUBLIC projection reaches
 * (`settings.publicProjection`, default-deny): the config, the shared-role
 * branch of its keystone, and "is this record on a live public page". Kept
 * free of any route so the sync runner reads the same rule the page serves.
 */
import { z } from "@hono/zod-openapi";
import {
  entities,
  entityFacets,
  profiles,
  workspaces,
  and,
  or,
  eq,
  inArray,
  isNull,
  drizzleSql,
  WORKSPACE_MEMBERSHIP_ROLE_CATEGORY,
  db,
} from "@synap/database";

/**
 * Validated public-projection config. `enabled` MUST be the boolean `true` and at
 * least one role MUST be declared, else the workspace is treated as not opted in.
 */
const PublicProjectionConfigSchema = z.object({
  enabled: z.literal(true),
  roles: z.array(z.string().min(1)).min(1),
  fields: z.array(z.string().min(1)).default([]),
});

export type PublicProjectionConfig = z.infer<
  typeof PublicProjectionConfigSchema
>;

/**
 * Read + validate `settings.publicProjection`. Returns the config ONLY when the
 * workspace has explicitly opted in (`enabled === true` and ≥1 role). Any other
 * shape — absent, `enabled: false`, empty roles, malformed — returns `null`,
 * which the handler maps to 404. Default-deny.
 */
export function parsePublicProjectionConfig(
  settings: unknown
): PublicProjectionConfig | null {
  if (!settings || typeof settings !== "object") return null;
  const raw = (settings as Record<string, unknown>).publicProjection;
  const parsed = PublicProjectionConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * The SHARED-role branch of the keystone (FX-B1). A shared/system role's facet
 * is stored pod-wide (NULL — the W2b role principle), so "a facet planted in
 * THIS workspace" can no longer be read off the facet. The record still
 * qualifies ONLY when BOTH hold:
 *   - the role is available in this workspace (system, owned by it, or shared
 *     to it via `space_access`) and is not a per-workspace
 *     membership role (those keep their lens and match the branch above);
 *   - the ENTITY itself is stamped in this workspace.
 * A pod-wide entity wearing a pod-wide shared-role facet is NOT published: no
 * stored fact says this workspace published it, and the keystone exists to
 * keep the pod's private CRM (pod-wide persons/companies) off a public page.
 */
export function sharedRoleFacetPublishedBy(workspaceId: string) {
  return and(
    isNull(entityFacets.workspaceId),
    eq(entities.workspaceId, workspaceId),
    drizzleSql`${profiles.scope} IN ('shared', 'system')`,
    drizzleSql`${profiles.roleCategory} IS DISTINCT FROM ${WORKSPACE_MEMBERSHIP_ROLE_CATEGORY}`,
    drizzleSql`(${profiles.scope} = 'system'
      OR ${profiles.workspaceId} = ${workspaceId}
      OR EXISTS (SELECT 1 FROM space_access sa
                 WHERE sa.object_type = 'profile'
                   AND sa.object_id = ${profiles.id}
                   AND sa.workspace_id = ${workspaceId}))`
  );
}

/**
 * Of `ids`, the records on a live public page: a live facet of an allowed
 * role in a space that opted in, by the same two predicates the page's own
 * query uses. A failed read throws.
 */
export async function publiclyProjectedAmong(
  executor: Pick<typeof db, "select">,
  ids: readonly string[]
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const spaces = await executor
    .select({ id: workspaces.id, settings: workspaces.settings })
    .from(workspaces)
    .where(
      drizzleSql`${workspaces.settings} -> 'publicProjection' ->> 'enabled' = 'true'`
    );
  const reach = spaces.flatMap((w) => {
    const config = parsePublicProjectionConfig(w.settings);
    return config ? [{ id: w.id, roles: config.roles }] : [];
  });
  if (reach.length === 0) return new Set();
  const rows = await executor
    .select({ id: entities.id })
    .from(entityFacets)
    .innerJoin(profiles, eq(entityFacets.profileId, profiles.id))
    .innerJoin(entities, eq(entityFacets.entityId, entities.id))
    .where(
      and(
        inArray(entities.id, [...ids]),
        isNull(entityFacets.deletedAt),
        isNull(entities.deletedAt),
        or(
          ...reach.map((r) =>
            and(
              or(
                eq(entityFacets.workspaceId, r.id),
                sharedRoleFacetPublishedBy(r.id)
              ),
              inArray(profiles.slug, r.roles)
            )
          )
        )
      )
    );
  return new Set(rows.map((r) => r.id));
}
