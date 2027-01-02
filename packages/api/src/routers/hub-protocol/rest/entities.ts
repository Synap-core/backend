/**
 * Hub Protocol REST — entities
 *
 * Mount order matters here: GET /entities must come before GET /entities/:id,
 * and GET /entities/:id/connections must come before GET /entities/:id, so the
 * Hono first-match router resolves correctly. The original file's order is
 * preserved exactly.
 *
 * Routes are wired via `app.openapi(routeDef, handler)` so request bodies /
 * params / query strings are validated against the per-route Zod schema BEFORE
 * the handler runs. Validation failures bubble up through the `defaultHook` set
 * on the parent `OpenAPIHono` (see hub-protocol-rest.ts).
 */

import { hubDoor } from "../../../access/door-rule.js";
import { sessionOfWrite } from "../_middleware/session.js";
import { TIME_READ_CAPS } from "@synap-core/types/cell-bridge";
import { DELETE_PACK_MAX_ITEMS } from "@synap-core/types/proposals/item-pack";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import {
  db,
  entities,
  profiles,
  workspaces,
  eq,
  and,
  isNull,
  getEffectiveFacets,
  loadFacetRowsBatch,
  listableEntityWhere,
  getRequestGrant,
} from "@synap/database";
import {
  entityListOutsideGrant,
  entityListOutsideMessage,
  isFencedGrant,
} from "../../../access/grant-door-fence.js";
import { inArray } from "drizzle-orm";
import { storage } from "@synap/storage";
import { ownerPrivateVisibleWhere } from "../../../utils/user-visible-where.js";
import {
  ENTITIES_LEAN_NOTE,
  projectLeanEntityList,
  leanListedUnderRole,
} from "../../../services/entity-lean-list.js";
import {
  compareListedEntities,
  lastInteractionWindowWhere,
  parseEntityListSort,
} from "../../../utils/entity-list-sort.js";
import { accessScopeWhere } from "../../../utils/project-scope.js";
import { resolveFacetVisibilityScope } from "../../../utils/workspace-membership.js";
import {
  MAX_LINKED_FILES_PER_ROW,
  loadLinkedFileRefs,
} from "../../../utils/stored-file-access.js";
import { ENTITY_LIST_MAX_FILTERS } from "../../../utils/entity-list-filters.js";
import {
  MAX_RELATIONS_PER_ROW,
  MAX_RELATION_TYPE_FILTER,
  loadRowLinks,
  parseCommaList,
} from "../../../services/links/relation-ends.js";
import { parseEntityListFiltersInput } from "../../../utils/entity-list-filters-input.js";

import {
  uploadBufferAsFileEntity,
  MAX_FILE_SIZE,
  isAllowedMimeType,
  maxBufferedUploadBytes,
  mimeTypeNotAllowedMessage,
  parseUploadEntityFields,
  readableFileEntity,
  signFileEntityUrl,
  type UploadEntityFields,
} from "../../file-upload.js";
import {
  transcribeStoredMedia,
  type TranscribeStoredMediaResult,
} from "../../../services/media-copy/transcribe-stored-media.js";
import {
  requestPresignedUpload,
  storeDocumentFromPresignedUpload,
  parsePresignedUploadKey,
} from "../../file-upload-presign.js";
import {
  createGovernedFileEntityFromBuffer,
  createGovernedFileEntityForStoredDocument,
  assertUploadPropertiesAskFree,
  type GovernedFileEntityResult,
} from "../../create-governed-file-entity.js";
import { checkHubRateLimit } from "../../../utils/hub-protocol-rate-limit.js";
import { relationsRouter } from "../../relations.js";
import { resolveCaptureActorUserId } from "../../../services/capture-agent/resolve-capture-actor.js";
import {
  buildCreateEntityReceipt,
  titleSourceFromProperties,
} from "../write-receipt.js";
import { createHubProtocolCallerContext } from "../utils.js";
import { COUNT_MAX_PROFILE_SLUGS } from "../../list-door-limits.js";
import {
  retrieve,
  hybridRecall,
  type ProfileCatalogEntry,
  toProfileCatalogEntry,
} from "../../../services/retrieval/index.js";
import {
  storeEntitySourceBlob,
  SourceBlobTooLargeError,
  SourceBlobEmptyError,
  SOURCE_BLOB_MAX_BYTES,
} from "../../../utils/store-entity-source-blob.js";
import {
  CreateEntityRequestSchema,
  CreateEntityResponseSchema,
  RawEntityRecordSchema,
  UpdateEntityRequestSchema,
  UpdateEntityResponseSchema,
  LifecycleConflictResponseSchema,
  WireEntityDetailSchema,
  WireListedEntitySchema,
  type WireListedEntity,
  entityToWire,
  entityToWireWithFacets,
} from "./_codecs/entity.js";
import {
  ErrorSchema,
  trpcErrorResponses,
  uuidQueryParam,
} from "./_codecs/_openapi.js";
import {
  actingUserIdFor,
  getCaller,
  getUserAccessibleWorkspaceIds,
  httpStatusForTrpcError,
  hasScope,
  isUuid,
  logger,
  resolveActingContext,
  resolveActorId,
  uuidPathParam,
  verifyWorkspaceReadAccess,
  type HubHono,
  type HubVariables,
  requireUuidParam,
} from "./_shared.js";
import { canWrite, userPrincipal } from "../../../access/door.js";
import { jsonGoverned } from "../proposal-response.js";
import { getConfinedWorkspace } from "../confine-workspace.js";
import { partialSearchNotice } from "../../../services/knowledge/synthesize.js";
import {
  limitEnhanceOfError,
  recordLimit,
} from "../../../services/access-requests/limit-enhance.js";
import {
  moveHoldArgs,
  moveHoldInputShape,
} from "../../../services/lifecycle/hold-input.js";

/** What a recall says when its vector half did not answer; else nothing. */
const partialSearch = async (
  vectorDown: boolean,
  asked: Parameters<typeof partialSearchNotice>[1]
): Promise<{ notice?: string; degraded?: string[] }> => {
  const degraded = vectorDown ? ["semantic:vector-down"] : [];
  const notice = await partialSearchNotice(degraded, asked, "hub");
  return notice ? { notice, degraded } : {};
};
const partialSearchSchema = {
  notice: z.string().optional(),
  degraded: z.array(z.string()).optional(),
};

/** The shallow `impact` block attached to an update response (additive). */
interface UpdateImpactBlock {
  /** Immediate relation neighbours of the updated entity (ids + names + relation). */
  neighbors: Array<{
    id: string;
    name: string | null;
    relation: string;
  }>;
  /** Total immediate neighbours (may exceed `neighbors.length` if capped). */
  total: number;
}

/**
 * Fetch the updated entity's IMMEDIATE relation neighbours (one hop) via the
 * existing getConnections read — no new traversal. Returns `undefined` on any
 * failure so the update is never blocked.
 */
async function buildUpdateImpact(params: {
  scopes: string[];
  userId: string;
  workspaceId: string | null;
  entityId: string;
}): Promise<UpdateImpactBlock | undefined> {
  try {
    const ctx = await createHubProtocolCallerContext(
      params.userId,
      params.scopes,
      params.workspaceId ?? undefined
    );
    const caller = relationsRouter.createCaller(
      ctx as Parameters<typeof relationsRouter.createCaller>[0]
    );
    const result = await caller.getConnections({
      entityId: params.entityId,
      limit: 50,
    });

    const neighbors = result.connections.map((conn) => ({
      id: conn.entityId,
      name: (conn.entity?.title as string | null | undefined) ?? null,
      relation: conn.relationType ?? conn.label,
    }));

    return { neighbors, total: result.counts.total };
  } catch (err) {
    logger.warn(
      { err, entityId: params.entityId },
      "buildUpdateImpact failed (impact omitted)"
    );
    return undefined;
  }
}

/** Response header naming a scope=all read where some lenses failed. */
export const PARTIAL_HEADER = "X-Synap-Partial";
/** Deepest `offset + limit` a scope=all merge asks of each lens. */
const SCOPE_ALL_MAX_WINDOW = 5000;
/**
 * How many top matches a FENCED key's `q` search ranks before its grant drops
 * what it does not read (the most `search.search` serves in one page). An
 * in-grant match ranked below this window is not returned: the `q`
 * description says so.
 */
export const GRANT_BOUNDED_SEARCH_WINDOW = 100;

/**
 * `includeWorkspace=true` (APP-ACCESS plan §3 R3): the names of exactly these
 * spaces, the spaces of the rows a list returned. Never a membership read:
 * the caller already reads those rows, so the label is the only new fact. A
 * failed read throws (the route answers 500), never an empty map that would
 * draw every row as "space unknown".
 */
