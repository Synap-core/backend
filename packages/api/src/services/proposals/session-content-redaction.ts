/**
 * REDACT AT READ — a proposal that targets a session the viewer may not read
 * (decision D1, 2026-09-26: a session's title/goal/status/progress is CONTENT).
 *
 * Session proposals copy session content into the row at WRITE time:
 * `resolveProposalTargetName` stamps its name as `data.targetName`, an update
 * carries it as `sessionName` (and a goal change its old goal), and
 * `completeFocusSession` files `{ goal, status, previousStatus,
 * sessionSummary, verificationReport }` as the proposal's data. The proposal
 * itself stays visible under its OWN rule (workspace reviewers), so the copy
 * must be withheld where it is READ — nothing is rewritten, and rows written
 * before this existed are covered by construction.
 *
 * ALLOWLIST, not denylist: for a withheld target only the structural envelope
 * survives (who filed it, which verb, which id) and the inner payload keeps
 * nothing but `id`. A new content key a producer adds tomorrow is withheld
 * without anyone remembering to list it. `targetName` becomes the vocabulary
 * placeholder. `revisionHistory` keeps who/when, never the before/patch values.
 *
 * Only a target that EXISTS and is unreadable is redacted: a proposal to START
 * a session (target not yet created) is the proposer's own content.
 *
 * A DOCUMENT target the viewer may not read is withheld the same way (finding
 * 9b7d81e1, 2026-12-03). A document edit copies the text it changes into the
 * row (`ops`, `preview` before/after per section, the undo receipt
 * `materialized.documentEdit`, the title), and the row's own floor is not the
 * document's: an edit of a document with no space is filed with no space, and
 * the list floor (`proposalUserFloor`) admits its maker and every pod admin;
 * an edit filed in a session is filed in the SESSION's space, whatever the
 * document's own. "May read the document" is the documents rule
 * (`loadReadableDocumentTitles`, the access layer's read floor), asked NOW.
 * The row's own floor (who may see or decide it) never gives the text: a person
 * who may not read the document gets the envelope, even the proposer or an
 * admin (who then cannot approve it either: applying an edit needs their edit
 * right on the document).
 *
 * A document that no longer exists is unreadable too: its row still holds the
 * text (a hard-deleted document's old edit), so it is withheld from everyone.
 * Only a create still waiting for a decision is shown to whoever the by-id
 * gate admits, since its document does not exist yet.
 *
 * A change to a ROLE's fields is withheld from who may not read the role now
 * (`role-content-redaction.ts`): its receipt holds the words before and after.
 *
 * A PROJECT proposal that names a parent the viewer may not see keeps all but
 * the parent's id (`withoutHiddenParents`, `services/projects/project-parent.ts`).
 *
 * A GOAL proposal that opens a sub-project says it in the viewer's words, with
 * only the spaces they can see (`goalHomesInWords`, `services/tracks/`); one
 * that moves to another project names it only to who sees it
 * (`goalMovesInWords`).
 *
 * Every proposal read door runs rows through this ONE function:
 * `enrichProposalsForDisplay` (tRPC list/get, Hub `GET /proposals/:id`, MCP
 * `get_proposal`), `proposals.groups`, Hub `listProposals`, MCP
 * `list_proposals`.
 */
import {
  db,
  and,
  inArray,
  drizzleSql,
  UNDECIDED_PROPOSAL_STATUSES,
  ACTS_WITH_ACCOUNT_OF_KEY,
  personalRequestOwner,
  personsOfOwners,
  AGENT_PROPOSAL_PACKAGE_MARKER,
} from "@synap/database";
import { documents, focusSessions } from "@synap/database/schema";
import { isLikelyUUID } from "@synap-core/types/proposals";
import { resolvePrivateObjectLabel } from "@synap-core/types/vocabulary";
import {
  UNOPENABLE_RECORD,
  withoutHiddenRecords,
  withoutReviewWords,
} from "./record-references.js";
import { HELD_WRITES_PROPOSAL_TYPE } from "../../utils/held-writes-pack.js";
import {
  sessionDecidableWhere,
  type SessionReader,
} from "../../access/session-visibility.js";

