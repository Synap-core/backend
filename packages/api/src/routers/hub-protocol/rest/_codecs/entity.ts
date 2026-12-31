/**
 * Entity Wire Codec — single source of truth for the entity shape returned
 * by Hub Protocol REST endpoints.
 *
 * Replaces the previous duplication between:
 *   - `normalizeHubEntity` (inline in hub-protocol-rest.ts)
 *   - `toApiEntity` (in routers/entities.ts)
 *
 * Accepts either a DB row (entities table) or a Typesense document,
 * normalizes the shape and emits the canonical wire form.
 */

import { HUB_WRITE_SOURCES } from "@synap-core/types/proposals";
import { z } from "@hono/zod-openapi";
import { projectKnowledgeProperties } from "@synap/database";
import { SupersedesBodyField, uuidQueryParam } from "./_openapi.js";
import { moveHoldInputShape } from "../../../../services/lifecycle/hold-input.js";

// Canonical wire shape for entities returned by Hub Protocol after passing
// through `entityToWire(...)`. Routes that return raw DB rows directly should
// use `RawEntityRecordSchema` instead — DB rows lack `profileSlug` (only the
// deprecated `type` column) and would fail strict validation.
export const WireEntitySchema = z
  .object({
    id: z.string(),
    profileSlug: z.string(),
    type: z.string(), // deprecated alias === profileSlug, kept for back-compat
    title: z.string().nullable().optional(),
    preview: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    properties: z.record(z.string(), z.unknown()),
    systemData: z.record(z.string(), z.unknown()).optional(),
    userId: z.string(),
    workspaceId: z.string().nullable().optional(),
    documentId: z.string().nullable().optional(),
    version: z.number().optional(),
    createdAt: z.union([z.string(), z.date()]).optional(),
    updatedAt: z.union([z.string(), z.date()]).optional(),
    lastInteractionAt: z
      .union([z.string(), z.date()])
      .nullable()
      .optional()
      .describe(
        "Last shared contact (a meeting that happened, sent outreach, a dated conversation); null = none recorded, not 'never spoken to'. Present on rows read from the pod's entity table."
      ),
    status: z
      .string()
      .nullable()
      .optional()
      .describe(
        "The kind's declared lifecycle option the entity is in; null = the kind declares no lifecycle. Present on rows read from the pod's entity table."
      ),
    statusCategory: z
      .string()
      .nullable()
      .optional()
      .describe(
        "The category of `status`: one of open, active, paused, done, lost; null = no lifecycle. Present on rows read from the pod's entity table."
      ),
  })
  .openapi("Entity");
export type WireEntity = z.infer<typeof WireEntitySchema>;

/** One live role facet on a listed row — the tRPC `FacetRowAnnotation` shape. */
export const WireFacetRowSchema = z
  .object({
    facetId: z.string(),
    slug: z.string().describe("The role-profile slug, e.g. `lead`."),
    properties: z
      .record(z.string(), z.unknown())
      .describe("The facet's overlay values, e.g. the `leadStage` of a lead."),
    status: z.string().nullable(),
  })
  .openapi("EntityFacetRow");
export type WireFacetRow = z.infer<typeof WireFacetRowSchema>;

/**
 * `GET /entities/{id}`: the entity wire shape plus the role facets it wears,
 * each with its overlay values (finding fee32117). The ONE read of one record
 * carries what the record IS in each role (a lead's `leadStage`,
 * `nextAction`), lean: the facet row, never its role's property schema
 * (`GET /entities/{id}/facets` has that). Before, an agent's read of a lead
 * showed no `leadStage`: the values sat only behind the facets door, whose
 * rows carry every property definition of each role (26 KB for one person
 * with three roles) and came last in the agent's read, so the IS's 40 KB
 * tool-result cap cut them off.
 */
export const WireEntityDetailSchema = WireEntitySchema.extend({
  facets: z
    .array(WireFacetRowSchema)
    .describe(
      "Each role facet the entity wears that the caller may see, with its overlay values (e.g. a lead's `leadStage`). Empty when it wears none."
    ),
}).openapi("EntityDetail");
export type WireEntityDetail = z.infer<typeof WireEntityDetailSchema>;

