/**
 * Document EDIT RIGHTS: the one predicate for update, propose, versions and
 * restore (founder decision D-gov, 2026-09-25: edit rights follow the document's
 * own floor).
 *
 * Two gates, both from the access layer and never hand-rolled:
 *   1. READ FLOOR: the document must be visible through the registered
 *      `documents` VisibilityRule (`scopedDb`). That covers owner, workspace
 *      membership and exposure (project) membership. An invisible document
 *      answers NOT_FOUND, so a non-member cannot probe for ids.
 *   2. WRITE FLOOR on the LOADED row's scope, never a request-supplied one:
 *      - workspace document → an editor+ member of that workspace
 *        (`assertWorkspaceWrite`);
 *      - pod-wide (NULL workspace) document → its owner (`assertWorkspaceWrite`);
 *      - a document whose ENTITY is filed into a project (the entity carries
 *        the `belongs_to_project` edge; the document is its body via
 *        `entities.document_id` — the same shape the read floor follows) → also
 *        an editor+ member of that project, unless the seat they hold in the
 *        document's or the project's space only views (`onlyViewsAt`). `visible_to` (client portal)
 *        exposure stays read-only, and a `guest` project role never edits
 *        (its base does not write);
 *      - a pod-wide document that is the body of a POD-SHARED entity (a
 *        document follows its entity — founder decision 2026-09-25) → also a
 *        pod member with a writing pod role. Evaluated with the SAME predicate
 *        the read floor uses (`podSharedDocumentWhere`). A standalone pod-wide
 *        document stays owner-only;
 *      - a pod-wide document that is the body of a live entity STORED in a
 *        space (a part follows its whole, founder decision 22226da5,
 *        2026-11-09) → also an editor+ member of that space: the entity's own
 *        write floor, as the read floor admits its readers
 *        (`spaceEntityBodyDocumentWhere`). Bodies are filed in their entity's
 *        space now; this covers the ones left pod-wide (an entity moved into a
 *        space after its body was written).
 *
 * Before this, update/versions/restore/propose were owner-only while reads were
 * member-level: a workspace member could open a shared document, type, and have
 * every save 404.
 *
 * Reading history (`listVersions`, `getVersionPreview`) is a READ: gate 1 only.
 *
 * A document OWNED BY A VIEW (a whiteboard / canvas: `views.document_id`)
 * also takes its view's floor, as a widening of both gates: readable when the
 * view is readable (the registered `views` VisibilityRule), editable when the
 * view is writable (`assertWorkspaceWrite` on the VIEW row — the same ladder
 * as `assertViewAccess(view, …, "write")`: editor+ of the view's workspace, or
 * the owner of a pod-wide view) — plus, for a project's own board, the
 * project's writing members (`project-board.ts`). The view IS the document's
 * owner there, and
 * canvas documents created before 2026-02-24 (`views.create` inserted them
 * without `workspace_id` until ea3a1d62; no backfill migration exists) carry a
 * NULL workspace while their view carries one. Without this branch those
 * boards were unreachable for every workspace member but their creator.
 *
 * A SESSION'S REPORT (`getOrCreateSessionDocument`) also opens for whoever
 * reads its session (decision 05edbb30), by its own id: a READ, gate 1 only.
 *
 * The realtime (Yjs) room gate consumes THIS file through the
 * `@synap/api/document-access` entry (`resolveDocumentRoomAccess`), so a room
 * and a save can never disagree about who may write.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  inArray,
  isNull,
  isNotNull,
  documents,
  entities,
  relations,
  liveRelationWhere,
  projectMembers,
  podMembers,
  livePodMemberWhere,
  views,
  getWorkspaceMembership,
  membershipHolderIds,
  getActingAgentUserId,
  getRequestGrant,
} from "@synap/database";
import { AccessContext, scopedDb } from "../access/index.js";
import { runWithPersonGrantOf } from "../access/person-grant.js";
import { sessionReportReadableWhere } from "../access/session-visibility.js";
// The access index registers the object-room floors
// (`utils/object-room-floors.ts`). The realtime server reaches channel
// visibility through THIS entry (`@synap/api/document-access`), so a
// document's room is joinable by exactly its readers there too.
import { assertWorkspaceWrite } from "./workspace-write-access.js";
import { teamRoleWriteDenial } from "./team-role-write-check.js";
import {
  BELONGS_TO_PROJECT,
  EXPOSURE_RELATION_TYPES,
  GUEST_PROJECT_ROLE,
  VISIBLE_TO,
  podSharedDocumentWhere,
} from "./project-scope.js";
import {
  isProjectBoard,
  holdsProjectRole,
  isProjectBoardEditor,
  onlyViewsAt,
} from "./project-board.js";

/**
 * Pod roles that may change a pod-shared document. Pod roles today are
 * `owner | admin | member` — there is no read-only pod tier, so every role
 * writes. An allowlist, not a denylist: a read-only role added later (a guest)
 * is excluded until someone decides otherwise.
 */
