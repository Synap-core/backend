/**
 * Agent Users Router - AI Agent User Management
 *
 * AI agents are first-class users with workspace memberships and role-based permissions.
 * Workspace owners/admins can create, list, update, and remove agent users.
 */

import { presenceInput } from "../utils/presence-input.js";
import { z } from "zod";
import {
  router,
  protectedProcedure,
  podAdminProcedure,
  assertPodAdmin,
  credentialProcedure,
} from "../trpc.js";
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  and,
  inArray,
  isNull,
  drizzleSql,
  ne,
  or,
  notAnAppAgent,
  pauseAutomationsOfAgents,
} from "@synap/database";
import { revokeApiKeys } from "@synap/database/api-key-revocation";
import { assertAccountNotAbove, isPodAdmin } from "../utils/workspace-role.js";
import { userVisibleWhere } from "../utils/user-visible-where.js";
import { ScopeFilterShape, resolveScope } from "../utils/scope-filter.js";
import type { Lens } from "../access/context.js";
import {
  users,
  workspaceMembers,
  apiKeys,
  workspaces,
} from "@synap/database/schema";
import type { WorkspaceSettings } from "@synap/database/schema";
import { verifyPermission } from "@synap/database";
import { randomUUID } from "crypto";
import { auditLog } from "../utils/audit-log.js";
import { checkPermissionOrPropose } from "../utils/permission-check.js";
import type { AgentMetadata } from "@synap/database/schema";
import {
  agentsOperatedBy,
  withAgentPresence,
} from "../services/agent-presence.js";
import { agentPrivacyFor } from "../services/agent-dispatch/agent-privacy.js";
import { toPodAdminOrigin } from "../utils/pod-admin-origin.js";
import {
  applyAgentPosture,
  readAgentGovernance,
} from "@synap/database/agent-governance";
import { readReversibleDefault } from "@synap/database";
import { assertCanManageRule } from "./governance-rules.js";
import {
  AGENT_DUTY_LABEL_MAX,
  AGENT_DUTY_SENTENCE_MAX,
  AGENT_DUTY_SKILLS_MAX,
  AGENT_WRITE_MODE_LINE,
  AGENT_DIRECTION_BY_ORIGIN,
  AGENT_ORIGINS,
  MACHINE_AGENT_TYPE,
  isAgentRoleSlug,
  resolveAgentDirection,
  resolveAgentWriteMode,
  type AgentDirection,
} from "@synap-core/types/agents";
import { AccessContext, scopedDb } from "../access/index.js";
import { assertAgentCapabilities } from "../services/agent-capabilities-check.js";
import {
  AGENT_PUSH_DAILY_LIMIT_MAX,
  normalizeAgentPushDailyLimit,
} from "@synap-core/types/push";
import { reapplyAgentKeyGrants } from "../services/agent-identity-service.js";
import { appAgentGovernanceDenial } from "../services/app-agent-floor.js";
import {
  loadMachineNames,
  readEffectiveWriteMode,
} from "../services/machine-roster.js";
import {
  canDecidePendingConnection,
  pendingAgentConnectProposals,
} from "../services/agent-connect.js";
import { links, tools } from "@synap/database/schema";
import {
  agentAddsOf,
  closeOpenAgentAdds,
} from "../services/host-jobs/host-jobs.js";
import { assertKeyMayWrite } from "../utils/assert-key-may-write.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";
import { setAgentJob } from "../services/agent-job.js";
import {
  addAgentDuty,
  listAgentDuties,
  resolveAgentDutyForTrpc,
} from "../services/agent-duties.js";
import {
  agentMoveTargets,
  moveAgentToComputer,
  type AgentMoveRefusalCode,
} from "../services/agent-move.js";
import { isAgentCaller } from "../services/library/agent-door.js";
import { AGENT_POSTURE_NAMES } from "@synap/governance-policy/postures";
import {
  commitLinkWrite,
  insertLinks,
  mergeLinkWrites,
  releaseLinks,
} from "../services/links/links-service.js";
import { redispatchAfterAgentBound } from "../services/agent-dispatch/redispatch-on-choice.js";
import {
  loadAgentAssignments,
  setAgentAssignment,
  setAgentPaused,
  setAgentPushDailyLimit,
} from "../services/agent-dispatch/agent-assignment.js";
import { setOrchestrator } from "../services/agent-dispatch/orchestrator.js";
import { ASSIGNMENT_TARGETS } from "../services/agent-dispatch/route.js";
import { createLogger } from "@synap-core/core";

const bindingLogger = createLogger({ module: "agent-users/set-binding" });
import {
  AgentBindingError,
  loadAgentDispatchSummaries,
  parseAgentBindingTool,
} from "../services/agent-dispatch/agent-binding.js";

/** A refused move (`moveAgentToComputer`), as tRPC says it. */
const AGENT_MOVE_TRPC_CODE: Record<
  AgentMoveRefusalCode,
  "NOT_FOUND" | "BAD_REQUEST" | "FORBIDDEN" | "CONFLICT"
> = {
  NOT_FOUND: "NOT_FOUND",
  WRONG_TYPE: "BAD_REQUEST",
  ALREADY_ON_A_COMPUTER: "CONFLICT",
  NOT_ALLOWED: "FORBIDDEN",
  SYNAP_ACCOUNT_AGENT: "BAD_REQUEST",
  TAKEN: "CONFLICT",
};

/** The origins of the pod's own agents (`direction: "house"`). */
const POD_AGENT_ORIGINS = AGENT_ORIGINS.filter(
  (o) => AGENT_DIRECTION_BY_ORIGIN[o] === "house"
);

/**
 * Floor-first agent-user fetch backing `list`.
 *
 * An agent is never a space member: it is where its person is
 * (`users.created_by_user_id`, `membershipHolderIds`). Floor = (every agent
 * whose person is a member of a workspace the caller can see —
 * `userVisibleWhere` is the security boundary) UNION (pod-wide agents — those
 * whose person holds no membership anywhere, or that nobody owns, which
 * surface in every lens state). The workspace lens only NARROWS the tied
 * half; pod-wide agents are ALWAYS included, except when the lens is `null`
 * (= pod-wide only). The lens can never widen past the floor.
 */
/**
 * The caller's agent roster — the ONE visibility floor for "which agents can
 * this person reach" (`agentUsers.list`, and `captures.giveToAgent`'s pick).
 *
 * `includeComputers: false` leaves out computers (agent users of type
 * `machine`): a surface with its own Computers page lists them there. The
 * default keeps them, because the desktop resolves a computer's page through
 * this roster (`object-nav` sends `machine` to the agent holder page).
 *
 * `ids` narrows the floor to those users (a reader that needs a few agents'
 * rows, `readAgentWakes`): the same floor, fewer rows, never a wider one.
 *
 * Agents of nobody, or of a person in no space, are read by a pod admin only,
 * except the pod's own (which every surface names) and the caller's.
 *
 * The rows are whole: a door that serves them projects them
 * (`agentPrivacyFor`).
 *
 * `mine` narrows it to the agents the caller made (`created_by_user_id`): a
 * co-member's and an ownerless agent are never read.
 */
