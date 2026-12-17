/**
 * The production dependencies of `createNextOccurrence`: the kind's dated
 * fields (its declared temporal roles, nearest declaration up the profile
 * tree wins, as the time window reads them), the owner's zone, the item's
 * project filings, and the ONE create door (`materializeEntity`, then each
 * filing through `linkEntityToProject`).
 */

import { and, eq, sql } from "drizzle-orm";
import type { TemporalRole } from "../../utils/temporal-role.js";
import { relations } from "../../schema/relations.js";
import { personTimeZone } from "../../utils/person-time-zone.js";
import { materializeEntity } from "../../utils/materialize-entity.js";
import {
  BELONGS_TO_PROJECT,
  linkEntityToProject,
} from "../../utils/entity-project-membership.js";
import { ProfileResolutionService } from "../profile-resolution-service.js";
import type { EventRepository } from "../../repositories/event-repository.js";
import type {
  RepeatKindFields,
  RepeatNextDeps,
} from "./create-next-occurrence.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the drizzle db handle
type AnyDb = any;

function rowsOf(res: unknown): Array<Record<string, unknown>> {
  return Array.isArray(res)
    ? (res as Array<Record<string, unknown>>)
    : ((res as { rows?: Array<Record<string, unknown>> }).rows ?? []);
}

/** The kind's dated fields by role: the nearest declaration up the tree. */
export async function repeatKindFields(
  db: AnyDb,
  profileId: string | null,
  workspaceId: string | null
): Promise<RepeatKindFields> {
  if (!profileId) return {};
  const rows = rowsOf(
    await db.execute(sql`
      WITH RECURSIVE chain AS (
        SELECT id, parent_profile_id, 0 AS depth FROM profiles WHERE id = ${profileId}::uuid
        UNION ALL
        SELECT p.id, p.parent_profile_id, chain.depth + 1
          FROM profiles p JOIN chain ON p.id = chain.parent_profile_id
         WHERE chain.depth < 16
      )
      SELECT pp.temporal_role, pd.slug, chain.depth
        FROM chain
        JOIN profile_properties pp ON pp.profile_id = chain.id
        JOIN property_defs pd ON pd.id = pp.property_def_id
       WHERE pp.temporal_role IS NOT NULL AND pd.value_type = 'date'
       ORDER BY chain.depth`)
  );
  const fields: RepeatKindFields = {};
  for (const row of rows) {
    const role = String(row.temporal_role) as TemporalRole;
    if (fields[role] === undefined) fields[role] = String(row.slug);
  }
  const lifecycle = await new ProfileResolutionService(
    db
  ).getEffectiveLifecycle(profileId, workspaceId ?? undefined);
  fields.lifecycleSlug = lifecycle?.propertySlug ?? null;
  return fields;
}

export function defaultRepeatNextDeps(
  db: AnyDb,
  eventRepo: EventRepository
): RepeatNextDeps {
  return {
    db,
    kindFields: (profileId, workspaceId) =>
      repeatKindFields(db, profileId, workspaceId),
    timeZoneOf: (userId) => personTimeZone(db, userId),
    async projectsOf(entityId) {
      const rows = (await db
        .select({ projectId: relations.targetEntityId })
        .from(relations)
        .where(
          and(
            eq(relations.sourceEntityId, entityId),
            eq(relations.type, BELONGS_TO_PROJECT)
          )
        )) as Array<{ projectId: string | null }>;
      return [
        ...new Set(
          rows.map((r) => r.projectId).filter((id): id is string => !!id)
        ),
      ];
    },
    async create(input, tx) {
      const handle = tx ?? db;
      const { entity } = await materializeEntity(
        {
          ...(input.profileId ? { profileId: input.profileId } : {}),
          profileSlug: input.profileSlug,
          title: input.title,
          properties: input.properties,
          systemData: input.systemData,
          workspaceId: input.workspaceId,
          homeWorkspaceId: input.homeWorkspaceId,
          userId: input.userId,
        },
        {
          db: handle,
          eventRepo,
          provenance: {
            createdByKind: "system",
            createdByUserId: input.userId,
          },
        }
      );
      for (const projectId of input.projectIds) {
        await linkEntityToProject(handle, {
          entityId: entity.id,
          projectId,
          userId: input.userId,
          workspaceId: input.workspaceId,
        });
      }
      return { id: entity.id };
    },
  };
}