/** One `file` a listed row links (`row --references--> file`) — enough to draw it. */
export const WireMediaRefSchema = z
  .object({
    id: z
      .string()
      .describe("The file entity id: sign it with `GET /files/{id}/url`."),
    title: z.string().nullable(),
    mimeType: z
      .string()
      .nullable()
      .describe(
        "The type the blob is served with (what `GET /files/{id}/url` reports); null when unknown."
      ),
  })
  .openapi("EntityMediaRef");
export type WireMediaRef = z.infer<typeof WireMediaRefSchema>;

/** The space a listed row lives in — its id and the name people read. */
export const WireWorkspaceRefSchema = z
  .object({
    id: z.string(),
    name: z.string(),
  })
  .openapi("EntityWorkspaceRef");
export type WireWorkspaceRef = z.infer<typeof WireWorkspaceRefSchema>;

/**
 * One link of a listed row (`includeRelations=true`): the edge, its direction
 * from the row, and the other end, named only when the caller may read it.
 */
export const WireRowLinkSchema = z
  .object({
    id: z
      .string()
      .describe(
        "The edge id (`DELETE /relations/{id}` takes it, a dependency's included)."
      ),
    type: z.string().describe("The relation type slug."),
    direction: z
      .enum(["outgoing", "incoming"])
      .describe(
        "`outgoing` = this row is the edge's source; `incoming` = its target."
      ),
    other: z
      .object({
        id: z.string(),
        title: z.string().nullable().optional(),
        kind: z.string().optional(),
      })
      .describe(
        "The other end: `{ id, title, kind }` when you may read it, `{ id }` alone when you may not."
      ),
    createdAt: z.string(),
  })
  .openapi("EntityRowLink");
export type WireRowLink = z.infer<typeof WireRowLinkSchema>;

/**
 * A `GET /entities` row: the entity wire shape, plus its role facets when the
 * caller asked `includeFacets=true` and the row wears at least one, its
 * linked files when it asked `includeMedia=true` and the row links one, its
 * space when it asked `includeWorkspace=true`, and its links when it asked
 * `includeRelations=true`.
 */
export const WireListedEntitySchema = WireEntitySchema.extend({
  facetSlugs: z
    .array(z.string())
    .optional()
    .describe(
      "With `includeFacets=true`: the slugs of the role facets the row wears. Absent when it wears none."
    ),
  facets: z
    .array(WireFacetRowSchema)
    .optional()
    .describe(
      "With `includeFacets=true`: each role facet the row wears, with its overlay. Absent when it wears none."
    ),
  media: z
    .array(WireMediaRefSchema)
    .optional()
    .describe(
      "With `includeMedia=true`: the `file` entities the row links by `references` edges (capped, see `includeMedia`), each one the caller may read, oldest link first. Absent when it links none."
    ),
  workspace: WireWorkspaceRefSchema.nullable()
    .optional()
    .describe(
      "With `includeWorkspace=true`: the space the row lives in, `{ id, name }`; `null` for a pod-wide row (no space). Absent without `includeWorkspace`, or when the row's space no longer exists."
    ),
  relations: z
    .array(WireRowLinkSchema)
    .optional()
    .describe(
      "With `includeRelations=true`: the row's links, both directions, newest first, capped (see `includeRelations`); `[]` when it has none. Absent otherwise."
    ),
  relationsTruncated: z
    .literal(true)
    .optional()
    .describe(
      "With `includeRelations=true`: present when the row has more links than `relations` carries."
    ),
}).openapi("ListedEntity");
export type WireListedEntity = z.infer<typeof WireListedEntitySchema>;

/**
 * Loose record schema for routes that return raw entity rows from the DB
 * (e.g. GET /entities/:id, GET /users/:userId/entities). DB rows have `type`
 * but no `profileSlug` and may carry extra system columns — modelling them
 * with `WireEntitySchema` would fail. Keep the contract loose and let
 * sidecars/clients normalize on their end. The strict shape is kept in
 * `WireEntitySchema` for the routes that explicitly map through `entityToWire`.
 */
