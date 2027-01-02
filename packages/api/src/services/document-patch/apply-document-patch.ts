/**
 * applyDocumentPatch — THE AI document edit door (documents-centerpiece W4b).
 *
 * The session-document section door, generalised from "one section of a
 * session's document" to "any ops on any document". Every agent-facing way to
 * change a document's content lands here:
 *
 *   MCP `synap_update_document` · `synap_update_entity.content` (alias) ·
 *   Hub REST `POST /documents/:id/patch` · `PATCH /documents/:id` (alias) ·
 *   `POST /documents/proposals` (alias) · hub `createDocumentProposal` (alias) ·
 *   IS `update_document` · the session section door (`upsertSessionDocumentSection`)
 *   · a person's "suggest edit" (`proposals.createDocumentEdit`, filed direct).
 *
 * Order, all BEFORE anything is written or proposed:
 *   1. load the document the caller may EDIT (the document's own floor —
 *      `loadEditableDocument`), or the session's document for the session door;
 *   2. check the base the writer read (`baseRevision`; legacy `baseVersion`);
 *   3. render the ops and enforce the floors (`renderDocumentPatch`): exact-once
 *      `replace_text`, no agent change to a human-owned section (replace_all
 *      included), no embed removal without `allowRemovingEmbeds`;
 *   4. diagnose the result (advisory — never rejects);
 *   5. GOVERNANCE via `checkPermissionOrPropose`: a section-only patch files as
 *      `document.section_update` (or `document.session_narrative_update` for an
 *      agent in its own session — the D10 rule; or
 *      `document.refresher_section_update` for the document's bound refresher
 *      rewriting AI sections it wrote itself — the D4 rule), anything else as
 *      `document.update`. No default auto-approve; a `governance_rules` row may
 *      auto-apply (D-gov). An agent's whole rewrite (`replace_all`, or ops
 *      that change most of the body: `isWholeRewrite`) is forced to a proposal.
 *
 * An applied patch writes through `claimDocumentRevision` (the ONE content-write
 * door: compare-and-set, author-switch checkpoints, the upload), tells open
 * editors (`document:content-replaced`), re-indexes, and stores its
 * diagnostics stamped with the revision it wrote. A `set_title` op renames the
 * document in the same transaction; a patch that ONLY renames writes the name
 * under the same compare-and-set on the base (and on the name it renames
 * from) and cuts no content version. A proposed one carries
 * `{ops, baseRevision, preview, diagnostics, rename}`; `applyApprovedDocumentPatch`
 * re-renders it against the document AS IT IS AT APPROVAL and re-diagnoses.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  and,
  isNull,
  documents,
  focusSessions,
  users,
  drizzleSql,
  SESSION_STARTED_BY_AGENT_KEY,
  claimDocumentRevision,
  emitDocumentContentReplaced,
  DocumentRevisionConflictError,
  htmlPageSizeRefusal,
  STRUCTURE_WRITES_BODY,
  assertNoUnfiledAskDefinition,
} from "@synap/database";
import { storage } from "@synap/storage";
import { dispatchOwed, oweEvent } from "@synap/events";
import { documentWriteActor } from "./document-write-actor.js";
import { createLogger } from "@synap-core/core";
import { buildObjectActionTitle } from "@synap-core/types/vocabulary";
import { unchangedAskBlocks } from "@synap-core/markdown-core/embeds";
import { bodyWithoutTitleHeading } from "@synap-core/markdown-core/sections";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { assertQuestionMayBeFiled } from "./ask-governance.js";
import { createEventBackedProposal } from "../../utils/event-backed-proposal.js";
import {
  assertDocumentBaseRevision,
  assertDocumentBaseVersion,
  readProposalBaseRevision,
  readProposalBaseVersion,
} from "../../utils/document-base-version.js";
import { loadEditableDocument } from "../../utils/document-edit-access.js";
import {
  REFRESHER_SECTION_ACTION,
  SECTION_UPDATE_ACTION,
  SESSION_NARRATIVE_ACTION,
} from "../session-document/governance-keys.js";
import { sessionAutomationWhere } from "../focus-sessions/session-kind.js";
import {
  podDocumentScopeFloor,
  resolveDocumentScopeFields,
  type DocumentScopeFields,
} from "../document-scope/document-scope.js";
import {
  DocumentPatchOpsSchema,
  enforcePatchFloors,
  hasPageOnlyOp,
  isSectionOnlyPatch,
  renderDocumentPatch,
  isWholeRewrite,
  changesPageCode,
  resolvePatchFields,
  resolvePatchTitle,
  type AiSectionBefore,
  type DocumentPatchOp,
  type PatchRename,
  type PatchWriter,
  type SectionPreview,
} from "./patch-ops.js";
import {
  materializeAskDefinitionsInOps,
  opsHoldAskDefinition,
} from "./materialize-asks.js";
import { stampDocumentAskAnchors } from "../focus-sessions/slot-anchor.js";
import { assertNoBuriedAsk, patchOpTexts } from "./ask-nudge.js";
import {
  DRAFT_BASE_FIELD,
  checkpointDraftBase,
  draftConflictError,
  mergeDraft,
  mergesDrafts,
  readDraftBase,
  readDraftBaseContent,
} from "./draft-merge.js";
import {
  buildDocumentEditRecord,
  documentPatchPayload,
  type DocumentEditRecord,
} from "./document-edit-undo.js";
import { isBoardDocument } from "../whiteboards/served-board-body.js";
import {
  DOCUMENT_DIAGNOSTICS_CHECKER,
  RUN_TIME_DIAGNOSTIC_CODES,
  diagnoseDocument,
  diagnoseHtmlPage,
  podEmbedResolver,
  type DocumentDiagnostic,
} from "./document-diagnostics.js";

const logger = createLogger({ module: "document-patch" });

/** The gate action for a full / text patch (a section-only patch uses the section keys). */
export const DOCUMENT_UPDATE_ACTION = "update" as const;

export type PatchDocumentRow = {
  id: string;
  userId: string;
  workspaceId: string | null;
  title: string;
  /** `documents.type`: an `html` page is diagnosed as a page, not as markdown. */
  type: string;
  mimeType: string | null;
  storageKey: string | null;
  currentVersion: number;
  contentRevision: number;
  /** The automation bound to refresh it (0387, D4), or null. */
  refreshAutomationId: string | null;
  /** Its body is written from a structure (slides edited by hand, 0600). */
  structured: boolean;
};

/**
 * Slides edited by hand take no words on their own: the claim refuses them
 * (`claimDocumentRevision`). Said before anything is filed, so nobody is
 * asked to approve an edit that can only fail.
 */
function assertBodyMayChange(
  doc: Pick<PatchDocumentRow, "structured">,
  before: string,
  after: string
) {
  if (doc.structured && before !== after)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: STRUCTURE_WRITES_BODY,
    });
}

