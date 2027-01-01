/**
 * A request that CREATES things (a capture, an import, a plan, one new record)
 * may only point at a record its reader may not open: a link to it, the
 * subject of a session, a possible twin. Then the request stays theirs to read
 * and decide, and that record alone is left unnamed.
 *
 * What the request MAKES is shown exactly as it will be made, also where its
 * own title or fields hold the hidden record's name: nobody approves a text
 * that differs from what is created. The record's own line and what is noted
 * about it say "a record you cannot open". Text written ABOUT the request (its
 * summary, its reasons, reviewers' comments) can say anything about the record
 * under any name, so all of it is left out: no name is searched for.
 *
 * WHAT IS APPLIED WAS SHOWN: a request that would apply something this reader
 * was not shown is not theirs to decide
 * ({@link changesHiddenRecord}, {@link partsNotShown}). Every part
 * of a stored request is either shown whole, or known to be only a description
 * of it; a part nobody listed counts as applied and unshown.
 * Pure: which ids to leave out is decided by `record-gate.ts`.
 */
import { isUuid } from "@synap-core/types/property-render";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";

export const UNOPENABLE_RECORD = "a record you cannot open";
/** In place of the summary of a request that points at one. */
export const POINTS_AT_HIDDEN = "It also names a record you cannot open.";

/** In place of what a reviewer wrote: that there is something, never what. */
export const REVIEW_WORDS_LEFT_OUT =
  "There is a note here. It is about a record you cannot open.";

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : null;
const isHidden = (v: unknown, ids: ReadonlySet<string>): boolean =>
  typeof v === "string" && ids.has(v.toLowerCase());

/** What a hidden record's operation keeps: which one it is, never what it says. */
const OP_KEEPS = new Set([
  "op",
  "ref",
  "profileSlug",
  "entityId",
  "existingEntityId",
  "entityRef",
  "sessionRef",
  "sessionId",
  "projectId",
  "projectRef",
]);

/** The keys that hold words about the record an object names by id. */
const SAYS =
  /title|name|label|summary|preview|description|text|content|value|reason|claim/i;

/** The operations of a request, or null when it is no set. */
export function operationsOf(data: unknown): Bag[] | null {
  const ops = bag(data)?.operations;
  return Array.isArray(ops) && ops.length > 0
    ? ops.map((op) => bag(op) ?? {})
    : null;
}

/** The record each operation made, once applied (`materialized.byOp`). */
function madeBy(data: unknown, op: Bag, index: number): unknown {
  const byOp = bag(bag(bag(data)?.materialized)?.byOp);
  if (!byOp) return undefined;
  const key = typeof op.ref === "string" ? op.ref : `$op${index}`;
  return bag(byOp[key])?.entityId;
}

/** The record an operation is ABOUT: what it says is that record's content. */
function aboutHidden(
  data: unknown,
  op: Bag,
  index: number,
  ids: ReadonlySet<string>
): boolean {
  return (
    (op.op === "create_entity" && isHidden(op.existingEntityId, ids)) ||
    ((op.op === "update_entity" || op.op === "create_document") &&
      isHidden(op.entityId, ids)) ||
    isHidden(madeBy(data, op, index), ids)
  );
}

/** Where a new thing's own title is written, whole. */
const OWN_TITLE = new Set(["title", "name", "targetName"]);

/** The titles of the things the request makes itself. */
function ownTitles(data: unknown, ids: ReadonlySet<string>): Set<string> {
  const ops = operationsOf(data);
  const made = ops
    ? ops.filter((op, index) => !aboutHidden(data, op, index, ids))
    : [bag(bag(data)?.data) ?? {}];
  return new Set(
    made
      .flatMap((x) => [x.title, x.name])
      .filter((t): t is string => typeof t === "string")
      .map((t) => t.trim().toLowerCase())
  );
}

/** Parts shown as they are: ids, switches, and what an approval replays. */
const SHOWN_WHOLE = new Set([
  "requestId",
  "source",
  "sourceId",
  "workspaceId",
  "projectId",
  "projectPlacement",
  "targetType",
  "targetId",
  "changeType",
  "correlationId",
  "requestedEventId",
  "validatedEventId",
  "authorshipMode",
  "expectedLabel",
  "expectedKey",
  "graphSource",
  "idempotencyKey",
  "sourceRootId",
  "sourceDocumentIds",
  "proposedIdentityResolutionByRef",
  "bindings",
  // The file that is attached to what is made; the source kept in step.
  "sourceFile",
  "connectionSync",
  "playbookId",
  "replanOf",
  "replanFor",
  // The pod's own marks on the row.
  "sessionSource",
  "sessionBoundBy",
  "sessionBindPending",
  "supersededBy",
  "keptByPerson",
  "channelId",
  "fingerprint",
  "closedByMessageId",
  "landed",
  "expiredByCleanupPack",
  "revertedAt",
  "revertedBy",
  "_autoApprove",
  "_governanceDecision",
]);
/** Notes and drawings: shown, with what they say of a hidden record left out. */
const SHOWN_AS_NOTES = new Set([
  "duplicateCheck",
  "requiredLinks",
  "vaultStructure",
]);
/**
 * Parts that describe the request, or keep how its approval went, and that no
 * approval applies: left out. A new part belongs here only when that is true.
 */