export const RawEntityRecordSchema = z
  .record(z.string(), z.unknown())
  .openapi("RawEntityRecord");

/** POST /entities request body. */
export const CreateEntityRequestSchema = z
  .object({
    userId: z
      .string()
      .optional()
      .describe("Owner of the entity. Defaults to the authenticated user."),
    agentUserId: z
      .string()
      .optional()
      .describe(
        "Agent user that performed the write. Used for proposal authorship."
      ),
    workspaceId: uuidQueryParam
      .optional()
      .describe(
        "The space to keep the record in. Naming one stores the record in that space, even when its kind is pod-wide (a person, a company). Leave it out and a pod-wide kind is stored pod-wide, any other kind in the user's default space."
      ),
    projectId: z
      .string()
      .optional()
      .describe(
        "File the new entity into a project (its entity id). Stamps a belongs_to_project edge at materialization, so project-scoped recall (ask with projectId) finds it. Orthogonal to workspaceId."
      ),
    profileSlug: z
      .string()
      .optional()
      .describe(
        "Profile slug. Provide profileSlug, profileId, or the deprecated `type` alias."
      ),
    profileId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "Profile UUID. Resolved to the profile's slug server-side; takes precedence over profileSlug/type."
      ),
    type: z
      .string()
      .optional()
      .describe("Deprecated alias for profileSlug. Prefer profileSlug."),
    title: z.string(),
    description: z.string().optional(),
    properties: z.record(z.string(), z.unknown()).optional(),
    content: z
      .string()
      .optional()
      .describe(
        "Long-form markdown body. When set, a linked, versioned document is created (MinIO-stored) instead of inlining into properties."
      ),
    reasoning: z
      .string()
      .optional()
      .describe(
        "The proposing agent's rationale for this action, surfaced in the proposal inbox."
      ),
    source: z
      .enum(HUB_WRITE_SOURCES)
      .optional()
      .describe("Origin signal for downstream attribution."),
    sourceMessageId: z
      .string()
      .optional()
      .describe(
        "Optional message ID that triggered this write (for event chain causality)."
      ),
    sessionId: z
      .string()
      .optional()
      .describe(
        "Optional session ID to link proposals created by this write to an active focus session."
      ),
    facets: z
      .array(
        // Accept `profileSlug` as an alias for `slug` — the /structure and tRPC
        // facet contracts name the role's identifier `profileSlug`, and BYOA
        // integrators reasonably reuse that shape here (live 400 observed
        // 2026-07-11 when a dogfood client sent profileSlug). Canonical wire
        // name stays `slug`; the alias is normalized before validation.
        z.preprocess(
          (raw) => {
            if (
              raw &&
              typeof raw === "object" &&
              !("slug" in raw) &&
              "profileSlug" in raw &&
              typeof (raw as { profileSlug: unknown }).profileSlug === "string"
            ) {
              const { profileSlug, ...rest } = raw as Record<string, unknown>;
              return { ...rest, slug: profileSlug };
            }
            return raw;
          },
          z.object({
            slug: z.string(),
            properties: z.record(z.string(), z.unknown()).optional(),
          })
        )
      )
      .optional()
      .describe(
        "Kind + Facets: role-profiles to attach to the new entity in the same call (each via the governed attachFacet door). Applied only when the entity materializes. `slug` is canonical; `profileSlug` is accepted as an alias for parity with the /structure and tRPC facet shapes."
      ),
    externalId: z
      .string()
      .optional()
      .describe(
        "Strong cross-source identity anchor for this subject, as `provider:id` " +
          "(e.g. `discord:123456789012345678`). Registered as an `external_id` " +
          "identity signal so a later create with the SAME value auto-resolves to " +
          "the same entity (dedup) instead of minting a duplicate — the strong " +
          "atom that the weak email/phone/url auto-extraction cannot express for " +
          "opaque connector ids. Opaque and case-sensitive; the provider prefix " +
          "namespaces the id."
      ),
    expectedLabel: z
      .string()
      .optional()
      .describe(
        "The declared session-output slot this entity fulfils, exactly as " +
          "declared on the session's expected outputs. Left unset when the " +
          "create doesn't fulfil a specific declared slot."
      ),
    supersedes: SupersedesBodyField,
  })
  .openapi("CreateEntityRequest");

