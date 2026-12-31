/**
 * View Filter Compiler Service
 *
 * Compiles view filters to optimized SQL queries.
 * Uses entity_property_index when available, falls back to JSONB queries.
 */

import {
  sql,
  eq,
  and,
  or,
  not,
  exists,
  inArray,
  isNull,
  type SQL,
} from "drizzle-orm";
import { QueryBuilder, alias } from "drizzle-orm/pg-core";
import {
  entities,
  entityFacets,
  entityPropertyIndex,
  profiles,
  relations,
} from "../schema/index.js";
import { liveRelationWhere } from "../schema/relations.js";
import { getRequestViewerMask } from "../utils/request-write-context.js";
import { assertFieldVisible } from "../utils/hidden-fields.js";
import { PropertyMergingService } from "./property-merging-service.js";
import {
  facetRoleExists,
  type FacetVisibilityScope,
} from "./facet-resolution-service.js";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import {
  VIEW_FILTER_OPERATORS,
  VIEW_FILTER_CORE_FIELDS,
  VIEW_FILTER_RELATION_FIELD,
  isRelativeDayValue,
  isViewFilterStatusField,
  type EntityFilter,
  type FilterOperator as ViewFilterOperator,
} from "@synap-core/types/views";

/**
 * The view filter grammar this compiler evaluates — the operators
 * (`VIEW_FILTER_OPERATORS`), the entity columns a filter may name directly
 * (`VIEW_FILTER_CORE_FIELDS`; anything else must be `properties.<slug>`, and an
 * unknown field THROWS — it never compiles to "no condition", which would
 * return every row as if filtered) and the filter shape (`EntityFilter`).
 * Declared ONCE in `@synap-core/types/views` (`views/filters.ts`), the grammar
 * the UI and the views tRPC doors use, and re-exported here.
 * `view-filter-operators-parity.test.ts` compiles every authored operator
 * through this class, so an operator added to the grammar cannot reach a view
 * without a compile path.
 */
export {
  VIEW_FILTER_OPERATORS,
  VIEW_FILTER_CORE_FIELDS,
  type EntityFilter,
  type ViewFilterOperator,
};

/**
 * WHOSE status a `status` / `statusCategory` filter reads (the status
 * primitive of the grammar). No subject, or no role in it = a KIND: the
 * entity's own `entities.status` / `status_category`. A list or view scoped
 * to a ROLE reads that role's facet instead (`entity_facets.status` /
 * `status_category`), through the ONE facet-EXISTS (`facetRoleExists`) under
 * the same lens the scope used — the rule `flow.of` already follows.
 */
export interface StatusFilterSubject {
  /** Role-profile ids the list/view is scoped to (their facet holds the status). */
  roleProfileIds: readonly string[];
  /** The lens the scope's facet EXISTS uses (same visibility, same rows). */
  facetScope: FacetVisibilityScope;
  /**
   * When the scope ALSO names kinds (a slug carried by a kind row and a role
   * twin; a view scoped to a kind and a role): the predicate selecting the
   * kind rows, whose status is the entity column. Absent = role rows only.
   */
  kindScope?: SQL;
  /**
   * A role's FIELDS live on its facet too: a `properties.<slug>` clause reads
   * `entity_facets.properties` inside the same facet EXISTS (a role list with
   * no kind row). The calling door has checked the slug against the role's
   * declared fields (unknown and secret ones refused) before setting it.
   */
  fieldsOnFacet?: boolean;
}

/**
 * Who reads a `relation` filter: the predicate a link's OTHER end must meet
 * to count (the reader's read floor and the listing rule, built by the
 * calling door on the aliased `entities` it is given). A relation filter
 * compiled without one THROWS: the compiler never counts links to records
 * the reader cannot see.
 */
export type RelationFilterFloor = (other: typeof entities) => SQL;

export interface CompiledFilter {
  sql: SQL;
  usesIndex: boolean;
}

/**
 * Per-slug resolved property metadata used during filter compilation.
 * Carries both the resolved property_def IDs (for the indexed-path query)
 * AND whether any of those defs is indexed — so we don't have to re-merge
 * properties inside `compileFilter` just to answer "is it indexed?".
 */
export interface PropertyFilterMeta {
  propertyDefIds: string[];
  indexed: boolean;
}

export class ViewFilterCompiler {
  private propertyMerging: PropertyMergingService;
  private db: PostgresJsDatabase<typeof schema>;
  constructor(db: PostgresJsDatabase<typeof schema>) {
    this.db = db;
    this.propertyMerging = new PropertyMergingService(db);
  }

