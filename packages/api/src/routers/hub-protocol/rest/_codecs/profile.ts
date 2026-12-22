/**
 * Profile / PropertyDef Wire Codecs — Hub Protocol REST schemas for entity
 * profiles and their property definitions.
 *
 * Profiles define the shape of entities (e.g. task, project, person). Property
 * defs declare the typed properties that can be set on entities of a given
 * profile. Both are mutable at runtime and govern how entities are validated,
 * indexed, and rendered.
 */

import { z } from "@hono/zod-openapi";
import { KIND_RELEVANCES } from "@synap-core/types/profiles/space-relevance";
import { uuidQueryParam } from "./_openapi.js";

/** How a kind matters to the named space (`kindRelevanceIn`). */
export const KindRelevanceSchema = z
  .enum(KIND_RELEVANCES)
  .optional()
  .describe(
    "How this kind matters to the named space: own = the space brought it or works it; used = it holds records or a view of it; other = neither (still listed, readable and writable there). Absent = not told (no space named, a fact this key may not read, a role), never `other`."
  );

/** Wire shape for a profile row. */
export const WireProfileSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    displayName: z.string(),
    description: z.string().nullable().optional(),
    parentProfileId: z.string().nullable().optional(),
    entityScope: z.enum(["pod", "workspace"]).optional(),
    scope: z
      .enum(["system", "shared", "workspace", "user"])
      .nullable()
      .optional()
      .describe(
        "Visibility — who can use this profile type. Distinct from entityScope (placement)."
      ),
    workspaceId: z.string().nullable().optional(),
    defaultValues: z.record(z.string(), z.unknown()).optional(),
    uiHints: z.record(z.string(), z.unknown()).optional(),
    icon: z.string().nullable().optional(),
    color: z.string().nullable().optional(),
    profileKind: z
      .enum(["kind", "role"])
      .optional()
      .describe(
        "kind = primary entity type; role = attachable facet on an existing entity."
      ),
    applicableKinds: z
      .array(z.string())
      .nullable()
      .optional()
      .describe(
        "For role profiles, the primary-kind slugs this facet may attach to."
      ),
    relevance: KindRelevanceSchema,
    createdAt: z.union([z.string(), z.date()]).optional(),
    updatedAt: z.union([z.string(), z.date()]).optional(),
  })
  .openapi("Profile");

/** Wire shape for a property definition. */
export const WirePropertyDefSchema = z
  .object({
    id: z.string(),
    profileId: z.string().nullable().optional(),
    workspaceId: z.string().nullable().optional(),
    slug: z.string(),
    valueType: z.string(),
    constraints: z.record(z.string(), z.unknown()).optional(),
    uiHints: z.record(z.string(), z.unknown()).optional(),
    createdAt: z.union([z.string(), z.date()]).optional(),
  })
  .openapi("PropertyDef");

/**
 * Lightweight digest shape for list responses — strips the six heavy JSONB
 * renderer/hint columns that are dead weight for type-discovery.
 */
export const WireProfileDigestSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    displayName: z.string(),
    entityScope: z.enum(["pod", "workspace"]).optional(),
    scope: z
      .enum(["system", "shared", "workspace", "user"])
      .nullable()
      .optional()
      .describe(
        "Visibility — who can use this profile type. Distinct from entityScope (placement)."
      ),
    description: z.string().nullable().optional(),
    icon: z.string().nullable().optional(),
    profileKind: z
      .enum(["kind", "role"])
      .optional()
      .describe(
        "kind = primary entity type; role = attachable facet on an existing entity."
      ),
    applicableKinds: z
      .array(z.string())
      .nullable()
      .optional()
      .describe(
        "For role profiles, the primary-kind slugs this facet may attach to."
      ),
    relevance: KindRelevanceSchema,
  })
  .openapi("ProfileDigest");

/** GET /profiles query. */
export const ListProfilesQuerySchema = z
  .object({
    userId: z.string(),
    workspaceId: uuidQueryParam,
    detail: z
      .enum(["full"])
      .optional()
      .describe(
        "Pass `detail=full` to receive the complete profile row including renderer/hint columns. Omit for the lightweight digest (default)."
      ),
  })
  .openapi("ListProfilesQuery");

