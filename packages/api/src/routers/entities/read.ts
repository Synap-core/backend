/**
 * Entities Router — reads (Wave 3 router-decomposition).
 *
 * `countByProfile(All)`, `groupByFacetStatus`, `list`, `listGlobal`,
 * `listMulti`, `listSavedUrls`, `search`, `getByDocumentId`. `get` itself
 * stays in the `entities.ts` barrel (identity-wide contract tripwire).
 */

import { z } from "zod";
import {
  workspaceProcedure,
  protectedProcedure,
  podProcedure,
} from "../../trpc.js";
import {
  db,
  eq,
  desc,
  and,
  or,
  ilike,
  isNull,
  gte,
  lt,
  inArray,
  subjectsFromElsewhereWhere,
  getDb,
  ProfileResolutionService,
  ProfileRepository,
  eventRepository,
  EntityRepository,
  facetRoleExists,
  profileSlugScopeConditionFromRows,
  drizzleSql,
  listableEntityWhere,
  type SQL,
  type StatusFilterSubject,
  assertFieldVisible,
  getRequestViewerMask,
} from "@synap/database";
import { entities, profiles } from "@synap/database/schema";
import { EntitySchema } from "@synap-core/types";
import { TITLE_HARD_MAX } from "@synap-core/types/titles";
import { DAY_MS } from "@synap-core/types/time";
import { TRPCError } from "@trpc/server";
import { assertKnownProfileSlug } from "../../utils/assert-known-profile-slug.js";
import { isCreatableProfile } from "../../utils/creatable-profile.js";
import {
  entityListOrderBySchema,
  entityListOrderBySql,
  lastInteractionWindowFields,
  lastInteractionWindowWhere,
} from "../../utils/entity-list-sort.js";
import {
  paginatedInput,
  buildPaginatedResponse,
} from "../../utils/pagination.js";
import {
  EntityListFiltersSchema,
  assertAggregateFields,
  entityListFiltersWhere,
} from "../../utils/entity-list-filters.js";
import {
  ENTITY_AGGREGATE_FNS,
  TIME_READ_CAPS,
  type EntityAggregateAnswer,
} from "@synap-core/types/cell-bridge";
import {
  notInAnyProjectWhere,
  projectLensWhere,
  facetInWorkspaceLensWhere,
} from "../../utils/project-scope.js";
import {
  resolveFacetVisibilityScope,
  withRequestGrantSpaces,
} from "../../utils/workspace-membership.js";
import {
  groupThingsByStatus,
  roleVisibilityConditions,
} from "../../services/lifecycle/status-groups.js";
import {
  entityReadVisibleWhere,
  entityLensWhere,
  toApiEntity,
  toApiEntitiesWithFacets,
  toApiEntitiesWithFacetRows,
  countEntitiesByProfile,
} from "./helpers.js";

/** `entities.list`'s input: its filters plus the page and the row shape. */
const entityListInput = paginatedInput.extend({
  profileSlug: z.string().optional(),
  /** When true and profileSlug is set, also return entities of child profiles.
   *  e.g. profileSlug='person' + includeDescendants=true → returns person + contact + any custom children. */
  includeDescendants: z.boolean().optional().default(false),
  /** When true, only return global entities */
  globalOnly: z.boolean().optional().default(false),
  /**
   * PRODUCT DECISION (scoped default, 2026-06-15): when a workspace is
   * active, the list returns ONLY that workspace's entities — pod-wide
   * (workspaceId IS NULL) rows are NOT mixed in, so a focused workspace
   * lens no longer bleeds pod-wide notes/captures. Defaults to `false`;
   * an EXPLICITLY pod-scoped/global view (the CRM's pod-wide person/company
   * reads, the user-floor Hub endpoints) passes `includePodWide: true` to
   * restore the union (this workspace's rows OR pod-wide globals). No data
   * is migrated. Ignored for `globalOnly` and workspace-less callers (those
   * already return pod-wide-only / the full user floor).
   */
  //
  // POD-SCOPE KINDS (FX-B1): omitted is NOT false. A list filtered to a
  // pod-scope kind (`profileSlug` naming a kind with entityScope 'pod',
  // e.g. person/company/task) or to a role (`facetSlug`) includes that
  // kind's pod-wide rows in a workspace lens — a pod-scope kind is by
  // definition visible in every space. Pass `false` explicitly for
  // stamped-only rows. Unfiltered lists keep the scoped default.
  includePodWide: z.boolean().optional(),
  /**
   * Explicit list lens. `undefined` falls back to ctx.workspaceId for
   * backwards compatibility; `null` returns the caller's pod-wide rows.
   */
  workspaceId: z.string().uuid().nullable().optional(),
  /**
   * With a space lens: also the records kept in ANOTHER space that a run in
   * this one can be about (`subjectsFromElsewhereWhere`), for a form that
   * chooses a run's subject.
   */
  forRunHere: z.boolean().optional(),
  /**
   * Project LENS (project-centric-scope) — narrow to one project's data.
   * In the INPUT (not a header) so it lands in the React Query key and the
   * cache separates per project. A lens only narrows: access is enforced by
   * the floor (`entityWriteVisibleWhere`, which already grants project members);
   * a forged id can never widen.
   */
  projectId: z.string().uuid().optional(),
  /**
   * The lens model's "this space × this project" (BRIEF-lens-model):
   * with `projectId` AND a workspace lens, keep the WORKSPACE scope and
   * narrow it by the project, instead of replacing it with the user floor
   * (the project across every space). Opt-in so every existing caller
   * (Hub/MCP/IS project reads) keeps the project-across-spaces answer.
   * Ignored without `projectId` or without a workspace lens.
   */
  projectWithinWorkspace: z.boolean().optional(),
  /**
   * "Not in a project" — only the things filed into NO live project
   * the caller can see (`notInAnyProjectWhere`), the other half of
   * `projectId`. Narrowed only by an EXPLICIT `workspaceId` — the
   * active-space header is ignored, so with none it is the user floor,
   * exactly what `countWithoutProject` counts. Giving it with
   * `projectId` is a contradiction and a 400.
   */
  withoutProject: z.boolean().optional(),
  /** Filter to entities materialized from a specific proposal (provenance). */
  sourceProposalId: z.string().uuid().optional(),
  /**
   * Facet filter (Kind + Facets): only return entities carrying a live
   * facet of this role-profile. Resolved to `facetProfileId` via slug
   * lookup when only the slug is given; `facetProfileId` wins if both
   * are provided.
   */
  facetSlug: z.string().optional(),
  facetProfileId: z.string().uuid().optional(),
  /**
   * Kind + Facets, opt-in rich annotation. Default `false` keeps the
   * response byte-identical to today's: `facetSlugs` only. Set `true` to
   * ALSO get `facets` — each live facet's overlay `properties`/`status`
   * beside its slug — for a list page that must read a facet property
   * (e.g. the CRM's `leadStage: "prospect"`, invisible in a slug alone).
   * Costs the same ONE batched query under the SAME visibility lens; it
   * only widens the projection, so it is never an N+1.
   */
  includeFacets: z.boolean().optional().default(false),
  /**
   * CREATION-DATE WINDOW — half-open `[createdAfter, createdBefore)`.
   *
   * `createdAfter` is INCLUSIVE (`>=`) and `createdBefore` is EXCLUSIVE
   * (`<`), so consecutive windows TILE: a week boundary belongs to
   * exactly one of the two weeks, never both and never neither. Either
   * bound may be given alone (an open-ended window).
   *
   * WHY IT LIVES IN SQL, not in the client. Without it, "the knowledge I
   * captured this week, by kind" cannot be asked in one query: a caller
   * must page the whole descending list and filter locally, which SILENTLY
   * UNDER-REPORTS the moment the pod holds more than `limit` newer rows —
   * the same failure `owed-outputs.ts` explicitly refused to ship. It also
   * fixes `total`, which is computed from these same conditions.
   *
   * NOT NAMED `since`. That token already means REPLAY CURSOR in six
   * places in this codebase; a third meaning for the same word on a read
   * door is how two different questions end up sharing one param.
   *
   * `z.coerce.date()` so an ISO-8601 string over the wire (tRPC httpLink,
   * the Hub forwarder, MCP) and a real `Date` from a typed caller both
   * arrive as a `Date` — the type Drizzle binds against a `timestamp`
   * column. An unparseable string is a Zod 400, never a silent `NaN` that
   * would compare false against every row.
   */
  createdAfter: z.coerce.date().optional(),
  createdBefore: z.coerce.date().optional(),
  /**
   * Sort, applied in SQL BEFORE limit/offset (see `entity-list-sort.ts`):
   * page 2 continues page 1 in this order. Omitted = newest created first.
   */
  orderBy: entityListOrderBySchema.optional(),
  /**
   * LAST-INTERACTION WINDOW — "who haven't I spoken to in a month" =
   * `lastInteractionBefore: <now-30d>` + `includeNever: true`. Half-open
   * like the creation window; `includeNever` admits the never-contacted.
   * One rule for every door: `lastInteractionWindowWhere`.
   */
  ...lastInteractionWindowFields,
  /**
   * Column and property filters (APP-ACCESS plan §3 R2): the view filter
   * grammar, at most 10 clauses, ANDed after the read floor so they
   * only narrow. A `properties.<slug>` clause needs `profileSlug`
   * naming a kind that declares it; a secret property is refused
   * (`entityListFiltersWhere`).
   */
  filters: EntityListFiltersSchema.optional(),
});

