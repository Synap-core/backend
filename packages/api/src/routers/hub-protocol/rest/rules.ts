/**
 * Hub Protocol REST — rules (the Rule Loop's API-key-native door)
 *
 * WHY THIS FILE EXISTS. The rule doors on the skills tRPC router
 * (`skills.createRule` / `listRules` / `getRule`) are `protectedProcedure` —
 * session-cookie shaped. An API-key-authenticated CLI or agent caller trips the
 * identity remap on that path and gets a bare 403, which is exactly the caller
 * the Rule Loop exists for. These routes are the `scopedProcedure`-equivalent
 * siblings: same underlying logic, Bearer-scope gated, no remap.
 *
 * NO LOGIC IS DUPLICATED HERE:
 *   - classify  → calls `classifyRuleIntent` (services/knowledge), the ONE
 *                 classifier. Pure, synchronous, zero I/O, zero writes.
 *   - create    → calls `createRuleGoverned` (services/rules/create), the ONE
 *                 governed create door — the same function `skills.createRule`
 *                 calls, so an agent-authored write still PROPOSES.
 *   - update    → calls `updateRuleGoverned` (services/rules/update), the ONE
 *                 governed edit door `skills.updateRule` calls, with the body
 *                 declared ONCE in `services/rules/update-input.ts` (pinned by
 *                 identity in `update-input.parity.test.ts`).
 *   - list      → reuses `visibleSkillsWhere` (the canonical skill visibility
 *                 predicate) + `readRuleView`. A rule IS a `skills` row
 *                 (`kind:"instruction"`, `category:"rule"`), so it can never be
 *                 more visible than a skill.
 *
 * Routes (STATIC BEFORE DYNAMIC — Hono is first-match):
 *   POST /rules/classify   — classify a natural-language rule. READ-ONLY.
 *   POST /rules/parse      — typed text → a rule sentence (picks + validation).
 *                            NEVER saves; `skills.parseRule`'s twin, same
 *                            service (`services/rules/parse-text.ts`).
 *   POST /rules            — create a rule (governed).
 *   GET  /rules            — list rules under the caller's visibility floor.
 *   PATCH /rules/:id       — edit a rule (governed; an agent's edit PROPOSES).
 *
 * `/rules/:id` is registered LAST, after `/rules/classify` and `/rules/parse`:
 * Hono is first-match, and a dynamic segment declared first captures
 * "classify" as an id — this repo has shipped that bug. `rules.test.ts` pins
 * the ordering for the static routes.
 */

import { z } from "@hono/zod-openapi";
import { and, db, desc, eq, skills } from "@synap/database";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  confineWorkspaceOrForbidden,
  hasScope,
  httpStatusForTrpcError,
  logger,
  resolveActingContext,
  resolveActorId,
  type HubHono,
} from "./_shared.js";
import { classifyRuleIntent } from "../../../services/knowledge/classify-intent.js";
import { createRuleGoverned } from "../../../services/rules/create.js";
import { updateRuleGoverned } from "../../../services/rules/update.js";
import {
  ruleEditFieldsSchema,
  ruleEditToGovernedInput,
} from "../../../services/rules/update-input.js";
import {
  askIsParseRule,
  loadParseRuleVocabulary,
  parseRuleText,
} from "../../../services/rules/parse-text.js";
import { AccessContext } from "../../../access/context.js";
import { checkHubRateLimit } from "../../../utils/hub-protocol-rate-limit.js";
import { ruleSentenceSchema } from "../../../services/rules/sentence-schema.js";
import { RULE_CATEGORY, readRuleView } from "../../../services/rules/index.js";
import { RULE_STRENGTHS } from "@synap-core/types/skill-rule";
import { visibleSkillsWhere } from "../../../services/skills/visibility.js";
import { listPendingRuleProposals } from "../../../services/proposals/pending-rules.js";

// ── Wire schemas ───────────────────────────────────────────────────────────

