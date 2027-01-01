/**
 * Approve-executors for the agent doors.
 *
 * `agent/connect` —  — the approval half of a PENDING agent
 * key minted by `POST /setup/agent` (`requireApproval`), filed by
 * `services/agent-connect.ts`.
 *
 * Approval activates exactly that key with the APPROVED reach: the payload's
 * `requests`, possibly narrowed by `proposals.revise` before approving. They
 * must stay within the frozen `asked` copy — a revise can narrow, never widen
 * (widening is a new connection). The work itself is `approvePendingAgentKey`,
 * the same function the pod-admin approval pages call.
 *
 * IDENTITY: only the human the key acts for, or a pod admin, may approve
 * (FORBIDDEN otherwise). A key already rejected or replaced is a CONFLICT.
 *
 * ADDITIVE (`data.mode = "add"`): an agent's live key asked for one MORE
 * thing (`services/agent-access-ask.ts`). Approving adds the pairs to THAT
 * key's grants only, then clips them to its computer
 * (`approveAgentAccessAsk`); only the person the key acts for may approve,
 * a key revoked or replaced since is a CONFLICT (`ASK_KEY_GONE`), and the
 * agent's limits and the person's reach are re-checked at the tap.
 *
 * `agent/updateCapabilities` — an edit of an agent's limits that the gate
 * turned into a proposal (`agentUsers.update`, ADMIN-floored). Approval sets
 * the proposed capabilities and re-grants the agent's live keys
 * (`applyAgentCapabilities`). Only the agent's person or a pod admin may
 * approve; patterns that do not parse, or a list past one grant, are refused.
 * A ROLE given to an AI still held by its capabilities (`access.change`
 * {kind:'role'}) carries its built `grant`: approval sets exactly that grant
 * on every key it holds, its spaces and lineage included, through the door's
 * own writer (`setAgentWholeAccess`), never the old keys' places. A grant
 * that no longer matches the capabilities, or holds Full access, is refused.
 *
 * `agent/wear_role` — a computer asked for an agent already working on it to
 * wear a role too (0530, `services/agent-role-request.ts`). Approval wears
 * it (`wearDecidedRole`); only the agent's person approves (a pod admin may
 * reject it, never approve it).
 *
 * `agent/held_writes` — the writes an agent made past its daily write ceiling
 * on one UTC day, kept on ONE pack by the gate (`fileHeldWrites` in
 * `utils/permission-check.ts`). Approval replays every write the reviewer kept
 * (`proposals.rejectItem` drops one) through its own door as the agent, past
 * the ceiling the person just lifted; every other rung still decides each one.
 */

import { TRPCError } from "@trpc/server";
import { and, db, proposals, eq, transitionProposal } from "@synap/database";
import { ProposalStatus, users } from "@synap/database/schema";
import {
  InvalidPermissionError,
  MAX_GRANT_PERMISSIONS,
  agentKeyGrantPermissions,
  draftToAgentCapabilities,
  parsePermission,
} from "@synap-core/types/grants";
import { registerProposalExecutor } from "../execution-registry.js";
import { reportApproved } from "./shared.js";
import { auditLog } from "../../../utils/audit-log.js";
import {
  approvePendingAgentKey,
  canDecidePendingConnection,
  readAgentConnectPayload,
  requestsWithin,
} from "../../../services/agent-connect.js";
import {
  applyAgentCapabilities,
  wearDecidedRole,
} from "../../../services/agent-identity-service.js";
import { readAskedAgentRole } from "../../../services/agent-role-request.js";
import { approveAgentAccessAsk } from "../../../services/agent-access-ask.js";
import {
  setAgentWholeAccess,
  type AreaLevelInput,
} from "../../../services/access-change.js";
import {
  GrantInputSchema,
  type GrantInput,
} from "../../../services/key-grant.js";
import { AreaLevelsSchema } from "../../access-shared.js";
import {
  APP_CONNECT_ADD_MODE,
  isAddMode,
} from "../../../services/app-access-ask.js";
import {
  itemPackAlreadyApproved,
  markItemPackApproved,
} from "../../../services/proposals/item-pack.js";

