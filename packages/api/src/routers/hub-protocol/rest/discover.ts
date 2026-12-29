/**
 * Hub Protocol REST — /discover
 *
 * Single endpoint for AI agent session bootstrap. Returns entity profiles with
 * their property schemas, plus the canonical CLI command tree.
 *
 * Agents call this once per session instead of relying on static skill file
 * descriptions, which drift as custom profiles are added or changed.
 *
 * Tiers (measured live, 2026-09-14, 123-profile pod):
 *   ?summary=true  — slugs + displayNames + scopes + description + icon +
 *                     usage (`entityCount`, `lastActivityAt`, `rank`) +
 *                     `origin` per row, top-level `groups`, NO property
 *                     schemas. Rows are ORDERED BY USAGE RANK by default
 *                     (founder decision D1): the census found no consumer
 *                     that reads row position — Raycast / IS / CLI /
 *                     hub-rest-client all match by slug or id, and the prior
 *                     order was `profiles.id` (uuid), i.e. arbitrary.
 *                     `?sort=name` = alphabetical. Usage is read through the
 *                     ONE aggregate (`services/discover/usage-aggregate.ts`);
 *                     a failed read yields `usageError` + name order, never
 *                     zero counts. ~29.9KB full pod before the usage fields,
 *                     ~19.4KB scoped to one workspace lens. Call first.
 *   ?profileSlugs=task,person — full schemas only for named profiles. Use this
 *                     after the summary tier instead of loading every schema.
 *   (default)       — full property schemas + create commands for every
 *                     profile. ~203KB full pod. Expensive — prefer the two
 *                     tiers above.
 */

import { z } from "@hono/zod-openapi";
import {
  getDb,
  getRequestGrant,
  isTemporalRole,
  PROPERTY_ROLES,
  propertyRoleOf,
  resolvePropertyLabel,
  resolvePropertyOptions,
  TEMPORAL_ROLES,
} from "@synap/database";
import { listEffectiveRelationTypes } from "../../../utils/relation-types.js";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  getCaller,
  getUserAccessibleWorkspaceIds,
  hasScope,
  logger,
  type HubHono,
  httpStatusForTrpcError,
} from "./_shared.js";
import {
  loadProfileFill,
  type ProfileFill,
} from "../../../services/discover/usage-aggregate.js";
import {
  resolveProfileDescription,
  resolveProfileIcon,
} from "../../../utils/profile-presentation.js";
import { rankProfilesByUsage } from "../../../services/discover/profile-ranking.js";
import { withKindRelevance } from "../../../services/profiles/space-relevance.js";
import { KindRelevanceSchema } from "./_codecs/profile.js";
import {
  loadKindLinks,
  type DiscoverKindLink,
} from "../../../services/discover/kind-links.js";
import { PROFILE_ORIGINS } from "@synap/database/schema";
import {
  discoverGrantReach,
  grantBoundsDoor,
  grantHoldsAction,
  isFencedGrant,
  READS,
} from "../../../access/grant-door-fence.js";

const DiscoverPropertySchema = z.object({
  slug: z.string(),
  displayName: z.string(),
  type: z
    .string()
    .describe(
      "valueType: string | number | boolean | date | entity_id | array | select"
    ),
  options: z
    .array(z.string())
    .optional()
    .describe("Valid values for select/enum types"),
  required: z.boolean().optional(),
  defaultValue: z.unknown().optional(),
  constraints: z.record(z.string(), z.unknown()).optional(),
  targetProfileSlug: z.string().optional(),
  schemaScope: z
    .enum(["base", "workspace"])
    .describe("base = global/profile definition; workspace = explicit overlay"),
  workspaceId: z.string().nullable().optional(),
  displayOrder: z
    .number()
    .optional()
    .describe(
      "The resolver's own field order (`compareEffectiveProperties`: base layer before overlay, then displayOrder, then slug). The projection dropped it until 2026-09-21, which is why no schema-derived form/projection could be built from this door."
    ),
  uiHints: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "The stored `uiHints` blob (PropertyUIHints): placeholder, inputType, displayAs, format, includeTime, linkedProfileSlug, helpText, description, readOnly, … Emitted whole rather than cherry-picked — a per-key allowlist is exactly how `displayOrder` and most of this object went missing. Labels and options are NOT read from here; they come from the shared resolvers."
    ),
  isLifecycle: z
    .boolean()
    .optional()
    .describe(
      "`true` = this property IS the kind's lifecycle (its options are the kind's statuses, in order): the same answer as the flow read (`nearestLifecycleLink`). Read it; never guess from a select's name."
    ),
  temporalRole: z
    .enum(TEMPORAL_ROLES)
    .optional()
    .describe(
      "When this DATE property says the kind's records happen: `at`, `start`, `end` or `due` (the nearest declaration in the kind's hierarchy wins). Absent = no temporal role."
    ),
  role: z
    .enum(PROPERTY_ROLES)
    .optional()
    .describe(
      "What this property MEANS for the kind, declared once per kind (founder decision D1): `at` / `start` / `end` / `due` (= `temporalRole`), `status` (= `isLifecycle`), `amount`, `reference`, `title` or `identifier`. At most one property per role per kind; the nearest declaration in the kind's hierarchy wins. Read a record by its roles; never guess from property names. Absent = no role."
    ),
  fill: z
    .object({
      filled: z
        .number()
        .describe("Entities with a non-empty value for this property."),
      sampleSize: z
        .number()
        .describe(
          "Entities of this kind at this lens — the denominator. Counted over `entities` itself, so a property-less entity IS counted."
        ),
    })
    .optional()
    .describe(
      "TWO NUMBERS, never a ratio — the consumer divides. ABSENT = not requested (?fill=true) or unreadable: UNMEASURED. `sampleSize === 0` = the kind has no entities at this lens: UNMEASURABLE (new kind / cold start), NOT zero. `sampleSize > 0 && filled === 0` = a real measured zero. A `fillRate: number` collapses all three into `0`. This is a TIEBREAKER for ranking fields, never a gate — nothing filters a property out on it."
    ),
});