const ClassifyRuleBodySchema = z.object({
  text: z.string().min(1),
  /**
   * Optional grounding the classifier already accepts: what the pod actually
   * has. Both arms contribute SUPPORTING weight only — neither can raise a
   * shape on its own.
   */
  context: z
    .object({
      capabilities: z.array(z.string()).optional(),
      profiles: z.array(z.string()).optional(),
    })
    .optional(),
});

const ParseRuleBodySchema = z.object({
  text: z.string().trim().min(1).max(2000),
  /** The lens the rule is authored under — narrows the menus. */
  workspaceId: z.string().uuid().optional(),
});

const ShapeMatchSchema = z.object({
  shape: z.string(),
  confidence: z.number(),
  cues: z.array(z.string()),
});

const ClassifyRuleResponseSchema = z.object({
  shapes: z.array(ShapeMatchSchema),
  primary: z.string(),
  oneShot: z.boolean(),
  needsClarification: z
    .object({ reason: z.string(), question: z.string() })
    .optional(),
});

const CreateRuleBodySchema = z.object({
  intent: z.string().min(1),
  scope: z.object({
    kind: z.enum(["pod", "workspace", "user"]),
    workspaceId: z.string().uuid().optional(),
    /** Cross-cutting project lens — composes with the workspace lens. */
    projectId: z.string().uuid().optional(),
  }),
  /** ISO-8601 instant after which the rule stops applying. */
  expiresAt: z.string().datetime({ offset: true }).optional(),
  factSkillId: z.string().uuid().optional(),
  automationIds: z.array(z.string().uuid()).default([]),
  /**
   * The rule's structured WHEN/WHERE/THEN. Present ⇒ the door compiles it into
   * an automation or refuses with 403 naming the failing clause. Same schema
   * object the tRPC door uses — bound to the shared `RuleSentenceValue` at
   * compile time, so this REST surface can never accept a shape the compiler
   * cannot read.
   */
  sentence: ruleSentenceSchema.optional(),
  /** `guidance` (default) or `must`: how hard the rule is meant. Words only. */
  strength: z.enum(RULE_STRENGTHS).optional(),
  /** Acting AGENT identity when the key carries one (verified, never trusted raw). */
  agentUserId: z.string().uuid().optional(),
  /** Honored only for service keys — see `resolveActingContext`. */
  userId: z.string().uuid().optional(),
});

const CreateRuleResponseSchema = z.union([
  z.object({ status: z.literal("created"), ruleId: z.string() }),
  z.object({ status: z.literal("proposed"), proposalId: z.string() }),
  z.object({ status: z.literal("denied"), reason: z.string() }),
]);

/**
 * The edit body: `skills.updateRule`'s fields BY IDENTITY (the rule id rides
 * the path), plus the attribution pair `POST /rules` carries. FULL SHAPE, not a
 * patch — `updateRuleGoverned` rebuilds the rule from what is sent (see its
 * header), so `intent` and `scope` are the stored values after the edit, while
 * an absent `expiresAt` / `sentence` keeps the stored one and `null` clears it.
 */
export const UpdateRuleBodySchema = ruleEditFieldsSchema.extend({
  /** Acting AGENT identity when the key carries one (verified, never trusted raw). */
  agentUserId: z.string().uuid().optional(),
  /** Honored only for service keys — see `resolveActingContext`. */
  userId: z.string().uuid().optional(),
});

const UpdateRuleResponseSchema = z.union([
  z.object({
    status: z.literal("updated"),
    ruleId: z.string(),
    automationIds: z.array(z.string()),
    draft: z.boolean(),
    scopeNote: z.string().optional(),
  }),
  z.object({
    status: z.literal("proposed"),
    proposalId: z.string(),
    scopeNote: z.string().optional(),
    /** Present when an approved version stays in use meanwhile. */
    note: z.string().optional(),
  }),
]);

