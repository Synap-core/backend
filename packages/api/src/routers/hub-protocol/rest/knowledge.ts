/**
 * Hub Protocol REST — knowledge keys + graph traversal
 *
 * `knowledge_keys` is pod-wide procedural documentation addressed by key string
 * (e.g. "deploy:backend"). Distinct from /memory which is user-scoped episodic
 * memory.
 *
 * Routes are wired via `app.openapi(routeDef, handler)` so request bodies /
 * params / query strings are validated against the per-route Zod schema BEFORE
 * the handler runs. Validation failures bubble up through the `defaultHook` set
 * on the parent `OpenAPIHono` (see hub-protocol-rest.ts).
 *
 * Mount order matters: `/knowledge/search` is registered BEFORE `/knowledge/:key`
 * so the static prefix wins over the dynamic param.
 */

import { z as zodCore } from "zod";
import { createRoute, z } from "@hono/zod-openapi";
import { getConfinedWorkspace } from "../confine-workspace.js";
import {
  knowledgeKeysRepository,
  insertKnowledgeKeySchema,
  traverseEntityGraph,
  db,
  entities,
  inArray,
  and,
} from "@synap/database";
import { accessScopeWhere } from "../../../utils/project-scope.js";
import { AccessContext } from "../../../access/index.js";
import { readDependencyRelations } from "../../../services/links/dependency-relation-read.js";

import {
  ErrorSchema,
  uuidQueryParam,
  trpcErrorResponses,
} from "./_codecs/_openapi.js";
import {
  CreateKnowledgeRequestSchema,
  KnowledgeEntrySchema,
  UpsertKnowledgeRequestSchema,
} from "./_codecs/knowledge.js";
import {
  getUserAccessibleWorkspaceIds,
  hasScope,
  logger,
  type HubHono,
  httpStatusForTrpcError,
} from "./_shared.js";
import { ask } from "../../../services/knowledge/index.js";
import {
  ASK_DETAILS,
  synthesizeAnswer,
  partialSearchNotice,
} from "../../../services/knowledge/synthesize.js";
import { capBriefEnvelope } from "../../../services/knowledge/brief-envelope.js";
import { resolveKnowledgeLens } from "../../../services/knowledge/resolve-lens.js";
import { describeAiFailure } from "../../../utils/ai-failure.js";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../../utils/permission-check.js";
import { jsonGoverned } from "../proposal-response.js";
import {
  actingPerson,
  isOwnerOrSpaceWriter,
} from "../../../utils/owner-or-space-writer.js";
import { isPodAdmin } from "../../../utils/workspace-role.js";

const ArchiveKnowledgeResponseSchema = z
  .object({ success: z.boolean() })
  .openapi("ArchiveKnowledgeResponse");

const GraphTraverseResponseSchema = z
  .array(z.record(z.string(), z.unknown()))
  .openapi("GraphTraverseResponse");

/**
 * May `userId` change (update or archive) the STORED key `row`? Its author, or
 * a writer in its space; a pod-wide key (no space) also takes a pod admin, the
 * pod's own writer. Reading a key is not enough to change it.
 */
async function mayChangeKnowledgeKey(
  userId: string,
  row: { author: string | null; workspaceId: string | null }
): Promise<boolean> {
  if (
    await isOwnerOrSpaceWriter(userId, {
      ownerId: row.author,
      workspaceId: row.workspaceId,
    })
  )
    return true;
  return !row.workspaceId && (await isPodAdmin(await actingPerson(userId)));
}