  /**
   * Compile a single filter condition
   * Returns optimized SQL using index if available, otherwise JSONB query
   *
   * @param filter - Filter to compile
   * @param scopeProfileIds - Array of profile IDs (multi-profile support)
   * @param propertyDefMap - Pre-resolved map of property slug -> propertyDefIds (optional, to avoid N+1)
   */
  async compileFilter(
    filter: EntityFilter,
    scopeProfileIds?: string[],
    propertyMetaMap?: Map<string, PropertyFilterMeta>,
    workspaceId?: string | null,
    statusSubject?: StatusFilterSubject,
    relationFloor?: RelationFilterFloor
  ): Promise<CompiledFilter | null> {
    // When `propertyMetaMap` is provided (the normal path from
    // compileFilters → buildPropertyMetaMap), it carries both the resolved
    // def IDs AND the indexed flag — we read both from the same pre-merged
    // map instead of running a second merge per property filter. The
    // `workspaceId` is only used on the degenerate fallback path where a
    // caller invokes compileFilter directly without a pre-built map.
    const { field, operator, value } = filter;

    // A day relative to today is the READER's day: the calling door resolves
    // it in their zone (`resolveRelativeDays`). Never compiled as words.
    if (isRelativeDayValue(value)) {
      throw new Error(
        `Filter value "${value}" is a day relative to today and was not resolved to the reader's day`
      );
    }

    // Check if this is a property field (starts with "properties.")
    const isPropertyField = field.startsWith("properties.");

    if (isViewFilterStatusField(field)) {
      return this.compileStatusFilter(filter, statusSubject);
    }

    if (field === VIEW_FILTER_RELATION_FIELD) {
      return this.compileRelationFilter(filter, relationFloor);
    }

    if (!isPropertyField) {
      // Standard entity column - use direct column access
      return this.compileStandardFieldFilter(filter);
    }

    // Extract property slug — exactly `properties.<slug>`.
    const propertySlug = field.slice("properties.".length);
    if (!propertySlug || propertySlug.includes(".")) {
      throw new Error(
        `Filter field "${field}" is not a property field (expected "properties.<slug>")`
      );
    }

    // A role's field: its facet's properties, under the facet EXISTS the
    // status reads (never the entity's own bag, nor the entity index).
    if (statusSubject?.fieldsOnFacet && statusSubject.roleProfileIds.length) {
      const onFacet = this.compileJSONBPropertyFilter(
        propertySlug,
        operator,
        value,
        entityFacets.properties
      );
      return {
        sql: facetRoleExists(
          this.db,
          [...statusSubject.roleProfileIds],
          statusSubject.facetScope,
          onFacet.sql
        ),
        usesIndex: false,
      };
    }

    // Resolve propertyDefIds + indexed flag (pre-resolved if provided,
    // otherwise run the merge inline — rare, typically only for direct
    // compileFilter callers outside of view-query flows)
    let propertyDefIds: string[] = [];
    let isIndexed = false;
    if (propertyMetaMap) {
      const meta = propertyMetaMap.get(propertySlug);
      if (meta) {
        propertyDefIds = meta.propertyDefIds;
        isIndexed = meta.indexed;
      }
    } else if (scopeProfileIds && scopeProfileIds.length > 0) {
      // Single merge per inline call — resolves IDs + indexed in one pass.
      const merged = await this.propertyMerging.mergePropertiesFromProfiles(
        scopeProfileIds,
        this.db,
        workspaceId
      );
      const mergedProp = merged.get(propertySlug);
      if (mergedProp) {
        propertyDefIds = mergedProp.propertyDefIds;
        isIndexed = mergedProp.indexed;
      }
    }

    // ✅ Error on unknown property (don't silently skip)
    if (
      propertyDefIds.length === 0 &&
      scopeProfileIds &&
      scopeProfileIds.length > 0
    ) {
      throw new Error(
        `Property "${propertySlug}" not found in scope profiles. Available properties: ${scopeProfileIds ? "check scopeProfileIds" : "none"}`
      );
    }

    // No scopeProfileIds ⇒ there is no schema to check the slug against, so
    // an absent property is not an error, it is "no entity has it": compile
    // against the JSONB bag. DELIBERATE and narrow — `views.execute` always
    // passes scope profiles (an unscoped structured view is refused there),
    // so a view's unknown property always takes the throw above.
    if (propertyDefIds.length === 0) {
      return this.compileJSONBPropertyFilter(propertySlug, operator, value);
    }

    // Try to use index if property is indexed
    if (isIndexed && scopeProfileIds && scopeProfileIds.length > 0) {
      const indexedFilter = await this.compileIndexedPropertyFilterMultiProfile(
        propertyDefIds,
        operator,
        value,
        propertySlug,
        scopeProfileIds
      );
      if (indexedFilter) {
        return indexedFilter;
      }
    }

    // Fallback to JSONB query
    return this.compileJSONBPropertyFilter(propertySlug, operator, value);
  }

