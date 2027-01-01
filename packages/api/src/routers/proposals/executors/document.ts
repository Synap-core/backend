import { randomUUID } from "node:crypto";
import {
  db,
  proposals,
  documents,
  eq,
  and,
  isNotNull,
  transitionProposal,
  runWithActingAgent,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { TRPCError } from "@trpc/server";
import { registerProposalExecutor } from "../execution-registry.js";
import { readDeclaredFrameIo } from "../../../services/cells/declared-frame-io.js";
import { reportApproved, storedProposalFields } from "./shared.js";
import {
  draftingAgentOf,
  materializeApprovedDocument,
} from "../../../services/proposals/materialize-approved-document.js";
import {
  isPlacementIdUsable,
  placeHtmlPage,
} from "../../../services/cells/create-cell-instance.js";
import { DOCUMENT_PATCH_PROPOSAL_TYPES } from "@synap-core/types/proposals/intent";
import { applyApprovedDocumentPatch } from "../../../services/document-patch/apply-document-patch.js";
import { stampMaterialized } from "../../../services/proposals/stamp-materialized.js";
import {
  podDocumentScopeFloor,
  resolveDocumentScopeFields,
} from "../../../services/document-scope/document-scope.js";
import { unreleasedDocumentWhere } from "../../../services/document-delete/purge-deleted-documents.js";
import { deleteDocumentAndBlobs } from "../../../utils/delete-document-and-blobs.js";
import { releaseRequestView } from "@synap-core/types/proposals/readings";

/** The `metadata.reads` an approved html page stores, re-checked. */
function declaredPageReadsOf(data: Record<string, unknown>): {
  metadata?: Record<string, unknown>;
} {
  if (data.reads === undefined || data.reads === null) return {};
  const parsed =
    data.type === "html"
      ? readDeclaredFrameIo({ reads: data.reads })
      : ({ ok: false, error: "only an html page declares reads" } as const);
  if (!parsed.ok) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `This document proposal declares reads a page may not ask (${parsed.error}), and nothing was written.`,
    });
  }
  return parsed.reads ? { metadata: { reads: parsed.reads } } : {};
}

interface PlaceAsRider {
  cellId?: string;
  name?: string;
  agentUserId: string | null;
}

/**
 * The html-embed cell rider an approved page carries (`data.placeAs`, put on
 * the proposal by the Hub document door for the cell routes), or null. Read
 * BEFORE anything is written: only an html page in a space is placed.
 */
function placeAsRiderOf(
  data: Record<string, unknown>,
  workspaceId: string | null
): PlaceAsRider | null {
  const rider = data.placeAs as
    | {
        kind?: unknown;
        cellId?: unknown;
        name?: unknown;
        agentUserId?: unknown;
      }
    | undefined;
  if (!rider || rider.kind !== "html-embed-cell") return null;
  if (data.type !== "html" || !workspaceId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This document proposal places a cell, but only an html page in a space is placed as a cell; nothing was written.",
    });
  }
  return {
    ...(typeof rider.cellId === "string" ? { cellId: rider.cellId } : {}),
    ...(typeof rider.name === "string" ? { name: rider.name } : {}),
    agentUserId:
      typeof rider.agentUserId === "string" ? rider.agentUserId : null,
  };
}