const ONLY_DESCRIBES = new Set([
  "summary",
  "_summary",
  "reasoning",
  "targetName",
  "previousData",
  "quality",
  "homes",
  "corpusMap",
  "identities",
  "reimport",
  "changedBy",
  "contentRef",
  "importBuild",
  "withdrawReason",
  "withdrawnReason",
  "progress",
  "receipt",
  "computeRelease",
  "aiMetadata",
  "proposalProvenance",
  "failure",
  "autoApply",
  "approvedInApp",
  "decidedAs",
  "revertReason",
]);
/** What an applied request made: ids. */
const RECEIPT_KEPT = new Set(["entityIds", "relationIds", "byOp", "opCount"]);
/** And how each part ended: which part, never a stored reason (it can quote). */
const RECEIPT_PARTS = new Set([
  "receipt",
  "failedOp",
  "failedOps",
  "notRun",
  "skipped",
  "waiting",
]);
export const PART_NOT_MADE = "This part was not made.";

function receiptOf(inner: unknown): Bag {
  const part = (v: unknown): unknown => ({
    ...Object.fromEntries(
      Object.entries(bag(v) ?? {}).filter(([key]) => !SAYS.test(key))
    ),
    // One that landed can carry a reason too (it could not be rolled back).
    ...(bag(v)?.reason && bag(v)?.state !== "landed"
      ? { reason: PART_NOT_MADE }
      : {}),
  });
  return Object.fromEntries(
    Object.entries(bag(inner) ?? {}).flatMap(([key, v]) =>
      RECEIPT_KEPT.has(key)
        ? [[key, v]]
        : RECEIPT_PARTS.has(key)
          ? [[key, Array.isArray(v) ? v.map(part) : part(v)]]
          : []
    )
  );
}

interface Shown {
  shown: unknown;
  /** Applying it writes on a hidden record. */
  changesHidden: boolean;
  /** The names of the parts that are neither shown nor known to be only words. */
  notShown: string[];
}

/** What a reader is shown of a payload, and what an approval would do beyond it. */
function shownOf(value: unknown, ids: ReadonlySet<string>): Shown {
  const envelope = bag(value);
  if (!envelope) return { shown: value, changesHidden: false, notShown: [] };
  // An object that names a hidden record by id is a note about that record (a
  // possible twin, a link kept for later).
  const notes = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(notes);
    const object = bag(v);
    if (!object) return v;
    const about = Object.values(object).some((x) => isHidden(x, ids));
    return Object.fromEntries(
      Object.entries(object).map(([key, inner]) => [
        key,
        about && typeof inner === "string" && SAYS.test(key)
          ? UNOPENABLE_RECORD
          : notes(inner),
      ])
    );
  };
  const ops = operationsOf(value);
  const own = ownTitles(value, ids);
  // The items that are a hidden record, by every ref they answer to.
  const hiddenRefs = new Set(ids);
  ops?.forEach((op, index) => {
    if (!aboutHidden(value, op, index, ids)) return;
    hiddenRefs.add(`$op${index}`);
    if (typeof op.ref === "string") hiddenRefs.add(op.ref);
  });
  const names = (v: unknown): boolean =>
    typeof v === "string"
      ? hiddenRefs.has(v) || isHidden(v, ids)
      : v !== null && typeof v === "object" && Object.values(v).some(names);

  let changesHidden = false;
  const notShown: string[] = [];
  const shown: Bag = {};
  if ("summary" in envelope) shown.summary = POINTS_AT_HIDDEN;
  for (const [key, inner] of Object.entries(envelope)) {
    if (key === "operations" && ops) {
      shown[key] = ops.map((op, index) => {
        if (!aboutHidden(value, op, index, ids)) return op;
        changesHidden ||= !onlyPointsAt(op, ids);
        return unnamed(op);
      });
    } else if (key === "dispositions" && ops) {
      // The choices already made per item: left out, refused, edited. The
      // approval replays them, so they are part of what will be made.
      shown[key] = Object.fromEntries(
        Object.entries(bag(inner) ?? {}).map(([ref, choice]) => {
          const { reason: _words, edits, ...rest } = bag(choice) ?? {};
          if (edits === undefined) return [ref, rest];
          if (!hiddenRefs.has(ref)) return [ref, { ...rest, edits }];
          changesHidden = true;
          return [ref, rest];
        })
      );
    } else if (key === "data" && ops && bag(inner)) {
      // The permission gate stores a set twice: the call it judged under
      // `data`, with the same operations as the row's own, which are the ones
      // an approval applies. Shown by the same rules, without that copy.
      const call = shownOf({ ...bag(inner), operations: ops }, ids);
      const { operations: _copy, summary: _said, ...rest } = call.shown as Bag;
      shown[key] = rest;
      changesHidden ||= call.changesHidden;
      notShown.push(...call.notShown);
    } else if (key === "data" && !ops) {
      shown[key] = inner; // One new record: this is what will be made.
      // A project bound to a hidden record writes on it.
      if (isHidden(bag(inner)?.subjectEntityId, ids)) changesHidden = true;
    } else if (key === "materialized") {
      shown[key] = receiptOf(inner);
    } else if (SHOWN_WHOLE.has(key)) {
      shown[key] = inner;
      // A chat bound to the record itself changes that record.
      if (key === "bindings" && names(inner)) changesHidden = true;
    } else if (SHOWN_AS_NOTES.has(key)) {
      // Always an object where the pod writes it; loose text names no record.
      if (typeof inner !== "string") shown[key] = notes(inner);
    } else if (typeof inner === "string" && OWN_TITLE.has(key)) {
      // The request is named after what it makes, or it is not named.
      if (own.has(inner.trim().toLowerCase())) shown[key] = inner;
      // On an old request with no payload of its own, this IS what is made.
      else if (!ops && key !== "targetName") notShown.push(key);
    } else if (!ONLY_DESCRIBES.has(key)) {
      notShown.push(key);
    }
  }
  return { shown, changesHidden, notShown };
}

