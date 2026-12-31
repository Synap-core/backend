/**
 * Hub Protocol REST — agent users (list AI agent users in a workspace)
 */

import { z } from "@hono/zod-openapi";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import { db, eq, and, inArray, notAnAppAgent } from "@synap/database";
import {
  syncAutoApproveRules,
  applyAgentPosture,
  readAgentGovernance,
} from "@synap/database/agent-governance";
import { findUnsafeAutoApproveEntries } from "@synap/governance-policy";
import {
  AGENT_POSTURE_NAMES,
  isAgentPostureName,
} from "@synap/governance-policy/postures";
import { createNamedAgent } from "../../../services/agent-identity-service.js";
import { appAgentGovernanceDenial } from "../../../services/app-agent-floor.js";
import { isAgentCaller } from "../../../services/library/agent-door.js";
import {
  loadAgentPresence,
  NEVER_SEEN,
} from "../../../services/agent-presence.js";
import { liveAgentConnections } from "../../../services/agent-connect.js";
import { readEffectiveWriteMode } from "../../../services/machine-roster.js";
import { isPodAdmin } from "../../../utils/workspace-role.js";
import { loadAgentDispatchSummaries } from "../../../services/agent-dispatch/agent-binding.js";
import {
  readAgentAssignment,
  setAgentAssignment,
} from "../../../services/agent-dispatch/agent-assignment.js";
import { checkLinkEndpointVisible } from "./link-endpoint-visibility.js";
import { agentPrivacyFor } from "../../../services/agent-dispatch/agent-privacy.js";
import { TRPCError } from "@trpc/server";
import {
  AGENT_WRITE_MODE_CHOICES,
  agentPostureOfWriteMode,
} from "@synap-core/types/agents";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { gateHubTwin, refusalBody } from "./_presence.js";
import {
  AgentAssignmentQuerySchema,
  AgentAssignmentReadSchema,
  AgentAssignmentRefusalSchema,
  ListAgentUsersQuerySchema,
  SetAgentAssignmentBodySchema,
  SetAgentAssignmentResultSchema,
  WireAgentUserSchema,
} from "./_codecs/misc.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  getUserAccessibleWorkspaceIds,
  hasScope,
  logger,
  type HubHono,
  httpStatusForTrpcError,
  requireUuidParam,
  refuseStaleDeviceSession,
} from "./_shared.js";