const POD_WRITE_ROLES = ["owner", "admin", "member"];

/** A documents row as the API reads it: never `workingState` (the live room's Y.Doc) nor `structure` (`scopedDb` leaves them out). */
export type DocumentRow = Omit<
  typeof documents.$inferSelect,
  "workingState" | "structure"
>;
type ViewRow = typeof views.$inferSelect;

/**
 * Why a reader may not edit — a MACHINE code the surface maps to its own copy
 * (a sentence, so it stays local to the UI, not in the vocabulary). Only codes
 * the gate below can actually produce:
 *   - `view_only`       — the caller holds a workspace or project membership
 *                         that reaches the document, but its role does not
 *                         write (workspace viewer; project viewer / guest,
 *                         including a `visible_to` portal guest);
 *   - `not_member`      — a workspace document seen without any such
 *                         membership (e.g. a pod-visible workspace);
 *   - `not_owner`       — a personal pod-wide document owned by someone else;
 *   - `pod_shared_read` — the body of a pod-shared entity, and the caller's pod
 *                         role is not in POD_WRITE_ROLES (no such role exists
 *                         today: reserved for a read-only pod tier).
 */
export const DOCUMENT_EDIT_REASONS = [
  "view_only",
  "not_member",
  "not_owner",
  "pod_shared_read",
] as const;
export type DocumentEditReason = (typeof DOCUMENT_EDIT_REASONS)[number];

export type DocumentEditVerdict =
  | { allowed: true; reason: null }
  | { allowed: false; reason: DocumentEditReason };

/** The gate's FORBIDDEN verdict, carrying WHY. */
class DocumentEditDenied extends TRPCError {
  constructor(
    readonly reason: DocumentEditReason,
    message = "You cannot edit this document."
  ) {
    super({ code: "FORBIDDEN", message });
  }
}

/** Gate 1: the document as the caller may see it, or NOT_FOUND. */
export async function loadReadableDocument(
  userId: string,
  documentId: string
): Promise<DocumentRow> {
  const doc = await scopedDb(
    AccessContext.operator({ userId })
  ).findFirst<DocumentRow>(documents, { where: eq(documents.id, documentId) });
  if (doc) return doc;
  // A view-owned document is readable when its view is (the `views` rule).
  const view = await scopedDb(
    AccessContext.operator({ userId })
  ).findFirst<ViewRow>(views, { where: eq(views.documentId, documentId) });
  const owned = view
    ? await db.query.documents.findFirst({
        columns: { workingState: false, structure: false },
        // A deleted document is no one's: the scoped read above hides it, and
        // so does this widening.
        where: and(eq(documents.id, documentId), isNull(documents.deletedAt)),
      })
    : undefined;
  if (owned) return owned;
  // A session's report opens at its own link for whoever reads the session.
  const report = await db.query.documents.findFirst({
    columns: { workingState: false, structure: false },
    where: and(
      eq(documents.id, documentId),
      isNull(documents.deletedAt),
      sessionReportReadableWhere(documents.id, reportReader(userId))
    ),
  });
  if (!report) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Document not found" });
  }
  return report;
}

/**
 * Who asks for a session's report: the person themselves reads a session they
 * take part in; an agent or an app reads only its own person's sessions, as on
 * the session doors (`rosterReadFor`).
 */
const reportReader = (userId: string) => ({
  userId,
  roster: !getActingAgentUserId() && !getRequestGrant(),
});

/**
 * Gate 1 for MANY documents in one go: the title of each of `documentIds` the
 * caller may see, by id (an id it cannot see, or that does not exist, is
 * absent). The same rule as {@link loadReadableDocument}, read in at most
 * four queries whatever the count: the scoped documents read, then among the
 * rest the sessions' reports and the view-owned documents (readable when their
 * session or their view is).
 */