  /**
   * Compile multiple filters into a single SQL condition
   *
   * @param filters - Filters to compile
   * @param scopeProfileIds - Array of profile IDs (multi-profile support)
   * @param propertyDefMap - Pre-resolved map (optional, to avoid N+1)
   */
  async compileFilters(
    filters: EntityFilter[],
    scopeProfileIds?: string[],
    propertyMetaMap?: Map<string, PropertyFilterMeta>,
    workspaceId?: string | null,
    statusSubject?: StatusFilterSubject,
    relationFloor?: RelationFilterFloor
  ): Promise<SQL | null> {
    if (filters.length === 0) {
      return null;
    }

    // Pre-resolve property metadata if not provided (avoid N+1) — scoped to
    // the calling workspace's lens so overlay props from other workspaces
    // don't leak into filter compilation. The meta map carries both def IDs
    // and the indexed flag, so compileFilter never re-merges.
    let resolvedMetaMap = propertyMetaMap;
    if (!resolvedMetaMap && scopeProfileIds && scopeProfileIds.length > 0) {
      resolvedMetaMap = await this.buildPropertyMetaMap(
        scopeProfileIds,
        workspaceId
      );
    }

    // Hidden fields (team roles, step 5): a filter on a field hidden from
    // the viewer is refused, never compiled (what it matches tells the value).
    const mask = getRequestViewerMask();
    if (mask) {
      const kinds =
        scopeProfileIds && scopeProfileIds.length > 0
          ? (
              await this.db
                .select({ slug: profiles.slug })
                .from(profiles)
                .where(inArray(profiles.id, scopeProfileIds))
            ).map((r: { slug: string }) => r.slug)
          : null;
      for (const filter of filters)
        if (filter.field.startsWith("properties."))
          assertFieldVisible(
            mask,
            kinds,
            filter.field.slice("properties.".length),
            "filter by"
          );
    }

    const compiledFilters: SQL[] = [];

    for (const filter of filters) {
      const compiled = await this.compileFilter(
        filter,
        scopeProfileIds,
        resolvedMetaMap,
        workspaceId,
        statusSubject,
        relationFloor
      );
      if (compiled !== null) {
        compiledFilters.push(compiled.sql);
      }
    }

    if (compiledFilters.length === 0) {
      return null;
    }

    if (compiledFilters.length === 1) {
      const first = compiledFilters[0];
      if (!first) return null;
      return first;
    }

    const combined = and(...compiledFilters);
    return combined ?? null;
  }

  /**
   * Build property definition map (pre-resolve to avoid N+1)
   * Returns map of property slug -> propertyDefIds[]
   */
  /**
   * Build the per-slug property metadata map used by `compileFilter`.
   * Returns both the resolved def IDs and the indexed flag so filter
   * compilation never needs to touch the merging service a second time.
   */
  private async buildPropertyMetaMap(
    scopeProfileIds: string[],
    workspaceId?: string | null
  ): Promise<Map<string, PropertyFilterMeta>> {
    const merged = await this.propertyMerging.mergePropertiesFromProfiles(
      scopeProfileIds,
      this.db,
      workspaceId
    );

    const map = new Map<string, PropertyFilterMeta>();
    for (const [slug, prop] of merged) {
      map.set(slug, {
        propertyDefIds: prop.propertyDefIds,
        indexed: prop.indexed,
      });
    }

    return map;
  }