/**
 * `{ agentUserId, capabilities, grant?, raiseComputer? }`, flat or under
 * `data`; null if unreadable. `grant` (and the computer's raise it needs)
 * is a role given to an AI (`access.change` {kind:'role'}).
 */
function readCapabilitiesPayload(raw: unknown): {
  agentUserId: string;
  capabilities: string[];
  grant: GrantInput | null;
  raiseComputer: AreaLevelInput | null;
} | null {
  const outer = (raw ?? {}) as Record<string, unknown>;
  const d = (
    outer.agentUserId === undefined && outer.data ? outer.data : outer
  ) as Record<string, unknown>;
  if (typeof d.agentUserId !== "string" || !Array.isArray(d.capabilities))
    return null;
  if (!d.capabilities.every((c): c is string => typeof c === "string"))
    return null;
  const grant =
    d.grant === undefined ? null : GrantInputSchema.safeParse(d.grant);
  if (grant && !grant.success) return null;
  const raise =
    d.raiseComputer === undefined
      ? null
      : AreaLevelsSchema.safeParse(d.raiseComputer);
  if (raise && !raise.success) return null;
  return {
    agentUserId: d.agentUserId,
    capabilities: d.capabilities,
    grant: grant?.data ?? null,
    raiseComputer: raise?.data ?? null,
  };
}

