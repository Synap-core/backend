/**
 * A request that CREATES things (a capture, an import, a plan, one new record)
 * may only point at a record its reader may not open: a link to it, the
 * subject of a session, a possible twin. Then the request stays theirs to read
 * and decide, and that record alone is left unnamed. Pure: which ids and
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

/** A payload (or any part of one) with the hidden records left unnamed. */
export function withoutHiddenRecords<T>(
  value: T,
  hidden: { ids: ReadonlySet<string>; titles: readonly string[] }
): T {
  const pattern = titlePattern(hidden.titles);
  const say = (text: string): string =>
    pattern ? text.replace(pattern, UNOPENABLE_RECORD) : text;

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
          : clean(inner, depth + 1),
      ])
    );
  };

  const ops = operationsOf(value);
  if (!ops) return clean(value, 0) as T;
  const { operations: _ops, ...rest } = value as Bag;
  return {
    ...(clean(rest, 0) as Bag),
    operations: ops.map((op, index) => {
      if (!aboutHidden(value, op, index, hidden.ids)) return clean(op, 0);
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