/**
 * `entities.count`'s input: the list's filters, without the page or the row
 * shape. A count answers exactly what the list would page through.
 */
export const entityListCountInput = entityListInput.omit({
  limit: true,
  offset: true,
  includeFacets: true,
  orderBy: true,
});

/**
 * THE list WHERE: the read floor, the lens and every filter `entities.list`
 * takes, built once for `list` (its page and its `total`) and for `count`, so
 * a count of N always opens a list of N. An unknown or malformed filter
 * throws, never narrows to nothing.
 */
/**
 * `count`'s read. `inSpaces` narrows it to things homed in these spaces (the
 * frame door's project lens for a limited key); it can only remove rows.
 */
export async function countEntities(
  input: z.infer<typeof entityListCountInput>,
  ctx: { userId: string; workspaceId?: string | null },
  inSpaces?: readonly string[]
): Promise<{ total: number }> {
  const { conditions } = await entityListConditions(input, ctx, inSpaces);
  const [row] = await db
    .select({ count: drizzleSql<number>`count(*)::int` })
    .from(entities)
    .where(and(...conditions));
  return { total: row?.count ?? 0 };
}

/**
 * `entities.aggregate`'s input: the count's filters, one kind, the NUMBER
 * field read, what is made of it (`fn`), and the dates it is read over.
 */
export const entityAggregateInput = entityListCountInput
  .extend({
    /** One kind: its fields are what `field` and `dateField` are checked on. */
    profileSlug: z.string().min(1),
    /**
     * A number field of the kind. Only values stored as numbers are counted.
     * Not with `fn: "count"`, which reads no number.
     */
    field: z.string().min(1).max(200).optional(),
    fn: z.enum(ENTITY_AGGREGATE_FNS),
    /** The lifecycle keys it reads, ANDed onto the filters. */
    statuses: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
    /** A date field of the kind; left out: when the record was made. */
    dateField: z.string().min(1).max(200).optional(),
    /** Only the records dated within the last N days. */
    windowDays: z
      .number()
      .int()
      .min(1)
      .max(TIME_READ_CAPS.dated.narrowedDays)
      .optional(),
    /**
     * A goal: its project across every space the reader may read (as the
     * board reads it); the space lens is then ignored.
     */
    trackId: z.string().uuid().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.fn !== "count" && input.field === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["field"],
        message: `fn "${input.fn}" reads a number field: give field`,
      });
  });

export interface AggregateOptions {
  /**
   * Nothing dated before this moment is read, whatever the window. The
   * pod's own first count of a goal sets it (`tracks/goal-measured.ts`),
   * never a wire input.
   */
  notBefore?: Date;
  /** As `countEntities`: a narrow to these spaces, it only removes rows. */
  inSpaces?: readonly string[];
}

/**
 * An ISO date, or a date and time, whose every part is in range for a
 * `timestamptz` cast (hours to 23, minutes and seconds to 59, an offset to
 * 14 hours). Whether the day exists in its month is {@link dayExists}'s.
 */
const ISO_DATE_RE =
  "^[1-9][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])([T ]([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\\.[0-9]+)?)?(Z|[+-](0[0-9]|1[0-4])(:?[0-5][0-9])?)?)?$";

/**
 * The day of a text that matches {@link ISO_DATE_RE} exists in its month
 * (2026-02-31 does not): only then is it cast. A cast that fails would fail
 * the whole read, for good; such a record counts as undated instead.
 */
const dayExists = (text: SQL) =>
  drizzleSql`(substr(${text}, 9, 2)::int <= extract(day FROM make_date(substr(${text}, 1, 4)::int, substr(${text}, 6, 2)::int, 1) + interval '1 month' - interval '1 day')::int)`;

/**
 * `aggregate`'s read: THE list WHERE (`entityListConditions`), and one SQL
 * aggregate of `properties->>field` over it. Only a value stored as a JSON
 * number is counted; every other record it reads is `skipped`, never read
 * as 0. Where the date is read (a window, a `notBefore`, or `latest`), a
 * record whose `dateField` holds no date is skipped too: it may belong in the
 * window. A failed read throws.
 */
