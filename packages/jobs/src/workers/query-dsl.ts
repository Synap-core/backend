/**
 * The `query` node's selectors (kind, role category) and its order. WHICH
 * records match is not decided here: `filters` is the shared filter clause and
 * the older `filter` is read into it (`utils/stored-filter-words.ts`). A leaf:
 * it depends only on `@synap/database` and `template-resolve.ts`.
 */
import { entities, drizzleSql } from "@synap/database";
import { resolveTemplate } from "./template-resolve.js";
import type { StepContext } from "./automation-executor-types.js";

/** Strip a redundant leading "properties." some flow authors include on a
 * filter/orderBy key — entity properties are the implicit namespace here. */
function stripPropertiesPrefix(key: string): string {
  return key.startsWith("properties.") ? key.slice("properties.".length) : key;
}

function asQueryFilterObject(
  filter: unknown
): Record<string, unknown> | undefined {
  if (filter && typeof filter === "object" && !Array.isArray(filter)) {
    return filter as Record<string, unknown>;
  }
  return undefined;
}

/**
 * Resolve the profileSlug for a query node. The node contract documents a
 * top-level `profileSlug` field, but AI-authored flows sometimes nest it
 * inside `filter.profileSlug` instead (e.g. `filter: { profileSlug: "person",
 * "properties.strengthScore": { $gt: 30 } }`) — the top-level field is then
 * `undefined`, and calling `resolveTemplate(undefined, …)` crashed with
 * "Cannot read properties of undefined (reading 'replace')" (`String.replace`
 * called on the missing value). Check both locations before resolving.
 */
export function resolveQueryProfileSlug(
  data: { profileSlug?: unknown; filter?: unknown },
  context: StepContext
): string {
  const filterObj = asQueryFilterObject(data.filter);
  const raw =
    (filterObj && typeof filterObj.profileSlug === "string"
      ? filterObj.profileSlug
      : undefined) ??
    (typeof data.profileSlug === "string" ? data.profileSlug : undefined);
  return raw ? resolveTemplate(raw, context) : "";
}

/**
 * The role category a query node selects by, read like `profileSlug` (top
 * level, or nested in `filter`). A category names every role tagged with it
 * (`profiles.role_category`, e.g. `announcement-material` on `proof-point`),
 * so a flow selects "everything wearing an announcement role" without listing
 * the roles. `""` when the node has none.
 */
export function resolveQueryRoleCategory(
  data: { roleCategory?: unknown; filter?: unknown },
  context: StepContext
): string {
  const filterObj = asQueryFilterObject(data.filter);
  const raw =
    (filterObj && typeof filterObj.roleCategory === "string"
      ? filterObj.roleCategory
      : undefined) ??
    (typeof data.roleCategory === "string" ? data.roleCategory : undefined);
  return raw ? resolveTemplate(raw, context) : "";
}

/**
 * Real `entities` COLUMNS a query node may address, mapped to their Drizzle
 * column. An allowlist, not a lookup: `orderBy`/`filter` keys are
 * author-supplied, and an open mapping into `entities` would let a flow read
 * or sort by any column in the table (including ones the SELECT does not
 * expose, e.g. `user_id`).
 *
 * `createdAt`/`updatedAt` are the reason this exists — they are timestamp
 * COLUMNS, never mirrored into the `properties` jsonb, so before this an
 * `orderBy: "updatedAt"` was silently read as the property `updatedAt`,
 * matched nothing, produced NULL for every row, and left the result in
 * arbitrary order WHILE LOOKING LIKE IT WORKED. That is the same
 * silently-wrong failure mode as the 2026-07-27 null-projection bug, so it
 * gets a real fix rather than a workaround.
 *
 * The old filter words read the same four names as columns
 * (`utils/stored-filter-words.ts`), so sorting and filtering agree.
 */
const QUERY_COLUMNS = {
  createdAt: entities.createdAt,
  updatedAt: entities.updatedAt,
  title: entities.title,
  type: entities.type,
} as const;

type QueryColumnName = keyof typeof QUERY_COLUMNS;

export type QueryOrderBy =
  | {
      kind: "column";
      column: (typeof QUERY_COLUMNS)[QueryColumnName];
      dir: "asc" | "desc";
    }
  | { kind: "property"; propKey: string; dir: "asc" | "desc" };

/**
 * Parse a query node's optional `orderBy`/`orderDir` fields. This is the
 * other half of the unresolved-path guard: a missing/non-string `orderBy`
 * yields `undefined` (no ordering applied) rather than ever reaching a
 * `.replace()` call on it.
 *
 * RESOLUTION ORDER, and why:
 *  1. An explicit `properties.` prefix ALWAYS means the jsonb blob. This is
 *     the escape hatch that keeps a workspace whose entities genuinely carry a
 *     property named `updatedAt` addressable and unambiguous.
 *  2. A bare name matching `QUERY_COLUMNS` means the real column.
 *  3. Anything else is a jsonb property key — the behavior every existing flow
 *     already relies on, so nothing that works today changes meaning.
 */
export function parseQueryOrderBy(data: {
  orderBy?: unknown;
  orderDir?: unknown;
}): QueryOrderBy | undefined {
  const raw = typeof data.orderBy === "string" ? data.orderBy.trim() : "";
  if (!raw) return undefined;
  const dir = data.orderDir === "asc" ? "asc" : "desc";

  if (!raw.startsWith("properties.")) {
    const column = QUERY_COLUMNS[raw as QueryColumnName];
    if (column) return { kind: "column", column, dir };
  }

  const propKey = stripPropertiesPrefix(raw);
  if (!propKey) return undefined;
  return { kind: "property", propKey, dir };
}

/** A JSONB property value compared/ordered numerically when it parses as a
 * plain number (so "9" doesn't rank above "30" lexicographically); rows
 * where it doesn't parse — a stored date/text value — fall out of numeric
 * comparisons (NULL) and are left to the caller's text-based fallback. */
export function numericPropertyExpr(propKey: string) {
  return drizzleSql`(CASE WHEN ${entities.properties}->>${propKey} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${entities.properties}->>${propKey})::numeric ELSE NULL END)`;
}
