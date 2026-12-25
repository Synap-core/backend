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
 * Pure: which ids to leave out is decided by `record-gate.ts`.
 */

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

/**
 * Would applying this set CHANGE one of `ids` (its fields, its body, a role
 * put on it), rather than only point at it? Then it is not for somebody who
 * may not read that record to decide.
 */
export function setChangesOneOf(
  data: unknown,
  ids: ReadonlySet<string>
): boolean {
  return (operationsOf(data) ?? []).some(
    (op) =>
      ((op.op === "update_entity" || op.op === "create_document") &&
        isHidden(op.entityId, ids)) ||
      (op.op === "create_entity" &&
        isHidden(op.existingEntityId, ids) &&
        ((Array.isArray(op.facets) && op.facets.length > 0) ||
          (Array.isArray(op.externalLinks) && op.externalLinks.length > 0)))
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

/**
 * What stays of the envelope beside what the request makes. Listed, never the
 * reverse: a key a producer adds tomorrow (a failure's message, a note) is
 * left out without anybody remembering to say so.
 */
const ENVELOPE_KEPT = new Set([
  "requestId",
  "source",
  "sourceId",
  "workspaceId",
  "targetType",
  "targetId",
  "changeType",
  "correlationId",
  "requestedEventId",
  "validatedEventId",
  "authorshipMode",
  "expectedLabel",
  "expectedKey",
  "sourceDocumentIds",
  "duplicateCheck",
  "_autoApprove",
  "_governanceDecision",
]);
/** What an applied request made: ids, never the messages of what failed. */
const RECEIPT_KEPT = new Set(["entityIds", "relationIds", "byOp"]);

/** A payload with the hidden records left unnamed. */
export function withoutHiddenRecords<T>(value: T, ids: ReadonlySet<string>): T {
  const envelope = bag(value);
  if (!envelope) return value;
  // Below the envelope, an object that names a hidden record by id is a note
  // about that record (a possible twin, a link kept for later).
  const clean = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(clean);
    const object = bag(v);
    if (!object) return v;
    const about = Object.values(object).some((x) => isHidden(x, ids));
    return Object.fromEntries(
      Object.entries(object).map(([key, inner]) => [
        key,
        about && typeof inner === "string" && SAYS.test(key)
          ? UNOPENABLE_RECORD
          : clean(inner),
      ])
    );
  };
  const own = ownTitles(value, ids);
  const ops = operationsOf(value);
  const out: Bag = {};
  if ("summary" in envelope) out.summary = POINTS_AT_HIDDEN;
  for (const [key, inner] of Object.entries(envelope)) {
    if (ENVELOPE_KEPT.has(key)) out[key] = clean(inner);
    else if (key === "materialized") {
      out[key] = Object.fromEntries(
        Object.entries(bag(inner) ?? {}).filter(([k]) => RECEIPT_KEPT.has(k))
      );
    } else if (key === "operations" && ops) {
      out[key] = ops.map((op, index) =>
        aboutHidden(value, op, index, ids) ? unnamed(op) : op
      );
    } else if (key === "data" && !ops) {
      out[key] = inner; // One new record: this is what will be made.
    } else if (typeof inner === "string" && OWN_TITLE.has(key)) {
      // The request is named after what it makes, or it is not named.
      if (own.has(inner.trim().toLowerCase())) out[key] = inner;
    }
  }
  return out as T;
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
            : comments,
        }
      : {}),
    ...("rejectionReason" in row
      ? { rejectionReason: rejectionReason ? REVIEW_WORDS_LEFT_OUT : null }
      : {}),
  };
}
