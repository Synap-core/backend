import { TRPCError } from "@trpc/server";
import {
  db,
  proposals,
  eq,
  ownerOfProposal,
  runApprovingNoDefinition,
  transitionProposal,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import type { Context } from "../../../context.js";
import { registerProposalExecutor } from "../execution-registry.js";
import { reportApproved } from "./shared.js";
import { assertMayWriteInSpace } from "../written-space.js";
import { requestOfNobody } from "../../../services/proposals/approved-request.js";
import { personIsApproving } from "../../../services/capabilities/skill-born-approved.js";

/** Register the automation/* approve executors. */
export function registerAutomationExecutors(): void {
  // ── automation / create ──────────────────────────────────────────────────────
  // (object-proposal manifest W1) A gated automation create (agent-authored —
  // the automations router only gates the `agentUserId` path) lands here on
  // approval. The canonical internal materializer re-validates the stored
  // definition and data contract, owns the automation by the person the
  // proposal was filed for (`subjectUserId`, never the approver), records the
  // originating agent as its actor, and uses the proposal target id as the
  // stable automation id. The propose
  // gate widened `data` to the full create input, so triggerConfig /
  // flowDefinition / status / metadata / state all flow through
  // (flowDefinition is required).
  //
  registerProposalExecutor({
    key: "automation/create",
    async execute({ proposal, userId, input, ctx, deps }) {
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const name = innerData.name as string | undefined;
      const triggerType = innerData.triggerType as string | undefined;
      const flowDefinition = innerData.flowDefinition;
      if (!name || !triggerType || !flowDefinition) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Automation proposal is missing name/triggerType/flowDefinition",
        });
      }

      // Fast retry guard; the stable target id below also closes the concurrent
      // approval race before this status update becomes visible.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      if (!proposal.subjectUserId && !proposal.agentUserId)
        throw requestOfNobody();
      const owner = await ownerOfProposal(db, proposal, userId);
      const { materializeAutomationForPrincipal } =
        await import("../../automations.js");
      // A PERSON approving stamps their approval of this exact definition
      // (0466): its runs are then judged on the owner's rights. The definition
      // below is rebuilt field by field, so nothing the agent put in the
      // proposal's data can set the approval columns.
      const personApproved = await personIsApproving(ctx, userId);
      await materializeAutomationForPrincipal({
        database: db,
        createdBy: owner.ownerId,
        agentUserId: owner.agentUserId,
        personApproved,
        approvedBy: personApproved ? userId : null,
        stableId: proposal.targetId,
        // In no space, it lands where its playbooks run.
        assertSpace: (landsIn) =>
          landsIn === (proposal.workspaceId ?? null)
            ? Promise.resolve()
            : assertMayWriteInSpace(proposal, userId, landsIn),
        definition: {
          workspaceId: proposal.workspaceId ?? undefined,
          name,
          description: innerData.description as string | undefined,
          triggerType: triggerType as "event" | "cron" | "webhook" | "manual",
          triggerConfig:
            (innerData.triggerConfig as Record<string, unknown> | undefined) ??
            {},
          flowDefinition: flowDefinition as {
            nodes: Array<Record<string, unknown>>;
            edges: Array<Record<string, unknown>>;
          },
          status: innerData.status as
            "draft" | "active" | "paused" | "error" | undefined,
          metadata: innerData.metadata as Record<string, unknown> | undefined,
          state: innerData.state as Record<string, unknown> | undefined,
          source: "ai" as const,
        },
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

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── automation / execute ─────────────────────────────────────────────────────
  // A gated manual RUN of an existing automation (`automations.trigger` gates the
  // `agentUserId` path — running a flow is CODE EXECUTION, so `automation.execute`
  // is not auto-approved) lands here on approval.
  //
  // WHY THIS EXECUTOR EXISTS: without it the `*/*` catch-all flips the proposal
  // APPROVED and emits `automation.execute.validated`, but the materializer's
  // subject switch (packages/jobs/src/workers/materializer.ts) has NO `automation`
  // case — the job falls into `default:` ("Unknown subject type for
  // materialization") and returns. So approval was a silent no-op: the user
  // approved a run that never ran. (Contrast `command/execute`, which the
  // catch-all path DOES materialize via `materializeCommand` — that key
  // deliberately has no executor here; see the tests.)
  //
  // Materializes via the SAME automationsRouter.trigger the direct path uses —
  // re-run as the APPROVER with NO agentUserId, which takes the operator branch
  // (assertWorkspaceWrite on the LOADED row, then enqueue; never re-propose).
  //
  // targetId NOTE: the gate `data` carries no `id`/`entityId`/`documentId`, so
  // `proposals.targetId` is a RANDOM uuid for this key — the automation is
  // identified by `data.automationId` only. Never read targetId here.
  registerProposalExecutor({
    key: "automation/execute",
    async execute({ proposal, userId, input, deps }) {
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const automationId = innerData.automationId as string | undefined;
      if (!automationId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Automation run proposal is missing automationId",
        });
      }

      // Idempotency: trigger enqueues a NEW run each call, so a double-approve
      // would run the flow twice. Skip once the row is already APPROVED.
      // (APPROVAL_FAILED is intentionally NOT skipped — the dispatch site allows
      // re-approve to retry, and a failed trigger never enqueued a run.)
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const { automationsRouter } = await import("../../automations.js");
      const automationCaller = automationsRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
      } as unknown as Context);
      // NO agentUserId — neither in the ctx literal above nor in the input below.
      // `trigger` computes `input.agentUserId ?? ctx.agentUserId ?? undefined`
      // and only calls checkPermissionOrPropose `if (agentUserId)`, so this
      // re-entry CANNOT re-trigger the gate (no proposal loop). RBAC is not
      // skipped: `trigger` still runs assertWorkspaceWrite against the LOADED
      // automation's workspace + owner for the approver.
      //
      // workspaceId is deliberately NOT passed: `trigger` rejects a mismatch
      // with the automation's own workspace, and the proposal's workspace lens
      // need not equal it (pod-wide automations carry a null workspace).
      const result = await automationCaller.trigger({
        id: automationId,
        subjectEntityId: innerData.subjectEntityId as string | undefined,
        payload: innerData.payload as Record<string, unknown> | undefined,
      });

      // Belt-and-braces on the no-re-gate invariant: if `trigger` ever returned
      // "proposed" from here it would mean the approval spawned ANOTHER proposal.
      // Fail loudly (proposal stays un-approved, dispatch site records
      // APPROVAL_FAILED and re-throws to the user) rather than reporting success.
      if (result.status !== "triggered") {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Approved automation run did not start (status="${result.status}")`,
        });
      }

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return {
        success: true,
        primaryId: result.runId ?? undefined,
        primaryKind: null,
      };
    },
  });

  // ── automation / update · automation / delete · automation / archive ─────
  // An AGENT editing, deleting or archiving an automation (the router gates it
  // like create; its own never-run automation archives without a proposal). Replayed through the SAME router door as the approver, whose
  // request carries no acting-agent scope — so the door cannot re-gate; RBAC
  // and the approver's own grant still run on the loaded row.
  for (const action of ["update", "delete", "archive"] as const) {
    registerProposalExecutor({
      key: `automation/${action}`,
      async execute({ proposal, userId, input, deps }) {
        const innerData = ((proposal.data as Record<string, unknown>)?.data ??
          {}) as Record<string, unknown>;
        const automationId = innerData.automationId as string | undefined;
        if (!automationId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Automation ${action} proposal is missing automationId`,
          });
        }

        const [alreadyDone] = await db
          .select({ status: proposals.status })
          .from(proposals)
          .where(eq(proposals.id, input.proposalId));
        if (alreadyDone?.status === ProposalStatus.APPROVED) {
          return { success: true, alreadyApproved: true };
        }

        const { automationsRouter } = await import("../../automations.js");
        const automationCaller = automationsRouter.createCaller({
          db,
          authenticated: true as const,
          userId,
        } as unknown as Context);
        const update = (innerData.update ?? {}) as Record<string, unknown>;
        const result =
          action === "delete"
            ? await automationCaller.delete({ id: automationId })
            : action === "archive"
              ? await automationCaller.archive({ id: automationId })
              : await automationCaller.update({
                  ...update,
                  id: automationId,
                } as never);
        if (result.status === "proposed") {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: `Approved automation ${action} filed another proposal`,
          });
        }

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
          primaryId: action === "delete" ? undefined : automationId,
        };
      },
    });
  }

  // ── automation / activate ────────────────────────────────────────────────────
  // An AGENT switching an automation on (D2, rung 2.09): `automations.activate`,
  // or `automations.update` moving it to `active` (then `data.update` carries
  // the whole update). Materialises through the SAME router door as the
  // approver. The approver's request carries no acting-agent scope, so the door
  // cannot re-gate (no proposal loop); RBAC still runs on the loaded row.
  registerProposalExecutor({
    key: "automation/activate",
    async execute({ proposal, userId, input, deps }) {
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const automationId = innerData.automationId as string | undefined;
      if (!automationId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Automation activation proposal is missing automationId",
        });
      }

      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const { automationsRouter } = await import("../../automations.js");
      const automationCaller = automationsRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
      } as unknown as Context);
      const update = innerData.update as Record<string, unknown> | undefined;
      // The card approves the switch, not a flow the activation carries: the
      // replay applies it without the person's approval (0466).
      const result = update
        ? await runApprovingNoDefinition(() =>
            automationCaller.update({
              ...update,
              id: automationId,
            } as never)
          )
        : await automationCaller.activate({ id: automationId });
      if (result.status === "proposed") {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Approved automation activation filed another proposal",
        });
      }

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
      return { success: true, primaryId: automationId };
    },
  });
}
