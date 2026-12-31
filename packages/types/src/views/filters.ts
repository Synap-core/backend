/**
 * VIEW FILTER GRAMMAR — the ONE operator vocabulary for `views.query.filters`.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Three operator dialects grew around view filters: the backend
 * `FilterOperator` union, the table executor's (`gt`/`gte`/`notIn`/`between`),
 * and whatever a surface wrote (`ViewPage` wrote `eq`, which nothing could
 * compile). Which operators a property may be filtered with was answered by a
 * `switch` in synap-app (`operatorsForType`, view-renderer
 * `FilterControls.tsx`) keyed by UI value types (`select`, `datetime`, `text`)
 * the backend does not have. And the views tRPC doors accepted `filters` as
 * `z.any()`, so a malformed filter was stored, then failed at execute time.
 *
 * This module is the single answer to all three:
 *   - `VIEW_FILTER_OPERATORS` — the canonical operator set (`FilterOperator`
 *     is DERIVED from it, never re-listed);
 *   - `VIEW_FILTER_OPERATORS_BY_VALUE_TYPE` — which operators a property of a
 *     given `PropertyValueType` (the property-def enum) may offer;
 *   - `VIEW_FILTER_VALUE_SHAPE` — what value each operator takes;
 *   - `ViewFilterSchema` / `ViewFiltersSchema` — the zod door, which also
 *     normalises the legacy aliases (`eq` → `equals` …) so stored data written
 *     in an old dialect keeps working.
 *
 * Labels are NOT here: they are vocabulary (`resolveFilterOperatorLabel` in
 * `@synap-core/types/vocabulary`).
 *
 * The pod's compiler (`@synap/database` `services/view-filter-compiler.ts`)
 * evaluates this grammar and re-exports it; its every-operator-compiles
 * tripwire lives at
 * `packages/database/src/services/view-filter-operators-parity.test.ts`.
 *
 * Pure: depends only on zod and the lifecycle categories. Safe in browser,
 * Electron, Node and relay.
 */

import { z } from "zod";
import type { PropertyValueType } from "../profiles/index.js";
import { LIFECYCLE_CATEGORIES } from "../lifecycle/option.js";
import type { EntityFilter } from "./query.js";
import { addCalendarDays, todayInTimeZone } from "../time/zone.js";

/** The canonical operator set, in menu order. */
export const VIEW_FILTER_OPERATORS = [
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "starts_with",
  "in",
  "not_in",
  "greater_than",
  "greater_than_or_equal",
  "less_than",
  "less_than_or_equal",
  "is_empty",
  "is_not_empty",
] as const;

/** A view filter operator. Derived from {@link VIEW_FILTER_OPERATORS}. */
export type FilterOperator = (typeof VIEW_FILTER_OPERATORS)[number];

/**
 * What value an operator takes:
 *   - `single` — one string / number / boolean (`equals`, `contains`, ranges);
 *   - `multi`  — a list of them (`in`, `not_in`);
 *   - `none`   — no value at all (`is_empty`, `is_not_empty`).
 *
 * A picker reads this to decide which editor to mount; the zod door enforces
 * it, because the compiler throws on `in` with a non-array.
 */
export type ViewFilterValueShape = "single" | "multi" | "none";

export const VIEW_FILTER_VALUE_SHAPE: Readonly<
  Record<FilterOperator, ViewFilterValueShape>
> = {
  equals: "single",
  not_equals: "single",
  contains: "single",
  not_contains: "single",
  starts_with: "single",
  in: "multi",
  not_in: "multi",
  greater_than: "single",
  greater_than_or_equal: "single",
  less_than: "single",
  less_than_or_equal: "single",
  is_empty: "none",
  is_not_empty: "none",
};