/**
 * Project ONE effective property def onto the wire shape above.
 *
 * Exported (and pure) so the schema-door ⇄ write-validator parity tripwire can
 * drive the REAL projection instead of hand-building its output — the seam is
 * the thing that broke, so the seam is what the guard must cross.
 *
 * `options` and `displayName` come from the ONE shared resolver
 * (`resolvePropertyOptions` / `resolvePropertyLabel`, `@synap/database`). Until
 * 2026-09-12 this block read `constraints.options` / `uiHints.options` /
 * `uiHints.displayName` — three keys nothing in this codebase writes — while
 * the seeds write `constraints.enum` and `uiHints.label`. The consequence was
 * measured on the live pod: the `options` field that `DiscoverPropertySchema`
 * documents as "Valid values for select/enum types" was ABSENT on every
 * property of every profile, and every `displayName` was the raw slug. An
 * agent read `decision`, saw `status` as a free string, wrote `"open"`, and was
 * rejected by a validator quoting an enum the door never showed it.
 *
 * The resolver reads the validator's key (`constraints.enum`) FIRST and keeps
 * the old spellings as fallbacks, so this is strictly widening: a custom def
 * already authored with `options` is unaffected.
 */
export function toDiscoverProperty(
  d: Record<string, unknown>,
  /**
   * Optional measured fill. OMIT it (not `{filled:0,sampleSize:0}`) when the
   * stat was not requested or could not be read — absence is the encoding of
   * UNMEASURED, and it must stay distinguishable from a measured zero.
   */
  fill?: { filled: number; sampleSize: number }
) {
  const constraints =
    d.constraints && typeof d.constraints === "object"
      ? (d.constraints as Record<string, unknown>)
      : undefined;
  const uiHints =
    d.uiHints && typeof d.uiHints === "object"
      ? (d.uiHints as Record<string, unknown>)
      : undefined;
  const options = resolvePropertyOptions(d);
  const role = propertyRoleOf({
    isLifecycle: d.isLifecycle === true,
    temporalRole: typeof d.temporalRole === "string" ? d.temporalRole : null,
    semanticRole: typeof d.semanticRole === "string" ? d.semanticRole : null,
  });
  return {
    slug: String(d.slug),
    displayName: resolvePropertyLabel(d),
    type: String(d.valueType),
    ...(options?.length ? { options } : {}),
    required: d.required === true,
    ...(d.defaultValue !== undefined && d.defaultValue !== null
      ? { defaultValue: d.defaultValue }
      : {}),
    ...(constraints ? { constraints } : {}),
    ...(typeof uiHints?.linkedProfileSlug === "string"
      ? { targetProfileSlug: uiHints.linkedProfileSlug }
      : typeof constraints?.targetProfileSlug === "string"
        ? { targetProfileSlug: constraints.targetProfileSlug }
        : {}),
    schemaScope: (d.workspaceId ? "workspace" : "base") as "workspace" | "base",
    workspaceId: typeof d.workspaceId === "string" ? d.workspaceId : null,
    // RESTORED 2026-09-21. `displayOrder` and most of `uiHints` were resolved
    // by `getEffectiveProperties` and then dropped here — measured: 0 of 458
    // projected properties carried `displayOrder`. Without it a consumer has no
    // field order and no input hints, so no schema-derived form or projection
    // could be built from this door at all. Emitted WHOLE rather than
    // cherry-picked: a per-key allowlist is how they went missing.
    ...(typeof d.displayOrder === "number"
      ? { displayOrder: d.displayOrder }
      : {}),
    ...(uiHints && Object.keys(uiHints).length > 0 ? { uiHints } : {}),
    // The work model's declarations on the link (0319, 0477), as
    // `getEffectiveProperties` resolves them: an app reads a kind's lifecycle
    // and its dates from here instead of guessing from names.
    isLifecycle: d.isLifecycle === true,
    ...(isTemporalRole(d.temporalRole) ? { temporalRole: d.temporalRole } : {}),
    // The ONE role the property holds, from its three stores (lifecycle,
    // temporal role, semantic role: `utils/property-role.ts`).
    ...(role ? { role } : {}),
    ...(fill ? { fill } : {}),
  };
}

/** What the profile schema door returns for one identifier. */
export type RowSchemaFetchResult = {
  profile?: { id?: unknown } | null;
  effectiveProperties?: Array<Record<string, unknown>>;
};

export type RowSchema =
  | {
      status: "resolved";
      effectiveProperties: Array<Record<string, unknown>>;
      /**
       * Set when this row's SLUG resolves to ANOTHER row at this lens, so it
       * was read by its own id. Its schema is honest — but a write naming the
       * type by slug (capture `profileSlug`, `create --profile`) lands on, and
       * is validated against, this other row. Measured live 2026-09-13: the
       * system `knowledge` row showed `knowledgeForm` required while a lens-less
       * capture validated against the Pod Admin twin's lone `knowledgeform`.
       */
      slugResolvesToProfileId?: string;
    }
  | { status: "unavailable"; resolvedProfileId: string };