export async function loadPatchDocument(
  documentId: string
): Promise<PatchDocumentRow> {
  const [doc] = await db
    .select({
      id: documents.id,
      userId: documents.userId,
      workspaceId: documents.workspaceId,
      title: documents.title,
      type: documents.type,
      mimeType: documents.mimeType,
      storageKey: documents.storageKey,
      currentVersion: documents.currentVersion,
      contentRevision: documents.contentRevision,
      refreshAutomationId: documents.refreshAutomationId,
      structured: drizzleSql<boolean>`${documents.structure} is not null`,
    })
    .from(documents)
    // A deleted document takes no edit (its undo window keeps the row).
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
    .limit(1);
  if (!doc) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Document not found" });
  }
  // A board's file is not text to edit, and its raw body is never quoted back.
  if (!doc.storageKey || isBoardDocument(doc.type)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This document has no stored content to edit (an external reference or a whiteboard).",
    });
  }
  return doc;
}

export async function readPatchDocumentContent(
  doc: Pick<PatchDocumentRow, "storageKey">
): Promise<string> {
  return (await storage.downloadBuffer(doc.storageKey!)).toString("utf-8");
}

// ─── Diagnostics storage ─────────────────────────────────────────────────────

/** `documents.metadata.diagnostics` — what was checked, at which revision, by which checker. */
export interface StoredDocumentDiagnostics {
  revision: number;
  /**
   * `DOCUMENT_DIAGNOSTICS_CHECKER` when stamped. Absent on every stamp written
   * before checkers were versioned: such a stamp is stale, never current.
   */
  checker?: number;
  checkedAt: string;
  items: DocumentDiagnostic[];
}

function storedStamp(metadata: unknown): StoredDocumentDiagnostics | null {
  const d = (metadata as { diagnostics?: StoredDocumentDiagnostics } | null)
    ?.diagnostics;
  return d && Array.isArray(d.items) ? d : null;
}

/**
 * Stamp `items` onto the document ONLY if it is still at `revision` — a stamp
 * must describe the text it checked, never a newer text it did not see.
 * Returns whether the stamp landed.
 */
export async function storeDocumentDiagnostics(
  documentId: string,
  revision: number,
  items: DocumentDiagnostic[]
): Promise<boolean> {
  const stored: StoredDocumentDiagnostics = {
    revision,
    checker: DOCUMENT_DIAGNOSTICS_CHECKER,
    checkedAt: new Date().toISOString(),
    items,
  };
  const patch = JSON.stringify({ diagnostics: stored });
  const rows = await db
    .update(documents)
    .set({
      metadata: drizzleSql`COALESCE(${documents.metadata}, '{}'::jsonb) || ${patch}::jsonb`,
    })
    .where(
      and(eq(documents.id, documentId), eq(documents.contentRevision, revision))
    )
    .returning({ id: documents.id });
  return rows.length > 0;
}

/**
 * The stored diagnostics, when they describe `revision` AND were judged by the
 * current checker; otherwise null (never stale ones), so the caller re-checks.
 * A same-revision stamp from an older checker is stale too: its text did not
 * change, but what counts as broken did (a snapshot chart once read as missing
 * its `profileSlug`, and kept telling agents to invent one).
 */
export function readStoredDiagnostics(
  metadata: unknown,
  revision: number
): DocumentDiagnostic[] | null {
  const d = storedStamp(metadata);
  return d &&
    d.revision === revision &&
    d.checker === DOCUMENT_DIAGNOSTICS_CHECKER
    ? d.items
    : null;
}

const RUN_TIME_CODES: ReadonlySet<string> = new Set(RUN_TIME_DIAGNOSTIC_CODES);

/**
 * The stamp's RUN-TIME items (`RUN_TIME_DIAGNOSTIC_CODES`) when it describes
 * `revision`, whichever checker wrote it. Content cannot re-derive them (a
 * flow learned them while writing), so a re-check that replaces a stale stamp
 * of the same revision adds them back; at another revision they are gone.
 */
export function storedRunTimeDiagnostics(
  metadata: unknown,
  revision: number
): DocumentDiagnostic[] {
  const d = storedStamp(metadata);
  return d && d.revision === revision
    ? d.items.filter((i) => RUN_TIME_CODES.has(i.code))
    : [];
}

/**
 * Diagnostics are advisory, so a check that could not RUN (a failed catalog or
 * access read) never blocks a write — but it is not an empty list either: it
 * comes back as `{ items: null, error }`, the writer sees "not checked", and
 * nothing is stamped.
 */
export type DiagnosticsOutcome =
  | { items: DocumentDiagnostic[]; error?: undefined }
  | { items: null; error: string };

export async function diagnoseForDocument(
  markdown: string,
  doc: Pick<PatchDocumentRow, "id" | "workspaceId"> & {
    /** `documents.type`; an `html` page gets the page checks (`diagnoseHtmlPage`). */
    type?: string | null;
  },
  writerUserId: string
): Promise<DiagnosticsOutcome> {
  if (doc.type === "html") return { items: diagnoseHtmlPage(markdown) };
  try {
    return {
      items: await diagnoseDocument(
        markdown,
        podEmbedResolver({ writerUserId, workspaceId: doc.workspaceId })
      ),
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.warn(
      { documentId: doc.id, error },
      "document diagnostics could not run"
    );
    return { items: null, error: `Diagnostics could not run: ${error}` };
  }
}

/** The wire form: `diagnostics` (null = not checked) + the reason when not checked. */
function diagnosticsFields(outcome: DiagnosticsOutcome): {
  diagnostics: DocumentDiagnostic[] | null;
  diagnosticsError?: string;
} {
  return outcome.items
    ? { diagnostics: outcome.items }
    : { diagnostics: null, diagnosticsError: outcome.error };
}

// ─── The write ───────────────────────────────────────────────────────────────

export type PatchBase =
  | { revision: number; version?: undefined }
  | { revision?: undefined; version: number };

export interface AppliedPatchWrite {
  revision: number;
  version: number;
  /** The checkpoint row cut for the new content; null for a rename-only patch. */
  versionId: string | null;
  /** The version row holding the content from before this write; null for a rename-only patch. */
  undoVersionId: string | null;
}

/** The name moved after the rename was drafted: a CONFLICT, nothing written. */
function renameConflict(rename: PatchRename): DocumentRevisionConflictError {
  return new DocumentRevisionConflictError(
    `This document was renamed after the edit was drafted (drafted against "${rename.before}"). Nothing was applied — reload the document and draft the edit again.`
  );
}

/**
 * A fields-only patch (a rename, a scope, a refresher): the fields move, the
 * content does not, so no content revision is claimed and no version row is
 * cut. Compare-and-set on the base the writer read AND, for a rename, on the
 * name they renamed from — a patch drafted against an older revision, or a
 * rename over a name someone changed since, is a CONFLICT and writes nothing.
 */
async function writeFieldsOnly(args: {
  doc: PatchDocumentRow;
  base: PatchBase;
  rename: PatchRename | null;
  fields: DocumentScopeFields;
  actor: { userId: string; agentUserId: string | null };
  sessionId: string | null;
  decision?: { proposalId: string; reviewedBy?: string };
}): Promise<AppliedPatchWrite> {
  const { doc, base, rename, fields, actor } = args;
  const { renamed, owed } = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(documents)
      .set({
        ...(rename ? { title: rename.after } : {}),
        ...fields,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(documents.id, doc.id),
          ...(rename ? [eq(documents.title, rename.before)] : []),
          base.revision !== undefined
            ? eq(documents.contentRevision, base.revision)
            : eq(documents.currentVersion, base.version)
        )
      )
      .returning({
        contentRevision: documents.contentRevision,
        currentVersion: documents.currentVersion,
        workspaceId: documents.workspaceId,
      });
    if (!row) return { renamed: undefined, owed: null };
    // THE FACT: the fields and their `document.update.completed` commit
    // together (search re-indexes under the new name).
    const owedUpdate = await oweEvent(tx, {
      subjectType: "document",
      action: "update",
      subjectId: doc.id,
      userId: actor.userId,
      agentUserId: actor.agentUserId,
      workspaceId: row.workspaceId ?? null,
      sessionId: args.sessionId,
      data: {
        id: doc.id,
        title: rename?.after ?? doc.title,
        ...args.decision,
      },
      delivery: "full",
    });
    return { renamed: row, owed: owedUpdate };
  });
  if (!renamed) {
    const [now] = await db
      .select({ title: documents.title })
      .from(documents)
      .where(eq(documents.id, doc.id))
      .limit(1);
    if (rename && now && now.title !== rename.before)
      throw renameConflict(rename);
    throw new DocumentRevisionConflictError(
      "This document changed after the edit was drafted. Nothing was applied — reload the document and draft it again."
    );
  }
  if (owed) await dispatchOwed(owed);
  return {
    revision: renamed.contentRevision,
    version: renamed.currentVersion,
    versionId: null,
    undoVersionId: null,
  };
}