export function registerKnowledgeRoutes(app: HubHono): void {
  // ── GET /knowledge — list ───────────────────────────────────────────────
  const listKnowledgeRoute = createRoute({
    method: "get",
    path: "/knowledge",
    tags: ["Knowledge"],
    summary: "List knowledge entries",
    description:
      "Pod-wide procedural docs addressed by string key. When workspaceId is " +
      "omitted, scopes to the authenticated user's namespace.",
    request: {
      query: z.object({
        namespace: z.string().optional(),
        status: z.string().optional(),
        workspaceId: uuidQueryParam.optional(),
        limit: z.string().optional(),
        offset: z.string().optional(),
      }),
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Entries",
        content: {
          "application/json": { schema: z.array(KnowledgeEntrySchema) },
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

  app.openapi(listKnowledgeRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const authUserId = c.get("userId") as string;
    const query = c.req.valid("query");
    const namespace = query.namespace;
    const status = query.status;
    const limit = parseInt(query.limit ?? "50", 10);
    const offset = parseInt(query.offset ?? "0", 10);

    // A caller-supplied workspaceId MUST be one this agent's user can access,
    // else an agent key scoped to one workspace could read another workspace's
    // keys (the capability scope only proves "may call knowledge reads", not
    // "may see THIS workspace"). No param → the user's personal namespace.
    let workspaceId = authUserId;
    if (query.workspaceId) {
      const accessible = await getUserAccessibleWorkspaceIds(authUserId);
      if (!accessible.includes(query.workspaceId)) {
        return c.json({ error: "Forbidden: not a member of workspace" }, 403);
      }
      workspaceId = query.workspaceId;
    }

    try {
      const items = await knowledgeKeysRepository.list({
        namespace,
        status,
        workspaceId,
        limit,
        offset,
      });
      return c.json(items, 200);
    } catch (err) {
      logger.error({ err }, "list knowledge keys failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never;
    }
  });

  // ── GET /knowledge/search ───────────────────────────────────────────────
  const searchKnowledgeRoute = createRoute({
    method: "get",
    path: "/knowledge/search",
    tags: ["Knowledge"],
    summary: "Full-text search knowledge entries",
    deprecated: true,
    description:
      "DEPRECATED — prefer POST /knowledge/search, whose procedural lane calls the exact same searchFullText. Still functional for existing integrations.",
    request: {
      query: z.object({
        q: z.string().optional(),
        query: z.string().optional(),
        workspaceId: uuidQueryParam.optional(),
        limit: z.string().optional(),
      }),
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Matches",
        content: {
          "application/json": { schema: z.array(KnowledgeEntrySchema) },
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

  app.openapi(searchKnowledgeRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const authUserId = c.get("userId") as string;
    const queryParams = c.req.valid("query");
    const queryStr = queryParams.q ?? queryParams.query ?? "";
    const limit = parseInt(queryParams.limit ?? "10", 10);
    // Knowledge is pod-wide, addressed in the authenticated user's namespace
    // (see this route's description). A real workspace UUID is NOT a knowledge
    // namespace — honoring `?workspaceId=<uuid>` silently searched an empty
    // namespace and returned 0 hits. Always scope to the user namespace.
    const workspaceId = authUserId;

    if (!queryStr) {
      return c.json({ error: "query parameter 'q' is required" }, 400);
    }

    try {
      const results = await knowledgeKeysRepository.searchFullText(
        queryStr,
        workspaceId,
        limit
      );
      return c.json(results, 200);
    } catch (err) {
      logger.error({ err }, "search knowledge keys failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never;
    }
  });

  // ── GET /knowledge/:key ─────────────────────────────────────────────────
  const getKnowledgeRoute = createRoute({
    method: "get",
    path: "/knowledge/{key}",
    tags: ["Knowledge"],
    summary: "Get a knowledge entry by key",
    request: {
      params: z.object({ key: z.string() }),
      query: z.object({ workspaceId: uuidQueryParam.optional() }),
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Entry",
        content: { "application/json": { schema: KnowledgeEntrySchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(getKnowledgeRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const authUserId = c.get("userId") as string;
    const { key } = c.req.valid("param");
    const { workspaceId: wsParam } = c.req.valid("query");
    const decodedKey = decodeURIComponent(key);
    // Membership-gate a caller-supplied workspaceId (see list route above).
    // No param → the user's personal namespace.
    let workspaceId = authUserId;
    if (wsParam) {
      const accessible = await getUserAccessibleWorkspaceIds(authUserId);
      if (!accessible.includes(wsParam)) {
        return c.json({ error: "Forbidden: not a member of workspace" }, 403);
      }
      workspaceId = wsParam;
    }

    try {
      const record = await knowledgeKeysRepository.getByKey(
        decodedKey,
        workspaceId
      );
      if (!record) {
        return c.json({ error: `Knowledge key not found: ${decodedKey}` }, 404);
      }
      return c.json(record, 200);
    } catch (err) {
      logger.error({ err }, "get knowledge key failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never;
    }
  });

  // ── POST /knowledge — create ────────────────────────────────────────────
  const createKnowledgeRoute = createRoute({
    method: "post",
    path: "/knowledge",
    tags: ["Knowledge"],
    summary: "Create a knowledge entry",
    description: "Supports `Idempotency-Key`.",
    request: {
      body: {
        content: {
          "application/json": { schema: CreateKnowledgeRequestSchema },
        },
      },
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Created",
        content: { "application/json": { schema: KnowledgeEntrySchema } },
      },
      202: {
        // ONE proposal shape on every hub door: a governed write that became a
        // proposal is SUCCESS, and it carries its review link.
        description:
          "Proposed for review — `{ status: 'proposed', proposalId, reviewUrl, key }`",
        content: {
          "application/json": {
            schema: z.object({
              status: z.literal("proposed"),
              proposalId: z.string(),
              reviewUrl: z.string().optional(),
              key: z.string(),
            }),
          },
        },
      },
      400: {
        description: "Validation failed",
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

  app.openapi(createKnowledgeRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const authUserId = c.get("userId") as string;
    const body = c.req.valid("json");
    // Item 3 Part 3: confine a bound service key to its workspace before the write.
    const workspaceId = getConfinedWorkspace(c, body.workspaceId);

    try {
      // Re-parse via the DB-side schema to defensively normalize before
      // hitting the repository (handles defaults the wire schema doesn't
      // model — e.g. workspaceId derivation, slug normalization).
      const parsed = insertKnowledgeKeySchema.parse({
        key: body.key,
        value: body.value,
        namespace: body.namespace,
        slug: body.slug,
        status: body.status ?? "active",
        workspaceId: workspaceId ?? undefined,
        author: body.author ?? authUserId,
      });

      // GOVERNED (S6, 2026-10-20). A runbook is pod-wide and recalled by every
      // agent, and this used to insert with no check: any hub key wrote one.
      // Now the gate decides — a key's grant bounds it (rung 0; `knowledgeKey`
      // folds to `document` on the grant), an agent's create follows its
      // review rules (proposed is success), a person writes directly. The
      // approval half is `executors/knowledge-key.ts`.
      const fields = {
        key: parsed.key,
        value: parsed.value ?? "",
        status: parsed.status,
        workspaceId: parsed.workspaceId || undefined,
        author: parsed.author || undefined,
      };
      const perm = await checkPermissionOrPropose({
        userId: authUserId,
        agentUserId: c.get("agentUserId") as string | undefined,
        workspaceId: fields.workspaceId ?? null,
        subjectType: "knowledgeKey",
        action: "create",
        data: { ...fields, namespace: body.namespace, slug: body.slug },
      });
      if ("denied" in perm && perm.denied) {
        return c.json({ error: perm.reason ?? "Not permitted" }, 403);
      }
      if ("proposalId" in perm && perm.proposalId) {
        return jsonGoverned(c, {
          status: "proposed",
          message: proposedMessageFor(
            perm.proposalType,
            "Knowledge entry proposed for review"
          ),
          proposalId: perm.proposalId,
          summary: perm.summary,
          reasoning: perm.reasoning,
          reviewPath: perm.reviewPath,
          reviewUrl: perm.reviewUrl,
          key: fields.key,
        }) as never;
      }

      const record = await knowledgeKeysRepository.create(fields);
      return c.json(record, 200);
    } catch (err) {
      if (err instanceof zodCore.ZodError) {
        return c.json(
          { error: err.issues.map((e) => e.message).join(", ") },
          400
        );
      }
      logger.error({ err }, "create knowledge key failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never;
    }
  });

  // ── PUT /knowledge/:key — upsert ────────────────────────────────────────
  const upsertKnowledgeRoute = createRoute({
    method: "put",
    path: "/knowledge/{key}",
    tags: ["Knowledge"],
    summary: "Upsert a knowledge entry",
    description: "Supports `Idempotency-Key`.",
    request: {
      params: z.object({ key: z.string() }),
      body: {
        content: {
          "application/json": { schema: UpsertKnowledgeRequestSchema },
        },
      },
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Upserted",
        content: { "application/json": { schema: KnowledgeEntrySchema } },
      },
      400: {
        description: "Validation failed",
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

  app.openapi(upsertKnowledgeRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const authUserId = c.get("userId") as string;
    const { key } = c.req.valid("param");
    const decodedKey = decodeURIComponent(key);
    const body = c.req.valid("json");

    try {
      // `namespace` and `slug` are required columns, derived from the key as
      // the repository stores them ("namespace:slug"); without them the parse
      // refused every PUT with a 400.
      const sep = decodedKey.indexOf(":");
      const parsed = insertKnowledgeKeySchema.parse({
        key: decodedKey,
        namespace: sep === -1 ? decodedKey : decodedKey.slice(0, sep),
        slug: sep === -1 ? "" : decodedKey.slice(sep + 1),
        value: body.value,
        status: body.status ?? "active",
        author: body.author ?? authUserId,
      });

      // An existing key is changed only by its author or a writer in its
      // space (`mayChangeKnowledgeKey`); a new key is created as before.
      const existing = await knowledgeKeysRepository.getByKey(decodedKey);
      if (existing && !(await mayChangeKnowledgeKey(authUserId, existing))) {
        return c.json(
          {
            error:
              "Updating a knowledge key needs write access in its space, or to be its author. Nothing was changed.",
          },
          403
        );
      }

      const record = await knowledgeKeysRepository.upsert(decodedKey, {
        key: decodedKey,
        value: parsed.value ?? "",
        status: parsed.status,
        // An update keeps the key in its space: the check above was made there.
        workspaceId: existing
          ? existing.workspaceId
          : parsed.workspaceId || undefined,
        author: parsed.author || undefined,
      });
      return c.json(record, 200);
    } catch (err) {
      if (err instanceof zodCore.ZodError) {
        return c.json(
          { error: err.issues.map((e) => e.message).join(", ") },
          400
        );
      }
      logger.error({ err }, "upsert knowledge key failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never;
    }
  });

  // ── DELETE /knowledge/:key — archive ────────────────────────────────────
  const archiveKnowledgeRoute = createRoute({
    method: "delete",
    path: "/knowledge/{key}",
    tags: ["Knowledge"],
    summary: "Archive (soft-delete) a knowledge entry",
    request: { params: z.object({ key: z.string() }) },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Archived",
        content: {
          "application/json": { schema: ArchiveKnowledgeResponseSchema },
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

  app.openapi(archiveKnowledgeRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const authUserId = c.get("userId") as string;
    const { key } = c.req.valid("param");
    const decodedKey = decodeURIComponent(key);

    try {
      const existing = await knowledgeKeysRepository.getByKey(decodedKey);
      if (existing && !(await mayChangeKnowledgeKey(authUserId, existing))) {
        return c.json(
          {
            error:
              "Archiving a knowledge key needs write access in its space, or to be its author. Nothing was changed.",
          },
          403
        );
      }
      const result = await knowledgeKeysRepository.archive(decodedKey);
      return c.json({ success: result }, 200);
    } catch (err) {
      logger.error({ err }, "archive knowledge key failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never;
    }
  });

  // ── GET /graph/traverse ─────────────────────────────────────────────────
  const graphTraverseRoute = createRoute({
    method: "get",
    path: "/graph/traverse",
    tags: ["Knowledge", "Graph"],
    summary: "BFS traversal of the entity graph",
    description: "maxDepth is clamped to 3.",
    request: {
      query: z.object({
        // Optional: the handler pins to the authenticated principal anyway.
        userId: z.string().optional(),
        startEntityId: z.string(),
        maxDepth: z.string().optional(),
        relationshipTypes: z.string().optional(),
      }),
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Traversal results",
        content: {
          "application/json": { schema: GraphTraverseResponseSchema },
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

  app.openapi(graphTraverseRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const query = c.req.valid("query");
    const maxDepth = parseInt(query.maxDepth ?? "2", 10);
    const relationshipTypes = query.relationshipTypes
      ? query.relationshipTypes.split(",").filter(Boolean)
      : undefined;

    try {
      // Pin to the authenticated owner — never the query userId (it let an
      // agent key traverse another user's entity graph).
      const userId = c.get("userId") as string;
      const accessibleWsIds = await getUserAccessibleWorkspaceIds(userId);
      if (accessibleWsIds.length === 0) return c.json([], 200);
      const results = await traverseEntityGraph({
        userId,
        startEntityId: query.startEntityId,
        maxDepth: Math.min(maxDepth, 3),
        relationshipTypes,
        workspaceIds: accessibleWsIds,
        // Dependencies are links now; they are still relations to the walk.
        readExtraEdges: async (entityId) =>
          (
            await readDependencyRelations({
              // Read scoping is the same for both actors (access/context.ts).
              access: AccessContext.operator({ userId }),
              touching: { entityIds: [entityId], mode: "either" },
            })
          )
            .filter(
              (r) => !relationshipTypes || relationshipTypes.includes(r.type)
            )
            .map((r) => ({
              source_entity_id: r.sourceEntityId as string,
              target_entity_id: r.targetEntityId as string,
              type: r.type,
            })),
      });

      // Hydrate each node with title + entityType so callers (AI agents) get
      // LABELED nodes, not bare ids. Previously every traversal forced an N+1
      // GET /entities/{id} per node just to learn what each node was.
      const nodes = results as unknown as Array<
        Record<string, unknown> & { entityId?: string }
      >;
      const nodeIds = [
        ...new Set(
          nodes.map((n) => n.entityId).filter((id): id is string => Boolean(id))
        ),
      ];
      const rows = nodeIds.length
        ? await db.query.entities.findMany({
            // SECURITY — floor the hydration by the caller's visibility. The
            // traversal is seeded from accessible workspaces, but a graph walk
            // can cross workspace boundaries via relation edges, so a node id
            // may belong to an entity the caller can't see. An invisible node
            // simply degrades to a bare id (no title/type) rather than leaking.
            where: and(
              inArray(entities.id, nodeIds),
              // `entities` is ownerPrivate — floor on the entity READ scope so a
              // graph walk can't hydrate (leak the NAME of) a NULL-workspace
              // entity owned by another user. Mirrors entities.list.
              accessScopeWhere({
                workspaceIdColumn: entities.workspaceId,
                entityIdColumn: entities.id,
                ownerColumn: entities.userId,
                userId,
                facetLens: true,
              })
            ),
            columns: { id: true, title: true, type: true },
          })
        : [];
      const byId = new Map(rows.map((r) => [r.id, r]));
      const hydrated = nodes.map((n) => {
        const row = n.entityId ? byId.get(n.entityId) : undefined;
        return {
          ...n,
          title: row?.title ?? null,
          entityType: row?.type ?? null,
        };
      });
      return c.json(hydrated, 200);
    } catch (err) {
      logger.error({ err }, "traverseGraph failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      ) as never;
    }
  });

  // ── POST /knowledge/search — retrieval door ──────────────────────────────
  // The canonical retrieval door. Classifies substrate intent and routes a
  // natural-language query to the right store(s) — semantic (entity graph, via
  // the Synap Retrieval Engine), procedural (knowledge_keys how-to docs),
  // episodic (knowledge_facts raw captures) — returning provenance-tagged raw
  // matches. Glass-box: the result says which substrates answered, which is
  // primary, plus the SRE's understanding + verdict.
  // See team/platform/unified-knowledge-access.mdx.
  //
  // POST /knowledge/ask is kept as a deprecated alias (see below).
  const retrievalBodySchema = z.object({
    query: z.string().min(1),
    workspaceId: uuidQueryParam.optional(),
    projectId: z.string().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    /**
     * A/B diagnostic — run BOTH rankers on the same pool and attach the
     * `comparison` block. READ-ONLY: does not change the normal answer.
     */
    compare: z.boolean().optional(),
    /**
     * PARSE-ONLY fast path: return just the query understanding + glass-box
     * routing, no retrieval. Mirrors the tRPC `knowledge.search` flag so REST
     * callers (Raycast/CLI/hub clients) can route a query without paying full
     * retrieval per keystroke.
     */
    parseOnly: z.boolean().optional(),
  });

  const rankedItemSchema = z.object({
    id: z.string(),
    title: z.string(),
    score: z.number(),
    rank: z.number(),
  });

  // `ask()`'s spaces hint — where the asked-about kinds live
  // (`services/discover/space-catalog.ts` AskSpacesHint). A routing HINT,
  // never a fact; `status: "unavailable"` = the read failed, never "none".
  const askSpacesHintSchema = z.union([
    z.object({
      matches: z.array(
        z.object({
          workspaceId: z.string(),
          name: z.string(),
          purpose: z.string().optional(),
          kinds: z.array(z.object({ slug: z.string(), count: z.number() })),
        })
      ),
    }),
    z.object({ status: z.literal("unavailable") }),
  ]);

  // `ask()`'s queue block — what is waiting on the person, present only for a
  // queue-type question. Each section reads like orient's `startHere`: its own
  // shape, or `{ status: "unavailable" }` when that read failed (never zero).
  const askQueueSchema = z.object({
    pendingReview: z.record(z.string(), z.unknown()),
    owedByPerson: z.record(z.string(), z.unknown()),
    openSessions: z.record(z.string(), z.unknown()),
  });

  // `ask()`'s lens block — what recall ran under: `filter` (the scope the
  // caller passed), `boost` (the agent's declared focus, re-ordering only).
  const askLensIdsSchema = z.object({
    workspaceId: z.string().nullable(),
    projectId: z.string().nullable(),
  });
  const askLensSchema = z
    .object({
      filter: askLensIdsSchema,
      boost: askLensIdsSchema.nullable(),
      source: z.enum(["agent_focus", "none"]),
    })
    .openapi("KnowledgeAppliedLens");

  const retrievalResponseSchema = z.object({
    // Only when part of the search did not run (`degraded`), in words.
    notice: z.string().optional(),
    query: z.string(),
    routedTo: z.array(z.string()),
    intent: z.string(),
    primary: z.string(),
    answers: z.array(
      z.object({
        substrate: z.string(),
        items: z.array(z.record(z.string(), z.unknown())),
        status: z.enum(["ok", "error"]),
      })
    ),
    degraded: z.array(z.string()),
    understanding: z.record(z.string(), z.unknown()),
    verdict: z.enum(["confident", "ambiguous", "empty"]),
    lens: askLensSchema,
    // The caller's OWN pending captures that text-match the query. `ask()`
    // already computes this block and `handleRetrieval` returns its result
    // verbatim — but a field absent from THIS declared schema is absent from
    // the contract, so every generated client and doc reader was blind to it.
    // It must reach the caller: the block exists to stop an agent re-capturing
    // something already awaiting review (the amnesia→duplicate loop), and an
    // agent that cannot see it re-files instead. Omitted when the scan found
    // nothing — never merged into `answers`, which are FACTS.
    pending: z
      .object({
        notice: z.string(),
        matches: z.array(
          z.object({
            proposalId: z.string(),
            proposalType: z.string(),
            summary: z.string().optional(),
            entityTitle: z.string().optional(),
            profileSlug: z.string().optional(),
            reviewUrl: z.string(),
            score: z.number(),
          })
        ),
      })
      .optional(),
    // Where the asked-about kinds live. Absent when no kind was understood.
    spaces: askSpacesHintSchema.optional(),
    // What is waiting on the person (queue-type questions only).
    queue: askQueueSchema.optional(),
    // A/B ranker comparison — present ONLY when `compare` was requested.
    comparison: z
      .object({
        baseline: z.array(rankedItemSchema),
        horizon: z.array(rankedItemSchema),
        diff: z.object({
          overlapAtN: z.number(),
          moved: z.array(
            z.object({
              id: z.string(),
              title: z.string(),
              baselineRank: z.number(),
              horizonRank: z.number(),
            })
          ),
        }),
      })
      .optional(),
  });

  /** First in a reply whose search ran only in part; else nothing. */
  const noticeOf = async (
    result: Awaited<ReturnType<typeof ask>>,
    asked: Parameters<typeof partialSearchNotice>[1]
  ) => {
    const notice = await partialSearchNotice(result.degraded, asked, "hub");
    return notice ? { notice } : {};
  };

  /**
   * Shared retrieval handler — runs for both POST /knowledge/search and the
   * deprecated POST /knowledge/ask alias so logic lives in exactly one place.
   */
  async function handleRetrieval(
    userId: string,
    agentUserId: string | undefined,
    body: {
      query: string;
      workspaceId?: string;
      projectId?: string;
      limit?: number;
      compare?: boolean;
      parseOnly?: boolean;
    }
  ) {
    // Lens gate + CATALOG LENS MUST MATCH THE QUERY LENS — both resolved by the
    // ONE helper every knowledge door shares (services/knowledge/resolve-lens.ts).
    //
    // A hub key scoped to one workspace must not recall another workspace's
    // knowledge by passing an arbitrary id — knowledge_keys has NO user floor —
    // so a non-member id degrades to pod-wide (null); the read is never 403'd.
    //
    // The catalog used to substitute `wsIds[0]` when no workspace was pinned.
    // Substituting the FIRST accessible workspace made a pod-wide query
    // type-infer against one arbitrary workspace's vocabulary — so a profile
    // living anywhere else was unnameable, the enumerative gate never fired,
    // and `ask` answered "you have no clients" over a pod holding 20 of them in
    // another workspace. Null = the pod-wide profile union.
    //
    // The calling agent's declared focus is a BOOST only (same helper).
    const { workspaceId, catalog, focus } = await resolveKnowledgeLens(
      userId,
      body.workspaceId,
      { projectId: body.projectId ?? null, agentUserId }
    );

    const result = await ask({
      query: body.query,
      userId,
      workspaceId,
      projectId: body.projectId ?? null,
      focus,
      limit: body.limit,
      catalog,
      // Additive A/B diagnostic — attaches `comparison` only when set.
      compare: body.compare || undefined,
      // Parse-only fast path — understanding + routing, no retrieval.
      parseOnly: body.parseOnly || undefined,
    });
    const notice = await noticeOf(result, {
      userId,
      query: body.query,
      workspaceId,
      projectId: body.projectId,
    });
    return { ...notice, ...result };
  }

  const searchRoute = createRoute({
    method: "post",
    path: "/knowledge/search",
    tags: ["Knowledge"],
    summary: "Retrieval — route a query across knowledge substrates",
    description:
      "Routes a natural-language query to the right knowledge substrate(s) — " +
      "semantic (typed entities), procedural (how-to docs), episodic (captures) " +
      "— and returns raw matches tagged with which substrate(s) answered. " +
      "For a synthesized human-readable answer use POST /knowledge/answer instead.",
    request: {
      body: {
        content: {
          "application/json": { schema: retrievalBodySchema },
        },
      },
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Routed retrieval result",
        content: {
          "application/json": { schema: retrievalResponseSchema },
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

  app.openapi(searchRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthenticated" }, 403);

    try {
      const result = await handleRetrieval(
        userId,
        c.get("agentUserId") as string | undefined,
        c.req.valid("json")
      );
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err, userId }, "POST /knowledge/search failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Internal error" },
        httpStatusForTrpcError(err)
      ) as never;
    }
  });

  // ── POST /knowledge/ask — DEPRECATED alias of /knowledge/search ───────────
  // Kept for back-compat. All new callers should use POST /knowledge/search
  // (retrieval) or POST /knowledge/answer (retrieve + synthesize).
  const askRoute = createRoute({
    method: "post",
    path: "/knowledge/ask",
    tags: ["Knowledge"],
    summary: "DEPRECATED alias of POST /knowledge/search — raw retrieval door",
    deprecated: true,
    description:
      "DEPRECATED alias of POST /knowledge/search; retained for back-compat. " +
      "Runs the exact same retrieval handler. " +
      "Prefer POST /knowledge/search (retrieval) or POST /knowledge/answer (synthesized).",
    request: {
      body: {
        content: {
          "application/json": { schema: retrievalBodySchema },
        },
      },
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Routed retrieval result (identical to /knowledge/search)",
        content: {
          "application/json": { schema: retrievalResponseSchema },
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

  app.openapi(askRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthenticated" }, 403);

    try {
      const result = await handleRetrieval(
        userId,
        c.get("agentUserId") as string | undefined,
        c.req.valid("json")
      );
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err, userId }, "POST /knowledge/ask failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Internal error" },
        httpStatusForTrpcError(err)
      ) as never;
    }
  });

  // ── POST /knowledge/answer ────────────────────────────────────────────────
  // The "answer" door (tier-2 = retrieve + synthesize). Same retrieval as
  // POST /knowledge/search (the ONE read door), then ONE focused LLM call in the IS to
  // synthesize a direct answer over the matched context. Explicit doors:
  // `ask` = search (raw matches), `answer` = synthesized. If synthesis is
  // unavailable the answer is null but sources are still returned so callers
  // can fall back to showing matches.
  const SourceSchema = z
    .object({
      substrate: z.string(),
      id: z.string(),
      title: z.string(),
      // Entity-backed matches with an attached document; absent otherwise.
      documentId: z.string().optional(),
    })
    .openapi("KnowledgeAnswerSource");
  // A matched runbook quoted when synthesis did not run (`SynthesisExcerpt`).
  const ExcerptSchema = z
    .object({
      substrate: z.string(),
      id: z.string(),
      title: z.string(),
      text: z.string(),
    })
    .openapi("KnowledgeAnswerExcerpt");
  // A matched record that was REPLACED (`supersededBy` set): left out of the
  // answer and of `sources`, named here with its replacement's id.
  const SupersededSourceSchema = z
    .object({
      substrate: z.string(),
      id: z.string(),
      title: z.string(),
      supersededBy: z.string(),
    })
    .openapi("KnowledgeAnswerSupersededSource");

  const answerRoute = createRoute({
    method: "post",
    path: "/knowledge/answer",
    tags: ["Knowledge"],
    summary: "Synthesized knowledge answer — retrieve + synthesize",
    description:
      "Retrieves matches via the unified knowledge router, then synthesizes a " +
      "single concise answer over that context with one focused LLM call. " +
      "Returns the answer plus the sources it drew from; answer is null when " +
      "synthesis is unavailable (callers fall back to the sources list).",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              query: z.string().min(1).optional(),
              question: z.string().min(1).optional(),
              workspaceId: uuidQueryParam.optional(),
              projectId: z.string().optional(),
              limit: z.number().int().min(1).max(100).optional(),
              // sources = matches only, no synthesis; brief = a short answer;
              // full (default) = the provenance-rich answer.
              detail: z.enum(ASK_DETAILS).optional(),
            }),
          },
        },
      },
    },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "Synthesized answer with sources",
        content: {
          "application/json": {
            schema: z.object({
              // As on /knowledge/search.
              notice: z.string().optional(),
              answer: z.string().nullable(),
              // Which answer this is — read from what happened (an IS that
              // predates `brief` answers in full and this says so). Absent
              // with `error`.
              detail: z.enum(ASK_DETAILS).optional(),
              sources: z.array(SourceSchema),
              // Present only when retrieval matched replaced records.
              superseded: z.array(SupersededSourceSchema).optional(),
              routedTo: z.array(z.string()),
              // SAME shape `POST /knowledge/search` already publishes (see
              // `retrievalResponseSchema`) — one representation, not two.
              // `ask()` computes it either way; this door used to discard it,
              // so a client could not tell keyword-only fallback (embedding
              // provider down ⇒ measurably thinner recall) from a healthy
              // empty result. Both rendered as "nothing found".
              degraded: z.array(z.string()),
              // What recall ran under (see retrieval schema).
              lens: askLensSchema,
              // Where the asked-about kinds live (see retrieval schema).
              spaces: askSpacesHintSchema.optional(),
              queue: askQueueSchema.optional(),
              // Present only with `error`: the opening of each matched runbook
              // (at most 3, 600 chars each), so an agent keeps its guidance
              // when the AI answer layer is down.
              excerpts: z.array(ExcerptSchema).optional(),
              error: z.string().optional(),
              // WHY synthesis did not run, classified by the ONE failure door
              // (`utils/ai-failure.ts`) — the same `describeAiFailure` shape
              // `mcp/handlers/read.ts` uses. Present only alongside `error`, so
              // a client can say "out of credit, retrying won't help" instead
              // of inventing a temporary outage.
              failure: z
                .object({
                  code: z.string(),
                  message: z.string(),
                  retryable: z.boolean(),
                })
                .optional(),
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

  app.openapi(answerRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthenticated" }, 403);

    const body = c.req.valid("json");
    const question = body.question ?? body.query;
    if (!question) {
      return c.json({ error: "Missing query or question" }, 400);
    }
    try {
      // Lens gate + pod-wide-union catalog: the ONE resolution every knowledge
      // answer door shares (services/knowledge/resolve-lens.ts). A non-member
      // id degrades to pod-wide rather than leaking a foreign workspace's
      // knowledge; a pod-wide query type-infers against the pod-wide profile
      // union, not against whichever workspace happened to sort first.
      const { workspaceId, catalog, focus } = await resolveKnowledgeLens(
        userId,
        body.workspaceId,
        {
          projectId: body.projectId ?? null,
          agentUserId: c.get("agentUserId") as string | undefined,
        }
      );

      const result = await ask({
        query: question,
        userId,
        workspaceId,
        projectId: body.projectId ?? null,
        focus,
        limit: body.limit,
        catalog,
        detail: body.detail,
      });

      // Build context + sources, then synthesize via IS. Pass the pending count
      // so the composed NL answer can acknowledge matching pending proposals
      // instead of a flat "no information found" contradicting them.
      const synthesized = await synthesizeAnswer(
        result.answers,
        question,
        result.routedTo,
        workspaceId,
        result.pending?.matches?.length ?? 0,
        // Degradation must reach the prose on EVERY door, not just one —
        // a parameter with a single producer is the severance this repo keeps
        // re-finding.
        result.degraded ?? [],
        body.detail,
        result.queue
      );
      // `brief` caps the envelope as well as the prose (same helper as MCP).
      const { synthesis, pending, keepSpaces } = capBriefEnvelope(
        body.detail,
        synthesized,
        result.pending
      );
      if (synthesis.error) {
        logger.error({ userId }, "knowledge/answer IS call failed");
      }
      // Classify the synthesis outage once, through the one failure door.
      // The IS envelope rides in so the words end with the payer action the
      // IS stated for this caller (`top_up`, `ask_admin`, …).
      const failure = synthesis.error
        ? describeAiFailure(synthesis.failureClass ?? "unknown", {
            envelope: synthesis.failure,
          })
        : null;
      return c.json(
        {
          ...(await noticeOf(result, {
            userId,
            query: question,
            workspaceId,
            projectId: body.projectId,
          })),
          answer: synthesis.answer,
          ...(synthesis.detail ? { detail: synthesis.detail } : {}),
          sources: synthesis.sources,
          ...(synthesis.sourcesOmitted
            ? { sourcesOmitted: synthesis.sourcesOmitted }
            : {}),
          routedTo: synthesis.routedTo,
          // Forward the retrieval-health signal `ask()` already computed —
          // withholding it is what let a keyword-only fallback render as a
          // clean empty result.
          degraded: result.degraded,
          // What recall ran under: the filter passed, the focus that boosted.
          lens: result.lens,
          // DOOR PARITY (the inverse of `degraded`): the MCP door forwards the
          // pending block and this one did not, so a CLI/REST caller saw only
          // `prependPendingNotice`'s one sentence and never the matches
          // themselves. Additive; omitted when nothing pends.
          ...(pending ? { pending } : {}),
          // Same parity for the spaces hint (where the asked-about kinds
          // live). Additive; absent when no kind was understood.
          ...(keepSpaces && result.spaces ? { spaces: result.spaces } : {}),
          ...(result.queue ? { queue: result.queue } : {}),
          // Structured truncation, so a caller can DETECT a partial context
          // instead of hoping the model echoes the prose notice — the prose
          // dies with the response whenever synthesis fails.
          ...(synthesis.truncated ? { truncated: synthesis.truncated } : {}),
          // Replaced records the answer left out, each with its replacement.
          ...(synthesis.superseded ? { superseded: synthesis.superseded } : {}),
          // The matched runbooks, quoted, when synthesis did not run: the
          // guidance an agent needs most when AI is down.
          ...(synthesis.excerpts ? { excerpts: synthesis.excerpts } : {}),
          ...(synthesis.error && failure
            ? {
                error: synthesis.error,
                failure: {
                  code: failure.code,
                  message: failure.message,
                  retryable: failure.retryable,
                },
              }
            : {}),
        },
        200
      );
    } catch (err) {
      logger.error({ err, userId }, "POST /knowledge/answer failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Internal error" },
        httpStatusForTrpcError(err)
      ) as never;
    }
  });
}