async function loadWorkspaceNames(
  workspaceIds: readonly string[]
): Promise<Map<string, string>> {
  const ids = [...new Set(workspaceIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaces)
    .where(inArray(workspaces.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/**
 * `/files` placement pin. `targetWorkspaceId` = the caller EXPLICITLY chose
 * where the entity lives (`synap upload --workspace`), so it is passed to
 * `entities.create` as rung 1; a bare `workspaceId` stays a context signal
 * (D1: a pod-scope `file` lands pod-wide). Both given and different = 400.
 */
function resolveWorkspacePin(
  body: Record<string, unknown>,
  workspaceId: string | undefined
):
  | { workspaceId: string | undefined; pinWorkspace: boolean }
  | { error: string } {
  const target =
    typeof body["targetWorkspaceId"] === "string" && body["targetWorkspaceId"]
      ? (body["targetWorkspaceId"] as string)
      : undefined;
  if (!target) return { workspaceId, pinWorkspace: false };
  if (workspaceId && workspaceId !== target) {
    return { error: "workspaceId and targetWorkspaceId disagree" };
  }
  return { workspaceId: target, pinWorkspace: true };
}

/**
 * A fenced key's list that its grant cannot reach at all (another space, a
 * kind it does not read) is REFUSED, never answered `200 []`: an empty list
 * is a fact about the data, a refusal is a fact about the key (finding
 * 88167026). `null` when the list may go on to the floor, which narrows it.
 */
function refuseListOutsideGrant(
  c: Context<{ Variables: HubVariables }>,
  query: { profileSlug?: string; workspaceId?: string | null }
) {
  const grant = getRequestGrant();
  if (!grant || !isFencedGrant(grant)) return null;
  const refusal = entityListOutsideGrant(grant, query);
  if (!refusal) return null;
  return c.json(
    {
      error: entityListOutsideMessage(refusal),
      code: "GRANT_LIST_OUTSIDE",
      missing: [refusal.missing],
    },
    403
  );
}

/** The `/files` doors' governed answer — one shape for buffered + presigned. */
function respondGovernedFile(
  c: Context<{ Variables: HubVariables }>,
  result: GovernedFileEntityResult
) {
  // Proposed (stricter policy): return the reviewable handle.
  if (result.status === "proposed") {
    return jsonGoverned(c, {
      documentId: result.documentId,
      proposalId: result.proposalId,
      status: "proposed" as const,
      reviewUrl: result.reviewUrl,
    });
  }
  // Auto-approved: same `{ fileEntityId, documentId }` shape as before.
  return c.json(
    { fileEntityId: result.fileEntityId, documentId: result.documentId },
    200
  );
}

/** Each `transcribeStoredMedia` failure → its HTTP answer (`code` = the failure). */
const TRANSCRIBE_FAILURE: Record<
  Extract<TranscribeStoredMediaResult, { failed: string }>["failed"],
  { status: 404 | 413 | 415 | 422 | 502 | 503; error: string }
> = {
  not_found: { status: 404, error: "No stored file of yours to transcribe" },
  not_media: { status: 415, error: "Only audio or video can be transcribed" },
  too_large: {
    status: 413,
    error: "File is over the 20 MB transcription limit",
  },
  empty: { status: 422, error: "No speech was found in the file" },
  refused: { status: 422, error: "The transcription service refused the file" },
  not_configured: { status: 503, error: "No transcription service is set up" },
  unavailable: {
    status: 502,
    error: "The transcription service is unavailable; try again",
  },
};

/**
 * A list read with `projection=lean` (`GET /users/{userId}/entities` and
 * `GET /entities`): the lean rows of `projectLeanEntityList` and the note
 * that says what they leave out.
 */
const LeanEntityListSchema = z
  .object({
    projection: z.literal("lean"),
    entities: z.array(RawEntityRecordSchema),
    note: z.string(),
  })
  .openapi("LeanEntityList");

/** `GET /entities/counts`: one count per slug asked, or one total. */
const EntityCountsSchema = z
  .object({
    total: z
      .number()
      .int()
      .describe(
        "With no profileSlugs, how many things the list would return; with some, the sum of byProfile (a thing counted under two slugs counts twice)."
      ),
    byProfile: z.array(
      z.object({ profileSlug: z.string(), count: z.number().int() })
    ),
  })
  .openapi("EntityCounts");

/** `GET /entities/window`: the records dated in a window, across kinds. */
const TimeWindowMatchSchema = z.object({
  at: z.string().describe("ISO-8601 instant of the matched date."),
  field: z.string().describe("The property that matched."),
  role: z
    .enum(["at", "start", "end", "due"])
    .describe("What the date says: when it happens, starts, ends or is due."),
  via: z
    .enum(["kind", "role"])
    .describe(
      "kind = the record's own date; role = a date on one of its role facets."
    ),
  day: z
    .string()
    .optional()
    .describe("An all-day date: its day (YYYY-MM-DD); place it by day."),
  roleSlug: z.string().optional(),
  facetId: z.string().optional(),
  status: z.string().nullable().optional(),
  statusCategory: z.string().nullable().optional(),
});
const TimeWindowSpanEndSchema = z.object({
  at: z.string(),
  day: z.string().optional(),
  field: z.string(),
});
const TimeWindowSchema = z
  .object({
    from: z.string(),
    to: z.string(),
    items: z.array(
      z.object({
        id: z.string(),
        title: z.string().nullable(),
        kind: z.string(),
        workspaceId: z.string().nullable(),
        status: z.string().nullable(),
        statusCategory: z.string().nullable(),
        matched: z.array(TimeWindowMatchSchema),
        span: z
          .object({
            start: TimeWindowSpanEndSchema,
            end: TimeWindowSpanEndSchema,
          })
          .optional()
          .describe(
            "The record's start → end span when it covers the whole window (neither date inside)."
          ),
        properties: z.record(z.string(), z.unknown()).optional(),
        createdAt: z.string().optional(),
        updatedAt: z.string().optional(),
      })
    ),
    truncated: z
      .boolean()
      .describe(
        "More matches exist past `limit`: narrow the window or raise it."
      ),
    temporalFields: z
      .number()
      .int()
      .describe(
        "How many (kind or role, date field) pairs were looked at. 0 = no kind declares when its records happen."
      ),
  })
  .openapi("TimeWindow");

export function registerEntitiesRoutes(app: HubHono): void {
  // ── GET /users/:userId/entities ─────────────────────────────────────────
  const listUserEntitiesRoute = createRoute({
    method: "get",
    path: "/users/{userId}/entities",
    tags: ["Entities"],
    summary: "List entities for a user",
    description:
      "Returns the caller's entities, optionally filtered by profileSlug and " +
      "workspaceId. Without workspaceId it reads every workspace the caller " +
      "can read plus pod-wide entities; with one, that workspace (an archived " +
      "or non-member one is a 403). Pod-wide profiles are returned regardless " +
      "of workspaceId. `userId` must be the caller's own id or `me`; any other " +
      "id is a 403.",
    request: {
      params: z.object({
        userId: z.string().describe("The caller's own user id, or `me`."),
      }),
      query: z.object({
        profileSlug: z.string().optional(),
        type: z
          .string()
          .optional()
          .describe("Deprecated alias for profileSlug."),
        workspaceId: uuidQueryParam.optional(),
        projectId: uuidQueryParam
          .optional()
          .describe(
            "Project lens: only the project and what is filed into it."
          ),
        facetSlug: z
          .string()
          .optional()
          .describe(
            "Only entities carrying a live facet of this role (e.g. `client`)."
          ),
        limit: z.string().optional(),
        projection: z
          .enum(["full", "lean"])
          .optional()
          .describe(
            "full (default) = the array of whole rows. lean = an object " +
              "`{ projection: 'lean', entities, note }` whose rows carry id, " +
              "title, kind, status (+ statusCategory/statusLabel) and the " +
              "kind's selected properties, with `omitted` naming the keys " +
              "left out and `truncated` the full length of a cut field."
          ),
        fields: z
          .string()
          .optional()
          .describe(
            "With projection=lean: comma-separated property keys or columns " +
              "returned whole on every row (e.g. the keys a row listed in " +
              "`omitted`)."
          ),
        filters: z
          .string()
          .optional()
          .describe(
            "JSON array of view filters, ANDed, exactly as on `GET /entities` " +
              '(`[{"field":"properties.stage","operator":"equals","value":"won"}]`). ' +
              "A `properties.<slug>` clause needs `profileSlug`. Malformed " +
              "JSON, too many clauses, an unknown or secret property is a 400. " +
              "Only narrows what the caller reads."
          ),
        includeFacets: z
          .enum(["true", "false"])
          .optional()
          .describe(
            "`true` = each row also carries `facetSlugs` and `facets`, as on " +
              "`GET /entities`. Default `false`."
          ),
      }),
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description:
          "Array of entities, or with projection=lean the lean list object",
        content: {
          "application/json": {
            schema: z.union([
              z.array(RawEntityRecordSchema),
              LeanEntityListSchema,
            ]),
          },
        },
      },
      400: {
        description:
          "Malformed `filters` (unparseable JSON, too many clauses, a property " +
          "filter without profileSlug, an unknown or secret property).",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description:
          "Missing scope, a userId other than the caller's, or a workspace " +
          "the caller cannot use",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(listUserEntitiesRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    // The path id must be the caller — the identity the auth middleware
    // resolved (after its remaps: agent key → linked human, IS → operator).
    // `me` names that caller. Any other id is refused HERE: the read below
    // runs as the caller whatever the path says (`getCaller` ignores it), so
    // reading with a foreign id could only produce a wrong answer — it once
    // answered `/users/me/entities` with 200 `[]` (a failed lookup read as an
    // empty list).
    const callerId = c.get("userId") as string | undefined;
    const pathUserId = c.req.valid("param").userId;
    if (!callerId) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (pathUserId !== "me" && pathUserId !== callerId) {
      return c.json(
        {
          error:
            "userId does not match the authenticated identity — use your own id or `me`.",
        },
        403
      );
    }
    const userId = callerId;
    const query = c.req.valid("query");
    const profileSlug = query.profileSlug || query.type || undefined;
    const limit = query.limit;
    const workspaceId = query.workspaceId || null;
    const parsedUserFilters = parseEntityListFiltersInput(
      query.filters,
      profileSlug
    );
    if (!parsedUserFilters.ok) {
      return c.json({ error: parsedUserFilters.error }, 400);
    }
    const userFilters = parsedUserFilters.filters;
    const outside = refuseListOutsideGrant(c, { profileSlug, workspaceId });
    if (outside) return outside;
    try {
      // Listed under a ROLE, a lean row's status is that role's facet status:
      // the list loads the facet rows for it (`projectLeanEntityList`).
      const listedUnder =
        query.projection === "lean"
          ? await leanListedUnderRole(profileSlug)
          : undefined;
      // A workspaceId PINS the caller to it (podProcedure checks membership and
      // refuses an archived one: an explicit choice). Without one the caller
      // lens stays NULL, so `entities.list` resolves the USER FLOOR (every
      // readable workspace + pod-wide) — the same rule as GET /entities. It
      // used to pin `getUserAccessibleWorkspaceIds(userId)[0]`, the first row
      // of an UNORDERED read: an archived (or pod-visible, non-member) space
      // there refused the whole read with a 403, depending on row order.
      const caller = await getCaller(c, {
        workspaceId,
        userId,
      });
      const result = await caller.entities.getEntities({
        userId,
        workspaceId: workspaceId || undefined,
        profileSlug: profileSlug || undefined,
        limit: limit ? parseInt(limit, 10) : undefined,
        // Declared and forwarded: the Intelligence Service sends both
        // (`is-hub-client.ts` getEntities). Undeclared, zod stripped them and
        // a project- or role-narrowed ask answered for the whole floor.
        ...(query.projectId ? { projectId: query.projectId } : {}),
        ...(query.facetSlug ? { facetSlug: query.facetSlug } : {}),
        // Declared and forwarded like the two above: a filter this door
        // accepts and drops answers 200 with the whole list.
        ...(userFilters ? { filters: userFilters } : {}),
        ...(query.includeFacets === "true" || listedUnder
          ? { includeFacets: true }
          : {}),
        // This is the user-wide FLOOR read (the agent's door). `list` is
        // scoped-by-default, so without this a workspace lens drops pod-wide
        // profiles (person/company/contact live at workspace_id NULL) — which
        // is why "what people are in the CRM" returned 0 despite 122 people.
        // Honor this endpoint's documented contract: pod-wide returned regardless.
        includePodWide: true,
      });
      if (query.projection === "lean") {
        const fields = (query.fields ?? "")
          .split(",")
          .map((f) => f.trim())
          .filter(Boolean);
        return c.json(
          {
            projection: "lean" as const,
            entities: await projectLeanEntityList(
              result as unknown as Array<Record<string, unknown>>,
              {
                ...(fields.length > 0 ? { fields } : {}),
                ...(listedUnder ? { listedUnder } : {}),
              }
            ),
            note: ENTITIES_LEAN_NOTE,
          },
          200
        );
      }
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err, userId }, "getEntities failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never; // typed routes can't take a union status; every status it can return is declared via trpcErrorResponses
    }
  });

  // ── GET /entities/without-project/counts ────────────────────────────────
  // "Not in a project" — how many things are filed into no project, by kind.
  // The counts half of `GET /entities?withoutProject=true` (same conditions).
  const countWithoutProjectRoute = createRoute({
    method: "get",
    path: "/entities/without-project/counts",
    tags: ["Entities"],
    summary: "Count the things in no project, by kind",
    description:
      "Counts the caller's visible things filed into NO project, grouped by " +
      "kind (largest first). `total` is the sum of `byProfile` and equals " +
      "the total of GET /entities?withoutProject=true with no lens.",
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Counts by kind",
        content: {
          "application/json": {
            schema: z.object({
              total: z.number().int(),
              byProfile: z.array(
                z.object({ profileSlug: z.string(), count: z.number().int() })
              ),
            }),
          },
        },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Missing scope",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(countWithoutProjectRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId") as string;
    if (!userId) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    try {
      const caller = await getCaller(c, { workspaceId: null, userId });
      return c.json(await caller.entities.countWithoutProject({ userId }), 200);
    } catch (err) {
      logger.error(
        { err, userId },
        "GET /entities/without-project/counts failed"
      );
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never; // typed routes can't take a union status; every status it can return is declared via trpcErrorResponses
    }
  });

  // ── GET /entities/counts ────────────────────────────────────────────────
  // The badge door: how many things GET /entities would return, by kind or
  // role, with no row read. Static path, so it is registered before
  // GET /entities/:id.
  const countEntitiesRoute = createRoute({
    method: "get",
    path: "/entities/counts",
    tags: ["Entities"],
    summary: "Count the things a list would return",
    description:
      "Counts what `GET /entities` would return for the same filters, without " +
      "reading a row: the same read floor, lens and key grant, so a caller " +
      "never counts a thing it cannot list. With `profileSlugs` (kinds or " +
      `roles, at most ${COUNT_MAX_PROFILE_SLUGS}) one count per slug, in the ` +
      "order asked; without, one total. An unknown slug is a 404, never 0.",
    request: {
      query: z.object({
        profileSlugs: z
          .string()
          .optional()
          .describe(
            "Comma-separated kind or role slugs (`note,signal_item`). Omitted = one total over every kind."
          ),
        workspaceId: uuidQueryParam.optional(),
        projectId: uuidQueryParam.optional(),
        withoutProject: z.enum(["true", "false"]).optional(),
        includePodWide: z
          .enum(["true", "false"])
          .optional()
          .describe(
            "As on `GET /entities`: with a workspaceId, pod-wide things count too unless `false`."
          ),
        facetSlug: z.string().optional(),
        createdAfter: z.string().optional(),
        createdBefore: z.string().optional(),
        lastInteractionAfter: z.string().optional(),
        lastInteractionBefore: z.string().optional(),
        includeNever: z.enum(["true", "false"]).optional(),
        filters: z
          .string()
          .optional()
          .describe(
            "JSON array of view filters, as on `GET /entities`. A `properties.<slug>` clause needs exactly one profileSlug."
          ),
      }),
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Counts",
        content: { "application/json": { schema: EntityCountsSchema } },
      },
      400: {
        description:
          "Too many profileSlugs, a malformed date or `filters`, or `withoutProject` with `projectId`.",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Missing scope, or a workspace the caller cannot read",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "A profileSlug or facetSlug this pod has no profile for",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(countEntitiesRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId") as string;
    if (!userId) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const query = c.req.valid("query");
    const profileSlugs = [
      ...new Set(
        (query.profileSlugs ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      ),
    ];
    if (profileSlugs.length > COUNT_MAX_PROFILE_SLUGS) {
      return c.json(
        {
          error: `At most ${COUNT_MAX_PROFILE_SLUGS} profileSlugs in one count (got ${profileSlugs.length}).`,
        },
        400
      );
    }
    const parsedFilters = parseEntityListFiltersInput(
      query.filters,
      profileSlugs.length === 1 ? profileSlugs[0] : undefined
    );
    if (!parsedFilters.ok) {
      return c.json({ error: parsedFilters.error }, 400);
    }
    const dates: {
      createdAfter?: Date;
      createdBefore?: Date;
      lastInteractionAfter?: Date;
      lastInteractionBefore?: Date;
    } = {};
    for (const key of [
      "createdAfter",
      "createdBefore",
      "lastInteractionAfter",
      "lastInteractionBefore",
    ] as const) {
      const raw = query[key];
      if (!raw) continue;
      const parsed = new Date(raw);
      if (Number.isNaN(parsed.getTime())) {
        return c.json(
          {
            error: `${key} must be an ISO-8601 timestamp (e.g. 2026-09-01T00:00:00Z)`,
          },
          400
        );
      }
      dates[key] = parsed;
    }
    const workspaceId = query.workspaceId || null;
    try {
      if (workspaceId) {
        const ok = await verifyWorkspaceReadAccess(userId, workspaceId);
        if (!ok) {
          return c.json({ error: "Access denied to workspace" }, 403);
        }
      }
      const caller = await getCaller(c, { workspaceId, userId });
      const counts = await caller.entities.countEntities({
        userId,
        ...(workspaceId ? { workspaceId } : {}),
        profileSlugs,
        // The list door's default: a workspace lens counts pod-wide things too.
        includePodWide: query.includePodWide !== "false",
        ...(query.projectId ? { projectId: query.projectId } : {}),
        ...(query.withoutProject === "true" ? { withoutProject: true } : {}),
        ...(query.facetSlug ? { facetSlug: query.facetSlug } : {}),
        ...dates,
        ...(query.includeNever === "true" ? { includeNever: true } : {}),
        ...(parsedFilters.filters ? { filters: parsedFilters.filters } : {}),
      });
      return c.json(counts, 200);
    } catch (err) {
      logger.error({ err, userId }, "GET /entities/counts failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never; // typed routes can't take a union status; every status it can return is declared via trpcErrorResponses
    }
  });

  // ── GET /entities/window ────────────────────────────────────────────────
  // The cross-kind time window (decision 34706bfd). Static path, so it is
  // registered before GET /entities/:id.
  const timeWindowRoute = createRoute({
    method: "get",
    path: "/entities/window",
    tags: ["Entities"],
    summary: "Everything dated in a window, across kinds",
    description:
      "The records whose dated fields (a date property its kind declares as " +
      "when its records happen: at, start, end or due) fall in `[from, to)`, " +
      "in a space (`workspaceId`), a project (`projectId`) or the project " +
      "inside a space (both). One read across every kind; each record says " +
      "which field matched and its role. " +
      `A window spans at most ${TIME_READ_CAPS.dated.wideDays} days. ` +
      "An empty window is `items: []`; `temporalFields: 0` means nothing " +
      "declares a date yet.",
    request: {
      query: z.object({
        workspaceId: uuidQueryParam.optional(),
        projectId: uuidQueryParam.optional(),
        from: z.string().describe("ISO-8601, inclusive."),
        to: z.string().describe("ISO-8601, exclusive."),
        statusCategory: z
          .string()
          .optional()
          .describe(
            "Comma-separated lifecycle categories (open, active, paused, done, lost)."
          ),
        timeZone: z
          .string()
          .optional()
          .describe(
            "IANA zone an all-day date is read in (default UTC): it is in the window when its day, there, overlaps it."
          ),
        limit: z.string().optional().describe("Matches, 1-1000 (default 200)."),
        detail: z.enum(["lean", "full"]).optional(),
      }),
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "The window",
        content: { "application/json": { schema: TimeWindowSchema } },
      },
      400: {
        description: `No scope, a malformed date, or a window that is inverted or over ${TIME_READ_CAPS.dated.wideDays} days.`,
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Missing scope, or a workspace the caller cannot read",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(timeWindowRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId") as string;
    if (!userId) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const query = c.req.valid("query");
    const from = new Date(query.from);
    const to = new Date(query.to);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      return c.json(
        {
          error:
            "from and to must be ISO-8601 dates (e.g. 2026-12-04T00:00:00Z)",
        },
        400
      );
    }
    const statusCategory = (query.statusCategory ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const limit = query.limit !== undefined ? Number(query.limit) : undefined;
    if (limit !== undefined && !Number.isInteger(limit)) {
      return c.json({ error: "limit must be an integer" }, 400);
    }
    const workspaceId = query.workspaceId || null;
    try {
      const caller = await getCaller(c, { workspaceId, userId });
      const window = await caller.entities.windowEntities({
        userId,
        ...(query.workspaceId ? { workspaceId: query.workspaceId } : {}),
        ...(query.projectId ? { projectId: query.projectId } : {}),
        from,
        to,
        ...(statusCategory.length
          ? {
              statusCategory: statusCategory as Array<
                "open" | "active" | "paused" | "done" | "lost"
              >,
            }
          : {}),
        ...(query.timeZone ? { timeZone: query.timeZone } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(query.detail ? { detail: query.detail } : {}),
      });
      return c.json(window, 200);
    } catch (err) {
      logger.error({ err, userId }, "GET /entities/window failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never; // typed routes can't take a union status; every status it can return is declared via trpcErrorResponses
    }
  });

  // ── GET /entities ───────────────────────────────────────────────────────
  // Canonical list/search endpoint. Must be registered before GET /entities/:id
  // so Hono's first-match router does not capture `/entities` as an id.
  const listEntitiesRoute = createRoute({
    method: "get",
    path: "/entities",
    tags: ["Entities"],
    summary: "Search/list entities",
    description:
      "Canonical list/search endpoint. When `q` is set, performs a Typesense " +
      "search; otherwise lists entities with normal scoping.",
    request: {
      query: z.object({
        q: z
          .string()
          .optional()
          .describe(
            "Free-text search query (relevance-ranked top-N). For a scoped " +
              "key the hits are bounded by its grant: it reads the top 100 " +
              "matches and returns only those its grant reads (at most " +
              "`limit`), so an in-grant match ranked below them is not " +
              "returned — narrow the query to reach it."
          ),
        profileSlug: z.string().optional(),
        workspaceId: uuidQueryParam.optional(),
        projectId: z
          .string()
          .optional()
          .describe(
            "Project lens — narrows results to a single project's data " +
              "(the project entity + everything that belongs_to it). " +
              "Pure-narrowing; cannot widen access past the user floor."
          ),
        withoutProject: z
          .enum(["true", "false"])
          .optional()
          .describe(
            "`true` = only the things filed into NO project (the " +
              "'Not in a project' list). 400 with `projectId` or `q`. " +
              "Counts by kind: GET /entities/without-project/counts."
          ),
        limit: z.string().optional(),
        offset: z
          .string()
          .optional()
          .describe(
            "Zero-based offset for cursor-free pagination (default 0)."
          ),
        sort: z
          .string()
          .optional()
          .describe(
            "`<field>[:asc|:desc]` (default `desc`), field one of " +
              "`createdAt`, `updatedAt`, `title`, `lastInteractionAt` " +
              "(never-contacted last). Applied in SQL before " +
              "paging. Any other value is a 400; not combinable with `q`."
          ),
        scope: z
          .enum(["pod", "workspace", "all"])
          .optional()
          .describe(
            "`pod` = pod-wide entities only (null workspaceId); " +
              "`workspace` = single workspace (requires workspaceId); " +
              "`all` = merge across all accessible workspaces."
          ),
        includePodWide: z
          .string()
          .optional()
          .describe(
            "When a workspaceId is supplied, include pod-wide (null " +
              "workspaceId) globals in the result. Defaults to `true` " +
              "so a workspace lens returns 'that workspace + pod-wide " +
              "globals' — the behavior agents and the CRM expect. " +
              "Set `false` to return only the exact workspace's rows."
          ),
        facetSlug: z
          .string()
          .optional()
          .describe(
            "Kind + Facets filter — only return entities carrying a live " +
              "facet of this role-profile slug (e.g. `investor`)."
          ),
        facetProfileId: z
          .string()
          .optional()
          .describe(
            "Same as facetSlug but by profile id. Wins if both are set."
          ),
        includeFacets: z
          .enum(["true", "false"])
          .optional()
          .describe(
            "`true` = each row also carries `facetSlugs` and `facets` (each " +
              "role facet with its overlay `properties` and `status`, e.g. a " +
              "lead's `leadStage`), only on a row wearing ≥1 role, loaded in " +
              "one batch per page under the same lens as the rows. Default " +
              "`false`: rows carry no facets. 400 with `q`."
          ),
        includeMedia: z
          .enum(["true", "false"])
          .optional()
          .describe(
            "`true` = each row that links a file (`row --references--> " +
              "file`) also carries `media`: up to " +
              `${MAX_LINKED_FILES_PER_ROW} ` +
              "`{ id, title, mimeType }`, oldest link first, only files the " +
              "caller may read on its own (the `GET /files/{id}/url` floor), " +
              "loaded in one batch per page. Sign one with " +
              "`GET /files/{id}/url`. Default `false`: rows carry no media. " +
              "400 with `q`."
          ),
        createdAfter: z
          .string()
          .optional()
          .describe(
            "Creation-date window, INCLUSIVE lower bound (ISO-8601). " +
              "Together with createdBefore forms the half-open interval " +
              "[createdAfter, createdBefore), so consecutive windows tile. " +
              "Rejected with 400 when combined with `q` — see createdBefore."
          ),
        createdBefore: z
          .string()
          .optional()
          .describe(
            "Creation-date window, EXCLUSIVE upper bound (ISO-8601). " +
              "NOT combinable with `q`: the `q` branch is a relevance-ranked " +
              "top-N served by Typesense, and a date window is an exhaustive " +
              "question, so silently truncating one to the other would " +
              "under-report. Ask for the window without `q`."
          ),
        lastInteractionAfter: z
          .string()
          .optional()
          .describe(
            "Last-interaction window, INCLUSIVE lower bound (ISO-8601): " +
              "people we last spoke to on or after this. 400 with `q`."
          ),
        lastInteractionBefore: z
          .string()
          .optional()
          .describe(
            "Last-interaction window, EXCLUSIVE upper bound (ISO-8601). " +
              "'Who haven't I spoken to in a month' = this at now-30d with " +
              "`includeNever=true` and `sort=lastInteractionAt:asc`. 400 with `q`."
          ),
        includeNever: z
          .enum(["true", "false"])
          .optional()
          .describe(
            "`true` = a last-interaction window also returns the people " +
              "never contacted (no value). Default `false`."
          ),
        filters: z
          .string()
          .optional()
          .describe(
            "JSON array of view filters, ANDed: " +
              '`[{"field":"properties.stage","operator":"equals","value":"won"}]`. ' +
              "`field` is `title`, `preview`, `type`, `createdAt`, `updatedAt` " +
              "or `properties.<slug>`; `operator` is a view filter operator " +
              "(`equals`, `not_equals`, `contains`, `not_contains`, `in`, " +
              "`not_in`, `greater_than`, `greater_than_or_equal`, `less_than`, " +
              "`less_than_or_equal`, `is_empty`, `is_not_empty`). At most " +
              `${ENTITY_LIST_MAX_FILTERS} clauses. ` +
              "A `properties.<slug>` clause needs `profileSlug` naming a kind " +
              "that declares the property; an unknown property, a secret " +
              "property, malformed JSON or too many clauses is a 400. " +
              "Applied after the caller's read floor, so it only narrows. " +
              "400 with `q`."
          ),
        includeWorkspace: z
          .enum(["true", "false"])
          .optional()
          .describe(
            "`true` = each row also carries `workspace`: `{ id, name }` of " +
              "the space it lives in, `null` for a pod-wide row. Names only " +
              "the spaces of the rows returned. Default `false`. 400 with `q`."
          ),
        includeRelations: z
          .enum(["true", "false"])
          .optional()
          .describe(
            "`true` = each row also carries `relations`: its links, both " +
              "directions, newest first, at most " +
              `${MAX_RELATIONS_PER_ROW} ` +
              "per row (`relationsTruncated: true` when it has more), each " +
              "`{ id, type, direction: 'outgoing'|'incoming', other, createdAt }` " +
              "where `other` is `{ id, title, kind }` when you may read that " +
              "entity and `{ id }` alone when you may not. Only edges you may " +
              "read (the `GET /relations` rule). Loaded in a bounded number of " +
              "reads per page. Default `false`. 400 with `q`."
          ),
        relationTypes: z
          .string()
          .optional()
          .describe(
            "With `includeRelations=true`: comma-separated relation type " +
              `slugs (at most ${MAX_RELATION_TYPE_FILTER}); only those links ` +
              "are carried (and counted against the per-row cap). 400 " +
              "without `includeRelations=true`."
          ),
        projection: z
          .enum(["full", "lean"])
          .optional()
          .describe(
            "full (default) = the array of whole rows. lean = an object " +
              "`{ projection: 'lean', entities, note }`, the same lean rows as " +
              "`GET /users/{userId}/entities?projection=lean`: id, title, kind, " +
              "status (+ statusCategory/statusLabel), workspaceId, updatedAt " +
              "and the kind's selected properties, `omitted` naming what was " +
              "left out and `truncated` the full length of a cut field. 400 " +
              "with `q` or `scope=all`."
          ),
        fields: z
          .string()
          .optional()
          .describe(
            "With projection=lean: comma-separated property keys or columns " +
              "returned whole on every row."
          ),
      }),
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description:
          "Array of entities, or with projection=lean the lean list object",
        content: {
          "application/json": {
            schema: z.union([
              z.array(WireListedEntitySchema),
              LeanEntityListSchema,
            ]),
          },
        },
      },
      400: {
        description:
          "Malformed or unsupported filter combination — an unparseable " +
          "createdAfter/createdBefore/lastInteraction bound, an inverted " +
          "last-interaction window, an unsupported `sort`, a `filters` value " +
          "that is not valid (malformed JSON, more than " +
          `${ENTITY_LIST_MAX_FILTERS} clauses, a property filter without ` +
          "`profileSlug`, an unknown or secret property), or a date window, " +
          "`sort`, `filters`, `includeFacets`, `includeMedia`, " +
          "`includeWorkspace` or `includeRelations` combined with `q`, or " +
          "`relationTypes` without `includeRelations=true`.",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(listEntitiesRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }

    const userId = c.get("userId") as string;
    if (!userId) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const query = c.req.valid("query");
    const q = (query.q ?? "").trim();
    const profileSlug = query.profileSlug || undefined;
    const workspaceIdParam = query.workspaceId || null;
    const projectIdParam = query.projectId || undefined;
    const withoutProject = query.withoutProject === "true";
    const limitRaw = query.limit;
    const limit = Math.min(
      Math.max(parseInt(limitRaw ?? "20", 10) || 20, 1),
      1000
    );
    const offset = Math.max(parseInt(query.offset ?? "0", 10) || 0, 0);
    const sortParam = (query.sort ?? "").trim();
    const parsedSort = sortParam ? parseEntityListSort(sortParam) : null;
    if (parsedSort && "error" in parsedSort) {
      return c.json({ error: parsedSort.error }, 400);
    }
    const orderBy = parsedSort?.orderBy;
    const outside = refuseListOutsideGrant(c, {
      profileSlug,
      workspaceId: workspaceIdParam,
    });
    if (outside) return outside;
    const scope = query.scope;
    // Default TRUE: a workspace lens should include pod-wide globals (the caller's
    // own pod-personal entities with workspaceId IS NULL) so a CRM or agent view
    // sees pod-wide profiles (person, company…) alongside workspace-specific data.
    // Callers that want ONLY the exact workspace's rows must explicitly pass "false".
    const includePodWide = query.includePodWide !== "false";
    const facetSlug = query.facetSlug || undefined;
    const facetProfileId = query.facetProfileId || undefined;
    const includeFacets = query.includeFacets === "true";
    // Default rows stay `entityToWire` exactly: the list already annotates
    // `facetSlugs`, and only a caller that asked may see them.
    const toWire: (e: unknown) => WireListedEntity = includeFacets
      ? entityToWireWithFacets
      : entityToWire;
    const includeMedia = query.includeMedia === "true";
    // The page's linked files, annotated once the page is final (after any
    // merge, sort and window), so a row that is not returned costs nothing.
    const withMedia = async (
      page: WireListedEntity[]
    ): Promise<WireListedEntity[]> => {
      if (!includeMedia) return page;
      const media = await loadLinkedFileRefs(
        userId,
        page.flatMap((r) => (r.id ? [r.id] : []))
      );
      return page.map((r) => {
        const refs = r.id ? media.get(r.id) : undefined;
        return refs ? { ...r, media: refs } : r;
      });
    };
    const includeWorkspace = query.includeWorkspace === "true";
    // Each row's space, named from the rows returned and nothing else: the
    // caller already reads every row of the final page, so the one new fact
    // is the label of a space one of them lives in (minimal disclosure).
    const withWorkspace = async (
      page: WireListedEntity[]
    ): Promise<WireListedEntity[]> => {
      if (!includeWorkspace) return page;
      const names = await loadWorkspaceNames(
        page.flatMap((r) => (r.workspaceId ? [r.workspaceId] : []))
      );
      return page.map((r) => {
        if (!r.workspaceId) return { ...r, workspace: null };
        const name = names.get(r.workspaceId);
        return name === undefined
          ? r
          : { ...r, workspace: { id: r.workspaceId, name } };
      });
    };
    const includeRelations = query.includeRelations === "true";
    const relationTypes = parseCommaList(query.relationTypes);
    if (relationTypes && !includeRelations) {
      return c.json(
        {
          error:
            "relationTypes filters the links of includeRelations=true; ask for includeRelations=true too.",
        },
        400
      );
    }
    if (relationTypes && relationTypes.length > MAX_RELATION_TYPE_FILTER) {
      return c.json(
        {
          error: `relationTypes takes at most ${MAX_RELATION_TYPE_FILTER} relation types.`,
        },
        400
      );
    }
    // Each row's links, read once the page is final (like media): the edges
    // through the `relations` rule (the key's grant ANDed), the other end
    // named only when the caller may read it by itself (`loadRowLinks`).
    const withRelations = async (
      page: WireListedEntity[]
    ): Promise<WireListedEntity[]> => {
      if (!includeRelations) return page;
      const links = await loadRowLinks(
        userId,
        page.flatMap((r) => (r.id ? [r.id] : [])),
        relationTypes ? { types: relationTypes } : {}
      );
      return page.map((r) => {
        const row = r.id ? links.get(r.id) : undefined;
        if (!row) return r;
        return {
          ...r,
          relations: row.links,
          ...(row.truncated ? { relationsTruncated: true as const } : {}),
        };
      });
    };
    const annotate = async (page: WireListedEntity[]) =>
      withRelations(await withWorkspace(await withMedia(page)));

    // FILTERS (APP-ACCESS plan §3 R2): the view filter grammar, capped. The
    // shape is checked here (a 400 the caller can read); `entities.list`
    // checks the properties against the kind and compiles them.
    const parsedFilters = parseEntityListFiltersInput(
      query.filters,
      profileSlug
    );
    if (!parsedFilters.ok) {
      return c.json({ error: parsedFilters.error }, 400);
    }
    const filters = parsedFilters.filters;

    // CREATION-DATE WINDOW. Parsed HERE rather than handed on as a string so an
    // unparseable date is a 400 the caller can see, not a silent `Invalid Date`
    // that compares false against every row and returns an empty page.
    const parseWindowBound = (raw: string | undefined) => {
      if (!raw) return undefined;
      const parsed = new Date(raw);
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    };
    const createdAfter = parseWindowBound(query.createdAfter);
    const createdBefore = parseWindowBound(query.createdBefore);
    if (createdAfter === null || createdBefore === null) {
      return c.json(
        {
          error:
            "createdAfter/createdBefore must be ISO-8601 timestamps (e.g. 2026-09-01T00:00:00Z)",
        },
        400
      );
    }
    const lastInteractionAfter = parseWindowBound(query.lastInteractionAfter);
    const lastInteractionBefore = parseWindowBound(query.lastInteractionBefore);
    if (lastInteractionAfter === null || lastInteractionBefore === null) {
      return c.json(
        {
          error:
            "lastInteractionAfter/lastInteractionBefore must be ISO-8601 timestamps (e.g. 2026-09-01T00:00:00Z)",
        },
        400
      );
    }
    const includeNever = query.includeNever === "true";
    const interactionWindow = lastInteractionWindowWhere({
      lastInteractionAfter,
      lastInteractionBefore,
    });
    if ("error" in interactionWindow) {
      return c.json({ error: interactionWindow.error }, 400);
    }
    // The window rides to the list verbatim; the list owns the predicate.
    const interactionFilter = {
      ...(lastInteractionAfter ? { lastInteractionAfter } : {}),
      ...(lastInteractionBefore ? { lastInteractionBefore } : {}),
      ...(includeNever ? { includeNever } : {}),
    };
    const hasDateWindow = Boolean(
      createdAfter ||
      createdBefore ||
      lastInteractionAfter ||
      lastInteractionBefore
    );
    // W1 fence: this door is listed as grant-safe (GRANT_SAFE_REST_READS)
    // because every branch below is bounded by the key's grant. The list
    // branches read through `entities.getEntities` → the `entities.list` floor
    // (`accessScopeWhere`, which ANDs the grant). The `q` branch ranks in
    // Typesense, which knows the person, not the grant; `search.search` then
    // re-reads its entity hits through that same floor and drops what the
    // grant does not reach, with every count and facet
    // (`withinGrantSearchHits`). A fenced key (`isFencedGrant`: any limit,
    // a `*` pinned to a space or project included) asks for a wider window
    // (`GRANT_BOUNDED_SEARCH_WINDOW`) so the bound still fills `limit`.
    const searchFenced = isFencedGrant(getRequestGrant());
    // Same refusal as the date window: the `q` branch applies no lens, so a
    // "Not in a project" search would silently answer for every project.
    if (withoutProject && q.length > 0) {
      return c.json(
        {
          error:
            "withoutProject cannot be combined with q — full-text search does not apply the project lens. List without q.",
        },
        400
      );
    }
    // Search documents carry every role slug (trusted indexing), not the
    // caller's facet lens, so `q` cannot answer this either.
    if (includeFacets && q.length > 0) {
      return c.json(
        {
          error:
            "includeFacets cannot be combined with q — full-text search does not apply the facet lens. List without q.",
        },
        400
      );
    }
    // The `q` branch returns search documents, not list rows: it has no page
    // to annotate.
    if (includeMedia && q.length > 0) {
      return c.json(
        {
          error:
            "includeMedia cannot be combined with q — full-text search results carry no linked files. List without q.",
        },
        400
      );
    }
    // The `q` branch is Typesense: it compiles no filter and reads no space.
    if (filters && q.length > 0) {
      return c.json(
        {
          error:
            "filters cannot be combined with q — full-text search does not apply them. List without q.",
        },
        400
      );
    }
    const lean = query.projection === "lean";
    // The lean rows are projected from the list's own rows: the `q` branch
    // returns search documents, and `scope=all` merges wire rows of several
    // lenses, neither of which carries what the projection reads.
    if (lean && (q.length > 0 || scope === "all")) {
      return c.json(
        {
          error:
            "projection=lean cannot be combined with q or scope=all — list one lens (a workspaceId, a projectId, or none) without q.",
        },
        400
      );
    }
    // The `q` branch returns search documents, not list rows.
    if (includeRelations && q.length > 0) {
      return c.json(
        {
          error:
            "includeRelations cannot be combined with q — full-text search results are not list rows. List without q.",
        },
        400
      );
    }
    if (includeWorkspace && q.length > 0) {
      return c.json(
        {
          error:
            "includeWorkspace cannot be combined with q — full-text search results are not list rows. List without q.",
        },
        400
      );
    }
    // `scope` narrows the list; a value it cannot honour is a 400, never a
    // 200 that answers a wider question (`scope=pod` used to be accepted,
    // documented and ignored: it returned workspace rows too).
    if (
      scope === "pod" &&
      (q.length > 0 || workspaceIdParam || projectIdParam)
    ) {
      return c.json(
        {
          error:
            "scope=pod lists pod-wide entities only — it cannot be combined with q, workspaceId or projectId.",
        },
        400
      );
    }
    if (scope === "workspace" && !workspaceIdParam) {
      return c.json({ error: "scope=workspace requires workspaceId." }, 400);
    }

    try {
      const effectiveWsIds = workspaceIdParam
        ? [workspaceIdParam]
        : await getUserAccessibleWorkspaceIds(userId);
      // Pod-wide rows need no workspace: a caller in none still has them.
      if (effectiveWsIds.length === 0 && scope !== "pod") {
        return c.json([], 200);
      }

      if (workspaceIdParam) {
        const ok = await verifyWorkspaceReadAccess(userId, workspaceIdParam);
        if (!ok) {
          return c.json({ error: "Access denied to workspace" }, 403);
        }
      }

      // When a workspace lens is PROVIDED, pin the caller to it (unchanged).
      // When OMITTED, leave the caller lens NULL so the default list branch below
      // resolves to the USER FLOOR (all accessible workspaces + pod-wide globals)
      // via the tRPC `list` "no lens" path — instead of silently pinning to the
      // first accessible workspace (`effectiveWsIds[0]`), which hid pod-wide reads.
      const callerWorkspaceId = workspaceIdParam ?? null;

      const caller = await getCaller(c, {
        workspaceId: callerWorkspaceId,
        userId,
      });

      if (q.length > 0) {
        // ⚠️ THE `q` BRANCH DOES NOT APPLY THIS DOOR'S FILTERS. It is served by
        // Typesense (`search.search`) and post-filters `profileSlug` only —
        // `projectId`, `offset`, `scope` and `includePodWide` are accepted,
        // documented, and NOT APPLIED here today. That silent drop is a known
        // defect; it is recorded rather than widened.
        //
        // The date window REFUSES instead of joining that list. Two reasons,
        // both decisive:
        //   1. `q` is a RELEVANCE-RANKED top-N with no offset and no total. A
        //      date window is an EXHAUSTIVE question ("everything I captured
        //      this week"). Ranking a window and cutting it at `limit` returns
        //      an answer that looks complete and is not — the exact
        //      under-reporting the window exists to eliminate.
        //   2. Pushing it into Typesense `filter_by` is the right long-term
        //      fix, but the `createdAt` int64 field would have to be threaded
        //      through `searchRouter.search` → `searchService.search` →
        //      `buildFilter` (`@synap/search`), and even then the result stays
        //      offset-less and top-N — a filter that LOOKS exhaustive and is
        //      not is worse than a refusal.
        // A 400 is actionable: drop `q`, or narrow the window another way.
        if (orderBy) {
          return c.json(
            {
              error:
                "sort cannot be combined with q — full-text search is ranked by relevance. Ask for the sorted list without q.",
            },
            400
          );
        }
        if (hasDateWindow) {
          return c.json(
            {
              error:
                "createdAfter/createdBefore/lastInteractionAfter/lastInteractionBefore cannot be combined with q — full-text search returns a relevance-ranked top-N, not an exhaustive date window. Ask for the window without q.",
            },
            400
          );
        }
        const searchResp = await caller.search.search({
          userId,
          query: q,
          workspaceId: workspaceIdParam || undefined, // undefined = cross-workspace search
          collections: ["entities"],
          // A fenced key's hits are re-read through its grant (search.search):
          // rank a wider window so the in-grant ones can still fill `limit`.
          limit: searchFenced ? GRANT_BOUNDED_SEARCH_WINDOW : limit,
          page: 1,
        });

        let docs = searchResp.results
          .filter((r) => r.collection === "entities")
          .map((r) => r.document as Record<string, unknown>);

        if (profileSlug) {
          docs = docs.filter(
            (d) =>
              (d.entityType as string | undefined) === profileSlug ||
              (d.type as string | undefined) === profileSlug
          );
        }

        return c.json(
          docs.slice(0, limit).map((d) => entityToWire(d)),
          200
        );
      }

      if (scope === "all" && effectiveWsIds.length > 0) {
        // PAGING over a merge: each lens returns its first `offset + limit`
        // rows, the merge is deduped (+ sorted when asked) and THEN windowed.
        // Forwarding `offset` to each lens would skip rows per lens, not per
        // merged page; ignoring it (the old behaviour) made every page page 1,
        // so a paging client looped forever. Bounded so a deep page cannot ask
        // every lens for an unbounded read.
        const pageDepth = offset + limit;
        if (pageDepth > SCOPE_ALL_MAX_WINDOW) {
          return c.json(
            {
              error: `scope=all pages at most ${SCOPE_ALL_MAX_WINDOW} rows deep (offset + limit). Narrow with workspaceId, profileSlug or a created* window.`,
            },
            400
          ) as never;
        }
        const settled = await Promise.allSettled(
          effectiveWsIds.map((wsId) =>
            caller.entities.getEntities({
              userId,
              workspaceId: wsId,
              profileSlug: profileSlug || undefined,
              limit: pageDepth,
              includePodWide,
              ...(projectIdParam ? { projectId: projectIdParam } : {}),
              ...(withoutProject ? { withoutProject } : {}),
              ...(facetSlug ? { facetSlug } : {}),
              ...(facetProfileId ? { facetProfileId } : {}),
              ...(includeFacets ? { includeFacets } : {}),
              ...(createdAfter ? { createdAfter } : {}),
              ...(createdBefore ? { createdBefore } : {}),
              ...(orderBy ? { orderBy } : {}),
              ...interactionFilter,
              ...(filters ? { filters } : {}),
            })
          )
        );
        // Every lens failing is a FAILED read, not an empty one — rethrow so
        // the catch maps it (an undeclared facetSlug is a 404 here too, not a
        // calm `[]`). A PARTIAL failure returns what the other lenses read, but
        // SAYS so: each rejection is logged and the response carries
        // `X-Synap-Partial: <failed>/<lenses>` — a partial read must never look
        // complete (the body stays an array: the header is the non-breaking
        // channel).
        const rejected = settled.filter(
          (r): r is PromiseRejectedResult => r.status === "rejected"
        );
        if (rejected.length > 0 && rejected.length === settled.length) {
          throw rejected[0]!.reason;
        }
        if (rejected.length > 0) {
          settled.forEach((r, i) => {
            if (r.status === "rejected") {
              logger.warn(
                { err: r.reason, userId, workspaceId: effectiveWsIds[i] },
                "GET /entities scope=all: a lens failed — partial result"
              );
            }
          });
          c.header(PARTIAL_HEADER, `${rejected.length}/${settled.length}`);
        }
        const fulfilled = settled.flatMap((r) =>
          r.status === "fulfilled" ? (r.value as unknown[]) : []
        );
        let rows = (fulfilled as unknown[]).map((e) => toWire(e));
        const seen = new Map<string, WireListedEntity>();
        rows = rows.filter((r) => {
          const id = r.id;
          if (!id) return false;
          const first = seen.get(id);
          if (!first) {
            seen.set(id, r);
            return true;
          }
          // A pod-wide row comes back from every lens, each annotated with
          // that lens's facets: the merged row wears their union.
          const known = new Set(first.facets?.map((f) => f.facetId));
          const added = (r.facets ?? []).filter((f) => !known.has(f.facetId));
          if (added.length > 0) {
            first.facets = [...(first.facets ?? []), ...added];
            first.facetSlugs = [
              ...(first.facetSlugs ?? []),
              ...added.map((f) => f.slug),
            ];
          }
          return false;
        });
        // Each lens already returned its top rows IN SQL ORDER; this orders
        // their merge, so the window below is the true top of the union.
        if (orderBy) {
          rows = [...rows].sort(
            compareListedEntities(orderBy) as (
              a: WireListedEntity,
              b: WireListedEntity
            ) => number
          );
        }
        return c.json(await annotate(rows.slice(offset, offset + limit)), 200);
      }

      // Listed under a ROLE, a lean row's status is that role's facet status:
      // the list loads the facet rows for it (`projectLeanEntityList`).
      const listedUnder = lean
        ? await leanListedUnderRole(profileSlug)
        : undefined;
      const listed = await caller.entities.getEntities({
        userId,
        workspaceId: workspaceIdParam || undefined,
        profileSlug: profileSlug || undefined,
        limit,
        offset,
        // `scope=workspace` is that workspace's rows only.
        includePodWide: scope === "workspace" ? false : includePodWide,
        ...(scope === "pod" ? { globalOnly: true } : {}),
        ...(projectIdParam ? { projectId: projectIdParam } : {}),
        ...(withoutProject ? { withoutProject } : {}),
        ...(facetSlug ? { facetSlug } : {}),
        ...(facetProfileId ? { facetProfileId } : {}),
        ...(includeFacets || listedUnder ? { includeFacets: true } : {}),
        ...(createdAfter ? { createdAfter } : {}),
        ...(createdBefore ? { createdBefore } : {}),
        ...(orderBy ? { orderBy } : {}),
        ...interactionFilter,
        ...(filters ? { filters } : {}),
      });

      if (lean) {
        const fields = (query.fields ?? "")
          .split(",")
          .map((f) => f.trim())
          .filter(Boolean);
        const leanRows = await projectLeanEntityList(
          listed as unknown as Array<Record<string, unknown>>,
          {
            ...(fields.length > 0 ? { fields } : {}),
            ...(listedUnder ? { listedUnder } : {}),
          }
        );
        return c.json(
          {
            projection: "lean" as const,
            // A lean row carries `id` and `workspaceId`: the asked-for
            // media and space names annotate it as they do a full row.
            entities: await annotate(leanRows as unknown as WireListedEntity[]),
            note: ENTITIES_LEAN_NOTE,
          },
          200
        );
      }

      const rows = (listed as unknown[]).map((e) => toWire(e));

      return c.json(await annotate(rows), 200);
    } catch (err) {
      logger.error({ err, userId }, "GET /entities failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never; // typed routes can't take a union status; every status it can return is declared via trpcErrorResponses
    }
  });

  // ── GET /entities/:id/connections ───────────────────────────────────────
  // Declared BEFORE /entities/:id so Hono routes this static-prefix segment
  // first.
  const getConnectionsRoute = createRoute({
    method: "get",
    path: "/entities/{id}/connections",
    tags: ["Entities"],
    summary: "Get a single entity's relations",
    description:
      "Returns up to `limit` relations (default 50, max 200) connected to " +
      "the entity. Workspace-scoped on shared pods.",
    request: {
      params: z.object({ id: uuidPathParam }),
      query: z.object({
        userId: z.string().optional(),
        workspaceId: uuidQueryParam.optional(),
        limit: z.string().optional(),
      }),
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Relations list with summary counts",
        content: {
          "application/json": {
            // Loose record — `getConnections` returns
            // `{ connections: [...], counts: { ... } }` plus extra fields.
            // Sidecars / clients normalize on their end.
            schema: z.record(z.string(), z.unknown()),
          },
        },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(getConnectionsRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const { id: entityId } = c.req.valid("param");
    const query = c.req.valid("query");
    const limitParam = query.limit;
    const limit = limitParam
      ? Math.min(200, Math.max(1, Number(limitParam)))
      : 50;

    // Bind the acting identity to the authenticated principal — a session caller
    // can't read another user's connections via ?userId=. Membership-checks the
    // (resolved-or-default) workspace for the bound user.
    const acting = await resolveActingContext(c, {
      userId: query.userId,
      workspaceId: query.workspaceId,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId } = acting;
    // Item 3 Part 3: confine a bound service key to its workspace (narrows this read).
    const workspaceId = getConfinedWorkspace(c, acting.workspaceId);

    try {
      const scopes = c.get("scopes") as string[];
      const ctx = await createHubProtocolCallerContext(
        userId,
        scopes,
        workspaceId ?? undefined
      );
      const caller = relationsRouter.createCaller(
        ctx as Parameters<typeof relationsRouter.createCaller>[0]
      );
      const result = await caller.getConnections({
        entityId,
        limit,
        workspaceId: workspaceId ?? undefined,
      });
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err, entityId }, "getConnections failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never; // typed routes can't take a union status; every status it can return is declared via trpcErrorResponses
    }
  });

  // ── GET /entities/:id ───────────────────────────────────────────────────
  // Fetch a single entity by ID. Used by skill trigger executor to get entity
  // context. On shared pods, verifies the entity belongs to a workspace the
  // user can access.
  const getEntityRoute = createRoute({
    method: "get",
    path: "/entities/{id}",
    tags: ["Entities"],
    summary: "Fetch a single entity",
    description:
      "Returns the entity row by ID, with the role facets it wears and their overlay values (`facets`). Verifies workspace access on shared pods.",
    request: {
      params: z.object({ id: uuidPathParam }),
      // No workspaceId: a single-entity fetch resolves visibility from the user
      // floor (verified below against the entity's OWN workspace), never the
      // caller's lens. The param was accepted and advertised in OpenAPI but the
      // handler never read it.
      query: z.object({
        userId: z.string().optional(),
      }),
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description:
          "Canonical entity wire record, with its role facets (`facets`)",
        content: { "application/json": { schema: WireEntityDetailSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: { description: "Not found" },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(getEntityRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const { id: entityId } = c.req.valid("param");
    const query = c.req.valid("query");
    // Bind the identity used for the access check to the authenticated principal.
    // A session caller can't read an entity by claiming another user's ?userId=
    // (the access check below verifies THIS user against the entity's workspace).
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const userId = actingUserIdFor(c, query.userId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }
    try {
      const result = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, entityId),
          isNull(entities.deletedAt),
          // READ — returns entity data. Canonical floor: pod-personal (owner) OR
          // workspace-membership OR exposure OR role-as-lens. facetLens honors a
          // role-shared entity on this display read. Replaces a hand-rolled
          // `or(isNull∧owner, isNotNull(ws))` whose 2nd branch admitted EVERY
          // workspaced row (membership only re-checked in a redundant 2nd query).
          accessScopeWhere({
            workspaceIdColumn: entities.workspaceId,
            entityIdColumn: entities.id,
            ownerColumn: entities.userId,
            userId,
            facetLens: true,
          })
        ),
      });
      if (!result) return c.body(null, 404);
      if (result.workspaceId) {
        const hasAccess = await verifyWorkspaceReadAccess(
          userId,
          result.workspaceId
        );
        if (!hasAccess) {
          return c.json({ error: "Access denied to entity's workspace" }, 403);
        }
      }
      // The roles it wears, with their values, under the same lens as the
      // facets door (`resolveFacetVisibilityScope` + `facetVisibilityConditions`):
      // one batched read, the projection list rows already use with
      // `includeFacets` (finding fee32117: an agent could not read a lead's
      // `leadStage` from its read of the lead).
      const facets =
        (
          await loadFacetRowsBatch(
            db,
            [entityId],
            await resolveFacetVisibilityScope(userId)
          )
        ).get(entityId) ?? [];
      return c.json({ ...entityToWire(result), facets }, 200);
    } catch (err) {
      logger.error({ err, entityId }, "entities.get failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Internal error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /entities/recall ───────────────────────────────────────────────
  // Hybrid semantic recall: Typesense keyword + pgvector cosine search, merged
  // via Reciprocal Rank Fusion (RRF). Must be registered BEFORE POST /entities
  // so Hono's first-match router does not confuse "recall" with an entity id.
  const recallEntitiesRoute = createRoute({
    method: "post",
    path: "/entities/recall",
    tags: ["Entities"],
    summary: "Hybrid semantic recall",
    description:
      "Combines Typesense keyword search and pgvector cosine similarity search, " +
      "merged via Reciprocal Rank Fusion (RRF k=60). Falls back to Typesense-only " +
      "when the embedding service is unavailable.",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              query: z.string().min(1),
              profileSlug: z.string().optional(),
              workspaceId: uuidQueryParam.optional(),
              limit: z.number().int().min(1).max(100).optional(),
            }),
          },
        },
      },
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Merged entity results",
        content: {
          "application/json": {
            schema: z.object({
              ...partialSearchSchema,
              entities: z.array(z.record(z.string(), z.unknown())),
              source: z.enum(["hybrid", "typesense"]),
            }),
          },
        },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(recallEntitiesRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId") as string;
    if (!userId) {
      return c.json({ error: "Unauthorized" }, 403);
    }

    const body = c.req.valid("json");
    const { query, profileSlug, workspaceId } = body;
    const limit = body.limit ?? 20;

    // Hybrid recall (pgvector + Typesense + RRF), optionally type-scoped — the
    // ONE canonical implementation, shared with the retrieval engine so the two
    // paths can't drift. (POST /entities/retrieve adds type inference on top.)
    const {
      ids: rankedIds,
      usedVector,
      vectorDown,
    } = await hybridRecall({
      query,
      userId,
      workspaceId,
      profileSlug,
      limit,
    });
    const source: "hybrid" | "typesense" = usedVector ? "hybrid" : "typesense";
    const partly = await partialSearch(vectorDown, {
      userId,
      query,
      workspaceId,
      kind: profileSlug,
    });

    if (rankedIds.length === 0) {
      return c.json(
        { ...partly, entities: [] as Record<string, unknown>[], source },
        200
      );
    }

    // ── Fetch full entity rows for top ids ─────────────────────────────────
    // Security: AND the floor predicate so a ranked-but-inaccessible id
    // (e.g. another user's pod-personal entity that slipped through the
    // vector/keyword index) cannot leak. The floor mirrors entityVisibleWhere:
    //   pod-personal rows → gated by userId;
    //   workspace rows    → gated by workspace membership (userVisibleWhere).
    try {
      const floor = ownerPrivateVisibleWhere(
        entities.workspaceId,
        entities.userId,
        userId
      );
      const rows = await db
        .select()
        .from(entities)
        .where(
          and(
            inArray(entities.id, rankedIds),
            isNull(entities.deletedAt),
            floor,
            // THE listing rule: a probe or demo (sample-project) row is
            // never a search hit.
            listableEntityWhere()
          )
        );

      // Re-sort to match RRF rank order
      const byId = new Map(rows.map((r) => [r.id, r]));
      const ordered = rankedIds
        .map((id) => byId.get(id))
        .filter((r): r is NonNullable<typeof r> => r !== undefined);

      return c.json(
        { ...partly, entities: ordered as Record<string, unknown>[], source },
        200
      );
    } catch (err) {
      logger.error({ err, userId }, "POST /entities/recall fetch failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Internal error" },
        httpStatusForTrpcError(err)
      ) as never; // typed routes can't take a union status; every status it can return is declared via trpcErrorResponses
    }
  });

  // ── POST /entities/retrieve ─────────────────────────────────────────────
  // Synap Retrieval Engine (Phase 1). Unlike /entities/recall (raw hybrid
  // signal), this INFERS the target entity type(s) + property hints from the
  // natural-language query and fuses unscoped recall with type-scoped recall,
  // so "who is the VP of Product" surfaces the person (with role=VP Product) and
  // "what did we decide" surfaces the decision — the queries raw recall missed at
  // top-K. Returns the `understanding` for glass-box retrieval + eval.
  // See team/platform/retrieval-architecture.mdx.
  const retrieveEntitiesRoute = createRoute({
    method: "post",
    path: "/entities/retrieve",
    tags: ["Entities"],
    summary: "Type-aware hybrid retrieval (Synap Retrieval Engine)",
    deprecated: true,
    description:
      "DEPRECATED — prefer POST /knowledge/search, whose semantic lane calls the exact same retrieve() SRE. Still functional for existing integrations. " +
      "Infers entity type(s) + property hints from the query, fuses unscoped + " +
      "type-scoped recall (RRF), and returns ranked entities plus the inferred " +
      "understanding. Phase 1 of the SRE.",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              query: z.string().min(1),
              workspaceId: uuidQueryParam.optional(),
              limit: z.number().int().min(1).max(100).optional(),
            }),
          },
        },
      },
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Ranked entities + retrieval understanding",
        content: {
          "application/json": {
            schema: z.object({
              ...partialSearchSchema,
              entities: z.array(z.record(z.string(), z.unknown())),
              understanding: z.record(z.string(), z.unknown()),
              source: z.enum(["hybrid", "typesense"]),
              verdict: z.enum(["confident", "ambiguous", "empty"]),
            }),
          },
        },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(retrieveEntitiesRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthenticated" }, 403);

    const body = c.req.valid("json");
    // Item 3 Part 3: confine a bound service key to its workspace (narrows this read).
    const workspaceId =
      getConfinedWorkspace(c, body.workspaceId ?? null) ?? null;

    try {
      // The CATALOG (for type inference) tracks the caller's lens, like recall.
      // A workspaceId PINS both (podProcedure checks membership and refuses an
      // archived one: an explicit choice). Without one the lens stays NULL and
      // listProfiles reads the caller's POD FLOOR — the union of every readable
      // workspace's profiles, the same `getAccessibleProfiles(userId, "")` the
      // knowledge doors use (resolveKnowledgeLens). It used to pin
      // `getUserAccessibleWorkspaceIds(userId)[0]`, the first row of an
      // UNORDERED read: an archived space there refused the whole read with a
      // 403, and otherwise a kind living in any other workspace was unnameable.
      const caller = await getCaller(c, { workspaceId });
      const { profiles: profileRows } = await caller.profiles.listProfiles({
        userId,
        workspaceId,
      });
      const catalog: ProfileCatalogEntry[] = profileRows.flatMap((p) => {
        const entry = toProfileCatalogEntry(p);
        return entry ? [entry] : [];
      });

      const result = await retrieve({
        query: body.query,
        userId,
        workspaceId, // caller's lens (null = pod-wide), NOT the catalog workspace
        limit: body.limit,
        catalog,
      });
      return c.json(
        {
          ...(await partialSearch(result.vectorDown, {
            userId,
            query: body.query,
            workspaceId,
          })),
          ...result,
        },
        200
      );
    } catch (err) {
      logger.error({ err, userId }, "POST /entities/retrieve failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Internal error" },
        httpStatusForTrpcError(err)
      ) as never; // typed routes can't take a union status; every status it can return is declared via trpcErrorResponses
    }
  });

  // ── POST /entities ──────────────────────────────────────────────────────
  // Creates an entity on behalf of a user. Auth via API key or session token.
  //
  // Returns the underlying tRPC result plus the resolved `effectiveWorkspaceId`
  // so callers can echo back the workspace the entity actually landed in
  // (useful for pod-wide profiles where workspaceId is null).
  const createEntityRoute = createRoute({
    method: "post",
    path: "/entities",
    tags: ["Entities"],
    summary: "Create an entity",
    description:
      "Creates an entity on behalf of a user. Honors profile.entityScope: " +
      "pod-wide profiles ignore workspaceId. Supports `Idempotency-Key`.",
    request: {
      body: {
        content: {
          "application/json": { schema: CreateEntityRequestSchema },
        },
      },
    },
    responses: {
      200: {
        description: "Created entity (with effectiveWorkspaceId echo)",
        content: {
          "application/json": { schema: CreateEntityResponseSchema },
        },
      },
      202: {
        // ONE proposal shape on every hub door: a governed write that became a
        // proposal is SUCCESS, and it carries its review link.
        description:
          "Proposed for review — `{ status: 'proposed', proposalId, reviewUrl }`",
        content: {
          "application/json": { schema: CreateEntityResponseSchema },
        },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Missing scope",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Referenced profile not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
      409: {
        description:
          "Conflict — the write cannot land as sent; the message names why. A same-name twin is NOT a conflict: an agent's create is filed for review with `duplicateCheck`.",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(createEntityRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }

    const body = c.req.valid("json");

    // Resolve the profile. Precedence: explicit profileId (UUID) → profileSlug →
    // deprecated `type` alias → "note" as a sane default. Previously this
    // hardcoded "bookmark" and ignored profileId entirely, so an agent creating
    // a task (by profileId) had it silently stored as a bookmark and never
    // appeared in profile-scoped views (e.g. the Task Board kanban).
    let profileSlug = body.profileSlug ?? body.type;
    if (body.profileId) {
      const byId = await db.query.profiles.findFirst({
        where: eq(profiles.id, body.profileId),
        columns: { slug: true },
      });
      if (!byId) {
        return c.json(
          { error: `profileId not found on this pod: ${body.profileId}` },
          400
        );
      }
      profileSlug = byId.slug;
    }
    if (!profileSlug) profileSlug = "note";

    // ALL rows for the slug, not findFirst: twins can carry different
    // entityScopes and this feeds an AUTH branch (pod-wide skips the
    // workspace-membership check) — fail closed: only skip the check when the
    // slug is UNAMBIGUOUSLY pod-wide across every row.
    const profileRows = await db.query.profiles.findMany({
      where: eq(profiles.slug, profileSlug),
      columns: { entityScope: true },
    });
    const isPodWide =
      profileRows.length === 0 ||
      profileRows.every((p) => p.entityScope === "pod");

    // Bind the acting identity to the authenticated principal (closes the IDOR:
    // a session caller can't act as another user via body.userId). For
    // workspace-scoped profiles, resolveActingContext also membership-checks the
    // target workspace for the resolved user. Pod-wide profiles need no
    // workspace, so we bind identity without forcing workspace resolution
    // (preserving the previous "pod-wide profiles ignore workspaceId" behavior).
    let userId: string;
    let effectiveWorkspaceId: string | null;
    if (isPodWide && !body.workspaceId) {
      const authUserId = c.get("userId") as string | undefined;
      if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
      const actingUserId = actingUserIdFor(c, body.userId);
      if (!actingUserId) {
        return c.json(
          { error: "userId does not match the authenticated session" },
          403
        );
      }
      userId = actingUserId;
      effectiveWorkspaceId = null;
    } else {
      // Reached when an explicit body.workspaceId is present, or the profile is
      // workspace-scoped. resolveActingContext binds the identity and verifies
      // the resolved user's membership in the (explicit-or-default) workspace.
      // Mirror the original: an explicit workspaceId is honored even for pod-wide
      // profiles; a workspace-scoped profile with no body.workspaceId lands in
      // the user's default (membership-checked) workspace.
      const acting = await resolveActingContext(c, body);
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      userId = acting.userId;
      // This branch is only reached with an explicit body.workspaceId or a
      // workspace-scoped profile, so the membership-checked workspace applies.
      effectiveWorkspaceId = acting.workspaceId;
    }

    // Item 3 Part 3: confine a bound service key to its workspace — clamp the
    // resolved workspace, then feed it to the caller ctx and the re-supplied
    // createEntity input below (input would otherwise win over the ctx pin).
    effectiveWorkspaceId =
      getConfinedWorkspace(c, effectiveWorkspaceId) ?? null;

    try {
      // body.agentUserId wins; fall back to the auto-injected context value so
      // agents using their own API key get proposal attribution without passing it.
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;
      const resolvedAgentUserId = body.agentUserId || ctxAgentUserId;

      const actorResolution = await resolveActorId(resolvedAgentUserId, userId);
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);
      // resolveActorId is kept for its validation side-effect above; the entity
      // is attributed via resolvedAgentUserId below, so its return is unused.

      const sessionId = (await sessionOfWrite(c, body.sessionId)) ?? null;
      const caller = await getCaller(c, {
        workspaceId: effectiveWorkspaceId,
        userId,
        sourceMessageId: body.sourceMessageId,
        sessionId,
      });
      const result = await caller.entities.createEntity({
        userId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        profileSlug,
        title: body.title,
        description: body.description,
        properties: body.properties,
        ...(body.projectId ? { projectId: body.projectId } : {}),
        // EXPLICIT workspace pin only (rung-1). `effectiveWorkspaceId` already
        // flows as the ambient/governance lens via getCaller above, so a
        // workspace-scope profile lands in its default workspace and a pod-scope
        // profile lands pod-wide — WITHOUT a pin. Passing the resolved default as
        // a pin here would wrongly workspace-pin pod-scope kinds (the four-door
        // bug). Only a caller-supplied `body.workspaceId` overrides entityScope.
        ...(body.workspaceId
          ? { workspaceId: effectiveWorkspaceId ?? undefined }
          : {}),
        // Long-form body → linked document (versioned). Must be forwarded here
        // or it's silently dropped before the entity-create document flow.
        ...(body.content ? { content: body.content } : {}),
        ...(body.reasoning ? { reasoning: body.reasoning } : {}),
        ...(body.source ? { source: body.source } : {}),
        // Kind + Facets: attach roles in the same call (handled by the governed
        // createEntity door, which attaches each after the entity materializes).
        ...(body.facets?.length ? { facets: body.facets } : {}),
        // Strong `external_id` identity anchor (`provider:id`) — registered as a
        // signal so a repeat create with the same value dedups. This is the ONLY
        // door that exposes external_id over Hub REST; the weak email/phone/url
        // auto-extraction can't express an opaque connector id.
        ...(body.externalId ? { externalId: body.externalId } : {}),
        ...(body.expectedLabel ? { expectedLabel: body.expectedLabel } : {}),
      });

      // ── Impact-aware writes (SHALLOW, exact-name) ─────────────────────────
      // Turn the agent from a blind writer into a gardener: tell it what already
      // exists under the same name, and auto-connect cross-profile facets.
      // ADVISORY — any failure here must NOT break the write (the entity is
      // already created above). The `resolution` block is purely additive.
      const { writeReceipt, resolution } = await buildCreateEntityReceipt({
        result: result as Record<string, unknown>,
        profileSlug,
        effectiveWorkspaceId,
        userId,
        scopes: c.get("scopes") as string[],
        title: body.title,
        titleSource: titleSourceFromProperties(body.properties),
        ...(body.projectId ? { projectId: body.projectId } : {}),
        ...(body.source ? { source: body.source } : {}),
        ...(resolvedAgentUserId ? { resolvedAgentUserId } : {}),
      });

      // Echo back the resolved workspace context so external callers can
      // confirm where the entity landed (especially useful when the body
      // omitted workspaceId and we resolved it from the profile's entityScope).
      return jsonGoverned(c, {
        ...result,
        effectiveWorkspaceId,
        writeReceipt,
        ...(resolution ? { resolution } : {}),
      });
    } catch (err) {
      logger.error({ err }, "createEntity failed");
      // Classify instead of a blanket 500: a PropertyValidationError (unknown /
      // invalid property) is a fixable CLIENT mistake and must come back as 400
      // with its message, so the agent can correct itself. Weak same-name dedup
      // is 409 with structured candidates (Phase 1). `facetErrorStatus`
      // (defined further down, same closure) already walks the cause chain and
      // duck-types the codes/names; genuinely-unknown errors still return 500.
      const status = facetErrorStatus(err);
      const message = err instanceof Error ? err.message : "Unknown error";
      // Surface structured weak-dedup / junk-title causes so agents can act
      // without re-parsing the prose message. Walk the cause chain (createCaller
      // may wrap domain TRPCErrors).
      let cause: {
        code?: string;
        candidates?: unknown;
        guidance?: string;
      } | null = null;
      let cursor: unknown = err;
      for (
        let depth = 0;
        cursor && typeof cursor === "object" && depth < 4;
        depth++
      ) {
        const c = cursor as {
          cause?: unknown;
          code?: unknown;
          candidates?: unknown;
          guidance?: unknown;
        };
        if (
          c.code === "ENTITY_WEAK_DEDUP" ||
          c.code === "ENTITY_JUNK_TITLE" ||
          (Array.isArray(c.candidates) && c.candidates.length > 0)
        ) {
          cause = {
            code: typeof c.code === "string" ? c.code : undefined,
            ...(Array.isArray(c.candidates)
              ? { candidates: c.candidates }
              : {}),
            ...(typeof c.guidance === "string" ? { guidance: c.guidance } : {}),
          };
          break;
        }
        // tRPCError.cause may be the structured payload directly
        if (c.cause && typeof c.cause === "object") {
          const nested = c.cause as {
            code?: unknown;
            candidates?: unknown;
            guidance?: unknown;
          };
          if (
            nested.code === "ENTITY_WEAK_DEDUP" ||
            nested.code === "ENTITY_JUNK_TITLE"
          ) {
            cause = {
              code: typeof nested.code === "string" ? nested.code : undefined,
              ...(Array.isArray(nested.candidates)
                ? { candidates: nested.candidates }
                : {}),
              ...(typeof nested.guidance === "string"
                ? { guidance: nested.guidance }
                : {}),
            };
            break;
          }
        }
        cursor = c.cause;
      }
      return c.json(
        {
          error: message,
          ...(cause?.code ? { code: cause.code } : {}),
          ...(cause?.candidates ? { candidates: cause.candidates } : {}),
          ...(cause?.guidance ? { guidance: cause.guidance } : {}),
        },
        status
      );
    }
  });

  // ── POST /entities/:entityId/attachments ────────────────────────────────
  // Upload an image (base64) and attach it to an existing entity — the SERVICE
  // (Hub-key) counterpart of the Kratos-authed multipart `POST /upload`. The
  // Discord bridge uses this to attach e.g. a selfie to a freshly-captured lead.
  //
  // Reuses `uploadBufferAsFileEntity` (the exact storage → document → file-entity
  // pipeline the /upload route runs), then LINKS the new file entity to the
  // target via the canonical entity↔entity `relations.create` procedure (which
  // inherits governance: an agent key either applies the edge or returns a
  // reviewable proposal). Relation TYPE is "references" — the established default
  // for generic entity associations (mirrors cell-instances' `relationType ??
  // "references"` and the seeded `references` relation def). "attachment" is NOT
  // used because it is not a seeded/built-in relation type and would be rejected
  // by relations.create's type validation.
  const attachEntityRoute = createRoute({
    method: "post",
    path: "/entities/{entityId}/attachments",
    tags: ["Entities"],
    summary: "Attach an image (uploaded or pre-stored) to an entity",
    description:
      "Service (Hub API-key) route. Two modes: (1) upload+link — base64-decode " +
      "an image, store it as a file entity (document + snapshot); (2) link-only " +
      "— pass `fileEntityId` to link a previously-stored orphan file. Either way " +
      "the file is linked to :entityId via a `references` relation. Upload mode: " +
      "max 10MB, image/* only. Requires scope hub-protocol.write.",
    request: {
      params: z.object({ entityId: uuidPathParam }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              userId: z.string().optional(),
              workspaceId: uuidQueryParam.optional(),
              // Upload+link mode: provide the image bytes. A NEW file entity is
              // created and linked.
              filename: z.string().min(1).optional(),
              mimeType: z.string().min(1).optional(),
              contentBase64: z.string().min(1).optional(),
              // Link-only mode: reference a file entity that was already stored
              // (e.g. via POST /files when the photo arrived uncaptioned). The
              // upload is skipped — only the `references` edge is created.
              fileEntityId: z.string().optional(),
            }),
          },
        },
      },
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Created file entity + link result",
        content: { "application/json": { schema: z.object({}).passthrough() } },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: { description: "Target entity not found" },
      413: {
        description: "File too large",
        content: { "application/json": { schema: ErrorSchema } },
      },
      415: {
        description: "Unsupported media type",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(attachEntityRoute, async (c): Promise<any> => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const { entityId } = c.req.valid("param");
    const body = c.req.valid("json");

    // Mode select: link-only when `fileEntityId` is present (skip the upload and
    // its byte guards), else upload+link (validate + decode the image bytes).
    const linkOnly = !!body.fileEntityId;
    let buffer: Buffer | undefined;
    if (!linkOnly) {
      if (!body.filename || !body.mimeType || !body.contentBase64) {
        return c.json(
          {
            error:
              "filename, mimeType and contentBase64 are required (or pass fileEntityId for link-only)",
          },
          400
        );
      }
      // image/* only + 10MB cap (same limits as the multipart /upload route).
      if (!body.mimeType.startsWith("image/")) {
        return c.json(
          { error: `Only image/* uploads are allowed (got ${body.mimeType})` },
          415
        );
      }
      try {
        buffer = Buffer.from(body.contentBase64, "base64");
      } catch {
        return c.json({ error: "contentBase64 is not valid base64" }, 400);
      }
      if (buffer.length === 0) {
        return c.json({ error: "Decoded file is empty" }, 400);
      }
      if (buffer.length > MAX_FILE_SIZE) {
        return c.json(
          {
            error: `File too large. Maximum size is ${MAX_FILE_SIZE / 1024 / 1024}MB`,
          },
          413
        );
      }
    }

    // Bind acting identity to the authenticated principal (service key may pass
    // body.userId for on-behalf-of; a session caller may not). Mirrors the PATCH
    // route below.
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const userId = actingUserIdFor(c, body.userId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }

    try {
      // Resolve + verify the TARGET entity is visible to the acting user, and
      // derive the workspace the attachment lands in from the target itself
      // (mirror of the PATCH guard). This ensures a caller can only attach to an
      // entity it can actually see, and keeps the file entity in the same lens.
      const target = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, entityId),
          isNull(entities.deletedAt),
          // WRITE-TARGET existence gate — NO facetLens (a role-shared read lens
          // must never authorize a write target). Canonical floor requires real
          // workspace membership for a workspaced target; a subsequent
          // the door's `canWrite` re-checks it before the write lands.
          accessScopeWhere({
            workspaceIdColumn: entities.workspaceId,
            entityIdColumn: entities.id,
            ownerColumn: entities.userId,
            userId,
          })
        ),
        columns: { id: true, workspaceId: true },
      });
      if (!target) return c.body(null, 404);
      // Attaching a file is a WRITE — it creates a file entity + relation in the
      // target's scope. The file ALWAYS lands in the target's own scope (never a
      // caller-supplied workspaceId — that would let a caller inject into a
      // foreign workspace via a pod-personal target). A workspace-scoped target
      // requires the WRITE role there (`canWrite`, the access door), not mere
      // membership or pod-read-visibility — reads must not authorize writes. A pod-personal target (null ws) is
      // already gated above to the caller's own entities.
      const effectiveWorkspaceId = target.workspaceId ?? null;
      if (
        effectiveWorkspaceId &&
        !(await canWrite(userPrincipal(userId), {
          workspace: effectiveWorkspaceId,
        }))
      ) {
        return c.json(
          { error: "Access denied: no write access to the entity's workspace" },
          403
        );
      }

      // A pod-scoped target (person / company / contact — entityScope 'pod', so
      // the row's workspaceId is null) has no workspace to host the
      // workspace-scoped `references` relation, and `relations.create` rejects a
      // null workspace. Fall back to the caller's workspace (validated) so the
      // file + link land in the caller's lens. SAFE: a null-workspace target is
      // already gated above to the caller's OWN entities, so this can never
      // inject into a foreign scope. This is what makes "attach a photo to a
      // contact" work (the primary capture case), since contacts are pod-scoped.
      let linkWorkspaceId: string | null = effectiveWorkspaceId;
      if (!linkWorkspaceId && body.workspaceId) {
        if (
          await canWrite(userPrincipal(userId), { workspace: body.workspaceId })
        ) {
          linkWorkspaceId = body.workspaceId;
        }
      }
      // Item 3 Part 3: confine a bound service key to its workspace — clamp the
      // resolved link workspace before it flows to the upload, the caller ctx,
      // and the re-supplied relations input below.
      linkWorkspaceId = getConfinedWorkspace(c, linkWorkspaceId) ?? null;

      // 1. Obtain the file entity id — either freshly uploaded (upload+link) or
      //    the pre-stored orphan the caller referenced (link-only). Upload lands
      //    the `file` entity (document + v1 snapshot) in the target's workspace.
      let uploaded:
        Awaited<ReturnType<typeof uploadBufferAsFileEntity>> | undefined;
      let fileEntityId: string;
      if (linkOnly) {
        fileEntityId = body.fileEntityId as string;
      } else {
        uploaded = await uploadBufferAsFileEntity({
          userId,
          workspaceId: linkWorkspaceId,
          buffer: buffer as Buffer,
          mimeType: body.mimeType as string,
          filename: body.filename as string,
        });
        fileEntityId = uploaded.entity.id;
      }

      // 2. LINK target --references--> file via the canonical relations.create
      //    procedure. GOVERNANCE (capture path = no proposals): this `references`
      //    edge AUTO-APPLIES rather than filing a proposal because `relation.create`
      //    is in DEFAULT_AUTO_APPROVE (@synap/governance-policy) — so the agent
      //    policy ladder resolves to "execute" whether the edge is attributed to
      //    the caller's own agent or (on the X-Capture path, below) the seeded
      //    Capture agent, whose explicit autoApproveFor also covers relation.create.
      //    Workspace-write RBAC is still enforced by the membership check above.
      const scopes = c.get("scopes") as string[];
      // On the capture path (X-Capture: 1) attribute the `references` edge to the
      // seeded Capture agent so the link carries "captured by Capture" provenance;
      // a non-capture caller keeps its own agent identity.
      const relAgentUserId = await resolveCaptureActorUserId(
        c,
        c.get("agentUserId") as string | undefined
      );
      const relCtx = await createHubProtocolCallerContext(
        userId,
        scopes,
        linkWorkspaceId ?? undefined,
        undefined,
        undefined,
        relAgentUserId
      );
      const relCaller = relationsRouter.createCaller(
        relCtx as Parameters<typeof relationsRouter.createCaller>[0]
      );
      let link: unknown = null;
      try {
        link = await relCaller.create({
          sourceEntityId: entityId,
          targetEntityId: fileEntityId,
          type: "references",
          ...(linkWorkspaceId ? { workspaceId: linkWorkspaceId } : {}),
        });
      } catch (relErr) {
        // The file entity IS created; surface the link failure without losing it.
        logger.warn(
          { relErr, entityId, fileEntityId },
          "attachment: relation create failed"
        );
        link = {
          error:
            relErr instanceof Error ? relErr.message : "relation create failed",
        };
      }

      // Presigned url for the image if storage can mint one; else the stored url.
      // Only present in upload mode (link-only has no fresh upload to sign).
      let url = uploaded?.url;
      if (uploaded) {
        try {
          url = await storage.getSignedUrl(uploaded.storageKey, 3600, {
            contentType: body.mimeType as string,
          });
        } catch {
          // Non-fatal — fall back to the canonical storage url.
        }
      }

      return c.json(
        {
          fileEntityId,
          ...(uploaded ? { documentId: uploaded.document.id, url } : {}),
          link,
        },
        200
      );
    } catch (err) {
      logger.error({ err, entityId }, "POST /entities/:id/attachments failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /entities/:entityId/source-file ─────────────────────────────────
  // Attach a raw source blob (WAV, PDF, …) as PROVENANCE on an existing entity
  // without creating a second `file` entity. Shared with capture keepRaw via
  // storeEntitySourceBlob. Hub API-key door so CLI bulk import (Superwhisper)
  // does not need a Kratos cookie.
  //
  // Accepts multipart/form-data (preferred for audio) OR JSON base64 for small
  // blobs. Max SOURCE_BLOB_MAX_BYTES (32MB). audio/* | video/* | image/* |
  // application/pdf | application/octet-stream allowed.
  app.post("/entities/:entityId/source-file", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const entityId = requireUuidParam(c, "entityId");
    if (entityId instanceof Response) return entityId;
    if (!entityId) {
      return c.json({ error: "entityId is required" }, 400);
    }

    const acting = await resolveActingContext(c, {});
    if (!acting.ok) {
      return c.json({ error: acting.error }, acting.status);
    }
    const userId = acting.userId;

    // Confirm the entity exists and is owned by the acting user (pod-wide or workspace).
    const existing = await db.query.entities.findFirst({
      where: and(eq(entities.id, entityId), eq(entities.userId, userId)),
      columns: { id: true, workspaceId: true },
    });
    if (!existing) {
      return c.json({ error: "Entity not found" }, 404);
    }

    const contentType = c.req.header("content-type") ?? "";
    let buffer: Buffer;
    let mimeType: string;
    let filename: string | undefined;
    let workspaceId: string | null | undefined = existing?.workspaceId ?? null;

    try {
      if (contentType.includes("multipart/form-data")) {
        const body = await c.req.parseBody({ all: true });
        const file = body["file"];
        if (!file || !(file instanceof File)) {
          return c.json(
            { error: "file is required (multipart file field)" },
            400
          );
        }
        mimeType = file.type || "application/octet-stream";
        filename = file.name || undefined;
        if (typeof body["workspaceId"] === "string" && body["workspaceId"]) {
          workspaceId = body["workspaceId"];
        }
        if (file.size > SOURCE_BLOB_MAX_BYTES) {
          return c.json(
            {
              error: `File too large. Maximum size is ${SOURCE_BLOB_MAX_BYTES / 1024 / 1024}MB`,
            },
            413
          );
        }
        buffer = Buffer.from(await file.arrayBuffer());
      } else {
        // JSON: { contentBase64, mimeType, filename?, workspaceId? }
        const body = (await c.req.json()) as {
          contentBase64?: string;
          mimeType?: string;
          filename?: string;
          workspaceId?: string | null;
        };
        if (!body.contentBase64 || !body.mimeType) {
          return c.json(
            {
              error:
                "contentBase64 and mimeType are required (or use multipart/form-data with file)",
            },
            400
          );
        }
        mimeType = body.mimeType;
        filename = body.filename;
        if (body.workspaceId !== undefined) workspaceId = body.workspaceId;
        buffer = Buffer.from(body.contentBase64, "base64");
      }
    } catch (err) {
      logger.warn({ err, entityId }, "source-file body parse failed");
      return c.json({ error: "Invalid request body" }, 400);
    }

    // Allow media + common document binaries. Not a free-for-all of every MIME.
    const allowed =
      mimeType.startsWith("audio/") ||
      mimeType.startsWith("video/") ||
      mimeType.startsWith("image/") ||
      mimeType === "application/pdf" ||
      mimeType === "application/octet-stream" ||
      mimeType === "application/json" ||
      mimeType.startsWith("text/");
    if (!allowed) {
      return c.json(
        { error: `MIME type not allowed for source-file: ${mimeType}` },
        415
      );
    }

    // Item 3 Part 3: confine a bound service key to its workspace before the
    // DIRECT storeEntitySourceBlob write.
    workspaceId = getConfinedWorkspace(c, workspaceId) ?? null;

    try {
      const result = await storeEntitySourceBlob({
        database: db,
        userId,
        entityId,
        buffer,
        mimeType,
        filename,
        workspaceId: workspaceId ?? null,
      });
      // Governance may park the attach (this is an agent-reachable door). The
      // bytes are staged and ride the proposal, so approval attaches them —
      // return the review handle rather than a false `ok`.
      if (result.status === "proposed") {
        return jsonGoverned(c, {
          ok: false as const,
          status: "proposed" as const,
          entityId,
          proposalId: result.proposalId,
          proposalType: result.proposalType,
          reviewUrl: result.reviewUrl,
          documentId: result.staged.documentId,
          size: result.staged.size,
          mimeType: result.staged.mimeType,
        });
      }
      return c.json({
        ok: true as const,
        entityId,
        documentId: result.documentId,
        storageKey: result.storageKey,
        storageUrl: result.storageUrl,
        size: result.size,
        mimeType: result.mimeType,
      });
    } catch (err) {
      if (err instanceof SourceBlobTooLargeError) {
        return c.json({ error: err.message }, 413);
      }
      if (err instanceof SourceBlobEmptyError) {
        return c.json({ error: err.message }, 400);
      }
      logger.error(
        { err, entityId, userId },
        "POST /entities/:id/source-file failed"
      );
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /files ─────────────────────────────────────────────────────────
  // Standalone (orphan) upload — store a blob as a human-owned `document`
  // entity with NO target to link to yet. Returns the entity id so it can be
  // linked later via POST /entities/{id}/attachments (link-only mode).
  //
  // Two request shapes (plain Hono route so multipart is accepted — an
  // OpenAPIHono route validates a single JSON body only, per the source-file
  // precedent above):
  //   • multipart/form-data { file, workspaceId?, userId? } — ARBITRARY mime,
  //     up to MAX_FILE_SIZE (the general agent upload door).
  //   • application/json { workspaceId, filename, mimeType, contentBase64,
  //     userId? } — ANY allowed mime (same `isAllowedMimeType` allowlist as the
  //     multipart branch). Originally the Discord image carry-through contract
  //     (Wave 1); the mime gate is now the shared allowlist, not image/* only.
  // Either way the blob flows through the GOVERNED create
  // (`createGovernedFileEntityFromBuffer`, provenance = the agent for an agent
  // key). Response shape stays `{ fileEntityId, documentId }` when applied, or
  // the proposal handle under a stricter policy.
  app.post("/files", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }

    // Bound the unreviewed-upload vector per key (30/min). This is a plain Hono
    // route, so map the tRPC-shaped rate-limit throw to a 429 response.
    try {
      checkHubRateLimit(c.get("apiKeyId") as string | undefined, "files");
    } catch {
      return c.json({ error: "Rate limit exceeded for /files" }, 429);
    }

    const contentType = c.req.header("content-type") ?? "";
    // Multipart = the general agent upload door; JSON/base64 = the original
    // Discord image contract. Both go through the GOVERNED create path below.
    const isMultipart = contentType.includes("multipart/form-data");
    let buffer: Buffer;
    let mimeType: string;
    let filename: string;
    let bodyUserId: string | undefined;
    let bodyWorkspaceId: string | undefined;
    let bodyTitle: string | undefined;
    // Multipart only: same entity-shaping fields as the Kratos `/upload` door
    // (one parser), plus an explicit `targetWorkspaceId` placement pin.
    let entityFields: UploadEntityFields | undefined;
    let pinWorkspace = false;

    try {
      if (isMultipart) {
        // Multipart: arbitrary mime, up to MAX_FILE_SIZE.
        const body = await c.req.parseBody({ all: true });
        const file = body["file"];
        if (!file || !(file instanceof File)) {
          return c.json(
            { error: "file is required (multipart file field)" },
            400
          );
        }
        mimeType = file.type || "application/octet-stream";
        filename = file.name || "file";
        if (typeof body["userId"] === "string" && body["userId"]) {
          bodyUserId = body["userId"];
        }
        if (typeof body["workspaceId"] === "string" && body["workspaceId"]) {
          bodyWorkspaceId = body["workspaceId"];
        }
        if (typeof body["title"] === "string" && body["title"]) {
          bodyTitle = body["title"];
        }
        const fields = parseUploadEntityFields(body);
        if ("error" in fields) return c.json({ error: fields.error }, 400);
        entityFields = fields;
        const pin = resolveWorkspacePin(body, bodyWorkspaceId);
        if ("error" in pin) return c.json({ error: pin.error }, 400);
        bodyWorkspaceId = pin.workspaceId;
        pinWorkspace = pin.pinWorkspace;
        if (file.size > MAX_FILE_SIZE) {
          return c.json(
            {
              error: `File too large. Maximum size is ${MAX_FILE_SIZE / 1024 / 1024}MB`,
            },
            413
          );
        }
        buffer = Buffer.from(await file.arrayBuffer());
      } else {
        // JSON base64: any allowed mime (gated by isAllowedMimeType below).
        const body = (await c.req.json()) as {
          userId?: string;
          workspaceId?: string;
          filename?: string;
          mimeType?: string;
          contentBase64?: string;
          title?: string;
        };
        if (
          !body.workspaceId ||
          !body.filename ||
          !body.mimeType ||
          !body.contentBase64
        ) {
          return c.json(
            {
              error:
                "workspaceId, filename, mimeType and contentBase64 are required (or use multipart/form-data with a file field)",
            },
            400
          );
        }
        // Mime is NOT gated to image/* here anymore: the shared
        // `isAllowedMimeType(mimeType)` check below (same allowlist the multipart
        // branch uses) governs BOTH branches → base64 now accepts any allowed
        // type (image/audio/video + the docs allowlist), 415 otherwise.
        mimeType = body.mimeType;
        filename = body.filename;
        bodyUserId = body.userId;
        bodyWorkspaceId = body.workspaceId;
        if (typeof body.title === "string" && body.title)
          bodyTitle = body.title;
        buffer = Buffer.from(body.contentBase64, "base64");
      }
    } catch (err) {
      logger.warn({ err }, "POST /files body parse failed");
      return c.json({ error: "Invalid request body" }, 400);
    }

    if (buffer.length === 0) {
      return c.json({ error: "Decoded file is empty" }, 400);
    }
    // Per-mime cap (C4), bounded by 10MB on this buffered door — larger files
    // go through POST /files/uploads (presigned).
    const maxBytes = maxBufferedUploadBytes(mimeType);
    if (buffer.length > maxBytes) {
      return c.json(
        {
          error: `File too large. Maximum size is ${maxBytes / 1024 / 1024}MB here — use POST /files/uploads for larger files`,
        },
        413
      );
    }
    // Same MIME allowlist as the Kratos `/upload` route — generalizing this door
    // to arbitrary mime must NOT open a stored-XSS vector (SVG/HTML served back
    // with the uploaded Content-Type). image/audio/video + a docs allowlist only.
    if (!isAllowedMimeType(mimeType)) {
      return c.json({ error: mimeTypeNotAllowedMessage(mimeType) }, 415);
    }

    // Bind acting identity to the authenticated principal (service key may pass
    // body.userId for on-behalf-of; a session caller may not). Mirrors the
    // attachments route.
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const userId = actingUserIdFor(c, bodyUserId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }

    if (!bodyWorkspaceId) {
      return c.json({ error: "workspaceId is required" }, 400);
    }
    // Item 3 Part 3: confine a bound service key to its workspace before the
    // write-role check and the governed create.
    const workspaceId =
      getConfinedWorkspace(c, bodyWorkspaceId) ?? bodyWorkspaceId;

    // Writing into a workspace requires the WRITE role there — membership
    // alone (a viewer) must not authorize writes (same rule as the attachments
    // route). The workspace is a storage-path + auth context signal; the
    // governed create below places the entity.
    if (!(await canWrite(userPrincipal(userId), { workspace: workspaceId }))) {
      return c.json(
        { error: "Access denied: no write access to the target workspace" },
        403
      );
    }

    const agentUserId = c.get("agentUserId") as string | undefined;

    // ── Both modes: GOVERNED path ──────────────────────────────────────────
    // Store the blob → documents row + immutable v1 version (NO entity), then
    // mint the `file` entity through the GOVERNED `entities.create` procedure so
    // this write passes the SAME permission membrane as every other create:
    // auto-applied when `entity.create ∈ DEFAULT_AUTO_APPROVE` (the common
    // `synap upload` case, so the file still lands immediately), or returned as a
    // `proposed` handle under a stricter workspace policy. The store→govern core
    // now lives in `createGovernedFileEntityFromBuffer` so the MCP tool can reuse
    // the SAME governed entry point without HTTP.
    try {
      const result = await createGovernedFileEntityFromBuffer({
        buffer,
        mimeType,
        filename,
        title: bodyTitle,
        userId,
        workspaceId,
        // Honest provenance: general agent upload door — attributed to the agent,
        // never falsified as human.
        agentUserId,
        scopes: c.get("scopes") as string[],
        sessionId: c.get("sessionId") ?? null,
        keyType: c.get("keyType") as string | undefined,
        keyWorkspaceId: c.get("keyWorkspaceId") as string | null | undefined,
        profileSlug: entityFields?.profileSlug,
        storageKeyProperty: entityFields?.storageKeyProperty,
        properties: entityFields?.properties,
        pinWorkspace,
      });
      return respondGovernedFile(c, result);
    } catch (err) {
      logger.error({ err }, "POST /files failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── GET /files/{entityId}/url ───────────────────────────────────────────
  // A signed GET for a file entity's blob — the key-usable twin of the Kratos
  // `GET /api/files/:entityId/url`, through the SAME `signFileEntityUrl` (one
  // read floor, one 403/404 split, one `{ url, expiresAt, mimeType }` shape).
  // The read is `loadSignableFileEntity` → `scopedDb(entities)`, which ANDs
  // the key's grant (`grantReadPredicate`): a key granted workspace X gets 403
  // for a file in workspace Y. Listed grant-safe in GRANT_SAFE_REST_READS for
  // that reason. URL only — the signer forces `attachment` and never
  // overrides the stored type (D10), so an active blob cannot render from it.
  app.get("/files/:entityId/url", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const entityId = c.req.param("entityId");
    // Shape-check first: the id reaches a `uuid` column, where a typo would
    // throw invalid-uuid-syntax and read as a server fault.
    if (!isUuid(entityId)) {
      return c.json(
        { error: `Invalid entityId: "${entityId}" is not a uuid` },
        400
      );
    }
    try {
      const result = await signFileEntityUrl(userId, entityId);
      return result.ok
        ? c.json(result.body)
        : c.json({ error: result.error }, result.status);
    } catch (err) {
      logger.error({ err, entityId }, "Hub file URL signing failed");
      return c.json(
        { error: "Failed to generate URL" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /files/{entityId}/transcribe ───────────────────────────────────
  // Speech-to-text of a stored audio/video file entity: `{ text, lang? }`.
  // The SAME read floor as `GET /files/{entityId}/url` (`readableFileEntity`
  // → `scopedDb(entities)`, the key's grant ANDed), then the ONE stored-media
  // transcription core (`transcribeStoredMedia`: owner-only, audio/* or an
  // inline video type, ≤ 20 MB, the IS provider call) — never a second
  // provider call. Persists nothing.
  //
  // Scope: `hub-protocol.read`, like `POST /knowledge/answer` — an AI spend
  // that writes nothing. Budget: the edge AI rate class (`ai_interactive`,
  // rate-limit-classes.ts) plus the IS's own LLM budget, as the Kratos twin
  // `POST /api/media/transcribe` relies on.
  app.post("/files/:entityId/transcribe", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const entityId = c.req.param("entityId");
    if (!isUuid(entityId)) {
      return c.json(
        { error: `Invalid entityId: "${entityId}" is not a uuid` },
        400
      );
    }
    try {
      const readable = await readableFileEntity(userId, entityId);
      if (!readable.ok) {
        return c.json({ error: readable.error }, readable.status);
      }
      if (!readable.entity.documentId) {
        return c.json(
          { error: "File has no stored document", code: "not_found" },
          404
        );
      }
      const result = await transcribeStoredMedia(
        readable.entity.documentId,
        userId
      );
      if ("text" in result) return c.json(result);
      const answer = TRANSCRIBE_FAILURE[result.failed];
      if (result.failed === "unavailable" || result.failed === "refused") {
        logger.warn(
          { entityId, failed: result.failed, detail: result.detail },
          "Hub file transcription did not complete"
        );
      }
      return c.json(
        { error: answer.error, code: result.failed },
        answer.status
      );
    } catch (err) {
      logger.error({ err, entityId }, "Hub file transcription failed");
      return c.json(
        { error: "Failed to transcribe" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /files/uploads ─────────────────────────────────────────────────
  // Presigned (large-file) lane, step 1. JSON { workspaceId, filename,
  // mimeType, size, userId? } → { uploadUrl, method, headers, uploadToken,
  // expiresAt, maxBytes }. The client PUTs the bytes to `uploadUrl` (straight
  // to object storage — the API never holds them), then calls finalize. Caps
  // per mime (C4): video 500MB, audio 100MB, zip 200MB, fonts 5MB, else 10MB.
  app.post("/files/uploads", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    try {
      checkHubRateLimit(c.get("apiKeyId") as string | undefined, "files");
    } catch {
      return c.json({ error: "Rate limit exceeded for /files" }, 429);
    }
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const bodyUserId =
      typeof body.userId === "string" ? body.userId : undefined;
    const userId = actingUserIdFor(c, bodyUserId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }
    const pin = resolveWorkspacePin(
      body,
      typeof body.workspaceId === "string" && body.workspaceId
        ? body.workspaceId
        : undefined
    );
    if ("error" in pin) return c.json({ error: pin.error }, 400);
    if (!pin.workspaceId) {
      return c.json({ error: "workspaceId is required" }, 400);
    }
    const workspaceId =
      getConfinedWorkspace(c, pin.workspaceId) ?? pin.workspaceId;
    if (!(await canWrite(userPrincipal(userId), { workspace: workspaceId }))) {
      return c.json(
        { error: "Access denied: no write access to the target workspace" },
        403
      );
    }
    try {
      const ticket = await requestPresignedUpload({
        userId,
        workspaceId,
        filename: typeof body.filename === "string" ? body.filename : "",
        mimeType: typeof body.mimeType === "string" ? body.mimeType : "",
        size: Number(body.size),
      });
      if (!ticket.ok) {
        return c.json(
          { error: ticket.error, code: ticket.code },
          ticket.status
        );
      }
      const { ok: _ok, ...rest } = ticket;
      return c.json(rest, 200);
    } catch (err) {
      logger.error({ err }, "POST /files/uploads failed");
      return c.json(
        { error: "Failed to prepare upload" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /files/uploads/finalize ────────────────────────────────────────
  // Step 3. JSON { uploadToken, title?, profileSlug?, storageKeyProperty?,
  // properties?, targetWorkspaceId?, userId? }. Verifies the object landed
  // (size + type), then mints the entity through the SAME governed path as the
  // multipart `/files` door → `{ fileEntityId, documentId }` or a proposal.
  app.post("/files/uploads/finalize", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    try {
      checkHubRateLimit(c.get("apiKeyId") as string | undefined, "files");
    } catch {
      return c.json({ error: "Rate limit exceeded for /files" }, 429);
    }
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const bodyUserId =
      typeof body.userId === "string" ? body.userId : undefined;
    const userId = actingUserIdFor(c, bodyUserId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }
    const fields = parseUploadEntityFields(body);
    if ("error" in fields) return c.json({ error: fields.error }, 400);
    const uploadToken =
      typeof body.uploadToken === "string" ? body.uploadToken : "";
    // The workspace was bound into the token at request time; re-check the
    // write role + key confinement on it now (membership may have changed).
    const bound = parsePresignedUploadKey(uploadToken);
    if (bound?.workspaceId) {
      const confined = getConfinedWorkspace(c, bound.workspaceId);
      if (confined && confined !== bound.workspaceId) {
        return c.json({ error: "Key is confined to another workspace" }, 403);
      }
      if (
        !(await canWrite(userPrincipal(userId), {
          workspace: bound.workspaceId,
        }))
      ) {
        return c.json(
          { error: "Access denied: no write access to the target workspace" },
          403
        );
      }
    }
    const pin = resolveWorkspacePin(body, bound?.workspaceId ?? undefined);
    if ("error" in pin) return c.json({ error: pin.error }, 400);
    const agentUserId = c.get("agentUserId") as string | undefined;
    const title = typeof body.title === "string" ? body.title : undefined;
    try {
      // Before the stored document exists: a refusal leaves nothing behind.
      assertUploadPropertiesAskFree(fields.properties, agentUserId);
      const fin = await storeDocumentFromPresignedUpload({
        userId,
        uploadToken,
        title,
        actorAgentUserId: agentUserId,
        profileSlug: fields.profileSlug,
      });
      if (!fin.ok) {
        return c.json({ error: fin.error, code: fin.code }, fin.status);
      }
      if (!fin.workspaceId) {
        return c.json({ error: "workspaceId is required" }, 400);
      }
      const result = await createGovernedFileEntityForStoredDocument(
        fin.stored,
        {
          mimeType: fin.mimeType,
          filename: fin.filename,
          title,
          userId,
          workspaceId: fin.workspaceId,
          agentUserId,
          scopes: c.get("scopes") as string[],
          sessionId: c.get("sessionId") ?? null,
          keyType: c.get("keyType") as string | undefined,
          keyWorkspaceId: c.get("keyWorkspaceId") as string | null | undefined,
          profileSlug: fields.profileSlug,
          storageKeyProperty: fields.storageKeyProperty,
          properties: fields.properties,
          pinWorkspace: pin.pinWorkspace,
        }
      );
      return respondGovernedFile(c, result);
    } catch (err) {
      logger.error({ err }, "POST /files/uploads/finalize failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /entities/batch-update ─────────────────────────────────────────
  // R1 batch writes: a THIN door over Hub `updateEntities` (the shared
  // `updateEntities` service). Static path, registered before any
  // `/entities/{entityId}` route. Full validation (the strict patch) happens
  // in the hub procedure; this schema only shapes the OpenAPI document.
  const batchUpdateEntitiesRoute = createRoute({
    method: "post",
    path: "/entities/batch-update",
    tags: ["Entities"],
    summary: "Update many entities in one governed call",
    description:
      "Up to 500 items `{id, patch, expected?}`. Each item is written now (when " +
      "governance would auto-approve it), collected into ONE review proposal, " +
      "denied, or skipped. `validate: true` returns the per-item verdict and " +
      "writes nothing. `idempotencyKey` (or the `Idempotency-Key` header) " +
      "replays the first call's receipt.",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              userId: z.string().optional(),
              agentUserId: z.string().uuid().optional(),
              workspaceId: z.string().uuid().optional(),
              sessionId: z.string().uuid().optional(),
              items: z
                .array(
                  z.object({
                    id: z.string().uuid(),
                    patch: z.record(z.string(), z.unknown()),
                    expected: z
                      .object({ title: z.string().nullable().optional() })
                      .optional(),
                  })
                )
                .min(1)
                .max(500),
              idempotencyKey: z.string().optional(),
              validate: z.boolean().optional(),
              reasoning: z.string().optional(),
            }),
          },
        },
      },
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description:
          "Per-item receipt: applied / proposed (one pack) / denied / skipped",
        content: { "application/json": { schema: z.object({}).passthrough() } },
      },
    },
  });

  app.openapi(batchUpdateEntitiesRoute, async (c): Promise<any> => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const body = c.req.valid("json");
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const userId = actingUserIdFor(c, body.userId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }
    try {
      const caller = await getCaller(c, {
        workspaceId: getConfinedWorkspace(c, body.workspaceId ?? null) ?? null,
        userId,
        sessionId: (await sessionOfWrite(c, body.sessionId)) ?? null,
      });
      // body.agentUserId wins; fall back to the auto-injected context value so
      // agents using their own API key get proposal attribution without passing it.
      const resolvedAgentUserId =
        body.agentUserId || (c.get("agentUserId") as string | undefined);
      const result = await caller.entities.updateEntities({
        userId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        items: body.items as Parameters<
          typeof caller.entities.updateEntities
        >[0]["items"],
        ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
        ...(body.validate !== undefined ? { validate: body.validate } : {}),
        ...(body.reasoning ? { reasoning: body.reasoning } : {}),
      });
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err }, "POST /entities/batch-update failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /entities/batch-delete ─────────────────────────────────────────
  // Many records, ONE approval: a THIN door over Hub `deleteEntities`. Static
  // path, registered before any `/entities/{entityId}` route.
  const batchDeleteEntitiesRoute = createRoute({
    method: "post",
    path: "/entities/batch-delete",
    middleware: [
      hubDoor({
        class: "governed",
        act: "record.delete",
        target: {
          on: "row",
          table: "entities",
          field: "entityIds",
          list: true,
        },
      }),
    ],
    tags: ["Entities"],
    summary: "Ask to delete many entities with one approval",
    description:
      `Files ONE proposal to delete up to ${DELETE_PACK_MAX_ITEMS} entities. Always a ` +
      "proposal, whatever the key: nothing is deleted until a person approves it. " +
      "Entities already gone, not visible, or not the person's to delete are left out " +
      "and counted by reason (`leftOut`). Approving soft-deletes the rest, keeps any a " +
      "person changed meanwhile, and one Undo puts them all back. Supports " +
      "`Idempotency-Key`.",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              userId: z.string().optional(),
              agentUserId: z.string().uuid().optional(),
              workspaceId: z.string().uuid().optional(),
              sessionId: z.string().uuid().optional(),
              entityIds: z
                .array(z.string().uuid())
                .min(1)
                .max(DELETE_PACK_MAX_ITEMS),
              reasoning: z.string().optional(),
            }),
          },
        },
      },
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description:
          "`proposed` (with `proposalId`, `count`, `kinds`, `leftOut`), or `nothing_to_remove`",
        content: { "application/json": { schema: z.object({}).passthrough() } },
      },
    },
  });

  app.openapi(batchDeleteEntitiesRoute, async (c): Promise<any> => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const body = c.req.valid("json");
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const userId = actingUserIdFor(c, body.userId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }
    try {
      const caller = await getCaller(c, {
        workspaceId: getConfinedWorkspace(c, body.workspaceId ?? null) ?? null,
        userId,
        sessionId: (await sessionOfWrite(c, body.sessionId)) ?? null,
      });
      const resolvedAgentUserId =
        body.agentUserId || (c.get("agentUserId") as string | undefined);
      const result = await caller.entities.deleteEntities({
        userId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        entityIds: body.entityIds,
        ...(body.reasoning ? { reasoning: body.reasoning } : {}),
      });
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err }, "POST /entities/batch-delete failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── PATCH /entities/:entityId ───────────────────────────────────────────
  // Requires workspaceId in body for workspace-scoped update (same event chain).
  const updateEntityRoute = createRoute({
    method: "patch",
    path: "/entities/{entityId}",
    tags: ["Entities"],
    summary: "Update an entity",
    description:
      "Patch entity title / preview / metadata, attach an existing document as its body (`documentId`, `replaceBody`), or file a pod-wide record for a space (`homeWorkspaceId`). Supports `Idempotency-Key`.",
    request: {
      params: z.object({ entityId: uuidPathParam }),
      body: {
        content: {
          "application/json": { schema: UpdateEntityRequestSchema },
        },
      },
    },
    responses: {
      200: {
        description: "Updated entity",
        content: {
          "application/json": { schema: UpdateEntityResponseSchema },
        },
      },
      409: {
        description:
          "Stale status (`expectedStatus` no longer holds) — nothing written",
        content: {
          "application/json": { schema: LifecycleConflictResponseSchema },
        },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Entity not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(updateEntityRoute, async (c): Promise<any> => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const { entityId } = c.req.valid("param");
    const body = c.req.valid("json");

    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const userId = actingUserIdFor(c, body.userId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }

    try {
      const target = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, entityId),
          isNull(entities.deletedAt),
          // WRITE-TARGET existence gate (PATCH) — NO facetLens. Canonical floor
          // requires real membership for a workspaced target; the write proceeds
          // through the governed caller below.
          accessScopeWhere({
            workspaceIdColumn: entities.workspaceId,
            entityIdColumn: entities.id,
            ownerColumn: entities.userId,
            userId,
          })
        ),
        columns: { id: true, workspaceId: true },
      });
      if (!target) return c.body(null, 404);
      if (body.workspaceId) {
        if (!(await verifyWorkspaceReadAccess(userId, body.workspaceId))) {
          return c.json({ error: "Access denied to requested workspace" }, 403);
        }
      }
      // Item 3 Part 3: confine a bound service key to its workspace — clamp the
      // resolved workspace before it flows to the caller ctx and the re-supplied
      // targetWorkspaceId input below.
      const effectiveWorkspaceId =
        getConfinedWorkspace(
          c,
          target.workspaceId ?? body.workspaceId ?? null
        ) ?? null;
      if (
        body.workspaceId &&
        target.workspaceId &&
        body.workspaceId !== target.workspaceId
      ) {
        return c.json(
          { error: "workspaceId does not match the entity's workspace" },
          400
        );
      }
      if (
        effectiveWorkspaceId &&
        !(await verifyWorkspaceReadAccess(userId, effectiveWorkspaceId))
      ) {
        return c.json({ error: "Access denied to entity's workspace" }, 403);
      }

      // body.agentUserId wins; else on the capture path (X-Capture: 1) attribute
      // the update to the seeded Capture agent so entity.update auto-approves (its
      // explicit autoApproveFor covers it); otherwise fall back to the auto-injected
      // context value so agents using their own API key get proposal attribution.
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;
      const resolvedAgentUserId =
        body.agentUserId ||
        (await resolveCaptureActorUserId(c, ctxAgentUserId));

      const actorResolution = await resolveActorId(resolvedAgentUserId, userId);
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);
      // resolveActorId is kept for its validation side-effect above; the entity
      // is attributed via resolvedAgentUserId below, so its return is unused.
      const sessionId = (await sessionOfWrite(c, body.sessionId)) ?? null;
      const caller = await getCaller(c, {
        workspaceId: effectiveWorkspaceId,
        userId,
        sourceMessageId: body.sourceMessageId,
        sessionId,
      });
      const result = await caller.entities.updateEntity({
        entityId,
        userId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        title: body.title,
        preview: body.preview,
        metadata: body.metadata,
        ...(body.workspaceId
          ? { targetWorkspaceId: effectiveWorkspaceId ?? undefined }
          : {}),
        ...(body.deleteProperties
          ? { deleteProperties: body.deleteProperties }
          : {}),
        ...(body.reasoning ? { reasoning: body.reasoning } : {}),
        ...(body.expectedStatus !== undefined
          ? { expectedStatus: body.expectedStatus }
          : {}),
        ...moveHoldArgs(body),
        ...(body.documentId ? { documentId: body.documentId } : {}),
        ...(body.replaceBody ? { replaceBody: true } : {}),
        ...(body.homeWorkspaceId !== undefined
          ? { homeWorkspaceId: body.homeWorkspaceId }
          : {}),
      });
      if (result.status === "conflict") return c.json(result, 409);

      // ── Impact-aware writes (SHALLOW) ─────────────────────────────────────
      // Surface the entity's immediate relation neighbours so the AI sees what
      // depends on what it just changed. Reuses the existing getConnections read
      // (no new heavy traversal). ADVISORY — never blocks the update.
      const impact = await buildUpdateImpact({
        scopes: c.get("scopes") as string[],
        userId,
        workspaceId: effectiveWorkspaceId,
        entityId,
      });

      return jsonGoverned(c, { ...result, ...(impact ? { impact } : {}) });
    } catch (err) {
      logger.error({ err, entityId }, "updateEntity failed");
      // Same classification as POST /entities — property-validation failures are
      // 400s the caller can fix, not 500s.
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        facetErrorStatus(err)
      );
    }
  });

  // ── DELETE /entities/:entityId ──────────────────────────────────────────
  // Closes a real gap: the hub could create (POST), read (GET) and update
  // (PATCH) entities but had no delete — an agent could write but never clean
  // up. This is a THIN transport wrapper over the canonical `entities.delete`
  // procedure, so governance (proposal-gated for agents → { status: "proposed",
  // proposalId }) and the event chain are inherited, not re-implemented.
  const deleteEntityRoute = createRoute({
    method: "delete",
    path: "/entities/{entityId}",
    middleware: [
      hubDoor({
        class: "governed",
        act: "record.delete",
        target: { on: "row", table: "entities", field: "entityId" },
      }),
    ],
    tags: ["Entities"],
    summary: "Delete an entity",
    description:
      "Deletes an entity by id via the canonical entities.delete procedure. For " +
      "agent keys this is proposal-gated (returns { status: 'proposed', proposalId }); " +
      "auto-approved contexts complete inline. Acting identity is bound to the principal. " +
      "To delete it FOR GOOD, ask with POST /entities/{entityId}/purge-request.",
    request: {
      params: z.object({ entityId: uuidPathParam }),
      query: z.object({
        workspaceId: uuidQueryParam.optional(),
        userId: z.string().optional(),
        reasoning: z.string().optional(),
        agentUserId: z.string().optional(),
      }),
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Deletion result (completed or proposed)",
        content: { "application/json": { schema: z.object({}).passthrough() } },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(deleteEntityRoute, async (c): Promise<any> => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const { entityId } = c.req.valid("param");
    const q = c.req.valid("query");

    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const userId = actingUserIdFor(c, q.userId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }

    try {
      const target = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, entityId),
          isNull(entities.deletedAt),
          // WRITE-TARGET existence gate (DELETE) — NO facetLens. Canonical floor
          // requires real membership for a workspaced target; the delete proceeds
          // through the governed caller below.
          accessScopeWhere({
            workspaceIdColumn: entities.workspaceId,
            entityIdColumn: entities.id,
            ownerColumn: entities.userId,
            userId,
          })
        ),
        columns: { id: true, workspaceId: true },
      });
      if (!target) return c.body(null, 404);
      const effectiveWorkspaceId = target.workspaceId ?? null;
      if (q.workspaceId && q.workspaceId !== effectiveWorkspaceId) {
        return c.json(
          { error: "workspaceId does not match the entity's workspace" },
          400
        );
      }
      if (
        effectiveWorkspaceId &&
        !(await verifyWorkspaceReadAccess(userId, effectiveWorkspaceId))
      ) {
        return c.json({ error: "Access denied to entity's workspace" }, 403);
      }

      // agentUserId drives proposal attribution; fall back to the auto-injected
      // context value so agents using their own API key get attribution for free.
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;
      const resolvedAgentUserId = q.agentUserId || ctxAgentUserId;
      const actorResolution = await resolveActorId(resolvedAgentUserId, userId);
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);

      const caller = await getCaller(c, {
        workspaceId: effectiveWorkspaceId,
        userId,
      });
      const result = await caller.entities.deleteEntity({
        entityId,
        userId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        ...(q.reasoning ? { reasoning: q.reasoning } : {}),
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err, entityId }, "deleteEntity failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /entities/:entityId/purge-request ──────────────────────────────
  // ASK to delete an entity FOR GOOD (founder decision 3, 19 Dec 2026). Its
  // own route, never a flag on DELETE: an older pod would strip an unknown
  // flag and file a soft delete instead, while this path answers a plain 404
  // there. It never deletes: it files one `entity/purge` proposal (hub
  // `entities.deleteEntity` with `permanent` → `requestEntityPurge`),
  // whoever calls, whatever the pod mode or rules; approving it (a pod admin)
  // removes the record and its documents with no undo. Not a teardown door
  // (`GRANT_DESTRUCTIVE_REST_WRITES`): nothing is removed here, and the path
  // has no `purge` segment of its own.
  const purgeRequestRoute = createRoute({
    method: "post",
    path: "/entities/{entityId}/purge-request",
    middleware: [
      hubDoor({
        class: "governed",
        act: "record.delete",
        target: { on: "row", table: "entities", field: "entityId" },
      }),
    ],
    tags: ["Entities"],
    summary: "Ask to delete an entity for good",
    description:
      "Files a request to delete the entity permanently (no undo once approved). Always " +
      "`{ status: 'proposed', proposalId, reviewUrl }` for every caller, whatever the pod's " +
      "mode or rules: nothing is deleted until a pod admin approves it. Works on a record " +
      "already in the trash. 404 `{ error, code: 'NOT_FOUND' }` when no record the caller may " +
      "write has this id.",
    request: {
      params: z.object({ entityId: uuidPathParam }),
      body: {
        required: false,
        content: {
          "application/json": {
            schema: z.object({
              reasoning: z.string().max(2000).optional(),
              workspaceId: z.string().uuid().optional(),
              userId: z.string().optional(),
              agentUserId: z.string().optional(),
            }),
          },
        },
      },
    },
    responses: {
      ...trpcErrorResponses,
      // Always a proposal (`jsonGoverned` answers 202), never a 200.
      202: {
        description:
          "The request, filed — `{ status: 'proposed', proposalType: 'purge', permanent: true, proposalId, reviewUrl, summary }`",
        content: { "application/json": { schema: z.object({}).passthrough() } },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "No such record",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(purgeRequestRoute, async (c): Promise<any> => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const { entityId } = c.req.valid("param");
    const body = (c.req.valid("json") ?? {}) as {
      reasoning?: string;
      workspaceId?: string;
      userId?: string;
      agentUserId?: string;
    };
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const userId = actingUserIdFor(c, body.userId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }
    const notFound = () =>
      c.json(
        {
          error: `Entity not found: ${entityId}. It does not exist, was already deleted for good, or is not visible to this key.`,
          code: "NOT_FOUND",
        },
        404
      );
    try {
      // The same write-target floor as DELETE, a trashed record included.
      const target = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, entityId),
          accessScopeWhere({
            workspaceIdColumn: entities.workspaceId,
            entityIdColumn: entities.id,
            ownerColumn: entities.userId,
            userId,
          })
        ),
        columns: { id: true, workspaceId: true },
      });
      if (!target) return notFound();
      const effectiveWorkspaceId = target.workspaceId ?? null;
      if (body.workspaceId && body.workspaceId !== effectiveWorkspaceId) {
        return c.json(
          { error: "workspaceId does not match the entity's workspace" },
          400
        );
      }
      if (
        effectiveWorkspaceId &&
        !(await verifyWorkspaceReadAccess(userId, effectiveWorkspaceId))
      ) {
        return c.json({ error: "Access denied to entity's workspace" }, 403);
      }
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;
      const resolvedAgentUserId = body.agentUserId || ctxAgentUserId;
      const actorResolution = await resolveActorId(resolvedAgentUserId, userId);
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);

      const caller = await getCaller(c, {
        workspaceId: effectiveWorkspaceId,
        userId,
      });
      const result = await caller.entities.deleteEntity({
        entityId,
        userId,
        permanent: true,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        ...(body.reasoning ? { reasoning: body.reasoning } : {}),
      });
      return jsonGoverned(c, result);
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      if (code === "NOT_FOUND") return notFound();
      logger.error({ err, entityId }, "purge request failed");
      return c.json(
        {
          error: err instanceof Error ? err.message : "Unknown error",
          ...(typeof code === "string" ? { code } : {}),
        },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Kind + Facets (Wave 1C) — role-profiles attached to an entity.
  // 3-segment (`/entities/{entityId}/facets`) and top-level (`/facets/{facetId}`)
  // paths — distinct from the 2-segment `/entities/{id}` routes, so no first-match
  // collision (mirrors the existing `/entities/{id}/connections` sub-route).
  // ══════════════════════════════════════════════════════════════════════════

  // Map tRPC door errors to real HTTP statuses instead of a blanket 500 —
  // an invalid attach (kind-as-facet, wrong applicable kind) is a client
  // mistake (400), a missing facet/entity is a 404.
  // Duck-typed on `.code` rather than `instanceof TRPCError`: the bundled
  // build carries its own TRPCError class identity, so instanceof fails
  // across the boundary (verified live — 9fb3e7d4 shipped and still 500'd).
  // Same technique as the shared `httpStatusForTrpcError` (./_shared.ts) —
  // kept as its own function rather than delegating to it because this one
  // carries facet/entity-specific extras (409 dedup, duck-typed @synap/database
  // domain-error NAMES) interleaved into the SAME per-depth cursor check;
  // splitting it into "shared base codes, then extras" would re-order which
  // check wins at a given cursor depth. If you need this exact extended
  // mapping elsewhere, import THIS function — don't write a third copy.
  const facetErrorStatus = (err: unknown): 400 | 403 | 404 | 409 | 500 => {
    // A LIMIT (the database's "no such profile", raw or mapped) is recorded
    // under the words these routes answer with (`err.message`), so the Hub's
    // limit middleware adds its marketplace offer (`enhance`) to the body:
    // the facet doors map a raw ProfileNotFoundError without
    // `mapDbErrorToTRPC`, which records it on every other door.
    const enhance = limitEnhanceOfError(err);
    if (enhance && err instanceof Error) recordLimit(err.message, enhance);
    // Walk the cause chain: createCaller wraps a thrown domain error in
    // TRPCError{code:'INTERNAL_SERVER_ERROR', cause: <domain error>}, so the
    // meaningful `.code`/`.name` may sit one or two levels down (verified
    // live: kind-as-facet attach still 500'd with only a top-level check).
    let cursor: unknown = err;
    for (
      let depth = 0;
      cursor && typeof cursor === "object" && depth < 4;
      depth++
    ) {
      const code = (cursor as { code?: unknown }).code;
      if (code === "BAD_REQUEST") return 400;
      if (code === "FORBIDDEN" || code === "UNAUTHORIZED") return 403;
      if (code === "NOT_FOUND") return 404;
      // Phase 1 weak same-name gate (entities.create) — structured candidates
      // ride the cause; HTTP 409 so agents can distinguish "fix args" from
      // "reuse existing".
      if (code === "CONFLICT" || code === "ENTITY_WEAK_DEDUP") return 409;
      // Raw @synap/database domain errors carry no `.code` — duck-type on
      // `.name` (bundle-safe, same rationale as `.code`; mirrors mapDbError).
      const name = (cursor as { name?: unknown }).name;
      if (
        name === "FacetProfileKindError" ||
        name === "FacetKindMismatchError" ||
        name === "PropertyValidationError"
      )
        return 400;
      if (name === "ProfileNotFoundError") return 404;
      cursor = (cursor as { cause?: unknown }).cause;
    }
    return 500;
  };

  // ── GET /entities/:entityId/facets ──────────────────────────────────────
  // Read the entity's live facets through its own workspace lens. The REST
  // parity of the tRPC `entities.get` `facets` envelope — kept as a dedicated
  // sub-route rather than bloating the strict raw-entity GET schema.
  const listFacetsRoute = createRoute({
    method: "get",
    path: "/entities/{entityId}/facets",
    tags: ["Entities"],
    summary: "List an entity's facets (role-profiles)",
    description:
      "Returns the entity's live facets joined with their role-profile + that " +
      "profile's effective properties (workspace-lensed). Requires hub-protocol.read.",
    request: {
      params: z.object({ entityId: uuidPathParam }),
    },
    responses: {
      200: {
        description: "Effective facets",
        content: {
          "application/json": {
            schema: z.object({
              facets: z.array(z.record(z.string(), z.unknown())),
            }),
          },
        },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: { description: "Not found" },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(listFacetsRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const { entityId } = c.req.valid("param");
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    try {
      const entity = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, entityId),
          isNull(entities.deletedAt),
          // READ — returns the entity's facets for display. facetLens honors a
          // role-shared entity on this display read. Canonical floor adds the
          // workspace-membership check the hand-rolled `isNotNull(ws)` omitted.
          accessScopeWhere({
            workspaceIdColumn: entities.workspaceId,
            entityIdColumn: entities.id,
            ownerColumn: entities.userId,
            userId: authUserId,
            facetLens: true,
          })
        ),
        columns: { id: true, workspaceId: true },
      });
      if (!entity) return c.body(null, 404);
      if (
        entity.workspaceId &&
        !(await verifyWorkspaceReadAccess(authUserId, entity.workspaceId))
      ) {
        return c.json({ error: "Access denied to entity's workspace" }, 403);
      }
      const facets = await getEffectiveFacets(
        db,
        entityId,
        await resolveFacetVisibilityScope(authUserId)
      );
      return c.json(
        { facets: facets as unknown as Array<Record<string, unknown>> },
        200
      );
    } catch (err) {
      logger.error({ err, entityId }, "listFacets failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Internal error" },
        facetErrorStatus(err)
      );
    }
  });

  // ── POST /entities/:entityId/facets ─────────────────────────────────────
  const attachFacetRoute = createRoute({
    method: "post",
    path: "/entities/{entityId}/facets",
    tags: ["Entities"],
    summary: "Attach a facet (role-profile) to an entity",
    description:
      "Attach a role-profile as an additive facet. Thin wrapper over the " +
      "governed entities.attachFacet door (proposal-gated for agents). " +
      "Requires hub-protocol.write.",
    request: {
      params: z.object({ entityId: uuidPathParam }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              userId: z.string().optional(),
              profileSlug: z.string().optional(),
              profileId: z.string().uuid().optional(),
              workspaceId: z.string().uuid().nullable().optional(),
              contextEntityId: z.string().uuid().nullable().optional(),
              status: z.string().optional(),
              properties: z.record(z.string(), z.unknown()).optional(),
              agentUserId: z.string().uuid().optional(),
              reasoning: z.string().optional(),
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description: "Attach result (or proposal envelope)",
        content: { "application/json": { schema: z.object({}).passthrough() } },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(attachFacetRoute, async (c): Promise<any> => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const { entityId } = c.req.valid("param");
    const body = c.req.valid("json");
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const userId = actingUserIdFor(c, body.userId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }
    try {
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;
      const resolvedAgentUserId = body.agentUserId || ctxAgentUserId;
      // Item 3 Part 3: attachFacet reads its workspace entirely from input, so
      // clamp body.workspaceId for a bound service key before it flows in.
      const confinedWorkspaceId = getConfinedWorkspace(c, body.workspaceId);
      const caller = await getCaller(c, { userId });
      const result = await caller.entities.attachFacet({
        userId,
        entityId,
        profileSlug: body.profileSlug,
        profileId: body.profileId,
        ...(confinedWorkspaceId !== undefined
          ? { workspaceId: confinedWorkspaceId }
          : {}),
        ...(body.contextEntityId !== undefined
          ? { contextEntityId: body.contextEntityId }
          : {}),
        status: body.status,
        properties: body.properties,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        ...(body.reasoning ? { reasoning: body.reasoning } : {}),
      });
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err, entityId }, "attachFacet failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        facetErrorStatus(err)
      );
    }
  });

  // ── PATCH /facets/:facetId ──────────────────────────────────────────────
  const updateFacetRoute = createRoute({
    method: "patch",
    path: "/facets/{facetId}",
    tags: ["Entities"],
    summary: "Update a facet's status / properties",
    description:
      "Thin wrapper over the governed entities.updateFacet door. Requires " +
      "hub-protocol.write.",
    request: {
      params: z.object({ facetId: uuidPathParam }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              userId: z.string().optional(),
              status: z.string().optional(),
              properties: z.record(z.string(), z.unknown()).optional(),
              workspaceId: z.string().uuid().nullable().optional(),
              agentUserId: z.string().uuid().optional(),
              reasoning: z.string().optional(),
              expectedStatus: z
                .string()
                .nullable()
                .optional()
                .describe(
                  "Compare-and-set on the role's status: the status you SAW. If it moved meanwhile the call answers 409 with the current status and writes nothing."
                ),
              ...moveHoldInputShape,
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description: "Update result (or proposal envelope)",
        content: { "application/json": { schema: z.object({}).passthrough() } },
      },
      409: {
        description:
          "Stale status (`expectedStatus` no longer holds) — nothing written",
        content: {
          "application/json": { schema: LifecycleConflictResponseSchema },
        },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(updateFacetRoute, async (c): Promise<any> => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const { facetId } = c.req.valid("param");
    const body = c.req.valid("json");
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const userId = actingUserIdFor(c, body.userId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }
    try {
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;
      const resolvedAgentUserId = body.agentUserId || ctxAgentUserId;
      // Item 3 Part 3: updateFacet reads its workspace entirely from input, so
      // clamp body.workspaceId for a bound service key before it flows in.
      const confinedWorkspaceId = getConfinedWorkspace(c, body.workspaceId);
      const caller = await getCaller(c, { userId });
      const result = await caller.entities.updateFacet({
        userId,
        facetId,
        status: body.status,
        properties: body.properties,
        ...(confinedWorkspaceId !== undefined
          ? { workspaceId: confinedWorkspaceId }
          : {}),
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        ...(body.reasoning ? { reasoning: body.reasoning } : {}),
        ...(body.expectedStatus !== undefined
          ? { expectedStatus: body.expectedStatus }
          : {}),
        ...moveHoldArgs(body),
      });
      if (result.status === "conflict") return c.json(result, 409);
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err, facetId }, "updateFacet failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        facetErrorStatus(err)
      );
    }
  });

  // ── DELETE /facets/:facetId ─────────────────────────────────────────────
  const detachFacetRoute = createRoute({
    method: "delete",
    path: "/facets/{facetId}",
    middleware: [
      hubDoor({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "entity_facets", field: "facetId" },
      }),
    ],
    tags: ["Entities"],
    summary: "Detach a facet (soft-delete)",
    description:
      "Thin wrapper over the governed entities.detachFacet door. Requires " +
      "hub-protocol.write.",
    request: {
      params: z.object({ facetId: uuidPathParam }),
      query: z.object({
        userId: z.string().optional(),
        agentUserId: z.string().optional(),
        reasoning: z.string().optional(),
      }),
    },
    responses: {
      200: {
        description: "Detach result (or proposal envelope)",
        content: { "application/json": { schema: z.object({}).passthrough() } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(detachFacetRoute, async (c): Promise<any> => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const { facetId } = c.req.valid("param");
    const q = c.req.valid("query");
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
    const userId = actingUserIdFor(c, q.userId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }
    try {
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;
      const resolvedAgentUserId = q.agentUserId || ctxAgentUserId;
      const caller = await getCaller(c, { userId });
      const result = await caller.entities.detachFacet({
        userId,
        facetId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        ...(q.reasoning ? { reasoning: q.reasoning } : {}),
      });
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err, facetId }, "detachFacet failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        facetErrorStatus(err)
      );
    }
  });
}
