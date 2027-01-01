/**
 * Hub Protocol REST — skills CRUD (capability substrate)
 *
 * Headless seam so an external CLI (eve) can seed `skills` rows — the AI
 * know-how packages of the playbooks/capability substrate. Mirrors the tRPC
 * `skills.create` / `skills.list` 1:1, with the SAME governance
 * (proposal-gated via `checkPermissionOrPropose` inside the tRPC handler).
 *
 * Reuse, not duplication: routes resolve the trusted acting identity
 * (resolveActingContext) then invoke the top-level `skillsRouter` through a
 * hub-protocol caller context — the permission check, insert, audit log, and
 * side-effects all run inside the tRPC handler (same pattern hub-protocol/
 * skills.ts uses). The `requires: toolId[]` tool links ride that same create
 * as `requiredToolIds` (governed with the skill; written through the
 * `setRequiredTools` body) — no inline link writes here.
 *
 * NOTE: the EXISTING rest/skills.ts owns the static `/skills/system` doc
 * endpoint. These routes add the CRUD seam. Static `/skills` (no param) is
 * registered here and never collides with `/skills/system` (different path).
 *
 * Routes:
 *   POST   /skills            — create a skill (proposal-gated; optional `requires` tool links)
 *   GET    /skills            — list skills (pod + user + workspace scope)
 *   GET    /skills/:ref/versions — a skill's or rule's versions (ids only; `detail=full` adds the snapshot)
 *   POST   /skills/:id/approve — approve/revoke skill execution (owner/pod-admin gated; reuses skillsRouter.setApproved)
 *   POST   /skills/:id/dry-run — preview a skill (the one skill door, `runSkill` dryRun — external writes recorded, reads real)
 *   DELETE /skills/:id         — delete a skill (proposal-gated; reuses skillsRouter.delete)
 */

import { hubDoor } from "../../../access/door-rule.js";
import { presenceProofSchema } from "@synap-core/types/presence";
import { z } from "@hono/zod-openapi";
import { and, db, desc, eq, skills, skillVersions } from "@synap/database";

import { skillsRouter } from "../../skills.js";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import { buildProviderRequest } from "../../../services/capabilities/execute-provider-verb.js";
import { runSkill } from "../../../services/skills/run-skill.js";
import { visibleSkillsWhere } from "../../../services/skills/visibility.js";
import { createHubProtocolCallerContext } from "../utils.js";
import { skillAuthoringProblem } from "../../../services/skills/skill-authoring.js";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  confineWorkspaceOrForbidden,
  hasScope,
  httpStatusForTrpcError,
  logger,
  resolveActingContext,
  type HubHono,
  readJsonBody,
  rejectAgentApprover,
  requireUuidParam,
} from "./_shared.js";
import { refusalBody } from "./_presence.js";

// ── Local OpenAPI schemas ────────────────────────────────────────────────────

const CreateSkillRequestSchema = z.object({
  name: z.string().min(1).max(255),
  /** instruction = prompt-injected know-how; code = sandbox-executed;
   *  declarative = in-process provider-verb; builtin = in-process handler. */
  kind: z.enum(["instruction", "code", "declarative", "builtin"]).optional(),
  scope: z.enum(["pod", "user", "workspace"]).optional(),
  agentTypes: z.array(z.string()).optional(),
  description: z.string().optional(),
  /**
   * A skill is Documentation (`body`) + OPTIONAL executable (`code`) — TWO
   * distinct columns, forwarded separately to `skillsRouter.create`.
   *
   * 2026-09-21: `body` used to be folded into `code` here ("an alias"), which
   * predated the `skills.body` column. That fold made a documentation-only
   * skill authored through this door UNREACHABLE — `resolveSkillContent`
   * (the resolver behind `load_skill`) selects `skills.body` and nothing
   * else — and mis-derived its `kind` as "code", i.e. an executable whose
   * source is Markdown. The fold is gone; this door now matches the MCP
   * `synap_create_skill` handler and the tRPC contract 1:1.
   */
  code: z.string().min(1).optional(),
  body: z.string().min(1).optional(),
  /**
   * Stable ref `load_skill` resolves by (e.g. "biz/business-plan"). REQUIRED
   * for a documentation-only skill: without it the skill is authored but
   * unreachable. Shape/namespace validation is the router's (`skills.create`)
   * — not re-implemented here.
   */
  slug: z.string().min(1).max(255).optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
  category: z.string().optional(),
  /** `box` = a script run on the person's computer; needs `box`. */
  executionMode: z.enum(["sync", "async", "box"]).optional(),
  /**
   * A box skill's declaration — language, packages (exact versions), hosts,
   * limits. Parsed by the router (`parseBoxDeclaration`), not here.
   */
  box: z.record(z.string(), z.unknown()).optional(),
  timeoutSeconds: z.number().min(1).max(300).optional(),
  /** Tool ids this skill requires — written as `skill → requires → tool` links. */
  requires: z.array(z.string().uuid()).optional(),
  workspaceId: z.string().uuid().optional(),
});