const ListRulesQuerySchema = z.object({
  workspaceId: z.string().uuid().optional(),
  limit: z.coerce.number().min(1).max(100).optional(),
  offset: z.coerce.number().min(0).optional(),
  /**
   * Also return rules that exist only as a PENDING proposal (no `skills` row
   * yet). Default FALSE — a caller reading this list to decide what is IN
   * EFFECT must keep getting only materialized rules. Accepts "1"/"true".
   */
  includeProposed: z
    .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
    .transform((v) => v === true || v === "true" || v === "1")
    .optional(),
});

const WireRuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  approved: z.boolean().nullable(),
  workspaceId: z.string().nullable(),
  createdAt: z.string(),
  rule: z.record(z.string(), z.unknown()),
  /**
   * `"active"` = a real `skills` row. `"proposed"` = awaiting review, returned
   * only under `includeProposed`, and carrying the `proposalId` to review it.
   * Present on EVERY row so no consumer can mistake one for the other.
   */
  status: z.enum(["active", "proposed"]),
  proposalId: z.string().optional(),
  /**
   * `"loop"` = written by the rule loop (`rule` is its stored blob).
   * `"prose"` = a guideline skill marked `category: "rule"`: `rule.intent` is
   * its body, and it has no automation. Absent on a proposed row.
   */
  form: z.enum(["loop", "prose"]).optional(),
  /**
   * `"guidance"` (the default: the agent reads it and weighs it) or `"must"`
   * (a hard line for the agent). Words only: the pod enforces neither; an
   * exception (`governanceRules.create`) is what holds an act. Absent on a
   * proposed row.
   */
  strength: z.enum(RULE_STRENGTHS).optional(),
});

// ── Register ───────────────────────────────────────────────────────────────

