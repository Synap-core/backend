/**
 * PROMOTE a document version to a release (versions plan b24e4f1a, Track 2
 * slice 3). The ONE core every door calls: the person's tRPC door
 * (`documents.versions.promote`) today, a release-proposal executor later (it
 * passes the approving person and its `proposalId`).
 *
 * A release MARKS an existing `document_versions` row (0533); it never adds
 * one. A new row would become the claim door's last row
 * (`claim-document-revision.ts`), miscredit the author and move
 * `documents.current_version`, which every pending proposal checks. So this
 * writes only the row's release fields and the document's
 * `released_version_id` pointer: never `content_revision`, `current_version`
 * or the body.
 *
 * WHO: a person, never an agent (an agent will PROPOSE a release). The person
 * passes the document's edit floor (`loadEditableDocument`) AND, as for making
 * a cell version live (`cell-live-rule.ts`), manages the scope: an owner or
 * admin of the document's space; for a pod-wide document its owner or a pod
 * admin. A release is permanent (the 0533 trigger refuses changing or deleting
 * it), so it is a manager's commitment, not an editor's save.
 *
 * RACE-SAFE NUMBERING: the document row is locked (`FOR UPDATE`) before the
 * next number (max + 1) is read, so two promotes of one document serialize
 * and get distinct numbers; the unique partial index
 * (document_id, release_number) is the backstop.
 *
 * IDEMPOTENT: promoting a row that is already a release changes no row; the
 * pointer moves to it if it named another release (a rollback, allowed by
 * 0533 §2), and nothing happens at all if it already named it. That rollback
 * is the person's own door (`intent: 'rollback'`, the default). A proposal
 * executor passes `intent: 'new'`: an ask for a version that is a release
 * already is OUT OF DATE, so it is refused (CONFLICT) and moves nothing: an
 * approval never silently rolls the document back.
 *
 * SETTLES THE ASKS: in the same transaction, every PENDING `document/release`
 * ask of this document whose version is now a release, or older than the
 * promoted one, is withdrawn (`settleStaleReleaseAsks`), so a release made
 * from the panel never leaves an agent's ask waiting forever.
 *
 * SYNC: the pointer move bumps `documents.updated_at`, the cursor the file
 * sync sends documents by (`sync-push-files.ts` phase A carries the pointer);
 * the marked row travels by its `released_at` (phase C).
 */

import {
  db,
  and,
  eq,
  documents,
  documentVersions,
  drizzleSql,
  getActingAgentUserId,
  getWorkspaceMembership,
  isYjsStateText,
  proposals,
  transitionProposal,
  endedByNoPersonSet,
  actionProposalNotifications,
  inArray,
  isNull,
  ne,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { dispatchOwed, oweEvent } from "@synap/events";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
import { loadEditableDocument } from "../../utils/document-edit-access.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { discardProposalSourceBlob } from "../../utils/store-entity-source-blob.js";

/** A refusal the door turns into its tRPC error code. */
export class DocumentReleaseError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT",
    message: string
  ) {
    super(message);
    this.name = "DocumentReleaseError";
  }
}

export const AGENT_RELEASE_REFUSAL =
  "A release is a person's decision. An agent cannot promote a document version; " +
  "ask the person to promote it from the document's history.";

/** The longest release label kept. */
export const RELEASE_LABEL_MAX = 200;

export interface PromoteDocumentVersionInput {
  documentId: string;
  versionId: string;
  /** Shown beside the number ("approved", "v2 for the client"). Blank = none. */
  label?: string | null;
  /** The person promoting (the approver, for a proposal executor). */
  userId: string;
  /** The calling agent, when a key acts for one: always refused. */
  agentUserId?: string | null;
  /** The proposal this promote applies, for a proposal executor (event column). */
  proposalId?: string | null;
  /**
   * `rollback` (default, the person's door): a version that is a release
   * already may be promoted again, moving the pointer back to it.
   * `new` (an agent's ask, applied by its approver): the version must NOT be a
   * release yet; one that is means the ask is out of date, and it is refused.
   */
  intent?: "new" | "rollback";
}

