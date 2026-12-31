/**
 * Property and column filters on the entity LIST (`entities.list`, Hub
 * `GET /entities?filters=`): APP-ACCESS plan §3 R2.
 *
 * ONE grammar, ONE compiler. A filter is a view filter (`ViewFiltersSchema`,
 * `@synap-core/types/views`) and is compiled by the views' own
 * `ViewFilterCompiler.compileFilters`; this module only adds the three rules a
 * list door open to scoped keys needs on top of them:
 *   - at most {@link ENTITY_LIST_MAX_FILTERS} clauses (Stripe caps search
 *     clauses the same way): a list door is not a query language;
 *   - a `properties.<slug>` clause needs a `profileSlug`, so the slug is
 *     checked against that kind's declared properties (an unknown one is a
 *     400, never a filter that matches nothing and reads as "no rows"); when
 *     the slug names only a ROLE, against the role's, and the clause reads
 *     the role's facet (`StatusFilterSubject.fieldsOnFacet`);
 *   - a `secret` property is refused: filtering is an oracle over the value
 *     (`VIEW_FILTER_OPERATORS_BY_VALUE_TYPE.secret` offers no operator);
 *   - `status` / `statusCategory` read the listed thing's status: the
 *     entity's columns for a kind, the role's facet when `profileSlug` names
 *     a role (no property lookup, so a role list can filter by its stage).
 *
 *   - a `relation` clause counts only links whose other end the reader may
 *     read and that are listed (`relationFilterFloor`).
 *
 * The compiled condition is ANDed with the list's other conditions, the read
 * floor (`accessScopeWhere`, which ANDs the key's grant) among them, so a
 * filter can only NARROW what the caller already reads.
 */