export async function writePatch(args: {
  doc: PatchDocumentRow;
  base: PatchBase;
  baseContent: string;
  newContent: string;
  author: { kind: "ai" | "system" | "user"; id: string };
  message: string;
  diagnostics: DiagnosticsOutcome;
  rename: PatchRename | null;
  /** Scope / refresher the patch sets, already read through the floor. */
  fields?: DocumentScopeFields;
  /** The session the write belongs to. */
  sessionId?: string | null;
  /** The request the write went through, and the person who decided it. */
  decision?: { proposalId: string; reviewedBy?: string };
}): Promise<AppliedPatchWrite> {
  const { doc, base, baseContent, newContent, author, message, rename } = args;
  const fields = args.fields ?? {};
  const hasFields = Object.keys(fields).length > 0;
  const actor = await documentWriteActor(db, doc.userId, author);
  if ((rename || hasFields) && newContent === baseContent) {
    return writeFieldsOnly({
      doc,
      base,
      rename,
      fields,
      actor,
      sessionId: args.sessionId ?? null,
      ...(args.decision ? { decision: args.decision } : {}),
    });
  }
  const { claimed, owed } = await db.transaction(async (tx) => {
    // The name first: compare-and-set on the name renamed from (row-locking
    // it), so a refusal lands BEFORE the claim uploads any content.
    if (rename) {
      const [renamed] = await tx
        .update(documents)
        .set({ title: rename.after })
        .where(
          and(eq(documents.id, doc.id), eq(documents.title, rename.before))
        )
        .returning({ id: documents.id });
      if (!renamed) throw renameConflict(rename);
    }
    if (hasFields) {
      await tx.update(documents).set(fields).where(eq(documents.id, doc.id));
    }
    // THE FACT: the new version and its `document.update.completed` commit
    // together. Owed BEFORE the claim, whose body upload is the last step.
    const owedUpdate = await oweEvent(tx, {
      subjectType: "document",
      action: "update",
      subjectId: doc.id,
      userId: actor.userId,
      agentUserId: actor.agentUserId,
      workspaceId: doc.workspaceId ?? null,
      sessionId: args.sessionId ?? null,
      data: {
        id: doc.id,
        title: rename?.after ?? doc.title,
        ...args.decision,
      },
      delivery: "full",
    });
    const revision = await claimDocumentRevision(
      tx,
      doc.id,
      base.revision,
      { authorKind: author.kind, authorId: author.id },
      {
        content: newContent,
        ...(base.version !== undefined ? { baseVersion: base.version } : {}),
        preContent: baseContent,
        mimeType: doc.mimeType || "text/markdown",
        checkpoint: { message },
      }
    );
    return { claimed: revision, owed: owedUpdate };
  });
  // A checkpointed claim always cuts (or reuses) the pre-image and cuts the
  // new row; their absence would be a broken door, not an empty result.
  if (!claimed.checkpointVersionId || !claimed.undoVersionId) {
    throw new Error(
      "claimDocumentRevision did not checkpoint a document patch (door contract broken)"
    );
  }
  const emitted = await emitDocumentContentReplaced({
    documentId: claimed.documentId,
    revision: claimed.revision,
    workspaceId: claimed.workspaceId,
    ownerUserId: claimed.ownerUserId,
  });
  if (!emitted.ok) {
    logger.warn(
      { documentId: doc.id, error: emitted.error },
      "document:content-replaced emit failed after a document patch — open editors were not told"
    );
  }
  // Deliver it (the events row, search re-index, webhooks, automations).
  await dispatchOwed(owed);
  if (args.diagnostics.items) {
    const stamped = await storeDocumentDiagnostics(
      doc.id,
      claimed.revision,
      args.diagnostics.items
    );
    if (!stamped) {
      // Someone wrote after us already; their write re-diagnoses (reactor).
      logger.info(
        { documentId: doc.id },
        "document moved before its diagnostics were stamped"
      );
    }
  }
  return {
    revision: claimed.revision,
    version: claimed.currentVersion,
    versionId: claimed.checkpointVersionId,
    undoVersionId: claimed.undoVersionId,
  };
}

// ─── The bound refresher (decision D4) ───────────────────────────────────────

/**
 * D4, the OPS half: every op is an `upsert_section` of a section that, in the
 * document AS READ (before the patch, `aiSectionsBefore`), was `owner="ai"`
 * AND stamped as written by this refresher (`refresher="<automationId>"`,
 * founder, 2 Nov). Another agent's AI section carries no stamp (an upsert
 * rewrites every attribute), so it stays a reviewed `section_update`.
 * Judged against the pre-patch sections, never the in-progress text: ops apply
 * in order, so a second upsert of an id the first one appended would otherwise
 * read as a rewrite, and creating a section must stay a reviewed
 * `section_update` (a person approves the refresher's section once; the
 * approval writes the stamp).
 */
export function refresherRewritesOnlyItsSections(
  ops: readonly DocumentPatchOp[],
  aiSectionsBefore: readonly AiSectionBefore[],
  refreshAutomationId: string
): boolean {
  const own = new Set(
    aiSectionsBefore
      .filter((s) => s.refresher === refreshAutomationId)
      .map((s) => s.id)
  );
  return (
    ops.length > 0 &&
    ops.every(
      (op) =>
        op.op === "upsert_section" && op.form !== "heading" && own.has(op.id)
    )
  );
}

/**
 * The run sessions of automation `automationId` that agent `agentUserId`
 * started: the agent the run RECORDS for its writes (`openRunSession` and the
 * playbook spine stamp `metadata.startedByAgentId` once, at creation; no door
 * writes it afterwards). The run's automation is read through
 * `sessionAutomationWhere`, the one "sessions of automation X" predicate.
 * Strict equality on the stamp: an unstamped session (a person's automation,
 * a pre-stamp row) has no agent of its own, so it qualifies no agent.
 */