/** Register the document/* approve executors. */
export function registerDocumentExecutors(): void {
  // ── document / create ──────────────────────────────────────────────────────
  // (B3 document-content + the composite guard stay INLINE in proposals.ts
  // before the registry lookup, since they key off payload shape, not a type
  // string.)
  registerProposalExecutor({
    key: "document/create",
    async execute({ proposal, payload, userId, input, deps }) {
      void payload;
      const data = storedProposalFields(proposal);
      const documentId = proposal.targetId;

      // The writer is shared with a connected plan's `create_document` step
      // (`materializeApprovedDocument`): an external URL reference (storageKey
      // NULL, metadata.external) or an uploaded body, both through the ONE
      // document door (DocumentRepository.create), which emits
      // `document.create.completed`. Provenance stamped from the proposal.
      // A page its door files FOR its person (`userId` in the payload) is that
      // person's, as the row names them; the payload names nobody else.
      const docUserId =
        (typeof data.userId === "string" ? proposal.subjectUserId : null) ??
        userId;
      // A scope / refresher the proposal carries, re-read through the floor
      // as the owner: what it named may be gone or hidden since filing.
      const fields = await resolveDocumentScopeFields(
        {
          ...(data.scope !== undefined ? { scope: data.scope } : {}),
          ...(data.refreshAutomationId !== undefined
            ? { refreshAutomationId: data.refreshAutomationId }
            : {}),
        },
        podDocumentScopeFloor(docUserId)
      );
      const rider = placeAsRiderOf(data, proposal.workspaceId);
      const placement = rider
        ? {
            documentId,
            workspaceId: proposal.workspaceId!,
            userId: docUserId,
          }
        : null;
      // The cell id reserved at filing, checked BEFORE anything is written. One
      // that names any other cell (a proposal filed while the door still took
      // a caller's id) is replaced by a fresh one: the approval neither fails
      // on it nor says that the cell exists.
      const cellId =
        placement && rider?.cellId
          ? (await isPlacementIdUsable(rider.cellId, placement))
            ? rider.cellId
            : randomUUID()
          : undefined;

      // An approval run again after it stopped part-way (the page written,
      // the placement or the status flip not): the page THIS proposal wrote
      // is reused, never written twice. Any other row under the id refuses.
      const [found] = await db
        .select({
          userId: documents.userId,
          sourceProposalId: documents.sourceProposalId,
          deletedAt: documents.deletedAt,
        })
        .from(documents)
        .where(eq(documents.id, documentId))
        .limit(1);
      const ownPage =
        found?.userId === docUserId &&
        found?.sourceProposalId === input.proposalId;
      // Undone, then approved again: the undo left this proposal's document
      // deleted (restorable). It gives its id to the one approved now, unless
      // it holds a release, which no approval removes.
      const replaced =
        ownPage && found?.deletedAt
          ? await deleteDocumentAndBlobs(documentId, {
              onlyWhere: and(
                isNotNull(documents.deletedAt),
                unreleasedDocumentWhere()
              )!,
            })
          : false;
      const existing = replaced ? undefined : found;
      if (existing && (!ownPage || existing.deletedAt)) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "This document proposal's id is already in use; nothing was written.",
        });
      }
      const created = existing
        ? { id: documentId }
        : // The create's fact names the drafting agent as its actor; the
          // person stays its owner.
          await runWithActingAgent(
            draftingAgentOf(proposal.agentUserId, docUserId) ?? undefined,
            () =>
              materializeApprovedDocument({
                documentId,
                title: (data.title as string) || "Untitled",
                type: (data.type as string) || "markdown",
                content: (data.content as string) || "",
                url: typeof data.url === "string" ? data.url : null,
                userId: docUserId,
                workspaceId: proposal.workspaceId,
                sessionId: proposal.sessionId ?? null,
                sourceProposalId: input.proposalId,
                fields,
                // The drafting agent: a proposal filed before its door filed or
                // refused question definitions is refused here, never stored raw.
                // A key with no agent identity files the person as its "agent":
                // their own bytes are kept (`draftingAgentOf`).
                draftedByAgentUserId: draftingAgentOf(
                  proposal.agentUserId,
                  docUserId
                ),
                // An html page's declared reads (`documents.metadata.reads`),
                // carried by the create door; re-checked against the ceiling,
                // never trusted.
                ...declaredPageReadsOf(data),
              })
          );

      // A page filed by the html-embed cell routes is placed as its cell now,
      // under the id reserved at filing (idempotent: a re-approval finds it).
      // A placement that fails takes back the page this run wrote, so the
      // proposal is left as it was (no page, nothing placed) and can be
      // approved again. Not one transaction: the create door commits its row
      // and owes `document.create.completed` in its own transaction and
      // uploads the body outside any transaction, so an outer rollback could
      // not take those back.
      let placed: string | null = null;
      if (placement) {
        try {
          placed = (
            await placeHtmlPage({
              ...(cellId ? { id: cellId } : {}),
              ...placement,
              documentId: created.id,
              ...(rider?.name ? { name: rider.name } : {}),
              agentUserId: rider?.agentUserId ?? null,
            })
          ).id;
        } catch (err) {
          if (!existing) {
            await db
              .delete(documents)
              .where(
                and(
                  eq(documents.id, created.id),
                  eq(documents.sourceProposalId, input.proposalId)
                )
              );
          }
          throw err;
        }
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
      // The id the document was written under (the proposal's targetId): the
      // review page links "Open document" from it, like a patch's `documentId`.
      return {
        success: true,
        primaryId: created.id,
        created: placed ? 2 : 1,
        effect: placed
          ? {
              applied: "verified",
              rows: 2,
              ids: [created.id, placed],
              subject: "documents+cell_instances",
            }
          : {
              applied: "verified",
              rows: 1,
              ids: [created.id],
              subject: "documents",
            },
      };
    },
  });

  // ── document / release ─────────────────────────────────────────────────────
  // An agent's ask that a version become the document's next release
  // (`services/document-versions/propose-release.ts`). Approving runs the SAME
  // promote core the person's door runs (`promoteDocumentVersion`), as the
  // APPROVING person: its rules hold here unchanged. An agent approver is
  // refused (the core refuses any agent caller, whoever filed the ask), and so
  // is a person who does not manage the document's space (owner or admin; a
  // pod-wide document: its owner or a pod admin). A refusal throws: nothing is
  // marked and the shared dispatch records the failed approval's reason.
  registerProposalExecutor({
    key: "document/release",
    async execute({ proposal, userId, input, ctx, deps }) {
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }
      const ask = releaseRequestView(proposal.data);
      if (!ask) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This release request names no version, so nothing was released.",
        });
      }
      // Loaded here, not at module load: the promote core pulls in the
      // access layer and the schema, which this module (every document
      // executor) does not need until a release is approved.
      const { DocumentReleaseError, promoteDocumentVersion } =
        await import("../../../services/document-versions/promote-release.js");
      let promoted: Awaited<ReturnType<typeof promoteDocumentVersion>>;
      try {
        promoted = await promoteDocumentVersion({
          documentId: proposal.targetId,
          versionId: ask.versionId,
          label: ask.label,
          userId,
          agentUserId: ctx.agentUserId ?? null,
          proposalId: input.proposalId,
          // An ask is for a NEW release: a version that became one since is
          // out of date, never a rollback (refused, nothing moved).
          intent: "new",
        });
      } catch (err) {
        if (err instanceof DocumentReleaseError) {
          throw new TRPCError({ code: err.code, message: err.message });
        }
        throw err;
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
        primaryId: promoted.documentId,
        // The core reports what its statements wrote: a row marked (its
        // `RETURNING`) or the pointer moved. Neither: it was already the
        // document's release, and nothing changed.
        effect:
          promoted.newRelease || promoted.pointerMoved
            ? {
                applied: "verified",
                rows: 1,
                ids: [promoted.versionId],
                subject: "document_versions+documents",
              }
            : {
                applied: "none",
                reason: `This version was already release ${promoted.releaseNumber}, the document's current release.`,
              },
      };
    },
  });

  // ── document / delete ──────────────────────────────────────────────────────
  // A document's SOFT delete (`services/document-delete/delete-document.ts`,
  // plan 76ca8582): `deleted_at` is set, nothing is removed, and it can be
  // undone for 30 days. An agent asked (`requestDocumentDelete`, MCP
  // `synap_delete_document`); this is the only way its ask applies. It runs
  // the SAME core as the approver, with the same refusals as the ask (another
  // object's body, a live publication, a Library item), re-read now. Who may
  // approve: the document's owner, an owner or admin of its space, or for a
  // pod-wide document a pod admin. An agent credential never reaches here
  // (`refuseAgentProposalApprover`).
  registerProposalExecutor({
    key: "document/delete",
    async execute({ proposal, payload, userId, input, deps }) {
      void payload;
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const documentId =
        (typeof innerData.id === "string" && innerData.id) || proposal.targetId;
      if (!documentId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This delete request names no document. Nothing was deleted.",
        });
      }
      const {
        applyDocumentDelete,
        documentDeleteApprovalRefusal,
        loadDeletableDocument,
      } = await import("../../../services/document-delete/delete-document.js");
      const doc = await loadDeletableDocument(documentId);
      if (!doc || doc.deletedAt) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message:
            "This document no longer exists (it was already deleted), so there is nothing to delete.",
        });
      }
      const refusal = await documentDeleteApprovalRefusal(userId, doc);
      if (refusal) {
        throw new TRPCError({ code: "FORBIDDEN", message: refusal });
      }
      const deleted = await applyDocumentDelete({
        documentId,
        userId,
        proposalId: input.proposalId,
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
        primaryId: deleted.documentId,
        effect: {
          applied: "verified" as const,
          rows: 1,
          ids: [deleted.documentId],
          subject: "documents",
        },
      };
    },
  });

  // ── document / update · section_update · session_narrative_update · refresher_section_update · user_edit ─
  // The approval half of the document patch door (`applyDocumentPatch`). Re-
  // renders the proposal's ops against the document AS IT IS NOW: a base move,
  // a section a person now owns, an embed the ops would drop, or a malformed
  // document throws, and the shared dispatch records that as the failed
  // approval's reason — nothing is written. `user_edit` is a person's
  // suggestion (filed direct); one filed before W4b carries `proposedContent`
  // and is applied by the inline B3 branch before this registry is consulted.
  // Derived from the ONE list the pod's patch door files under, which is also
  // what review surfaces (the session room's "Accepted" stamp) key on.
  for (const type of DOCUMENT_PATCH_PROPOSAL_TYPES) {
    const key = `document/${type}` as const;
    registerProposalExecutor({
      key,
      async execute({ proposal, userId, input, deps }) {
        const [alreadyDone] = await db
          .select({ status: proposals.status })
          .from(proposals)
          .where(eq(proposals.id, input.proposalId));
        if (alreadyDone?.status === ProposalStatus.APPROVED) {
          return { success: true, alreadyApproved: true };
        }

        const applied = await applyApprovedDocumentPatch(proposal, userId);

        // One statement: the status flip and the undo record (what this
        // approval changed, before and after) land together — the
        // `entity/update` precedent. Undo puts back only what still holds
        // what this write left (decision 6c5e9642).
        await stampMaterialized({
          proposalId: input.proposalId,
          record: { documentEdit: applied.edit },
          baseData: (proposal.data ?? null) as Record<string, unknown> | null,
          transition: {
            to: ProposalStatus.APPROVED,
            set: {
              reviewedBy: userId,
              reviewedAt: new Date(),
              updatedAt: new Date(),
            },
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
          primaryId: applied.documentId,
          // A rename-only patch writes the document row and cuts no version.
          effect: applied.versionId
            ? {
                applied: "verified",
                rows: 1,
                ids: [applied.versionId],
                subject: "document_versions+documents",
              }
            : {
                applied: "verified",
                rows: 1,
                ids: [applied.documentId],
                subject: "documents",
              },
        };
      },
    });
  }
}
