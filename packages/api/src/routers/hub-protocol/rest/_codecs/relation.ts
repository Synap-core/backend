/**
 * Relation Wire Codecs — typed edges between two entities.
 */

import { z } from "@hono/zod-openapi";
import { uuidQueryParam } from "./_openapi.js";
import { WireEntitySchema } from "./entity.js";

/**
 * One end of an edge, named: `{ id, title, kind }` when the caller may read
 * that entity by itself (the `GET /entities/{id}` floor, the key's grant
 * included), `{ id }` alone when it may not. `kind` present ⇔ readable.
 */
export const WireRelationEndSchema = z
  .object({
    id: z.string(),
    title: z
      .string()
      .nullable()
      .optional()
      .describe("Absent when the caller may not read this entity."),
    kind: z
      .string()
      .optional()
      .describe(
        "The entity's kind (profile slug). Absent when the caller may not read this entity."
      ),
  })
  .openapi("RelationEnd");

/** Wire shape of a relation row. */
export const WireRelationSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    workspaceId: z.string().nullable().optional(),
    sourceEntityId: z.string(),
    targetEntityId: z.string(),
    type: z.string(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    createdAt: z.union([z.string(), z.date()]).optional(),
    ends: z
      .object({
        source: WireRelationEndSchema.nullable(),
        target: WireRelationEndSchema.nullable(),
      })
      .optional()
      .describe(
        "With `includeEnds=true`: the edge's two ends, each named when the caller may read it (`null` for a cell end). Absent otherwise."
      ),
  })
  .openapi("Relation");

/** Wire shape of a config-graph link (`links` row) touching an entity. */
export const WireConfigLinkSchema = z
  .object({
    id: z.string(),
    workspaceId: z.string().nullable(),
    fromType: z.string(),
    fromId: z.string(),
    toType: z.string(),
    toId: z.string(),
    linkType: z.string(),
    metadata: z.record(z.string(), z.unknown()),
    createdBy: z.string().nullable(),
    createdAt: z.union([z.string(), z.date()]),
  })
  .openapi("ConfigLink");

/** A link let go (`EdgeView`, `@synap-core/types/connections`): kept, never live. */
export const WireReleasedLinkSchema = z
  .object({
    id: z.string(),
    type: z.string(),
    from: z.object({ kind: z.string(), id: z.string() }),
    to: z.object({ kind: z.string(), id: z.string() }),
    created: z.string(),
    outcome: z.string(),
    live: z.boolean(),
    settledAt: z.string().nullable(),
    releasedAt: z.string().nullable(),
    releasedBy: z.string().nullable(),
    reason: z.string().nullable(),
    replacedBy: z.string().nullable(),
  })
  .openapi("ReleasedLink");

/**
 * GET /relations answer. With `entityId` it is the entity's neighbours
 * (`relations.getRelated`): the related entities plus config links, not
 * relation rows. Without `entityId` it is `{ relations }`, a page of rows.
 */
export const ListRelationsResponseSchema = z
  .union([
    z.object({
      entities: z.array(WireEntitySchema),
      configLinks: z.array(WireConfigLinkSchema),
      /** `includeReleased=true` only: the links let go (`EdgeView`). */
      released: z.array(WireReleasedLinkSchema).optional(),
    }),
    z.object({ relations: z.array(WireRelationSchema) }),
  ])
  .openapi("ListRelationsResponse");

/** GET /relations query. */
export const ListRelationsQuerySchema = z
  .object({
    userId: z.string(),
    workspaceId: uuidQueryParam,
    entityId: z
      .string()
      .optional()
      .describe("Filter to relations involving this entity (either side)."),
    type: z.string().optional().describe("Filter by relation type."),
    sourceIds: z
      .string()
      .optional()
      .describe(
        "Comma-separated entity ids, at most 200: only the edges whose source is one of them (the links of a page of rows in one call). Not with `entityId`."
      ),
    targetIds: z
      .string()
      .optional()
      .describe(
        "Comma-separated entity ids, at most 200: only the edges whose target is one of them (their incoming links). With `sourceIds`, an edge matching either set: the same ids in both = every edge touching them. Not with `entityId`."
      ),
    includeEnds: z
      .enum(["true", "false"])
      .optional()
      .describe(
        "`true` = each edge row also carries `ends: { source, target }`, each `{ id, title, kind }` when you may read that entity and `{ id }` alone when you may not. One read per page. Default `false`. 400 with `entityId`."
      ),
    limit: z.string().optional().describe("Page size, 1-200 (default 100)."),
    offset: z
      .string()
      .optional()
      .describe(
        "Rows to skip, newest first (default 0). Not with `entityId`: that read is not paged."
      ),
    includeReleased: z
      .enum(["true", "false"])
      .optional()
      .describe(
        "With `entityId`: `true` adds `released`, its links let go (state, reason, releasedAt, releasedBy, replacedBy). Default false: live only."
      ),
  })
  .openapi("ListRelationsQuery");

/** POST /relations request body. */
export const CreateRelationRequestSchema = z
  .object({
    userId: z.string(),
    workspaceId: uuidQueryParam,
    sourceEntityId: z.string(),
    targetEntityId: z.string(),
    type: z
      .string()
      .describe("Relation type identifier (e.g. parent_of, references)."),
    metadata: z.record(z.string(), z.unknown()).optional(),
    agentUserId: z.string().optional(),
    reasoning: z.string().optional(),
    sourceMessageId: z.string().optional(),
  })
  .openapi("CreateRelationRequest");

/** DELETE /relations/{relationId} request body. */
export const DeleteRelationRequestSchema = z
  .object({
    userId: z.string().optional(),
    workspaceId: uuidQueryParam.optional(),
    agentUserId: z.string().optional(),
    reasoning: z.string().optional(),
    sourceMessageId: z.string().optional(),
  })
  .openapi("DeleteRelationRequest");