  /**
   * Compile filter for standard entity columns (title, preview, etc.)
   */
  private compileStandardFieldFilter(
    filter: EntityFilter
  ): CompiledFilter | null {
    const { field, operator, value } = filter;
    const entityColumns = entities;

    // Map field names to columns
    let column: any;
    switch (field) {
      case "title":
        column = entityColumns.title;
        break;
      case "preview":
        column = entityColumns.preview;
        break;
      case "type":
        column = entityColumns.type;
        break;
      case "createdAt":
        column = entityColumns.createdAt;
        break;
      case "updatedAt":
        column = entityColumns.updatedAt;
        break;
      default:
        throw new Error(
          `Unknown filter field "${field}" (expected one of ${VIEW_FILTER_CORE_FIELDS.join(", ")} or "properties.<slug>")`
        );
    }

    const isTextColumn = field !== "createdAt" && field !== "updatedAt";

    // A date-only value on a timestamp column compares by DAY.
    if (
      (field === "createdAt" || field === "updatedAt") &&
      isDateOnlyValue(value)
    ) {
      const day = compileDayCondition(column, operator, value);
      if (day) return { sql: day, usesIndex: false };
    }

    return {
      sql: compileColumnCondition(column, field, operator, value, isTextColumn),
      usesIndex: false,
    };
  }

  /**
   * The status primitive, compiled per subject (see
   * {@link StatusFilterSubject}): the same column operators on the entity's
   * `status` / `status_category`, or inside the role's facet EXISTS. A
   * negation ("is not X") keeps a row whose status is unset, on both paths.
   */
  private compileStatusFilter(
    filter: EntityFilter,
    subject: StatusFilterSubject | undefined
  ): CompiledFilter {
    const { field, operator, value } = filter;
    const onCategory = field === "statusCategory";
    const onEntity = compileColumnCondition(
      onCategory ? entities.statusCategory : entities.status,
      field,
      operator,
      value,
      true
    );
    if (!subject || subject.roleProfileIds.length === 0) {
      return { sql: onEntity, usesIndex: false };
    }
    const onFacet = facetRoleExists(
      this.db,
      [...subject.roleProfileIds],
      subject.facetScope,
      compileColumnCondition(
        onCategory ? entityFacets.statusCategory : entityFacets.status,
        field,
        operator,
        value,
        true
      )
    );
    return {
      sql: subject.kindScope
        ? (or(onFacet, and(subject.kindScope, onEntity)) as SQL)
        : onFacet,
      usesIndex: false,
    };
  }

  /**
   * The relation clause (`{field: "relation", relation}`): `[NOT] EXISTS` a
   * link of `relation.type` from the listed thing (`out`) or to it (`in`),
   * whose other end is live, of `relation.kind` and in `relation.statuses`
   * when given, and passes the reader's floor (`relationFloor`).
   * `is_not_empty` = has one; `is_empty` = has none.
   */
  private compileRelationFilter(
    filter: EntityFilter,
    relationFloor: RelationFilterFloor | undefined
  ): CompiledFilter {
    const r = filter.relation;
    if (!r) {
      throw new Error(
        `A "${VIEW_FILTER_RELATION_FIELD}" filter names its link: { type, direction, kind?, statuses? }`
      );
    }
    if (filter.operator !== "is_not_empty" && filter.operator !== "is_empty") {
      throw new Error(
        `A "${VIEW_FILTER_RELATION_FIELD}" filter is is_not_empty (has such a link) or is_empty (has none), not ${filter.operator}`
      );
    }
    if (!relationFloor) {
      throw new Error(
        `A "${VIEW_FILTER_RELATION_FIELD}" filter is not read here: this door does not say who reads the linked records`
      );
    }
    const link = relations;
    const other = alias(entities, "relation_filter_other");
    const thingCol =
      r.direction === "out" ? link.sourceEntityId : link.targetEntityId;
    const otherCol =
      r.direction === "out" ? link.targetEntityId : link.sourceEntityId;
    const linked = this.db
      .select({ one: sql`1` })
      .from(link)
      .innerJoin(other, eq(other.id, otherCol))
      .where(
        and(
          eq(thingCol, entities.id),
          liveRelationWhere(),
          eq(link.type, r.type),
          eq(link.sourceKind, "entity"),
          eq(link.targetKind, "entity"),
          isNull(other.deletedAt),
          r.kind
            ? inArray(
                other.profileId,
                this.db
                  .select({ id: profiles.id })
                  .from(profiles)
                  .where(eq(profiles.slug, r.kind))
              )
            : undefined,
          r.statuses ? inArray(other.status, r.statuses) : undefined,
          relationFloor(other as unknown as typeof entities)
        )
      );
    return {
      sql:
        filter.operator === "is_not_empty"
          ? exists(linked)
          : not(exists(linked)),
      usesIndex: false,
    };
  }