/**
 * `PropertyValueType` → the operators a filter on such a property may offer,
 * in menu order. A `Record` over the closed property-def enum, so a new value
 * type is a BUILD error here rather than silently falling into a default.
 *
 * Each row offers only what the compiler (indexed AND JSONB paths) evaluates
 * meaningfully for that type — never a control that cannot match:
 *   - `boolean`: no ranges / substring — `true > false` is not a question.
 *   - `date`: no `in` — exact-instant set membership is not how people ask
 *     about dates; ranges carry the meaning (labelled before/after).
 *   - `entity_id`: identity only — a UUID substring is meaningless.
 *   - `array`: stored as JSON, read as text by the JSONB path, so only the
 *     substring test means something — plus `is_empty`, which the compiler
 *     reads as absent, null, "" or `[]`.
 *   - `object`: present / absent only.
 *   - `secret`: none. Filtering is an oracle over the value; a secret is never
 *     offered as a filter field.
 */
export const VIEW_FILTER_OPERATORS_BY_VALUE_TYPE: Readonly<
  Record<PropertyValueType, readonly FilterOperator[]>
> = {
  string: [
    "equals",
    "not_equals",
    "contains",
    "not_contains",
    "starts_with",
    "in",
    "not_in",
    "is_empty",
    "is_not_empty",
  ],
  number: [
    "equals",
    "not_equals",
    "greater_than",
    "greater_than_or_equal",
    "less_than",
    "less_than_or_equal",
    "in",
    "not_in",
    "is_empty",
    "is_not_empty",
  ],
  boolean: ["equals", "not_equals", "is_empty", "is_not_empty"],
  date: [
    "equals",
    "not_equals",
    "greater_than",
    "greater_than_or_equal",
    "less_than",
    "less_than_or_equal",
    "is_empty",
    "is_not_empty",
  ],
  entity_id: [
    "equals",
    "not_equals",
    "in",
    "not_in",
    "is_empty",
    "is_not_empty",
  ],
  array: ["contains", "not_contains", "is_empty", "is_not_empty"],
  object: ["is_empty", "is_not_empty"],
  secret: [],
};

/**
 * The operators for a value type. An unknown type (a UI-only alias, a future
 * enum value read by an old client) gets `string`'s set — the JSONB path reads
 * every value as text, so the text operators are the ones that always compile.
 */
export function viewFilterOperatorsFor(
  valueType: string | null | undefined
): readonly FilterOperator[] {
  return (
    (
      VIEW_FILTER_OPERATORS_BY_VALUE_TYPE as Readonly<
        Record<string, readonly FilterOperator[]>
      >
    )[valueType ?? ""] ?? VIEW_FILTER_OPERATORS_BY_VALUE_TYPE.string
  );
}

/**
 * Legacy operator spellings → canonical. Only dialects that have actually
 * been written: `eq` (browser `ViewPage` before dc55107), `is` (stored in
 * view `config.filterBy` on live pods) with its negation `is_not`, and the
 * table executor's `gt`/`gte`/`lt`/`lte`/`notIn` (`@synap-core/table-view`).
 * The table executor's `between` has NO canonical equivalent and is rejected.
 */
export const LEGACY_VIEW_FILTER_OPERATOR_ALIASES: Readonly<
  Record<string, FilterOperator>
> = {
  eq: "equals",
  is: "equals",
  is_not: "not_equals",
  gt: "greater_than",
  gte: "greater_than_or_equal",
  lt: "less_than",
  lte: "less_than_or_equal",
  notIn: "not_in",
};

/** Canonical spelling of an operator; anything unknown is returned as-is. */
export function normalizeViewFilterOperator(operator: string): string {
  return LEGACY_VIEW_FILTER_OPERATOR_ALIASES[operator] ?? operator;
}

/**
 * Rewrite a filter's legacy operator to its canonical spelling, leaving
 * everything else untouched. LENIENT on purpose: the read path (`views.execute`
 * over stored rows) uses it so old data keeps compiling, and an operator that
 * is not an alias passes through for the compiler to reject by name.
 */