export function registerRulesRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "post",
    path: "/rules/classify",
    tags: ["Rules"],
    summary: "Classify a natural-language rule",
    description:
      "Routes a STATEMENT to the shapes it implies (fact · behaviour · structure · schedule · notification · extraction · unknown), each with a confidence and the literal cues that fired. Also reports `oneShot` (the text reads as a one-off request, not a standing rule) and `needsClarification` when the routing is undecidable. READ-ONLY: no writes, no side effects, no I/O.",
    request: { body: ClassifyRuleBodySchema },
    responses: {
      200: { description: "Intent route", schema: ClassifyRuleResponseSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/rules/parse",
    tags: ["Rules"],
    summary: "Parse typed text into a rule sentence",
    description:
      "Turns a typed rule into a structured WHEN / ONLY IF / THEN sentence built from the caller's own trigger, action and kind menus. The shared deterministic matcher runs first; the intelligence service is asked only for the halves it left open, and may only pick from those menus. The sentence is validated with the rule compiler (`validation`). Open slots come back in `unresolved`. NEVER saves — create with `POST /rules`. An unreachable assistant returns the matcher's reading with `aiUnavailable: true`.",
    request: { body: ParseRuleBodySchema },
    responses: {
      200: {
        description: "Parsed sentence",
        schema: z.object({}).passthrough(),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      429: { description: "Rate limited", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/rules",
    tags: ["Rules"],
    summary: "Create a rule (governed)",
    description:
      'Governed create. A `{status:"proposed", proposalId}` body is a SUCCESS (HTTP 200) — the write is queued for the owner\'s review, exactly as an agent-authored write should be. `{status:"denied"}` is a 403.',
    request: { body: CreateRuleBodySchema },
    responses: {
      200: {
        description: "Created or proposed",
        schema: CreateRuleResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden / denied", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/rules",
    tags: ["Rules"],
    summary: "List rules",
    description:
      'Rules visible to the caller, newest first. Floored by the canonical `visibleSkillsWhere` predicate. Every row carries `status`: `"active"` for a materialized rule. With `includeProposed=true` the list ALSO contains rules that exist only as a pending proposal — `status:"proposed"` + the `proposalId` to review them (`synap open proposal <id>`) — floored by `proposals.list`\'s own `userVisibleWhere` predicate plus the rule scope tiers. Default OFF, so a caller reading "what is in effect" is unaffected.',
    request: { query: ListRulesQuerySchema },
    responses: {
      200: {
        description: "Rules",
        schema: z.object({ rules: z.array(WireRuleSchema) }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "patch",
    path: "/rules/{id}",
    tags: ["Rules"],
    summary: "Edit a rule (governed)",
    description:
      'Governed full-shape edit — the same door `skills.updateRule` calls. Send the rule as it should be stored: `intent` and `scope` are required and REPLACE the stored ones; `expiresAt` / `sentence` are three-state (a value sets, `null` clears, absent keeps the stored one); `draft: false` (the default) activates a draft by recompiling it. A `{status:"proposed", proposalId}` body is a SUCCESS (HTTP 200) — an agent\'s edit is queued for review and the approved version stays in use until a person approves it. A rule the caller cannot see is a 404. `{status:"denied"}` (with `failure.clause` when the compiler refused) is a 403.',
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: UpdateRuleBodySchema,
    },
    responses: {
      200: {
        description: "Updated or proposed",
        schema: UpdateRuleResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden / denied", schema: ErrorSchema },
      404: { description: "Rule not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * POST /rules/classify
   *
   * MUST stay declared before any `/rules/:id`-shaped route (there is none
   * today). Read scope: this is a pure function over the request body — it
   * reads no rows and writes none.
   */
  app.post("/rules/classify", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Missing scope: hub-protocol.read required" },
        403
      );
    }
    const raw = await c.req.json().catch(() => null);
    if (!raw) return c.json({ error: "Invalid JSON in request body" }, 400);

    const parsed = ClassifyRuleBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }

    const route = classifyRuleIntent(
      parsed.data.text,
      parsed.data.context ?? {}
    );
    return c.json(route);
  });

  /**
   * POST /rules/parse
   *
   * Typed text → a structured rule sentence, for a composer or an agent to
   * show BEFORE anything is saved. Same service as `skills.parseRule`: the
   * shared matcher first, the IS only for the halves it left open, validated
   * with `compileRuleSentence`. READ-ONLY — creation stays `POST /rules`.
   * An unreachable IS is `aiUnavailable: true`, never an empty parse.
   */
  app.post("/rules/parse", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Missing scope: hub-protocol.read required" },
        403
      );
    }
    const raw = await c.req.json().catch(() => null);
    if (!raw) return c.json({ error: "Invalid JSON in request body" }, 400);
    const parsed = ParseRuleBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    const confined = confineWorkspaceOrForbidden(
      c,
      parsed.data.workspaceId ?? null
    );
    if (!confined.ok) return c.json({ error: confined.error }, 403);

    const acting = await resolveActingContext(c, {
      ...(confined.workspaceId ? { workspaceId: confined.workspaceId } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);

    try {
      checkHubRateLimit(c.get("apiKeyId") as string | undefined, "rules.parse");
      const vocabulary = await loadParseRuleVocabulary({
        access: AccessContext.agent({ userId: acting.userId }),
        userId: acting.userId,
        workspaceId: acting.workspaceId ?? null,
      });
      return c.json(
        await parseRuleText(parsed.data.text, vocabulary, askIsParseRule)
      );
    } catch (err) {
      logger.error({ err }, "rules.parse failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /rules
   *
   * Governance is NOT re-implemented here: the acting identity is resolved from
   * the VERIFIED auth context (never a raw body `userId`), the `agentUserId` is
   * proven to be a real agent the caller may act as, and both are handed to
   * `createRuleGoverned` — the same door `skills.createRule` calls. A
   * `"proposed"` verdict is returned with HTTP 200 because it IS a success.
   */
  app.post("/rules", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const raw = await c.req.json().catch(() => null);
    if (!raw) return c.json({ error: "Invalid JSON in request body" }, 400);

    const parsed = CreateRuleBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    const body = parsed.data;

    // Service-key workspace confinement: pin/clamp BEFORE the workspace reaches
    // resolveActingContext or createRuleGoverned.
    const confined = confineWorkspaceOrForbidden(
      c,
      body.scope.workspaceId ?? null
    );
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const clampedWorkspaceId = confined.workspaceId ?? undefined;

    // SECURITY — acting identity comes from the verified auth context, never
    // `body.userId` directly (governed-agent-write → ungoverned-operator-write
    // IDOR). Mirrors POST /automations/create.
    const acting = await resolveActingContext(c, {
      ...(body.userId ? { userId: body.userId } : {}),
      ...(clampedWorkspaceId ? { workspaceId: clampedWorkspaceId } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);

    // ATTRIBUTION: the agent identity the key carries wins unless the caller
    // explicitly names one — and either way it is verified by resolveActorId
    // (real agent user + an active act-as grant to the acting caller) before it
    // can influence the gate.
    const ctxAgentUserId = c.get("agentUserId") as string | undefined;
    const resolvedAgentUserId = body.agentUserId ?? ctxAgentUserId;
    const actorResolution = await resolveActorId(
      resolvedAgentUserId,
      acting.userId
    );
    if ("error" in actorResolution)
      return c.json({ error: actorResolution.error }, 400);

    try {
      const result = await createRuleGoverned({
        userId: acting.userId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        workspaceId: acting.workspaceId,
        intent: body.intent,
        scope: {
          kind: body.scope.kind,
          ...(clampedWorkspaceId ? { workspaceId: clampedWorkspaceId } : {}),
          ...(body.scope.projectId ? { projectId: body.scope.projectId } : {}),
        },
        ...(body.expiresAt ? { expiresAt: body.expiresAt } : {}),
        ...(body.factSkillId ? { factSkillId: body.factSkillId } : {}),
        automationIds: body.automationIds,
        ...(body.sentence ? { sentence: body.sentence } : {}),
        ...(body.strength ? { strength: body.strength } : {}),
        auditSource: "hub.rules.create",
      });

      // A "denied" verdict is the ONLY non-2xx outcome. "proposed" is a
      // success: the write is queued for review, not rejected.
      if (result.status === "denied") return c.json(result, 403);
      return c.json(result);
    } catch (err) {
      logger.error({ err }, "rules.create failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /rules?workspaceId=&limit=&offset=
   *
   * Same predicate + same metadata reader as `skills.listRules`; the identity
   * is the auth middleware's resolved floor, never a query param.
   */
  app.get("/rules", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Missing scope: hub-protocol.read required" },
        403
      );
    }
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthenticated" }, 403);

    const parsed = ListRulesQuerySchema.safeParse({
      ...(c.req.query("workspaceId")
        ? { workspaceId: c.req.query("workspaceId") }
        : {}),
      ...(c.req.query("limit") ? { limit: c.req.query("limit") } : {}),
      ...(c.req.query("offset") ? { offset: c.req.query("offset") } : {}),
      ...(c.req.query("includeProposed")
        ? { includeProposed: c.req.query("includeProposed") }
        : {}),
    });
    if (!parsed.success) {
      return c.json(
        { error: "Invalid query", details: parsed.error.flatten() },
        400
      );
    }

    try {
      const rows = await db.query.skills.findMany({
        where: and(
          eq(skills.category, RULE_CATEGORY),
          // OWNER-FACING: `synap rule list` / the rules inventory. The header
          // above has always claimed an expired rule stays visible so the owner
          // can renew or delete it; until the waiver existed that claim was
          // false, because `visibleSkillsWhere` ANDed the expiry predicate in
          // and this file never had to type its name.
          visibleSkillsWhere(userId, parsed.data.workspaceId, {
            includeExpired: true,
          })
        ),
        orderBy: [desc(skills.createdAt)],
        limit: parsed.data.limit ?? 50,
        offset: parsed.data.offset ?? 0,
      });
      const materialized = rows.flatMap((row: typeof skills.$inferSelect) => {
        // A PROSE rule (category 'rule', no `metadata.rule`) is listed too
        // (decision D1), as `skills.listRules` lists it.
        const view = readRuleView(row);
        const rule = view?.rule;
        return view && rule
          ? [
              {
                id: row.id,
                name: row.name,
                approved: row.approved,
                workspaceId: row.workspaceId,
                createdAt: row.createdAt,
                rule,
                form: view.form,
                strength: view.strength,
                // Same literal, same lie, third door — see the note in
                // `skills.listRules`. A draft rule compiles nothing and has no
                // automation, so reporting it as active tells the CLI and every
                // Hub consumer the opposite of the truth.
                status: rule.draft ? ("draft" as const) : ("active" as const),
              },
            ]
          : [];
      });
      if (!parsed.data.includeProposed) return c.json({ rules: materialized });

      // Rules that exist only as a pending proposal — floored by the same
      // predicate `proposals.list` uses, then by `visibleSkillsWhere`'s scope
      // tiers mirrored onto the payload. Proposed FIRST: they await a decision.
      const proposed = await listPendingRuleProposals({
        userId,
        ...(parsed.data.workspaceId
          ? { workspaceId: parsed.data.workspaceId }
          : {}),
        limit: parsed.data.limit ?? 50,
      });
      return c.json({ rules: [...proposed, ...materialized] });
    } catch (err) {
      logger.error({ err }, "rules.list failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * PATCH /rules/:id
   *
   * DECLARED LAST — after every static `/rules/*` route (Hono is first-match).
   *
   * The same identity steps as `POST /rules`, in the same order and through the
   * same helpers: write scope, workspace confinement, the acting context from
   * the VERIFIED auth (with membership of the named workspace), the agent
   * verified by `resolveActorId` — so an edit can never land a rule anywhere a
   * create from this caller could not. Then `updateRuleGoverned`, which floors
   * the read on `visibleSkillsWhere` before anything else and files an agent's
   * edit as a `rule/update` proposal the `rule/update` executor replays.
   *
   * The visibility lens is the edit's own workspace (or none, for a pod/user
   * scope) — this door has no ambient lens the way a session does. So a MOVE out
   * of a workspace (to pod, or to another workspace) reads as not found here;
   * `skills.updateRule` with a workspace lens is the door for that.
   */
  app.patch("/rules/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const ruleId = z.string().uuid().safeParse(c.req.param("id"));
    if (!ruleId.success) {
      return c.json({ error: "Invalid rule id: expected a uuid" }, 400);
    }
    const raw = await c.req.json().catch(() => null);
    if (!raw) return c.json({ error: "Invalid JSON in request body" }, 400);

    const parsed = UpdateRuleBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    const body = parsed.data;

    const confined = confineWorkspaceOrForbidden(
      c,
      body.scope.workspaceId ?? null
    );
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const clampedWorkspaceId = confined.workspaceId ?? undefined;

    const acting = await resolveActingContext(c, {
      ...(body.userId ? { userId: body.userId } : {}),
      ...(clampedWorkspaceId ? { workspaceId: clampedWorkspaceId } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);

    const ctxAgentUserId = c.get("agentUserId") as string | undefined;
    const resolvedAgentUserId = body.agentUserId ?? ctxAgentUserId;
    const actorResolution = await resolveActorId(
      resolvedAgentUserId,
      acting.userId
    );
    if ("error" in actorResolution)
      return c.json({ error: actorResolution.error }, 400);

    try {
      const result = await updateRuleGoverned({
        userId: acting.userId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        ruleId: ruleId.data,
        workspaceId: acting.workspaceId,
        ...ruleEditToGovernedInput(body),
        // The CLAMPED workspace, never the raw body's — same as `POST /rules`.
        scope: {
          kind: body.scope.kind,
          ...(clampedWorkspaceId ? { workspaceId: clampedWorkspaceId } : {}),
          ...(body.scope.projectId ? { projectId: body.scope.projectId } : {}),
        },
        auditSource: "hub.rules.update",
      });

      if (result.status === "not_found") {
        return c.json({ error: "Rule not found" }, 404);
      }
      if (result.status === "denied") return c.json(result, 403);
      return c.json(result);
    } catch (err) {
      logger.error({ err }, "rules.update failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });
}