  /**
   * Compile filter for indexed property (multi-profile support)
   * Uses entity_property_index with propertyDefId IN (...)
   */
  private async compileIndexedPropertyFilterMultiProfile(
    propertyDefIds: string[],
    operator: string,
    value: unknown,
    propertySlug: string,
    scopeProfileIds: string[]
  ): Promise<CompiledFilter | null> {
    if (propertyDefIds.length === 0 || scopeProfileIds.length === 0) {
      return null;
    }

    // Get value type from merged properties
    const merged = await this.propertyMerging.mergePropertiesFromProfiles(
      scopeProfileIds,
      this.db
    );
    const property = merged.get(propertySlug);
    if (!property) {
      return null;
    }

    const valueType = property.valueType;

    switch (operator) {
      case "equals":
        return this.buildIndexedEqualsFilterMultiProfile(
          propertyDefIds,
          value,
          valueType,
          propertySlug
        );
      case "not_equals":
        return this.buildIndexedNotEqualsFilterMultiProfile(
          propertyDefIds,
          value,
          valueType,
          propertySlug
        );
      case "in":
        if (Array.isArray(value)) {
          return this.buildIndexedInFilterMultiProfile(
            propertyDefIds,
            value,
            valueType,
            propertySlug
          );
        }
        return null;
      case "greater_than":
      case "greater_than_or_equal":
      case "less_than":
      case "less_than_or_equal":
        return this.buildIndexedRangeFilterMultiProfile(
          propertyDefIds,
          operator,
          value,
          valueType
        );
      default:
        return null; // Fallback to JSONB for unsupported operators
    }
  }

  /**
   * Build indexed equals filter (multi-profile - uses propertyDefId IN (...))
   */
  private buildIndexedEqualsFilterMultiProfile(
    propertyDefIds: string[],
    value: unknown,
    valueType: string,
    propertySlug: string
  ): CompiledFilter {
    let valueColumn: any;
    switch (valueType) {
      case "string":
      case "entity_id":
        valueColumn = entityPropertyIndex.valueText;
        break;
      case "number":
        valueColumn = entityPropertyIndex.valueNum;
        break;
      case "boolean":
        valueColumn = entityPropertyIndex.valueBool;
        break;
      case "date":
        valueColumn = entityPropertyIndex.valueTs;
        break;
      default:
        return this.compileJSONBPropertyFilter(propertySlug, "equals", value);
    }

    // A date-only value means the whole day, not its midnight instant.
    const instant = sql`${valueColumn} = ${value}`;
    const condition =
      valueType === "date" && isDateOnlyValue(value)
        ? (compileDayCondition(valueColumn, "equals", value) ?? instant)
        : instant;

    return {
      sql: indexedValueExists(propertyDefIds, condition),
      usesIndex: true,
    };
  }

  /**
   * Build indexed not equals filter (multi-profile)
   */
  private buildIndexedNotEqualsFilterMultiProfile(
    propertyDefIds: string[],
    value: unknown,
    valueType: string,
    propertySlug: string
  ): CompiledFilter {
    const equalsFilter = this.buildIndexedEqualsFilterMultiProfile(
      propertyDefIds,
      value,
      valueType,
      propertySlug
    );
    return {
      sql: sql`NOT ${equalsFilter.sql}`,
      usesIndex: true,
    };
  }

  /**
   * Build indexed IN filter (multi-profile)
   */
  private buildIndexedInFilterMultiProfile(
    propertyDefIds: string[],
    values: unknown[],
    valueType: string,
    propertySlug: string
  ): CompiledFilter {
    let valueColumn: any;
    switch (valueType) {
      case "string":
      case "entity_id":
        valueColumn = entityPropertyIndex.valueText;
        break;
      case "number":
        valueColumn = entityPropertyIndex.valueNum;
        break;
      case "boolean":
        valueColumn = entityPropertyIndex.valueBool;
        break;
      case "date":
        valueColumn = entityPropertyIndex.valueTs;
        break;
      default:
        return this.compileJSONBPropertyFilter(propertySlug, "in", values);
    }

    if (values.length === 0) {
      return { sql: sql`FALSE`, usesIndex: true };
    }

    return {
      sql: indexedValueExists(propertyDefIds, sql`${valueColumn} IN ${values}`),
      usesIndex: true,
    };
  }

