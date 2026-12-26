import { TRPCError } from "@trpc/server";
import {
  db,
  proposals,
  and,
  eq,
  isNull,
  transitionProposal,
  decryptServerSide,
} from "@synap/database";
import {
  ProposalStatus,
  secrets,
  secretAuditLog,
} from "@synap/database/schema";
import type { Context } from "../../../context.js";
import {
  addCredentialWithKeyUse,
  removeCredential,
  updateCredential,
} from "../../../services/capabilities/capability-connections.js";
import {
  credentialUpdateRequest,
  handedOverBy,
} from "../../../services/proposals/credential-update-request.js";
import {
  registerProposalExecutor,
  attachFailureMeta,
  type ProposalExecutorArgs,
} from "../execution-registry.js";
import { reportApproved } from "./shared.js";

/**
 * The key the approver handed over on the request. Only theirs: the ref must
 * have been written by their own hand-over (never by the request as filed, or
 * by an agent's revision), and the secret must be their own.
 */
async function handedOverKey(args: {
  secretId: string | null;
  revisionHistory: unknown;
  approverId: string;
}): Promise<{ id: string; value: string }> {
  const { secretId, revisionHistory, approverId } = args;
  if (!secretId || !handedOverBy(revisionHistory, secretId, approverId)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Add the new key on this request, then approve. Nothing was changed.",
    });
  }
  const [source] = await db
    .select()
    .from(secrets)
    .where(and(eq(secrets.id, secretId), isNull(secrets.deletedAt)))
    .limit(1);
  if (
    !source ||
    source.userId !== approverId ||
    source.encryptionMode !== "server"
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "The key added on this request is not one of yours that the pod can read. Add it again, then approve. Nothing was changed.",
    });
  }
  return {
    id: source.id,
    value: decryptServerSide(
      {
        encryptedData: source.encryptedData,
        iv: source.iv,
        authTag: source.authTag,
      },
      { column: "secrets.encrypted_data", rowId: source.id }
    ),
  };
}

/** Apply an agent's credential request (add or change) as the approver. */
async function applyCredentialRequest({
  proposal,
  userId,
  input,
  deps,
}: ProposalExecutorArgs): Promise<{ success: true }> {
  const request = credentialUpdateRequest(proposal.data);
  if (!request) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Credential proposal is missing its capability or credential. Nothing was changed.",
    });
  }
  const key = request.needsKey
    ? await handedOverKey({
        secretId: request.newKeySecretId,
        revisionHistory: proposal.revisionHistory,
        approverId: userId,
      })
    : null;
  const value = key ? { value: key.value } : {};

  // The credential that ends up holding the key.
  let writtenId: string;
  try {
    if (request.adds) {
      const added = await addCredentialWithKeyUse(
        {
          ...request.changes,
          label: request.changes.label ?? request.name ?? "Key",
          capabilityId: request.capabilityId,
          actorUserId: userId,
          ...value,
        },
        // The stale-key re-point, as the approver's own add runs it.
        async (patch) => {
          const { toolsRouter } = await import("../../tools.js");
          return toolsRouter
            .createCaller({
              db,
              authenticated: true as const,
              userId,
            } as unknown as Context)
            .update(patch);
        }
      );
      writtenId = added.id;
    } else {
      writtenId = request.credentialId!;
      await updateCredential({
        ...request.changes,
        capabilityId: request.capabilityId,
        credentialId: writtenId,
        actorUserId: userId,
        ...value,
      });
    }
  } catch (err) {
    throw attachFailureMeta(
      new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Couldn't apply — ${
          err instanceof Error
            ? err.message
            : "the credential could not be saved"
        }. Nothing was changed.`,
      }),
      { errorClass: "conflict" }
    );
  }

  // A key typed on the request existed only to get here: leave one secret.
  // A secret the person already had is theirs and stays.
  if (key && request.newKeyIsNew && key.id !== writtenId) {
    await db
      .update(secrets)
      .set({
        deletedAt: new Date(),
        deletedBy: userId,
        updatedAt: new Date(),
      })
      .where(eq(secrets.id, key.id));
    await db.insert(secretAuditLog).values({
      secretId: key.id,
      userId,
      action: "deleted",
      metadata: {
        via: "capability-connections",
        capabilityId: request.capabilityId,
        copiedInto: writtenId,
      },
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
  return { success: true };
}

/** Register the capability credential approve executors. */
export function registerCapabilityCredentialExecutors(): void {
  // ── capability/add_credential, capability/update_credential ────────────────
  // An agent asked to add or change a credential (`POST` and `PATCH
  // /capabilities/:id/credentials`). The request holds no key: a person adds it
  // on the request, and approving writes it through the same service door as
  // their own call, as them.
  // Two literal keys: `credential-writes-are-floored` reads them from source.
  registerProposalExecutor({
    key: "capability/add_credential",
    widensCredential: true,
    execute: applyCredentialRequest,
  });
  registerProposalExecutor({
    key: "capability/update_credential",
    widensCredential: true,
    execute: applyCredentialRequest,
  });

  // ── capability/delete_credential ───────────────────────────────────────────
  // An agent asked to remove a credential (`DELETE
  // /capabilities/:id/credentials/:credentialId`). Approving removes it through
  // the same service door as the person's own call, as the approver: the
  // service's owner / pod-admin floor decides, so a person who may not remove it
  // cannot approve its removal. A re-approve finds the credential gone and fails
  // as a conflict (no status read here: `proposals` is a scoped table).
  registerProposalExecutor({
    key: "capability/delete_credential",
    async execute({ proposal, payload, userId, input, deps }) {
      const raw = (payload ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? raw) as Record<string, unknown>;
      const capabilityId = inner.capabilityId as string | undefined;
      const credentialId =
        (inner.credentialId as string | undefined) ?? proposal.targetId;
      if (!capabilityId || !credentialId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Credential removal proposal is missing its capability or credential. Nothing was removed.",
        });
      }

      let removed: Awaited<ReturnType<typeof removeCredential>>;
      try {
        removed = await removeCredential({
          capabilityId,
          credentialId,
          actorUserId: userId,
        });
      } catch (err) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Couldn't apply — ${
              err instanceof Error
                ? err.message
                : "the credential could not be removed"
            }. Nothing was removed.`,
          }),
          { errorClass: "conflict" }
        );
      }

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          data: {
            ...(payload ?? {}),
            applied: {
              removedAt: new Date().toISOString(),
              promotedDefaultId: removed.promotedDefaultId ?? null,
            },
          } as unknown as NonNullable<typeof payload>,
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
