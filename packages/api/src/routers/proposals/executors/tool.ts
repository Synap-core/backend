import {
  changedWebhookTrust,
  withoutWebhookToken,
} from "../../../services/tools/webhook-token.js";
import { assertWebhookNames } from "../../../services/webhooks/webhook-acts-for.js";
import { TRPCError } from "@trpc/server";
import {
  db,
  proposals,
  eq,
  and,
  isNull,
  ownerOfProposal,
  tools,
  transitionProposal,
} from "@synap/database";
import { ProposalStatus, secrets } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { toolAuthBindingSchema } from "@synap-core/types/capability-manifest";
import { z } from "zod";
import {
  toolMethodRowSpecSchema,
  writeToolMethodRows,
} from "../../../services/capabilities/tool-methods.js";
import { assertMayNameKeys } from "../../../services/vault/may-name-key.js";
import {
  targetWriter,
  vouchedByWriter,
} from "../../../services/capabilities/shared-key-target.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { registerProposalExecutor } from "../execution-registry.js";
import { assertApplied, reportApproved } from "./shared.js";
import type { Context } from "../../../context.js";

/** What an attach request holds, besides the tool: ids only. */
const toolBindRequestSchema = z.object({
  principalType: z.enum(["participant", "entity"]),
  principalId: z.string().min(1),
  secretId: z.string().uuid(),
});

async function requireRequestedTool(toolId: string) {
  const tool = await db.query.tools.findFirst({
    where: eq(tools.id, toolId),
    columns: { id: true, workspaceId: true },
  });
  if (!tool) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "The tool no longer exists",
    });
  }
  return tool;
}

/** The secret must still be there. Whose it may be is the procedure's check. */
async function requireLiveSecret(secretId: string) {
  const [secret] = await db
    .select({ userId: secrets.userId })
    .from(secrets)
    .where(and(eq(secrets.id, secretId), isNull(secrets.deletedAt)))
    .limit(1);
  if (!secret) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "The credential no longer exists",
    });
  }
  return secret;
}

/** An attach puts the approver's OWN secret on the tool, nobody else's. */
async function requireApproversSecret(secretId: string, userId: string) {
  const secret = await requireLiveSecret(secretId);
  if (secret.userId !== userId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the person whose vault holds this secret can approve it",
    });
  }
}

async function approverToolCaller(userId: string, workspaceId: string | null) {
  const { toolsRouter } = await import("../../tools.js");
  return toolsRouter.createCaller({
    db,
    authenticated: true as const,
    userId,
    workspaceId: workspaceId ?? undefined,
  } as unknown as Context);
}

const logger = createLogger({ module: "proposal-approve-executors-tool" });