  /**
   * Build indexed range filter (multi-profile)
   */
  private buildIndexedRangeFilterMultiProfile(
    propertyDefIds: string[],
    operator: string,
    value: unknown,
    valueType: string
  ): CompiledFilter | null {
    if (valueType !== "number" && valueType !== "date") {
      return null; // Range only works for numbers and dates
    }

    let valueColumn: any;
    let sqlOperator: string;
    switch (valueType) {
      case "number":
        valueColumn = entityPropertyIndex.valueNum;
        break;
      case "date":
        valueColumn = entityPropertyIndex.valueTs;
        break;
      default:
        return null;
    }

    switch (operator) {
      case "greater_than":
        sqlOperator = ">";
        break;
      case "greater_than_or_equal":
        sqlOperator = ">=";
        break;
      case "less_than":
        sqlOperator = "<";
        break;
      case "less_than_or_equal":
        sqlOperator = "<=";
        break;
      default:
        return null;
    }

    const instant = sql`${valueColumn} ${sql.raw(sqlOperator)} ${value}`;
    const condition =
      valueType === "date" && isDateOnlyValue(value)
        ? (compileDayCondition(valueColumn, operator, value) ?? instant)
        : instant;

    return {
      sql: indexedValueExists(propertyDefIds, condition),
      usesIndex: true,
    };
  }

  /**
   * Compile filter for JSONB property (fallback when not indexed)
   *
   * Supports every `EntityFilter` operator. An operator or value shape it
   * cannot compile THROWS (like an unknown property in `compileFilter`; the
   * views router maps it to BAD_REQUEST) — it never degrades to `FALSE`,
   * which would render a broken filter as a calm, empty result.
   */
  private compileJSONBPropertyFilter(
    propertyKey: string,
    operator: string,
    value: unknown,
    /** The bag read: the entity's own, or a role facet's (`fieldsOnFacet`). */
    propertiesCol:
      | typeof entities.properties
      | typeof entityFacets.properties = entities.properties
  ): CompiledFilter {
    const text = sql`(${propertiesCol}->>${propertyKey})`;
    // Stored text cast to a timestamp behind a CASE guard: a value that is not
    // a date becomes NULL (no match) instead of aborting the query.
    const asTimestamp = sql`(CASE WHEN ${text} ~ ${ISO_DATE_TEXT_PATTERN} THEN ${text}::timestamptz END)`;

    // A date-only value compares by DAY (same rule as the indexed path).
    if (isDateOnlyValue(value)) {
      const day = compileDayCondition(asTimestamp, operator, value);
      if (day) return { sql: day, usesIndex: false };
    }

    switch (operator) {
      // `->>` yields TEXT, so the operand is bound as text. A JS boolean or
      // number is typed by postgres-js (bool / int / float8), and Postgres
      // has no `text = boolean` operator — the query would fail.
      case "equals":
        return {
          sql: sql`(${text} = ${filterText(value)})`,
          usesIndex: false,
        };
      case "not_equals":
        return {
          sql: negateIncludingMissing(sql`${text} = ${filterText(value)}`),
          usesIndex: false,
        };
      case "contains":
        return {
          sql: sql`(${text} ILIKE ${`%${value}%`})`,
          usesIndex: false,
        };
      case "not_contains":
        return {
          sql: negateIncludingMissing(sql`${text} ILIKE ${`%${value}%`}`),
          usesIndex: false,
        };
      // A prefix, matched as written (case-sensitive, wildcards escaped): a
      // folder path is `Projects/TrailMate/`, never `projects%`.
      case "starts_with":
        return { sql: startsWith(text, value), usesIndex: false };
      // "Empty" = absent, JSON null, "" or []: what a reader means by a
      // blank field (a cleared text input stores "", a cleared multi-select
      // stores []). The indexed path has no is_empty of its own — every
      // property, indexed or not, is answered here, so this is the ONE rule.
      // Compared as jsonb, so a STRING "[]" is still a value. COALESCE keeps
      // is_not_empty a plain boolean (never NULL) for the absent key.
      case "is_empty":
        return {
          sql: sql`(${jsonbEmpty(propertiesCol, propertyKey)})`,
          usesIndex: false,
        };
      case "is_not_empty":
        return {
          sql: sql`(NOT ${jsonbEmpty(propertiesCol, propertyKey)})`,
          usesIndex: false,
        };
      case "in":
      case "not_in": {
        if (!Array.isArray(value)) {
          throw new Error(
            `Filter operator "${operator}" on property "${propertyKey}" requires an array value`
          );
        }
        // Empty set: nothing is IN it, everything is NOT IN it.
        if (value.length === 0) {
          return {
            sql: operator === "in" ? sql`FALSE` : sql`TRUE`,
            usesIndex: false,
          };
        }
        // `->>` yields text, so compare against text. Drizzle expands a JS
        // array into a parenthesised param list `($1, $2)` — valid for IN,
        // NOT valid inside ANY(), which needs a single array value.
        const texts = value.map((v) => String(v));
        return {
          sql:
            operator === "in"
              ? sql`(${text} IN ${texts})`
              : negateIncludingMissing(sql`${text} IN ${texts}`),
          usesIndex: false,
        };
      }
      case "greater_than":
      case "greater_than_or_equal":
      case "less_than":
      case "less_than_or_equal": {
        // Mirrors the indexed range path: numbers compare as numeric, dates
        // as timestamps. The JSONB path has no valueType, so the kind comes
        // from the filter value. The CASE guard keeps a stored value that is
        // not of that kind from aborting the whole query on a cast error —
        // it becomes NULL and simply does not match.
        const sqlOperator = RANGE_SQL_OPERATORS[operator] as string;
        if (isNumericFilterValue(value)) {
          return {
            sql: sql`(CASE WHEN ${text} ~ ${NUMERIC_TEXT_PATTERN} THEN ${text}::numeric END ${sql.raw(sqlOperator)} ${String(Number(value))}::numeric)`,
            usesIndex: false,
          };
        }
        if (typeof value === "string" && ISO_DATE_PREFIX.test(value)) {
          return {
            sql: sql`(${asTimestamp} ${sql.raw(sqlOperator)} ${value}::timestamptz)`,
            usesIndex: false,
          };
        }
        throw new Error(
          `Filter operator "${operator}" on property "${propertyKey}" requires a number or an ISO date value`
        );
      }
      default:
        throw new Error(
          `Unsupported filter operator "${operator}" on property "${propertyKey}"`
        );
    }
  }
}