/**
 * Resolve ONE listed profile row's schema by that row's OWN identity.
 *
 * ── The defect (measured live, 2026-09-12) ──────────────────────────────────
 * This handler used to fetch every row's schema BY SLUG and cache it BY ID.
 * Slugs are not unique (migration 0052: `unique(slug)` only for system+shared,
 * `unique(slug, workspace_id)` for workspace rows), and at the workspace-less
 * lens `getBySlug` ranks USER < WORKSPACE < SHARED < SYSTEM — so a workspace
 * twin OUTRANKS the system row. On the founder's pod, 5 of 122 listed slugs
 * are carried by two rows, and the system `knowledge` row was reported with
 * its twin's single property instead of its own six — under the system row's
 * own id and `visibility: "system"`. A caller could not tell it was being lied
 * to. (Every workspace lens was fine; only the unscoped lens was wrong.)
 *
 * ── Why slug first, then id — not id first ─────────────────────────────────
 * `resolveProfile` DOES accept an id, but its id path is STRICTER than its
 * slug path: `isAccessible` refuses `scope: "shared"` when there is no
 * workspace lens, while the slug path admits SHARED unconditionally. The same
 * pod lists 21 shared profiles at that lens, so switching to id-first would
 * have turned a wrong answer for 5 rows into a 500 for the whole request.
 * Slug-then-verify keeps every row that already resolved to itself (117 of
 * 122) on the path it was on, and pays the id lookup only for a twin.
 *
 * ── Why "unavailable" is a value, not an empty schema ──────────────────────
 * When the slug lands on another row AND the id path refuses this one, the
 * honest answer is "this door cannot describe this row at this lens" — never
 * the twin's properties under this row's identity, and never a silent `[]`
 * that reads as "this type has no properties". Only NOT_FOUND is classified;
 * any other failure propagates — including an answer that carries NO profile
 * identity, which is a broken door, not a twin (see `identityOf`).
 *
 * The id-path asymmetry itself lives in `profile-resolution-service.ts` and is
 * deliberately NOT changed here — it is an access decision owned elsewhere.
 */
/**
 * The id of the row the door actually resolved. An answer with no identity is a
 * CONTRACT VIOLATION, not a twin: classifying it as "another row won" would
 * withhold a schema for a reason that never happened and print a false hint.
 */
function identityOf(result: RowSchemaFetchResult, identifier: string): string {
  const id = result.profile?.id;
  if (typeof id !== "string" || id.length === 0) {
    throw new Error(
      `profiles.getProfile returned no profile identity for "${identifier}"`
    );
  }
  return id;
}

export async function resolveRowSchema(
  row: { id: string; slug: string },
  fetchProfile: (identifier: string) => Promise<RowSchemaFetchResult>
): Promise<RowSchema> {
  const bySlug = await fetchProfile(row.slug);
  const resolvedProfileId = identityOf(bySlug, row.slug);
  if (resolvedProfileId === row.id) {
    return {
      status: "resolved",
      effectiveProperties: bySlug.effectiveProperties ?? [],
    };
  }

  try {
    const byId = await fetchProfile(row.id);
    if (identityOf(byId, row.id) === row.id) {
      return {
        status: "resolved",
        effectiveProperties: byId.effectiveProperties ?? [],
        slugResolvesToProfileId: resolvedProfileId,
      };
    }
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "NOT_FOUND") throw error;
  }
  return { status: "unavailable", resolvedProfileId };
}

/** Kind + Facets discriminator, surfaced on every profile-listing read. */
const ProfileKindSchema = z
  .enum(["kind", "role"])
  .describe(
    "kind = primary entity type (an entity IS one); role = attachable facet (an entity HAS one, via entity_facets)"
  );
const ApplicableKindsSchema = z
  .array(z.string())
  .nullable()
  .optional()
  .describe(
    "For profileKind='role': the kind slugs this role may attach to (null/absent = any kind)."
  );

const ProfileSlugListSchema = z
  .string()
  .trim()
  .refine(
    (value) =>
      value
        .split(",")
        .map((slug) => slug.trim())
        .every((slug) => /^[a-z0-9][a-z0-9-]*$/.test(slug)),
    "profileSlugs must be a comma-separated list of profile slugs"
  )
  .refine(
    (value) => value.split(",").filter(Boolean).length <= 50,
    "profileSlugs supports at most 50 profiles per request"
  )
  .describe(
    "Comma-separated profile slugs to return with property schemas, e.g. task,person. Omit to load every profile schema."
  );

const DiscoverQuerySchema = z.object({
  userId: z.string().min(1),
  /** Omitted intentionally means the pod/base schema, never a default workspace. */
  workspaceId: z.string().uuid().optional(),
  summary: z.enum(["true", "false"]).optional(),
  profileSlugs: ProfileSlugListSchema.optional(),
  /**
   * Summary-tier row order. `usage` (default) = blended usage rank; `name` =
   * alphabetical by displayName. The full tier ignores it (listing order).
   */
  sort: z.enum(["usage", "name"]).optional(),
  /**
   * Opt-in: `origin` adds top-level `groups` (used / core / shared / per
   * workspace). Off by default — the summary tier is read straight into model
   * context (Raycast), and the rows already carry `rank` and `origin`.
   */
  groups: z.enum(["origin"]).optional(),
  /**
   * Opt-in: `true` measures how many entities of each kind carry a value for
   * each property, and emits `fill: { filled, sampleSize }` per property in the
   * full tier. Off by default — it is an extra aggregate per profile, and a
   * caller that does not ask must get ABSENCE (= unmeasured), never zeros.
   */
  fill: z.enum(["true", "false"]).optional(),
});

const ProfileOriginSchema = z
  .object({
    origin: z
      .enum(PROFILE_ORIGINS)
      .describe(
        "Stored provenance (profiles.origin): core | template | authored | agent | probe | unknown. `unknown` = not recorded; never guessed."
      ),
    group: z
      .enum(["core", "shared", "workspace", "unknown"])
      .describe(
        "Where discover lists it: core type, shared across workspaces, defined in `workspaceId`, or unknown."
      ),
    workspaceId: z.string().optional(),
    templateId: z.string().optional(),
    packageSlug: z.string().optional(),
  })
  .describe(
    "Provenance + placement. `templateId` / `packageSlug` = what the owning workspace was installed from, when recorded."
  );