/** Register the tool/* approve executors. */
export function registerToolExecutors(): void {
  // ── tool / create ────────────────────────────────────────────────────────────
  // A gated tool create (agent-authored, or a member whose role lacks `create`)
  // lands here on approval. WITHOUT this executor the proposal fell through to
  // the `*/*` catch-all, which flips the row APPROVED and emits the audit event
  // but INSERTS NOTHING — the approver was told "approved" and no tool ever
  // existed, with no way to recover the request (the propose payload had been
  // narrowed to {name, kind}). Mirrors `skill/create`: already-approved guard →
  // materialize → seed the enforcement grant.
  //
  // NOT replayed here: `deriveToolVerbs` (create-from-definition.ts:630). Verbs
  // are derived from the CAPABILITY DEFINITION's skill list, which a plain
  // `tools.create` proposal does not carry — a definition-sourced tool gets its
  // verbs on the next capability reconcile. See wave report.
  registerProposalExecutor({
    key: "tool/create",
    // Approving may write a secret grant: never from a stale device session.
    widensCredential: true,
    async execute({ proposal, userId, input, deps }) {
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const name = innerData.name as string | undefined;
      const kind = innerData.kind as string | undefined;
      if (!name || !kind) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tool proposal is missing name/kind",
        });
      }

      // Idempotency: the insert mints a fresh id each run, so a re-approve
      // without this guard would double-create.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      // Workspace lens comes from the STORED proposal data (what was proposed),
      // never from a request-supplied field.
      const wsLens =
        (innerData.workspaceId as string | null | undefined) ??
        proposal.workspaceId ??
        null;

      const owner = await ownerOfProposal(db, proposal, userId);
      const metadata = innerData.metadata as Record<string, unknown> | null;
      await assertWebhookNames(
        { createdBy: owner.ownerId, workspaceId: wsLens },
        changedWebhookTrust(metadata ?? {}, {})
      );
      const authBinding = toolAuthBindingSchema.safeParse(
        innerData.authBinding
      );
      // Several ways to connect: the stored method rows land with the anchor,
      // in one transaction (tools.create validated them before proposing).
      const methods = z
        .array(toolMethodRowSpecSchema)
        .min(1)
        .optional()
        .safeParse(innerData.methods);
      if (!methods.success) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Tool proposal carries unreadable methods: ${methods.error.message}`,
        });
      }
      await assertMayNameKeys(
        [
          innerData.credentialRef as string | null,
          ...(methods.data ?? []).map((m) => m.credentialRef),
        ],
        {
          userId: owner.ownerId,
          workspaceId: wsLens,
          what: `Tool "${name}"`,
        }
      );
      // The reviewer agreed to the whole tool, where it sends its key included.
      const by = await targetWriter(userId);
      const insertAnchor = async (database: typeof db) =>
        database
          .insert(tools)
          .values({
            workspaceId: wsLens,
            createdBy: owner.ownerId,
            agentUserId: owner.agentUserId,
            name,
            kind: kind as (typeof tools.$inferInsert)["kind"],
            description: (innerData.description as string | null) ?? undefined,
            inputSchema:
              (innerData.inputSchema as Record<string, unknown> | null) ?? {},
            credentialRef:
              (innerData.credentialRef as string | null) ?? undefined,
            // Validated by `tools.create`'s input before it was proposed; an
            // older proposal without it gets the column default (static).
            ...(authBinding.success ? { authBinding: authBinding.data } : {}),
            executor:
              (innerData.executor as (typeof tools.$inferInsert)["executor"]) ??
              "is-agent",
            config: (innerData.config as Record<string, unknown> | null) ?? {},
            // A webhook token is its own door's to make.
            metadata: withoutWebhookToken({ metadata }).metadata ?? {},
            targetVouchedBy: vouchedByWriter(by, {
              credentialRef: (innerData.credentialRef as string | null) ?? null,
              config: innerData.config,
              executor: (innerData.executor as string | null) ?? "is-agent",
              kind,
            }),
          })
          .returning();
      const methodRows = methods.data;
      // The tool, its methods and its fact commit together (durable events
      // W-d1); the fact is delivered after the grant seed below, as before.
      const { tool, owed } = await db.transaction(async (tx) => {
        const rows = await insertAnchor(tx as unknown as typeof db);
        if (methodRows) await writeToolMethodRows(tx, rows[0]!, methodRows, by);
        const row = rows[0]!;
        return {
          tool: row,
          owed: await oweEvent(tx, {
            subjectType: "tool",
            action: "create",
            subjectId: row.id,
            userId,
            workspaceId: wsLens ?? null,
            data: {},
            delivery: "full",
          }),
        };
      });

      // Seed the enforcement grant — the same conservative policy the
      // definition applier uses on its synchronous `created` branch
      // (create-from-definition.ts:619), which the PROPOSED path skipped.
      // Non-fatal (the verb-replay precedent above): the tool row is already
      // committed, so never break the approval over a grant seed.
      try {
        const { issueCapabilityGrant } =
          await import("../../../services/capabilities/create-from-definition.js");
        await issueCapabilityGrant("tool", tool.id, userId, wsLens);
      } catch (err) {
        logger.error(
          { toolId: tool.id, err },
          "tool/create approval: issueCapabilityGrant failed (non-fatal — approval proceeds)"
        );
      }

      await dispatchOwed(owed);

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
      return { success: true };
    },
  });
  // ── tool / delete ────────────────────────────────────────────────────────
  // `tools.delete` (routers/tools.ts:631) sits on the rung-2.5 DESTRUCTIVE
  // floor, which no rung can widen, so an agent deleting a tool ALWAYS
  // proposes — and with no executor, approval fell to the `*/*` catch-all,
  // which flips the row APPROVED and deletes nothing. Same unrecoverable-
  // approval defect `tool/create` above records, on the destructive side.
  //
  // PAYLOAD: the gate stores FLAT `data: { id }` (nested as `data.data.id`);
  // `proposal.targetId` holds the same id. All three shapes are read.
  //
  // SECOND EFFECT: the direct path is `assertWorkspaceWrite` → `db.delete(tools)`
  // → `auditLog` → the owed fact. Deleting the row here would skip the
  // reactor bus AND the write floor. Replayed through `toolsRouter.delete`.
  //
  // IDENTITY: acts as the APPROVER — unlike `project/delete` / `skill/delete`,
  // nothing downstream carries an ownership ROW predicate that would 404 the
  // approver; the only gate is `assertWorkspaceWrite` on the loaded row
  // (`{ workspaceId, ownerId: createdBy }`), which is an explicit AUTHORIZATION
  // floor. Replaying as the row's owner would step past it, so the approver
  // must clear it themselves. A pod-wide tool owned by another person is
  // therefore not deletable by a different human here — a loud FORBIDDEN that
  // exactly matches what the direct path does, never a silent no-op.
  registerProposalExecutor({
    key: "tool/delete",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? {}) as Record<string, unknown>;
      const toolId =
        (inner.id as string | undefined) ??
        (raw.id as string | undefined) ??
        proposal.targetId;
      if (!toolId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tool delete proposal is missing the tool id",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const existing = await db.query.tools.findFirst({
        where: eq(tools.id, toolId),
        columns: { id: true, workspaceId: true },
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Tool to delete no longer exists",
        });
      }

      const { toolsRouter } = await import("../../tools.js");
      const toolCaller = toolsRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        workspaceId: existing.workspaceId ?? undefined,
      } as unknown as Context);

      // The replay must APPLY, never re-propose — see `assertApplied`.
      assertApplied(await toolCaller.delete({ id: toolId }));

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
      return { success: true };
    },
  });

  // ── tool / provisionWebhook ──────────────────────────────────────────────
  // `tools.provisionWebhook` mints or ROTATES a tool's inbound webhook token,
  // so an agent caller proposes (CP ticket 7c01a8b7). Approval replays the
  // procedure as the APPROVER: the visibility floor, the workspace write gate
  // and the audit row all run there. The token is returned to the approver's
  // replay only, never stored on the proposal.
  registerProposalExecutor({
    key: "tool/provisionWebhook",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? {}) as Record<string, unknown>;
      const toolId =
        (inner.id as string | undefined) ??
        (raw.id as string | undefined) ??
        proposal.targetId;
      if (!toolId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tool webhook proposal is missing the tool id",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch (a second
      // replay with `rotate` would mint a second token).
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const existing = await db.query.tools.findFirst({
        where: eq(tools.id, toolId),
        columns: { id: true, workspaceId: true },
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Tool to provision no longer exists",
        });
      }

      const { toolsRouter } = await import("../../tools.js");
      const toolCaller = toolsRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        workspaceId: existing.workspaceId ?? undefined,
      } as unknown as Context);

      // The replay must APPLY, never re-propose — see `assertApplied`.
      assertApplied(
        await toolCaller.provisionWebhook({
          id: toolId,
          rotate: inner.rotate === true,
        })
      );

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
      return { success: true };
    },
  });

  // ── tool / setAuthBinding ────────────────────────────────────────────────
  // `tools.setAuthBinding` binds WHOSE credential a tool runs with, so an agent
  // caller proposes (CP ticket 7c01a8b7). Approval REPLAYS the procedure as the
  // APPROVER: its owner role gate is an authorization floor the approver must
  // clear themselves, and the replay carries the direct path's audit row.
  registerProposalExecutor({
    key: "tool/setAuthBinding",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? {}) as Record<string, unknown>;
      const toolId =
        (inner.id as string | undefined) ??
        (raw.id as string | undefined) ??
        proposal.targetId;
      const authBinding = inner.authBinding as string | undefined;
      if (!toolId || !authBinding) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Tool auth-binding proposal is missing the tool id or binding",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const existing = await db.query.tools.findFirst({
        where: eq(tools.id, toolId),
        columns: { id: true, workspaceId: true },
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Tool to bind no longer exists",
        });
      }

      const { toolsRouter } = await import("../../tools.js");
      const toolCaller = toolsRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        workspaceId: existing.workspaceId ?? undefined,
      } as unknown as Context);

      // The replay must APPLY, never re-propose — see `assertApplied`.
      assertApplied(
        await toolCaller.setAuthBinding({
          id: toolId,
          authBinding: authBinding as Parameters<
            typeof toolCaller.setAuthBinding
          >[0]["authBinding"],
        })
      );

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
      return { success: true };
    },
  });

  // ── tool / bindCredential ────────────────────────────────────────────────
  // An agent's attach of a credential waits here. Approval replays the
  // procedure as the APPROVER, who must still own the secret.
  registerProposalExecutor({
    key: "tool/bindCredential",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? {}) as Record<string, unknown>;
      const toolId =
        (inner.id as string | undefined) ??
        (raw.id as string | undefined) ??
        proposal.targetId;
      const parsed = toolBindRequestSchema.safeParse(inner);
      if (!toolId || !parsed.success) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This request does not say what to attach, and to what",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const existing = await requireRequestedTool(toolId);
      await requireApproversSecret(parsed.data.secretId, userId);

      const toolCaller = await approverToolCaller(userId, existing.workspaceId);
      // The replay must APPLY, never re-propose — see `assertApplied`.
      assertApplied(
        await toolCaller.bindCredential({ toolId, ...parsed.data })
      );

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
      return { success: true };
    },
  });

  // ── tool / unbindCredential ──────────────────────────────────────────────
  // The detach is keyed by the secret. The tool named in the request is what
  // it was filed about; with none on record, the row's target names nothing.
  registerProposalExecutor({
    key: "tool/unbindCredential",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? {}) as Record<string, unknown>;
      const toolId =
        (inner.id as string | undefined) ?? (raw.id as string | undefined);
      const secretId = z.string().uuid().safeParse(inner.secretId);
      if (!secretId.success) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This request does not say which credential to detach",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const existing = toolId ? await requireRequestedTool(toolId) : null;
      // The secret's own person or a pod admin: the procedure asks.
      await requireLiveSecret(secretId.data);

      const toolCaller = await approverToolCaller(
        userId,
        existing?.workspaceId ?? null
      );
      // The replay must APPLY, never re-propose — see `assertApplied`.
      assertApplied(
        await toolCaller.unbindCredential({ linkId: secretId.data })
      );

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
      return { success: true };
    },
  });

  // ── tool / update ────────────────────────────────────────────────────────
  // Before the payload widening this gate stored `{ id }` alone, describing NO
  // change — an approved tool-update proposal had literally nothing to apply.
  // It now carries the full patch `toolsRouter.update` reads.
  //
  // REPLAY, not a direct `db.update(tools)`: the procedure loads the existing
  // row, clears the `assertWorkspaceWrite` floor against the TOOL's real
  // workspace, and drives its own side effects. Mirroring the `.set()` here
  // would skip both — the same two things `tool/delete` above replays for.
  //
  // IDENTITY: acts as the APPROVER, exactly as `tool/delete` does and for the
  // same reason — `assertWorkspaceWrite` is an authorization floor, so the
  // reviewer must clear it rather than borrowing the row owner's identity.
  //
  // OMITTED-FIELD FIDELITY: `undefined` keys were dropped at JSON
  // serialization, so a field the proposer never set is absent here and stays
  // unchanged. Do NOT coalesce to `null` — that would blank a column the
  // proposal never mentioned.
  registerProposalExecutor({
    key: "tool/update",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? raw ?? {}) as Record<string, unknown>;
      const toolId =
        (inner.id as string | undefined) ??
        (raw.id as string | undefined) ??
        proposal.targetId;
      if (!toolId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tool update proposal is missing the tool id",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const existing = await db.query.tools.findFirst({
        where: eq(tools.id, toolId),
        columns: { id: true, workspaceId: true },
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Tool to update no longer exists",
        });
      }

      const { toolsRouter } = await import("../../tools.js");
      const toolCaller = toolsRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        workspaceId: existing.workspaceId ?? undefined,
      } as unknown as Context);

      // The replay must APPLY, never re-propose — see `assertApplied`.
      assertApplied(
        await toolCaller.update({
          id: toolId,
          name: inner.name as string | undefined,
          description: inner.description as string | undefined,
          credentialRef: inner.credentialRef as string | undefined,
          config: inner.config as Record<string, unknown> | undefined,
          metadata: inner.metadata as Record<string, unknown> | undefined,
          executor: inner.executor as
            Parameters<typeof toolCaller.update>[0]["executor"] | undefined,
          kind: inner.kind as
            Parameters<typeof toolCaller.update>[0]["kind"] | undefined,
          inputSchema: inner.inputSchema as Record<string, unknown> | undefined,
          status: inner.status as
            Parameters<typeof toolCaller.update>[0]["status"] | undefined,
        })
      );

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
      return { success: true };
    },
  });
}
