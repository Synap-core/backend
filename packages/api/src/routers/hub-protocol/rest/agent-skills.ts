/**
 * Hub Protocol REST — agent skills (knowledge base)
 *
 * Skills are structured knowledge packages stored in the unified `skills` table
 * (formerly split across `agent_skills` + `skills` — merged in migration 0133).
 *
 *   - doc-style skills → kind='instruction', body populated
 *   - executable skills → kind='code', code populated
 *   - Both share the same table, differentiated by `kind`.
 *
 * Routes (static before dynamic — Hono is first-match):
 *   GET    /agent-skills/executable         — list executable skills (kind='code')
 *   GET    /agent-skills/executable/:id      — get one executable skill by id
 *   POST   /agent-skills/executable         — create an executable skill
 *   GET    /agent-skills                    — list doc-style skills
 *   GET    /agent-skills/search             — search by topics/query
 *   GET    /agent-skills/:id                — get a single skill by id
 *   GET    /agent-skills/by-slug/:slug      — get a skill by slug
 *   POST   /agent-skills                    — create a skill
 *   PATCH  /agent-skills/:slug              — update a skill by slug (governed)
 *   DELETE /agent-skills/:id                — delete a skill by id (governed)
 */

import { hubDoor } from "../../../access/door-rule.js";
import { z } from "@hono/zod-openapi";
import { db, eq, and, skills } from "@synap/database";
import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  CreateSkillRequestSchema,
  GetSkillsQuerySchema,
  WireSkillSchema,
} from "./_codecs/skill.js";
import {
  getCaller,
  hasScope,
  resolveActingContext,
  httpStatusForTrpcError,
  logger,
  type HubHono,
  requireUuidParam,
} from "./_shared.js";
import { jsonGoverned } from "../proposal-response.js";
import { insertSkillGoverned, skillsRouter } from "../../skills.js";
import { createHubProtocolCallerContext } from "../utils.js";
import { visibleSkillsWhere } from "../../../services/skills/visibility.js";
import { updateSkillGoverned } from "../../../services/skills/update-skill-governed.js";
import { searchInstructionSkills } from "../../../services/skills/search.js";
import { reservedSkillSlugReason } from "../../../services/skills/reserved-slug.js";
import { defaultSkillScope } from "../../../services/skills/skill-write-authority.js";

// ── Wire schemas ───────────────────────────────────────────────────────────