export async function queryAgentUsers(
  ctx: { userId: string },
  workspaceLens: Lens,
  opts: {
    includeComputers?: boolean;
    ids?: readonly string[];
    mine?: boolean;
  } = {}
) {
  const notAComputer =
    opts.includeComputers === false
      ? [drizzleSql`${users.agentType} IS DISTINCT FROM ${MACHINE_AGENT_TYPE}`]
      : [];
  const onlyIds = opts.ids ? [inArray(users.id, [...opts.ids])] : [];
  const onlyMine = opts.mine ? [eq(users.createdByUserId, ctx.userId)] : [];
  // Agents tied by their person's memberships. `userVisibleWhere`
  // is the structural floor (only workspaces the caller can see); the lens
  // narrows within it. `null` lens = no tied rows (pod-wide only).
  const tiedConditions = [
    eq(users.userType, "agent"),
    // An app's own agent is shown only as its app (Connected), never here.
    notAnAppAgent(users.id),
    userVisibleWhere(workspaceMembers.workspaceId, ctx.userId),
    ...notAComputer,
    ...onlyIds,
    ...onlyMine,
  ];

  let includeTied = true;
  if (workspaceLens === null) {
    includeTied = false;
  } else if (Array.isArray(workspaceLens)) {
    // Empty array = no narrow (the floor) — never silently match zero rows.
    if (workspaceLens.length > 0) {
      tiedConditions.push(inArray(workspaceMembers.workspaceId, workspaceLens));
    }
  } else if (typeof workspaceLens === "string") {
    tiedConditions.push(eq(workspaceMembers.workspaceId, workspaceLens));
  }

  const tied = includeTied
    ? await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          agentMetadata: users.agentMetadata,
          createdVia: users.createdVia,
          isPersonalAgent: users.isPersonalAgent,
          createdByUserId: users.createdByUserId,
          pausedAt: users.agentPausedAt,
          // The computer it runs on (`host_user_id`) — named in `list`.
          hostUserId: users.hostUserId,
          // 0395: the OS user on it and the agent's job (the Job door).
          hostSeat: users.hostSeat,
          agentRole: users.agentRole,
          role: workspaceMembers.role,
          joinedAt: workspaceMembers.joinedAt,
        })
        .from(users)
        .innerJoin(
          workspaceMembers,
          eq(workspaceMembers.userId, users.createdByUserId)
        )
        .where(and(...tiedConditions))
    : [];

  // Pod-wide agents — their person holds no workspace membership anywhere (or
  // nobody owns them). They appear in every workspace; their role/joinedAt
  // are null (no membership row). Only a pod admin reads them all.
  const orphansFor = (await isPodAdmin(ctx.userId))
    ? []
    : [
        or(
          eq(users.createdByUserId, ctx.userId),
          // It acts for the caller (a live key linked to them).
          inArray(
            users.id,
            db
              .select({ id: apiKeys.userId })
              .from(apiKeys)
              .where(
                and(
                  eq(apiKeys.keyType, "hub_inbound"),
                  eq(apiKeys.linkedUserId, ctx.userId),
                  isNull(apiKeys.revokedAt)
                )
              )
          ),
          and(
            inArray(users.createdVia, POD_AGENT_ORIGINS),
            drizzleSql`${users.isPersonalAgent} IS NOT TRUE`
          )
        )!,
      ];
  const podWideRows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      agentMetadata: users.agentMetadata,
      createdVia: users.createdVia,
      isPersonalAgent: users.isPersonalAgent,
      createdByUserId: users.createdByUserId,
      pausedAt: users.agentPausedAt,
      // The computer it runs on (`host_user_id`) — named in `list`.
      hostUserId: users.hostUserId,
      hostSeat: users.hostSeat,
      agentRole: users.agentRole,
    })
    .from(users)
    .where(
      and(
        eq(users.userType, "agent"),
        notAnAppAgent(users.id),
        drizzleSql`NOT EXISTS (SELECT 1 FROM ${workspaceMembers} WHERE ${workspaceMembers.userId} = ${users.createdByUserId})`,
        ...notAComputer,
        ...onlyIds,
        ...onlyMine,
        ...orphansFor
      )
    );

  const podWide = podWideRows.map((r) => ({
    ...r,
    role: null as string | null,
    joinedAt: null as Date | null,
  }));

  // An agent whose person is a member of several visible workspaces joins once
  // per membership; the roster is one row per AGENT (the first one wins).
  const seen = new Set<string>();
  const unique = tied.filter((r) => !seen.has(r.id) && !!seen.add(r.id));
  return [...unique, ...podWide];
}

/**
 * Where an agent came from, from the ONE column that records it
 * (`users.created_via`, migration 0225 — backfilled for the pod's own agents by
 * 0285), plus `is_personal_agent` for twins.
 *
 * `builtIn` = the pod made it for itself (the twin, the capture and form agents
 * — `system` — or an Intelligence Service persona — `intelligence-service`)
 * AND it has never held a hub key. Origin alone is not enough: the IS registry
 * (`intelligence-registry.ts`) and surface-agent provisioning mint a
 * `hub_inbound` key for their agents, and an agent that holds (or held) a key
 * is one the key-based mark CAN describe — hiding it as "Built-in" would hide a
 * connected agent. Only a key-less pod agent is one a key-based mark would lie
 * about ("Waiting for first call" forever). `cli` / `ui` are agents a person
 * brought or made; a NULL `created_via` is never claimed as built-in unless it
 * is a twin.
 */
export function withAgentOrigin<
  T extends {
    createdVia: string | null;
    isPersonalAgent: boolean | null;
    activeKeys: number;
    pendingKeys: number;
    revokedKeys: number;
  },
>(
  row: T
): T & { origin: string | null; builtIn: boolean; direction: AgentDirection } {
  // `direction` is the ONE whose-agent rule (`resolveAgentDirection`): the
  // pod's own (`house` — twin, system agents, IS personas, keyed or not) vs one
  // a person brought (`external`). `podMade` below is the same partition, read
  // off it so the two can never disagree.
  const direction = resolveAgentDirection({
    origin: row.createdVia,
    isPersonalAgent: row.isPersonalAgent,
  });
  const podMade = direction === "house";
  const everKeyed = row.activeKeys + row.pendingKeys + row.revokedKeys > 0;
  return {
    ...row,
    origin: row.createdVia,
    builtIn: podMade && !everKeyed,
    direction,
  };
}

/**
 * What the VIEWER may do on one roster row, decided here so no surface offers
 * a verb the pod will refuse:
 *  - `viewerCanDisconnect` — the same gate `disconnect` applies (the agent's
 *    owner, or a pod admin);
 *  - `approveUrl` — the ONE approval door for its pending keys
 *    (`/approve-agents?keys=`, the page `synap init` opens), for that same
 *    viewer; `null` when nothing awaits approval.
 * `pendingKeyIds` stays server-side: the URL is the door.
 */
export function withViewerVerbs<
  T extends { createdByUserId: string | null; pendingKeyIds: string[] },
>(
  row: T,
  viewer: { userId: string; isPodAdmin: boolean; podAdminOrigin: string | null }
): Omit<T, "pendingKeyIds"> & {
  viewerCanDisconnect: boolean;
  approveUrl: string | null;
} {
  const { pendingKeyIds, ...rest } = row;
  const viewerCanDisconnect =
    viewer.isPodAdmin ||
    (!!row.createdByUserId && row.createdByUserId === viewer.userId);
  const approveUrl =
    viewerCanDisconnect && viewer.podAdminOrigin && pendingKeyIds.length > 0
      ? `${viewer.podAdminOrigin}/approve-agents?keys=${pendingKeyIds.map(encodeURIComponent).join(",")}`
      : null;
  return { ...rest, viewerCanDisconnect, approveUrl };
}

