import { TRPCError } from "@trpc/server";
import { knowledgeKeysRepository } from "@synap/database";
import { registerProposalExecutor } from "../execution-registry.js";
import {
  applyKnowledgeKeyUpdate,
  changeRefusal,
} from "../../../services/knowledge/write-knowledge-key.js";
import { reportApproved } from "./shared.js";
import { assertMayWriteInSpace } from "../written-space.js";
import {
  isKnowledgeKeyProposalApproved,
  markKnowledgeKeyProposalApproved,
} from "../../../services/knowledge/knowledge-key-proposal.js";

/** Register the knowledgeKey/* approve executors (create, update, archive). */
export function registerKnowledgeKeyExecutors(): void {
  // ── knowledgeKey / create ────────────────────────────────────────────────
  // The approval half of `POST /knowledge` (S6, 2026-10-20). NO PROCEDURE TO
  // REPLAY: the direct path is `knowledgeKeysRepository.create` in the one
  // write of a key (`services/knowledge/write-knowledge-key.ts`), so this
  // mirrors it with the payload the gate stored — the same fields, the same
  // defaults.
  registerProposalExecutor({
    key: "knowledgeKey/create",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? raw ?? {}) as Record<string, unknown>;
      const key = inner.key as string | undefined;
      if (!key) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Knowledge proposal is missing its key",
        });
      }

      // Idempotency: a re-approve must not try to create the key twice.
      if (await isKnowledgeKeyProposalApproved(input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }

      await knowledgeKeysRepository.create({
        key,
        value: (inner.value as string | undefined) ?? "",
        status: (inner.status as string | undefined) ?? "active",
        // Asked in no space, it is the pod's; else it is kept in one.
        workspaceId:
          (inner.workspaceId as string | undefined) ||
          proposal.workspaceId ||
          undefined,
        // Its author is the person it was asked for, read from the request's
        // row as on the direct path; the approver only approved it.
        author: proposal.subjectUserId ?? proposal.agentUserId ?? userId,
      });

      await markKnowledgeKeyProposalApproved(input.proposalId, userId);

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

  // ── knowledgeKey / update and / archive ─────────────────────────────────
  // The approval halves of changing an EXISTING key by name (`PUT` / `DELETE
  // /knowledge/{key}`, the MCP global capture), through the one write of a
  // key (`services/knowledge/write-knowledge-key.ts`). The key keeps its
  // space and author. The reviewer approved a change from the value the
  // payload stored (`before`): a key changed since is refused, never
  // overwritten unseen.
  for (const action of ["update", "archive"] as const) {
    registerProposalExecutor({
      key: `knowledgeKey/${action}`,
      async execute({ proposal, userId, input, deps }) {
        const raw = (proposal.data ?? {}) as Record<string, unknown>;
        const inner = (raw.data ?? raw ?? {}) as Record<string, unknown>;
        const key = inner.key as string | undefined;
        if (!key) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Knowledge proposal is missing its key",
          });
        }
        if (await isKnowledgeKeyProposalApproved(input.proposalId)) {
          return { success: true, alreadyApproved: true };
        }
        const existing = await knowledgeKeysRepository.getByKey(key);
        if (!existing) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `The knowledge key '${key}' no longer exists.`,
          });
        }
        // Where it is kept, the people of that space; in no space, whoever may
        // change it directly.
        if (existing.workspaceId) {
          await assertMayWriteInSpace(proposal, userId, existing.workspaceId);
        } else {
          const refused = await changeRefusal(
            { userId, key },
            existing,
            action === "update" ? "Updating" : "Archiving"
          );
          if (refused) {
            throw new TRPCError({ code: "FORBIDDEN", message: refused.reason });
          }
        }
        if (
          typeof inner.before === "string" &&
          existing.value !== inner.before
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `The knowledge key '${key}' changed after this was asked. Nothing was changed; ask again.`,
          });
        }
        if (action === "update") {
          await applyKnowledgeKeyUpdate(
            key,
            (inner.value as string | undefined) ?? "",
            (inner.status as string | undefined) ?? "active"
          );
        } else {
          await knowledgeKeysRepository.archive(key);
        }

        await markKnowledgeKeyProposalApproved(input.proposalId, userId);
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
}