/** PATCH /entities/:entityId request body. */
export const UpdateEntityRequestSchema = z
  .object({
    /**
     * OPTIONAL — the acting user defaults to the authenticated principal.
     *
     * This was `z.string()` (required) while the handler has always written
     * `const userId = body.userId ?? authUserId` and gated it with
     * `mayActAsUser(c, body.userId)`, which explicitly permits an absent value
     * ("acting as self"). The schema runs BEFORE the handler, so that fallback
     * was unreachable dead code and every caller that did not send a userId —
     * including `HubRestClient.updateEntity`, which never sends one — got
     * `400 userId: Invalid input: expected string, received undefined`.
     * Measured live 2026-09-22: PATCH /api/hub/entities/:id 400s for the
     * official client while the MCP door (tRPC) updates the same entity fine.
     * Send it only to act on behalf of another user, which `mayActAsUser` gates.
     */
    userId: z.string().optional(),
    agentUserId: z.string().optional(),
    workspaceId: uuidQueryParam.nullable().optional(),
    title: z.string().optional(),
    preview: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    /** Keys to remove from the entity's properties object. Applied before `metadata` merge. */
    deleteProperties: z.array(z.string()).optional(),
    reasoning: z
      .string()
      .optional()
      .describe(
        "The proposing agent's rationale for this update, surfaced in the proposal inbox."
      ),
    sourceMessageId: z.string().optional(),
    sessionId: z.string().optional(),
    expectedStatus: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Compare-and-set on the status: the status you SAW. If it moved meanwhile the call answers 409 with the current status and writes nothing."
      ),
    // With a pause: what it waits on, and when the move happened (W4).
    ...moveHoldInputShape,
    documentId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "Attach an existing document as the entity's body (e.g. re-attach an orphaned one). Replacing a body the entity already has needs replaceBody: true; an agent's replacement is always a proposal. Undo puts the previous body back."
      ),
    replaceBody: z
      .boolean()
      .optional()
      .describe(
        "Required with documentId when the entity already has a body; without it the call is refused (409) naming that body."
      ),
    homeWorkspaceId: z
      .string()
      .uuid()
      .nullable()
      .optional()
      .describe(
        "File a POD-WIDE record for a space (its home): that space's members, and a key limited to it, then read it. Refused (400) on a record that lives in a space (move it instead); refused (403) unless you can write in that space, and under your key's grant. null clears it. An agent's home is always a proposal."
      ),
    supersedes: SupersedesBodyField,
  })
  .openapi("UpdateEntityRequest");

/** 409 body of a stale status move — `LifecycleConflictResult` (services/lifecycle/conflict.ts). */
export const LifecycleConflictResponseSchema = z
  .object({
    status: z.literal("conflict"),
    conflict: z.object({
      reason: z.literal("lifecycle_stale"),
      expectedStatus: z.string().nullable(),
      currentStatus: z.string().nullable(),
    }),
    message: z.string(),
  })
  .openapi("LifecycleConflict");

/** Response shape for POST /entities.
 *
 * Mirrors `caller.entities.createEntity()` output (status / message / id /
 * proposalId / workspaceId) plus the `effectiveWorkspaceId` echo the route
 * adds on top so callers can confirm where a pod-wide entity actually landed.
 */