/**
 * Move an agent's ask-first posture to EXACTLY one scope (or none) — the
 * scoped "Its writes" door. Composes THE posture writer (`applyAgentPosture`),
 * never a second store.
 *
 * WHO: the procedure's own gate (`manage` on `input.workspaceId`) already
 * covers the pod scope, as it always has. Every SPACE this call writes or
 * clears is additionally checked with the Rules editor's gate
 * (`assertCanManageRule`: editor+ in that space AND owner of the agent, or a
 * pod admin) — the same authority that may author an agent rule there. All
 * checks run BEFORE any write.
 *
 * ORDER: the target is written first (tighten), then the other scopes are
 * cleared (loosen). A failure in between leaves the agent stricter than asked,
 * never looser.
 */
async function applyAskFirstScope(input: {
  callerId: string;
  agentUserId: string;
  target: null | { kind: "pod" } | { kind: "workspace"; workspaceId: string };
}): Promise<void> {
  const { callerId, agentUserId, target } = input;
  const state = await readAgentGovernance({ db, agentUserId });
  if (!state) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Agent user not found" });
  }
  const targetSpace = target?.kind === "workspace" ? target.workspaceId : null;
  // Only ask-first is moved: another preset (e.g. `create-with-undo`, set from
  // `synap init`) in another scope is a different choice and stays.
  const spacesToClear = state.spaces
    .filter((sp) => sp.posture === "ask-first")
    .map((sp) => sp.workspaceId)
    .filter((id) => id !== targetSpace);
  for (const workspaceId of [
    ...(targetSpace ? [targetSpace] : []),
    ...spacesToClear,
  ]) {
    await assertCanManageRule(callerId, {
      scopeKind: "workspace",
      workspaceId,
      principalKind: "agent",
      agentUserId,
    });
  }

  if (target) {
    await applyAgentPosture({
      db,
      agentUserId,
      posture: "ask-first",
      createdBy: callerId,
      scope: target,
    });
  }
  if (target?.kind !== "pod" && state.posture === "ask-first") {
    await applyAgentPosture({
      db,
      agentUserId,
      posture: null,
      createdBy: callerId,
      scope: { kind: "pod" },
    });
  }
  for (const workspaceId of spacesToClear) {
    await applyAgentPosture({
      db,
      agentUserId,
      posture: null,
      createdBy: callerId,
      scope: { kind: "workspace", workspaceId },
    });
  }
}

