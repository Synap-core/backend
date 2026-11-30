/**
 * Approve-executors for the personality doors (0471, design 880e6ec7):
 * `personality/create`, `personality/update`, `personality/archive`.
 *
 * A personality is a prompt surface (Synap AI wears its instructions on every
 * turn that picks it), so its doors are governed (`personalities.upsert` /
 * `archive` call `checkPermissionOrPropose`). A person's own write is granted
 * at the door; a write that becomes a proposal lands here on approval.
 *
 * REPLAY, never reconstruct: the gate stores the whole parsed payload
 * (`PersonalityWritePayload` / `PersonalityArchivePayload`) and this executor
 * re-parses it with the SAME schema and applies it through the SAME service
 * function the door uses (`services/personalities/personalities.ts`).
 *
 * WHO MAY APPROVE: a `person` personality only its owner; a pod-wide one a
 * pod admin. Anyone else is refused (FORBIDDEN), never applied.
 */

import { TRPCError } from "@trpc/server";
import { db, proposals, eq, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { registerProposalExecutor } from "../execution-registry.js";
import type { ProposalExecutorDeps } from "../execution-registry.js";
import { reportApproved } from "./shared.js";
import { alreadyApproved } from "./track.js";
import {
  PersonalityArchivePayloadSchema,
  PersonalityWritePayloadSchema,
  applyPersonalityArchive,
  applyPersonalityUpsert,
} from "../../../services/personalities/personalities.js";
import { isPodAdmin } from "../../../utils/workspace-role.js";

/** The gate stores the payload flat or under `data`; accept both. */
function innerData(proposal: { data: unknown }): Record<string, unknown> {
  const raw = (proposal.data ?? {}) as Record<string, unknown>;
  return (raw.slug === undefined && raw.data ? raw.data : raw) as Record<
    string,
    unknown
  >;
}

async function assertMayApprove(
  approverId: string,
  target: { scope: "pod" | "person"; ownerUserId: string | null }
): Promise<void> {
  const allowed =
    target.scope === "person"
      ? target.ownerUserId === approverId
      : await isPodAdmin(approverId);
  if (!allowed)
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        target.scope === "person"
          ? "Only the person this personality belongs to can approve it."
          : "Only a pod admin can approve a personality every person on the pod wears.",
    });
}

async function markApproved(
  proposal: { workspaceId: string | null },
  proposalId: string,
  userId: string,
  deps: ProposalExecutorDeps
): Promise<void> {
  await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    set: { reviewedBy: userId, reviewedAt: new Date(), updatedAt: new Date() },
    where: eq(proposals.id, proposalId),
  });
  deps.emitProposalReviewed(
    proposalId,
    proposal.workspaceId,
    "approved",
    userId
  );
}

function badPayload(what: string, issues: { path: PropertyKey[] }[]): never {
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: `Personality ${what} proposal payload is invalid; refusing to apply a partial personality. Re-file the proposal. (${issues
      .map((i) => i.path.join("."))
      .join(", ")})`,
  });
}

export function registerPersonalityExecutors(): void {
  for (const key of ["personality/create", "personality/update"] as const) {
    registerProposalExecutor({
      key,
      async execute({ proposal, input, deps, userId }) {
        if (await alreadyApproved(input.proposalId))
          return { success: true, alreadyApproved: true };
        const parsed = PersonalityWritePayloadSchema.safeParse(
          innerData(proposal)
        );
        if (!parsed.success) badPayload("write", parsed.error.issues);
        await assertMayApprove(userId, parsed.data);
        const row = await applyPersonalityUpsert(parsed.data, userId);
        await markApproved(proposal, input.proposalId, userId, deps);
        reportApproved(deps, proposal, input.proposalId);
        return {
          success: true,
          effect: {
            applied: "verified",
            rows: 1,
            ids: [row.id],
            subject: "personalities",
          },
        };
      },
    });
  }

  registerProposalExecutor({
    key: "personality/archive",
    async execute({ proposal, input, deps, userId }) {
      if (await alreadyApproved(input.proposalId))
        return { success: true, alreadyApproved: true };
      const parsed = PersonalityArchivePayloadSchema.safeParse(
        innerData(proposal)
      );
      if (!parsed.success) badPayload("archive", parsed.error.issues);
      await assertMayApprove(userId, parsed.data);
      await applyPersonalityArchive(parsed.data, userId);
      await markApproved(proposal, input.proposalId, userId, deps);
      reportApproved(deps, proposal, input.proposalId);
      return { success: true };
    },
  });
}