export interface PromoteDocumentVersionResult {
  documentId: string;
  versionId: string;
  releaseNumber: number;
  label: string | null;
  releasedBy: string;
  releasedAt: Date;
  /** The document's release pointer after the call (= versionId). */
  releasedVersionId: string;
  /** True when this call marked the row; false when it was a release already. */
  newRelease: boolean;
  /** True when this call moved the document's pointer. */
  pointerMoved: boolean;
}

/**
 * May this person release this document? Null = yes. The edit floor first
 * (NOT_FOUND for an invisible document, FORBIDDEN for a reader), then the
 * manager rule above.
 */
export async function releaseRefusal(
  userId: string,
  doc: { workspaceId: string | null; userId: string }
): Promise<string | null> {
  if (doc.workspaceId) {
    const membership = await getWorkspaceMembership(
      db,
      doc.workspaceId,
      userId
    );
    return isSpaceManageRole(membership?.role)
      ? null
      : "Only an owner or admin of this document's space can make a release. " +
          "Nothing was released.";
  }
  if (doc.userId === userId || (await isPodAdmin(userId))) return null;
  return (
    "Only the owner of this document (or a pod admin) can make a release. " +
    "Nothing was released."
  );
}

/**
 * A release label as it is kept: trimmed, blank = none, at most
 * {@link RELEASE_LABEL_MAX} characters (BAD_REQUEST beyond). Shared with the
 * agent's release proposal door, so a label it files is one this core keeps.
 */
export function normalizeReleaseLabel(
  label: string | null | undefined
): string | null {
  const trimmed = (label ?? "").trim();
  if (!trimmed) return null;
  if (trimmed.length > RELEASE_LABEL_MAX) {
    throw new DocumentReleaseError(
      "BAD_REQUEST",
      `A release label is at most ${RELEASE_LABEL_MAX} characters.`
    );
  }
  return trimmed;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Withdraw every PENDING `document/release` ask of the document whose version
 * is a release now (the promoted one included) or was saved before the
 * promoted one: the person's release made it moot. `ended.reason` is
 * `lifecycle_move`; no person is named as its reviewer. The proposal being
 * approved (`exceptProposalId`, the executor's own) is left to its approval.
 * Returns the ids withdrawn.
 */
async function settleStaleReleaseAsks(
  tx: Tx,
  args: {
    userId: string;
    documentId: string;
    promotedCreatedAt: Date | null;
    exceptProposalId: string | null;
  }
): Promise<string[]> {
  const asked = drizzleSql<
    string | null
  >`COALESCE(${proposals.data}->'release'->>'versionId', ${proposals.data}->'data'->'release'->>'versionId')`;
  const pending = await tx
    .select({
      id: proposals.id,
      // Only the staged-blob reference, never the whole `data` JSONB.
      sourceFile: drizzleSql<unknown>`${proposals.data}->'sourceFile'`.as(
        "source_file"
      ),
      versionId: asked.as("version_id"),
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "document"),
        eq(proposals.targetId, args.documentId),
        eq(proposals.proposalType, "release"),
        eq(proposals.status, ProposalStatus.PENDING),
        ...(args.exceptProposalId
          ? [ne(proposals.id, args.exceptProposalId)]
          : [])
      )
    );
  const versionIds = pending
    .map((p) => p.versionId)
    .filter((v): v is string => typeof v === "string");
  if (versionIds.length === 0) return [];
  const rows = await tx
    .select({
      id: documentVersions.id,
      kind: documentVersions.kind,
      createdAt: documentVersions.createdAt,
    })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.documentId, args.documentId),
        inArray(documentVersions.id, versionIds)
      )
    );
  const moot = new Set(
    rows
      .filter(
        (v) =>
          v.kind === "release" ||
          (args.promotedCreatedAt !== null &&
            v.createdAt !== null &&
            v.createdAt < args.promotedCreatedAt)
      )
      .map((v) => v.id)
  );
  const ids = pending
    .filter((p) => p.versionId && moot.has(p.versionId))
    .map((p) => p.id);
  if (ids.length === 0) return [];
  const ended = await transitionProposal(tx, {
    to: ProposalStatus.WITHDRAWN,
    from: [ProposalStatus.PENDING],
    ended: { reason: "lifecycle_move" },
    reason: "A release was made from the panel",
    set: { ...endedByNoPersonSet(), updatedAt: new Date() },
    where: inArray(proposals.id, ids),
  }).returning({ id: proposals.id });
  // Every terminal door reclaims a staged source blob (tripwire
  // source-blob-ownership-and-terminal-discard). A release ask stages none, so
  // this is a no-op today; it keeps the door uniform should one ever carry one.
  const sourceById = new Map(pending.map((p) => [p.id, p.sourceFile]));
  for (const p of ended) {
    await discardProposalSourceBlob({
      database: db,
      userId: args.userId,
      proposalData: { sourceFile: sourceById.get(p.id) },
    });
  }
  return ended.map((p) => p.id);
}