const AgentSkillWireSchema = z.object({
  id: z.string().uuid(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  topics: z.array(z.string()),
  body: z.string().nullable(),
  source: z.string().nullable(),
  author: z.string().nullable(),
  version: z.string().nullable(),
  tags: z.array(z.string()),
  /** AI Teaching Substrate (Wave 1b/3): tool/verb names this skill teaches. */
  teachesTools: z.array(z.string()),
  skillGroup: z.string().nullable(),
  alwaysOn: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Present when the list was searched with `q`: the query terms this row
   *  hit, rarest (most distinctive) first, and the fields they hit. */
  match: z
    .object({ terms: z.array(z.string()), fields: z.array(z.string()) })
    .optional(),
});

const CreateAgentSkillBodySchema = z.object({
  slug: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  description: z.string().max(500).optional(),
  topics: z.array(z.string()).optional(),
  body: z.string().min(1),
  source: z.string().optional(),
  author: z.string().optional(),
  version: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

// Only the fields the ONE governed skill-update door (`skills.update`) carries.
// `.strict()`: a field it cannot carry (topics/tags/source/author/version) is a
// 400, never a silent drop reported as an update.
const UpdateAgentSkillBodySchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(500).optional(),
    body: z.string().min(1).optional(),
  })
  .strict();

const AgentSkillsListSchema = z.object({
  skills: z.array(AgentSkillWireSchema),
  total: z.number(),
});

// ── Helpers ────────────────────────────────────────────────────────────────

function wireSkill(
  row: typeof skills.$inferSelect
): z.infer<typeof AgentSkillWireSchema> {
  return {
    id: row.id,
    slug: row.slug ?? "",
    name: row.name,
    description: row.description,
    topics: row.topics ?? [],
    body: row.body ?? "",
    source: row.source,
    author: row.author,
    version: row.version,
    tags: row.tags ?? [],
    teachesTools: row.teachesTools ?? [],
    skillGroup: row.skillGroup,
    alwaysOn: row.alwaysOn,
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : String(row.createdAt),
    updatedAt:
      row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : String(row.updatedAt),
  };
}

// ── Register function ──────────────────────────────────────────────────────

export function registerAgentSkillsRoutes(app: HubHono): void {
  // ── OpenAPI metadata ─────────────────────────────────────────────────────

  // The served paths (`app.get` below): `/agent-skills/list` and
  // `/agent-skills/get` were documented here but never served, while the
  // served list and by-slug reads were in no spec at all.
  registerOpenApi(app, {
    method: "get",
    path: "/agent-skills",
    tags: ["Agent Skills"],
    summary: "List the active, approved instruction skills you can load",
    request: {
      query: z.object({
        topic: z.string().optional(),
        q: z.string().optional(),
        tag: z.string().optional(),
        workspaceId: z.string().uuid().optional(),
        system: z.string().optional().openapi({
          description: "'true' to list only seeded system/* instruction skills",
        }),
        limit: z.string().optional(),
        offset: z.string().optional(),
      }),
    },
    responses: {
      200: { description: "Skills", schema: AgentSkillsListSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/agent-skills/by-slug/{slug}",
    tags: ["Agent Skills"],
    summary: "Get one active, approved instruction skill by slug",
    description:
      "A slug may hold `/` (`rules/start-here`): send it URL-encoded (`rules%2Fstart-here`).",
    request: {
      params: z.object({ slug: z.string().min(1) }),
      query: z.object({ workspaceId: z.string().uuid().optional() }),
    },
    responses: {
      200: { description: "Skill", schema: AgentSkillWireSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/agent-skills/{id}",
    tags: ["Agent Skills"],
    summary: "Get one active, approved instruction skill by id",
    request: {
      params: z.object({ id: z.string().uuid() }),
      query: z.object({ workspaceId: z.string().uuid().optional() }),
    },
    responses: {
      200: { description: "Skill", schema: AgentSkillWireSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/agent-skills/create",
    tags: ["Agent Skills"],
    summary: "Create a agent skill",
    request: {
      body: CreateAgentSkillBodySchema,
    },
    responses: {
      200: { description: "Created skill", schema: AgentSkillWireSchema },
      409: { description: "Slug conflict", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "patch",
    path: "/agent-skills/update",
    tags: ["Agent Skills"],
    summary: "Update a agent skill by slug",
    request: {
      query: z.object({ slug: z.string().min(1) }),
      body: UpdateAgentSkillBodySchema,
    },
    responses: {
      200: { description: "Updated skill", schema: AgentSkillWireSchema },
      404: { description: "Not found", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "delete",
    path: "/agent-skills/delete",
    tags: ["Agent Skills"],
    summary: "Delete a agent skill by id",
    request: {
      query: z.object({ id: z.string().uuid() }),
    },
    responses: {
      200: { description: "Deleted" },
      403: { description: "Forbidden", schema: ErrorSchema },
    },
  });

  // ── OpenAPI metadata — executable skills (skills table) ──────────────────

  registerOpenApi(app, {
    method: "get",
    path: "/agent-skills/executable",
    tags: ["Agent Skills"],
    summary: "List executable skills (skills table)",
    request: { query: GetSkillsQuerySchema },
    responses: {
      200: {
        description: "Executable skills",
        schema: z.array(WireSkillSchema),
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/agent-skills/executable/{id}",
    tags: ["Agent Skills"],
    summary: "Get one executable skill by id (skills table)",
    request: {
      params: z.object({ id: z.string() }),
      query: z.object({ userId: z.string().optional() }),
    },
    responses: {
      200: { description: "Executable skill", schema: WireSkillSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/agent-skills/executable",
    tags: ["Agent Skills"],
    summary: "Create an executable skill (skills table)",
    request: { body: CreateSkillRequestSchema },
    responses: {
      200: { description: "Created executable skill", schema: WireSkillSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── Executable skills (skills table) — static `/executable` prefix MUST be
  //    registered before the dynamic `/agent-skills/:id` + `/:slug` routes so
  //    Hono's first-match resolves the literal segment. ───────────────────────

  /**
   * GET /agent-skills/executable?userId=&workspaceId=&status=
   * List executable skills (skills table) via the hub-protocol skills caller.
   */
  app.get("/agent-skills/executable", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Insufficient scope" }, 403);
    }
    const userId = c.get("userId");
    const workspaceId = c.req.query("workspaceId");
    const status = c.req.query("status");
    const approvedQuery = c.req.query("approved");
    const approved =
      approvedQuery === undefined ? undefined : approvedQuery === "true";
    try {
      const caller = await getCaller(c);
      const result = await caller.skills.getSkills({
        userId,
        workspaceId: workspaceId || undefined,
        status: (status as "active" | "inactive" | "error" | "all") || "all",
        approved,
      });
      return c.json(result);
    } catch (err) {
      logger.error({ err }, "agent-skills/executable list failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /agent-skills/executable/:id?userId=
   * Get a single executable skill (skills table) by id.
   */
  app.get("/agent-skills/executable/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Insufficient scope" }, 403);
    }
    const userId = c.get("userId");
    const skillId = requireUuidParam(c, "id");
    if (skillId instanceof Response) return skillId;
    const workspaceId = c.req.query("workspaceId");
    if (
      workspaceId !== undefined &&
      !z.string().uuid().safeParse(workspaceId).success
    ) {
      return c.json({ error: "workspaceId query param must be a UUID" }, 400);
    }
    if (!skillId) {
      return c.json({ error: "id is required" }, 400);
    }
    try {
      const caller = await getCaller(c);
      const result = await caller.skills.getSkill({
        userId,
        skillId,
        workspaceId: workspaceId || undefined,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err }, "agent-skills/executable get failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /agent-skills/executable
   * Create an executable skill (skills table).
   */
  app.post("/agent-skills/executable", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Insufficient scope" }, 403);
    }
    const body = await c.req.json<{
      userId: string;
      name: string;
      description?: string;
      code: string;
      parameters?: Record<string, unknown>;
      category?: "action" | "context" | "utility" | "custom";
      workspaceId?: string;
    }>();
    try {
      const caller = await getCaller(c);
      // agentUserId (HubVariables, set on an agent-key request) — this is the
      // actual primary agent skill-creation door (the IS create_skill tool
      // posts here). Without it, createSkill's downstream skills.create call
      // evaluates the write under the human owner's role instead of the
      // agent's — see skills-crud.ts's POST /skills for the same fix.
      const agentUserId = c.get("agentUserId") as string | undefined;
      const result = await caller.skills.createSkill({ ...body, agentUserId });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err }, "agent-skills/executable create failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /agent-skills — list visible, active, approved instruction skills.
   *
   * This is the external progressive-disclosure catalog. It intentionally shares
   * the canonical three-tier visibility and lifecycle/approval gates used by the
   * agent skill resolver: a caller never learns another user's private or an
   * unapproved/inactive skill body through a convenient REST side door.
   */
  app.get("/agent-skills", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Insufficient scope" }, 403);
    }
    const topic = c.req.query("topic");
    const q = c.req.query("q");
    const tag = c.req.query("tag");
    // AI Teaching Substrate (Wave 3): isolate seeded `system/*` instruction skills
    // (ensureSystemSkills' namespace, see ensure-system-skills.ts) — the IS
    // skill-loader pod-overlay uses this to fetch just the teaching catalog,
    // never the user's whole skill library.
    const system = c.req.query("system") === "true";
    const workspaceId = c.req.query("workspaceId");
    if (
      workspaceId !== undefined &&
      !z.string().uuid().safeParse(workspaceId).success
    ) {
      return c.json({ error: "workspaceId query param must be a UUID" }, 400);
    }
    const limit = parseInt(c.req.query("limit") ?? "50", 10);
    const offset = parseInt(c.req.query("offset") ?? "0", 10);

    try {
      // ONE search function owns every gate (visibility + rule expiry,
      // instruction/active/approved, topic/tag/system) AND the text match, all
      // in SQL before paging — `total` is the real match count, not the page.
      const { rows, total, matches } = await searchInstructionSkills({
        userId: c.get("userId"),
        workspaceId: workspaceId || undefined,
        q,
        topic,
        tag,
        system,
        limit,
        offset,
      });

      return c.json(
        {
          skills: rows.map((row) => {
            const match = matches.get(row.id);
            return match ? { ...wireSkill(row), match } : wireSkill(row);
          }),
          total,
        },
        200
      );
    } catch (err) {
      logger.error({ err }, "list agent skills failed");
      return c.json({ error: "Internal error" }, httpStatusForTrpcError(err));
    }
  });

  /**
   * GET /agent-skills/by-slug/:slug — get skill by unique slug
   */
  app.get("/agent-skills/by-slug/:slug", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Insufficient scope" }, 403);
    }
    const slug = c.req.param("slug");
    const workspaceId = c.req.query("workspaceId");
    if (
      workspaceId !== undefined &&
      !z.string().uuid().safeParse(workspaceId).success
    ) {
      return c.json({ error: "workspaceId query param must be a UUID" }, 400);
    }
    try {
      const [row] = await db
        .select()
        .from(skills)
        .where(
          and(
            eq(skills.slug, slug),
            visibleSkillsWhere(c.get("userId"), workspaceId || undefined),
            eq(skills.kind, "instruction"),
            eq(skills.status, "active"),
            eq(skills.approved, true)
          )
        )
        .limit(1);
      if (!row) {
        return c.json({ error: "Skill not found" }, 404);
      }
      return c.json(wireSkill(row), 200);
    } catch (err) {
      logger.error({ err }, "get agent skill by slug failed");
      return c.json({ error: "Internal error" }, httpStatusForTrpcError(err));
    }
  });

  /**
   * GET /agent-skills/:id — get skill by UUID
   */
  app.get("/agent-skills/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Insufficient scope" }, 403);
    }
    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const workspaceId = c.req.query("workspaceId");
    if (
      workspaceId !== undefined &&
      !z.string().uuid().safeParse(workspaceId).success
    ) {
      return c.json({ error: "workspaceId query param must be a UUID" }, 400);
    }
    try {
      const [row] = await db
        .select()
        .from(skills)
        .where(
          and(
            eq(skills.id, id),
            visibleSkillsWhere(c.get("userId"), workspaceId || undefined),
            eq(skills.kind, "instruction"),
            eq(skills.status, "active"),
            eq(skills.approved, true)
          )
        )
        .limit(1);
      if (!row) {
        return c.json({ error: "Skill not found" }, 404);
      }
      return c.json(wireSkill(row), 200);
    } catch (err) {
      logger.error({ err }, "get agent skill by id failed");
      return c.json({ error: "Internal error" }, httpStatusForTrpcError(err));
    }
  });

  /**
   * POST /agent-skills — create a skill
   *
   * Persistence goes through the SAME governed door as every other
   * skill-creation path (`insertSkillGoverned`, shared with `skills.ts` and the
   * `/agent-skills/import` sibling below). This route used to `db.insert(skills)`
   * directly behind nothing but the `hub-protocol.write` scope: an agent bearer
   * could mint pod-wide `instruction` rows — and squat their slugs (see the 409
   * below) — with no `checkPermissionOrPropose` gate and no agent attribution.
   * The gate is what makes an agent-initiated create a reviewable proposal
   * instead of a silent write.
   */
  app.post("/agent-skills", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Insufficient scope" }, 403);
    }
    const body = await c.req.json<z.infer<typeof CreateAgentSkillBodySchema>>();

    const parsed = CreateAgentSkillBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }

    // The auth middleware always sets `userId`. The old `?? "system"` fallback
    // fabricated a principal, which is precisely what makes a governance gate
    // vacuous — an unattributable write must be refused, not invented.
    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) {
      return c.json({ error: "Unauthenticated" }, 401);
    }
    // Set only when the bearer is an agent API key (auth middleware — see
    // HubVariables.agentUserId): the governance signal that this create is
    // agent-initiated, not an operator's own action.
    const agentUserId = c.get("agentUserId") as string | undefined;

    try {
      // Check slug uniqueness
      const [existing] = await db
        .select({ id: skills.id })
        .from(skills)
        .where(eq(skills.slug, parsed.data.slug))
        .limit(1);
      if (existing) {
        return c.json({ error: "Skill with this slug already exists" }, 409);
      }
      const reserved = await reservedSkillSlugReason(parsed.data.slug);
      if (reserved) {
        return c.json(
          { error: reserved.message, code: reserved.code },
          reserved.code === "system_namespace_reserved" ? 400 : 409
        );
      }

      const result = await insertSkillGoverned({
        userId: authUserId,
        agentUserId,
        workspaceId: null,
        // Pod-wide when the person may publish one, else their own (F6).
        scope: await defaultSkillScope(authUserId, null),
        slug: parsed.data.slug,
        kind: "instruction",
        name: parsed.data.name,
        description: parsed.data.description ?? null,
        topics: parsed.data.topics ?? [],
        body: parsed.data.body,
        source: parsed.data.source ?? null,
        author: parsed.data.author ?? null,
        tags: parsed.data.tags ?? [],
        auditSource: "agent_skills_create",
      });

      if (result.status === "denied") {
        return c.json({ error: result.reason }, 403);
      }
      if (result.status === "proposed") {
        // Honest contract: no row exists yet. Never fake a created skill for a
        // write that is queued for review — same 202 envelope the other Hub
        // REST doors return (e.g. rest/packages.ts).
        return jsonGoverned(c, {
          status: "proposed" as const,
          proposalId: result.proposalId,
        });
      }

      return c.json(wireSkill(result.skill), 200);
    } catch (err) {
      logger.error({ err }, "create agent skill failed");
      return c.json({ error: "Internal error" }, httpStatusForTrpcError(err));
    }
  });

  /**
   * PATCH /agent-skills/:slug — update a skill by slug.
   *
   * A THIN DOOR over the governed `skills.update` (via `updateSkillGoverned`).
   * It used to be a bare `db.update(skills).where(slug)` behind a scope check:
   * any `hub-protocol.write` key could rewrite an APPROVED skill's body — text
   * that lands in agents' prompts — and it stayed approved and live.
   */
  app.patch("/agent-skills/:slug", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Insufficient scope" }, 403);
    }
    const slug = c.req.param("slug");
    const body = await c.req.json<z.infer<typeof UpdateAgentSkillBodySchema>>();

    const parsed = UpdateAgentSkillBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }

    const authUserId = c.get("userId") as string | undefined;
    if (!authUserId) {
      return c.json({ error: "Unauthenticated" }, 401);
    }
    // Set only for an agent API key — forwarded so the governed door can tell
    // an agent rewrite (re-earns approval) from an operator's own edit.
    const agentUserId = c.get("agentUserId") as string | undefined;

    try {
      const callerCtx = await createHubProtocolCallerContext(
        authUserId,
        c.get("scopes") as string[],
        null,
        undefined,
        undefined,
        agentUserId ?? null
      );
      const result = await updateSkillGoverned({
        callerCtx,
        userId: authUserId,
        agentUserId,
        ref: { slug },
        patch: parsed.data,
      });
      if (result.status === "not_found") {
        return c.json({ error: "Skill not found" }, 404);
      }
      if (result.status === "invalid") {
        return c.json({ error: result.message }, 400);
      }
      if (result.status === "proposed") {
        return jsonGoverned(c, {
          status: "proposed" as const,
          proposalId: result.proposalId,
          ...(result.note ? { note: result.note } : {}),
        });
      }

      const [row] = await db
        .select()
        .from(skills)
        .where(eq(skills.id, result.skillId))
        .limit(1);
      if (!row) {
        return c.json({ error: "Skill not found" }, 404);
      }
      return c.json(wireSkill(row), 200);
    } catch (err) {
      logger.error({ err }, "update agent skill failed");
      return c.json({ error: "Internal error" }, httpStatusForTrpcError(err));
    }
  });

  /**
   * DELETE /agent-skills/:id — delete a skill by UUID.
   *
   * A THIN DOOR over the governed `skillsRouter.delete`, identical to
   * `DELETE /skills/:id`. It used to be a bare `db.delete(skills)` behind a
   * scope check alone: no governance gate, no owner floor, no workspace floor
   * and no acting agent — so any key with `hub-protocol.write` could hard-delete
   * ANY skill row on the pod by id, including the rows backing the Synap Core
   * verbs. Two REST doors deleting the same table must share the same gate;
   * there is no second delete path here any more.
   */
  app.delete(
    "/agent-skills/:id",
    hubDoor({
      class: "governed",
      act: "record.delete",
      target: { on: "row", table: "skills", field: "id" },
    }),
    async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json({ error: "Insufficient scope" }, 403);
      }
      const id = requireUuidParam(c, "id");
      if (id instanceof Response) return id;
      const idCheck = z.string().uuid().safeParse(id);
      if (!idCheck.success) {
        return c.json({ error: "id must be a UUID" }, 400);
      }
      try {
        const acting = await resolveActingContext(c, {});
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);

        const ctx = await createHubProtocolCallerContext(
          acting.userId,
          c.get("scopes") as string[]
        );
        const caller = skillsRouter.createCaller(ctx as never);
        // Forward the acting agent. Without it the gate takes the HUMAN path and
        // hard-deletes — see the field's doc on `skills.delete`.
        const agentUserId = c.get("agentUserId") as string | undefined;
        const result = await caller.delete({
          id,
          ...(agentUserId ? { agentUserId } : {}),
        });

        return c.json(
          {
            success: result.status === "deleted",
            status: result.status,
            proposalId:
              "proposalId" in result ? (result.proposalId ?? null) : null,
          },
          200
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        logger.error({ err, id }, "delete agent skill failed");
        return c.json({ error: msg }, httpStatusForTrpcError(err));
      }
    }
  );

  // ── Import schemas ──────────────────────────────────────────────────────

  const ImportSkillDocumentSchema = z.object({
    title: z.string().min(1).max(500),
    content: z.string().optional(),
    type: z
      .enum(["text", "markdown", "code", "html", "pdf", "docx"])
      .optional()
      .default("markdown"),
  });

  const ImportSkillBodySchema = z.object({
    userId: z.string().min(1),
    skill: z.object({
      name: z.string().min(1).max(200),
      description: z.string().max(2000).optional(),
      slug: z.string().min(1).max(100),
      body: z.string().optional(),
      // auto_load=true → always-loaded core DNA (body injected every turn);
      // false → on-demand (only name+description in the catalog until the agent
      // loads it). Stored in metadata; the IS loader reads it (progressive disclosure).
      autoLoad: z.boolean().optional().default(false),
    }),
    documents: z.array(ImportSkillDocumentSchema).optional().default([]),
  });

  const ImportSkillResponseSchema = z.object({
    skill: AgentSkillWireSchema,
    documents: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
      })
    ),
  });

  registerOpenApi(app, {
    method: "post",
    path: "/agent-skills/import",
    tags: ["Agent Skills"],
    summary: "Import a skill with associated documents (JSON payload)",
    description:
      "Accepts a JSON body with skill metadata and an array of reference documents. " +
      "Creates a pod-wide instruction skill and linked document rows. " +
      "TODO: support ZIP (.skill file) upload with YAML frontmatter parsing.",
    request: {
      body: ImportSkillBodySchema,
    },
    responses: {
      200: {
        description: "Imported skill + documents",
        schema: ImportSkillResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * POST /agent-skills/import
   *
   * Import a skill from a JSON payload containing skill metadata and optional
   * reference documents. The skill is created as kind="instruction", scope="pod".
   * Persistence goes through the same governed door as every other skill
   * creation path (`insertSkillGoverned`, shared with `skills.ts`) — an
   * agent-initiated import is never born approved, and a caller lacking
   * create rights lands a reviewable proposal instead of a silent write.
   *
   * TODO: Accept multipart/form-data ZIP upload (.skill file) containing
   * SKILL.md with YAML frontmatter + reference .md files.
   */
  app.post("/agent-skills/import", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Insufficient scope" }, 403);
    }

    const parsed = ImportSkillBodySchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }

    const { skill: skillMeta, documents: docs } = parsed.data;
    const acting = await resolveActingContext(c, {
      userId: parsed.data.userId,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId } = acting;
    // Set only when the bearer is an agent API key (auth middleware — see
    // HubVariables.agentUserId) — the governance signal that this install is
    // agent-initiated, not an operator's own action.
    const agentUserId = c.get("agentUserId") as string | undefined;

    try {
      // Check slug uniqueness
      const [existing] = await db
        .select({ id: skills.id })
        .from(skills)
        .where(eq(skills.slug, skillMeta.slug))
        .limit(1);
      if (existing) {
        return c.json({ error: "Skill with this slug already exists" }, 409);
      }
      const reserved = await reservedSkillSlugReason(skillMeta.slug);
      if (reserved) {
        return c.json(
          { error: reserved.message, code: reserved.code },
          reserved.code === "system_namespace_reserved" ? 400 : 409
        );
      }

      // Create the skill (instruction kind, pod-wide) through the ONE governed
      // insert path — never a direct insert with a hardcoded `approved: true`.
      const result = await insertSkillGoverned({
        userId,
        agentUserId,
        workspaceId: null,
        kind: "instruction",
        // Pod-wide when the person may publish one, else their own (F6).
        scope: await defaultSkillScope(userId, null),
        slug: skillMeta.slug,
        name: skillMeta.name,
        description: skillMeta.description ?? null,
        body: skillMeta.body ?? null,
        tags: [],
        topics: [],
        // autoLoad: true = always-loaded core DNA; false = on-demand (catalog
        // + load_skill). The IS loader reads this for progressive disclosure.
        metadata: { autoLoad: skillMeta.autoLoad ?? false },
        auditSource: "agent_skills_import",
      });

      if (result.status === "denied") {
        return c.json({ error: result.reason }, 403);
      }
      if (result.status === "proposed") {
        return jsonGoverned(c, {
          status: "proposed" as const,
          proposalId: result.proposalId,
        });
      }
      const skillRow = result.skill;

      // Create the CANONICAL body document (MinIO-backed, versioned) so the skill
      // body gets version history and collaborative editing. skills.body stays as
      // the hot-path cache the IS loader reads. Storage unification: everything
      // is a document; body is a denormalized cache.
      const caller = await getCaller(c);
      if (skillMeta.body) {
        const bodyDoc = (await caller.documents.createDocument({
          userId,
          title: `${skillMeta.slug}.md`,
          content: skillMeta.body,
          type: "markdown",
          workspaceId: null,
        })) as { documentId?: string; id?: string } | undefined;
        const bodyDocId = bodyDoc?.documentId ?? (bodyDoc as any)?.id;
        if (bodyDocId) {
          await db
            .update(skills)
            .set({ bodyDocumentId: bodyDocId } as any)
            .where(eq(skills.id, skillRow.id));
        }
      }

      // Create linked reference documents — the skill OWNS the relationship
      // (documentIds TEXT[]). Documents are generic substrate that don't know
      // who references them.
      const createdDocs: Array<{ id: string; title: string }> = [];
      if (docs.length > 0) {
        for (const d of docs) {
          const result = await caller.documents.createDocument({
            userId,
            title: d.title,
            content: d.content ?? "",
            type: d.type ?? "markdown",
            workspaceId: null,
          });
          const docId = (result as any)?.documentId ?? (result as any)?.id;
          if (docId) createdDocs.push({ id: docId, title: d.title });
        }
      }

      if (createdDocs.length > 0) {
        await db
          .update(skills)
          .set({ documentIds: createdDocs.map((d) => d.id) } as any)
          .where(eq(skills.id, skillRow.id));
      }

      return c.json(
        {
          skill: wireSkill(skillRow),
          documents: createdDocs,
        },
        200
      );
    } catch (err) {
      logger.error({ err }, "import agent skill failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });
}