export function normalizeViewFilter<T>(filter: T): T {
  if (filter === null || typeof filter !== "object" || Array.isArray(filter)) {
    return filter;
  }
  const operator: unknown = (filter as Record<string, unknown>).operator;
  if (typeof operator !== "string") return filter;
  const canonical = normalizeViewFilterOperator(operator);
  return canonical === operator
    ? filter
    : ({ ...filter, operator: canonical } as T);
}

const FilterScalarSchema = z.union([z.string(), z.number(), z.boolean()]);

/**
 * The STATUS of the listed thing: the lifecycle value (`status`) and its
 * category (`statusCategory`, one of `LIFECYCLE_CATEGORIES`). Not a column
 * name but a primitive, compiled PER SUBJECT: a kind's status is
 * `entities.status` / `status_category`; when the list or view is scoped to a
 * ROLE, it is that role's facet (`entity_facets.status` / `status_category`).
 * Never the `properties.<slug>` projection: the columns are the truth.
 */
export const VIEW_FILTER_STATUS_FIELDS = ["status", "statusCategory"] as const;

/** A status primitive field (see {@link VIEW_FILTER_STATUS_FIELDS}). */
export function isViewFilterStatusField(
  field: string
): field is (typeof VIEW_FILTER_STATUS_FIELDS)[number] {
  return (VIEW_FILTER_STATUS_FIELDS as readonly string[]).includes(field);
}

/**
 * The fields a filter may name directly: entity columns plus the status
 * primitive. Anything else is a property and must be spelled
 * `properties.<slug>` — an unknown bare field names nothing the compiler can
 * read, and used to compile to "no condition" (every row back, looking
 * filtered). The pod's compiler reads this list (re-exported as its
 * `VIEW_FILTER_CORE_FIELDS`).
 */
export const VIEW_FILTER_CORE_FIELDS = [
  "title",
  "preview",
  "type",
  "createdAt",
  "updatedAt",
  ...VIEW_FILTER_STATUS_FIELDS,
] as const;

const PROPERTY_FIELD = /^properties\.[^.]+$/;

/**
 * THE RELATION CLAUSE (L-across, plan df4792f8): "the thing has (or has no)
 * link of this type to a record of this kind, in these statuses". Spelled
 * `{ field: "relation", operator, relation }`: `is_not_empty` = at least one
 * such link (EXISTS), `is_empty` = none (NOT EXISTS). The pod compiles it as
 * `[NOT] EXISTS` over `relations`, counting only other ends the reader may
 * read and that are listed (never a demo or probe row), so lists, saved
 * views, goal checks and pages get it through the one compiler.
 */
export const VIEW_FILTER_RELATION_FIELD = "relation" as const;

/** The operators of a relation clause: has one (`is_not_empty`) or has none. */
export const VIEW_FILTER_RELATION_OPERATORS = [
  "is_not_empty",
  "is_empty",
] as const satisfies readonly FilterOperator[];

const RELATION_SLUG = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** What a relation clause asks for: the link, and what the other end must be. */
export const ViewFilterRelationSchema = z
  .object({
    /** The relation type slug (`works_at`, `ships`). */
    type: z.string().regex(RELATION_SLUG, "relation.type must be a slug"),
    /** `out`: the thing is the link's source; `in`: its target. */
    direction: z.enum(["out", "in"]),
    /** The other end is a record of this kind (its slug); absent = any kind. */
    kind: z
      .string()
      .regex(RELATION_SLUG, "relation.kind must be a kind's slug")
      .optional(),
    /** The other end stands in one of these statuses; absent = any status. */
    statuses: z.array(z.string().min(1)).min(1).max(20).optional(),
  })
  .strict() satisfies z.ZodType<ViewFilterRelation>;

/** What a relation clause asks for (declared on `EntityFilter.relation`). */
export type ViewFilterRelation = NonNullable<EntityFilter["relation"]>;

/**
 * A field the compiler can evaluate: a core column, `properties.<slug>`, or
 * the relation clause.
 */