/**
 * One operator on one column (an entity column, or a facet's status column).
 * Text columns read "" as empty, like a property (`jsonbEmpty`); a timestamp
 * column can only be NULL. A negation includes the rows with no value.
 */
function compileColumnCondition(
  column: any,
  field: string,
  operator: string,
  value: unknown,
  isTextColumn: boolean
): SQL {
  switch (operator) {
    case "equals":
      return eq(column, value as string);
    case "not_equals":
      return sql`(${column} IS DISTINCT FROM ${value})`;
    case "contains":
      return sql`${column} ILIKE ${`%${value}%`}`;
    case "is_empty":
      return isTextColumn
        ? sql`(${column} IS NULL OR ${column} = '')`
        : sql`${column} IS NULL`;
    case "is_not_empty":
      return isTextColumn
        ? sql`(${column} IS NOT NULL AND ${column} <> '')`
        : sql`${column} IS NOT NULL`;
    case "in":
      if (Array.isArray(value)) {
        // Drizzle expands a JS array into `($1, $2)`: valid for IN, not ANY().
        return value.length === 0 ? sql`FALSE` : sql`${column} IN ${value}`;
      }
      throw requiresArray(operator, field);
    case "greater_than":
      return sql`${column} > ${value}`;
    case "greater_than_or_equal":
      return sql`${column} >= ${value}`;
    case "less_than":
      return sql`${column} < ${value}`;
    case "less_than_or_equal":
      return sql`${column} <= ${value}`;
    case "not_contains":
      return negateIncludingMissing(sql`${column} ILIKE ${`%${value}%`}`);
    case "starts_with":
      return startsWith(column, value);
    case "not_in":
      if (Array.isArray(value)) {
        return value.length === 0
          ? sql`TRUE`
          : negateIncludingMissing(sql`${column} IN ${value}`);
      }
      throw requiresArray(operator, field);
    default:
      throw new Error(
        `Unsupported filter operator "${operator}" on field "${field}"`
      );
  }
}

/**
 * `starts_with`: the value as a LITERAL prefix. `%`, `_` and `\` in it are
 * escaped, so a folder named `Z_Ressources` matches only itself. Case-
 * sensitive (LIKE): a path is spelled one way.
 */
function startsWith(text: SQL | any, value: unknown): SQL {
  const prefix = String(value ?? "").replace(/[\\%_]/g, (c) => `\\${c}`);
  return sql`(${text} LIKE ${`${prefix}%`} ESCAPE '\\')`;
}

const RANGE_SQL_OPERATORS: Record<string, string> = {
  greater_than: ">",
  greater_than_or_equal: ">=",
  less_than: "<",
  less_than_or_equal: "<=",
};
/** Stored text the numeric range comparison will cast (else it is NULL). */
const NUMERIC_TEXT_PATTERN = "^\\s*-?[0-9]+(\\.[0-9]+)?([eE][-+]?[0-9]+)?\\s*$";
/** Subqueries only, never executed on their own, so no client is needed. */
const qb = new QueryBuilder();