export async function loadReadableDocumentTitles(
  userId: string,
  documentIds: readonly string[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(documentIds)];
  if (ids.length === 0) return out;
  const access = scopedDb(AccessContext.operator({ userId }));
  const direct = await access.findMany<{ id: string; title: string }>(
    documents,
    {
      where: inArray(documents.id, ids),
      columns: { id: true, title: true },
    }
  );
  for (const d of direct) out.set(d.id, d.title);
  const notDirect = ids.filter((id) => !out.has(id));
  if (notDirect.length === 0) return out;
  const reports = await db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .where(
      and(
        inArray(documents.id, notDirect),
        isNull(documents.deletedAt),
        sessionReportReadableWhere(documents.id, reportReader(userId))
      )
    );
  for (const d of reports) out.set(d.id, d.title);
  const rest = notDirect.filter((id) => !out.has(id));
  if (rest.length === 0) return out;
  const owning = await access.findMany<{ documentId: string | null }>(views, {
    where: inArray(views.documentId, rest),
    columns: { documentId: true },
  });
  const viaView = [
    ...new Set(owning.flatMap((v) => (v.documentId ? [v.documentId] : []))),
  ];
  if (viaView.length === 0) return out;
  const owned = await db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .where(and(inArray(documents.id, viaView), isNull(documents.deletedAt)));
  for (const d of owned) out.set(d.id, d.title);
  return out;
}

/** The view that owns this document (a canvas), if any — unscoped. */
async function owningView(documentId: string): Promise<ViewRow | undefined> {
  return db.query.views.findFirst({ where: eq(views.documentId, documentId) });
}

/**
 * May `userId` write the VIEW that owns this document? The view write floor:
 * `assertWorkspaceWrite` on the view row (editor+ of its workspace, or the
 * owner of a pod-wide view). Only its FORBIDDEN verdict reads as `false`.
 */