import { TRPCError } from "@trpc/server";
import {
  hasRelativeDays,
  resolveRelativeDays,
  type ViewFilter,
} from "@synap-core/types";
import {
  ProfileResolutionService,
  ViewFilterCompiler,
  getDb,
  personTimeZone,
  type StatusFilterSubject,
  isHiddenFieldError,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import { ENTITY_LIST_MAX_FILTERS } from "./entity-list-filters-schema.js";
import { assertKnownProfileSlug } from "./assert-known-profile-slug.js";
import { relationFilterFloor } from "../access/entity-read-floor.js";
import { resolveFacetVisibilityScope } from "./workspace-membership.js";

export {
  ENTITY_LIST_MAX_FILTERS,
  EntityListFiltersSchema,
} from "./entity-list-filters-schema.js";

const PROPERTY_PREFIX = "properties.";

/** The property slugs a filter list names (`properties.<slug>` fields). */
export function filteredPropertySlugs(
  filters: readonly ViewFilter[]
): string[] {
  return [
    ...new Set(
      filters
        .filter((f) => f.field.startsWith(PROPERTY_PREFIX))
        .map((f) => f.field.slice(PROPERTY_PREFIX.length))
    ),
  ];
}

function badRequest(message: string): TRPCError {
  return new TRPCError({ code: "BAD_REQUEST", message });
}

/** Every value type each property slug is declared with, across these kind rows. */
async function declaredValueTypes(
  profileIds: readonly string[],
  workspaceId: string | null | undefined
): Promise<Map<string, Set<string>>> {
  const resolver = new ProfileResolutionService(await getDb());
  const declared = new Map<string, Set<string>>();
  for (const profileId of profileIds) {
    for (const prop of await resolver.getEffectiveProperties(
      profileId,
      workspaceId
    )) {
      const types = declared.get(prop.slug) ?? new Set<string>();
      types.add(prop.valueType);
      declared.set(prop.slug, types);
    }
  }
  return declared;
}

/**
 * `entities.aggregate`'s fields, checked as a filter's are: `field` is a
 * NUMBER the kind declares, `dateField` (when given) a DATE it declares, and
 * neither is a secret (an aggregate is an oracle over the value too). Throws
 * BAD_REQUEST naming the fix; a role's properties live on its facet.
 */
export async function assertAggregateFields(args: {
  profileSlug: string;
  kindProfileIds: readonly string[];
  workspaceId: string | null | undefined;
  /** Absent: `fn: "count"` reads no number. */
  field?: string;
  dateField?: string;
}): Promise<void> {
  const { profileSlug, kindProfileIds, workspaceId, field, dateField } = args;
  if (kindProfileIds.length === 0) {
    throw badRequest(
      `profileSlug "${profileSlug}" names a role, not a kind: a role's properties live on its facet, so they cannot be summed here`
    );
  }
  const declared = await declaredValueTypes(kindProfileIds, workspaceId);
  for (const [slug, wanted] of [
    ...(field !== undefined ? [[field, "number"] as const] : []),
    ...(dateField ? [[dateField, "date"] as const] : []),
  ] as const) {
    const types = declared.get(slug);
    if (!types) {
      throw badRequest(`Unknown property "${slug}" on kind "${profileSlug}"`);
    }
    if (types.has("secret")) {
      throw badRequest(`Property "${slug}" is a secret and cannot be read`);
    }
    if ([...types].some((t) => t !== wanted)) {
      throw badRequest(
        `Property "${slug}" of kind "${profileSlug}" is a ${[...types].join(" or ")}, not a ${wanted}`
      );
    }
  }
}

/**
 * The SQL condition for `filters` on an entity list, or `null` when there is
 * none. Throws BAD_REQUEST for a property filter without a kind, an unknown
 * property, a secret property, or a filter the compiler cannot compile.
 *
 * `kindProfileIds`: the KIND profile rows the list's `profileSlug` resolved to
 * (never its role rows: a role's properties live on the facet, not in the
 * entity's `properties` the compiler reads). `undefined` = no `profileSlug`.
 *
 * `statusSubject`: set when `profileSlug` names a ROLE — a `status` /
 * `statusCategory` clause then reads that role's facet, not the entity
 * (`StatusFilterSubject`). Unset = a kind (or no slug): the entity's columns.
 */
export async function entityListFiltersWhere(args: {
  filters: readonly ViewFilter[];
  profileSlug: string | undefined;
  kindProfileIds: readonly string[] | undefined;
  workspaceId: string | null | undefined;
  statusSubject?: StatusFilterSubject;
  /**
   * Who reads the list: a `relation` clause counts only links whose other
   * end this reader may read (`relationFilterFloor`), and a day relative to
   * today (`@today-7`) is THEIR day, in their time zone (a goal's check: its
   * owner's).
   */
  readerUserId: string;
}): Promise<SQL | null> {
  const {
    profileSlug,
    kindProfileIds,
    workspaceId,
    statusSubject,
    readerUserId,
  } = args;
  const filters = await withReaderDays(args.filters, readerUserId);
  if (filters.length === 0) return null;
  if (filters.length > ENTITY_LIST_MAX_FILTERS) {
    throw badRequest(
      `At most ${ENTITY_LIST_MAX_FILTERS} filters per request (got ${filters.length})`
    );
  }

  const slugs = filteredPropertySlugs(filters);
  const database = await getDb();
  let scopeProfileIds: string[] | undefined;
  let subject = statusSubject;
  if (slugs.length > 0) {
    if (!profileSlug) {
      throw badRequest(
        `A filter on a property (${slugs.map((s) => PROPERTY_PREFIX + s).join(", ")}) needs profileSlug: properties are declared per kind`
      );
    }
    // A role with no kind row: its fields live on its facet, and are read
    // there, checked against the ROLE's declared fields by the same rules.
    const roleIds =
      !kindProfileIds || kindProfileIds.length === 0
        ? (statusSubject?.roleProfileIds ?? [])
        : [];
    if ((!kindProfileIds || kindProfileIds.length === 0) && !roleIds.length) {
      throw badRequest(
        `profileSlug "${profileSlug}" names a role, not a kind: a role's properties live on its facet, so they cannot be filtered here`
      );
    }
    const declaredOn = roleIds.length ? [...roleIds] : [...kindProfileIds!];
    if (roleIds.length) subject = { ...statusSubject!, fieldsOnFacet: true };
    else scopeProfileIds = declaredOn;
    const owner = roleIds.length ? "role" : "kind";

    // Every value type each slug is declared with, across the kind's (or the
    // role's) rows (a slug declared secret on ANY of them is refused).
    const declared = await declaredValueTypes(declaredOn, workspaceId);
    for (const slug of slugs) {
      const types = declared.get(slug);
      if (!types) {
        throw badRequest(
          `Unknown property "${slug}" on ${owner} "${profileSlug}"`
        );
      }
      if (types.has("secret")) {
        throw badRequest(
          `Property "${slug}" is a secret and cannot be filtered`
        );
      }
    }
  }

  try {
    return await new ViewFilterCompiler(database).compileFilters(
      [...filters],
      scopeProfileIds,
      undefined,
      // The lens the checks above read: `undefined` (a goal's project across
      // spaces) sees every space's fields, as they do.
      workspaceId,
      subject,
      relationFilterFloor(readerUserId)
    );
  } catch (error) {
    throw new TRPCError({
      // A hidden field is a refusal, not a bad filter (team roles, step 5).
      code: isHiddenFieldError(error) ? "FORBIDDEN" : "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Invalid filter",
      cause: error,
    });
  }
}

/**
 * The filters with every relative day (`@today`, `@today-7`) resolved to the
 * calendar day it names in the reader's time zone (`users.timezone`, read
 * through `personTimeZone`). No relative day: no read.
 */
export async function withReaderDays<T extends { value?: unknown }>(
  filters: readonly T[],
  readerUserId: string
): Promise<T[]> {
  if (!hasRelativeDays(filters)) return [...filters];
  return resolveRelativeDays(
    filters,
    await personTimeZone(await getDb(), readerUserId)
  );
}

/** The KIND rows of a slug (none when it names only a role). */
async function kindRowsOf(profileSlug: string): Promise<string[]> {
  const rows = await assertKnownProfileSlug(await getDb(), profileSlug);
  return rows.filter((r) => r.profileKind !== "role").map((r) => r.id);
}

/**
 * `filters` on the records of ONE kind or role, outside a list read (a goal's
 * check asking which records of its job are missing): the same door, the
 * slug's rows resolved here, every space's declarations read (as the list
 * does for a goal). A role with no kind row reads its fields and status on
 * its facet, under the reader's lens across spaces (as a goal's board does).
 * `null` when there is no filter.
 */
export async function kindFiltersWhere(
  filters: readonly ViewFilter[] | undefined,
  profileSlug: string,
  readerUserId: string
): Promise<SQL | null> {
  if (!filters || filters.length === 0) return null;
  const rows = await assertKnownProfileSlug(await getDb(), profileSlug);
  const kindProfileIds = rows
    .filter((r) => r.profileKind !== "role")
    .map((r) => r.id);
  const roleProfileIds = rows
    .filter((r) => r.profileKind === "role")
    .map((r) => r.id);
  return entityListFiltersWhere({
    filters,
    profileSlug,
    kindProfileIds,
    workspaceId: undefined,
    readerUserId,
    ...(kindProfileIds.length === 0 && roleProfileIds.length > 0
      ? {
          statusSubject: {
            roleProfileIds,
            facetScope: await resolveFacetVisibilityScope(
              readerUserId,
              undefined
            ),
          },
        }
      : {}),
  });
}

/**
 * The labels a kind declares for these property slugs (`uiHints.label`), for
 * the words of a grade. A slug with no label is left out: the caller puts it
 * in words. Every space's declarations, as a goal's count reads them.
 */
export async function declaredLabels(
  profileSlug: string,
  slugs: readonly string[]
): Promise<Record<string, string>> {
  const resolver = new ProfileResolutionService(await getDb());
  const out: Record<string, string> = {};
  for (const profileId of await kindRowsOf(profileSlug)) {
    for (const prop of await resolver.getEffectiveProperties(profileId)) {
      const label = (prop.uiHints as { label?: unknown } | null)?.label;
      if (slugs.includes(prop.slug) && typeof label === "string" && label)
        out[prop.slug] ??= label;
    }
  }
  return out;
}