/**
 * The ONE indexed-path predicate: an `entity_property_index` row of this
 * entity, for one of these property defs, whose value matches `condition`.
 *
 * Built as a query-builder subquery, never as a raw `sql` EXISTS. A compiled
 * filter is ANDed into relational reads (`db.query.entities.findMany`), and
 * drizzle's relational builder rewrites EVERY column it finds inside a raw
 * `where` SQL to the root table's alias (`mapColumnsInSQLToAlias`, whatever
 * table the column belongs to): `entity_property_index.entity_id` rendered as
 * `"entities"."entity_id"` and every indexed filter (a date range on `dueDate`)
 * answered 500 "column entities.entity_id does not exist". A query builder is
 * not SQL, so the rewrite leaves it alone and it renders its own columns
 * (the same shape as `facetRoleExists`).
 */
function indexedValueExists(propertyDefIds: string[], condition: SQL): SQL {
  return exists(
    qb
      .select({ one: sql`1` })
      .from(entityPropertyIndex)
      .where(
        and(
          eq(entityPropertyIndex.entityId, entities.id),
          inArray(entityPropertyIndex.propertyDefId, propertyDefIds),
          condition
        )
      )
  );
}

/** Stored text the date range comparison will cast (else it is NULL). */
const ISO_DATE_TEXT_PATTERN = "^[0-9]{4}-[0-9]{2}-[0-9]{2}";
const ISO_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;

/** `YYYY-MM-DD` exactly — a calendar day, not an instant. */
const DATE_ONLY_VALUE = /^\d{4}-\d{2}-\d{2}$/;

function isDateOnlyValue(value: unknown): value is string {
  return typeof value === "string" && DATE_ONLY_VALUE.test(value);
}

/**
 * DAY semantics for a date-only value against a timestamp expression:
 * "is" = within that day, "before"/"after" exclude the whole day,
 * "on or before"/"on or after" include it. The day is bounded in the
 * session time zone (`'YYYY-MM-DD'::date` → timestamptz), the same zone a
 * stored date-only string is cast in, so stored days line up exactly.
 * Returns null for an operator that has no day meaning (caller falls through).
 */
function compileDayCondition(
  ts: unknown,
  operator: string,
  day: string
): SQL | null {
  const start = sql`(${day}::date)::timestamptz`;
  const end = sql`(${day}::date + 1)::timestamptz`;
  const within = sql`(${ts} >= ${start} AND ${ts} < ${end})`;
  switch (operator) {
    case "equals":
      return within;
    case "not_equals":
      return negateIncludingMissing(within);
    case "greater_than":
      return sql`(${ts} >= ${end})`;
    case "greater_than_or_equal":
      return sql`(${ts} >= ${start})`;
    case "less_than":
      return sql`(${ts} < ${start})`;
    case "less_than_or_equal":
      return sql`(${ts} < ${end})`;
    default:
      return null;
  }
}

/**
 * Negation that INCLUDES rows whose value is missing / NULL / not comparable
 * (Notion / Linear: "is not X" lists the items with no value). Plain SQL
 * `x != v` is NULL — excluded — for a missing key, which made the JSONB path
 * disagree with the indexed path's `NOT EXISTS`.
 */
function negateIncludingMissing(positive: SQL): SQL {
  return sql`(NOT COALESCE(${positive}, FALSE))`;
}

/**
 * A property reads as EMPTY when it is absent, JSON null, "" or [] — compared
 * as jsonb, never as `->>` text, so a stored string "[]" stays a value.
 */
function jsonbEmpty(
  propertiesCol: typeof entities.properties | typeof entityFacets.properties,
  propertyKey: string
): SQL {
  return sql`COALESCE(${propertiesCol}->${propertyKey}, 'null'::jsonb) IN ('null'::jsonb, '""'::jsonb, '[]'::jsonb)`;
}

/** The text operand for comparing against `->>` output. */
function filterText(value: unknown): string {
  return typeof value === "string" ? value : String(value);
}

function requiresArray(operator: string, field: string): Error {
  return new Error(
    `Filter operator "${operator}" on field "${field}" requires an array value`
  );
}

function isNumericFilterValue(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string" && value.trim() !== "") {
    return Number.isFinite(Number(value));
  }
  return false;
}