async function isViewWriterOf(
  userId: string,
  view: ViewRow | undefined
): Promise<boolean> {
  if (!view) return false;
  try {
    await assertWorkspaceWrite(db, userId, {
      workspaceId: view.workspaceId,
      ownerId: view.userId,
    });
    return true;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
}

/**
 * Gate 2 on an already-loaded (readable) row: resolves when the caller may
 * change its content or history, throws FORBIDDEN (a `DocumentEditDenied`
 * carrying the reason) when they may not. Any other failure (a failed
 * membership read) propagates as itself.
 */
async function assertDocumentEditable(
  userId: string,
  doc: DocumentRow
): Promise<void> {
  await assertDocumentFloor(userId, doc);
  // The person's TEAM ROLE answers too, in the words of its refusal: a role
  // that names documents lists `document.update`. One that names none follows
  // its base, which the floor above already enforced. Read as `view_only`:
  // the role does not let this person write.
  const roleDenied = await teamRoleWriteDenial(userId, {
    subjectType: "document",
    action: "update",
    workspaceId: doc.workspaceId,
    data: { id: doc.id },
  });
  if (roleDenied) throw new DocumentEditDenied("view_only", roleDenied);
}

/** The write floor of the document's own scope (see `assertDocumentEditable`). */
async function assertDocumentFloor(
  userId: string,
  doc: DocumentRow
): Promise<void> {
  try {
    await assertWorkspaceWrite(db, userId, {
      workspaceId: doc.workspaceId,
      ownerId: doc.userId,
    });
  } catch (err) {
    // Only a FORBIDDEN verdict can be widened by project membership; any other
    // failure (a failed membership read) propagates as itself.
    if (!(err instanceof TRPCError && err.code === "FORBIDDEN")) throw err;
    const bodySpaces =
      doc.workspaceId === null ? await bodyEntitySpaces(doc.id) : [];
    // A project gives no more than the seat held in the document's own space.
    const spaces = doc.workspaceId ? [doc.workspaceId] : bodySpaces;
    if (
      !(await onlyViewsOneOf(userId, spaces)) &&
      (await isProjectMemberOf(userId, doc.id, true))
    )
      return;
    const view = await owningView(doc.id);
    if (await isViewWriterOf(userId, view)) return;
    // A project's own board is drawn on by the project's members.
    if (view && (await isProjectBoardEditor(userId, view))) return;
    // A part follows its whole: a pod-wide body of an entity stored in a
    // space is saved by that space's writers, as the entity is.
    if (await isWriterOfAnySpace(userId, bodySpaces)) return;
    const podShared =
      doc.workspaceId === null && (await isPodSharedDocument(userId, doc.id));
    if (podShared && (await hasPodWriteRole(userId))) return;
    throw new DocumentEditDenied(
      await denialReason(userId, doc, podShared, view, bodySpaces)
    );
  }
}

/**
 * The spaces of the live entities this document is the body of
 * (`entities.document_id`) that are stored in a space. Unscoped: the caller
 * already passed the read floor, and only the write floor is decided here.
 */
async function bodyEntitySpaces(documentId: string): Promise<string[]> {
  const rows = await db
    .select({ workspaceId: entities.workspaceId })
    .from(entities)
    .where(
      and(
        eq(entities.documentId, documentId),
        isNull(entities.deletedAt),
        isNotNull(entities.workspaceId)
      )
    );
  return [
    ...new Set(
      rows.flatMap((r: { workspaceId: string | null }) =>
        r.workspaceId ? [r.workspaceId] : []
      )
    ),
  ];
}

/** Does the seat `userId` holds in one of `spaces` only let them view? */
async function onlyViewsOneOf(
  userId: string,
  spaces: readonly string[]
): Promise<boolean> {
  for (const workspaceId of spaces)
    if (await onlyViewsAt(userId, { workspaceId })) return true;
  return false;
}

/** Is `userId` a writer (`assertWorkspaceWrite`) of one of `spaces`? */
async function isWriterOfAnySpace(
  userId: string,
  spaces: readonly string[]
): Promise<boolean> {
  for (const workspaceId of spaces) {
    try {
      await assertWorkspaceWrite(db, userId, { workspaceId });
      return true;
    } catch (err) {
      if (!(err instanceof TRPCError && err.code === "FORBIDDEN")) throw err;
    }
  }
  return false;
}

/** Which reading path the caller holds, for a denied edit (see the codes). */
async function denialReason(
  userId: string,
  doc: DocumentRow,
  podShared: boolean,
  view: ViewRow | undefined,
  bodySpaces: readonly string[] = []
): Promise<DocumentEditReason> {
  if (podShared) return "pod_shared_read";
  // A view-owned document answers for its view's workspace when it has none,
  // a pod-wide body for its entity's space.
  const workspaceId =
    doc.workspaceId ?? view?.workspaceId ?? bodySpaces[0] ?? null;
  if (workspaceId && (await getWorkspaceMembership(db, workspaceId, userId))) {
    return "view_only";
  }
  if (await isProjectMemberOf(userId, doc.id, false)) return "view_only";
  // A reader of a project's board whose role does not write.
  if (view && isProjectBoard(view)) return "view_only";
  return workspaceId ? "not_member" : "not_owner";
}

/** Gates 1 + 2: the document, if the caller may change its content or history. */
export async function loadEditableDocument(
  userId: string,
  documentId: string
): Promise<DocumentRow> {
  const doc = await loadReadableDocument(userId, documentId);
  await assertDocumentEditable(userId, doc);
  return doc;
}

/**
 * May the caller edit this (readable) document, and if not, why? The SAME
 * gate `loadEditableDocument` enforces, as a verdict for the reader
 * (`documents.get` → `canEdit` + `editReason`), so the surface never offers an
 * edit the write would refuse. EMPTY ≠ FAILED: only the FORBIDDEN verdict is
 * `allowed: false`; a failed membership read throws, never reads as "cannot
 * edit".
 */
export async function canEditDocument(
  userId: string,
  doc: DocumentRow
): Promise<DocumentEditVerdict> {
  try {
    await assertDocumentEditable(userId, doc);
    return { allowed: true, reason: null };
  } catch (err) {
    if (err instanceof DocumentEditDenied) {
      return { allowed: false, reason: err.reason };
    }
    throw err;
  }
}

/**
 * The realtime (Yjs) room floor for one document: `edit` when the caller may
 * change it (`canEditDocument`), `read` when they may only see it (gate 1),
 * `none` when it is invisible to them or does not exist. The realtime server
 * calls this — never a copy of it. A failed read throws, and the room gate
 * then refuses (fail closed).
 */
export async function resolveDocumentRoomAccess(
  userId: string,
  documentId: string
): Promise<"edit" | "read" | "none"> {
  let doc: DocumentRow;
  try {
    // The realtime server asks outside any request: the person's team roles
    // (0597) are entered here, so a record's body a role hides opens no room.
    doc = await runWithPersonGrantOf(userId, () =>
      loadReadableDocument(userId, documentId)
    );
  } catch (err) {
    if (err instanceof TRPCError && err.code === "NOT_FOUND") return "none";
    throw err;
  }
  // A released-only reader (project guest) never joins the live room: it
  // carries the working draft, which a guest does not read.
  if (await isReleasedOnlyReader(userId, doc)) return "none";
  return (await canEditDocument(userId, doc)).allowed ? "edit" : "read";
}

/**
 * Does `userId` read this document ONLY as a project GUEST (a person-share or
 * share-by-email: `project_members.role = 'guest'` plus a `visible_to` edge)?
 * Such a reader sees RELEASED versions only, never drafts: a guest is shown
 * what the owner chose to release. Any other way to the document (owner,
 * workspace or body-space member, a non-guest project role, a pod-shared
 * body) keeps today's full read. Fails closed: a failed read throws.
 */
export async function isReleasedOnlyReader(
  userId: string,
  doc: Pick<DocumentRow, "id" | "userId" | "workspaceId">
): Promise<boolean> {
  if (doc.userId === userId) return false;
  const exposure = await db
    .select({ role: projectMembers.role, edge: relations.type })
    .from(entities)
    .innerJoin(
      relations,
      and(
        eq(relations.sourceEntityId, entities.id),
        inArray(relations.type, [...EXPOSURE_RELATION_TYPES]),
        liveRelationWhere()
      )
    )
    .innerJoin(
      projectMembers,
      eq(projectMembers.projectId, relations.targetEntityId)
    )
    .where(
      and(
        eq(entities.documentId, doc.id),
        isNull(entities.deletedAt),
        inArray(projectMembers.userId, membershipHolderIds(userId))
      )
    );
  const viaGuestShare = exposure.some(
    (r: { role: string | null; edge: string }) =>
      r.role === GUEST_PROJECT_ROLE && r.edge === VISIBLE_TO
  );
  if (!viaGuestShare) return false;
  // Another path in (a NULL role counts as a member, as the floor does).
  if (
    exposure.some((r: { role: string | null }) => r.role !== GUEST_PROJECT_ROLE)
  )
    return false;
  const view = await owningView(doc.id);
  const bodySpaces =
    doc.workspaceId === null ? await bodyEntitySpaces(doc.id) : [];
  for (const workspaceId of [
    doc.workspaceId ?? view?.workspaceId ?? null,
    ...bodySpaces,
  ]) {
    if (workspaceId && (await getWorkspaceMembership(db, workspaceId, userId)))
      return false;
  }
  if (doc.workspaceId === null && (await isPodSharedDocument(userId, doc.id)))
    return false;
  return true;
}

/**
 * Is `userId` a member of a project this document's ENTITY is exposed to,
 * holding a role whose base writes (`writing`; false = any role)? Edges carry entity ids only, so
 * the document is reached through `entities.document_id` — the same join the
 * read floor uses (`exposureDocumentWhere`). Joining
 * `relations.source_entity_id` to the document id directly (the old shape)
 * matched nothing a writer produces.
 *
 * With `writing` (the edit check) only `belongs_to_project` counts: `visible_to`
 * (client portal) exposure stays read-only whatever the role. With `false` (the
 * denial reason) every exposure edge the read floor admits counts.
 */
async function isProjectMemberOf(
  userId: string,
  documentId: string,
  writing: boolean
): Promise<boolean> {
  const rows = await db
    .selectDistinct({ projectId: projectMembers.projectId })
    .from(entities)
    .innerJoin(
      relations,
      and(
        eq(relations.sourceEntityId, entities.id),
        writing
          ? eq(relations.type, BELONGS_TO_PROJECT)
          : inArray(relations.type, [...EXPOSURE_RELATION_TYPES]),
        liveRelationWhere()
      )
    )
    .innerJoin(
      projectMembers,
      eq(projectMembers.projectId, relations.targetEntityId)
    )
    .where(
      and(
        eq(entities.documentId, documentId),
        isNull(entities.deletedAt),
        inArray(projectMembers.userId, membershipHolderIds(userId))
      )
    );
  if (!writing) return rows.length > 0;
  // The seat's team role decides, by its base (`holdsProjectRole`).
  for (const { projectId } of rows)
    if (await holdsProjectRole(userId, projectId, "write")) return true;
  return false;
}

/**
 * Is this pod-wide document the body of a pod-shared entity, as `userId` sees
 * it? The share test is `podSharedDocumentWhere` — the read floor's own branch
 * — so read and write cannot disagree about sharing.
 */
async function isPodSharedDocument(
  userId: string,
  documentId: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.id, documentId),
        isNull(documents.deletedAt),
        podSharedDocumentWhere(documents.workspaceId, documents.id, userId)
      )
    )
    .limit(1);
  return Boolean(row);
}

/** Does `userId` hold a writing pod role? */
async function hasPodWriteRole(userId: string): Promise<boolean> {
  const [member] = await db
    .select({ podRole: podMembers.podRole })
    .from(podMembers)
    .where(
      and(
        livePodMemberWhere(userId),
        inArray(podMembers.podRole, POD_WRITE_ROLES)
      )
    )
    .limit(1);
  return Boolean(member);
}