export const agentUsersRouter = router({
  /**
   * Create an AI agent user. It holds no space seat: it works through its
   * creator's membership.
   */
  create: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        // Required for a workspace agent (the space its creator manages it
        // from); omit for a pod-wide agent. Guarded in the handler.
        workspaceId: z.string().uuid().optional(),
        // Opt-in: mint a pod-wide agent-user. Pod-admin only. Mutually
        // exclusive with a twin.
        podWide: z.boolean().optional(),
        agentType: z.string().min(1).max(50).optional(),
        name: z.string().min(1).max(100),
        role: z.enum(["admin", "editor", "viewer"]).optional(),
        description: z.string().optional(),
        capabilities: z.array(z.string()).optional(),
        template: z.enum(["twin", "assistant", "custom"]).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const podWide = input.podWide === true;

      // ── Scope shape guards ────────────────────────────────────────────────
      if (podWide && input.workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "A pod-wide agent has no workspace — omit workspaceId (or omit podWide to create a workspace agent).",
        });
      }
      if (!podWide && !input.workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "workspaceId is required unless podWide is set.",
        });
      }
      if (podWide && input.template === "twin") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "A twin is workspace-scoped (it inherits your membership role) and cannot be pod-wide.",
        });
      }

      // ── Authorization ─────────────────────────────────────────────────────
      // Non-pod-wide branches are guaranteed a workspaceId by the guard above.
      if (podWide) {
        // Pod-wide agents are visible in every workspace — a pod-level action.
        await assertPodAdmin(ctx.userId);
      } else if (input.template === "twin") {
        // Any workspace member can request their own twin.
        // Admins: always allowed. Members: requires allowSelfServiceTwin governance setting.
        const memberPerm = await verifyPermission({
          db,
          userId: ctx.userId,
          workspace: { id: input.workspaceId! },
          requiredPermission: "read",
        });
        if (!memberPerm.allowed) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You must be a workspace member to create an agent.",
          });
        }

        const adminPerm = await verifyPermission({
          db,
          userId: ctx.userId,
          workspace: { id: input.workspaceId! },
          requiredPermission: "manage",
        });

        if (!adminPerm.allowed) {
          const [ws] = await db
            .select({ settings: workspaces.settings })
            .from(workspaces)
            .where(eq(workspaces.id, input.workspaceId!))
            .limit(1);
          const governance = (ws?.settings as WorkspaceSettings | undefined)
            ?.aiGovernance;
          if (!governance?.allowSelfServiceTwin) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message:
                "Self-service twin creation is disabled. Ask a workspace admin to enable it in workspace governance settings (aiGovernance.allowSelfServiceTwin).",
            });
          }
        }
      } else {
        // assistant / custom: only admins
        const perm = await verifyPermission({
          db,
          userId: ctx.userId,
          workspace: { id: input.workspaceId! },
          requiredPermission: "manage",
        });
        if (!perm.allowed) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              perm.reason ||
              "Only workspace owners and admins can manage agent users",
          });
        }
      }

      const agentId = randomUUID();
      const shortId = agentId.slice(0, 8);

      // Build metadata and role based on template
      let resolvedRole: "admin" | "editor" | "viewer" = input.role ?? "editor";
      const agentMetadata: AgentMetadata = {
        agentType: input.agentType ?? "custom",
        description: input.description,
        createdByUserId: ctx.userId,
        capabilities: input.capabilities,
      };

      if (input.template === "twin") {
        agentMetadata.agentTemplate = "twin";
        agentMetadata.agentType = input.agentType ?? "twin";
        agentMetadata.writesRequireProposal = false;
        agentMetadata.isPersonalAgent = false;

        // Inherit the creator's current role in this workspace
        const [creatorMembership] = await db
          .select({ role: workspaceMembers.role })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.userId, ctx.userId),
              eq(workspaceMembers.workspaceId, input.workspaceId!)
            )
          )
          .limit(1);

        if (creatorMembership) {
          resolvedRole = creatorMembership.role as
            "admin" | "editor" | "viewer";
        }
      } else if (input.template === "assistant") {
        agentMetadata.agentTemplate = "assistant";
        agentMetadata.agentType = input.agentType ?? "assistant";
        agentMetadata.writesRequireProposal = true;
        resolvedRole = "editor";
      } else if (input.template === "custom") {
        agentMetadata.agentTemplate = "custom";
        agentMetadata.agentType = input.agentType ?? "custom";
      }

      const resolvedAgentType = agentMetadata.agentType;
      const email = `agent-${resolvedAgentType}-${shortId}@synap.agent`;

      // Create user record
      await db.insert(users).values({
        id: agentId,
        email,
        name: input.name,
        emailVerified: true,
        userType: "agent",
        agentMetadata,
        // Dual-write: mirror agent-identity fields to real columns
        agentType: resolvedAgentType,
        agentTemplate: agentMetadata.agentTemplate ?? null,
        createdByUserId: ctx.userId,
        isPersonalAgent: false,
        // Provenance: this is the interactive/CLI create door. Default 'ui'; a
        // CLI caller may override once the CLI threads it (0225_users_created_via).
        createdVia: "ui",
        timezone: "UTC",
        locale: "en",
      });

      auditLog({
        subjectType: "agent_user",
        action: "create",
        phase: "completed",
        subjectId: agentId,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: {
          agentType: resolvedAgentType,
          name: input.name,
          // Pod-wide agents have no membership role.
          role: podWide ? null : resolvedRole,
          template: input.template,
        },
      });

      return {
        id: agentId,
        email,
        name: input.name,
        agentType: resolvedAgentType,
        // Pod-wide agents have no membership → no workspace role.
        role: podWide ? null : resolvedRole,
        template: input.template,
        podWide,
      };
    }),

  /**
   * THE one door for agent users (collapses the old list/listAll split).
   *
   * Floor = the caller's accessible agents (whose person is a member of any
   * workspace the caller can see, via `userVisibleWhere`) UNION pod-wide agents
   * (whose person holds no membership). The workspace lens then NARROWS the
   * tied half; pod-wide agents are always included:
   *   - no `workspaceId` (and no active-ws header) → ALL my agents + pod-wide
   *   - active-ws header / a `workspaceId` → that workspace's agents + pod-wide
   *   - `workspaceId: null` → pod-wide agents only
   *   - `workspaceId: [a, b]` → those workspaces' agents (union) + pod-wide
   * No project axis (agents aren't project-scoped). This replaces the old
   * upfront membership gate with `userVisibleWhere` as the structural floor —
   * a stale/forged workspace id can only narrow, never widen access.
   */
  list: protectedProcedure
    .input(
      z.object({
        workspaceId: ScopeFilterShape.workspaceId,
        /**
         * `false` leaves computers (agent users of type `machine`) out — for a
         * surface that lists them on their own page (the Pod Console). Omitted
         * keeps them: the desktop opens a computer through this roster.
         */
        includeComputers: z.boolean().optional(),
        /** Only the agents the caller made. */
        mine: z.boolean().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const { workspaceLens } = resolveScope(ctx, input);
      // + `lastSeenAt` / `host` / `activeKeys` / `pendingKeys` / `revokedKeys`
      // (V1 G3) — the connected signal Settings › Agents and the entry
      // surfaces read — then origin (needs the key counts) and viewer verbs.
      const rows = await withAgentPresence(
        await queryAgentUsers(ctx, workspaceLens, {
          includeComputers: input.includeComputers,
          mine: input.mine,
        })
      );
      // `hostComputer` — the computer the agent runs on (`host_user_id`),
      // named by the roster's own rule, so a surface can link to it. null =
      // not on a computer (or the computer row is gone).
      const hosts = await loadMachineNames(
        rows
          .map((r) => r.hostUserId)
          .filter((id): id is string => typeof id === "string")
      );
      const publicOrigin =
        process.env.PUBLIC_URL ||
        (ctx.req ? new URL(ctx.req.url).origin : null);
      const viewer = {
        userId: ctx.userId,
        isPodAdmin: await isPodAdmin(ctx.userId),
        podAdminOrigin: publicOrigin ? toPodAdminOrigin(publicOrigin) : null,
      };
      // `operatedByViewer`: this agent acts on the viewer's behalf (one of its
      // keys is linked to them), so it can see and pick up the viewer's work.
      // The ONE rule `captures.giveToAgent` enforces — a picker filters on it.
      const operated = await agentsOperatedBy(
        ctx.userId,
        rows.map((r) => r.id)
      );
      // `reach` ('pod' | 'dispatch' | 'pull') + `binding` — THE reach rule and
      // THE binding reader (`services/agent-dispatch`), batched. A broken
      // binding renders as a binding carrying `error`, never as "not bound".
      const dispatch = await loadAgentDispatchSummaries(rows.map((r) => r.id));
      // `pendingProposalId` — its open `agent/connect` request, the native
      // approval door (Relay's card); offered to the same viewer as approveUrl.
      const pendingConnect = await pendingAgentConnectProposals(
        rows.map((r) => r.id)
      );
      // `assignments` — what each agent takes by default (THE route's
      // assignment rung, W1b), as `{ type, id }` targets.
      const assignments = await loadAgentAssignments(rows.map((r) => r.id));
      // Another person's agent is served without its private fields.
      const project = await agentPrivacyFor(ctx.userId, rows);
      return rows.map((r) => {
        const verbs = withViewerVerbs(withAgentOrigin(r), viewer);
        return project(r.id, {
          ...verbs,
          pendingProposalId: verbs.viewerCanDisconnect
            ? (pendingConnect.get(r.id) ?? null)
            : null,
          operatedByViewer: operated.has(r.id),
          hostComputer: (r.hostUserId && hosts.get(r.hostUserId)) || null,
          reach: dispatch.get(r.id)?.reach ?? ("pull" as const),
          binding: dispatch.get(r.id)?.binding ?? null,
          assignments: assignments.get(r.id) ?? [],
          // The daily push limit the person set on this agent; null = none.
          pushDailyLimit: normalizeAgentPushDailyLimit(
            (r.agentMetadata as { pushDailyLimit?: unknown } | null)
              ?.pushDailyLimit
          ),
          // Absent (null) for a teammate's agent.
          email: r.email as string | null,
        });
      });
    }),

  /**
   * YOUR AGENTS AND COMPUTERS, with presence: the ONE read (computers plan v2,
   * `readAgentsForHandoff`) MCP `synap_list_agents` already answers with, now
   * on tRPC so the desktop and the phone read it instead of deriving presence
   * from this router's `list` (plan c727854c W5). Each agent: its computer,
   * reach, `live`, `nobodyRuns`, whether it can take the person's work; the
   * person's computers, with how many listed agents run on each. The hand-off
   * preview is from the calling agent when an agent key calls, else direct (a
   * person staffing their own work is never gated). A failed read throws.
   */
  roster: protectedProcedure
    .input(
      z
        .object({
          /** Only the agents the caller made. */
          mine: z.boolean().optional(),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      // Imported at call time: agents-for-handoff reads this router's
      // `queryAgentUsers`, so a static import would be a module cycle.
      const { readAgentsForHandoff } =
        await import("../services/agent-dispatch/agents-for-handoff.js");
      return readAgentsForHandoff(ctx.userId, {
        callerAgentUserId: ctx.agentUserId ?? null,
        mine: input?.mine,
      });
    }),

  /**
   * How this agent's writes land, from the decision inputs — its own
   * override (`readAgentGovernance`, the same reader as the Hub
   * `GET /agent-users/:id/governance`) and the pod default — never the raw
   * `writesRequireProposal` flag. `line` is the one sentence every surface shows.
   */
  governance: protectedProcedure
    .input(z.object({ agentUserId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      // An agent's posture is read by those it answers to: the agent itself,
      // its owner (the `disconnect` predicate), a person it acts for (a live
      // key linked to them), or a pod admin. Anyone else gets NOT_FOUND, so
      // the door never confirms an agent exists.
      const [agent] = await db
        .select({ id: users.id, createdByUserId: users.createdByUserId })
        .from(users)
        .where(
          and(eq(users.id, input.agentUserId), eq(users.userType, "agent"))
        )
        .limit(1);
      const mayRead =
        !!agent &&
        (ctx.agentUserId === agent.id ||
          ctx.userId === agent.id ||
          (!!agent.createdByUserId && agent.createdByUserId === ctx.userId) ||
          (await agentsOperatedBy(ctx.userId, [agent.id])).has(agent.id) ||
          (await isPodAdmin(ctx.userId)));
      if (!mayRead) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent user not found",
        });
      }
      const state = await readAgentGovernance({
        db,
        agentUserId: input.agentUserId,
      });
      if (!state) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent user not found",
        });
      }
      const podDefault = await readReversibleDefault(db);
      const writeMode = resolveAgentWriteMode({
        posture: state.posture,
        podDefaultEnabled: podDefault.enabled,
        writesRequireProposal: state.writesRequireProposal,
      });
      // Per-space overrides, limited to spaces the caller can see (a space id
      // and name are never revealed to someone outside it). Names ride along
      // so a surface can say "in Sales" without a second lookup.
      const spaceIds = state.spaces.map((sp) => sp.workspaceId);
      const visible =
        spaceIds.length === 0
          ? []
          : await db
              .select({ id: workspaces.id, name: workspaces.name })
              .from(workspaces)
              .where(
                and(
                  inArray(workspaces.id, spaceIds),
                  userVisibleWhere(workspaces.id, ctx.userId)
                )
              );
      const nameOf = new Map(visible.map((w) => [w.id, w.name]));
      // How its writes REALLY land: the stricter of this agent and the
      // computer it runs on — what every write is judged by (the host step).
      const effective = await readEffectiveWriteMode(input.agentUserId);
      return {
        writeMode,
        line: AGENT_WRITE_MODE_LINE[writeMode],
        /**
         * The mode its writes follow once its computer is counted, and which
         * side set it (`decidedBy`). `writeMode` / `line` above stay the
         * agent's OWN setting (what its choice control shows); a surface that
         * says how its writes land reads this. Null only if the agent vanished
         * between the two reads.
         */
        effective,
        /** The pod-wide switch: ON iff this agent has the pod ask-first override. */
        askFirst: state.posture === "ask-first",
        /**
         * WHERE the posture applies (founder decision 2026-10-08: pod-wide or
         * one chosen space). `pod` = the pod-wide preset; `spaces` = per-space
         * overrides, each outranking `pod` inside that space only.
         */
        postures: {
          pod: state.posture,
          spaces: state.spaces
            .filter((sp) => nameOf.has(sp.workspaceId))
            .map((sp) => ({
              workspaceId: sp.workspaceId,
              name: nameOf.get(sp.workspaceId)!,
              posture: sp.posture,
            })),
        },
        podDefaultEnabled: podDefault.enabled,
      };
    }),

  /**
   * Update an AI agent user
   */
  update: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        agentUserId: z.string().uuid(),
        name: z.string().min(1).max(100).optional(),
        description: z.string().optional(),
        capabilities: z.array(z.string()).optional(),
        writesRequireProposal: z.boolean().optional(),
        /**
         * "Its writes" with a SCOPE (founder decision 2026-10-08): ask first
         * EXACTLY here — pod-wide, or in ONE space — and nowhere else; `null`
         * = ask first nowhere (follow the pod default). Exclusive: moving the
         * scope clears it from every other scope in the same call. Mutually
         * exclusive with the legacy pod-only `writesRequireProposal`.
         */
        askFirst: z
          .union([
            z.null(),
            z.object({ kind: z.literal("pod") }),
            z.object({
              kind: z.literal("workspace"),
              workspaceId: z.string().uuid(),
            }),
          ])
          .optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (
        input.askFirst !== undefined &&
        input.writesRequireProposal !== undefined
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Send askFirst or writesRequireProposal, not both",
        });
      }
      // Caller must be owner or admin
      const perm = await verifyPermission({
        db,
        userId: ctx.userId,
        workspace: { id: input.workspaceId },
        requiredPermission: "manage",
      });

      if (!perm.allowed) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            perm.reason ||
            "Only workspace owners and admins can manage agent users",
        });
      }

      // Verify the target is actually an agent
      const [agent] = await db
        .select()
        .from(users)
        .where(
          and(eq(users.id, input.agentUserId), eq(users.userType, "agent"))
        )
        .limit(1);

      if (!agent) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent user not found",
        });
      }
      // The agent's OWNER (or a pod admin) changes it — the same rule as the
      // agent/update_capabilities executor. `manage` on a caller-chosen
      // workspace says nothing about whose agent this is.
      if (
        !(await canDecidePendingConnection(ctx.userId, agent.createdByUserId))
      )
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person this agent belongs to, or a pod admin, can change it.",
        });

      // An app's agent: how its writes land is its owner's choice, never an
      // agent's (PB4) — the app's page is the door for it.
      if (
        input.writesRequireProposal !== undefined ||
        input.askFirst !== undefined
      ) {
        const denial = await appAgentGovernanceDenial(input.agentUserId, ctx);
        if (denial) throw new TRPCError({ code: "FORBIDDEN", message: denial });
      }

      // Capabilities are security-sensitive: changing them always goes through
      // the proposal flow (agent.updateCapabilities is in ADMIN_ACTIONS).
      if (input.capabilities !== undefined) {
        assertAgentCapabilities(input.capabilities);
        const perm = await checkPermissionOrPropose({
          userId: ctx.userId,
          workspaceId: input.workspaceId,
          subjectType: "agent",
          action: "updateCapabilities",
          data: {
            agentUserId: input.agentUserId,
            capabilities: input.capabilities,
          },
        });
        if ("denied" in perm) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: perm.reason ?? "Denied",
          });
        }
        if (!perm.granted) {
          return {
            status: "proposed" as const,
            proposalId: perm.proposalId,
          };
        }
      }

      // Update user record
      const updates: Record<string, unknown> = { updatedAt: new Date() };
      if (input.name) updates.name = input.name;
      if (input.description !== undefined || input.capabilities !== undefined) {
        const existing = (agent.agentMetadata || {}) as Record<string, unknown>;
        updates.agentMetadata = {
          ...existing,
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
          ...(input.capabilities !== undefined
            ? { capabilities: input.capabilities }
            : {}),
        };
      }

      await db
        .update(users)
        .set(updates)
        .where(eq(users.id, input.agentUserId));

      // Its ONE limit: every key it holds carries its capabilities, so a
      // narrowing binds the live keys at once.
      if (input.capabilities !== undefined) {
        await reapplyAgentKeyGrants({
          agentUserId: input.agentUserId,
          createdBy: ctx.userId,
        });
      }

      // "Require approval for writes" — NOT the raw rung-5 flag any more (the
      // pod default at rung 2.8 outranks it). ON = this agent's `ask-first`
      // override (agent-scoped `propose` rules, THE posture writer); OFF =
      // clear the override and follow the pod default. One store, one door.
      if (input.writesRequireProposal !== undefined) {
        await applyAgentPosture({
          db,
          agentUserId: input.agentUserId,
          posture: input.writesRequireProposal ? "ask-first" : null,
          createdBy: ctx.userId,
        });
      }

      if (input.askFirst !== undefined) {
        await applyAskFirstScope({
          callerId: ctx.userId,
          agentUserId: input.agentUserId,
          target: input.askFirst,
        });
      }

      auditLog({
        subjectType: "agent_user",
        action: "update",
        phase: "completed",
        subjectId: input.agentUserId,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: {
          name: input.name,
          writesRequireProposal: input.writesRequireProposal,
          ...(input.askFirst !== undefined ? { askFirst: input.askFirst } : {}),
        },
      });

      return { status: "updated" as const };
    }),

  /**
   * How this agent's writes land, pod-wide — the named posture, through THE
   * posture writer (`applyAgentPosture`, one store): `null` = follow the pod
   * default, `create-with-undo` = its creates act with Undo and its edits ask,
   * `ask-first` = every change asks. The tRPC twin of Hub
   * `PATCH /agent-users/:id/governance {posture}`, with the SAME gate:
   *
   *   - a PERSON's act: an agent credential (an agent key, the IS internal
   *     key) is refused before anything is read (audit 2026-10-28 F2 — a
   *     posture change revokes `propose` rows, so an agent could free itself);
   *   - an app's agent is its owner's to govern (PB4);
   *   - a key is bounded by its grant (`rule.update`, governance is the rule
   *     store); a signed-in session carries no grant;
   *   - the agent's CREATOR or a pod admin — decided on the loaded row.
   *
   * Not `update`: that door needs a workspace the caller manages, and a
   * pod-wide posture has none — the agent page (pod admin) has no space to
   * name. Per-space ask-first stays on `update({ askFirst })`.
   */
  setPosture: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        agentUserId: z.string().uuid(),
        posture: z.enum(AGENT_POSTURE_NAMES).nullable(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (
        isAgentCaller({ agentUserId: ctx.agentUserId, keyType: ctx.keyType })
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "How an agent's writes are reviewed is the person's choice, never an agent's.",
        });
      }
      const [agent] = await db
        .select({ id: users.id, createdByUserId: users.createdByUserId })
        .from(users)
        .where(
          and(eq(users.id, input.agentUserId), eq(users.userType, "agent"))
        )
        .limit(1);
      if (!agent) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent user not found",
        });
      }
      const appDenial = await appAgentGovernanceDenial(input.agentUserId, ctx);
      if (appDenial) {
        throw new TRPCError({ code: "FORBIDDEN", message: appDenial });
      }
      await assertKeyMayWrite({ subjectType: "rule", action: "update" });
      const isCreator =
        !!agent.createdByUserId && agent.createdByUserId === ctx.userId;
      if (!isCreator && !(await isPodAdmin(ctx.userId))) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person who connected this agent, or a pod admin, can change how its writes land.",
        });
      }
      const applied = await applyAgentPosture({
        db,
        agentUserId: input.agentUserId,
        posture: input.posture,
        createdBy: ctx.userId,
      });
      auditLog({
        subjectType: "agent_user",
        action: "update",
        phase: "completed",
        subjectId: input.agentUserId,
        userId: ctx.userId,
        data: { posture: input.posture },
      });
      return { status: "updated" as const, posture: applied.posture };
    }),

  /**
   * DISCONNECT an agent: revoke every hub key it holds (active AND pending),
   * in one door. The agent stays — listed, with its history and governance —
   * and re-running `synap init` mints it a fresh key.
   *
   * WHO: the agent's owner (`users.created_by_user_id`, the person the agent
   * acts for) or a pod admin — decided on the LOADED agent row, never on input.
   * A PERSON's act: an agent key is refused (agents never disconnect agents),
   * so it is not an AI mutation and does not go through the proposal gate.
   * `apiKeys.revoke` refuses agent keys (the agent user owns them) and
   * `apiKeys.adminRevokeAllForUser` is admin-only — this is the owner's door.
   */
  disconnect: protectedProcedure
    .input(z.object({ agentUserId: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only a person can disconnect an agent — an agent key cannot.",
        });
      }
      // It revokes keys: a person's key is bounded by its grant too.
      await assertKeyMayWrite({ subjectType: "apiKey", action: "delete" });
      const callerId = ctx.userId;

      const [agent] = await db
        .select({ id: users.id, createdByUserId: users.createdByUserId })
        .from(users)
        .where(
          and(eq(users.id, input.agentUserId), eq(users.userType, "agent"))
        )
        .limit(1);
      if (!agent) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent user not found",
        });
      }
      const isOwner =
        !!agent.createdByUserId && agent.createdByUserId === callerId;
      if (!isOwner && !(await isPodAdmin(callerId))) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the agent's owner or a pod admin can disconnect it",
        });
      }

      const revoked = await revokeApiKeys(db, {
        where: and(eq(apiKeys.userId, agent.id), isNull(apiKeys.revokedAt)),
        revokedBy: callerId,
        reason: isOwner
          ? "Disconnected by its owner"
          : "Disconnected by a pod admin",
      });
      // `revokeApiKeys` (the ONE revoke door) drops the verification cache
      // `/mcp` validates from, so the keys stop working NOW, not in 30s.

      // Activity: the same event shape `apiKeys.adminRevokeAllForUser` writes
      // for a bulk revoke, subject = the agent.
      await auditLog({
        subjectType: "apiKey",
        action: "revoke",
        phase: "completed",
        subjectId: agent.id,
        userId: callerId,
        data: {
          agentUserId: agent.id,
          targetUserId: agent.id,
          revokedCount: revoked.length,
          disconnected: true,
          bulk: true,
          by: isOwner ? "owner" : "pod_admin",
        },
      });

      return { revokedCount: revoked.length };
    }),

  /**
   * Bind an external agent to the tool the pod dispatches it through
   * (`participant --dispatched_via--> tool`), or unbind it (`toolId: null`).
   *
   * HUMAN-ONLY: an agent key is refused — an agent that could bind itself could
   * re-point its own dispatch at any tool. Same gate as `disconnect`: the
   * agent's owner or a pod admin. The tool must be visible to the caller (the
   * access-layer floor) and must be a VALID binding tool — an invalid one is
   * refused here rather than bound and discovered broken at the first run.
   * At most one binding per agent: binding replaces the previous edge.
   */
  setBinding: protectedProcedure
    .input(
      z.object({
        agentUserId: z.string().uuid(),
        toolId: z.string().uuid().nullable(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only a person can bind an agent — an agent key cannot.",
        });
      }
      // It re-points where the agent's work is dispatched: an agent change.
      await assertKeyMayWrite({ subjectType: "agent", action: "update" });
      const callerId = ctx.userId;
      const [agent] = await db
        .select({ id: users.id, createdByUserId: users.createdByUserId })
        .from(users)
        .where(
          and(eq(users.id, input.agentUserId), eq(users.userType, "agent"))
        )
        .limit(1);
      if (!agent) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent user not found",
        });
      }
      const isOwner =
        !!agent.createdByUserId && agent.createdByUserId === callerId;
      if (!isOwner && !(await isPodAdmin(callerId))) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the agent's owner or a pod admin can bind it",
        });
      }

      let toolWorkspaceId: string | null = null;
      if (input.toolId) {
        const tool = await scopedDb(AccessContext.from(ctx)).findFirst<{
          id: string;
          workspaceId: string | null;
          kind: string;
          executor: string | null;
          status: string | null;
          config: unknown;
        }>(tools, { where: eq(tools.id, input.toolId) });
        if (!tool) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Tool not found" });
        }
        try {
          parseAgentBindingTool(agent.id, tool);
        } catch (err) {
          if (err instanceof AgentBindingError) {
            throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
          }
          throw err;
        }
        toolWorkspaceId = tool.workspaceId;
      }

      // Replace, as ONE transaction through the links write door: RELEASE
      // every other live binding edge of this agent (links plan L7a: the old
      // binding's row stays, with who, when and why), then write the new one.
      // A create that fails rolls the release back — the agent keeps its old
      // binding rather than silently losing it. Re-binding the same tool keeps
      // its edge as it is.
      const toolId = input.toolId;
      const actor = { userId: callerId };
      const removed = await commitLinkWrite(async (tx) => {
        const ended = await releaseLinks(
          tx,
          {
            where: and(
              eq(links.fromType, "participant"),
              eq(links.fromId, agent.id),
              eq(links.toType, "tool"),
              eq(links.linkType, "dispatched_via"),
              ...(toolId ? [ne(links.toId, toolId)] : [])
            )!,
          },
          {
            actor,
            reason: toolId ? "Bound to another tool" : "Unbound",
          }
        );
        if (!toolId) return ended;
        const created = await insertLinks(
          tx,
          [
            {
              workspaceId: toolWorkspaceId,
              fromType: "participant",
              fromId: agent.id,
              toType: "tool",
              toId: toolId,
              linkType: "dispatched_via",
              metadata: { boundBy: callerId },
            },
          ],
          actor
        );
        return mergeLinkWrites(ended, created);
      }).then((write) => write.rows.filter((r) => r.state !== "active"));

      await auditLog({
        subjectType: "link",
        action: input.toolId ? "create" : "delete",
        phase: "completed",
        subjectId: agent.id,
        userId: callerId,
        data: {
          linkType: "dispatched_via",
          agentUserId: agent.id,
          toolId: input.toolId,
          previousToolIds: removed.map((r) => r.toId),
          by: isOwner ? "owner" : "pod_admin",
        },
      });

      // A NEW binding unblocks the owner's runs that failed for want of one:
      // each session still owed "Choose an agent" is re-dispatched through the
      // same door an answer to that slot uses. The binding is saved either
      // way, so a re-dispatch failure is logged, never this mutation's error.
      if (input.toolId && agent.createdByUserId) {
        try {
          await redispatchAfterAgentBound(agent.createdByUserId);
        } catch (err) {
          bindingLogger.error(
            { err, agentUserId: agent.id },
            "binding saved, but re-dispatching the owner's waiting runs failed"
          );
        }
      }

      const summary = (await loadAgentDispatchSummaries([agent.id])).get(
        agent.id
      )!;
      return { agentUserId: agent.id, ...summary };
    }),

  /**
   * Assign an agent to what it should take by default — a playbook, a kind, a
   * project or a space (`participant --assigned_to--> …`), or remove that
   * assignment. THE route reads it when nobody named an agent, most specific
   * target first. One agent per target: assigning replaces the previous one.
   * HUMAN-ONLY, owner or pod admin (`services/agent-dispatch/agent-assignment.ts`).
   */
  setAssignment: protectedProcedure
    .input(
      z.object({
        agentUserId: z.string().uuid(),
        target: z.object({
          type: z.enum(ASSIGNMENT_TARGETS),
          id: z.string().uuid(),
        }),
        assigned: z.boolean(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only a person can assign an agent — an agent key cannot.",
        });
      }
      await assertKeyMayWrite({ subjectType: "agent", action: "update" });
      return setAgentAssignment({
        callerId: ctx.userId,
        agentUserId: input.agentUserId,
        target: input.target,
        assigned: input.assigned,
      });
    }),

  /**
   * Pause or resume an agent. A paused agent is never picked for anyone's
   * work and is refused when named; its keys keep working. HUMAN-ONLY, owner
   * or pod admin.
   */
  setPaused: protectedProcedure
    .input(z.object({ agentUserId: z.string().uuid(), paused: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only a person can pause an agent — an agent key cannot.",
        });
      }
      await assertKeyMayWrite({ subjectType: "agent", action: "update" });
      return setAgentPaused({
        callerId: ctx.userId,
        agentUserId: input.agentUserId,
        paused: input.paused,
      });
    }),

  /**
   * Set (or clear with `null`) how many pushes a day this agent's work may
   * send the person (founder decision 9bc9f75c): no limit by default. Held
   * back pushes still land in the bell and on Home. HUMAN-ONLY, owner or pod
   * admin, like pausing.
   */
  setPushLimit: protectedProcedure
    .input(
      z.object({
        agentUserId: z.string().uuid(),
        dailyLimit: z
          .number()
          .int()
          .min(0)
          .max(AGENT_PUSH_DAILY_LIMIT_MAX)
          .nullable(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (ctx.agentUserId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only a person can limit an agent's pushes — an agent key cannot.",
        });
      }
      await assertKeyMayWrite({ subjectType: "agent", action: "update" });
      return setAgentPushDailyLimit({
        callerId: ctx.userId,
        agentUserId: input.agentUserId,
        dailyLimit: input.dailyLimit,
      });
    }),

  /**
   * Name (or clear with `null`, back to Synap AI) the agent that
   * orchestrates the caller's work (0534, founder decisions of 15 Dec 2026):
   * any agent they own, not paused, one at a time. HUMAN-ONLY: an AI never
   * appoints the orchestrator, so every agent credential is refused before
   * anything is read. The roster then marks the row (`orchestrator: true`).
   */
  setOrchestrator: protectedProcedure
    .input(z.object({ agentUserId: z.string().uuid().nullable() }))
    .mutation(async ({ input, ctx }) => {
      if (
        isAgentCaller({ agentUserId: ctx.agentUserId, keyType: ctx.keyType })
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Who orchestrates your work is your choice, never an agent's.",
        });
      }
      await assertKeyMayWrite({ subjectType: "agent", action: "update" });
      return setOrchestrator({
        callerId: ctx.userId,
        agentUserId: input.agentUserId,
      });
    }),

  /**
   * The pod's duties (`agent_duties`, 0469): what an agent can be FOR, with
   * one sentence each, official ones first. The one list every duty picker
   * (the agent page, the move dialog, the device approval row, the CLI's
   * `--as`) shows. Read by any signed-in caller or key: a duty grants nothing.
   */
  duties: protectedProcedure.query(async () => {
    return { duties: await listAgentDuties() };
  }),

  /**
   * Add a pod-local duty ("Add a duty…"): a person or a pod admin adds it at
   * once; an AGENT's key only files an `agentDuty/create` proposal its
   * person approves (founder, 30 Nov 2026). A name the pod already has is
   * refused (CONFLICT).
   */
  addDuty: protectedProcedure
    .input(
      z.object({
        label: z.string().trim().min(1).max(AGENT_DUTY_LABEL_MAX),
        sentence: z.string().trim().min(1).max(AGENT_DUTY_SENTENCE_MAX),
        skills: z
          .array(z.string().trim().min(1).max(200))
          .max(AGENT_DUTY_SKILLS_MAX)
          .optional(),
        writeMode: z.enum(["ask-first", "create-with-undo"]).nullish(),
        worker: z.boolean().optional(),
        reason: z.string().trim().max(500).nullish(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = ctx.agentUserId ?? null;
      if (!agentUserId)
        assertSignedInPerson(
          ctx,
          "Only you, signed in, add a duty. An agent's key files it for your review."
        );
      return addAgentDuty({
        userId: ctx.userId,
        agentUserId,
        draft: {
          label: input.label,
          sentence: input.sentence,
          skills: input.skills ?? [],
          writeMode: input.writeMode ?? null,
          worker: input.worker ?? false,
        },
        reason: input.reason ?? null,
      });
    }),

  /**
   * The Duty door (0395, plan "Computer once, agents inside" §7; duties,
   * 30 Nov 2026): what an agent is FOR — a duty of the pod's catalog (`role`,
   * its slug; null = General) — and, for an agent made before seats, the OS
   * user it runs as. Never free text: a value the pod does not list is
   * refused with the list (`UNKNOWN_AGENT_DUTY`). Never renames the agent.
   * Same agent, same key: nothing is re-keyed. PERSON-ONLY, signed in: every
   * key is refused (an agent must never re-label itself or another). Owner
   * only. A combination another agent holds is refused (CONFLICT).
   */
  setJob: protectedProcedure
    .input(
      z.object({
        agentUserId: z.string().uuid(),
        role: z.string().trim().max(63).nullable(),
        seat: z.string().trim().max(64).nullish(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertSignedInPerson(
        ctx,
        "Only you, signed in, can change an agent's duty. A key cannot."
      );
      return setAgentJob({
        callerId: ctx.userId,
        agentUserId: input.agentUserId,
        role: input.role,
        seat: input.seat ?? null,
      });
    }),

  /**
   * Move an agent onto one of its person's computers — the SAME agent (id,
   * history, rules, posture, keys), never a new one (`moveAgentToComputer`,
   * the one re-host door; founder-approved 29 Nov 2026). Its keys are
   * clipped to the computer's reach; an agent already in that place on the
   * computer is refused by name (CONFLICT). PERSON-ONLY, signed in: every
   * key is refused (a computer binds a computer-less agent through its own
   * door, `POST /computers/me/agents/move`). Its owner or a pod admin; the
   * person is present, so the move applies at once. It rewrites the agent's
   * key grants (the clip), so a Synap app's device token needs a fresh
   * sign-in (`credentialProcedure`).
   *
   * `role`: a duty it takes in the same write (a slug of the pod's duty
   * catalog, its owner only; never renames it), so a place its plain agent
   * cannot take (another agent of its engine already runs there: CONFLICT,
   * `AGENT_MOVE_TAKEN`) is taken under that duty. A refused move leaves its
   * duty as it was; an unknown duty is refused with the list.
   */
  move: credentialProcedure
    .input(
      z.object({
        agentUserId: z.string().uuid(),
        computerId: z.string().uuid(),
        role: z
          .string()
          .trim()
          .max(63)
          .refine((v) => isAgentRoleSlug(v), {
            message:
              "A duty is one of the pod's duties, by its slug (e.g. reviewer).",
          })
          .optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertSignedInPerson(
        ctx,
        "Only a person, signed in, can move an agent to another computer. A key cannot."
      );
      // Only a duty the pod lists: refused with the list (UNKNOWN_AGENT_DUTY).
      if (input.role) await resolveAgentDutyForTrpc({ role: input.role });
      const moved = await moveAgentToComputer({
        machineUserId: input.computerId,
        agentUserId: input.agentUserId,
        door: { kind: "person", callerId: ctx.userId },
        job: input.role ? { role: input.role } : null,
      });
      if (!moved.ok)
        throw new TRPCError({
          code: AGENT_MOVE_TRPC_CODE[moved.code],
          message: moved.message,
          // The page tells a held place from any other refusal by code.
          cause: { reasonCode: `AGENT_MOVE_${moved.code}` },
        });
      return {
        agentUserId: moved.agentUserId,
        computer: { id: moved.machineUserId, name: moved.computerName },
        moved: moved.moved,
        fromComputerId: moved.fromMachineUserId,
        clippedKeys: moved.clippedKeys,
      };
    }),

  /**
   * Where `move` may take this agent: its person's computers, minus the one
   * it runs on. NOT_FOUND for an agent the caller may not move (neither its
   * owner nor a pod admin), the same answer as a missing one.
   */
  moveTargets: protectedProcedure
    .input(z.object({ agentUserId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const targets = await agentMoveTargets({
        callerId: ctx.userId,
        agentUserId: input.agentUserId,
      });
      if (!targets)
        throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found." });
      return targets;
    }),

  /**
   * Delete an AI agent user (a workspace manager may; the space is the scope of the check)
   */
  remove: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        agentUserId: z.string().uuid(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Caller must be owner or admin
      const perm = await verifyPermission({
        db,
        userId: ctx.userId,
        workspace: { id: input.workspaceId },
        requiredPermission: "manage",
      });

      if (!perm.allowed) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            perm.reason ||
            "Only workspace owners and admins can manage agent users",
        });
      }

      // Verify the target is actually an agent
      const [agent] = await db
        .select()
        .from(users)
        .where(
          and(eq(users.id, input.agentUserId), eq(users.userType, "agent"))
        )
        .limit(1);

      if (!agent) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent user not found",
        });
      }

      await db.transaction(async (tx) => {
        // Before the delete nulls their actor (`pauseAutomationsOfAgents`).
        await pauseAutomationsOfAgents(tx, [input.agentUserId]);
        // An add of this agent waiting for its computer never runs now.
        await closeOpenAgentAdds(
          agentAddsOf([input.agentUserId]),
          "The agent was removed.",
          tx
        );
        await tx.delete(users).where(eq(users.id, input.agentUserId));
      });
      // 0530: a removed agent may have been the last second agent of a place;
      // the place index then replaces 0395's (a no-op once it holds).
      void import("@synap/database")
        .then((m) => m.ensureAgentPlaceIndex(m.db))
        .catch(() => undefined);

      auditLog({
        subjectType: "agent_user",
        action: "delete",
        phase: "completed",
        subjectId: input.agentUserId,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: { agentType: agent.agentMetadata?.agentType },
      });

      return { status: "removed" as const };
    }),

  /**
   * Pod-admin: remove every agent_user row owned by the given userId.
   *
   * "Owned" means rows whose `agentMetadata.createdByUserId` equals the given
   * userId. Idempotent — running with no matches returns `removedCount: 0`.
   * Cascade: also soft-revokes every API key owned by each removed agent
   * (mirrors `apiKeys.adminRevokeAllForUser` inline so a single call cleans
   * up agents + their hub keys atomically). Admins cannot remove their own
   * agent rows via this endpoint to prevent self-lockout.
   */
  removeByUserId: podAdminProcedure
    .input(
      z.object({
        userId: z.string().min(1),
        reason: z.string().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.userId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "You cannot remove your own agent users via this admin endpoint.",
        });
      }
      await assertAccountNotAbove(ctx.userId, input.userId);

      // Find every agent user created by this userId using the promoted column.
      const owned = await db
        .select({
          id: users.id,
          agentMetadata: users.agentMetadata,
        })
        .from(users)
        .where(
          and(
            eq(users.userType, "agent"),
            eq(users.createdByUserId, input.userId)
          )
        );

      if (owned.length === 0) {
        return { removedCount: 0, revokedKeyCount: 0 };
      }

      const ownedIds = owned.map((r) => r.id);
      const revokeReason =
        input.reason ?? "Cascade revoke: agent user removed by pod admin";

      // Cascade: revoke every active API key owned by these agents in one shot
      // (outside the transaction: the revocation cache must not re-cache).
      const revokedKeys = await revokeApiKeys(db, {
        where: and(
          inArray(apiKeys.userId, ownedIds),
          eq(apiKeys.isActive, true)
        ),
        revokedBy: ctx.userId,
        reason: revokeReason,
      });

      await db.transaction(async (tx) => {
        // Before the delete nulls their actor (`pauseAutomationsOfAgents`).
        await pauseAutomationsOfAgents(tx, ownedIds);
        await closeOpenAgentAdds(
          agentAddsOf(ownedIds),
          "The agent was removed.",
          tx
        );
        await tx.delete(users).where(inArray(users.id, ownedIds));
      });

      auditLog({
        subjectType: "agent_user",
        action: "delete",
        phase: "completed",
        subjectId: input.userId,
        userId: ctx.userId,
        data: {
          targetUserId: input.userId,
          removedCount: ownedIds.length,
          revokedKeyCount: revokedKeys.length,
          reason: input.reason,
          bulk: true,
        },
      });

      return {
        removedCount: ownedIds.length,
        revokedKeyCount: revokedKeys.length,
      };
    }),
});