export async function aggregateEntities(
  raw: z.input<typeof entityAggregateInput>,
  ctx: {
    userId: string;
    workspaceId?: string | null;
    agentUserId?: string | null;
  },
  opts: AggregateOptions = {}
): Promise<EntityAggregateAnswer> {
  const { field, fn, statuses, dateField, windowDays, trackId, ...rest } =
    entityAggregateInput.parse(raw);
  // Hidden fields (team roles, step 5): a number read over a field hidden
  // from the reader (a goal's check included) is refused, named.
  const viewerMask = getRequestViewerMask();
  // No kind named: a field hidden for ANY kind is refused (null).
  const maskKinds = rest.profileSlug ? [rest.profileSlug] : null;
  if (field) assertFieldVisible(viewerMask, maskKinds, field, "add up");
  if (dateField)
    assertFieldVisible(viewerMask, maskKinds, dateField, "read dates of");
  let projectId = rest.projectId;
  let workspaceId = rest.workspaceId;
  if (trackId) {
    // As the board: the goal's project, across every space the reader reads.
    const { getTrack } =
      await import("../../services/tracks/tracks-service.js");
    const track = await getTrack(trackId, {
      userId: ctx.userId,
      agentUserId: ctx.agentUserId,
    });
    if (!track) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Goal not found" });
    }
    if (projectId && projectId !== track.projectId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "trackId belongs to another project than projectId.",
      });
    }
    projectId = track.projectId;
    workspaceId = undefined;
  }
  const filters = [
    ...(rest.filters ?? []),
    ...(statuses
      ? [{ field: "status", operator: "in" as const, value: statuses }]
      : []),
  ];
  const listInput = {
    ...rest,
    projectId,
    workspaceId,
    filters: filters.length > 0 ? filters : undefined,
  };
  const { conditions, kindProfileIds, lensWorkspaceId } =
    await entityListConditions(
      listInput,
      trackId ? { userId: ctx.userId, workspaceId: null } : ctx,
      opts.inSpaces
    );
  await assertAggregateFields({
    profileSlug: rest.profileSlug,
    kindProfileIds,
    workspaceId: lensWorkspaceId,
    field,
    dateField,
  });

  const value = drizzleSql`(${entities.properties} -> ${field ?? ""}::text)`;
  // `count` with no field reads no number: every record it reads is counted.
  const isNumber =
    field === undefined
      ? drizzleSql`true`
      : drizzleSql`coalesce(jsonb_typeof(${value}) = 'number', false)`;
  const number = drizzleSql`(CASE WHEN ${isNumber} THEN (${entities.properties} ->> ${field}::text)::numeric END)`;
  const dateText = drizzleSql`(${entities.properties} ->> ${dateField ?? ""}::text)`;
  // Nested CASEs: the day is read only once the shape is known, and the cast
  // only once the day exists.
  const dated = dateField
    ? drizzleSql`(CASE WHEN jsonb_typeof(${entities.properties} -> ${dateField}::text) = 'string' AND ${dateText} ~ ${ISO_DATE_RE}::text THEN (CASE WHEN ${dayExists(dateText)} THEN ${dateText}::timestamptz END) END)`
    : drizzleSql`${entities.createdAt}`;
  const windowStart = windowDays ? Date.now() - windowDays * DAY_MS : undefined;
  const from =
    windowStart !== undefined || opts.notBefore
      ? new Date(
          Math.max(
            windowStart ?? -Infinity,
            opts.notBefore?.getTime() ?? -Infinity
          )
        )
      : undefined;
  const readsDate = from !== undefined || fn === "latest";
  const inWindow = from
    ? drizzleSql`coalesce(${dated} >= ${from.toISOString()}::timestamptz, false)`
    : drizzleSql`true`;
  // Only a property date can be missing: when the record was made never is.
  const undated =
    readsDate && dateField ? drizzleSql`(${dated} IS NULL)` : drizzleSql`false`;
  const counted = drizzleSql`(${inWindow} AND ${isNumber})`;
  const aggregate = {
    sum: drizzleSql`sum(${number}) FILTER (WHERE ${counted})`,
    avg: drizzleSql`avg(${number}) FILTER (WHERE ${counted})`,
    min: drizzleSql`min(${number}) FILTER (WHERE ${counted})`,
    max: drizzleSql`max(${number}) FILTER (WHERE ${counted})`,
    latest: drizzleSql`(array_agg(${number} ORDER BY ${dated} DESC, ${entities.createdAt} DESC, ${entities.id} DESC) FILTER (WHERE ${counted} AND ${dated} IS NOT NULL))[1]`,
    // Each record once, whatever moved it since: how many it reads.
    count: drizzleSql`count(*) FILTER (WHERE ${counted})`,
  }[fn];
  const [row] = await db
    .select({
      value: drizzleSql<number | null>`(${aggregate})::float8`,
      counted: drizzleSql<number>`(count(*) FILTER (WHERE ${counted}))::int`,
      skipped: drizzleSql<number>`(count(*) FILTER (WHERE (${inWindow} AND NOT ${isNumber}) OR ${undated}))::int`,
    })
    .from(entities)
    .where(and(...conditions));
  const countedRows = Number(row?.counted ?? 0);
  return {
    value:
      fn === "count"
        ? countedRows
        : countedRows > 0 && row?.value !== null && row?.value !== undefined
          ? Number(row.value)
          : null,
    counted: countedRows,
    skipped: Number(row?.skipped ?? 0),
  };
}