/** The target types a proposal uses for a focus session. */
const SESSION_TARGET_TYPES = new Set(["focus_session", "session"]);

/** The target type a proposal uses for a document. */
const DOCUMENT_TARGET_TYPE = "document";

/** A request about a record its reader may not open: neutral words only. */
export const RECORD_REQUEST_WAITS =
  "A request about a record you cannot open waits for its owner, or for somebody who may open it.";
export const RECORD_REQUEST_DECIDED =
  "A request about a record you cannot open.";

type WithheldKind = "session" | "document" | "record";

/** Envelope keys that name the REQUEST, never the session's content. */
const ENVELOPE_KEEP = [
  "requestId",
  "source",
  "sourceId",
  "targetType",
  "targetId",
  "changeType",
  "requestedEventId",
  "validatedEventId",
  "_autoApprove",
  // Why it asked (which rule, which side of the host step) — names the
  // request's governance, never the session's content.
  "_governanceDecision",
] as const;

interface RedactableRow {
  /** The proposal's id: the by-id gate that keeps a document edit's text. */
  id?: string;
  targetType: string;
  targetId: string | null;
  data: unknown;
  revisionHistory?: unknown;
  proposalType?: string | null;
  status?: string | null;
  /**
   * Its person, its space and who filed it: what decides whether it is one
   * person's (below). Required, so every door that reads it projects them; a
   * row that still comes without them is withheld (failing closed).
   */
  subjectUserId: string | null;
  workspaceId: string | null;
  createdBy: string | null;
}

/**
 * WHAT IS WITHHELD AS ONE PERSON'S (`personal-proposal-targets.ts`,
 * @synap/database), failing closed:
 *  - another person's personal request reaches a reader only as a pod
 *    admin's view of one nobody is left to decide: THAT it exists, to refuse
 *    it, never what it says;
 *  - a request read without its person, its space or its filer, that could be
 *    one person's, is withheld: the door that read it must project them (the
 *    row type requires them).
 * A request filed IN a space about a record kept elsewhere is the record
 * gate's (`record-gate.ts`): neutral words to a reader who may not open it.
 */
function isAnothersPersonal(row: RedactableRow, userId: string): boolean {
  const stamped =
    !!row.data &&
    typeof row.data === "object" &&
    Object.hasOwn(row.data, ACTS_WITH_ACCOUNT_OF_KEY);
  const projected =
    row.subjectUserId !== undefined &&
    row.workspaceId !== undefined &&
    row.createdBy !== undefined;
  const judged = {
    targetType: row.targetType,
    proposalType: row.proposalType ?? null,
    subjectUserId: row.subjectUserId ?? null,
    data: row.data,
    // Read without its space: judged as the worst case, no space.
    workspaceId: row.workspaceId ?? null,
    createdBy: row.createdBy ?? null,
  };
  const owner = personalRequestOwner(judged);
  if (owner === undefined) return false;
  if (!projected && !stamped) return true;
  return owner !== userId;
}

/**
 * Of `rows`, the personal requests that are not `userId`'s. One filed by
 * their own agent with nobody else named stands for them, as in the lists
 * (`personalRequestReadableWhere`: the viewer and their agents).
 */
async function anothersPersonalRows<R extends RedactableRow>(
  rows: readonly R[],
  userId: string
): Promise<Set<R>> {
  const candidates = rows.filter((r) => isAnothersPersonal(r, userId));
  if (candidates.length === 0) return new Set();
  const ownerOf = (r: R) =>
    r.subjectUserId !== undefined &&
    r.workspaceId !== undefined &&
    r.createdBy !== undefined
      ? personalRequestOwner({
          targetType: r.targetType,
          proposalType: r.proposalType ?? null,
          subjectUserId: r.subjectUserId,
          data: r.data,
          workspaceId: r.workspaceId,
          createdBy: r.createdBy,
        })
      : undefined;
  const owners = [
    ...new Set(
      candidates.map(ownerOf).filter((o): o is string => typeof o === "string")
    ),
  ];
  const personOf = await personsOfOwners(db, owners);
  return new Set(
    candidates.filter((r) => {
      const owner = ownerOf(r);
      return !(typeof owner === "string" && personOf.get(owner) === userId);
    })
  );
}