const ProfileGroupSchema = z.object({
  key: z
    .string()
    .describe("`used`, `core`, `shared`, `workspace:<id>`, or `unknown`."),
  label: z.string(),
  profileIds: z
    .array(z.string())
    .describe("References `profiles[].id`; rows are never nested here."),
});

/**
 * Usage fields, added to every summary row. Absent together when the usage read
 * failed — the response then carries `usageError`, never zero counts.
 */
const DiscoverUsageFields = {
  entityCount: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Entities of this profile row you can see (the lens's workspaces + pod-scoped). Absent = not measured (see `usageError`), never 0."
    ),
  lastActivityAt: z.string().nullable().optional(),
  rank: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "1 = most used. One blended rank (entity count, recency, what you open) — the same one orient's startHere.topKinds uses."
    ),
  origin: ProfileOriginSchema.optional(),
};

/** Summary tier — lightweight, no property schemas; usage + origin per row. */
export const DiscoverProfileSummarySchema = z.object({
  ...DiscoverUsageFields,
  id: z
    .string()
    .describe(
      "This profile row's id. A slug can be held by more than one row, so the id is what tells two same-slug rows apart."
    ),
  slug: z.string(),
  displayName: z.string(),
  scope: z
    .enum(["pod", "workspace"])
    .describe(
      "PLACEMENT (from entityScope): pod = entities visible in all workspaces; workspace = scoped to one. NOTE: this is placement, not visibility — the who-can-see axis is `visibility`."
    ),
  visibility: z
    .enum(["system", "shared", "workspace", "user"])
    .optional()
    .describe(
      "VISIBILITY (from the profile's scope column): who can use this profile type. Distinct from `scope` above, which is placement."
    ),
  description: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  profileKind: ProfileKindSchema.optional(),
  applicableKinds: ApplicableKindsSchema,
  relevance: KindRelevanceSchema,
});

/**
 * One declared link of a kind (`profile_relations`, founder decision D2): which
 * kind it may link to, by which relation type, in which direction.
 */
const DiscoverKindLinkSchema = z.object({
  relationType: z
    .string()
    .describe(
      "The relation type's slug (one of `relationTypes[].slug`): what `create relation --type` takes."
    ),
  direction: z
    .enum(["outgoing", "incoming"])
    .describe(
      "`outgoing` = this kind is the link's source; `incoming` = its target."
    ),
  kind: z.string().describe("The kind at the other end (its slug)."),
  property: z
    .string()
    .optional()
    .describe(
      "The source kind's property whose value creates this link, when one backs it."
    ),
  cardinality: z
    .string()
    .optional()
    .describe("The declared cardinality (e.g. `many-to-one`), when declared."),
});

/** Full tier — includes property schemas + create command. */
const DiscoverProfileSchema = z.object({
  id: z
    .string()
    .describe(
      "This profile row's id. A slug can be held by more than one row, so the id is what tells two same-slug rows apart."
    ),
  slug: z.string(),
  displayName: z.string(),
  scope: z
    .enum(["pod", "workspace"])
    .describe(
      "PLACEMENT (from entityScope): pod = entities visible in all workspaces; workspace = scoped to one. NOTE: this is placement, not visibility — the who-can-see axis is `visibility`."
    ),
  visibility: z
    .enum(["system", "shared", "workspace", "user"])
    .optional()
    .describe(
      "VISIBILITY (from the profile's scope column): who can use this profile type. Distinct from `scope` above, which is placement."
    ),
  description: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  profileKind: ProfileKindSchema.optional(),
  applicableKinds: ApplicableKindsSchema,
  relevance: KindRelevanceSchema,
  properties: z.array(DiscoverPropertySchema),
  links: z
    .array(DiscoverKindLinkSchema)
    .optional()
    .describe(
      "Which kinds this kind may link to, by which relation type, both directions (its declared `profile_relations`, founder decision D2). Only links whose relation type resolves at this lens and whose other kind the caller sees (for a key bounded by a grant: reads). Absent = withheld or unreadable (see `linksError` / `relationTypesWithheld`); [] = none declared."
    ),
  schemaUnavailable: z
    .object({
      reason: z.literal("slug-resolves-to-another-row"),
      resolvedProfileId: z.string(),
      hint: z.string(),
    })
    .optional()
    .describe(
      "Present when this row's schema could not be read by its own identity at this lens. `properties` is then EMPTY BY WITHHOLDING, not because the type has none."
    ),
  slugWritesTo: z
    .object({
      reason: z.literal("slug-resolves-to-another-row"),
      profileId: z.string(),
      hint: z.string(),
    })
    .optional()
    .describe(
      "Present when `properties` is this row's own schema but a write that names this slug at this lens lands on ANOTHER row (`profileId`) and is validated against that row's schema instead."
    ),
  createCommand: z
    .string()
    .optional()
    .describe(
      "Ready-to-run CLI command template for this profile. ABSENT when `schemaUnavailable` or `slugWritesTo` is set: a create command for a type whose schema this response could not show — or whose slug writes to another row — invites exactly the blind write those markers exist to prevent."
    ),
  /**
   * NOT populated on this FULL tier — the usage fields (`entityCount`,
   * `lastActivityAt`, `rank`, `origin`) ride on the SUMMARY tier, read through
   * the one aggregate (`services/discover/usage-aggregate.ts`). The full tier
   * is the per-write schema read (Raycast create/update call it with
   * `profileSlugs` before every write), so it does not pay for the aggregate.
   * Absent here means "not measured", never "0 entities".
   */
  entityCount: z.number().int().nonnegative().optional(),
});