const CreateSkillResponseSchema = z.object({
  id: z.string(),
  status: z.enum(["created", "proposed"]),
  proposalId: z.string().nullable(),
  requires: z.array(z.string()).optional(),
});

const ListSkillsResponseSchema = z.object({
  skills: z.array(z.record(z.string(), z.unknown())),
});

const DeleteSkillResponseSchema = z.object({
  status: z.enum(["deleted", "proposed"]),
  proposalId: z.string().nullable(),
});

const ApproveSkillRequestSchema = z.object({
  approved: z.boolean().default(true),
  /** Proof of presence (W3): turning a verb ON is setup. */
  presence: presenceProofSchema.optional(),
});

const ApproveSkillResponseSchema = z.object({
  id: z.string(),
  approved: z.boolean(),
});

const DryRunSkillRequestSchema = z.object({
  /** Parameters to feed the skill for this preview run. */
  parameters: z.record(z.string(), z.unknown()).optional(),
});

const DryRunSkillResponseSchema = z.object({
  /** The skill's execution result (verbatim from the IS dry-run handler). */
  result: z.unknown(),
  /** The side effects the skill INTENDED to perform (external writes stubbed). */
  dryRunEffects: z.array(z.unknown()),
});

// ── Register function ──────────────────────────────────────────────────────