export const CreateEntityResponseSchema = z
  .object({
    status: z.string().describe("e.g. 'created' or 'proposed'."),
    message: z.string().optional(),
    id: z.string().optional(),
    proposalId: z.string().nullable().optional(),
    proposedEntityId: z.string().nullable().optional(),
    workspaceId: z.string().nullable().optional(),
    effectiveWorkspaceId: z
      .string()
      .nullable()
      .describe(
        "Workspace the entity actually landed in. May be null for pod-wide profiles."
      ),
    proposalType: z
      .string()
      .optional()
      .describe(
        'Present when status is "proposed". "held_writes" for a write held past the daily limit, else "<subject>.<action>" (e.g. "entity.create").'
      ),
    reviewUrl: z
      .string()
      .optional()
      .describe(
        'Present when status is "proposed". Absolute URL to review the proposal in the Studio.'
      ),
    deferred: z
      .literal(true)
      .optional()
      .describe(
        'Held writes only (proposalType "held_writes"): this write was KEPT on today\'s held-writes pack and is replayed for you once it is approved — do not resend it.'
      ),
    ref: z
      .string()
      .optional()
      .describe(
        "With `deferred`: the kept write's ref on the held-writes pack."
      ),
    facets: z
      .array(
        z.object({
          slug: z.string(),
          status: z.string(),
          facetId: z.string().optional(),
          proposalId: z.string().optional(),
          error: z.string().optional(),
        })
      )
      .optional()
      .describe(
        "Kind + Facets: per-role attach outcome for any `facets` passed in the request (status attached/proposed/error)."
      ),
    /**
     * Additive, write-aware receipt. `pending` means only a proposal exists;
     * `partial` means independent follow-up operations failed after the entity
     * write applied — it never claims an atomic rollback; `no_effect` means the
     * operation completed and deliberately changed nothing (see the state
     * documentation on `CreateWriteReceipt` in `../../write-receipt.ts`, which
     * this enum MIRRORS — the two must stay in lockstep).
     */
    writeReceipt: z
      .object({
        state: z.enum(["pending", "applied", "partial", "no_effect"]),
        proposalId: z.string().optional(),
        reviewUrl: z.string().optional(),
        entityId: z.string().optional(),
        proposedEntityId: z.string().optional(),
        profileSlug: z.string().optional(),
        effectiveWorkspaceId: z.string().nullable().optional(),
        projectId: z.string().optional(),
        source: z.string().optional(),
        facets: z
          .array(
            z.object({
              slug: z.string(),
              outcome: z.string(),
              facetId: z.string().optional(),
              proposalId: z.string().optional(),
              error: z.string().optional(),
            })
          )
          .optional(),
        warnings: z.array(z.string()).optional(),
        properties: z
          .object({
            unmodeled: z
              .array(
                z.object({
                  key: z.string(),
                  didYouMean: z
                    .string()
                    .optional()
                    .describe(
                      "Closest valid property slug, when the key looks like a typo."
                    ),
                })
              )
              .describe(
                "Property keys written but NOT modelled by the profile. Stored verbatim (the write succeeded) but not queryable."
              ),
          })
          .optional()
          .describe(
            "Present only when the write carried keys the profile does not model."
          ),
      })
      .optional(),
  })
  .openapi("CreateEntityResponse");

/** Response shape for PATCH /entities/:entityId.
 *
 * `caller.entities.updateEntity` returns either a "proposed" envelope (with
 * proposalId + summary/reasoning/review fields) or a plain status echo. We
 * model the union as a wide object since OpenAPI consumers can branch on
 * `status`.
 */
export const UpdateEntityResponseSchema = z
  .object({
    status: z.string(),
    message: z.string().optional(),
    proposalId: z.string().nullable().optional(),
    summary: z.string().optional(),
    reasoning: z.string().optional(),
    reviewPath: z.string().optional(),
    reviewUrl: z.string().optional(),
    deferred: z
      .literal(true)
      .optional()
      .describe(
        'Held writes only (proposalType "held_writes"): this write was KEPT on today\'s held-writes pack and is replayed for you once it is approved — do not resend it.'
      ),
    ref: z
      .string()
      .optional()
      .describe(
        "With `deferred`: the kept write's ref on the held-writes pack."
      ),
    // ── APPLIED answer (C5): what landed, never just "Entity updated" ──
    entityId: z.string().optional(),
    title: z
      .string()
      .nullable()
      .optional()
      .describe("The entity's title as the write left it."),
    written: z
      .object({
        title: z.string().nullable(),
        description: z.string().nullable(),
        properties: z.unknown(),
        documentId: z.string().nullable(),
        homeWorkspaceId: z
          .string()
          .nullable()
          .optional()
          .describe("The home space as the write left it, when it set one."),
      })
      .optional()
      .describe("The stored values after the write."),
    statusMove: z
      .object({ status: z.string() })
      .passthrough()
      .optional()
      .describe(
        "The status move this call carried: moved, unchanged or proposed (then `proposalId`)."
      ),
    writeReceipt: z
      .object({
        state: z.enum(["applied", "partial"]),
        entityId: z.string(),
        landed: z.array(z.string()),
        proposed: z.array(z.string()).optional(),
        properties: z
          .object({
            unmodeled: z
              .array(
                z.object({
                  key: z.string(),
                  didYouMean: z
                    .string()
                    .optional()
                    .describe(
                      "Closest valid property slug, when the key looks like a typo."
                    ),
                })
              )
              .describe(
                "Property keys this call sent that the kind does NOT model. Stored verbatim (the write succeeded) but not queryable, and never listed in `landed`."
              ),
          })
          .optional(),
      })
      .optional()
      .describe(
        "Applied answer only: the modelled fields written (`landed`), those filed for review instead (`proposed`, the status move), and the keys the kind does not model (`properties.unmodeled`)."
      ),
  })
  .openapi("UpdateEntityResponse");

