/**
 * A request that CREATES things (a capture, an import, a plan, one new record)
 * may only point at a record its reader may not open: a link to it, the
 * subject of a session, a possible twin. Then the request stays theirs to read
 * and decide, and that record alone is left unnamed.
 *
 * What the request MAKES is shown exactly as it will be made, also where its
 * own title or fields hold the hidden record's name: nobody approves a text
 * that differs from what is created. The record's own line, what is noted
 * about it, and running text about the request (summary, reasons) say
 * "a record you cannot open". Pure: which ids and
 * titles to leave out is decided by `record-gate.ts`.
 */

export const UNOPENABLE_RECORD = "a record you cannot open";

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

/** `titles` as one pattern: whole words, any case; none = null. */
function titlePattern(titles: readonly string[]): RegExp | null {
  const words = [...new Set(titles.map((t) => t.trim()))]
    .filter((t) => t.length > 2)
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return words.length > 0
    ? new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${words.join("|")})(?![\\p{L}\\p{N}])`,
        "giu"
      )
    : null;
}

/** Where a new thing's own title is written, whole. */
const OWN_TITLE = new Set(["title", "name", "targetName"]);

/** The titles of the things the request makes itself. */
function ownTitles(data: unknown, ids: ReadonlySet<string>): Set<string> {
  const ops = operationsOf(data);
  const made = ops
    ? ops.filter((op, index) => !aboutHidden(data, op, index, ids))
    : [bag(bag(data)?.data) ?? bag(data) ?? {}];
  return new Set(
    made
      .flatMap((x) => [x.title, x.name])
      .filter((t): t is string => typeof t === "string")
      .map((t) => t.trim().toLowerCase())
  );
}

/** A payload (or any part of one) with the hidden records left unnamed. */
export function withoutHiddenRecords<T>(
  value: T,
  hidden: { ids: ReadonlySet<string>; titles: readonly string[] }
): T {
  const pattern = titlePattern(hidden.titles);
  const say = (text: string): string =>
    pattern ? text.replace(pattern, UNOPENABLE_RECORD) : text;

  // A new thing that merely has the record's title is not the record.
  const own = ownTitles(value, hidden.ids);

  const clean = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") return say(v);
    if (Array.isArray(v)) return v.map((x) => clean(x, depth + 1));
    const object = bag(v);
    if (!object) return v;
    // The envelope and its payload name the request itself; below them, an
    // object that names a hidden record by id is a note about that record.
    const names =
      depth > 1 && Object.values(object).some((x) => isHidden(x, hidden.ids));
    return Object.fromEntries(
      Object.entries(object).map(([key, inner]) => [
        key,
        names && typeof inner === "string" && SAYS.test(key)
          ? UNOPENABLE_RECORD
          : typeof inner === "string" &&
              OWN_TITLE.has(key) &&
              own.has(inner.trim().toLowerCase())
            ? inner
            : clean(inner, depth + 1),
      ])
    );
  };

  const ops = operationsOf(value);
  if (!ops) {
    const out = clean(value, 0) as T;
    // One new record: its payload is what will be made.
    const made = bag(bag(value)?.data);
    return made ? ({ ...out, data: made } as T) : out;
  }
  const { operations: _ops, ...rest } = value as Bag;
  return {
    ...(clean(rest, 0) as Bag),
    operations: ops.map((op, index) => {
      if (!aboutHidden(value, op, index, hidden.ids)) return op;
      return {
        ...Object.fromEntries(
          Object.entries(op).filter(([key]) => OP_KEEPS.has(key))
        ),
        title: UNOPENABLE_RECORD,
        ...(op.op === "update_entity" ? { patch: {} } : {}),
        ...(op.op === "create_document" ? { content: "" } : {}),
      };
    }),
  } as T;
}