/**
 * The relation types that resolve under the request's lens — the SAME read
 * `relations.create` rejects an unknown slug against, so `create_relation`
 * below can be filled from this list. Base layer (`workspaceId: null`) plus the
 * requested workspace's own defs.
 */
const DiscoverRelationTypeSchema = z.object({
  slug: z.string(),
  displayName: z.string(),
  description: z.string().nullable(),
  isDirectional: z.boolean(),
  inverseLabel: z.string().nullable(),
  workspaceId: z.string().nullable(),
});

const DiscoverRelationTypeFields = {
  relationTypes: z.array(DiscoverRelationTypeSchema).optional(),
  /** Present INSTEAD of `relationTypes` when the read failed — never an empty list. */
  relationTypesError: z.string().optional(),
  /**
   * Present INSTEAD of `relationTypes` (and every kind's `links`) when the
   * caller's grant does not read the relation vocabulary in this space
   * (`relation.read` or `relation_def.read`): withheld, never an empty list.
   */
  relationTypesWithheld: z.string().optional(),
};

const DiscoverResponseSchema = z
  .object({
    ...DiscoverRelationTypeFields,
    profiles: z.array(DiscoverProfileSchema),
    /** Present INSTEAD of every profile's `links` when their read failed. */
    linksError: z.string().optional(),
    /** Present when `relevance` could not be read: no row carries it. */
    relevanceError: z.string().optional(),
    commands: z.record(z.string(), z.string()),
    hint: z.string(),
  })
  .openapi("DiscoverResponse");

export const DiscoverSummaryResponseSchema = z
  .object({
    ...DiscoverRelationTypeFields,
    profiles: z.array(DiscoverProfileSummarySchema),
    /** The order `profiles` is in: `usage` (default) or `name`. */
    sort: z.enum(["usage", "name"]),
    groups: z.array(ProfileGroupSchema).optional(),
    /**
     * Present INSTEAD of the usage fields + `groups` when the usage read
     * failed. Rows are then in `name` order — never ranked on zero counts.
     */
    usageError: z.string().optional(),
    /** Present when `relevance` could not be read: no row carries it. */
    relevanceError: z.string().optional(),
    commands: z.record(z.string(), z.string()),
    hint: z.string(),
  })
  .openapi("DiscoverSummaryResponse");

/**
 * THE one refusal a key bounded by a grant gets from this door, whatever the
 * cause: a space its grant does not reach, a space the person cannot read, no
 * space named and no pod-wide read. Constant text: never the asked id, never
 * the read's own error (security review S3).
 */
export const DISCOVER_GRANT_REFUSAL = {
  error:
    "This key's grant does not let it read the schema here. Nothing was read: this is a refusal, not an empty schema. Name a space the grant reaches (`workspaceId`); the person can widen this access in pod admin.",
  code: "GRANT_SCHEMA_NOT_REACHED",
} as const;