export function registerAgentExecutors(): void {
  registerProposalExecutor({
    key: "agent/connect",
    // Approving widens a credential: never from a device session.
    widensCredential: true,
    async execute({ proposal, userId, input, deps }) {
      const payload = readAgentConnectPayload(proposal.data);
      if (!payload || payload.requests.length === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This connection request cannot be read — run `synap init` again.",
        });
      }
      if (!requestsWithin(payload.requests, payload.asked)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "An approval can only narrow what the agent asked for. To give it more, connect it again.",
        });
      }

      const [alreadyDone] = await db
        .select({ status: proposals.status, expiresAt: proposals.expiresAt })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      // An agent asked for one MORE thing: add the pairs to the key that
      // asked, never activate or replace a key.
      if (isAddMode(proposal.data)) {
        const { added, cutByComputer } = await approveAgentAccessAsk({
          payload,
          approverId: userId,
          expiresAt: alreadyDone?.expiresAt ?? null,
        });
        await transitionProposal(db, {
          to: ProposalStatus.APPROVED,
          set: {
            reviewedBy: userId,
            reviewedAt: new Date(),
            updatedAt: new Date(),
          },
          where: eq(proposals.id, input.proposalId),
        });
        await auditLog({
          subjectType: "agent_user",
          action: "update",
          phase: "completed",
          subjectId: payload.agentUserId,
          userId,
          workspaceId: null,
          data: {
            keyId: payload.keyId,
            proposalId: input.proposalId,
            mode: APP_CONNECT_ADD_MODE,
            added,
            cutByComputer,
          },
        });
        reportApproved(deps, proposal, input.proposalId);
        deps.emitProposalReviewed(
          input.proposalId,
          proposal.workspaceId,
          "approved",
          userId
        );
        return {
          success: true,
          primaryId: payload.keyId,
          primaryKind: null,
          effect:
            added.length > 0
              ? {
                  applied: "verified" as const,
                  rows: added.length,
                  ids: [payload.keyId],
                  subject: "grants",
                }
              : {
                  applied: "none" as const,
                  reason:
                    "Its computer does not have this access, so the agent cannot hold it either.",
                },
          ...(cutByComputer.length > 0
            ? {
                refusals: cutByComputer.map(
                  (r) =>
                    `Not added: ${r.permission} in ${r.workspaceName || "that space"}: its computer does not have it.`
                ),
              }
            : {}),
        };
      }

      const outcome = await approvePendingAgentKey({
        keyId: payload.keyId,
        approverId: userId,
        approvedRequests: payload.requests,
        settleProposal: false,
        agentUserId: payload.agentUserId,
        // applyProposalApproval already checked (and consumed) the proof.
        presenceChecked: "applyProposalApproval",
      });
      if (outcome === "forbidden")
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person this agent acts for, or a pod admin, can approve it.",
        });
      if (outcome === "not_found")
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This agent's key no longer exists.",
        });
      if (outcome === "superseded")
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "A newer request from this computer is waiting — approve that one instead.",
        });
      if (outcome === "rejected" || outcome === "already_active")
        throw new TRPCError({
          code: "CONFLICT",
          message:
            outcome === "rejected"
              ? "This connection was rejected or replaced — run `synap init` again."
              : "This key was already approved.",
        });

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      await auditLog({
        subjectType: "agent_user",
        action: "approve",
        phase: "completed",
        subjectId: payload.agentUserId,
        userId,
        workspaceId: null,
        data: {
          keyId: payload.keyId,
          proposalId: input.proposalId,
          requests: payload.requests,
        },
      });

      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return {
        success: true,
        primaryId: payload.keyId,
        primaryKind: null,
        effect: {
          applied: "verified",
          rows: 1,
          ids: [payload.keyId],
          subject: "api_keys",
        },
      };
    },
  });

  registerProposalExecutor({
    key: "agent/updateCapabilities",
    // Approving widens a credential: never from a device session.
    widensCredential: true,
    async execute({ proposal, userId, input, deps }) {
      const payload = readCapabilitiesPayload(proposal.data);
      if (!payload)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This change to an agent's limits cannot be read.",
        });
      try {
        for (const c of payload.capabilities)
          if (c.trim() !== "*.*") parsePermission(c);
      } catch (err) {
        if (err instanceof InvalidPermissionError)
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        throw err;
      }
      if (
        agentKeyGrantPermissions(payload.capabilities).permissions.length >
        MAX_GRANT_PERMISSIONS
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `An agent holds at most ${MAX_GRANT_PERMISSIONS} permissions.`,
        });

      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const [agent] = await db
        .select({
          createdByUserId: users.createdByUserId,
          hostUserId: users.hostUserId,
        })
        .from(users)
        .where(
          and(eq(users.id, payload.agentUserId), eq(users.userType, "agent"))
        )
        .limit(1);
      if (!agent)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This agent no longer exists.",
        });
      if (!(await canDecidePendingConnection(userId, agent.createdByUserId)))
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person this agent belongs to, or a pod admin, can change its limits.",
        });

      // A role: the grant must still be the one these capabilities were
      // judged for (a revision of one without the other is refused).
      const sorted = (v: readonly string[]) => JSON.stringify([...v].sort());
      if (
        payload.grant &&
        sorted(
          draftToAgentCapabilities({ permissions: payload.grant.permissions })
        ) !== sorted(payload.capabilities)
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This role no longer matches the limits asked for. Give the role again.",
        });
      const keys = payload.grant
        ? await setAgentWholeAccess({
            agentUserId: payload.agentUserId,
            grants: [payload.grant],
            capabilities: payload.capabilities,
            raise:
              payload.raiseComputer && agent.hostUserId
                ? {
                    machineId: agent.hostUserId,
                    levels: payload.raiseComputer,
                  }
                : null,
            actorId: userId,
            now: Date.now(),
          })
        : await applyAgentCapabilities({
            agentUserId: payload.agentUserId,
            capabilities: payload.capabilities,
            actorId: userId,
          });

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      await auditLog({
        subjectType: "agent_user",
        action: "update",
        phase: "completed",
        subjectId: payload.agentUserId,
        userId,
        workspaceId: proposal.workspaceId ?? null,
        data: {
          proposalId: input.proposalId,
          capabilities: payload.capabilities,
          keysRegranted: keys,
        },
      });

      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return {
        success: true,
        primaryId: payload.agentUserId,
        effect: {
          applied: "verified",
          rows: 1,
          ids: [payload.agentUserId],
          subject: "users",
        },
      };
    },
  });

  // ── agent / wear_role ────────────────────────────────────────────────────
  // A computer asked for an agent already working on it to wear a role too
  // (0530: one agent per program per computer). The person's approval is the
  // decision: the agent wears it (its default when it has none, else one it
  // can also be), and nothing else changes: no key, no reach.
  registerProposalExecutor({
    key: "agent/wear_role",
    async execute({ proposal, userId, input, deps }) {
      const data = (proposal.data ?? {}) as Record<string, unknown>;
      const role = readAskedAgentRole(data);
      const agentUserId =
        typeof data.agentUserId === "string"
          ? data.agentUserId
          : proposal.targetId;
      if (!role || !agentUserId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This request to give an agent a role cannot be read.",
        });

      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED)
        return { success: true, alreadyApproved: true };

      const [agent] = await db
        .select({ createdByUserId: users.createdByUserId })
        .from(users)
        .where(and(eq(users.id, agentUserId), eq(users.userType, "agent")))
        .limit(1);
      if (!agent)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This agent no longer exists.",
        });
      // Its person's decision only: a pod admin may reject it, never approve
      // it (a role changes what the agent loads, for its person).
      if (userId !== agent.createdByUserId)
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person this agent belongs to can give it a role. A pod admin can reject the request.",
        });

      const worn = await wearDecidedRole({ agentUserId, role: role.slug });
      if (worn === "not_wearable")
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `${role.label ?? role.slug} is not a role this agent's person can give: nothing changed.`,
        });

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });
      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return {
        success: true,
        primaryId: agentUserId,
        effect:
          worn === "already"
            ? {
                applied: "none" as const,
                reason: `It already was ${role.label ?? role.slug}.`,
              }
            : {
                applied: "verified" as const,
                rows: 1,
                ids: [agentUserId],
                subject: "agent roles",
              },
      };
    },
  });

  // ── agent / held_writes ──────────────────────────────────────────────────
  registerProposalExecutor({
    key: "agent/held_writes",
    async execute({ proposal, userId, input, deps }) {
      if (await itemPackAlreadyApproved(input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const { readHeldPack, replayDeferredWrites } =
        await import("../../../services/governance/deferred-writes.js");
      // Before it is marked approved: a read that fails here fails the
      // approval, which can then be given again.
      const read = await readHeldPack({
        proposalId: input.proposalId,
        approverId: userId,
      });
      // APPROVED first, like a join: a write held while the replay runs then
      // files a new pack instead of landing on this decided one.
      await markItemPackApproved(input.proposalId, userId);
      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );

      const { outcomes, unreadable, unchecked } = await replayDeferredWrites({
        proposalId: input.proposalId,
        approverId: userId,
        read,
      });
      const results = Object.values(outcomes);
      const appliedIds = results
        .filter((o) => o.outcome === "applied")
        .map((o) => o.id)
        .filter((id): id is string => typeof id === "string");
      const applied = results.filter((o) => o.outcome === "applied").length;
      const refusals = results
        .filter((o) => o.outcome === "refused")
        .map((o) => o.reason ?? "Its door refused it.");
      if (unreadable > 0) {
        refusals.push(
          `${unreadable} held write(s) could not be read and were not replayed.`
        );
      }
      if (unchecked > 0) {
        refusals.push(
          `${unchecked} held write(s) could not be checked and were not replayed.`
        );
      }
      return {
        success: true,
        effect:
          applied > 0
            ? {
                applied: "verified" as const,
                rows: applied,
                ids: appliedIds,
                subject: "held writes",
              }
            : {
                applied: "none" as const,
                reason:
                  unchecked === 0 &&
                  results.every((o) => o.outcome === "skipped_by_reviewer")
                    ? "Every held write was left out by the reviewer."
                    : "No held write was applied — see the outcome of each.",
              },
        ...(refusals.length > 0 ? { refusals } : {}),
      };
    },
  });
}