function pick(
  record: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (k in record) out[k] = record[k];
  return out;
}

function redactData(
  raw: unknown,
  kind: WithheldKind,
  waits = false
): Record<string, unknown> {
  const record =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const inner =
    record.data && typeof record.data === "object"
      ? (record.data as Record<string, unknown>)
      : null;
  const out = pick(record, ENVELOPE_KEEP);
  if (inner) out.data = pick(inner, ["id"]);
  else if ("id" in record) out.id = record.id;
  if (kind === "record") {
    out.targetName = UNOPENABLE_RECORD;
    out.summary = waits ? RECORD_REQUEST_WAITS : RECORD_REQUEST_DECIDED;
  } else {
    out.targetName = resolvePrivateObjectLabel(kind);
  }
  return out;
}

function redactHistory(history: unknown): unknown {
  if (!Array.isArray(history)) return history;
  return history.map((entry) =>
    entry && typeof entry === "object"
      ? {
          ...pick(entry as Record<string, unknown>, ["at", "by"]),
          before: {},
          patch: {},
        }
      : entry
  );
}

/** The session ids a proposal names as its SUBJECT (a session target). */
function targetSessionIds(
  rows: readonly Pick<RedactableRow, "targetType" | "targetId">[]
): string[] {
  return rows
    .filter((r) => SESSION_TARGET_TYPES.has(r.targetType))
    .map((r) => r.targetId)
    .filter((id): id is string => !!id && isLikelyUUID(id));
}

/**
 * The sessions a proposal belongs to: the run it was filed in (`session_id`)
 * and its subject when it targets a session. ONE definition for both gates
 * that key on "the proposal's session" — the decide gate below and the
 * comment gate (`assertProposalCommentableBy`).
 */
export function proposalSessionIds(row: {
  targetType: string;
  targetId: string | null;
  sessionId: string | null;
  proposalType?: string | null;
}): string[] {
  const ids = targetSessionIds([row]);
  if (
    row.sessionId &&
    isLikelyUUID(row.sessionId) &&
    // A held-writes pack spans every session its agent wrote in that day; a
    // `session_id` on one (packs filed before the fix carry the first write's)
    // names none of them, so it never gates the pack.
    row.proposalType !== HELD_WRITES_PROPOSAL_TYPE
  )
    ids.push(row.sessionId);
  return [...new Set(ids)];
}

/**
 * Of `ids`, those that EXIST and `reader` may not read. Two batched selects.
 * "Read" here is the DECIDE rule (`sessionDecidableWhere`): on a human door a
 * session owned by an agent the reader created counts as readable, so the
 * decide gate and the redaction keep agreeing (never redacted-but-decidable).
 */
async function unreadableSessionIds(
  ids: readonly string[],
  reader: SessionReader
): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const [existing, readable] = await Promise.all([
    db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(inArray(focusSessions.id, unique)),
    db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(inArray(focusSessions.id, unique), sessionDecidableWhere(reader))
      ),
  ]);
  const ok = new Set(readable.map((r) => r.id));
  return new Set(existing.map((r) => r.id).filter((id) => !ok.has(id)));
}

/** The session ids these rows TARGET that exist and `reader` may not read. */
export async function unreadableTargetSessionIds(
  rows: readonly Pick<RedactableRow, "targetType" | "targetId">[],
  reader: SessionReader
): Promise<Set<string>> {
  return unreadableSessionIds(targetSessionIds(rows), reader);
}

/**
 * Of `ids`, the sessions nobody chose, where a request merely FILED never
 * takes the right to decide it from anybody its target gives it to: the
 * standing Pod care sessions (`metadata.standing`) and the receipt sessions
 * the pod opens for an agent's writes that named no session
 * (`resolveOrCreateAgentProposalSession`: `kind` the receipt marker,
 * `autoOpened`). Both are written by the server only.
 */
