/**
 * THE OLD WORDS for "which records", read as shared view filters.
 *
 * Before the shared filter language, a find step had its own (`filter:
 * {"updatedAt": {"$gte": …}}`, also kept on a playbook's `subjectProfile` and
 * a pinned list's fallback) and a playbook start had `only` / `unless`. They
 * are still STORED, and nothing stored is rewritten: they are translated here,
 * when they are read, and compiled by the one filter compiler. New work is
 * written in the shared language (`filters`, `record`).
 *
 * They are compiled WITHOUT the entity list's checks ({@link
 * storedFiltersWhere}): the old readers took a field no kind declares and read
 * the record's own fields for a role, and a stored form keeps its meaning. A
 * secret field is refused in the old words too.
 *
 * What each word becomes, and why it is exact:
 *   - a value, `$eq` → `equals`; a bare day ("2026-05-02") on a field → `in`
 *     with that one value, since `equals` would read the whole day;
 *   - `$ne` → `not_equals` + `contains ""` (has a value): it always left out
 *     a record without the field;
 *   - `$gt` … `$lte` → the four ranges;
 *   - `$eq` on `createdAt` / `updatedAt` → on or after AND on or before;
 *   - `only` → `in`; `unless` → `is_empty`.
 * What changed on purpose (each used to return the WHOLE kind): `$in` now
 * filters, and an operator, a date or a null on a field, none of which says
 * which records, refuses the filter. An EMPTY or null date still means "no
 * limit": the report flow runs with no `since`. An empty TEXT on a field is a
 * value: it finds the records whose field is blank text, never all of them.
 */
import {
  ProfileResolutionService,
  PropertyValueType,
  ViewFilterCompiler,
  and,
  db,
  drizzleSql,
  eq,
  inArray,
  profileSlugRows,
  propertyDefs,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import {
  readRecordClause,
  type RecordClause,
} from "@synap-core/types/automations";
import type { FilterOperator, ViewFilter } from "@synap-core/types/views";
import { resolveTemplate } from "../workers/template-resolve.js";
import type { StepContext } from "../workers/automation-executor-types.js";

/** The clause itself is refused (not a failed read): its message says why. */
export class RecordClauseRefusedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RecordClauseRefusedError";
  }
}

/**
 * A find step's filter that is present but cannot be read. Thrown, never
 * swallowed: read as "no filter" it would return every record of the kind, and
 * a typo in a flow feeding an update would touch them all. The step runner
 * records the step as `failed` with this message.
 */
export class QueryFilterParseError extends RecordClauseRefusedError {
  constructor(detail: string) {
    super(`query node: ${detail}; refusing to run the query unfiltered`);
    this.name = "QueryFilterParseError";
  }
}

/** The record columns a bare name means; anything else is a field. */
const COLUMNS = new Set(["createdAt", "updatedAt", "title", "type"]);
const DATE_COLUMNS = new Set(["createdAt", "updatedAt"]);
const RANGES: Readonly<Record<string, FilterOperator>> = {
  $gt: "greater_than",
  $gte: "greater_than_or_equal",
  $lt: "less_than",
  $lte: "less_than_or_equal",
};
const BARE_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A filter kept outside a run has nothing to template against. */
const NO_RUN: StepContext = {
  trigger: { payload: {}, subject: null },
  steps: {},
  automation: { id: "", state: {} },
};

const isBag = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);

function kindOfValue(value: unknown): string {
  if (value === null) return "null";
  return Array.isArray(value) ? "an array" : typeof value;
}

/**
 * An ISO string, epoch millis or a `Date` as a `Date`; anything else is
 * `undefined`, never an Invalid Date.
 */