export function isViewFilterField(field: string): boolean {
  return (
    (VIEW_FILTER_CORE_FIELDS as readonly string[]).includes(field) ||
    PROPERTY_FIELD.test(field) ||
    field === VIEW_FILTER_RELATION_FIELD
  );
}

/**
 * One view filter, as stored in `views.query.filters` and sent to
 * `views.execute`. Legacy operator aliases are normalised BEFORE validation;
 * an unknown operator, or a value of the wrong shape for its operator, is
 * rejected.
 *
 * `field` is `title` / `preview` / `type` / `createdAt` / `updatedAt`, the
 * status primitive `status` / `statusCategory`, or `properties.<slug>`.
 */
export const ViewFilterSchema = z.preprocess(
  normalizeViewFilter,
  z
    .object({
      field: z.string().refine(isViewFilterField, {
        message: `Filter field must be one of ${VIEW_FILTER_CORE_FIELDS.join(", ")}, "properties.<slug>" or "${VIEW_FILTER_RELATION_FIELD}"`,
      }),
      operator: z.enum(VIEW_FILTER_OPERATORS),
      value: z.unknown().optional(),
      relation: ViewFilterRelationSchema.optional(),
    })
    .superRefine((filter, ctx) => {
      const isRelation = filter.field === VIEW_FILTER_RELATION_FIELD;
      if (isRelation !== (filter.relation !== undefined)) {
        ctx.addIssue({
          code: "custom",
          path: ["relation"],
          message: isRelation
            ? `A "${VIEW_FILTER_RELATION_FIELD}" filter names its link: { type, direction, kind?, statuses? }`
            : `Only a "${VIEW_FILTER_RELATION_FIELD}" filter takes a relation`,
        });
        return;
      }
      if (
        isRelation &&
        !(VIEW_FILTER_RELATION_OPERATORS as readonly string[]).includes(
          filter.operator
        )
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["operator"],
          message: `A "${VIEW_FILTER_RELATION_FIELD}" filter is is_not_empty (has such a link) or is_empty (has none)`,
        });
        return;
      }
      const shape = VIEW_FILTER_VALUE_SHAPE[filter.operator];
      const ok =
        shape === "none"
          ? true
          : shape === "multi"
            ? z.array(FilterScalarSchema).safeParse(filter.value).success
            : FilterScalarSchema.safeParse(filter.value).success;
      if (!ok) {
        ctx.addIssue({
          code: "custom",
          path: ["value"],
          message:
            shape === "multi"
              ? `Filter operator "${filter.operator}" takes a list of values`
              : `Filter operator "${filter.operator}" takes one string, number or boolean value`,
        });
        return;
      }
      // A relative day compares a date: never a set, a substring or a status.
      const named = Array.isArray(filter.value) ? filter.value : [filter.value];
      if (
        named.some(isRelativeDayValue) &&
        (!isRelativeDayValue(filter.value) ||
          !RELATIVE_DAY_OPERATORS.includes(filter.operator) ||
          isViewFilterStatusField(filter.field) ||
          !(
            filter.field === "createdAt" ||
            filter.field === "updatedAt" ||
            PROPERTY_FIELD.test(filter.field)
          ))
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["value"],
          message: `"${String(named.find(isRelativeDayValue))}" is a day: compare a date field (createdAt, updatedAt or a date property) with ${RELATIVE_DAY_OPERATORS.join(", ")}`,
        });
        return;
      }
      // A category is a closed set: an unknown one is a typo, refused — never
      // a filter that silently matches nothing. (A `status` VALUE is declared
      // per lifecycle, so an unknown one matches no row, like any column.)
      if (filter.field === "statusCategory" && shape !== "none") {
        const values = Array.isArray(filter.value)
          ? filter.value
          : [filter.value];
        const unknown = values.filter(
          (v) => !(LIFECYCLE_CATEGORIES as readonly unknown[]).includes(v)
        );
        if (unknown.length > 0) {
          ctx.addIssue({
            code: "custom",
            path: ["value"],
            message: `statusCategory is one of ${LIFECYCLE_CATEGORIES.join(", ")} (got ${unknown.map((v) => JSON.stringify(v)).join(", ")})`,
          });
        }
      }
    })
);