export function registerAgentUsersRoutes(app: HubHono): void {
  /**
   * POST /agent-users
   * Create a named agent user and issue a Hub Protocol API key for it.
   * Idempotent by (agentType + caller): same agent type reuses the existing user.
   * Returns { agentUserId, email, apiKey } — key is shown ONCE.
   */
  app.post("/agent-users", async (c) => {
    const stale = refuseStaleDeviceSession(c);
    if (stale) return stale;
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    // An AGENT key may not mint keys for agent identities: `ctx.userId` is its
    // linked human, so createNamedAgent would hand it a fresh key AS any of the
    // human's other agents (inheriting their rules, trust and cap). Same rule as
    // /setup/service. The human's session or personal token can.
    if (c.get("agentUserId")) {
      return c.json(
        {
          error:
            "An agent key cannot create agent users. Use the human's session or personal access token.",
        },
        403
      );
    }
    // It mints a key: a person's key is bounded by its grant too.
    const denial = await grantWriteDenial({
      subjectType: "apiKey",
      action: "create",
    });
    if (denial) return c.json({ error: denial }, 403);

    const callerId = c.get("userId") as string;

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const parsed = z
      .object({
        name: z.string().min(1).max(120),
        agentType: z.string().min(1).max(60).default("cli-agent"),
      })
      .safeParse(body);

    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", details: parsed.error.issues },
        400
      );
    }

    // It mints an agent key: the sensitive act `agentUsers.create`, with the
    // proof bound to this call.
    const pass = await gateHubTwin(c, {
      action: "agentUsers.create",
      input: { ...(body as Record<string, unknown>) },
      door: "POST /agent-users",
    });
    if (pass instanceof Response) return pass;

    try {
      const result = await createNamedAgent({
        name: parsed.data.name,
        agentType: parsed.data.agentType,
        createdByUserId: callerId,
        presence: pass,
      });
      return c.json(result, 201);
    } catch (err) {
      logger.error({ err }, "POST /agent-users failed");
      return c.json(refusalBody(err), httpStatusForTrpcError(err));
    }
  });

  // ── OpenAPI metadata ─────────────────────────────────────────────────────
  registerOpenApi(app, {
    method: "get",
    path: "/agent-users",
    tags: ["Agents"],
    summary: "List AI agent users",
    description:
      "Returns users with userType='agent' that are members of the requested workspace (or any accessible workspace).",
    request: {
      query: ListAgentUsersQuerySchema,
    },
    responses: {
      200: {
        description: "Agent users",
        schema: z.array(WireAgentUserSchema),
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * GET /agent-users?workspaceId=...
   * List AI agent users in a workspace (so the hub can discover available agents).
   */
  app.get("/agent-users", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const workspaceId = c.req.query("workspaceId");
    const parentUserId = c.req.query("parentUserId");
    // mine=1 → agents created by the effective human (pod SSOT roster for CLI).
    // With agent keys, userId is remapped to the human; agentUserId is the actor.
    const mine =
      c.req.query("mine") === "1" ||
      c.req.query("mine") === "true" ||
      c.req.query("createdBy") === "me";
    const userId = c.get("userId") as string;

    // Security gate: a caller can only filter by parentUserId === self.
    // This lets an orchestrator discover its own personalities
    // without exposing other agents' parent-child relationships.
    if (parentUserId && parentUserId !== userId) {
      return c.json(
        { error: "parentUserId must match the authenticated user" },
        403
      );
    }

    try {
      const { users, workspaceMembers } =
        await import("@synap/database/schema");

      // Parent-filter mode: skip the workspace-membership join (an orchestrator
      // and its personalities don't necessarily share workspace membership).
      // Authorization is enforced earlier (parentUserId === callerId), so
      // only the caller's own personalities are ever visible — the bypass is
      // intentional, not a footgun.
      //
      // Response shape is reduced to id/name/agentType only — we deliberately
      // do NOT return the full agentMetadata blob (it can carry sensitive
      // fields like `parentAgentId`, `capabilities`, audit hints). The
      // agentType is the only identity slug callers actually need.
      if (parentUserId) {
        const childAgents = await db
          .select({
            id: users.id,
            name: users.name,
            agentMetadata: users.agentMetadata,
          })
          .from(users)
          .where(
            and(
              eq(users.userType, "agent"),
              eq(users.parentAgentId, parentUserId)
            )
          );
        return c.json(
          childAgents.map((row) => {
            const meta = (row.agentMetadata ?? {}) as { agentType?: string };
            return {
              id: row.id,
              name: row.name,
              agentType: meta.agentType ?? null,
            };
          })
        );
      }

      // Roster mode (CLI `synap agents list --pod`): agents created by me —
      // one principal per (creator, agentType). No workspace membership join
      // required; surface agents are pod-wide resources.
      if (mine) {
        const mineAgents = await db
          .select({
            id: users.id,
            name: users.name,
            agentType: users.agentType,
            agentTemplate: users.agentTemplate,
            createdByUserId: users.createdByUserId,
            createdVia: users.createdVia,
            createdAt: users.createdAt,
            agentMetadata: users.agentMetadata,
          })
          .from(users)
          .where(
            and(
              eq(users.userType, "agent"),
              eq(users.createdByUserId, userId),
              // An app's own agent is listed as its app, never as an agent.
              notAnAppAgent(users.id)
            )
          );
        // Connected / last seen (V1 G3) — the CLI roster and `init` read it.
        const presence = await loadAgentPresence(mineAgents.map((r) => r.id));
        // reach + binding (THE reach rule / THE binding reader, batched).
        const dispatch = await loadAgentDispatchSummaries(
          mineAgents.map((r) => r.id)
        );
        // One agent, several computers: each live connection with the
        // computer it runs on ("Claude Code on devbox") and when it was last
        // used — what `synap agents list` prints per computer.
        const connections = new Map(
          await Promise.all(
            mineAgents.map(
              async (r) => [r.id, await liveAgentConnections(r.id)] as const
            )
          )
        );
        return c.json(
          mineAgents.map((row) => {
            const meta = (row.agentMetadata ?? {}) as {
              agentType?: string;
              focusWorkspaceId?: string;
            };
            return {
              id: row.id,
              name: row.name,
              agentType: row.agentType ?? meta.agentType ?? null,
              agentTemplate: row.agentTemplate ?? null,
              createdByUserId: row.createdByUserId,
              createdVia: row.createdVia ?? null,
              createdAt: row.createdAt,
              focusWorkspaceId: meta.focusWorkspaceId ?? null,
              ...(presence.get(row.id) ?? NEVER_SEEN),
              reach: dispatch.get(row.id)?.reach ?? "pull",
              binding: dispatch.get(row.id)?.binding ?? null,
              connections: connections.get(row.id) ?? [],
            };
          })
        );
      }

      // A supplied workspaceId may only NARROW within the caller's memberships,
      // never widen to a foreign workspace.
      const memberWsIds = await getUserAccessibleWorkspaceIds(userId);
      if (workspaceId && !memberWsIds.includes(workspaceId)) return c.json([]);
      const accessibleWsIds = workspaceId ? [workspaceId] : memberWsIds;
      if (accessibleWsIds.length === 0) return c.json([]);
      const results = await db
        .select({
          id: users.id,
          name: users.name,
          agentMetadata: users.agentMetadata,
          role: workspaceMembers.role,
          createdByUserId: users.createdByUserId,
        })
        .from(users)
        // An agent is never a member: it is where its person is.
        .innerJoin(
          workspaceMembers,
          and(
            eq(workspaceMembers.userId, users.createdByUserId),
            inArray(workspaceMembers.workspaceId, accessibleWsIds)
          )
        )
        .where(and(eq(users.userType, "agent"), notAnAppAgent(users.id)));
      // One row per agent, though its person sits in several of these spaces.
      const seen = new Set<string>();
      const agents = results.filter((r) => !seen.has(r.id) && !!seen.add(r.id));
      const dispatch = await loadAgentDispatchSummaries(
        agents.map((r) => r.id)
      );
      const project = await agentPrivacyFor(userId, agents);
      return c.json(
        agents.map(({ createdByUserId: _owner, ...r }) =>
          project(r.id, {
            ...r,
            reach: dispatch.get(r.id)?.reach ?? "pull",
            binding: dispatch.get(r.id)?.binding ?? null,
          })
        )
      );
    } catch (err) {
      logger.error({ err }, "listAgentUsers failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  registerOpenApi(app, {
    method: "get",
    path: "/agent-users/assignments",
    tags: ["Agents"],
    summary: "Read which agent you assigned to a target",
    description:
      "The agent YOU assigned to a playbook, kind (profile), project or space: the one that takes that target's work when a run names nobody. One per person per target. `assignment: null` when you assigned none. A scoped key needs `agent.read`.",
    request: { query: AgentAssignmentQuerySchema },
    responses: {
      200: {
        description: "Your assignment",
        schema: AgentAssignmentReadSchema,
      },
      400: { description: "Invalid query", schema: ErrorSchema },
      403: { description: "Forbidden", schema: AgentAssignmentRefusalSchema },
      404: {
        description: "Target not found",
        schema: AgentAssignmentRefusalSchema,
      },
    },
  });

  /**
   * GET /agent-users/assignments?targetType=&targetId=
   *
   * The read half of PUT /agent-users/:agentUserId/assignment: the caller's
   * own row (`metadata.ownerId` = the caller, 0329) on a target the caller can
   * see. A scoped key reaches it with `agent.read` (fence: a PERSON door, the
   * person's own staffing, which no space holds). A failed read is an error,
   * never `null`.
   */
  app.get("/agent-users/assignments", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const parsed = AgentAssignmentQuerySchema.safeParse({
      targetType: c.req.query("targetType"),
      targetId: c.req.query("targetId"),
    });
    if (!parsed.success) {
      return c.json(
        { error: "Invalid query", details: parsed.error.issues },
        400
      );
    }
    const userId = c.get("userId") as string;
    const target = {
      type: parsed.data.targetType,
      id: parsed.data.targetId,
    };
    try {
      const refusal = await checkLinkEndpointVisible(
        target.type,
        target.id,
        userId,
        null
      );
      if (refusal) {
        return c.json(
          {
            error: refusal.error,
            code: "TARGET_NOT_FOUND",
            reasonCode: "TARGET_NOT_FOUND",
          },
          refusal.status
        );
      }
      const assignment = await readAgentAssignment({ ownerId: userId, target });
      return c.json({ assignment });
    } catch (err) {
      logger.error({ err, target }, "GET /agent-users/assignments failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  registerOpenApi(app, {
    method: "put",
    path: "/agent-users/{agentUserId}/assignment",
    tags: ["Agents"],
    summary: "Assign an agent to a target, or remove it",
    description:
      "Says which of your agents takes a playbook's, kind's, project's or space's work when a run names nobody (`participant --assigned_to--> target`). One agent per person per target: assigning replaces yours. A PERSON's act only: an agent key (an app's own agent included) is refused `PERSON_ONLY`. The agent's owner or a pod admin. A scoped key (an app signed in as you) needs `agent.update` in the target's space and must read the target there (`playbook.read` for a playbook, `project.read` for a project; else TARGET_NOT_FOUND).",
    request: {
      params: z.object({ agentUserId: z.string().uuid() }),
      body: SetAgentAssignmentBodySchema,
    },
    responses: {
      200: {
        description: "Assigned or removed",
        schema: SetAgentAssignmentResultSchema,
      },
      400: { description: "Invalid body", schema: ErrorSchema },
      403: {
        description:
          "PERSON_ONLY (agent key), NOT_OWNER, GRANT_DENIED (no agent.update there), or a space you cannot see (TARGET_NOT_FOUND)",
        schema: AgentAssignmentRefusalSchema,
      },
      404: {
        description: "NOT_FOUND (no such agent) or TARGET_NOT_FOUND",
        schema: AgentAssignmentRefusalSchema,
      },
      409: { description: "Assigned at the same time", schema: ErrorSchema },
    },
  });

  /**
   * PUT /agent-users/:agentUserId/assignment
   *
   * The Hub door of `agentUsers.setAssignment` (tRPC): the same service
   * (`setAgentAssignment`) and the same gate. A person's act only: an agent
   * credential (an agent key, an app's own agent key, the IS internal key)
   * could staff itself onto anyone's work, so it is refused before anything
   * is read. A person's own key — directly, or an app signed in as them
   * (`app_person`, a person principal) — is bounded by its grant:
   * `agent.update` in the target's space (an app's write permissions are
   * always pinned to spaces), checked once the agent and the target are known
   * and before anything is written. The target must be one the key reads
   * (the visibility floor ANDs its grant: `playbook.read` for a playbook).
   */
  app.put("/agent-users/:agentUserId/assignment", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    if (
      isAgentCaller({
        agentUserId: c.get("agentUserId") as string | undefined,
        keyType: c.get("keyType") as string | undefined,
      })
    ) {
      return c.json(
        {
          error:
            "Only a person can assign an agent — an agent key cannot. Choose it in the Synap app or in an app you signed in to.",
          code: "PERSON_ONLY",
          reasonCode: "PERSON_ONLY",
        },
        403
      );
    }
    const agentUserId = requireUuidParam(c, "agentUserId");
    if (agentUserId instanceof Response) return agentUserId;
    if (!agentUserId) return c.json({ error: "agentUserId is required" }, 400);
    const parsed = SetAgentAssignmentBodySchema.safeParse(
      await c.req.json().catch(() => null)
    );
    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", details: parsed.error.issues },
        400
      );
    }
    try {
      const result = await setAgentAssignment({
        callerId: c.get("userId") as string,
        agentUserId,
        target: parsed.data.target,
        assigned: parsed.data.assigned,
        authorize: async ({ workspaceId, projectId }) => {
          const denial = await grantWriteDenial({
            subjectType: "agent",
            action: "update",
            workspaceId,
            projectId,
            // The target project, found by `setAgentAssignment`: a stored
            // place, not a lens (`grant-write-check.ts`).
            ...(projectId ? { storedProjectIds: [projectId] } : {}),
          });
          if (denial) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: denial,
              cause: { reasonCode: "GRANT_DENIED" },
            });
          }
        },
      });
      return c.json({
        assigned: result.assigned,
        agentUserId: result.agentUserId,
        target: result.target,
        // One agent per person per target, so at most one was replaced.
        replaced: result.replaced[0] ?? null,
      });
    } catch (err) {
      const reasonCode = (
        (err as { cause?: { reasonCode?: unknown } })?.cause as
          { reasonCode?: unknown } | undefined
      )?.reasonCode;
      if (typeof reasonCode !== "string") {
        logger.error(
          { err, agentUserId },
          "PUT /agent-users/:agentUserId/assignment failed"
        );
      }
      return c.json(
        {
          error: err instanceof Error ? err.message : "Unknown error",
          // `code` is what the SDK maps into its typed failure; `reasonCode`
          // is the pod's refusal field. Same value.
          ...(typeof reasonCode === "string"
            ? { code: reasonCode, reasonCode }
            : {}),
        },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /agent-users/:agentUserId/governance
   *
   * The read half of the PATCH below — `{ posture, writesRequireProposal,
   * rules, configured }` (`readAgentGovernance`), plus `effective` (the mode
   * its writes follow once its computer is counted, `readEffectiveWriteMode`)
   * and `writeModeChoices`:
   * the ONE list a client offers (`AGENT_WRITE_MODE_CHOICES`), each with the
   * `posture` to PATCH (null = follow the pod default). `synap init` reads it
   * before it writes, so re-running init never overwrites a posture someone
   * chose.
   * Same authz as the PATCH: the agent's creator or a pod admin.
   */
  app.get("/agent-users/:agentUserId/governance", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const agentUserId = requireUuidParam(c, "agentUserId");
    if (agentUserId instanceof Response) return agentUserId;
    if (!agentUserId) return c.json({ error: "agentUserId is required" }, 400);
    try {
      const { users } = await import("@synap/database/schema");
      const [agentUser] = await db
        .select({ createdByUserId: users.createdByUserId })
        .from(users)
        .where(and(eq(users.id, agentUserId), eq(users.userType, "agent")))
        .limit(1);
      if (!agentUser) return c.json({ error: "Agent not found" }, 404);
      const callerId = c.get("userId") as string;
      if (
        agentUser.createdByUserId !== callerId &&
        !(await isPodAdmin(callerId))
      ) {
        return c.json(
          {
            error:
              "Only the agent's creator or a pod admin can read agent governance",
          },
          403
        );
      }
      const state = await readAgentGovernance({ db, agentUserId });
      if (!state) return c.json({ error: "Agent not found" }, 404);
      // How its writes REALLY land once its computer is counted (the host
      // step), and which side set it — the same read as `agentUsers.governance`.
      const effective = await readEffectiveWriteMode(agentUserId);
      // The choices a client offers before it PATCHes `{ posture }`, from the
      // pod (`AGENT_WRITE_MODE_CHOICES`): an older CLI shows what this pod
      // knows, and never keeps a list of its own.
      return c.json({
        agentUserId,
        ...state,
        effective,
        writeModeChoices: AGENT_WRITE_MODE_CHOICES.map((choice) => ({
          ...choice,
          posture: agentPostureOfWriteMode(choice.mode),
        })),
      });
    } catch (err) {
      logger.error(
        { err, agentUserId },
        "GET /agent-users/:agentUserId/governance failed"
      );
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * PATCH /agent-users/:agentUserId/governance
   *
   * Set per-agent governance — EITHER a named `posture` (resolved server-side,
   * `@synap/governance-policy/postures`, so no client re-states an action
   * list) OR the legacy `autoApproveFor` + `writesRequireProposal` pair. Not
   * both. Authz: agent's creator (`users.createdByUserId ===` effective
   * userId) OR pod admin (`isPodAdmin`). Anyone else → 403.
   *
   * A PERSON's act only (audit 2026-10-28 F2): an agent credential (an agent
   * key, or the IS internal key) is refused before anything is read or
   * written, whatever the body. "Tightening" was not a safe exception:
   * `posture: null`, another posture, or `autoApproveFor: []` each REVOKE the
   * stored `propose` rows, so an ask-first agent could switch itself (or a
   * sibling of the same person) back to the pod default and write unreviewed.
   */
  app.patch("/agent-users/:agentUserId/governance", async (c) => {
    const stale = refuseStaleDeviceSession(c);
    if (stale) return stale;
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    if (
      isAgentCaller({
        agentUserId: c.get("agentUserId") as string | undefined,
        keyType: c.get("keyType") as string | undefined,
      })
    ) {
      logger.warn(
        {
          agentUserId: c.get("agentUserId"),
          keyType: c.get("keyType"),
          target: c.req.param("agentUserId"),
        },
        "agent credential attempted to set agent governance — blocked (a person's act)"
      );
      return c.json(
        {
          error:
            "How an agent's writes are reviewed is the person's choice. Change it in the Synap app (agent settings) or with a personal access token, not with an agent credential.",
        },
        403
      );
    }
    const agentUserId = requireUuidParam(c, "agentUserId");
    if (agentUserId instanceof Response) return agentUserId;
    if (!agentUserId) return c.json({ error: "agentUserId is required" }, 400);

    const body = (await c.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    // CONTRACT PHASE (Governance Convergence): `autoApproveFor` is now OPTIONAL.
    // When present it is validated + mirrored into `governance_rules` (REPLACE
    // semantics); when absent the PATCH updates only `writesRequireProposal` and
    // leaves the mirrored rules untouched. It is NO LONGER persisted into the
    // `agent_metadata` JSONB — `governance_rules` is the one decision store.
    const hasAutoApproveFor = body?.autoApproveFor !== undefined;
    const posture = body?.posture;
    // `posture: null` = "follow the pod default" (clears this agent's override).
    if (posture !== undefined) {
      if (posture !== null && !isAgentPostureName(posture)) {
        return c.json(
          {
            error: `posture must be one of: ${AGENT_POSTURE_NAMES.join(", ")}, or null (follow the pod default)`,
          },
          400
        );
      }
      if (hasAutoApproveFor || body?.writesRequireProposal !== undefined) {
        return c.json(
          {
            error:
              "Send either a posture or autoApproveFor/writesRequireProposal, not both",
          },
          400
        );
      }
    }
    if (
      hasAutoApproveFor &&
      (!Array.isArray(body!.autoApproveFor) ||
        !(body!.autoApproveFor as unknown[]).every(
          (entry) => typeof entry === "string"
        ))
    ) {
      return c.json(
        { error: "autoApproveFor must be a string[] when provided" },
        400
      );
    }

    // Reject entries that could silently auto-approve a destructive action
    // (delete/archive/purge) — the DESTRUCTIVE_ACTIONS hard floor in
    // decideAgentPolicy() catches this at read time too, but rejecting here
    // keeps the mirrored rules themselves honest and gives the caller a clear
    // error instead of a silently-neutered grant.
    if (hasAutoApproveFor) {
      const unsafe = findUnsafeAutoApproveEntries(
        body!.autoApproveFor as string[]
      );
      if (unsafe.length > 0) {
        return c.json(
          {
            error:
              "autoApproveFor entries may not auto-approve destructive actions " +
              "(delete/archive/purge). Rejected entries: " +
              unsafe.join(", "),
          },
          400
        );
      }
    }

    try {
      const { users } = await import("@synap/database/schema");
      const [agentUser] = await db
        .select({
          id: users.id,
          agentMetadata: users.agentMetadata,
          createdByUserId: users.createdByUserId,
        })
        .from(users)
        .where(and(eq(users.id, agentUserId), eq(users.userType, "agent")))
        .limit(1);

      if (!agentUser) {
        return c.json({ error: "Agent not found" }, 404);
      }

      // An app's agent is governed by the app's owner: a scoped key (an app
      // sign-in included) cannot change how its writes land (PB4). Agent
      // credentials were already refused above.
      const appDenial = await appAgentGovernanceDenial(agentUserId, {
        agentUserId: c.get("agentUserId") as string | undefined,
        keyType: c.get("keyType") as string | undefined,
      });
      if (appDenial) return c.json({ error: appDenial }, 403);

      // Effective user (a person: agent credentials were refused above).
      // Creator or pod admin only.
      const callerId = c.get("userId") as string;

      // Governance is the rule store: every key is bounded by its grant.
      const denial = await grantWriteDenial({
        subjectType: "rule",
        action: "update",
      });
      if (denial) return c.json({ error: denial }, 403);

      const isCreator = agentUser.createdByUserId === callerId;
      if (!isCreator && !(await isPodAdmin(callerId))) {
        return c.json(
          {
            error:
              "Only the agent's creator or a pod admin can set agent governance",
          },
          403
        );
      }

      // How an agent's writes land is a sensitive act (`agentUsers.setPosture`):
      // the proof is bound to this call, whichever form the body takes.
      const pass = await gateHubTwin(c, {
        action: "agentUsers.setPosture",
        input: { ...(body ?? {}), agentUserId },
        door: "PATCH /agent-users/:agentUserId/governance",
      });
      if (pass instanceof Response) return pass;

      if (
        posture === null ||
        (posture !== undefined && isAgentPostureName(posture))
      ) {
        const applied = await applyAgentPosture({
          db,
          agentUserId,
          posture,
          createdBy: callerId,
        });
        return c.json({ ok: true, agentUserId, ...applied });
      }

      const existingMeta = (agentUser.agentMetadata ?? {}) as Record<
        string,
        unknown
      >;
      // CONTRACT PHASE: do NOT persist `autoApproveFor` into `agent_metadata`.
      // Actively strip any stale sub-key while preserving every OTHER field
      // (capabilities, agentType, focusWorkspaceId, …). `writesRequireProposal`
      // is still a stored dial. The auto-approve boundary lives ONLY in
      // `governance_rules` (mirrored below).
      const persistedMeta: Record<string, unknown> = { ...existingMeta };
      delete persistedMeta.autoApproveFor;
      // A hand-set list is no longer the named posture it may have replaced.
      if (hasAutoApproveFor) delete persistedMeta.governancePosture;
      const writesRequireProposal =
        (body?.writesRequireProposal as boolean | undefined) ?? false;
      persistedMeta.writesRequireProposal = writesRequireProposal;

      await db
        .update(users)
        .set({ agentMetadata: persistedMeta as never })
        .where(eq(users.id, agentUserId));

      // ONE-STORE (Phase B write surface, contract phase): mirror this agent's
      // caller-supplied autoApproveFor list into governance_rules (agent-scoped,
      // pod-wide) — the resolver's read side (rung 2.8) is the enforcement path.
      // REPLACE semantics: an empty array clears the mirrored rules. Only runs
      // when the caller actually sent a list; a `writesRequireProposal`-only
      // PATCH leaves the mirrored rules untouched.
      if (hasAutoApproveFor) {
        await syncAutoApproveRules({
          db,
          principalKind: "agent",
          agentUserId,
          scopeKind: "pod",
          actions: body!.autoApproveFor as string[],
          createdBy: callerId ?? agentUserId,
        });
      }

      // Only echo `autoApproveFor` when the caller actually supplied it — a
      // `writesRequireProposal`-only PATCH leaves the mirrored governance_rules
      // untouched, so returning `[]` here would misrepresent the grant list as
      // cleared. Omit the field instead of fabricating an empty list.
      return c.json({
        ok: true,
        agentUserId,
        ...(hasAutoApproveFor
          ? { autoApproveFor: body!.autoApproveFor as string[] }
          : {}),
        writesRequireProposal,
      });
    } catch (err) {
      logger.error(
        { err, agentUserId },
        "PATCH /agent-users/:agentUserId/governance failed"
      );
      return c.json(refusalBody(err), httpStatusForTrpcError(err));
    }
  });
}