export function registerSkillsCrudRoutes(app: HubHono): void {
  // ── OpenAPI metadata ─────────────────────────────────────────────────────

  registerOpenApi(app, {
    method: "post",
    path: "/skills",
    tags: ["Skills"],
    summary: "Create a skill (capability substrate)",
    description:
      "Seeds a `skills` row — AI know-how. Documentation (`body`) + OPTIONAL " +
      "executable (`code`); `kind` is DERIVED from code presence, so prose-only " +
      "is an 'instruction' skill and needs a `slug` (the ref load_skill " +
      "resolves). kind='instruction' injects into the " +
      "agent prompt; kind='code' is sandbox-executed. Proposal-gated: returns " +
      "status='proposed' with a proposalId when governance requires review. " +
      "Optional `requires` writes `skill → requires → tool` links. Requires " +
      "hub-protocol.write scope.",
    request: { body: CreateSkillRequestSchema },
    responses: {
      200: {
        description: "Created or proposed skill",
        schema: CreateSkillResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/skills",
    tags: ["Skills"],
    summary: "List skills",
    description:
      "Lists skills visible to the caller across the three-tier scope (pod ∪ " +
      "user-owned ∪ workspace). Requires hub-protocol.read scope.",
    request: {
      query: z.object({
        workspaceId: z.string().uuid().optional(),
        kind: z
          .enum(["instruction", "code", "declarative", "builtin"])
          .optional(),
        scope: z.enum(["pod", "user", "workspace"]).optional(),
        status: z.enum(["active", "inactive", "error", "all"]).optional(),
        limit: z.string().optional(),
      }),
    },
    responses: {
      200: { description: "Skill list", schema: ListSkillsResponseSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  const SkillVersionsResponseSchema = z.object({
    skillId: z.string().uuid(),
    slug: z.string().nullable(),
    currentRevision: z.number().int(),
    versions: z.array(
      z
        .object({
          versionId: z.string().uuid(),
          revision: z.number().int(),
          contentHash: z.string(),
          createdAt: z.string(),
          authorId: z.string().nullable(),
          actorAgentId: z.string().nullable(),
          sessionId: z.string().nullable(),
          proposalId: z.string().nullable(),
          reason: z.string().nullable(),
        })
        .passthrough()
    ),
  });

  registerOpenApi(app, {
    method: "get",
    path: "/skills/{ref}/versions",
    tags: ["Skills"],
    summary: "List the versions of a skill or rule",
    description:
      "The immutable versions of one skill or rule, newest first: id, " +
      "revision, content hash, author, session, proposal and reason. `ref` is " +
      "the skill id or its slug (encode `/` as `%2F`). Lean by default; " +
      "`detail=full` adds each snapshot (name, description, body, code, " +
      "category, scope, status, approved, metadata); `revision=N` reads one; " +
      "`limit` is at most 200. Same visibility as loading the skill. " +
      "Requires hub-protocol.read scope.",
    request: {
      params: z.object({ ref: z.string() }),
      query: z.object({
        workspaceId: z.string().uuid().optional(),
        revision: z.string().optional(),
        detail: z.enum(["lean", "full"]).optional(),
        limit: z.string().optional(),
      }),
    },
    responses: {
      200: {
        description: "The skill's versions",
        schema: SkillVersionsResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/skills/{id}/approve",
    tags: ["Skills"],
    summary: "Approve or revoke a skill's execution",
    description:
      "Sets the `approved` flag on a skill — the draft→approve→run gate. " +
      "Owner-gated (workspace owner, or pod-admin for pod-wide skills) via the " +
      "governed skillsRouter.setApproved. Requires hub-protocol.write scope.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: ApproveSkillRequestSchema,
    },
    responses: {
      200: {
        description: "Updated approval state",
        schema: ApproveSkillResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/skills/{id}/dry-run",
    tags: ["Skills"],
    summary: "Dry-run (preview) a skill to any level",
    description:
      "Executes a skill with external writes/sends STUBBED and reads kept real, " +
      "returning the side effects it intended to perform — a safe preview before " +
      "approval. Proxies to the Intelligence Service dry-run executor (it owns the " +
      "sandbox); the acting identity is server-derived. Requires hub-protocol.write " +
      "scope.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: DryRunSkillRequestSchema,
    },
    responses: {
      200: {
        description: "Dry-run result + intended side effects",
        schema: DryRunSkillResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
      503: {
        description: "Intelligence Service unavailable",
        schema: ErrorSchema,
      },
    },
  });

  registerOpenApi(app, {
    method: "delete",
    path: "/skills/{id}",
    tags: ["Skills"],
    summary: "Delete a skill (capability substrate)",
    description:
      "Deletes a `skills` row. Proposal-gated: returns status='proposed' with a " +
      "proposalId when governance requires review (AI-initiated deletes propose, " +
      "human deletes execute). Requires hub-protocol.write scope.",
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: {
      200: {
        description: "Deleted or proposed",
        schema: DeleteSkillResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── POST /skills ───────────────────────────────────────────────────────────
  app.post("/skills", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const parsed = CreateSkillRequestSchema.safeParse(
      await c.req.json().catch(() => null)
    );
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const body = parsed.data;

    // Documentation-or-code, never code specifically, and a slug for a teaching
    // skill — the ONE authoring rule the MCP `synap_create_skill` handler and
    // capture `skills[]` apply. `body` and `code` are separate columns and are
    // forwarded separately (see the schema note above).
    const codeText = body.code?.trim() ? body.code : undefined;
    const bodyText = body.body?.trim() ? body.body : undefined;
    const slug = body.slug?.trim() ? body.slug.trim() : undefined;
    const authoringProblem = skillAuthoringProblem({
      body: bodyText,
      code: codeText,
      slug,
    });
    if (authoringProblem) return c.json({ error: authoringProblem }, 400);

    // Service-key workspace confinement (Item 3): pin/clamp the requested
    // workspace at the point of read, before it flows to resolveActingContext,
    // the caller ctx, OR the re-supplied `skills.create` input (input wins).
    const confined = confineWorkspaceOrForbidden(c, body.workspaceId);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const workspaceId = confined.workspaceId;

    try {
      const acting = await resolveActingContext(c, {
        workspaceId: workspaceId ?? undefined,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[],
        workspaceId ?? null
      );
      const caller = skillsRouter.createCaller(ctx as never);

      // Reuse the tRPC create — governance, insert, audit, side-effects all run
      // inside the handler. No duplicated logic.
      // agentUserId (HubVariables, set on an agent-key request) is threaded
      // through so an agent-initiated create is gated by the AGENT's role —
      // omitting it evaluates effectiveUserId as the human owner instead
      // (checkPermissionOrPropose: effectiveUserId = agentUserId || userId),
      // silently auto-approving what should route to propose. Mirrors the
      // established pattern in /agent-skills/import (agent-skills.ts:656).
      const agentUserId = c.get("agentUserId") as string | undefined;
      // `kind` is NOT defaulted here: the router derives it from code presence
      // (hasCode ? "code" : "instruction"). Defaulting it to "code" forked that
      // derivation and stored prose as an executable. An explicit caller-sent
      // `kind` is still honoured (back-compat).
      const result = await caller.create({
        name: body.name,
        ...(body.kind ? { kind: body.kind } : {}),
        scope: body.scope ?? "pod",
        agentTypes: body.agentTypes,
        description: body.description,
        slug,
        body: bodyText,
        code: codeText,
        parameters: body.parameters,
        category: body.category,
        executionMode: body.executionMode ?? "sync",
        ...(body.box ? { metadata: { box: body.box } } : {}),
        timeoutSeconds: body.timeoutSeconds ?? 30,
        workspaceId: workspaceId ?? undefined,
        agentUserId,
        // The declared tool scope rides the create itself: checked visible
        // to the author, carried on a proposal (and re-checked as the
        // approver), written on the direct path — never a second, ungoverned
        // `setRequiredTools` call after the fact (review of #199, M4).
        ...(body.requires && body.requires.length > 0
          ? { requiredToolIds: body.requires }
          : {}),
      });

      return c.json(
        {
          id: result.id,
          status: result.status,
          proposalId:
            "proposalId" in result ? (result.proposalId ?? null) : null,
          requires:
            result.status === "created" ? (body.requires ?? []) : undefined,
        },
        200
      );
    } catch (err) {
      logger.error({ err }, "skills create failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── GET /skills ─────────────────────────────────────────────────────────
  // NOTE: `/skills/system` (the static doc route in rest/skills.ts) is a
  // DIFFERENT path — no collision. Bare `/skills` is its own match.
  app.get("/skills", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const workspaceId = c.req.query("workspaceId");
    const kind = c.req.query("kind") as "instruction" | "code" | undefined;
    const scope = c.req.query("scope") as
      "pod" | "user" | "workspace" | undefined;
    const status = c.req.query("status") as
      "active" | "inactive" | "error" | "all" | undefined;
    const limitRaw = c.req.query("limit");
    const limit = limitRaw ? Math.min(parseInt(limitRaw, 10) || 50, 100) : 50;

    try {
      const acting = await resolveActingContext(c, { workspaceId });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[],
        workspaceId ?? null
      );
      const caller = skillsRouter.createCaller(ctx as never);
      const result = await caller.list({
        workspaceId,
        kind,
        scope,
        status,
        limit,
      });
      return c.json({ skills: result.skills }, 200);
    } catch (err) {
      logger.error({ err }, "skills list failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── GET /skills/:ref/versions ───────────────────────────────────────────
  // C1: the immutable versions of one skill or rule (`skill_versions`), newest
  // first. `:ref` is the skill's id or its slug (a slug may hold `/`: the
  // client encodes it `%2F`, one segment). Lean by default: ids, revision, hash,
  // who and why. `detail=full` adds the snapshot; `revision=N` reads one. One
  // read for the page, no per-row query. Same lens as every skill read.
  app.get("/skills/:ref/versions", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const ref = c.req.param("ref");
    const workspaceId = c.req.query("workspaceId");
    if (
      workspaceId !== undefined &&
      !z.string().uuid().safeParse(workspaceId).success
    ) {
      return c.json({ error: "workspaceId query param must be a UUID" }, 400);
    }
    const revisionRaw = c.req.query("revision");
    const revision =
      revisionRaw === undefined ? undefined : Number(revisionRaw);
    if (
      revision !== undefined &&
      (!Number.isInteger(revision) || revision < 1)
    ) {
      return c.json({ error: "revision must be a positive integer" }, 400);
    }
    const full = c.req.query("detail") === "full";
    const limitRaw = Number(c.req.query("limit") ?? 50);
    const limit = Math.min(
      Number.isInteger(limitRaw) && limitRaw > 0 ? limitRaw : 50,
      200
    );
    try {
      const isUuid = z.string().uuid().safeParse(ref).success;
      const [skill] = await db
        .select({ id: skills.id, slug: skills.slug, revision: skills.revision })
        .from(skills)
        .where(
          and(
            isUuid ? eq(skills.id, ref) : eq(skills.slug, ref),
            visibleSkillsWhere(c.get("userId"), workspaceId || undefined)
          )
        )
        .limit(1);
      if (!skill) return c.json({ error: "Skill not found" }, 404);
      const rows = await db
        .select(
          full
            ? {
                id: skillVersions.id,
                revision: skillVersions.revision,
                contentHash: skillVersions.contentHash,
                createdAt: skillVersions.createdAt,
                authorId: skillVersions.authorId,
                actorAgentId: skillVersions.actorAgentId,
                sessionId: skillVersions.sessionId,
                proposalId: skillVersions.proposalId,
                reason: skillVersions.reason,
                name: skillVersions.name,
                description: skillVersions.description,
                body: skillVersions.body,
                code: skillVersions.code,
                category: skillVersions.category,
                scope: skillVersions.scope,
                status: skillVersions.status,
                approved: skillVersions.approved,
                metadata: skillVersions.metadata,
              }
            : {
                id: skillVersions.id,
                revision: skillVersions.revision,
                contentHash: skillVersions.contentHash,
                createdAt: skillVersions.createdAt,
                authorId: skillVersions.authorId,
                actorAgentId: skillVersions.actorAgentId,
                sessionId: skillVersions.sessionId,
                proposalId: skillVersions.proposalId,
                reason: skillVersions.reason,
              }
        )
        .from(skillVersions)
        .where(
          and(
            eq(skillVersions.skillId, skill.id),
            revision === undefined
              ? undefined
              : eq(skillVersions.revision, revision)
          )
        )
        .orderBy(desc(skillVersions.revision))
        .limit(limit);
      return c.json(
        {
          skillId: skill.id,
          slug: skill.slug,
          currentRevision: skill.revision,
          versions: rows.map(({ id, ...rest }) => ({ versionId: id, ...rest })),
        },
        200
      );
    } catch (err) {
      logger.error({ err }, "skill versions read failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /skills/:id/approve ───────────────────────────────────────────────
  // Thin door over the governed skillsRouter.setApproved (owner / pod-admin gate
  // + audit run inside the tRPC handler). Different method+path from /skills/:id
  // and never collides with the static /skills/system doc route.
  app.post("/skills/:id/approve", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    // SECURITY — approval is the human step: an agent caller (agent key or
    // the IS internal key) never reaches the approve, before the body is read.
    const blocked = rejectAgentApprover(c, "skill");
    if (blocked) return blocked;

    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const idCheck = z.string().uuid().safeParse(id);
    if (!idCheck.success) {
      return c.json({ error: "id must be a UUID" }, 400);
    }

    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const parsed = ApproveSkillRequestSchema.safeParse(jsonRead.body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const approved = parsed.data.approved;

    try {
      // The key's grant bounds the act (T13: an app acting as the person never
      // holds a review verb): turning a verb on or off is the `skill.approve`
      // gate verb in the skill's own space. A pod-wide skill has none, so only
      // a grant pinned to no space reaches it. No grant = a signed-in person.
      const [target] = await db
        .select({ workspaceId: skills.workspaceId })
        .from(skills)
        .where(eq(skills.id, id))
        .limit(1);
      const denial = await grantWriteDenial({
        subjectType: "skill",
        action: "approve",
        workspaceId: target?.workspaceId ?? null,
      });
      if (denial) return c.json({ error: denial }, 403);

      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[]
      );
      const caller = skillsRouter.createCaller(ctx as never);
      // Reuse the governed setApproved — owner/pod-admin gate runs inside.
      await caller.setApproved({
        id,
        approved,
        ...(parsed.data.presence ? { presence: parsed.data.presence } : {}),
      });

      return c.json({ id, approved }, 200);
    } catch (err) {
      logger.error({ err, id }, "skills approve failed");
      // The typed refusal (PRESENCE_REQUIRED…) rides as `code`, as on
      // POST /proposals/:id/approve: the client asks for the proof and retries.
      return c.json(refusalBody(err), httpStatusForTrpcError(err));
    }
  });

  // ── POST /skills/:id/dry-run ───────────────────────────────────────────────
  // Headless door for the "preview a skill to any level" dry-run, through the
  // one skill door (`runSkill`, R2). We pass the SERVER-DERIVED acting userId
  // (never a body-supplied one) and forward parameters verbatim. Different
  // method+suffix from /skills/:id/approve (POST) and /skills/:id (DELETE) — no
  // route collision.
  app.post("/skills/:id/dry-run", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const idCheck = z.string().uuid().safeParse(id);
    if (!idCheck.success) {
      return c.json({ error: "id must be a UUID" }, 400);
    }

    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const parsed = DryRunSkillRequestSchema.safeParse(jsonRead.body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const parameters = parsed.data.parameters;

    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      // Tier-aware: builtin/declarative verbs run in-process (BUILTIN_VERBS /
      // executeProviderVerb) with no isolate sandbox. Mirror the run path's
      // kind-branch and synthesize the preview HERE instead. Only
      // code/instruction skills reach the skill door below.
      const [tierRow] = await db
        .select({
          kind: skills.kind,
          name: skills.name,
          providerSpec: skills.providerSpec,
        })
        .from(skills)
        .where(
          and(
            eq(skills.id, id),
            // The skill must be one the acting user can see: the IS read it as
            // them (`hub.getSkill`); the pod reads it here, so the lens is here.
            visibleSkillsWhere(acting.userId, undefined, {
              allSpaces: true,
              includeExpired: true,
            })
          )
        )
        .limit(1);

      if (!tierRow) {
        return c.json({ error: `Skill not found: ${id}` }, 404);
      }

      // TIER 0 builtin → governed in-process handler. No external write happens
      // in a dry-run; the tool-level gate runs only at real run time.
      if (tierRow.kind === "builtin") {
        return c.json(
          {
            result: {
              kind: "builtin",
              verb: tierRow.name,
              parameters: parameters ?? {},
              message: `Verb "${tierRow.name}" runs in-process and is governed at run time. A dry-run performs no external write.`,
            },
            dryRunEffects: [{ type: "builtin", verb: tierRow.name }],
          },
          200
        );
      }

      // TIER 1 declarative → preview the HTTP request the providerSpec WOULD
      // send (same interpolation as the run path, never dispatched).
      if (tierRow.kind === "declarative") {
        if (!tierRow.providerSpec) {
          return c.json(
            {
              error: `Declarative verb "${tierRow.name}" is missing its providerSpec.`,
            },
            422
          );
        }
        const { method, path, query, body } = buildProviderRequest(
          tierRow.providerSpec,
          parameters ?? {}
        );
        return c.json(
          {
            result: { request: { method, path, query, body } },
            dryRunEffects: [{ type: "http_request", method, path }],
          },
          200
        );
      }

      // The ONE skill door (R2), in preview: reads real, every write and send
      // recorded instead of performed. `result` stays the whole envelope (the
      // shape the IS dry-run answered), its effects beside it.
      let envelope: Awaited<ReturnType<typeof runSkill>>;
      try {
        envelope = await runSkill({
          skillId: id,
          userId: acting.userId,
          parameters: parameters ?? {},
          workspaceId: acting.workspaceId ?? null,
          dryRun: true,
        });
      } catch (err) {
        return c.json(
          {
            error: `Skill dry-run failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          },
          503
        );
      }
      const { dryRunEffects, ...result } = envelope;
      return c.json({ result, dryRunEffects: dryRunEffects ?? [] }, 200);
    } catch (err) {
      logger.error({ err, id }, "skills dry-run failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── DELETE /skills/:id ─────────────────────────────────────────────────────
  // Thin door over the existing governed skillsRouter.delete (permission/propose
  // + audit + db.delete all run inside the tRPC handler). No new logic here.
  app.delete(
    "/skills/:id",
    hubDoor({
      class: "governed",
      act: "record.delete",
      target: { on: "row", table: "skills", field: "id" },
    }),
    async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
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
            status: result.status,
            proposalId:
              "proposalId" in result ? (result.proposalId ?? null) : null,
          },
          200
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        logger.error({ err, id }, "skills delete failed");
        return c.json({ error: msg }, httpStatusForTrpcError(err));
      }
    }
  );
}