export function registerDiscoverRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "get",
    path: "/discover",
    tags: ["System"],
    summary: "Runtime discovery — profiles + command tree",
    description:
      "Returns entity profiles with property schemas and the CLI command tree. " +
      "AI agents call this once at session start for ground-truth schema instead of relying on static skill descriptions. " +
      "Pass ?summary=true for a lighter tier (no property schemas; rows ranked by usage with entityCount / lastActivityAt / rank / origin; ?sort=name for alphabetical; ?groups=origin adds top-level groups), then pass ?profileSlugs=task,person to load schemas only for the profiles you need.",
    request: { query: DiscoverQuerySchema },
    responses: {
      200: { description: "Discovery payload", schema: DiscoverResponseSchema },
      400: { description: "Invalid query param", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.get("/discover", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const query = DiscoverQuerySchema.safeParse({
      userId: c.req.query("userId"),
      workspaceId: c.req.query("workspaceId"),
      summary: c.req.query("summary"),
      profileSlugs: c.req.query("profileSlugs"),
      sort: c.req.query("sort"),
      groups: c.req.query("groups"),
      fill: c.req.query("fill"),
    });
    if (!query.success) {
      return c.json(
        {
          error:
            "userId is required; workspaceId is optional, profileSlugs must be a comma-separated list of profile slugs when supplied, sort must be usage or name, and groups must be origin",
        },
        400
      );
    }
    const { userId, workspaceId, profileSlugs } = query.data;
    const summary = query.data.summary === "true";
    const wantsFill = query.data.fill === "true";
    const selectedSlugs = profileSlugs
      ? [...new Set(profileSlugs.split(",").map((slug) => slug.trim()))]
      : undefined;

    // ── The grant (founder decision D3) ────────────────────────────────────
    // A key that reads every kind unbounded gets the whole answer, as before.
    // Any other fenced key (a pod app pinned to spaces, a kind-limited key)
    // is answered only what it reads: in the space it names (its spaces
    // scopes reaching it, plus its pod-wide reads there), or with no space the
    // base lens (its pod-wide reads only). Never a pod-wide list or count.
    // Every refusal says the SAME thing (security review S3: no oracle on
    // whether a space exists or the person belongs to it).
    const grant = getRequestGrant();
    const fenced = isFencedGrant(grant);
    const narrowed = fenced && !grantBoundsDoor(READS("entity"), grant!);
    let reach: ReturnType<typeof discoverGrantReach> | undefined;
    if (narrowed) {
      reach = discoverGrantReach(grant!, workspaceId ?? null);
      if (!reach.reachesSpace) return c.json(DISCOVER_GRANT_REFUSAL, 403);
      // A grant never reads past its person: a space they cannot read (left,
      // never joined) is refused with the SAME answer as one the grant does
      // not reach, so the refusal tells nothing about the space (S3).
      if (
        workspaceId &&
        !(
          await getUserAccessibleWorkspaceIds(c.get("userId") as string)
        ).includes(workspaceId)
      )
        return c.json(DISCOVER_GRANT_REFUSAL, 403);
    }
    /**
     * A kind (or role) this caller may be shown. Under a grant, a person's own
     * kind (`scope: user`) only when the grant names it: `entity.read` reads
     * the space's kinds, never the person's private ones (review N2).
     */
    const kindReadable = (p: {
      slug: string;
      profileKind?: string | null;
      scope?: string | null;
    }) =>
      !reach ||
      ((p.profileKind ?? "kind") === "role"
        ? reach.roles
        : reach.kinds === "all"
          ? p.scope !== "user"
          : reach.kinds.has(p.slug));
    /** A kind slug named INSIDE a readable row (a target, a role's kinds). */
    const slugReadable = (slug: unknown) =>
      !reach ||
      (typeof slug === "string" &&
        (reach.kinds === "all" || reach.kinds.has(slug)));
    /**
     * Under a grant, a property never names a kind the grant does not read
     * (review S1): its target, in the projection, its `uiHints` and its
     * `constraints`, is dropped instead.
     */
    const hideUnreadableTargets = <
      P extends {
        targetProfileSlug?: string;
        uiHints?: Record<string, unknown>;
        constraints?: Record<string, unknown>;
      },
    >(
      prop: P
    ): P => {
      if (!reach) return prop;
      const out = { ...prop };
      if (out.targetProfileSlug && !slugReadable(out.targetProfileSlug))
        delete out.targetProfileSlug;
      if (
        out.uiHints?.linkedProfileSlug !== undefined &&
        !slugReadable(out.uiHints.linkedProfileSlug)
      ) {
        const { linkedProfileSlug: _hidden, ...rest } = out.uiHints;
        out.uiHints = rest;
      }
      // A link to several kinds lists each: an unreadable one is dropped from
      // the list, the rest are kept.
      if (Array.isArray(out.uiHints?.linkedProfileSlugs)) {
        const { linkedProfileSlugs: many, ...rest } = out.uiHints;
        const readable = (many as unknown[]).filter(
          (s) => typeof s === "string" && slugReadable(s)
        );
        out.uiHints = readable.length
          ? { ...rest, linkedProfileSlugs: readable }
          : rest;
      }
      if (
        out.constraints?.targetProfileSlug !== undefined &&
        !slugReadable(out.constraints.targetProfileSlug)
      ) {
        const { targetProfileSlug: _hidden, ...rest } = out.constraints;
        out.constraints = rest;
      }
      return out;
    };
    /** A role's applicable kinds, under a grant only the ones it reads. */
    const readableKinds = (kinds: string[] | null | undefined) =>
      kinds && reach ? kinds.filter(slugReadable) : (kinds ?? null);
    // The relation vocabulary (and each kind's links): a fenced key needs
    // `relation.read` or `relation_def.read` (in the space, when narrowed).
    const relationsReadable = !fenced
      ? true
      : reach
        ? reach.relations
        : grantHoldsAction(grant!, "relation", "read") ||
          grantHoldsAction(grant!, "relation_def", "read");

    try {
      const caller = await getCaller(c, { userId, workspaceId });

      const profilesRaw = await caller.profiles.listProfiles({
        userId,
        ...(workspaceId ? { workspaceId } : {}),
        ...(selectedSlugs ? { profileSlugs: selectedSlugs } : {}),
      });

      // tRPC returns wrapped shapes: { profiles: [...] } and { propertyDefs: [...] }
      const profiles = (Array.isArray(profilesRaw)
        ? profilesRaw
        : ((profilesRaw as unknown as { profiles: unknown[] }).profiles ??
          [])) as unknown as {
        id: string;
        slug: string;
        displayName: string;
        description?: string | null;
        entityScope?: string;
        // Visibility axis (who can use the type) — distinct from entityScope
        // (placement), which feeds discover's `scope` field.
        scope?: string | null;
        // The owning workspace for a workspace-scoped row — what `origin` names.
        workspaceId?: string | null;
        // Stored provenance (`profiles.origin`, PROFILE_ORIGINS).
        origin?: string | null;
        icon?: string | null;
        uiHints?: unknown;
        profileKind?: "kind" | "role";
        applicableKinds?: string[] | null;
      }[];

      // Under a grant, only the kinds it reads: everything below (schemas,
      // counts, fill, links) is computed over this list, never the full one.
      const readableProfiles = (
        selectedSlugs
          ? profiles.filter((profile) => selectedSlugs.includes(profile.slug))
          : profiles
      ).filter(kindReadable);

      // How each kind matters to the named space: labelled over what the grant
      // left, in the read's own order (`sort` says what order the rows are in).
      const { profiles: selectedProfiles, relevanceError } =
        await withKindRelevance(
          { userId: c.get("userId") as string },
          workspaceId ?? null,
          readableProfiles
        );

      // Relation vocabulary for this lens. A failed read is surfaced as
      // `relationTypesError`, never folded into an empty list.
      const relationTypes: {
        relationTypes?: Awaited<ReturnType<typeof listEffectiveRelationTypes>>;
        relationTypesError?: string;
        relationTypesWithheld?: string;
      } = !relationsReadable
        ? {
            relationTypesWithheld:
              "This key's grant does not read relations in this space (relation.read or relation_def.read): the relation types and each kind's links are withheld.",
          }
        : await getDb()
            .then((database) =>
              listEffectiveRelationTypes(database, workspaceId ?? null)
            )
            .then(
              (types) => ({ relationTypes: types }),
              (err: unknown) => {
                logger.error({ err }, "discover: relation types read failed");
                return {
                  relationTypesError: `Relation types could not be read: ${err instanceof Error ? err.message : String(err)}`,
                };
              }
            );

      // ── Summary tier: slugs + displayNames + scopes + description + icon +
      // usage (entityCount / lastActivityAt / rank) + origin, no property
      // schemas. Rows are ranked by usage unless ?sort=name. ──
      if (summary) {
        const sort = query.data.sort ?? "usage";
        const baseRow = (p: (typeof selectedProfiles)[number]) => ({
          id: p.id,
          slug: p.slug,
          displayName: p.displayName,
          scope: (p.entityScope === "workspace" ? "workspace" : "pod") as
            "pod" | "workspace",
          visibility: (p.scope ?? undefined) as
            "system" | "shared" | "workspace" | "user" | undefined,
          description: resolveProfileDescription(p),
          icon: resolveProfileIcon(p),
          profileKind: p.profileKind ?? "kind",
          applicableKinds: readableKinds(p.applicableKinds),
          ...(p.relevance ? { relevance: p.relevance } : {}),
        });
        const byName = (
          a: { displayName: string },
          b: { displayName: string }
        ) => a.displayName.localeCompare(b.displayName);

        // Usage is floored on the AUTHENTICATED owner — `c.get("userId")`, the
        // same identity `getCaller` lists profiles as — never the query's
        // legacy `userId`, which would let a key rank another user's data.
        // A failed read is reported as `usageError`; rows then fall back to
        // name order WITHOUT usage fields, never ranked on invented zeros.
        let ranking:
          Awaited<ReturnType<typeof rankProfilesByUsage>> | undefined;
        let usageError: string | undefined;
        try {
          ranking = await rankProfilesByUsage({
            userId: c.get("userId") as string,
            workspaceId,
            profiles: selectedProfiles,
          });
        } catch (err) {
          logger.error({ err }, "discover: usage read failed");
          // The cause is logged above; the client gets a stable, non-leaking message.
          usageError = "Usage could not be read; rows are in name order.";
        }

        /** Under a grant, an origin never names a space it does not reach. */
        const reachedOrigin = <
          O extends {
            workspaceId?: string;
            templateId?: string;
            packageSlug?: string;
          },
        >(
          origin: O
        ): O => {
          if (
            !reach ||
            !origin?.workspaceId ||
            origin.workspaceId === workspaceId
          )
            return origin;
          const {
            workspaceId: _ws,
            templateId: _t,
            packageSlug: _p,
            ...rest
          } = origin;
          return rest as O;
        };
        const summaryProfiles = ranking
          ? ranking.ranked.map((r) => ({
              ...baseRow(r.profile as (typeof selectedProfiles)[number]),
              entityCount: r.entityCount,
              // Compact: omitted when the kind has no activity at all.
              ...(r.lastActivityAt ? { lastActivityAt: r.lastActivityAt } : {}),
              rank: r.rank,
              origin: reachedOrigin(r.origin),
            }))
          : selectedProfiles.map(baseRow);
        if (!ranking || sort === "name") summaryProfiles.sort(byName);

        return c.json({
          profiles: summaryProfiles,
          sort: ranking ? sort : "name",
          ...(!ranking
            ? { usageError }
            : query.data.groups === "origin"
              ? {
                  // Under a grant, never a group naming a space it does not
                  // reach (review N1).
                  groups: reach
                    ? ranking.groups.filter(
                        (g) =>
                          !g.key.startsWith("workspace:") ||
                          g.key === `workspace:${workspaceId}`
                      )
                    : ranking.groups,
                }
              : {}),
          ...(relevanceError ? { relevanceError } : {}),
          ...relationTypes,
          commands: {
            discover: "synap discover --json",
            orient: "synap orient --json",
          },
          hint: "Summary tier — no property schemas; rows ranked by use (rank 1 = most used; ?sort=name for alphabetical; ?groups=origin adds groups that reference rows by id). Call /discover?profileSlugs=task,person for full property detail + create commands only for the profiles you intend to use.",
        });
      }

      // ── Full tier: effective schemas + create commands ──
      // Read each selected profile through the SAME resolution service used by
      // validation. This includes inherited required/default metadata and only
      // the explicit workspace's overlays. An absent workspace is the base
      // lens, not an unfiltered/admin read.
      const schemaByProfileId = new Map<string, RowSchema>();
      await Promise.all(
        selectedProfiles.map(async (profile) => {
          schemaByProfileId.set(
            profile.id,
            await resolveRowSchema(
              profile,
              async (identifier) =>
                (await caller.profiles.getProfile({
                  userId,
                  ...(workspaceId ? { workspaceId } : {}),
                  identifier,
                })) as unknown as RowSchemaFetchResult
            )
          );
        })
      );

      // Opt-in fill, measured through THE aggregate (`loadProfileFill` →
      // `loadEntityUsage` + `loadPropertyFill`, one owner-private floor).
      // A FAILED read leaves the profile OUT of this map, so its properties
      // carry no `fill` key at all — unmeasured, never a fabricated zero.
      const fillByProfileId = new Map<string, ProfileFill>();
      if (wantsFill) {
        // The AUTHENTICATED owner, as the usage read below, never the query's
        // legacy `userId` (security review B2: a key could otherwise measure
        // another user's floor and spaces).
        const authUserId = c.get("userId") as string;
        const accessible = await getUserAccessibleWorkspaceIds(authUserId);
        const lens = workspaceId
          ? accessible.filter((id) => id === workspaceId)
          : accessible;
        await Promise.all(
          selectedProfiles.map(async (p) => {
            try {
              fillByProfileId.set(
                p.id,
                await loadProfileFill({
                  userId: authUserId,
                  profileId: p.id,
                  ...(workspaceId ? { workspaceId } : {}),
                  workspaceIds: lens,
                })
              );
            } catch (err) {
              logger.error(
                { err, profileId: p.id },
                "discover: property fill read failed"
              );
            }
          })
        );
      }

      // Each kind's declared links (founder decision D2), in ONE batched
      // read. A failed read is `linksError`, never an empty list per kind.
      // Under a grant: only with the relation vocabulary, and only links whose
      // other kind it reads (a kind it may not read is never named here).
      let linksByProfileId: Map<string, DiscoverKindLink[]> | undefined;
      let linksError: string | undefined;
      if (relationsReadable) {
        try {
          linksByProfileId = await loadKindLinks({
            userId: c.get("userId") as string,
            workspaceId: workspaceId ?? null,
            profileIds: selectedProfiles.map((p) => p.id),
            ...(reach ? { otherEndReadable: kindReadable } : {}),
          });
        } catch (err) {
          logger.error({ err }, "discover: kind links read failed");
          linksError = "Links could not be read.";
        }
      }

      const discoveredProfiles = selectedProfiles.map((p) => {
        const rowSchema = schemaByProfileId.get(p.id);
        const defs =
          rowSchema?.status === "resolved" ? rowSchema.effectiveProperties : [];
        const profileFill = fillByProfileId.get(p.id);
        const projected = defs.map((d) =>
          toDiscoverProperty(
            d,
            profileFill
              ? {
                  // A key nobody has filled has no group in the lateral — read
                  // as 0, which is only safe because sampleSize is independent.
                  filled: profileFill.filledBySlug.get(String(d.slug)) ?? 0,
                  sampleSize: profileFill.sampleSize,
                }
              : undefined
          )
        );
        // Under a grant, never a slug of a kind it does not read (review S1).
        const properties = projected.map(hideUnreadableTargets);

        const propExample =
          properties.length > 0
            ? ` --props '{"${properties[0].slug}":"value"}'`
            : "";
        const slugWritesToProfileId =
          rowSchema?.status === "resolved"
            ? rowSchema.slugResolvesToProfileId
            : undefined;
        return {
          id: p.id,
          slug: p.slug,
          displayName: p.displayName,
          scope: (p.entityScope === "workspace" ? "workspace" : "pod") as
            "pod" | "workspace",
          visibility: (p.scope ?? undefined) as
            "system" | "shared" | "workspace" | "user" | undefined,
          description: resolveProfileDescription(p),
          icon: resolveProfileIcon(p),
          profileKind: p.profileKind ?? "kind",
          applicableKinds: readableKinds(p.applicableKinds),
          ...(p.relevance ? { relevance: p.relevance } : {}),
          properties,
          ...(linksByProfileId
            ? { links: linksByProfileId.get(p.id) ?? [] }
            : {}),
          ...(rowSchema?.status === "unavailable"
            ? {
                schemaUnavailable: {
                  reason: "slug-resolves-to-another-row" as const,
                  resolvedProfileId: rowSchema.resolvedProfileId,
                  hint: "Another profile row (resolvedProfileId) wins this slug at this lens, and this row could not be read by its own id here, so its properties are withheld instead of being shown from that other row. Do not create entities of this type from this response. If this profile is shared with a workspace, a request with that workspaceId may be able to read it.",
                },
              }
            : {}),
          ...(slugWritesToProfileId
            ? {
                slugWritesTo: {
                  reason: "slug-resolves-to-another-row" as const,
                  profileId: slugWritesToProfileId,
                  hint: "These properties are this row's own, but a write that names this slug at this lens (capture `profileSlug`, `synap create entity --profile`) lands on profile `profileId` and is validated against ITS schema. Pass a workspaceId whose lens resolves this slug to this row before writing this type.",
                },
              }
            : {}),
          // Withheld row, or a slug that writes elsewhere ⇒ no create command:
          // handing an agent a ready-to-run create that cannot land on the
          // schema shown is the blind write both markers exist to prevent.
          ...(rowSchema?.status === "unavailable" || slugWritesToProfileId
            ? {}
            : {
                createCommand: `synap create entity --profile ${p.slug} --name "<title>"${propExample} --json`,
              }),
        };
      });

      return c.json({
        profiles: discoveredProfiles,
        ...(linksError ? { linksError } : {}),
        ...(relevanceError ? { relevanceError } : {}),
        ...relationTypes,
        commands: {
          discover: "synap discover --json",
          orient: "synap orient --json",
          create_entity:
            'synap create entity --profile <slug> --name <title> [--props \'{"key":"value"}\'] --json',
          get_entity: "synap get entity <id> --json",
          list_entities:
            "synap list entities [--profile <slug>] [--workspace <id>] --json",
          update_entity:
            'synap set entity <id> --props \'{"key":"value"}\' --json',
          search:
            "synap search <query> [--type entity|doc] [--workspace <id>] --json",
          remember: "synap remember <fact> --json",
          recall:
            "synap recall <query> [--structured] [--type gotcha|lesson|decision|reference] --json",
          capture:
            "synap capture --type <gotcha|lesson|decision|reference> --claim <text> [--why <text>] [--tags <csv>] --json",
          list_workspaces: "synap list workspaces --json",
          create_relation:
            "synap create relation --source <id> --target <id> --type <relationTypes[].slug> --json",
        },
        hint: "Use `createCommand` per profile as a template. Start with `summary=true`, then pass `profileSlugs` for only the schemas you need. Call `synap discover --profiles` to see only profiles, `--commands` for only the command tree.",
      });
    } catch (err) {
      logger.error({ err }, "discover failed");
      const status = httpStatusForTrpcError(err);
      // Under a grant, a refusal from the reads (a space the person is not a
      // member of, a profile not found) is THE refusal: same body.
      if (reach && (status === 403 || status === 404))
        return c.json(DISCOVER_GRANT_REFUSAL, 403);
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        status
      );
    }
  });
}