function refresherRunWhere(args: {
  sessionId: string;
  automationId: string;
  agentUserId: string;
}) {
  return and(
    eq(focusSessions.id, args.sessionId),
    drizzleSql`${focusSessions.metadata} ->> ${SESSION_STARTED_BY_AGENT_KEY} = ${args.agentUserId}`,
    sessionAutomationWhere(args.automationId)
  );
}

/**
 * D4, the WRITER half, from server-resolved facts only: the request's session
 * (the verified ambient session, or the run session a verb was handed) is an
 * OPEN run of the automation bound to this document, owned by the principal,
 * AND the writing agent is the run's own agent (founder, 2 Nov): another agent
 * key of the same person sending the run's session id does not qualify.
 */
export async function isBoundRefresherRun(args: {
  refreshAutomationId: string | null;
  sessionId: string | null;
  userId: string;
  agentUserId: string | null;
}): Promise<boolean> {
  if (!args.refreshAutomationId || !args.sessionId || !args.agentUserId) {
    return false;
  }
  const [run] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        refresherRunWhere({
          sessionId: args.sessionId,
          automationId: args.refreshAutomationId,
          agentUserId: args.agentUserId,
        }),
        eq(focusSessions.userId, args.userId),
        drizzleSql`${focusSessions.closedAt} IS NULL`
      )
    )
    .limit(1);
  return Boolean(run);
}

/**
 * The approval half of the stamp: an approved proposal writes the refresher
 * stamp only when its OWN columns (the session it was filed in and the agent
 * that drafted it, both server-written at filing, never the revisable payload)
 * name a run of the document's bound refresher started by that agent. The run
 * may have closed since: approval comes after the run.
 */
async function approvedFromRefresherRun(args: {
  refreshAutomationId: string | null;
  sessionId: string | null;
  agentUserId: string | null;
}): Promise<boolean> {
  if (!args.refreshAutomationId || !args.sessionId || !args.agentUserId) {
    return false;
  }
  const [run] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      refresherRunWhere({
        sessionId: args.sessionId,
        automationId: args.refreshAutomationId,
        agentUserId: args.agentUserId,
      })
    )
    .limit(1);
  return Boolean(run);
}

// ─── The door ────────────────────────────────────────────────────────────────

/** The session a session-document write happens in (the session door resolves it). */
export interface PatchSessionContext {
  sessionId: string;
  workspaceId: string | null;
  /** `status[:stage]`, stamped on the sections this patch writes. */
  sessionState: string;
  /**
   * The session the caller is VERIFIABLY working in (the ownership-checked
   * `X-Session-Id` / MCP ambient session). Only a write to this session's own
   * document can earn the narrative rule.
   */
  ambientSessionId?: string | null;
}

export interface ApplyDocumentPatchInput {
  /** The human principal the request acts for. */
  userId: string;
  /** Present ⇒ an agent is writing: the ownership floor applies. */
  agentUserId?: string | null;
  /**
   * The pod itself is writing machine-owned sections on the owner's behalf (a
   * deterministic projection, no model in the loop — the closing report). Same
   * floors as an agent. Ignored when `agentUserId` is set.
   */
  systemAuthor?: string;
  documentId: string;
  /**
   * Set by the session section door, which has already authorised the caller
   * as the session's owner and resolved (or created) its document. Absent ⇒
   * the caller's edit rights are checked on the document's own floor.
   */
  session?: PatchSessionContext;
  /** The content revision the writer read (`get_document` → `revision`). */
  baseRevision?: number;
  /** Legacy base: the checkpoint version the writer read (session door). */
  baseVersion?: number;
  ops: DocumentPatchOp[];
  allowRemovingEmbeds?: boolean;
  reasoning?: string;
  sourceMessageId?: string;
  /** The request's session (provenance on the proposal); not the session door's. */
  provenanceSessionId?: string | null;
  /**
   * The session this request VERIFIABLY runs in (ownership-checked), the only
   * one a question written in the document may be filed on. Absent ⇒ none
   * (the section door carries its own in `session.ambientSessionId`).
   */
  ambientSessionId?: string | null;
  /**
   * The pod files a MODEL's draft for the person's review (a one-shot
   * `generate` run, `services/playbooks/generate-run.ts`): always a pending
   * proposal, authored by this machine marker, whatever a rule would
   * auto-approve. Requires `systemAuthor` (the section it writes is AI-owned).
   * The same three options the goal loop's proposed run uses
   * (`source: "intelligence"`, `forcePropose`, `machineAuthor`).
   */
  forReview?: { machineAuthor: `system:${string}` };
  /**
   * The playbook run that drafted this patch (a one-shot run), copied onto
   * the proposal's data as `run`: from a proposal, `GET /runs/:id` reopens
   * how the draft was made. Provenance only; nothing reads it to decide.
   */
  run?: { id: string; playbookId: string };
}

interface PatchResultCommon {
  documentId: string;
  /** The document's name before and after, when the patch renames it (`set_title`). */
  rename?: PatchRename;
  /** What changed, per section — the same preview a reviewer sees. */
  preview: SectionPreview[];
  /** Advisory: what will not render. Never a refusal. `null` = could not be checked. */
  diagnostics: DocumentDiagnostic[] | null;
  /** Why `diagnostics` is null. */
  diagnosticsError?: string;
}

export type ApplyDocumentPatchResult =
  | (PatchResultCommon & {
      status: "applied";
      revision: number;
      version: number;
      /** Section ids an `upsert_section` replaced in place (vs appended). */
      replacedSections: string[];
      /** The content before this write. Absent when the patch only renamed the document. */
      undo?: { documentId: string; versionId: string };
      autoApprovedProposalId?: string;
    })
  | (PatchResultCommon & {
      status: "proposed";
      proposalId: string;
      proposalType: string;
      summary: string;
      reviewPath: string;
      reviewUrl: string;
      deduped?: boolean;
      /** On a whole rewrite: how to edit without one. */
      hint?: string;
    });

/** The payload a patch proposal carries (and `applyApprovedDocumentPatch` reads). */
export interface DocumentPatchProposalData {
  documentId: string;
  sessionId?: string;
  ops: DocumentPatchOp[];
  baseRevision: number;
  /** The checkpoint at filing — read only by readers that predate revisions. */
  baseVersion: number;
  /**
   * The checkpoint row holding the document as the edit was drafted on it
   * (`draft-merge.ts`): an approval after the document moved merges the edit
   * with what was written since, line by line, instead of refusing it.
   * Absent on a page, and on proposals filed before it was recorded.
   */
  [DRAFT_BASE_FIELD]?: string;
  preview: SectionPreview[];
  /** `null` = the check could not run (`diagnosticsError` says why). */
  diagnostics: DocumentDiagnostic[] | null;
  diagnosticsError?: string;
  allowRemovingEmbeds: boolean;
  /** The rename the ops make (`set_title`), as drafted — what a reviewer is shown. */
  rename?: PatchRename;
  /** Section stamps: the author written onto sections, and the session state. */
  author: string;
  sessionState?: string;
  systemAuthor?: string;
  /** The playbook run that drafted it (`ApplyDocumentPatchInput.run`). */
  run?: { id: string; playbookId: string };
}