async function entityListConditions(
  input: z.infer<typeof entityListCountInput>,
  ctx: { userId: string; workspaceId?: string | null },
  inSpaces?: readonly string[]
): Promise<{
  conditions: SQL[];
  facetVisibilityScope: Awaited<ReturnType<typeof resolveFacetVisibilityScope>>;
  /** The KIND rows `profileSlug` resolved to (none: no slug, or a role). */
  kindProfileIds: string[];
  /** The space the lens reads its kinds' fields in (`undefined`: every overlay). */
  lensWorkspaceId: string | null | undefined;
}> {
  // Scoped-by-default: with an active workspace and includePodWide=false,
  // return ONLY that workspace's rows. includePodWide=true restores the
  // legacy "workspace OR pod-wide globals" union. globalOnly / workspace-less
  // callers are unaffected (they already resolve to pod-wide-only below).
  //
  // Role-as-lens (Phase 2): when filtering by facetSlug/facetProfileId,
  // masters are often pod-wide (entityScope pod) with a role hat. Default
  // includePodWide=true so "list leads in CRM" returns pod-wide persons
  // wearing `lead`, not an empty page. Explicit includePodWide:false still
  // wins for callers that want workspace-only rows.
  //
  // Pod-scope kind (FX-B1): `profileSlug` naming a kind whose entityScope
  // is 'pod' unions its pod-wide rows by default too — those rows ARE the
  // kind's home, so a workspace-lensed People/contacts read must not drop
  // them. Resolved once here and reused by the slug branch below.
  const slugProfiles = input.profileSlug
    ? await assertKnownProfileSlug(await getDb(), input.profileSlug)
    : null;
  // A slug naming a ROLE is a facet filter (routed to the facet EXISTS
  // below), so it takes the facet default: widened, like facetSlug.
  const podScopeKindFilter =
    slugProfiles?.some(
      (p) => p.profileKind === "role" || p.entityScope === "pod"
    ) ?? false;
  const includePodWideEffective =
    input.includePodWide === true ||
    (input.includePodWide === undefined &&
      (podScopeKindFilter || Boolean(input.facetSlug || input.facetProfileId)));
  // An ABSENT header (`ctx.workspaceId` null — every Hub/MCP forwarder that
  // was given no lens) is "no lens", NOT the explicit pod-wide-only `null`
  // `resolveFacetVisibilityScope` reserves for `input.workspaceId: null`.
  // Passing it through floored the FACET half at base-only facets while the
  // entity half used the full user floor, so every workspace-lensed role
  // (grp-interrogation in Foundation) vanished from an unlensed
  // get_entities(facetSlug) and its rows lost their facetSlugs (X1).
  //
  // "Not in a project" is an inbox over EVERYTHING the caller can read:
  // only an explicit `workspaceId` narrows it, never the active-space
  // header (relay sends it on every request, the desktop through its
  // workspace link) — the list must open exactly what
  // `countWithoutProject` counted.
  const lensWorkspaceId =
    input.workspaceId !== undefined
      ? input.workspaceId
      : input.withoutProject
        ? undefined
        : (ctx.workspaceId ?? undefined);
  // Space × project: the project narrows THIS workspace (never replaces it).
  const projectReplacesScope =
    !!input.projectId &&
    !(input.projectWithinWorkspace === true && lensWorkspaceId);
  const facetVisibilityScope = await resolveFacetVisibilityScope(
    ctx.userId,
    projectReplacesScope ? undefined : lensWorkspaceId
  );
  // The scope rule (unified, floor-first):
  //   • PROJECT lens → the full user floor (incl. the project-membership
  //     branch, so a member sees the project ACROSS workspaces); the
  //     `projectLensWhere` narrow below restricts to that project.
  //   • EXPLICIT globals-only (`globalOnly`, or an explicit `workspaceId:
  //     null`) → pod-wide globals only.
  //   • a SPECIFIC workspace (input or the active-ws header) → that workspace.
  //   • NO lens at all (no input workspaceId AND no header) → the USER FLOOR
  //     (all the user's workspaces + globals), NOT globals-only. This is the
  //     "no lens = everything you can access" rule and makes `.list` with no
  //     lens a strict superset of (and the replacement for) `.listAll`.
  //   • `projectWithinWorkspace` + a workspace lens → that workspace, and the
  //     project narrow below intersects it (space × project).
  let workspaceScopeCondition;
  if (projectReplacesScope) {
    workspaceScopeCondition = entityReadVisibleWhere(ctx.userId);
  } else if (input.globalOnly || input.workspaceId === null) {
    workspaceScopeCondition = entityLensWhere(ctx.userId, null);
  } else if (lensWorkspaceId) {
    workspaceScopeCondition = entityLensWhere(ctx.userId, lensWorkspaceId, {
      includePodWide: includePodWideEffective,
    });
    if (input.forRunHere) {
      const elsewhere = await subjectsFromElsewhereWhere(
        await getDb(),
        lensWorkspaceId,
        ctx.userId
      );
      if (elsewhere)
        workspaceScopeCondition = or(
          workspaceScopeCondition,
          and(entityReadVisibleWhere(ctx.userId), elsewhere)
        );
    }
  } else {
    workspaceScopeCondition = entityReadVisibleWhere(ctx.userId);
  }
  // Visibility is enforced at QUERY level — `list` is a `podProcedure`, so there
  // is NO procedure-level workspace gate. `workspaceScopeCondition` delegates to
  // `entityLensWhere`/`entityWriteVisibleWhere`, which restrict rows to the user floor
  // (workspace membership + pod-personal + project membership). `userId` is a
  // security predicate there, not mere attribution.
  // THE listing rule (D8 probe rows + B5 demo rows) — still readable by
  // id. The project lens is the demo toggle: lensed, demo rows show.
  const conditions: any[] = [
    isNull(entities.deletedAt),
    listableEntityWhere({ projectLens: input.projectId }),
    // A pure narrow, ANDed with the floor: the frame door's project lens read
    // by a key bound to a space or granted some (finding 23c828e9).
    ...(inSpaces ? [inArray(entities.workspaceId, [...inSpaces])] : []),
  ];

  if (input.sourceProposalId) {
    conditions.push(eq(entities.sourceProposalId, input.sourceProposalId));
  }

  // Whose status a `status` / `statusCategory` filter reads: set below
  // when `profileSlug` names a role (its facet holds the status).
  let statusSubject: StatusFilterSubject | undefined;
  if (input.profileSlug) {
    const database = await getDb();

    // Kind + Facets: a profileSlug can now name either a primary `kind`
    // (entities carry it as their `type`/profileId) or an attachable
    // `role` (entities carry it as a live facet). `convertToFacet` flips
    // profile_kind in place — same slug — so a slug that filtered by
    // `entities.type` before conversion must resolve to the SAME entities
    // via the facet-EXISTS after. Resolve ALL rows for the slug (a slug
    // can be carried by a system row AND a workspace-scope twin — the
    // legacy text match was row-blind, so the role routing must OR every
    // role row's id or entities faceted on the twin vanish).
    //
    // Resolved through the ONE slug lookup (`profileSlugRows`) the scope
    // predicate uses, then asserted non-empty: a slug naming no profile at
    // all would otherwise fall through to the row-blind `entities.type`
    // match, return `[]`, and be indistinguishable from a genuinely empty
    // list (the `crm-lead`-against-a-`lead`-workspace bug).
    // Resolved above (the pod-scope default needs it before the lens).
    const roleProfileIds = slugProfiles!
      .filter((p) => p.profileKind === "role")
      .map((p) => p.id);
    // The old `slugProfiles.length === 0 ||` disjunct is gone: the assert
    // above guarantees at least one row, so the zero-row fallback here is
    // unreachable. A slug carrying ONLY role rows now correctly yields no
    // kind branch instead of an `entities.type` match that never hits.
    const hasKindRow = slugProfiles!.some((p) => p.profileKind !== "role");

    const slugBranches: any[] = [];
    let kindBranch: SQL | undefined;
    if (roleProfileIds.length > 0) {
      // Role rows: match entities carrying a live facet, via the same
      // one-door EXISTS the `facetSlug` filter uses.
      slugBranches.push(
        facetRoleExists(database, roleProfileIds, facetVisibilityScope)
      );
    }
    if (hasKindRow) {
      // Kind rows (default / unconverted): match by primary type, with
      // optional descendant expansion over the kind hierarchy.
      const profileService = new ProfileResolutionService(database);
      let profileSlugs = [input.profileSlug];
      if (input.includeDescendants) {
        const descendants = await profileService.getDescendantSlugs(
          input.profileSlug,
          ctx.workspaceId ?? undefined
        );
        profileSlugs = [input.profileSlug, ...descendants];
      }

      // Use inArray for multiple slugs, eq for single (simpler query plan)
      kindBranch =
        profileSlugs.length === 1
          ? eq(entities.type, profileSlugs[0])
          : inArray(entities.type, profileSlugs);
      slugBranches.push(kindBranch);
    }
    conditions.push(
      slugBranches.length === 1 ? slugBranches[0] : or(...slugBranches)
    );
    // A role's status is its facet's, read under the same lens as the
    // facet EXISTS above; a kind twin's rows keep the entity column.
    if (roleProfileIds.length > 0) {
      statusSubject = {
        roleProfileIds,
        facetScope: facetVisibilityScope,
        ...(kindBranch ? { kindScope: kindBranch } : {}),
      };
    }

    // Pod-default and workspace-scoped profiles share the same read filter
    // (workspaceScopeCondition, computed above): workspace-only by default,
    // or workspace OR pod-wide globals when includePodWide is set.
    conditions.push(workspaceScopeCondition);
  } else {
    // No profile filter — same workspace scoping.
    conditions.push(workspaceScopeCondition);
  }

  // Project lens (project-centric-scope): narrow to the selected project's
  // data on top of the workspace scope. ANDed with the floor above, so it
  // can only narrow — never widen. Omitted when no project is selected.
  if (input.projectId) {
    conditions.push(projectLensWhere(entities.id, input.projectId));
  }
  if (input.withoutProject) {
    if (input.projectId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "withoutProject and projectId contradict each other — ask for one project or for the things in none",
      });
    }
    conditions.push(notInAnyProjectWhere(entities.id, ctx.userId));
  }

  // Facet filter (Kind + Facets): narrow to entities carrying a live
  // facet of the given role-profile, visible under the same lens as the
  // entity list itself.
  if (input.facetSlug || input.facetProfileId) {
    // Same multi-row rule as the profileSlug branch above: one slug can
    // be carried by several profile rows (system + workspace twins), and
    // a facet may sit on ANY of them — match every row's id, never a
    // findFirst pick.
    //
    // FAIL CLOSED on an unknown `facetSlug` — same door as the
    // `profileSlug` branch above. This used to push `false` and return an
    // empty page, which is exactly the silent-empty this workstream
    // exists to kill: "this pod has no such role" read as "no rows".
    const facetProfileIds = input.facetProfileId
      ? [input.facetProfileId]
      : (await assertKnownProfileSlug(db, input.facetSlug!)).map((p) => p.id);
    conditions.push(facetRoleExists(db, facetProfileIds, facetVisibilityScope));
  }

  // CREATION-DATE WINDOW. Pushed into SQL so it narrows BOTH the page and
  // the `count(*)` below — a post-filter would leave `total` describing a
  // different population than `items`, which is a lie a paginator cannot
  // recover from.
  //
  // An INVERTED window is a 400, never an empty page. `createdAfter` later
  // than `createdBefore` matches nothing, and "no rows" is indistinguishable
  // from "this pod holds nothing for that week" — exactly the silent-empty
  // this door already fails closed on for an unknown `profileSlug`.
  if (
    input.createdAfter &&
    input.createdBefore &&
    input.createdAfter.getTime() > input.createdBefore.getTime()
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "createdAfter must be earlier than createdBefore — that window is inverted and can never match a row",
    });
  }
  if (input.createdAfter) {
    conditions.push(gte(entities.createdAt, input.createdAfter));
  }
  if (input.createdBefore) {
    conditions.push(lt(entities.createdAt, input.createdBefore));
  }
  const interactionWindow = lastInteractionWindowWhere(input);
  if ("error" in interactionWindow) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: interactionWindow.error,
    });
  }
  if (interactionWindow.where) conditions.push(interactionWindow.where);

  // Filters narrow: ANDed with the floor above, never ORed with it.
  if (input.filters && input.filters.length > 0) {
    const filtersWhere = await entityListFiltersWhere({
      filters: input.filters,
      profileSlug: input.profileSlug,
      kindProfileIds: slugProfiles
        ?.filter((p) => p.profileKind !== "role")
        .map((p) => p.id),
      workspaceId: lensWorkspaceId,
      statusSubject,
      readerUserId: ctx.userId,
    });
    if (filtersWhere) conditions.push(filtersWhere);
  }
  return {
    conditions,
    facetVisibilityScope,
    kindProfileIds: (slugProfiles ?? [])
      .filter((p) => p.profileKind !== "role")
      .map((p) => p.id),
    lensWorkspaceId,
  };
}