async function sessionsNobodyChose(
  ids: readonly string[]
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        inArray(focusSessions.id, [...ids]),
        drizzleSql`(${focusSessions.metadata} ->> 'standing' = 'pod-care'
          OR (${focusSessions.metadata} ->> 'kind' = ${AGENT_PROPOSAL_PACKAGE_MARKER}
            AND ${focusSessions.metadata} ->> 'autoOpened' = 'true'))`
      )
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * THE definition of "a proposal about a session the viewer cannot read" for
 * the DECIDE gate (founder decision 2026-09-27: nobody decides what they cannot
 * read). Returns the verdict per row: true when some existing session in its
 * `proposalSessionIds` is one `reader` may not read.
 *
 * ONE exception, for a session nobody chose (founder, 24 Dec 2026, "Pod care
 * never blocks deciding"; and 1 Jan 2027 for the receipt sessions the pod
 * opens for an agent's writes): a proposal merely FILED in a person's standing
 * Pod care session, or in a receipt session, is decidable by any reviewer its
 * target gives the right to. Such a session is where those proposals wait; it
 * must not narrow who decides them (a pod skill edited by a member's agent
 * would otherwise wait for nobody). It grants no read of the session (its
 * name, room and other requests stay its person's), and a proposal ABOUT that
 * session (a session target) stays gated. A session a person chose keeps the
 * rule in full.
 *
 * Wider than redaction on purpose: redaction withholds only a session TARGET's
 * copied content, because only that row carries session content. A proposal
 * FILED in a private run (`session_id`) keeps its own content visible to its
 * reviewers, but deciding it still needs a reader of that run.
 */
export async function proposalSessionGate(
  rows: readonly {
    targetType: string;
    targetId: string | null;
    sessionId: string | null;
    proposalType?: string | null;
  }[],
  reader: SessionReader
): Promise<(row: Parameters<typeof proposalSessionIds>[0]) => boolean> {
  const unreadable = await unreadableSessionIds(
    rows.flatMap(proposalSessionIds),
    reader
  );
  const nobodyChose = await sessionsNobodyChose([...unreadable]);
  return (row) => {
    const targets = targetSessionIds([row]);
    return proposalSessionIds(row).some(
      (id) =>
        unreadable.has(id) && (!nobodyChose.has(id) || targets.includes(id))
    );
  };
}

/**
 * Of `rows`, those that target a document `userId` may not read NOW (one that
 * no longer exists counts as unreadable): the row's own floor does not give
 * the text. The one exception is a create still waiting for a decision, whose
 * document does not exist yet: whoever the by-id gate admits reads what they
 * are asked to decide. A fixed handful of batched reads per page, never one
 * per row, and none for a page with no document target. A failed read throws:
 * it is never "nothing to withhold".
 *
 * The two gates are imported where they are used: `proposal-visibility.ts`
 * imports this module, and the document read floor brings the whole access
 * layer, which the many light importers of this module do not need.
 */
async function withheldDocumentTargetRows<R extends RedactableRow>(
  rows: readonly R[],
  userId: string
): Promise<Set<R>> {
  const candidates = rows.filter(
    (r) =>
      r.targetType === DOCUMENT_TARGET_TYPE &&
      !!r.targetId &&
      isLikelyUUID(r.targetId)
  );
  if (candidates.length === 0) return new Set();
  const ids = [...new Set(candidates.map((r) => r.targetId!))];
  // Existence first, so only the documents that exist are put to the read
  // floor (a page of creates costs one read). A document that does NOT exist
  // is unreadable too, and its row still holds the text: documents are
  // hard-deleted.
  const existing = await db
    .select({ id: documents.id })
    .from(documents)
    .where(inArray(documents.id, ids));
  const exists = new Set(existing.map((r) => r.id));
  let readable = new Map<string, string>();
  if (exists.size > 0) {
    const { loadReadableDocumentTitles } =
      await import("../../utils/document-edit-access.js");
    readable = await loadReadableDocumentTitles(userId, [...exists]);
  }
  const unreadable = candidates.filter((r) => !readable.has(r.targetId!));
  if (unreadable.length === 0) return new Set();
  const waitingCreates = unreadable.flatMap((r) =>
    r.id &&
    !exists.has(r.targetId!) &&
    r.proposalType === "create" &&
    (UNDECIDED_PROPOSAL_STATUSES as readonly unknown[]).includes(r.status)
      ? [r.id]
      : []
  );
  let admitted = new Set<string>();
  if (waitingCreates.length > 0) {
    const { visibleProposalIds } =
      await import("../../utils/proposal-visibility.js");
    admitted = await visibleProposalIds(waitingCreates, userId);
  }
  return new Set(unreadable.filter((r) => !(r.id && admitted.has(r.id))));
}

/**
 * Rows unchanged, except those targeting a session `reader` may not read,
 * whose session content is withheld, and those targeting a document `reader`
 * may not read, whose document content is withheld (see module doc), and those
 * naming a record `reader` may not read (`record-gate.ts`), which keep neutral
 * words only. Order preserved.
 */
export async function redactUnreadableSessionTargets<R extends RedactableRow>(
  inputRows: R[],
  reader: SessionReader
): Promise<R[]> {
  let rows = inputRows;
  if (rows.some((r) => r.targetType === "project")) {
    // Loaded here, as the document floor below: most readers have none.
    const { withoutHiddenParents } =
      await import("../projects/project-parent.js");
    rows = await withoutHiddenParents(rows, reader.userId);
  }
  if (rows.some((r) => r.targetType === "track")) {
    const { goalHomesInWords } = await import("../tracks/goal-home-words.js");
    rows = await goalHomesInWords(rows, reader.userId);
    const { goalMovesInWords } = await import("../tracks/goal-move-words.js");
    rows = await goalMovesInWords(rows, reader.userId);
  }
  // Loaded here, as the document floor: it brings the access layer.
  const { recordGate } = await import("./record-gate.js");
  const roles = rows.some(
    (r) => r.targetType === "facet" || r.targetType === "entity_facet"
  )
    ? await import("./role-content-redaction.js")
    : null;
  const anothers = await anothersPersonalRows(rows, reader.userId);
  const [hidden, hiddenDocumentRows, records, hiddenRoleRows] =
    await Promise.all([
      unreadableTargetSessionIds(rows, reader),
      withheldDocumentTargetRows(rows, reader.userId),
      recordGate(rows, reader.userId),
      roles?.rowsOfUnreadableRoles(rows, reader.userId) ?? new Set<R>(),
    ]);
  if (
    anothers.size === 0 &&
    hidden.size === 0 &&
    hiddenDocumentRows.size === 0 &&
    records.withheld.size === 0 &&
    records.partly.size === 0 &&
    hiddenRoleRows.size === 0
  )
    return rows;
  const redact = (row: R, kind: WithheldKind): R => ({
    ...row,
    data: redactData(
      row.data,
      kind,
      (UNDECIDED_PROPOSAL_STATUSES as readonly unknown[]).includes(row.status)
    ),
    ...("revisionHistory" in row
      ? { revisionHistory: redactHistory(row.revisionHistory) }
      : {}),
    // What reviewers wrote about a record is about the record.
    ...(kind === "record" ? withoutReviewWords(row) : {}),
  });
  // It creates things and points at a record the reader may not open: that
  // record alone is left unnamed.
  const withoutNaming = (row: R, ids: ReadonlySet<string>): R => ({
    ...row,
    data: withoutHiddenRecords(row.data, ids),
    ...withoutReviewWords(row),
    ...("revisionHistory" in row
      ? { revisionHistory: redactHistory(row.revisionHistory) }
      : {}),
  });
  return rows.map((row) =>
    anothers.has(row)
      ? redact(row, "record")
      : row.targetId && hidden.has(row.targetId)
        ? redact(row, "session")
        : hiddenDocumentRows.has(row)
          ? redact(row, "document")
          : records.withheld.has(row)
            ? redact(row, "record")
            : roles && hiddenRoleRows.has(row)
              ? {
                  ...row,
                  data: roles.withoutRoleWords(row.data, (r) =>
                    pick(r, ENVELOPE_KEEP)
                  ),
                  ...withoutReviewWords(row),
                  ...("revisionHistory" in row
                    ? { revisionHistory: redactHistory(row.revisionHistory) }
                    : {}),
                }
              : records.partly.has(row)
                ? withoutNaming(row, records.partly.get(row)!)
                : row
  );
}