function parseOps(ops: unknown): DocumentPatchOp[] {
  const parsed = DocumentPatchOpsSchema.safeParse(ops);
  if (!parsed.success) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Invalid document patch ops: ${parsed.error.issues.map((i) => `${i.path.join(".") || "ops"}: ${i.message}`).join("; ")}`,
    });
  }
  return parsed.data;
}

/**
 * ONE TITLE (founder 2026-10-19): a whole-body replace that opens with a
 * heading equal to the document's NAME is stored without it — the name is the
 * title, printed once. Applied to the ops BEFORE the preview and the gate, so
 * what a person reviews is what lands (the proposal stores these ops). Never
 * renames the document, never touches a heading that differs from its name;
 * section and text ops are the writer's own targeted edits and pass as sent.
 */
function withoutTitleHeading(
  ops: DocumentPatchOp[],
  title: string
): DocumentPatchOp[] {
  return ops.map((op) =>
    op.op === "replace_all"
      ? { ...op, content: bodyWithoutTitleHeading(op.content, title) }
      : op
  );
}

function writerOf(input: {
  userId: string;
  agentUserId: string | null;
  systemAuthor: string | null;
  sessionState?: string;
  refresher?: string | null;
  authorName?: string;
}): PatchWriter {
  return {
    isMachine: Boolean(input.agentUserId) || Boolean(input.systemAuthor),
    author: input.agentUserId ?? input.systemAuthor ?? input.userId,
    ...(input.sessionState ? { sessionState: input.sessionState } : {}),
    ...(input.refresher ? { refresher: input.refresher } : {}),
    ...(input.authorName ? { authorName: input.authorName } : {}),
  };
}

/**
 * An agent's name as people read it ("Claude Code"), stamped on the sections
 * it writes so their time mark says who wrote them. A failed read stamps no
 * name (the mark then says "AI"): a name is never worth refusing a write.
 */
async function agentNameOf(
  agentUserId: string | null
): Promise<string | undefined> {
  if (!agentUserId) return undefined;
  try {
    const [row] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, agentUserId))
      .limit(1);
    return row?.name?.trim() || undefined;
  } catch (err) {
    logger.warn(
      { err, agentUserId },
      "could not read the agent's name for a section stamp"
    );
    return undefined;
  }
}

function checkpointMessage(
  ops: readonly DocumentPatchOp[],
  approved: boolean
): string {
  const suffix = approved ? " (approved)" : "";
  if (ops.length === 1 && ops[0]!.op === "upsert_section") {
    return `Section "${ops[0]!.title.trim()}" written${suffix}`;
  }
  return `Document edited${suffix}`;
}

/** Said to an agent whose whole rewrite was filed for review. */
const WHOLE_REWRITE_HINT =
  "An edit that rewrites more than half of this document waits for review. To keep it current, send only what changed: upsert_section, replace_text on one passage, or replace_block on an HTML page. Those apply at once when the person's rules allow.";

export async function applyDocumentPatch(
  input: ApplyDocumentPatchInput
): Promise<ApplyDocumentPatchResult> {
  const parsedOps = parseOps(input.ops);
  const agentUserId = input.agentUserId ?? null;
  const systemAuthor = agentUserId ? null : (input.systemAuthor ?? null);

  // 1. The document, as the caller may edit it.
  if (!input.session) {
    await loadEditableDocument(input.userId, input.documentId);
  }
  const doc = await loadPatchDocument(input.documentId);
  if (hasPageOnlyOp(parsedOps) && doc.type !== "html") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        'replace_block edits a block of an HTML page (a `type: "html"` document); this document is not one. Use upsert_section or replace_text.',
    });
  }
  // The name the document will carry, so the one-title rule strips a heading
  // equal to the NEW name when a patch renames and rewrites together.
  const rename = resolvePatchTitle(doc.title, parsedOps);
  let ops = withoutTitleHeading(parsedOps, rename?.after ?? doc.title);
  // Scope / refresher: read and floored (as the principal) before the gate.
  const fields = await resolveDocumentScopeFields(
    resolvePatchFields(ops),
    podDocumentScopeFloor(input.userId)
  );

  // 2. The base the writer read.
  const hasReplaceAll = ops.some((op) => op.op === "replace_all");
  if (
    hasReplaceAll &&
    input.baseRevision === undefined &&
    input.baseVersion === undefined
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "replace_all rewrites the whole document, so it needs the revision you read: pass baseRevision (get_document returns it).",
    });
  }
  const base: PatchBase =
    input.baseRevision !== undefined
      ? { revision: input.baseRevision }
      : input.baseVersion !== undefined
        ? { version: input.baseVersion }
        : // Unguarded text/section ops (exact-match / by id): pin the revision
          // read HERE, so a proposal cannot apply over a later human save.
          { revision: doc.contentRevision };
  if (base.revision !== undefined) {
    assertDocumentBaseRevision(base.revision, doc.contentRevision);
  } else {
    assertDocumentBaseVersion(base.version, doc.currentVersion);
  }

  // 3. Render + floors. D4's writer half is resolved first: the bound
  // refresher's own run stamps the sections it writes (a new one included,
  // which is still reviewed below), so a later run can tell them apart.
  const refresherRun =
    !input.session &&
    (await isBoundRefresherRun({
      refreshAutomationId: doc.refreshAutomationId,
      sessionId: input.provenanceSessionId ?? null,
      userId: input.userId,
      agentUserId,
    }));
  const writer = writerOf({
    userId: input.userId,
    agentUserId,
    systemAuthor,
    sessionState: input.session?.sessionState,
    refresher: refresherRun ? doc.refreshAutomationId : null,
    authorName: await agentNameOf(agentUserId),
  });
  const baseContent = await readPatchDocumentContent(doc);
  const renderOptions = {
    writer,
    allowRemovingEmbeds: input.allowRemovingEmbeds === true,
  };
  let rendered = renderDocumentPatch(baseContent, ops, renderOptions);
  assertBodyMayChange(doc, baseContent, rendered.markdown);
  // An HTML page is at most 2 MB after an edit, as at create (review S4):
  // refused BEFORE governance, so an oversized patch is never filed.
  if (doc.type === "html") {
    const tooLarge = htmlPageSizeRefusal(rendered.markdown);
    if (tooLarge)
      throw new TRPCError({ code: "BAD_REQUEST", message: tooLarge });
  }

  // 4. Advisory diagnostics of the result.
  let diagnostics = await diagnoseForDocument(
    rendered.markdown,
    doc,
    input.userId
  );

  // 4b. The base a machine's edit is drafted on, kept as a checkpoint, so an
  // approval after the document moved can merge instead of refusing
  // (`draft-merge.ts`). A person's own patch applies now: it needs none.
  const draftBase =
    writer.isMachine && base.revision !== undefined
      ? await checkpointDraftBase(doc, base.revision)
      : undefined;

  // 5. Governance.
  const sectionOnly = isSectionOnlyPatch(ops);
  const ownSession =
    Boolean(agentUserId) &&
    !!input.session &&
    input.session.ambientSessionId === input.session.sessionId;
  const boundRefresher =
    sectionOnly &&
    refresherRun &&
    doc.refreshAutomationId !== null &&
    refresherRewritesOnlyItsSections(
      ops,
      rendered.aiSectionsBefore,
      doc.refreshAutomationId
    );
  const action = sectionOnly
    ? ownSession
      ? SESSION_NARRATIVE_ACTION
      : boundRefresher
        ? REFRESHER_SECTION_ACTION
        : SECTION_UPDATE_ACTION
    : DOCUMENT_UPDATE_ACTION;
  const workspaceId = input.session
    ? input.session.workspaceId
    : doc.workspaceId;
  const provenanceSessionId =
    input.session?.sessionId ?? input.provenanceSessionId ?? undefined;
  // The proposal's payload: read at the call, so the ops a materialized
  // question rewrote are the ones a proposal stores.
  const proposalData = (): Record<string, unknown> => {
    const data: DocumentPatchProposalData = {
      documentId: doc.id,
      ...(input.session ? { sessionId: input.session.sessionId } : {}),
      ops,
      baseRevision: base.revision ?? doc.contentRevision,
      baseVersion: doc.currentVersion,
      ...(draftBase ? { [DRAFT_BASE_FIELD]: draftBase } : {}),
      preview: rendered.previews,
      ...diagnosticsFields(diagnostics),
      allowRemovingEmbeds: input.allowRemovingEmbeds === true,
      ...(rename ? { rename } : {}),
      author: writer.author,
      ...(writer.sessionState ? { sessionState: writer.sessionState } : {}),
      ...(systemAuthor ? { systemAuthor } : {}),
      ...(input.run
        ? { run: { id: input.run.id, playbookId: input.run.playbookId } }
        : {}),
    };
    // A proposal filed against a legacy checkpoint base keeps comparing on it.
    return base.version !== undefined
      ? { ...data, baseRevision: undefined, baseVersion: base.version }
      : { ...data };
  };
  // A function: materializing a question below renders the ops again.
  // An agent's own session document (D10) and a refresher's own sections (D4)
  // are meant to be rewritten: only `replace_all` is reviewed there.
  const rewritable =
    action === SESSION_NARRATIVE_ACTION || action === REFRESHER_SECTION_ACTION;
  const rewritesWholeBody = (): boolean =>
    Boolean(agentUserId) &&
    (hasReplaceAll ||
      (!rewritable &&
        isWholeRewrite(baseContent, rendered.markdown, {
          html: doc.type === "html",
        })));
  // An agent's patch that changes a page's scripts or event handlers is always
  // reviewed (decision 4857f3a2), whichever op made the change and whatever the
  // rules say. Markdown has no page code.
  const changesCode = (): boolean =>
    Boolean(agentUserId) &&
    doc.type === "html" &&
    changesPageCode(baseContent, rendered.markdown);
  // Everything the gate reads except the subject, the action and the data:
  // shared by the dry-run check below and the real gate call.
  const gateBase = () => ({
    userId: input.userId,
    ...(agentUserId ? { agentUserId, source: "intelligence" as const } : {}),
    workspaceId: workspaceId ?? undefined,
    // An agent rewriting the whole body is always reviewed, whatever a rule
    // says: by `replace_all`, or by ops that change most of it.
    ...(changesCode()
      ? { forcePropose: true, forcedForMemberReason: "PAGE_CODE_CHANGE" }
      : rewritesWholeBody()
        ? { forcePropose: true, forcedForMemberReason: "WHOLE_REWRITE" }
        : {}),
    // A model's draft the pod files for the person: always reviewed.
    ...(!agentUserId && systemAuthor && input.forReview
      ? {
          source: "intelligence" as const,
          forcePropose: true,
          machineAuthor: input.forReview.machineAuthor,
        }
      : {}),
    ...(provenanceSessionId ? { sessionId: provenanceSessionId } : {}),
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    ...(input.sourceMessageId
      ? { sourceMessageId: input.sourceMessageId }
      : {}),
  });

  // 5b. A question DEFINITION an agent wrote (`:::synap-ask` + an `ask`) becomes
  // a real question on the author's verified session, and the ops the write
  // stores, or the proposal carries (an approval applies stored ops and never
  // materializes), hold the reference form. Filed only once every floor above
  // has passed and a dry run of governance (and the agent's proposal cap) does
  // not refuse the write (`ask-governance.ts`; no proposal is filed by it).
  // Only an agent's write: the pod's own (closing report) and a person's never are.
  // An ask block the edit carries back byte-identical (a whole-text resend of
  // a document that already holds one) is left alone: a stored block nobody
  // changed never refuses an edit and is never filed by it (review F4).
  const askOptions = {
    unchanged: unchangedAskBlocks(baseContent, rendered.markdown),
  };
  // A question buried in prose, or a pointer elsewhere for the questions, in
  // an agent's write is REFUSED before anything is filed or written
  // (`ask-nudge.ts`). A person's write, the pod's own and an HTML page never.
  if (!systemAuthor && doc.type !== "html") {
    assertNoBuriedAsk(
      Boolean(agentUserId),
      patchOpTexts(ops),
      rendered.markdown
    );
  }
  if (agentUserId && !systemAuthor && opsHoldAskDefinition(ops, askOptions)) {
    await assertQuestionMayBeFiled(
      {
        ...gateBase(),
        subjectType: "document",
        action,
        data: { ...proposalData(), id: doc.id, title: doc.title },
      },
      agentUserId
    );
    const materialized = await materializeAskDefinitionsInOps(
      ops,
      {
        userId: input.userId,
        agentUserId,
        sessionId: input.session
          ? (input.session.ambientSessionId ?? null)
          : (input.ambientSessionId ?? null),
        namedSessionId: provenanceSessionId ?? null,
      },
      askOptions
    );
    if (materialized.changed) {
      ops = materialized.ops;
      rendered = renderDocumentPatch(baseContent, ops, renderOptions);
      diagnostics = await diagnoseForDocument(
        rendered.markdown,
        doc,
        input.userId
      );
    }
    if (materialized.filed) {
      // The question's card links back to the passage (`slot.anchor`).
      await stampDocumentAskAnchors({
        documentId: doc.id,
        markdown: rendered.markdown,
        ...materialized.filed,
      });
    }
  }
  // The DOCUMENT after the edit is judged, not only the text the ops carry:
  // an op that removes the comment around a stored block makes it visible
  // (review 8). Blocks carried back unchanged are left alone; an agent's
  // definitions in the ops were filed above and are references now. Anyone
  // who cannot file a question (an unattributed key) is refused here, before
  // the gate; a person's write and the pod's own keep their bytes. An HTML
  // page is not markdown: no `:::synap-ask` renders in it.
  if (!systemAuthor && doc.type !== "html") {
    assertNoUnfiledAskDefinition(
      [rendered.markdown],
      agentUserId,
      "write",
      "edit",
      { unchanged: unchangedAskBlocks(baseContent, rendered.markdown) }
    );
  }
  const perm = await checkPermissionOrPropose({
    ...gateBase(),
    subjectType: "document",
    action,
    data: { ...proposalData(), id: doc.id, title: doc.title },
  });

  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("proposalId" in perm) {
    return {
      status: "proposed",
      documentId: doc.id,
      proposalId: perm.proposalId,
      proposalType: perm.proposalType,
      summary: perm.summary,
      reviewPath: perm.reviewPath,
      reviewUrl: perm.reviewUrl,
      ...(perm.deduped ? { deduped: true } : {}),
      ...(rename ? { rename } : {}),
      preview: rendered.previews,
      ...diagnosticsFields(diagnostics),
      ...(rewritesWholeBody() ? { hint: WHOLE_REWRITE_HINT } : {}),
    };
  }

  // Applied at once under a receipt: the sections it writes name that receipt
  // (`proposal`), as an approved request's do, so the time mark on a section
  // opens the event that wrote it. Only the stamp differs from what passed
  // the gate.
  const receiptId =
    "autoApprovedProposalId" in perm && perm.autoApprovedProposalId
      ? perm.autoApprovedProposalId
      : null;
  const written = receiptId
    ? renderDocumentPatch(baseContent, ops, {
        ...renderOptions,
        writer: { ...writer, proposal: receiptId },
      })
    : rendered;
  const applied = await writePatch({
    doc,
    base,
    baseContent,
    newContent: written.markdown,
    author: agentUserId
      ? { kind: "ai", id: agentUserId }
      : systemAuthor
        ? { kind: "system", id: systemAuthor }
        : { kind: "user", id: input.userId },
    message: checkpointMessage(ops, false),
    diagnostics,
    rename,
    fields,
    sessionId: provenanceSessionId ?? null,
    ...(receiptId ? { decision: { proposalId: receiptId } } : {}),
  });
  // The auto-approved receipt records what this write changed, so its Undo
  // puts back exactly that (decision 6c5e9642). Best-effort: the write is
  // committed; a failed stamp leaves the receipt saying it cannot be undone.
  if ("autoApprovedProposalId" in perm && perm.autoApprovedProposalId) {
    const { stampAutoApprovedCreate } =
      await import("../proposals/stamp-materialized.js");
    await stampAutoApprovedCreate({
      receiptId: perm.autoApprovedProposalId,
      record: {
        documentEdit: buildDocumentEditRecord({
          documentId: doc.id,
          before: baseContent,
          after: written.markdown,
          rename,
        }),
      },
      door: `document.${action}`,
    });
  }
  return {
    status: "applied",
    documentId: doc.id,
    revision: applied.revision,
    version: applied.version,
    replacedSections: rendered.replacedSections,
    ...(applied.undoVersionId
      ? { undo: { documentId: doc.id, versionId: applied.undoVersionId } }
      : {}),
    ...(rename ? { rename } : {}),
    preview: rendered.previews,
    ...diagnosticsFields(diagnostics),
    ...("autoApprovedProposalId" in perm && perm.autoApprovedProposalId
      ? { autoApprovedProposalId: perm.autoApprovedProposalId }
      : {}),
  };
}

// ─── A person's suggestion (filed direct) ────────────────────────────────────

/**
 * A person SUGGESTS an edit for the document's editors to accept: always a
 * proposal (`document/user_edit`, a direct door — the gate never forces a
 * person to propose to themselves), with the same payload, floors and
 * approval half as an agent patch.
 */
export async function suggestDocumentPatch(input: {
  userId: string;
  documentId: string;
  ops: DocumentPatchOp[];
  baseRevision?: number;
}): Promise<{
  proposalId: string;
  preview: SectionPreview[];
  diagnostics: DocumentDiagnostic[] | null;
  diagnosticsError?: string;
}> {
  const ops = parseOps(input.ops);
  await loadEditableDocument(input.userId, input.documentId);
  const doc = await loadPatchDocument(input.documentId);
  const rename = resolvePatchTitle(doc.title, ops);
  const baseRevision = input.baseRevision ?? doc.contentRevision;
  assertDocumentBaseRevision(baseRevision, doc.contentRevision);
  const writer = writerOf({
    userId: input.userId,
    agentUserId: null,
    systemAuthor: null,
  });
  const content = await readPatchDocumentContent(doc);
  const rendered = renderDocumentPatch(content, ops, { writer });
  assertBodyMayChange(doc, content, rendered.markdown);
  const diagnostics = await diagnoseForDocument(
    rendered.markdown,
    doc,
    input.userId
  );
  // The base it is drafted on: accepted after the document moved, it merges.
  const draftBase = await checkpointDraftBase(doc, baseRevision);
  const data: DocumentPatchProposalData = {
    documentId: doc.id,
    ops,
    baseRevision,
    baseVersion: doc.currentVersion,
    ...(draftBase ? { [DRAFT_BASE_FIELD]: draftBase } : {}),
    preview: rendered.previews,
    ...diagnosticsFields(diagnostics),
    allowRemovingEmbeds: false,
    ...(rename ? { rename } : {}),
    author: writer.author,
  };
  const { proposal } = await createEventBackedProposal({
    userId: input.userId,
    workspaceId: doc.workspaceId,
    targetType: "document",
    targetId: doc.id,
    proposalType: "user_edit",
    action: "update",
    source: "api",
    summary: buildObjectActionTitle({
      action: "update",
      objectKind: "document",
      objectName: doc.title,
    }),
    createdBy: input.userId,
    data: { source: "user", sourceId: input.userId, ...data },
  });
  if (!proposal) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "The suggestion could not be filed.",
    });
  }
  return {
    proposalId: proposal.id,
    preview: rendered.previews,
    ...diagnosticsFields(diagnostics),
  };
}

// ─── The approval half ───────────────────────────────────────────────────────

type ApprovableProposal = {
  /** The request's id: stamped as `proposal` on each section it writes. */
  id?: string;
  targetId: string;
  agentUserId: string | null;
  createdBy?: string | null;
  /** The `proposals.session_id` column: the session the patch was filed in. */
  sessionId?: string | null;
  data: unknown;
};

/**
 * The ops a proposal carries. A section proposal filed before W4b carried one
 * drafted section (`sectionId/title/body/attributes`) — read as the one
 * `upsert_section` op it always was, with its original stamps.
 */
function proposalOps(inner: Record<string, unknown>): {
  ops: DocumentPatchOp[];
  author?: string;
  sessionState?: string;
} {
  if (Array.isArray(inner.ops)) {
    return {
      ops: parseOps(inner.ops),
      ...(typeof inner.author === "string" ? { author: inner.author } : {}),
      ...(typeof inner.sessionState === "string"
        ? { sessionState: inner.sessionState }
        : {}),
    };
  }
  const attributes = inner.attributes as Record<string, unknown> | undefined;
  if (
    typeof inner.sectionId === "string" &&
    typeof inner.title === "string" &&
    typeof inner.body === "string" &&
    attributes
  ) {
    return {
      ops: parseOps([
        {
          op: "upsert_section",
          id: inner.sectionId,
          title: inner.title,
          body: inner.body,
          ...(typeof attributes.status === "string"
            ? { status: attributes.status }
            : {}),
        },
      ]),
      ...(typeof attributes.author === "string"
        ? { author: attributes.author }
        : {}),
      ...(typeof attributes.sessionState === "string"
        ? { sessionState: attributes.sessionState }
        : {}),
    };
  }
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: "Document proposal is missing its ops (or its drafted section).",
  });
}

/**
 * Apply an APPROVED document patch (or legacy section) proposal against the
 * document as it is NOW. Any movement past the base it was drafted against is
 * a CONFLICT, and every floor is re-checked; the approval dispatch records a
 * throw as the failed approval's reason, and nothing is written.
 */
export async function applyApprovedDocumentPatch(
  proposal: ApprovableProposal,
  approverUserId: string
): Promise<
  AppliedPatchWrite & {
    documentId: string;
    diagnostics: DiagnosticsOutcome;
    /** What the write changed — the approval stamps it for Undo. */
    edit: DocumentEditRecord;
  }
> {
  const inner = documentPatchPayload(proposal.data);
  const { ops, author, sessionState } = proposalOps(inner);
  const baseRevision = readProposalBaseRevision(inner);
  const baseVersion = readProposalBaseVersion(inner);
  if (baseRevision === undefined && baseVersion === undefined) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Document proposal is missing the base it was drafted against.",
    });
  }

  // The approver writes the document: their own edit floor on it, as the
  // direct save asks, whatever space the request was filed in.
  await loadEditableDocument(approverUserId, proposal.targetId);
  const doc = await loadPatchDocument(proposal.targetId);
  // The rename as DRAFTED (what the reviewer approved): the write compares
  // its `before` with the name as it is now, so a name changed since is a
  // CONFLICT, never silently overwritten.
  const drafted = inner.rename as Partial<PatchRename> | undefined;
  const rename = resolvePatchTitle(
    typeof drafted?.before === "string" ? drafted.before : doc.title,
    ops
  );
  // Re-read through the floor at approval: what was named may be gone since.
  const fields = await resolveDocumentScopeFields(
    resolvePatchFields(ops),
    podDocumentScopeFloor(approverUserId)
  );
  const draftedBase: PatchBase =
    baseRevision !== undefined
      ? { revision: baseRevision }
      : { version: baseVersion! };
  // The document moved since the edit was drafted: a text document whose
  // proposal recorded its base merges line by line with what was written
  // since (`draft-merge.ts`); anything else keeps the strict rule.
  // A base row that is gone (or names another document) leaves nothing to
  // merge from: the strict rule answers.
  const draftBase = readDraftBase(inner);
  const draftedOn =
    draftedBase.revision !== undefined &&
    draftedBase.revision !== doc.contentRevision &&
    draftBase !== undefined &&
    mergesDrafts(doc)
      ? await readDraftBaseContent(doc.id, draftBase)
      : null;
  if (draftedOn === null) {
    if (draftedBase.revision !== undefined) {
      assertDocumentBaseRevision(draftedBase.revision, doc.contentRevision);
    } else {
      assertDocumentBaseVersion(draftedBase.version, doc.currentVersion);
    }
  }

  const systemAuthor =
    typeof inner.systemAuthor === "string" ? inner.systemAuthor : null;
  const isMachine = Boolean(proposal.agentUserId) || Boolean(systemAuthor);
  // The words' author: the drafting agent, else the person who suggested them.
  const humanAuthor = proposal.createdBy ?? approverUserId;
  const refresher = (await approvedFromRefresherRun({
    refreshAutomationId: doc.refreshAutomationId,
    sessionId: proposal.sessionId ?? null,
    agentUserId: proposal.agentUserId,
  }))
    ? doc.refreshAutomationId
    : null;
  const writer: PatchWriter = {
    isMachine,
    author: author ?? proposal.agentUserId ?? systemAuthor ?? humanAuthor,
    ...(sessionState ? { sessionState } : {}),
    ...(refresher ? { refresher } : {}),
    ...(proposal.id ? { proposal: proposal.id } : {}),
  };
  // The drafting agent's name (P1c): only when the words are the agent's.
  const authorName =
    isMachine &&
    proposal.agentUserId &&
    (author ?? proposal.agentUserId) === proposal.agentUserId
      ? await agentNameOf(proposal.agentUserId)
      : undefined;
  if (authorName) writer.authorName = authorName;
  const allowRemovingEmbeds = inner.allowRemovingEmbeds === true;
  // The document as it is now: what the write compares and replaces.
  const baseContent = await readPatchDocumentContent(doc);
  let newContent: string;
  let base: PatchBase = draftedBase;
  if (draftedOn !== null) {
    // Ours: the edit as drafted, on the text it was drafted on (its floors
    // judged there, as at filing). Theirs: the document now.
    const ours = renderDocumentPatch(draftedOn, ops, {
      writer,
      allowRemovingEmbeds,
    }).markdown;
    const merge = mergeDraft(draftedOn, ours, baseContent);
    if (merge.kind === "conflict") throw draftConflictError(merge.conflicts);
    // The floors again, on the merged text against the document now: a
    // section the person took over since the edit was drafted is theirs.
    enforcePatchFloors(baseContent, merge.markdown, {
      isMachine: writer.isMachine,
      allowRemovingEmbeds,
    });
    newContent = merge.markdown;
    // Written over the document as it is now (the claim's compare-and-set
    // still refuses a write that lands in between).
    base = { revision: doc.contentRevision };
  } else {
    newContent = renderDocumentPatch(baseContent, ops, {
      writer,
      allowRemovingEmbeds,
    }).markdown;
  }
  // An agent's edit filed before the patch door filed question definitions
  // (5b in `applyDocumentPatch`) may still carry one raw: refused with the
  // fix, never written as a block nobody can answer (`ask-definition-guard`).
  // A block it carries back unchanged from the document as it is now is left
  // alone (review F4).
  assertNoUnfiledAskDefinition(
    [newContent],
    systemAuthor ? null : proposal.agentUserId,
    "approval",
    "document",
    {
      unchanged: unchangedAskBlocks(baseContent, newContent),
      // The pod's own words (a system author) are kept in any request.
      ...(systemAuthor ? { writer: "person" as const } : {}),
    }
  );
  // Re-diagnosed at approval: an embedded object may have gone since filing.
  const diagnostics = await diagnoseForDocument(
    newContent,
    doc,
    approverUserId
  );
  const applied = await writePatch({
    doc,
    base,
    baseContent,
    newContent,
    // PROVENANCE: the agent drafted the words; the approver is on the proposal.
    author: proposal.agentUserId
      ? { kind: "ai", id: proposal.agentUserId }
      : systemAuthor
        ? { kind: "system", id: systemAuthor }
        : { kind: "user", id: humanAuthor },
    message: checkpointMessage(ops, true),
    diagnostics,
    rename,
    fields,
    sessionId: proposal.sessionId ?? null,
    ...(proposal.id
      ? { decision: { proposalId: proposal.id, reviewedBy: approverUserId } }
      : {}),
  });
  return {
    ...applied,
    documentId: doc.id,
    diagnostics,
    edit: buildDocumentEditRecord({
      documentId: doc.id,
      before: baseContent,
      after: newContent,
      rename,
    }),
  };
}