/** A view's filter list (flat AND). */
export const ViewFiltersSchema = z.array(ViewFilterSchema);

export type ViewFilter = z.infer<typeof ViewFilterSchema>;

// ─── A day relative to today ────────────────────────────────────────────────

/**
 * A filter value that names a day RELATIVE TO TODAY: `@today`, `@today-7`
 * (a week ago), `@today+30`. "Due before today" is
 * `{field: "properties.dueDate", operator: "less_than", value: "@today"}`.
 * Stored as written (a saved view or a goal's check stays relative), and
 * resolved when it is read, to a calendar day in the READER's time zone (a
 * goal: its owner's), by `resolveRelativeDays`. The day then compares as any
 * date-only value does (by day). The `@` keeps a text field's own word
 * "today" a word.
 */
const RELATIVE_DAY = /^@today(?:([+-])(\d{1,4}))?$/;

/** The fields a relative day may be compared with: dates. */
const RELATIVE_DAY_OPERATORS: readonly FilterOperator[] = [
  "equals",
  "not_equals",
  "greater_than",
  "greater_than_or_equal",
  "less_than",
  "less_than_or_equal",
];

/** Is this value a day relative to today (`@today`, `@today-7`)? */
export function isRelativeDayValue(value: unknown): value is string {
  return typeof value === "string" && RELATIVE_DAY.test(value);
}

/** Does any of these filters still name a relative day? */
export function hasRelativeDays(
  filters: ReadonlyArray<{ value?: unknown }>
): boolean {
  return filters.some((f) => isRelativeDayValue(f.value));
}

/**
 * The filters with each relative day replaced by the calendar day it names
 * in `timeZone` (`@today-1` read in Paris at 00:30 is Paris's yesterday).
 * Pure; every other filter is returned as it is.
 */
export function resolveRelativeDays<T extends { value?: unknown }>(
  filters: readonly T[],
  timeZone: string,
  now: Date = new Date()
): T[] {
  const today = todayInTimeZone(timeZone, now);
  return filters.map((f) => {
    if (!isRelativeDayValue(f.value)) return f;
    const [, sign, days] = RELATIVE_DAY.exec(f.value)!;
    const delta = days ? Number(days) * (sign === "-" ? -1 : 1) : 0;
    return { ...f, value: addCalendarDays(today, delta) };
  });
}

// ─── Stored-filter repair (legacy rows) ─────────────────────────────────────

/** A stored filter that could not be repaired into the grammar, and why. */
export interface DroppedViewFilter {
  filter: unknown;
  reason: string;
}

/**
 * Rewrite ONE stored filter from a legacy dialect into the grammar. Only
 * repairs whose meaning is unambiguous, each a dialect that has been written:
 *   - operator aliases (`eq`, `is`, `gte`, `notIn` …);
 *   - `metadata.<key>` → `properties.<key>` (the table executor read both
 *     from the properties bag);
 *   - `in` / `not_in` with one scalar → a one-item list;
 *   - `equals` / `not_equals` with a list → that scalar (one item) or
 *     `in` / `not_in` (several);
 *   - the table executor's inclusive `between [a, b]` → `>= a` AND `<= b`.
 * Returns the repaired filter(s); the caller still validates them.
 */