/**
 * How many records of each kind `list({ profileSlug, workspaceId })` would
 * page through, in one grouped read under `list`'s own conditions
 * (`entityListConditions`). Only kinds a person creates records of, and only
 * those with at least one; largest first.
 *
 * As `list` does, a space lens reads a pod-scope kind WITH its pod-wide rows
 * and any other kind without, so a space is read at both widths. A slug that
 * also names a role counts its wearers too: it is counted by `countEntities`.
 */
async function countEntitiesPerKind(
  workspaceId: string | null | undefined,
  ctx: { userId: string; workspaceId?: string | null }
): Promise<Array<{ profileSlug: string; count: number }>> {
  const database = await getDb();
  const offered = new Set(
    (
      await new ProfileRepository(database).getAccessibleProfiles(
        ctx.userId,
        ctx.workspaceId ?? ""
      )
    )
      .filter(isCreatableProfile)
      .map((p) => p.slug)
  );
  if (offered.size === 0) return [];
  // Every row carrying the slug, as `list` resolves it (not only visible ones).
  const rows = await database.query.profiles.findMany({
    where: inArray(profiles.slug, [...offered]),
    columns: { slug: true, profileKind: true, entityScope: true },
  });
  const worn = new Set(
    rows.filter((p) => p.profileKind === "role").map((p) => p.slug)
  );
  const podScope = new Set(
    rows.filter((p) => p.entityScope === "pod").map((p) => p.slug)
  );

  const grouped = async (includePodWide: boolean) => {
    const { conditions } = await entityListConditions(
      entityListCountInput.parse({ workspaceId, includePodWide }),
      ctx
    );
    const counted = await db
      .select({
        slug: entities.type,
        count: drizzleSql<number>`count(*)::int`,
      })
      .from(entities)
      .where(and(...conditions, inArray(entities.type, [...offered])))
      .groupBy(entities.type);
    return new Map(counted.map((r) => [r.slug, r.count]));
  };
  const lensed = typeof (workspaceId ?? ctx.workspaceId) === "string";
  const narrow = await grouped(false);
  const wide = lensed && podScope.size > 0 ? await grouped(true) : narrow;

  const kinds = await Promise.all(
    [...offered].map(async (slug) => ({
      profileSlug: slug,
      count: worn.has(slug)
        ? (
            await countEntities(
              entityListCountInput.parse({ profileSlug: slug, workspaceId }),
              ctx
            )
          ).total
        : ((podScope.has(slug) ? wide : narrow).get(slug) ?? 0),
    }))
  );
  return kinds
    .filter((k) => k.count > 0)
    .sort(
      (a, b) => b.count - a.count || a.profileSlug.localeCompare(b.profileSlug)
    );
}