/**
 * An operation that only names a record that exists, so that others can link
 * to it: applying it writes nothing on the record.
 */
function onlyPointsAt(op: Bag, ids: ReadonlySet<string>): boolean {
  const some = (v: unknown) => Array.isArray(v) && v.length > 0;
  return (
    op.op === "create_entity" &&
    isHidden(op.existingEntityId, ids) &&
    !some(op.facets) &&
    !some(op.externalLinks)
  );
}

/** A payload with the hidden records left unnamed. */
export function withoutHiddenRecords<T>(value: T, ids: ReadonlySet<string>): T {
  return shownOf(value, ids).shown as T;
}

/** Would an approval write on a hidden record? Its readers decide that. */
export function changesHiddenRecord(
  data: unknown,
  ids: ReadonlySet<string>
): boolean {
  return shownOf(data, ids).changesHidden;
}

/**
 * The names of the parts this module does not know, which make a request wait
 * for somebody it can be shown to whole. Names only: a value is content.
 */
export function partsNotShown(
  data: unknown,
  ids: ReadonlySet<string>
): string[] {
  return [...new Set(shownOf(data, ids).notShown)];
}

/**
 * The existing record an op would change or attach to, when it names one by id.
 * `create_link` is not judged: it joins steps of a plan, and an import never files one.
 * Read by a personal connection's landing (`private-landing.ts`) and by the
 * record gate (`record-gate.ts`: a record a plan changes that is gone).
 */
export function existingRecordOf(
  op: CompositeProposalOperation
): string | null {
  const id =
    op.op === "create_entity"
      ? op.existingEntityId
      : op.op === "update_entity"
        ? op.entityId
        : op.op === "create_document"
          ? op.entityId
          : undefined;
  return id && isUuid(id) ? id : null;
}

/** A hidden record's operation: which one it is, never what it says. */
function unnamed(op: Bag): Bag {
  return {
    ...Object.fromEntries(
      Object.entries(op).filter(([key]) => OP_KEEPS.has(key))
    ),
    title: UNOPENABLE_RECORD,
    ...(op.op === "update_entity" ? { patch: {} } : {}),
    ...(op.op === "create_document" ? { content: "" } : {}),
  };
}

/**
 * What reviewers wrote on a request about a record is about the record. Of the
 * columns a row carries: who and when stay, and one line says there is a note.
 */
export function withoutReviewWords(row: object): {
  comments?: unknown;
  rejectionReason?: string | null;
} {
  const { comments, rejectionReason } = row as Bag;
  return {
    ...("comments" in row
      ? {
          comments: Array.isArray(comments)
            ? comments.map((c) => {
                const { kind, by, at } = bag(c) ?? {};
                return { kind, by, at, text: REVIEW_WORDS_LEFT_OUT };
              })
            : [],
        }
      : {}),
    ...("rejectionReason" in row
      ? { rejectionReason: rejectionReason ? REVIEW_WORDS_LEFT_OUT : null }
      : {}),
  };
}