/**
 * Mark `versionId` (a row of `documentId`) as the document's next release and
 * point the document at it. See the file header for every rule.
 */
export async function promoteDocumentVersion(
  input: PromoteDocumentVersionInput
): Promise<PromoteDocumentVersionResult> {
  if (input.agentUserId || getActingAgentUserId()) {
    throw new DocumentReleaseError("FORBIDDEN", AGENT_RELEASE_REFUSAL);
  }
  const label = normalizeReleaseLabel(input.label);
  const doc = await loadEditableDocument(input.userId, input.documentId);
  const refusal = await releaseRefusal(input.userId, doc);
  if (refusal) throw new DocumentReleaseError("FORBIDDEN", refusal);

  // The fan-out origin, read before the write (a release through a sync
  // import's proposal is `sync`).
  const origin = input.proposalId
    ? await (
        await import("../../utils/fan-out-origin.js")
      ).resolveFanOutOrigin({
        proposalId: input.proposalId,
        subjectType: "document",
      })
    : undefined;

  const {
    changed: result,
    owed,
    settled,
  } = await db.transaction(async (tx) => {
    // Serialize every promote of this document (the numbering below).
    const [locked] = await tx
      .select({
        id: documents.id,
        releasedVersionId: documents.releasedVersionId,
      })
      .from(documents)
      .where(
        and(eq(documents.id, input.documentId), isNull(documents.deletedAt))
      )
      .for("update");
    if (!locked) {
      throw new DocumentReleaseError("NOT_FOUND", "Document not found");
    }

    const [row] = await tx
      .select({
        id: documentVersions.id,
        documentId: documentVersions.documentId,
        content: documentVersions.content,
        storageKey: documentVersions.storageKey,
        kind: documentVersions.kind,
        releaseNumber: documentVersions.releaseNumber,
        label: documentVersions.label,
        releasedBy: documentVersions.releasedBy,
        releasedAt: documentVersions.releasedAt,
        createdAt: documentVersions.createdAt,
      })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.id, input.versionId),
          eq(documentVersions.documentId, input.documentId)
        )
      )
      .limit(1);
    // Another document's version answers as a miss: no probing across documents.
    if (!row) {
      throw new DocumentReleaseError(
        "NOT_FOUND",
        "This version is not a version of this document."
      );
    }

    let release: {
      releaseNumber: number;
      label: string | null;
      releasedBy: string;
      releasedAt: Date;
    };
    let newRelease = false;
    if (row.kind === "release") {
      if (input.intent === "new") {
        throw new DocumentReleaseError(
          "CONFLICT",
          `This version is already release ${row.releaseNumber}; the ask is out of date. Nothing was changed.`
        );
      }
      // A release is frozen (0533 trigger): a different label is a change.
      if (label !== null && label !== row.label) {
        throw new DocumentReleaseError(
          "CONFLICT",
          `This version is already release ${row.releaseNumber}` +
            (row.label ? ` ("${row.label}")` : "") +
            ": a release cannot be renamed."
        );
      }
      release = {
        releaseNumber: row.releaseNumber!,
        label: row.label,
        releasedBy: row.releasedBy!,
        releasedAt: row.releasedAt!,
      };
    } else {
      // A row the realtime server once wrote inline holds editor state, not
      // the text: a release of it could never be read (`at` answers
      // VERSION_NOT_READABLE), as a restore of it is refused.
      if (!row.storageKey && isYjsStateText(row.content)) {
        throw new DocumentReleaseError(
          "BAD_REQUEST",
          "This version holds realtime editor state, not the document text, so it cannot be released. Pick another version."
        );
      }
      const [{ next }] = await tx
        .select({
          next: drizzleSql<number>`coalesce(max(${documentVersions.releaseNumber}), 0)::int + 1`,
        })
        .from(documentVersions)
        .where(eq(documentVersions.documentId, input.documentId));
      const releasedAt = new Date();
      const [marked] = await tx
        .update(documentVersions)
        .set({
          kind: "release",
          releaseNumber: next,
          label,
          releasedBy: input.userId,
          releasedAt,
        })
        .where(
          and(
            eq(documentVersions.id, row.id),
            drizzleSql`${documentVersions.kind} IS DISTINCT FROM 'release'`
          )
        )
        .returning({ id: documentVersions.id });
      if (!marked) {
        // Unreachable under the document lock; never report a release that
        // was not written.
        throw new DocumentReleaseError(
          "CONFLICT",
          "This version changed while it was being released. Nothing was released: try again."
        );
      }
      release = {
        releaseNumber: next,
        label,
        releasedBy: input.userId,
        releasedAt,
      };
      newRelease = true;
    }

    const pointerMoved = locked.releasedVersionId !== row.id;
    if (pointerMoved) {
      await tx
        .update(documents)
        // `updated_at` is the file sync's cursor: the pointer re-syncs with it.
        .set({ releasedVersionId: row.id, updatedAt: new Date() })
        .where(eq(documents.id, input.documentId));
    }

    const settled = await settleStaleReleaseAsks(tx, {
      userId: input.userId,
      documentId: input.documentId,
      promotedCreatedAt: row.createdAt,
      exceptProposalId: input.proposalId ?? null,
    });

    const changed = {
      documentId: input.documentId,
      versionId: row.id,
      ...release,
      releasedVersionId: row.id,
      newRelease,
      pointerMoved,
    };
    // THE FACT (durable events E-gamma): owed in the release's own
    // transaction, so the release and `document.release.completed` commit
    // together or not at all (before, it followed the commit). Only a change
    // owes one: the same release again is a no-op.
    const owed =
      newRelease || pointerMoved
        ? await oweEvent(tx, {
            subjectType: "document",
            action: "release",
            subjectId: input.documentId,
            userId: input.userId,
            workspaceId: doc.workspaceId ?? null,
            ...(origin ? { origin } : {}),
            data: {
              id: input.documentId,
              title: doc.title,
              versionId: changed.versionId,
              releaseNumber: changed.releaseNumber,
              label: changed.label,
              releasedBy: changed.releasedBy,
              newRelease,
            },
            delivery: "full",
          })
        : null;
    return { changed, owed, settled };
  });

  if (settled.length > 0) await actionProposalNotifications(settled);
  if (owed) {
    // The fact's one `events` row: the audit row under the owed id (the
    // delivery adopts it), with the proposal only it carries. Loaded here:
    // the log helper pulls in `@synap/jobs`; only a committed change pays
    // for it (as the link door does).
    const { auditLog } = await import("../../utils/audit-log.js");
    await auditLog({
      subjectType: "document",
      action: "release",
      phase: "completed",
      subjectId: result.documentId,
      userId: input.userId,
      workspaceId: doc.workspaceId,
      proposalId: input.proposalId ?? null,
      data: {
        id: result.documentId,
        title: doc.title,
        versionId: result.versionId,
        releaseNumber: result.releaseNumber,
        label: result.label,
        releasedBy: result.releasedBy,
        newRelease: result.newRelease,
      },
      id: owed.id,
      timestamp: owed.at,
    });
    // A throw before this line leaves it owed: the outbox sweeper delivers it.
    await dispatchOwed(owed);
  }
  return result;
}