export const readProcs = {
  countByProfile: workspaceProcedure
    .output(
      z.object({
        counts: z.record(z.string(), z.number()),
      })
    )
    .query(async ({ ctx }) => {
      const counts = await countEntitiesByProfile({
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return { counts };
    }),

  /**
   * Pod-capable sibling of `countByProfile` — same counts, same facet merge,
   * one altitude higher.
   *
   * ALTITUDE: `protectedProcedure` with an OPTIONAL `workspaceId` (mirrors
   * `capabilities.compositions`). The Surfaces "Renderers" tab and every other
   * pod-altitude surface runs with NO active workspace, where the
   * `workspaceProcedure`-built `countByProfile` 400s ("Workspace ID required")
   * — a badge that cannot render at the altitude its app lives at.
   *
   * `workspaceId` NARROWS, it never widens: the owner-private floor is applied
   * FIRST and unconditionally (see `countEntitiesByProfile`), so passing a
   * workspace the caller cannot see yields zero rows rather than a leak. Omit
   * it for the pod floor.
   */
  countByProfileAll: protectedProcedure
    .input(z.object({ workspaceId: z.string().uuid().optional() }).optional())
    .output(
      z.object({
        counts: z.record(z.string(), z.number()),
      })
    )
    .query(async ({ ctx, input }) => {
      const counts = await countEntitiesByProfile({
        userId: ctx.userId,
        workspaceId: input?.workspaceId ?? null,
      });
      return { counts };
    }),

  /**
   * "Not in a project" — how many things are filed into no project, by kind.
   * The counts half of `list({ withoutProject: true })`: the SAME conditions
   * as that list with no lens (the user read floor, live, not a probe, not in
   * a live project), so `total` equals the list's `total` and a count of N
   * opens a list of N.
   *
   * By KIND (`entities.type`) only — a role is a hat the thing wears, not a
   * second thing, so `total` is the sum of `byProfile`. Sorted largest first.
   */
  countWithoutProject: protectedProcedure
    .output(
      z.object({
        total: z.number().int(),
        byProfile: z.array(
          z.object({ profileSlug: z.string(), count: z.number().int() })
        ),
      })
    )
    .query(async ({ ctx }) => {
      const rows = await db
        .select({
          profileSlug: entities.type,
          count: drizzleSql<number>`count(*)::int`,
        })
        .from(entities)
        .where(
          and(
            isNull(entities.deletedAt),
            // THE listing rule: no probe rows, no demo (sample-project) rows.
            listableEntityWhere(),
            entityReadVisibleWhere(ctx.userId),
            notInAnyProjectWhere(entities.id, ctx.userId)
          )
        )
        .groupBy(entities.type);
      const byProfile = rows.sort(
        (a, b) =>
          b.count - a.count || a.profileSlug.localeCompare(b.profileSlug)
      );
      return {
        total: byProfile.reduce((sum, r) => sum + r.count, 0),
        byProfile,
      };
    }),

  /** `list`'s totals by kind (`countEntitiesPerKind`). */
  countByKind: podProcedure
    .input(z.object({ workspaceId: z.string().uuid().nullable().optional() }))
    .output(
      z.object({
        kinds: z.array(
          z.object({ profileSlug: z.string(), count: z.number().int() })
        ),
      })
    )
    .query(async ({ input, ctx }) => ({
      kinds: await countEntitiesPerKind(input.workspaceId, ctx),
    })),

  /**
   * How many things `list` would page through for the same filters, with no
   * row read: the badge door (Hub `GET /entities/counts`). The SAME WHERE as
   * `list` (`entityListConditions`: the read floor, the lens, the request
   * grant, every filter), so it never counts a row the caller cannot list.
   */
  count: podProcedure
    .input(entityListCountInput)
    .output(z.object({ total: z.number().int() }))
    .query(({ input, ctx }) => countEntities(input, ctx)),

  /**
   * ONE NUMBER over what `count` would count (frame contract 65): the sum,
   * the mean, the least, the most or the latest of a number field the kind
   * declares, under the SAME WHERE (`entityListConditions`). Only values
   * stored as numbers are counted; `skipped` says how many records it read
   * hold none. What a goal's check reads to say "the paid invoices sum to at
   * least 10 000" (`measure.check`).
   */
  aggregate: podProcedure
    .input(entityAggregateInput)
    .output(
      z.object({
        value: z.number().nullable(),
        counted: z.number().int(),
        skipped: z.number().int(),
      })
    )
    .query(({ input, ctx }) => aggregateEntities(input, ctx)),

  /**
   * Kanban aggregation for a role facet: group the entities wearing role
   * `roleSlug` by their facet `status`, returning per-status `count` + the
   * first `firstN` entity ids (newest first) — the smallest primitive a kanban
   * adapter needs to render columns without pulling every row.
   *
   * A SIBLING of `list` (not a mode on it): `list` is already overloaded
   * (polymorphic profileSlug, facet filter, project/workspace lens, pagination,
   * descendants) and returns a paginated ITEMS shape; a grouped shape would
   * fork its output type conditionally. This keeps `list`'s contract stable.
   *
   * ONE grouped query over `entity_facets ⋈ entities`, under the SAME lens as
   * the entity list: the facet visibility predicate (`facetVisibilityConditions`)
   * AND the entity floor (`entityWriteVisibleWhere`, the userVisibleWhere-based
   * access scope), plus an optional project narrow. A NULL facet status is its
   * own group (the kanban "no status" column).
   */
  groupByFacetStatus: podProcedure
    .input(
      z.object({
        roleSlug: z.string(),
        /** List lens; `undefined` → active workspace, `null` → pod-wide only. */
        workspaceId: z.string().uuid().nullable().optional(),
        /** Optional project narrow (pure narrowing, like `list`). */
        projectId: z.string().uuid().optional(),
        /** Max entity ids returned per status group (0 = counts only). */
        firstN: z.number().int().min(0).max(50).default(10),
      })
    )
    .output(
      z.object({
        roleSlug: z.string(),
        groups: z.array(
          z.object({
            status: z.string().nullable(),
            count: z.number(),
            ids: z.array(z.string()),
          })
        ),
      })
    )
    .query(async ({ input, ctx }) => {
      // An ABSENT header (`ctx.workspaceId` null — every Hub/MCP forwarder that
      // was given no lens) is "no lens", NOT the explicit pod-wide-only `null`
      // `resolveFacetVisibilityScope` reserves for `input.workspaceId: null`.
      // Passing it through floored the FACET half at base-only facets while the
      // entity half used the full user floor, so every workspace-lensed role
      // (grp-interrogation in Foundation) vanished from an unlensed
      // get_entities(facetSlug) and its rows lost their facetSlugs (X1).
      const lensWorkspaceId =
        input.workspaceId !== undefined
          ? input.workspaceId
          : (ctx.workspaceId ?? undefined);

      // Resolve the role slug to its profile id(s) — every same-slug row (a
      // facet may sit on a system row OR a workspace-scope twin).
      //
      // FAIL CLOSED, same door as `list`/`search`/graph: a kanban mounted on a
      // slug this pod has no profile for (the `crm-lead`-against-a-`lead`-
      // workspace bug, which reproduces here verbatim) must get a typed error,
      // not empty columns indistinguishable from an empty pipeline.
      const roleProfiles = await assertKnownProfileSlug(db, input.roleSlug);
      const roleProfileIds = roleProfiles
        .filter((p) => p.profileKind === "role")
        .map((p) => p.id);
      if (roleProfileIds.length === 0) {
        // Slug EXISTS but names only primary kinds — a kind never carries
        // facets, so this grouping can never return anything. Same class of
        // caller error as an unknown slug; surface it rather than render
        // permanently empty columns.
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            `Profile "${input.roleSlug}" is a kind, not a role. ` +
            `groupByFacetStatus groups entities by their FACET status, so it ` +
            `only applies to role-profiles (profileKind: "role"). List the ` +
            `available roles (profiles.list) and use one of them.`,
        });
      }

      // THE ONE status grouping (`services/lifecycle/status-groups.ts`), shared with the
      // pipeline board — same lens, same SQL, newest first here.
      const groups = await groupThingsByStatus({
        subject: {
          kind: "role",
          profileIds: roleProfileIds,
          roleSlug: input.roleSlug,
        },
        conditions: await roleVisibilityConditions({
          userId: ctx.userId,
          lensWorkspaceId,
          projectId: input.projectId,
        }),
        firstN: input.firstN,
        order: "newest",
      });

      return {
        roleSlug: input.roleSlug,
        groups: groups.map((g) => ({
          status: g.status,
          count: g.count,
          ids: g.items.map((i) => i.id),
        })),
      };
    }),
  list: podProcedure.input(entityListInput).query(async ({ input, ctx }) => {
    const { conditions, facetVisibilityScope } = await entityListConditions(
      input,
      ctx
    );

    const results = await db.query.entities.findMany({
      where: and(...conditions),
      orderBy: entityListOrderBySql(input.orderBy),
      limit: input.limit + 1,
      offset: input.offset,
    });

    const totalRow = await db
      .select({ count: drizzleSql<number>`count(*)::int` })
      .from(entities)
      .where(and(...conditions));
    const total = totalRow[0]?.count ?? 0;

    // Kind + Facets annotation. The opt-in branch loads the rich rows (slug +
    // overlay) instead of slugs-only — same single batched query, same lens.
    // Unset/false takes the untouched default path.
    const annotated = input.includeFacets
      ? await toApiEntitiesWithFacetRows(results, facetVisibilityScope)
      : await toApiEntitiesWithFacets(results, facetVisibilityScope);

    const { items, pagination } = buildPaginatedResponse(
      annotated,
      input,
      total
    );

    return {
      items,
      pagination,
      total,
      /** @deprecated Use `items` instead */
      entities: items,
      /** @deprecated Use `pagination.hasMore` instead */
      hasMore: pagination.hasMore,
    };
  }),

  /**
   * List global entities (no workspace required)
   *
   * Returns only entities where workspaceId IS NULL.
   * Uses protectedProcedure — works even without an active workspace.
   */
  listGlobal: protectedProcedure
    .input(
      z.object({
        profileSlug: z.string().optional(),
        limit: z.number().min(1).max(100).default(50),
      })
    )
    .output(
      z.object({
        entities: z.array(EntitySchema),
      })
    )
    .query(async ({ input, ctx }) => {
      const conditions: any[] = [
        eq(entities.userId, ctx.userId),
        isNull(entities.workspaceId),
        // THE listing rule: no probe rows, no demo (sample-project) rows.
        listableEntityWhere(),
      ];

      if (input.profileSlug) {
        // Polymorphic (Kind + Facets); pod-personal list → pod-wide facet
        // lens (workspaceId: null) + owner floor. Fail closed first on a slug
        // that names no profile at all — otherwise the predicate's row-blind
        // kind branch returns `[]` and "no such vocabulary" reads as "empty".
        const database = await getDb();
        const slugRows = await assertKnownProfileSlug(
          database,
          input.profileSlug
        );
        conditions.push(
          profileSlugScopeConditionFromRows(
            database,
            input.profileSlug,
            slugRows,
            { userId: ctx.userId, workspaceId: null }
          )
        );
      }

      const results = await db.query.entities.findMany({
        where: and(...conditions),
        orderBy: [desc(entities.createdAt)],
        limit: input.limit,
      });

      return {
        entities: await toApiEntitiesWithFacets(
          results,
          withRequestGrantSpaces({ userId: ctx.userId, workspaceId: null })
        ),
      };
    }),

  /**
   * List entities across multiple workspaces the user has access to.
   *
   * Unlike `list` (which is workspace-scoped via header), this endpoint
   * accepts an explicit `workspaceIds` array and is callable without an
   * active workspace header. Useful for cross-workspace dashboards and
   * global search aggregation.
   *
   * Security: `workspaceIds` is silently filtered to workspaces the caller
   * is actually a member of — unknown or inaccessible IDs are ignored.
   * Omitting `workspaceIds` returns entities from ALL user's workspaces.
   *
   * `projectId` is the lens model's "this space × this project": the
   * workspace scope INTERSECTED with the project (`projectLensWhere`, the one
   * `belongs_to_project` predicate). It only narrows — never widens to the
   * project's items in other spaces (that is `entities.list`'s project lens,
   * which replaces the workspace scope). Omitted ⇒ everything in the spaces.
   * `withoutProject` is the other half of the same filter: only the rows that
   * belong to NO project (e.g. the brand rows of a brand in no project).
   * Given both, `projectId` wins.
   */
  listMulti: protectedProcedure
    .input(
      z.object({
        workspaceIds: z.array(z.string().uuid()).optional(),
        profileSlug: z.string().optional(),
        includeGlobal: z.boolean().default(false),
        limit: z.number().min(1).max(200).default(50),
        projectId: z.string().uuid().optional(),
        withoutProject: z.boolean().optional(),
      })
    )
    .output(
      z.object({
        entities: z.array(EntitySchema),
      })
    )
    .query(async ({ input, ctx }) => {
      const { validateWorkspaceAccess } =
        await import("../../utils/workspace-membership.js");

      const validatedIds = await validateWorkspaceAccess(
        ctx.userId,
        input.workspaceIds
      );

      const db2 = await getDb();
      // Must be the shared singleton, not `new EventRepository(sql)` — a fresh
      // instance has no registered hooks, so emitCompleted()'s append silently
      // never reaches the realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const entityRepo = new EntityRepository(db2, eventRepo);

      const results = await entityRepo.listForWorkspaces(
        validatedIds,
        ctx.userId,
        {
          profileSlug: input.profileSlug,
          limit: input.limit,
          includeGlobal: input.includeGlobal,
          // THE listing rule rides every narrow; the project lens is the
          // demo toggle.
          narrow: input.projectId
            ? and(
                projectLensWhere(entities.id, input.projectId),
                listableEntityWhere({ projectLens: input.projectId })
              )!
            : input.withoutProject
              ? and(
                  notInAnyProjectWhere(entities.id, ctx.userId),
                  listableEntityWhere()
                )!
              : listableEntityWhere(),
        }
      );

      return {
        entities: await toApiEntitiesWithFacets(
          results,
          withRequestGrantSpaces({
            userId: ctx.userId,
            allowedWorkspaceIds: validatedIds,
          })
        ),
      };
    }),

  /**
   * List all entities in this workspace that have a URL property.
   * Used by the browser's URL index to know which pages have been saved,
   * powering the bookmark ⭐ state and duplicate detection.
   * Returns a slim payload — no full property values, just what the index needs.
   */
  listSavedUrls: podProcedure
    .input(
      z
        .object({
          workspaceId: z.string().uuid().optional(),
        })
        .optional()
    )
    .output(
      z.array(
        z.object({
          id: z.string(),
          url: z.string(),
          title: z.string(),
          profileSlug: z.string(),
          createdAt: z.string(),
        })
      )
    )
    .query(async ({ input, ctx }) => {
      const lensWorkspaceId = input?.workspaceId ?? ctx.workspaceId ?? null;
      const workspaceFilter = lensWorkspaceId
        ? entityLensWhere(ctx.userId, lensWorkspaceId, { includePodWide: true })
        : entityReadVisibleWhere(ctx.userId);
      const rows = await db
        .select({
          id: entities.id,
          title: entities.title,
          type: entities.type,
          createdAt: entities.createdAt,
          url: drizzleSql<string>`${entities.properties}->>'url'`,
        })
        .from(entities)
        .where(
          and(
            workspaceFilter,
            drizzleSql`${entities.properties}->>'url' IS NOT NULL`,
            drizzleSql`${entities.properties}->>'url' != ''`
          )
        )
        .orderBy(desc(entities.createdAt));

      return rows.map((r) => ({
        id: r.id,
        url: r.url,
        title: r.title ?? r.url,
        profileSlug: r.type ?? "bookmark",
        createdAt: r.createdAt?.toISOString() ?? new Date().toISOString(),
      }));
    }),

  /**
   * Search entities (vector + text)
   */
  /**
   * podProcedure, NOT workspaceProcedure — pod-wide must SHOW MORE, never 400.
   *
   * The body below was already written for a missing workspace, but the
   * builder rejected the request before that branch could ever run, so it was
   * dead code and every pod-wide caller got "Workspace ID required. Set active
   * workspace in frontend." The project SUBJECT picker is one such caller: a
   * project is a cross-cutting lens usable with no workspace active, so the
   * picker that binds it must be too.
   *
   * Safety is unchanged: `entityReadVisibleWhere(ctx.userId)` is applied
   * UNCONDITIONALLY as the floor (it is what stops another user's pod-personal
   * entities leaking). The workspace narrow is only an ADDITIONAL lens on top,
   * so dropping it pod-wide widens to exactly "everything this user may read"
   * — the .list/.listAll doctrine — and can never widen past the floor.
   */
  search: podProcedure
    .input(
      z.object({
        query: z.string(),
        profileSlug: z.string().optional(),
        limit: z.number().min(1).max(50).default(10),
        /**
         * The project the PICKER sits in. Does not narrow: it lists that
         * project's demo records beside every real one, so a live demo can
         * pick its own records (`revealSampleOf`, the listing rule).
         */
        projectId: z.string().uuid().optional(),
      })
    )
    .output(
      z.object({
        entities: z.array(EntitySchema),
      })
    )
    .query(async ({ input, ctx }) => {
      // Absent header = no lens (see `list`): `undefined`, never `null`.
      const facetVisibilityScope = await resolveFacetVisibilityScope(
        ctx.userId,
        ctx.workspaceId ?? undefined
      );
      // Floor: every search result must belong to the caller. This prevents
      // pod-personal entities (workspaceId IS NULL) that belong to OTHER users
      // from leaking through — both the pod-scoped-profile branch (which
      // previously skipped the workspace filter) and the workspace branch
      // (which had no per-user guard on the NULL case).
      // THE listing rule: probe and demo (sample-project) rows are never
      // search hits — except the demo rows of the project the picker sits in.
      const conditions: any[] = [
        entityReadVisibleWhere(ctx.userId),
        listableEntityWhere({ revealSampleOf: input.projectId }),
      ];

      // The advertised contract: input.query MATCHES. (This was silently
      // ignored for months — every caller got recent entities regardless of
      // text.) Lexical title match here; richer ranking belongs to the
      // Typesense/SRE doors.
      const trimmedQuery = input.query.trim();
      if (trimmedQuery.length > 0) {
        conditions.push(ilike(entities.title, `%${trimmedQuery}%`));
      }

      // Workspace narrow for search: the active workspace + pod-wide globals,
      // PLUS entities role-attached to the active workspace (facet-aware — mirrors
      // entities.list's lens, so search and list agree). It is ANDed with the
      // floor above, so it can only surface a row the floor already admits; a
      // forged workspace can't widen. Globals-only when there is no active
      // workspace (facet branch needs a concrete workspace to key on).
      // POD-WIDE (no active workspace) ⇒ NO narrow at all: the floor alone is
      // the answer, which is every entity across every workspace the user
      // belongs to, plus globals, plus their own pod-personal rows.
      //
      // This branch previously narrowed to globals-only. That was written when
      // it was unreachable (the builder required a workspace), and globals-only
      // is the wrong reading of "pod-wide" — it shows LESS than any single
      // workspace does, when pod-wide is the widest lens there is.
      const searchWorkspaceNarrow = ctx.workspaceId
        ? or(
            eq(entities.workspaceId, ctx.workspaceId),
            isNull(entities.workspaceId),
            facetInWorkspaceLensWhere(entities.id, ctx.userId, ctx.workspaceId)
          )!
        : undefined;

      if (input.profileSlug) {
        // Polymorphic (Kind + Facets): a role slug matches via the facet
        // EXISTS, a kind slug via entities.type — same routing as
        // entities.list, through the shared one-door helper. Fail closed on an
        // unknown slug before building the predicate (see assertKnownProfileSlug).
        const database = await getDb();
        const slugRows = await assertKnownProfileSlug(
          database,
          input.profileSlug
        );
        conditions.push(
          profileSlugScopeConditionFromRows(
            database,
            input.profileSlug,
            slugRows,
            facetVisibilityScope
          )
        );

        // For workspace-scoped profiles, also narrow to the active workspace
        // (plus pod-wide globals already covered by the floor above).
        const profileService = new ProfileResolutionService(database);
        const entityScope = await profileService.getEntityScope(
          input.profileSlug,
          ctx.workspaceId
        );

        if (entityScope !== "pod" && searchWorkspaceNarrow) {
          conditions.push(searchWorkspaceNarrow);
        }
      } else if (searchWorkspaceNarrow) {
        conditions.push(searchWorkspaceNarrow);
      }

      const results = await db.query.entities.findMany({
        where: and(...conditions),
        orderBy: [desc(entities.createdAt)],
        limit: input.limit,
      });

      return {
        entities: await toApiEntitiesWithFacets(results, facetVisibilityScope),
      };
    }),

  /**
   * Pod-wide search (pod-wide bridge model) — spans EVERY workspace the caller
   * belongs to, plus globals, plus their own pod-personal rows. Unlike `search`
   * (which narrows to the ACTIVE workspace + globals when a workspace is set),
   * `searchAll` NEVER applies a workspace narrow: the caller's read floor
   * (`entityReadVisibleWhere`) IS the answer, which is the widest lens there is.
   *
   * `protectedProcedure` (not workspace/pod): it deliberately ignores any
   * ambient workspace, so a pod-wide caller (bridge routing, cross-workspace
   * pickers) can resolve an entity without pinning a lens first. Safety is the
   * same floor as `search`: `entityReadVisibleWhere` is applied unconditionally
   * and is what stops another user's pod-personal entities from leaking.
   *
   * Contract (PINNED — browser depends on it): same input/output SHAPE as
   * `entities.search` minus the workspace lens. `{ query, limit?, profileSlug? }`
   * → `{ entities: EntitySchema[] }`.
   */
  searchAll: protectedProcedure
    .input(
      z.object({
        query: z.string(),
        profileSlug: z.string().optional(),
        limit: z.number().min(1).max(50).default(10),
        /**
         * The project the PICKER sits in. Does not narrow: it lists that
         * project's demo records beside every real one, so a live demo can
         * pick its own records (`revealSampleOf`, the listing rule).
         */
        projectId: z.string().uuid().optional(),
      })
    )
    .output(
      z.object({
        entities: z.array(EntitySchema),
      })
    )
    .query(async ({ input, ctx }) => {
      // Pod-wide facet scope: the caller's COMPLETE role/facet floor across
      // every workspace they belong to (undefined ⇒ full user floor), never a
      // single-workspace lens.
      const facetVisibilityScope = await resolveFacetVisibilityScope(
        ctx.userId,
        undefined
      );

      // Floor: every result must belong to the caller (spans all their
      // workspaces + globals + own pod-personal). This is the ONLY scope
      // predicate — there is no workspace narrow, by design.
      // THE listing rule: probe and demo (sample-project) rows are never
      // search hits — except the demo rows of the project the picker sits in.
      const conditions: any[] = [
        entityReadVisibleWhere(ctx.userId),
        listableEntityWhere({ revealSampleOf: input.projectId }),
      ];

      const trimmedQuery = input.query.trim();
      if (trimmedQuery.length > 0) {
        conditions.push(ilike(entities.title, `%${trimmedQuery}%`));
      }

      if (input.profileSlug) {
        // Polymorphic (Kind + Facets): role slug via facet EXISTS, kind slug via
        // entities.type — same routing as entities.search, through the shared
        // one-door helper. Fail closed on an unknown slug. No workspace narrow
        // is added even for a workspace-scoped profile: pod-wide is the point.
        const database = await getDb();
        const slugRows = await assertKnownProfileSlug(
          database,
          input.profileSlug
        );
        conditions.push(
          profileSlugScopeConditionFromRows(
            database,
            input.profileSlug,
            slugRows,
            facetVisibilityScope
          )
        );
      }

      const results = await db.query.entities.findMany({
        where: and(...conditions),
        orderBy: [desc(entities.createdAt)],
        limit: input.limit,
      });

      return {
        entities: await toApiEntitiesWithFacets(results, facetVisibilityScope),
      };
    }),

  /**
   * Get entity by document ID (reverse lookup)
   */
  /**
   * Who already has this name, for a form about to create a record of
   * `profileSlug` (a kind or a role) that a run in `workspaceId` is about:
   * the duplicate door's own answer, plus what each match needs.
   */
  named: podProcedure
    .input(
      z.object({
        title: z.string().trim().min(1).max(TITLE_HARD_MAX),
        profileSlug: z.string().min(1),
        workspaceId: z.string().uuid(),
      })
    )
    .query(async ({ input, ctx }) => {
      const { recordsNamed } =
        await import("../../services/duplicates/records-named.js");
      return recordsNamed({ ...input, userId: ctx.userId });
    }),

  getByDocumentId: podProcedure
    .input(z.object({ documentId: z.string().uuid() }))
    .output(z.object({ entity: z.any().nullable() }))
    .query(async ({ input, ctx }) => {
      // Single-object read: visibility from the user floor alone, never the
      // ambient lens. Uses the same predicate as entities.get so a cross-
      // workspace lookup (entity in a workspace the user belongs to, just not
      // the active one) resolves instead of returning null.
      const entity = await db.query.entities.findFirst({
        where: and(
          eq(entities.documentId, input.documentId),
          isNull(entities.deletedAt),
          entityReadVisibleWhere(ctx.userId)
        ),
      });

      if (!entity) return { entity: null };

      return { entity: toApiEntity(entity) };
    }),
};