export function coerceDateFilterValue(value: unknown): Date | undefined {
  const date =
    value instanceof Date
      ? value
      : typeof value === "number" ||
          (typeof value === "string" && value.trim() !== "")
        ? new Date(typeof value === "string" ? value.trim() : value)
        : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

/** The filter as an object: itself, or its JSON text once templated. */
function asObject(
  filter: unknown,
  context: StepContext
): Record<string, unknown> | null {
  if (filter === undefined || filter === null) return null;
  if (isBag(filter)) return filter;
  if (typeof filter !== "string") {
    throw new QueryFilterParseError(
      `filter must be an object or a JSON string, got ${kindOfValue(filter)}`
    );
  }
  if (!filter.trim()) return null;
  const text = resolveTemplate(filter, context);
  if (!text.trim()) {
    throw new QueryFilterParseError(
      `filter ${JSON.stringify(filter)} is empty after templating`
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new QueryFilterParseError(
      `filter is not valid JSON after templating (${(err as Error).message})`
    );
  }
  if (!isBag(parsed)) {
    throw new QueryFilterParseError(
      `filter must be a JSON object, got ${kindOfValue(parsed)}`
    );
  }
  return parsed;
}

/** One old condition on a creation or update date. */
function dateWords(field: string, op: string, value: unknown): ViewFilter[] {
  if (typeof value === "string" && !value.trim()) return [];
  const at = coerceDateFilterValue(value)?.toISOString();
  if (!at) {
    throw new QueryFilterParseError(
      `${JSON.stringify(value)} on "${field}" is not a date`
    );
  }
  if (op === "$eq") {
    return [
      { field, operator: "greater_than_or_equal", value: at },
      { field, operator: "less_than_or_equal", value: at },
    ];
  }
  if (op === "$ne") return [{ field, operator: "not_equals", value: at }];
  if (RANGES[op]) return [{ field, operator: RANGES[op], value: at }];
  throw new QueryFilterParseError(`"${op}" does not apply to "${field}"`);
}

/** One old condition on a field or a text column. */
function valueWords(field: string, op: string, value: unknown): ViewFilter[] {
  const text = value instanceof Date ? value.toISOString() : String(value);
  const oneDay = field.startsWith("properties.") && BARE_DAY.test(text);
  switch (op) {
    case "$eq":
      return [
        oneDay
          ? { field, operator: "in", value: [text] }
          : { field, operator: "equals", value: text },
      ];
    case "$ne":
      return [
        oneDay
          ? { field, operator: "not_in", value: [text] }
          : { field, operator: "not_equals", value: text },
        { field, operator: "contains", value: "" },
      ];
    case "$in":
      if (!Array.isArray(value)) {
        throw new QueryFilterParseError(`"$in" on "${field}" takes a list`);
      }
      return [{ field, operator: "in", value: value.map(String) }];
    default:
      return [{ field, operator: RANGES[op]!, value: text }];
  }
}

const KNOWN = new Set(["$eq", "$ne", "$in", ...Object.keys(RANGES)]);

/**
 * THE reader of a stored find-step filter. `[]` = no filter. The selectors
 * `profileSlug` / `roleCategory` inside it are read by the step itself.
 */
export function readStoredFilter(
  filter: unknown,
  context: StepContext = NO_RUN
): ViewFilter[] {
  const out: ViewFilter[] = [];
  for (const [key, raw] of Object.entries(asObject(filter, context) ?? {})) {
    if (key === "profileSlug" || key === "roleCategory") continue;
    const field = COLUMNS.has(key)
      ? key
      : `properties.${key.replace(/^properties\./, "")}`;
    const conditions = isBag(raw)
      ? Object.entries(raw)
      : [["$eq", raw] as const];
    if (conditions.length === 0 && !DATE_COLUMNS.has(field)) {
      throw new QueryFilterParseError(`"${key}" has an empty condition ({})`);
    }
    for (const [op, value] of conditions) {
      if (!KNOWN.has(op)) {
        throw new QueryFilterParseError(
          `"${op}" on "${key}" is not an operator of this filter (${[...KNOWN].join(", ")}). Use \`filters\`, the shared filter list, for anything else`
        );
      }
      if (value === undefined || value === null) {
        // No date is no limit, like an empty one. On a field it said nothing,
        // and a condition skipped returns the whole kind.
        if (DATE_COLUMNS.has(field)) continue;
        throw new QueryFilterParseError(
          `"${key}" is compared with nothing (null). Name a value, or use \`filters\` with is_empty`
        );
      }
      out.push(
        ...(DATE_COLUMNS.has(field)
          ? dateWords(field, op, value)
          : valueWords(field, op, value))
      );
    }
  }
  return out;
}

/** Filters read from old words: compiled as stored, never checked as new. */
export interface StoredWords {
  stored: ViewFilter[];
  /** The kind they were written for, when known: whose secrets are refused. */
  kind?: string;
}

/** A field equal to this text, for a caller that names one field at a time. */
export function fieldIs(field: string, value: unknown): ViewFilter {
  return {
    field: `properties.${field}`,
    operator: "in",
    value: [String(value)],
  };
}

async function secretAmong(
  slugs: string[],
  kind: string | undefined
): Promise<string | undefined> {
  if (slugs.length === 0) return undefined;
  const hits = await db
    .select({ slug: propertyDefs.slug })
    .from(propertyDefs)
    .where(
      and(
        inArray(propertyDefs.slug, slugs),
        eq(propertyDefs.valueType, PropertyValueType.SECRET)
      )
    )
    .limit(slugs.length);
  if (hits.length === 0) return undefined;
  if (!kind) return hits[0]!.slug;
  // Secret on some kind: is it on this one?
  const resolver = new ProfileResolutionService(db);
  for (const { id } of await profileSlugRows(db, kind)) {
    const secret = (await resolver.getEffectiveProperties(id)).find(
      (p) => p.valueType === PropertyValueType.SECRET && slugs.includes(p.slug)
    );
    if (secret) return secret.slug;
  }
  return undefined;
}

/**
 * Old words as a condition on `entities`, through the one compiler. Throws
 * {@link RecordClauseRefusedError} for words it cannot compile or a secret
 * field; anything else thrown is a failed read.
 */
export async function storedFiltersWhere(words: StoredWords): Promise<SQL> {
  const { stored, kind } = words;
  const slugs = stored
    .filter((f) => f.field.startsWith("properties."))
    .map((f) => f.field.slice("properties.".length));
  const secret = await secretAmong([...new Set(slugs)], kind);
  if (secret) {
    throw new RecordClauseRefusedError(
      `"${secret}" is a secret field: records cannot be picked by it`
    );
  }
  try {
    // No kind is given: every field is read off the record itself, as written.
    const where = await new ViewFilterCompiler(db).compileFilters(stored);
    return where ?? drizzleSql`true`;
  } catch (err) {
    if (err instanceof Error && err.constructor === Error && !err.cause) {
      throw new RecordClauseRefusedError(err.message, { cause: err });
    }
    throw err;
  }
}

/** What a playbook start asks of the record it would run on. */
export interface StartCondition {
  id: "unless" | "only" | "record";
  /** The field `only` / `unless` names, for the reason a person reads. */
  property?: string;
  clause: RecordClause | StoredWords;
}

/**
 * THE reader of a start's conditions, in the order they are said: `unless` (a
 * field is filled), `only` (a field is one of these) and `record` (the shared
 * clause, on the start's own kind unless it names another). Throws {@link
 * RecordClauseRefusedError} for a clause this version cannot read.
 */
export function startConditions(start: {
  profileSlug: string;
  unless?: { property: string };
  only?: { property: string; in: string[] };
  record?: RecordClause;
}): StartCondition[] {
  const { profileSlug: kind, unless, only } = start;
  let record: RecordClause | null = null;
  if (start.record) {
    const read = readRecordClause(start.record, "This start's record");
    if (!read.ok) throw new RecordClauseRefusedError(read.error);
    record = read.clause;
  }
  return [
    ...(unless
      ? [
          {
            id: "unless" as const,
            property: unless.property,
            clause: {
              stored: [
                {
                  field: `properties.${unless.property}`,
                  operator: "is_empty" as const,
                },
              ],
              kind,
            },
          },
        ]
      : []),
    ...(only
      ? [
          {
            id: "only" as const,
            property: only.property,
            clause: {
              stored: [
                {
                  field: `properties.${only.property}`,
                  operator: "in" as const,
                  value: only.in,
                },
              ],
              kind,
            },
          },
        ]
      : []),
    ...(record
      ? [{ id: "record" as const, clause: { profileSlug: kind, ...record } }]
      : []),
  ];
}