/**
 * Normalize either a DB row (entities table) or a Typesense document
 * into the canonical wire shape. Single source of truth — replaces
 * normalizeHubEntity and toApiEntity.
 */
export function entityToWire(entity: unknown): WireEntity {
  if (!entity || typeof entity !== "object") {
    throw new TypeError("entityToWire: expected an object");
  }
  const row = entity as Record<string, unknown>;
  const slug =
    (typeof row.profileSlug === "string" && row.profileSlug) ||
    (typeof row.type === "string" && row.type) ||
    (typeof row.entityType === "string" && row.entityType) ||
    "note";
  const rawProperties = (row.properties as Record<string, unknown>) ?? {};
  return {
    id: String(row.id),
    profileSlug: slug,
    type: slug, // alias
    title: (row.title as string | null | undefined) ?? null,
    preview: (row.preview as string | null | undefined) ?? null,
    description: (row.description as string | null | undefined) ?? undefined,
    // Read-time compatibility projection for Sheets, views, and Hub clients.
    // It never writes the DB row or removes ek_type; old Knowledge records
    // simply present the canonical form until their next governed write.
    properties:
      slug === "knowledge"
        ? projectKnowledgeProperties(rawProperties)
        : rawProperties,
    systemData: (row.systemData as Record<string, unknown>) ?? {},
    userId: String(row.userId ?? row.user_id ?? ""),
    workspaceId:
      ((row.workspaceId ?? row.workspace_id) as string | null | undefined) ??
      null,
    documentId:
      ((row.documentId ?? row.document_id) as string | null | undefined) ??
      null,
    version: typeof row.version === "number" ? row.version : undefined,
    createdAt: row.createdAt as string | Date | undefined,
    updatedAt: row.updatedAt as string | Date | undefined,
    // A DB row carries it (null = never); a search document does not, and
    // must not read as "never".
    ...("lastInteractionAt" in row
      ? {
          lastInteractionAt:
            (row.lastInteractionAt as string | Date | null | undefined) ?? null,
        }
      : {}),
    // The lifecycle pair (0319): a DB row carries it (null = no lifecycle); a
    // search document does not, and must not read as "no lifecycle".
    ...("status" in row
      ? { status: (row.status as string | null | undefined) ?? null }
      : {}),
    ...("statusCategory" in row || "status_category" in row
      ? {
          statusCategory:
            ((row.statusCategory ?? row.status_category) as
              string | null | undefined) ?? null,
        }
      : {}),
  };
}

/**
 * {@link entityToWire} keeping the role facets a list row was annotated with
 * (`entities.list` with `includeFacets: true` sets `facetSlugs` + `facets`
 * only on a row wearing ≥1). Only for a caller that asked for them: the
 * default list already carries `facetSlugs` and must keep dropping them.
 */
export function entityToWireWithFacets(entity: unknown): WireListedEntity {
  const wire = entityToWire(entity);
  const { facetSlugs, facets } = entity as {
    facetSlugs?: string[];
    facets?: WireFacetRow[];
  };
  return {
    ...wire,
    ...(facetSlugs ? { facetSlugs } : {}),
    ...(facets ? { facets } : {}),
  };
}