/** POST /profiles request. */
export const CreateProfileRequestSchema = z
  .object({
    userId: z.string(),
    workspaceId: uuidQueryParam,
    slug: z.string().describe("Stable lower-kebab profile identifier."),
    displayName: z.string(),
    description: z.string().optional(),
    defaultValues: z.record(z.string(), z.unknown()).optional(),
    parentProfileId: z
      .string()
      .optional()
      .describe("Parent profile to inherit properties from."),
    uiHints: z.record(z.string(), z.unknown()).optional(),
    reasoning: z.string().optional(),
    agentUserId: z.string().optional(),
    sourceMessageId: z.string().optional(),
    profileKind: z
      .enum(["kind", "role"])
      .optional()
      .describe(
        "'kind' (default) = a primary entity type; 'role' = an attachable facet type (client, sponsor…)."
      ),
    applicableKinds: z
      .array(z.string())
      .optional()
      .describe(
        "For a role: base-kind slugs it attaches to. Omitted → company, person."
      ),
    roleCategory: z
      .string()
      .optional()
      .describe("For a role: category key clustering related roles."),
    entityScope: z
      .enum(["pod", "workspace"])
      .optional()
      .describe(
        "Where entities of this type live. Omit to let the pod decide (kind → pod, role → workspace)."
      ),
    icon: z.string().optional(),
    fields: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe(
        "Field definitions ({ slug, valueType, displayName?, required?, defaultValue?, constraints?, uiHints?, displayOrder?, overlay? }). Added once the profile exists; deferred while it is proposed. Each field reports its own result."
      ),
  })
  .openapi("CreateProfileRequest");

/** GET /property-defs query. */
export const ListPropertyDefsQuerySchema = z
  .object({
    userId: z.string(),
    workspaceId: uuidQueryParam,
    profileId: z
      .string()
      .optional()
      .describe("Filter to defs attached to a specific profile."),
  })
  .openapi("ListPropertyDefsQuery");

/** POST /property-defs request. */
export const CreatePropertyDefRequestSchema = z
  .object({
    userId: z.string(),
    workspaceId: uuidQueryParam,
    profileId: z.string().optional(),
    slug: z.string(),
    valueType: z
      .string()
      .describe(
        "Logical type — e.g. text, number, date, boolean, select, multi_select, relation."
      ),
    constraints: z.record(z.string(), z.unknown()).optional(),
    uiHints: z.record(z.string(), z.unknown()).optional(),
    agentUserId: z.string().optional(),
    sourceMessageId: z.string().optional(),
    overlay: z
      .boolean()
      .optional()
      .describe(
        "When true, create a workspace-scoped overlay def invisible to other workspaces using the same profile. Defaults to false (base def)."
      ),
  })
  .openapi("CreatePropertyDefRequest");

/**
 * PATCH /property-defs/:id request — the EDIT door.
 *
 * Every field is optional, but at least one of slug / valueType / constraints /
 * uiHints / initialStatus / temporalRole must be present: an update naming nothing would apply nothing and
 * report success, which is the receipt lie this door exists to retire.
 */
export const UpdatePropertyDefRequestSchema = z
  .object({
    userId: z.string(),
    workspaceId: uuidQueryParam,
    slug: z
      .string()
      .optional()
      .describe("Rename. Normalised to kebab-case by the one slugifier."),
    valueType: z.string().optional(),
    constraints: z.record(z.string(), z.unknown()).optional(),
    uiHints: z.record(z.string(), z.unknown()).optional(),
    initialStatus: z
      .string()
      .nullable()
      .optional()
      .describe(
        "A declared lifecycle's initial status: the option key a new thing or role starts in when its creator names none; null clears it. Refused on a property that is not a lifecycle, or a key that is not one of its options."
      ),
    temporalRole: z
      .object({
        profileId: z.string().uuid(),
        role: z.enum(["at", "start", "end", "due"]).nullable(),
      })
      .optional()
      .describe(
        "Say this DATE field is when one kind's records happen, so the time window counts it: `at` (one moment), `start`, `end`, or `due`; null clears it. Stored on that kind's link to the field; every record of the kind is re-indexed. Refused for a field the kind does not link, a field that is not a date, or a role an ancestor kind gives another field."
      ),
    agentUserId: z.string().optional(),
    sourceMessageId: z.string().optional(),
    reasoning: z.string().optional(),
  })
  .openapi("UpdatePropertyDefRequest");