export function repairLegacyViewFilter(raw: unknown): unknown[] {
  const normalised = normalizeViewFilter(raw);
  if (
    normalised === null ||
    typeof normalised !== "object" ||
    Array.isArray(normalised)
  ) {
    return [normalised];
  }
  const filter = { ...(normalised as Record<string, unknown>) };
  if (
    typeof filter.field === "string" &&
    filter.field.startsWith("metadata.")
  ) {
    filter.field = `properties.${filter.field.slice("metadata.".length)}`;
  }
  const { operator, value } = filter;
  if (
    (operator === "in" || operator === "not_in") &&
    FilterScalarSchema.safeParse(value).success
  ) {
    return [{ ...filter, value: [value] }];
  }
  if (
    (operator === "equals" || operator === "not_equals") &&
    Array.isArray(value)
  ) {
    return value.length === 1
      ? [{ ...filter, value: value[0] }]
      : [{ ...filter, operator: operator === "equals" ? "in" : "not_in" }];
  }
  if (operator === "between" && Array.isArray(value) && value.length === 2) {
    return [
      { ...filter, operator: "greater_than_or_equal", value: value[0] },
      { ...filter, operator: "less_than_or_equal", value: value[1] },
    ];
  }
  return [filter];
}

function describeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => issue.message).join("; ");
}

/**
 * LENIENT read of a stored filter list: repair what is repairable, validate
 * the result, and DROP (with the reason) what still is not in the grammar —
 * never fail the whole set over one old row. The caller must surface
 * `dropped` (log + response): a dropped filter widens the result.
 */
export function sanitizeStoredViewFilters(raw: unknown): {
  filters: ViewFilter[];
  dropped: DroppedViewFilter[];
} {
  const filters: ViewFilter[] = [];
  const dropped: DroppedViewFilter[] = [];
  if (raw === undefined || raw === null) return { filters, dropped };
  if (!Array.isArray(raw)) {
    return {
      filters,
      dropped: [{ filter: raw, reason: "Stored filters are not a list" }],
    };
  }
  for (const stored of raw) {
    for (const candidate of repairLegacyViewFilter(stored)) {
      const parsed = ViewFilterSchema.safeParse(candidate);
      if (parsed.success) filters.push(parsed.data);
      else
        dropped.push({ filter: stored, reason: describeIssues(parsed.error) });
    }
  }
  return { filters, dropped };
}

/** Key-order-independent identity of a filter (stored JSONB reorders keys). */
function filterIdentity(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0
          )
        )
      : v
  );
}

/**
 * Validate an INCOMING filter list (a `views.update` save, or `views.execute`
 * ephemeral filters) against the view's STORED filters. A client holds the
 * full effective set — stored rows included — and sends it back, so one old
 * stored row the grammar now refuses would otherwise block every edit and
 * every save of that view:
 *   - a filter valid in the grammar is kept;
 *   - an invalid filter that IS one of the view's stored rows is repaired
 *     (`sanitizeStoredViewFilters` rules) or, if unrepairable, dropped and
 *     reported — it predates the door, the user did not just author it;
 *   - an invalid filter that is NOT stored is `rejected`: new input must be
 *     in the grammar (the caller answers BAD_REQUEST).
 */
export function resolveIncomingViewFilters(
  incoming: readonly unknown[],
  stored: unknown
): {
  filters: ViewFilter[];
  dropped: DroppedViewFilter[];
  rejected: DroppedViewFilter[];
} {
  const storedIds = new Set(
    Array.isArray(stored) ? stored.map(filterIdentity) : []
  );
  const filters: ViewFilter[] = [];
  const dropped: DroppedViewFilter[] = [];
  const rejected: DroppedViewFilter[] = [];
  for (const filter of incoming) {
    const parsed = ViewFilterSchema.safeParse(filter);
    if (parsed.success) {
      filters.push(parsed.data);
      continue;
    }
    if (storedIds.has(filterIdentity(filter))) {
      const repaired = sanitizeStoredViewFilters([filter]);
      filters.push(...repaired.filters);
      dropped.push(...repaired.dropped);
      continue;
    }
    rejected.push({ filter, reason: describeIssues(parsed.error) });
  }
  return { filters, dropped, rejected };
}
