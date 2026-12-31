/**
 * THE ONE status grouping (work model L3): things of a kind OR a role,
 * grouped by their lifecycle status COLUMN — `entities.status` for a kind,
 * `entity_facets.status` for a role (0319, W12/W18) — with a count and a
 * capped list per group.
 *
 * Two readers, one implementation: `entities.groupByFacetStatus` (the kanban
 * primitive, newest first) and `lifecycle.board` (the pipeline read model,
 * time in column first, terminal columns windowed). Visibility is the
 * caller's: it passes the access-layer conditions (`roleVisibilityConditions`
 * / `kindVisibilityConditions` below), never a bare table scan.
 *
 * TIME IN COLUMN = the last `entity.transition.completed` of THAT lifecycle
 * (the kind's own — `role IS NULL` — or the role's), read from the projection
 * `subject_entered_status` (0558), which a trigger keeps from the event log.
 * A thing that has not moved since the door existed has no transition:
 * `enteredAt` is null and `since` falls back to when it took the role (facet)
 * or was created (kind) — reported, never passed off as a measured move.
 */
import {
  db,
  and,
  eq,
  inArray,
  isNull,
  notInArray,
  drizzleSql,
  facetVisibilityConditions,
  listableEntityWhere,
  liveRelationWhere,
  profileSlugRows,
} from "@synap/database";
import {
  entities,
  entityFacets,
  events,
  profiles,
  projectTracks,
  relations,
  subjectEnteredStatus,
} from "@synap/database/schema";
import { readEvents } from "@synap/database/read-events";
import type { SQL } from "drizzle-orm";
import {
  isTerminalLifecycleCategory,
  type LifecycleOption,
} from "@synap-core/types/lifecycle";
import {
  BELONGS_TO_PROJECT,
  projectLensWhere,
} from "../../utils/project-scope.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import {
  entityReadVisibleWhere,
  entityLensWhere,
} from "../../access/entity-read-floor.js";

/** Mirrors `LIFECYCLE_TRANSITION_EVENT_TYPE` (@synap/events). */
const TRANSITION_EVENT = "entity.transition.completed";
/**
 * When a move HAPPENED: the transition's `occurredAt` (W4: a backdated move
 * counts from when it really happened), else the log row's time.
 */
const OCCURRED_AT = drizzleSql`coalesce((${events.data}->>'occurredAt')::timestamptz, ${events.timestamp})`;

export type StatusGroupSubject =
  | { kind: "kind"; profileIds: string[] }
  | { kind: "role"; profileIds: string[]; roleSlug: string };

export interface StatusGroupItem {
  id: string;
  /** A role grouping's facet (the row a role status move targets); null for a kind. */
  facetId: string | null;
  name: string | null;
  createdAt: string;
  /** The last transition INTO this status; null = none recorded. */
  enteredAt: string | null;
  /** `enteredAt`, else when it took the role / was created. */
  since: string;
}

export interface StatusGroup {
  status: string | null;
  count: number;
  items: StatusGroupItem[];
}

/**
 * The lens of a ROLE grouping — the facet visibility predicate AND the entity
 * floor, plus an optional project narrow. Moved verbatim from
 * `groupByFacetStatus` so the board reads roles under the SAME lens.
 */
export async function roleVisibilityConditions(input: {
  userId: string;
  /** `undefined` → no lens (the caller resolved the header already). */
  lensWorkspaceId: string | null | undefined;
  projectId?: string;
  /** `false` for a BY-ID question: the listing rule is not applied. */
  listing?: boolean;
}): Promise<SQL[]> {
  const facetVisibilityScope = await resolveFacetVisibilityScope(
    input.userId,
    input.projectId ? undefined : input.lensWorkspaceId
  );
  return [
    ...facetVisibilityConditions(facetVisibilityScope),
    entityReadVisibleWhere(input.userId),
    // THE listing rule (probe + demo rows); the project lens is the toggle.
    ...(input.listing === false
      ? []
      : [listableEntityWhere({ projectLens: input.projectId })]),
    ...(input.projectId
      ? [projectLensWhere(entities.id, input.projectId)]
      : []),
  ];
}

/**
 * The lens of a KIND grouping — `entities.list`'s rule: a project lens reads
 * the user floor narrowed to the project (intersected with an explicit
 * workspace when one is given); a workspace lens reads that workspace, plus
 * pod-wide rows for a pod-scope kind (they live nowhere else); no lens = the
 * user floor; `null` = pod-wide only.
 */
export function kindVisibilityConditions(input: {
  userId: string;
  lensWorkspaceId: string | null | undefined;
  /** True when the caller pinned the workspace (not the ambient header). */
  explicitWorkspace: boolean;
  projectId?: string;
  podScopeKind: boolean;
  /** `false` for a BY-ID question: the listing rule is not applied. */
  listing?: boolean;
}): SQL[] {
  // THE listing rule (probe + demo rows); the project lens is the toggle.
  const conds: SQL[] =
    input.listing === false
      ? []
      : [listableEntityWhere({ projectLens: input.projectId })];
  if (input.projectId) {
    conds.push(
      input.explicitWorkspace && input.lensWorkspaceId
        ? (entityLensWhere(input.userId, input.lensWorkspaceId, {
            includePodWide: input.podScopeKind,
          }) as SQL)
        : (entityReadVisibleWhere(input.userId) as SQL),
      projectLensWhere(entities.id, input.projectId)
    );
  } else if (input.lensWorkspaceId === null) {
    conds.push(entityLensWhere(input.userId, null) as SQL);
  } else if (input.lensWorkspaceId) {
    conds.push(
      entityLensWhere(input.userId, input.lensWorkspaceId, {
        includePodWide: input.podScopeKind,
      }) as SQL
    );
  } else {
    conds.push(entityReadVisibleWhere(input.userId) as SQL);
  }
  return conds;
}

function iso(v: unknown): string {
  return (v instanceof Date ? v : new Date(String(v))).toISOString();
}

/**
 * THE stuck rules of a lifecycle: each option that declares `stuckAfterDays`
 * → its days. Declared once, on the lifecycle, never a client guess; a
 * terminal option never carries one (done and lost do not get stuck). Read by
 * the board, the homes and the status read (`services/status`).
 */
export function stuckAfterDaysOf(
  options: ReadonlyArray<
    Pick<LifecycleOption, "key" | "category" | "stuckAfterDays">
  >
): Map<string, number> {
  return new Map(
    options.flatMap((o) =>
      o.stuckAfterDays !== undefined && !isTerminalLifecycleCategory(o.category)
        ? [[o.key, o.stuckAfterDays] as const]
        : []
    )
  );
}

/**
 * THE quiet rules of a lifecycle: each option that declares `quietAfterDays`
 * → its days, under the same terminal floor as {@link stuckAfterDaysOf}.
 */
export function quietAfterDaysOf(
  options: ReadonlyArray<
    Pick<LifecycleOption, "key" | "category" | "quietAfterDays">
  >
): Map<string, number> {
  return new Map(
    options.flatMap((o) =>
      o.quietAfterDays !== undefined && !isTerminalLifecycleCategory(o.category)
        ? [[o.key, o.quietAfterDays] as const]
        : []
    )
  );
}

/**
 * THE date rules of a lifecycle (W6): each option that declares `dateBinding`
 * → the date property it is bound to. The same shape and the same terminal
 * floor as {@link stuckAfterDaysOf}. Read by the status watcher.
 */
export function dateBindingsOf(
  options: ReadonlyArray<
    Pick<LifecycleOption, "key" | "category" | "dateBinding">
  >
): Map<string, string> {
  return new Map(
    options.flatMap((o) =>
      o.dateBinding !== undefined && !isTerminalLifecycleCategory(o.category)
        ? [[o.key, o.dateBinding] as const]
        : []
    )
  );
}

/** Whole days since `sinceIso`, when that is past `days`; else null. */
export function stuckForDays(
  sinceIso: string,
  days: number | undefined,
  now: number = Date.now()
): number | null {
  if (days === undefined) return null;
  const since = Date.parse(sinceIso);
  return since < now - days * 86_400_000
    ? Math.floor((now - since) / 86_400_000)
    : null;
}

/**
 * Group the visible things of `subject` by status. ONE query: the base set
 * (subject + visibility), the time-in-column read, the terminal window, then a
 * per-status count and the first `firstN` items in `order`.
 *
 *   order "newest"         — created DESC (the kanban primitive).
 *   order "time_in_column" — longest in its column first; a TERMINAL status
 *                            (`terminal.statuses`) most recent first.
 *
 * `terminal.since`: a terminal status counts only things that entered it at or
 * after `since` (the pipeline's done/lost window); other statuses are never
 * windowed. A NULL status is its own group. A failed read THROWS.
 */
export async function groupThingsByStatus(params: {
  subject: StatusGroupSubject;
  conditions: SQL[];
  firstN: number;
  order: "newest" | "time_in_column";
  terminal?: { statuses: string[]; since: Date };
}): Promise<StatusGroup[]> {
  if (params.subject.profileIds.length === 0) return [];
  const { t, since, orderBy, windowFilter } = thingsInColumns(params);

  const ranked = db
    .select({
      id: t.id,
      facetId: t.facetId,
      name: t.name,
      createdAt: t.createdAt,
      status: t.status,
      enteredAt: t.enteredAt,
      since: since.as("since"),
      rn: drizzleSql<number>`row_number() OVER (PARTITION BY ${t.status} ORDER BY ${orderBy})`.as(
        "rn"
      ),
      groupCount:
        drizzleSql<number>`cast(count(*) OVER (PARTITION BY ${t.status}) as integer)`.as(
          "group_count"
        ),
    })
    .from(t)
    .where(windowFilter)
    .as("r");

  // At least one row per group survives, so a counts-only call (firstN 0)
  // still sees every group's count.
  const rows = await db
    .select()
    .from(ranked)
    .where(drizzleSql`${ranked.rn} <= ${Math.max(params.firstN, 1)}`)
    .orderBy(ranked.status, ranked.rn);

  const groups = new Map<string | null, StatusGroup>();
  for (const r of rows) {
    const key = (r.status as string | null) ?? null;
    let g = groups.get(key);
    if (!g) {
      g = { status: key, count: Number(r.groupCount), items: [] };
      groups.set(key, g);
    }
    if (Number(r.rn) <= params.firstN) g.items.push(itemOf(r));
  }
  return [...groups.values()];
}

/**
 * STUCK counts (surfaces W1.5): per status that declares a rule, the visible
 * things sitting in it longer than its `stuckAfterDays` — time in column
 * (`enteredAt`, else when it took the role / was created) older than now − N
 * days. The SAME base set and time-in-column read as the board; a status with
 * no rule is not counted (the caller reports it as "no rule", never 0).
 * A failed read THROWS.
 */
export async function countStuckThings(params: {
  subject: StatusGroupSubject;
  conditions: SQL[];
  rules: ReadonlyArray<{ status: string; days: number }>;
}): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (params.subject.profileIds.length === 0 || params.rules.length === 0)
    return out;
  const { t, since } = thingsInColumns({ ...params, order: "newest" });
  const stuck = stuckWhere(t.status, since, params.rules);
  const rows = await db
    .select({
      status: t.status,
      n: drizzleSql<number>`cast(count(*) as integer)`,
    })
    .from(t)
    .where(stuck)
    .groupBy(t.status);
  for (const r of rows) {
    if (r.status !== null) out.set(r.status as string, Number(r.n));
  }
  return out;
}

/** In a ruled status longer than its days: THE stuck predicate (counts and pages). */
function stuckWhere(
  status: unknown,
  since: SQL,
  rules: ReadonlyArray<{ status: string; days: number }>
): SQL {
  return drizzleSql`(${drizzleSql.join(
    rules.map(
      (r) =>
        drizzleSql`(${status} = ${r.status} AND ${since} < now() - make_interval(days => ${r.days}::int))`
    ),
    drizzleSql` OR `
  )})`;
}

/**
 * ONE column of the same set, paged (the pipeline's "Show all N"): the things
 * whose status is `column.statuses` — or, for the unclassified column, any
 * status OUTSIDE `column.declared` (NULL included) — in the board's own order
 * and terminal window, `limit` from `offset`. `hasMore` = a further page exists.
 */
export async function pageThingsInColumn(params: {
  subject: StatusGroupSubject;
  conditions: SQL[];
  order: "newest" | "time_in_column";
  terminal?: { statuses: string[]; since: Date };
  column: { statuses: string[] } | { outside: string[] };
  /** Only the things STUCK by these rules (the status watcher). */
  stuckRules?: ReadonlyArray<{ status: string; days: number }>;
  offset: number;
  limit: number;
}): Promise<{
  items: Array<StatusGroupItem & { status: string | null }>;
  hasMore: boolean;
}> {
  if (params.subject.profileIds.length === 0)
    return { items: [], hasMore: false };
  const { t, since, orderBy, windowFilter } = thingsInColumns(params);
  const list = (keys: string[]) =>
    drizzleSql.join(
      keys.map((k) => drizzleSql`${k}`),
      drizzleSql`, `
    );
  const inColumn =
    "statuses" in params.column
      ? params.column.statuses.length
        ? drizzleSql`${t.status} IN (${list(params.column.statuses)})`
        : drizzleSql`false`
      : params.column.outside.length
        ? drizzleSql`(${t.status} IS NULL OR ${t.status} NOT IN (${list(params.column.outside)}))`
        : drizzleSql`true`;
  const rows = await db
    .select({
      id: t.id,
      facetId: t.facetId,
      name: t.name,
      createdAt: t.createdAt,
      status: t.status,
      enteredAt: t.enteredAt,
      since: since.as("since"),
    })
    .from(t)
    .where(
      and(
        windowFilter,
        inColumn,
        params.stuckRules?.length
          ? stuckWhere(t.status, since, params.stuckRules)
          : undefined
      )
    )
    .orderBy(orderBy)
    .offset(params.offset)
    .limit(params.limit + 1);
  return {
    items: rows.slice(0, params.limit).map((r) => ({
      ...itemOf(r),
      status: (r.status as string | null) ?? null,
    })),
    hasMore: rows.length > params.limit,
  };
}

function itemOf(r: {
  id: unknown;
  facetId: unknown;
  name: unknown;
  createdAt: unknown;
  enteredAt: unknown;
  since: unknown;
}): StatusGroupItem {
  return {
    id: r.id as string,
    facetId: (r.facetId as string | null) ?? null,
    name: (r.name as string | null) ?? null,
    createdAt: iso(r.createdAt),
    enteredAt: r.enteredAt == null ? null : iso(r.enteredAt),
    since: iso(r.since),
  };
}

/**
 * The ONE base set every status read draws from: the visible things of
 * `subject` (subject + visibility conditions) with their status and time in
 * column, plus the order and the terminal window. `groupThingsByStatus` ranks
 * it per status; `pageThingsInColumn` pages one column of it — the same rows
 * in the same order, never a second read path.
 */
function thingsInColumns(params: {
  subject: StatusGroupSubject;
  conditions: SQL[];
  order: "newest" | "time_in_column";
  terminal?: { statuses: string[]; since: Date };
}) {
  const { subject } = params;
  const isRole = subject.kind === "role";
  // ONE lookup for the whole set (review backend F3), never a probe per row:
  // the last move of each thing of these profiles, read from the
  // `subject_entered_status` projection (0558), then joined. No events read.
  // The candidate ids are the profiles' live things, so the lookup stays
  // bounded by the board.
  const profileIdList = subject.profileIds.length
    ? drizzleSql.join(
        subject.profileIds.map((id) => drizzleSql`${id}::uuid`),
        drizzleSql`, `
      )
    : drizzleSql`NULL::uuid`;
  const candidateIds = isRole
    ? drizzleSql`SELECT f2.entity_id::text FROM ${entityFacets} f2 WHERE f2.profile_id IN (${profileIdList}) AND f2.deleted_at IS NULL`
    : drizzleSql`SELECT e2.id::text FROM ${entities} e2 WHERE e2.profile_id IN (${profileIdList}) AND e2.deleted_at IS NULL`;
  // One row per thing (0558): the "any status" row of its lifecycle, whose
  // second pointer is the latest move by (recordedAt, timestamp, id); the
  // role's own moves for a role, `role_key` '' for the kind.
  const lastMove = db
    .select({
      subjectId: subjectEnteredStatus.subjectId,
      enteredAt: drizzleSql`${subjectEnteredStatus.moveOccurredAt}`.as(
        "last_entered_at"
      ),
    })
    .from(subjectEnteredStatus)
    .where(
      and(
        eq(subjectEnteredStatus.subjectType, "entity"),
        eq(subjectEnteredStatus.roleKey, isRole ? subject.roleSlug : ""),
        eq(subjectEnteredStatus.toStatus, ""),
        drizzleSql`${subjectEnteredStatus.subjectId} IN (${candidateIds})`
      )
    )
    .as("last_move");
  const enteredAt = drizzleSql`${lastMove.enteredAt}`;

  const base = isRole
    ? db
        .select({
          id: entities.id,
          facetId: drizzleSql<string | null>`${entityFacets.id}`.as("facet_id"),
          name: entities.title,
          createdAt: drizzleSql`${entities.createdAt}`.as("created_at"),
          status: drizzleSql<string | null>`${entityFacets.status}`.as(
            "status"
          ),
          enteredAt: enteredAt.as("entered_at"),
          fallbackAt: drizzleSql`${entityFacets.createdAt}`.as("fallback_at"),
        })
        .from(entityFacets)
        .innerJoin(entities, eq(entities.id, entityFacets.entityId))
        .leftJoin(
          lastMove,
          drizzleSql`${lastMove.subjectId} = ${entities.id}::text`
        )
        .where(
          and(
            inArray(entityFacets.profileId, subject.profileIds),
            isNull(entityFacets.deletedAt),
            isNull(entities.deletedAt),
            ...params.conditions
          )
        )
    : db
        .select({
          id: entities.id,
          facetId: drizzleSql<string | null>`NULL::uuid`.as("facet_id"),
          name: entities.title,
          createdAt: drizzleSql`${entities.createdAt}`.as("created_at"),
          status: drizzleSql<string | null>`${entities.status}`.as("status"),
          enteredAt: enteredAt.as("entered_at"),
          fallbackAt: drizzleSql`${entities.createdAt}`.as("fallback_at"),
        })
        .from(entities)
        .leftJoin(
          lastMove,
          drizzleSql`${lastMove.subjectId} = ${entities.id}::text`
        )
        .where(
          and(
            inArray(entities.profileId, subject.profileIds),
            isNull(entities.deletedAt),
            ...params.conditions
          )
        );
  const t = base.as("t");

  const since = drizzleSql`coalesce(${t.enteredAt}, ${t.fallbackAt})`;
  const terminal = params.terminal?.statuses.length ? params.terminal : null;
  const isTerminal = terminal
    ? drizzleSql`coalesce(${t.status} IN (${drizzleSql.join(
        terminal.statuses.map((s) => drizzleSql`${s}`),
        drizzleSql`, `
      )}), false)`
    : drizzleSql`false`;
  const orderBy =
    params.order === "newest"
      ? drizzleSql`${t.createdAt} DESC, ${t.id}`
      : drizzleSql`CASE WHEN ${isTerminal} THEN -extract(epoch from ${since}) ELSE extract(epoch from ${since}) END, ${t.id}`;
  const windowFilter = terminal
    ? drizzleSql`(NOT ${isTerminal} OR ${since} >= ${terminal.since.toISOString()}::timestamptz)`
    : drizzleSql`true`;
  return { t, since, orderBy, windowFilter };
}

/**
 * Counts only, PER PROFILE and status (a project's pipeline doors,
 * `lifecycle.list`): the same base rows as the grouping above — `entities` of
 * a kind, or `entity_facets` of a role joined to a live entity — under the
 * caller's visibility conditions, without the time-in-column read (a count
 * needs no order). A failed read THROWS.
 */
export async function countThingsByProfileAndStatus(params: {
  kind: "kind" | "role";
  profileIds: string[];
  conditions: SQL[];
}): Promise<
  Array<{ profileId: string; status: string | null; count: number }>
> {
  if (params.profileIds.length === 0) return [];
  const rows =
    params.kind === "role"
      ? await db
          .select({
            profileId: entityFacets.profileId,
            status: entityFacets.status,
            count: drizzleSql<number>`cast(count(*) as integer)`,
          })
          .from(entityFacets)
          .innerJoin(entities, eq(entities.id, entityFacets.entityId))
          .where(
            and(
              inArray(entityFacets.profileId, params.profileIds),
              isNull(entityFacets.deletedAt),
              isNull(entities.deletedAt),
              ...params.conditions
            )
          )
          .groupBy(entityFacets.profileId, entityFacets.status)
      : await db
          .select({
            profileId: entities.profileId,
            status: entities.status,
            count: drizzleSql<number>`cast(count(*) as integer)`,
          })
          .from(entities)
          .where(
            and(
              inArray(entities.profileId, params.profileIds),
              isNull(entities.deletedAt),
              ...params.conditions
            )
          )
          .groupBy(entities.profileId, entities.status);
  return rows.map((r) => ({
    profileId: r.profileId as string,
    status: (r.status as string | null) ?? null,
    count: Number(r.count),
  }));
}

/**
 * Of these goals and slugs, which project holds a listable thing of that kind
 * or role `userId` may NOT read, and in which statuses? Asked WITHOUT the
 * reader's floor on purpose: never a row or a number, and the statuses stay in
 * the pod (`goalsHoldingUnread` answers only the counts it was asked). Two
 * reads for any number of goals. A failed read THROWS.
 */
export async function thingsUnreadInGoals(
  trackIds: readonly string[],
  slugs: readonly string[],
  userId: string
): Promise<
  Array<{ trackId: string; profileSlug: string; status: string | null }>
> {
  if (trackIds.length === 0 || slugs.length === 0) return [];
  const rows = await db
    .select({
      id: profiles.id,
      slug: profiles.slug,
      profileKind: profiles.profileKind,
    })
    .from(profiles)
    .where(inArray(profiles.slug, [...slugs]));
  // A slug that is a role groups facets (`statusSubjectOfRows`).
  const roles = new Set(
    rows.filter((r) => r.profileKind === "role").map((r) => r.slug)
  );
  const idsOf = (role: boolean) =>
    rows
      .filter((r) => roles.has(r.slug) === role)
      .filter((r) => !role || r.profileKind === "role")
      .map((r) => r.id);
  const [kindIds, roleIds] = [idsOf(false), idsOf(true)];
  const found = { trackId: projectTracks.id, profileSlug: profiles.slug };
  const filed = and(
    eq(relations.targetEntityId, projectTracks.projectId),
    eq(relations.type, BELONGS_TO_PROJECT)
  );
  const inGoals = [
    inArray(projectTracks.id, [...trackIds]),
    isNull(entities.deletedAt),
    // The project lens is on, so only the probe rows are left out.
    listableEntityWhere({ projectLens: [...trackIds] }),
  ];
  const unread = (...visible: SQL[]) =>
    drizzleSql`(${and(...visible)}) IS NOT TRUE`;
  const [ofKinds, ofRoles] = await Promise.all([
    kindIds.length > 0
      ? db
          .selectDistinct({ ...found, status: entities.status })
          .from(projectTracks)
          .innerJoin(relations, and(filed, liveRelationWhere()))
          .innerJoin(entities, eq(entities.id, relations.sourceEntityId))
          .innerJoin(profiles, eq(profiles.id, entities.profileId))
          .where(
            and(
              ...inGoals,
              inArray(entities.profileId, kindIds),
              unread(entityReadVisibleWhere(userId))
            )
          )
      : [],
    roleIds.length > 0
      ? db
          .selectDistinct({ ...found, status: entityFacets.status })
          .from(projectTracks)
          .innerJoin(relations, and(filed, liveRelationWhere()))
          .innerJoin(entities, eq(entities.id, relations.sourceEntityId))
          .innerJoin(entityFacets, eq(entityFacets.entityId, entities.id))
          .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
          .where(
            and(
              ...inGoals,
              inArray(entityFacets.profileId, roleIds),
              isNull(entityFacets.deletedAt),
              unread(
                entityReadVisibleWhere(userId),
                ...facetVisibilityConditions(
                  await resolveFacetVisibilityScope(userId, undefined)
                )
              )
            )
          )
      : [],
  ]);
  return [...ofKinds, ...ofRoles];
}

/** A throughput bucket: `date_trunc` unit, in the read's zone (UTC by default). */
export type ThroughputBucket = "day" | "week" | "month";

/**
 * THROUGHPUT — things that ENTERED a `done` / `lost` option, per bucket, since
 * `since`: the goal line of an intent surface (surfaces W1.4) and the measured
 * goal of work model wave 5.
 *
 * Read from the transition log (`entity.transition.completed`, the one status
 * door's event) — the category stamped at move time, of THAT lifecycle (the
 * kind's own — `role IS NULL` — or the role's) — over the SAME visible things
 * as the board (subject + the caller's visibility conditions). A thing counts
 * once per bucket per category (it may bounce out and back in). A move made
 * before the door existed has no event and is not counted — reported as
 * measured, never guessed. A failed read THROWS.
 */
export async function countTerminalEntriesByBucket(params: {
  subject: StatusGroupSubject;
  conditions: SQL[];
  since: Date;
  bucket: ThroughputBucket;
  /**
   * The IANA zone the buckets are cut in (a week starts on Monday there);
   * default UTC. Bound as a value, never spliced.
   */
  timeZone?: string;
}): Promise<Array<{ bucketStart: string; done: number; lost: number }>> {
  const { subject } = params;
  if (subject.profileIds.length === 0) return [];
  const visible =
    subject.kind === "role"
      ? db
          .select({ id: drizzleSql`${entities.id}::text`.as("thing_id") })
          .from(entityFacets)
          .innerJoin(entities, eq(entities.id, entityFacets.entityId))
          .where(
            and(
              inArray(entityFacets.profileId, subject.profileIds),
              isNull(entityFacets.deletedAt),
              isNull(entities.deletedAt),
              ...params.conditions
            )
          )
      : db
          .select({ id: drizzleSql`${entities.id}::text`.as("thing_id") })
          .from(entities)
          .where(
            and(
              inArray(entities.profileId, subject.profileIds),
              isNull(entities.deletedAt),
              ...params.conditions
            )
          );
  const roleMatch =
    subject.kind === "role"
      ? drizzleSql`${events.data}->>'role' = ${subject.roleSlug}`
      : drizzleSql`${events.data}->>'role' IS NULL`;
  // The unit is one of three literals (typed), never caller text.
  const unit = drizzleSql.raw(`'${params.bucket}'`);
  // Truncated in the zone, then read back as an instant (timestamptz): the
  // first instant of the zone's day, week or month (`periodStartIn` agrees).
  const zone = params.timeZone ?? "UTC";
  const bucketStart = drizzleSql`(date_trunc(${unit}, ${OCCURRED_AT} AT TIME ZONE ${zone}::text) AT TIME ZONE ${zone}::text)`;
  // The window is `params.since`: one door, bounded in time.
  const rows = await readEvents(
    { types: [TRANSITION_EVENT], since: params.since },
    (ev) =>
      db
        .select({
          bucketStart: drizzleSql<string>`${bucketStart}`.as("bucket_start"),
          done: drizzleSql<number>`cast(count(DISTINCT ${events.subjectId}) FILTER (WHERE ${events.data}->>'category' = 'done') as integer)`,
          lost: drizzleSql<number>`cast(count(DISTINCT ${events.subjectId}) FILTER (WHERE ${events.data}->>'category' = 'lost') as integer)`,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(events.subjectType, "entity"),
            roleMatch,
            drizzleSql`${events.data}->>'category' IN ('done', 'lost')`,
            drizzleSql`${events.subjectId} IN (${visible})`
          )
        )
        .groupBy(drizzleSql`1`)
        .orderBy(drizzleSql`1`)
  );
  return rows.map((r) => ({
    bucketStart: iso(r.bucketStart),
    done: Number(r.done),
    lost: Number(r.lost),
  }));
}

/**
 * A slug's grouping subject: a ROLE when any of its rows is a role (a slug
 * that is a role groups facets), else a kind. `podScopeKind` = any kind row is
 * pod-scope (its things live nowhere else). The board's rule, ONE place.
 */
export function statusSubjectOfRows(
  profileSlug: string,
  rows: Array<{
    id: string;
    profileKind: "kind" | "role";
    entityScope: "pod" | "workspace";
  }>
): {
  subject: StatusGroupSubject;
  profileKind: "kind" | "role";
  podScopeKind: boolean;
  chosen: typeof rows;
} {
  const roleRows = rows.filter((r) => r.profileKind === "role");
  const chosen = roleRows.length > 0 ? roleRows : rows;
  const profileKind = roleRows.length > 0 ? "role" : "kind";
  return {
    subject:
      profileKind === "role"
        ? {
            kind: "role",
            profileIds: chosen.map((r) => r.id),
            roleSlug: profileSlug,
          }
        : { kind: "kind", profileIds: chosen.map((r) => r.id) },
    profileKind,
    podScopeKind: chosen.some((r) => r.entityScope === "pod"),
    chosen,
  };
}

/**
 * THE things a stage worker works on (work model L4): the visible things of a
 * kind or role sitting in `status` (or every status, when absent), under the
 * SAME base set and visibility as the board — so the board's column count and
 * the worker's set can never disagree. Longest in the column first.
 *
 * Visibility is the OWNER's (`userId`, the automation's owner) inside the
 * worker's space (`workspaceId`, explicit), narrowed to `projectId` for a
 * project-scoped enablement. `excludeIds` drops things already being worked
 * (they still count in `total`); `onlyIds` asks about specific things (the
 * stale-transition check). `byId` marks such a question as BY-ID — "is THIS
 * thing still in the status?" — which never carries the listing rule (its
 * own contract: by-id reads stay open). Without it a demo subject read as
 * gone and a demo-scoped worker never ran (backend review M9). `total` = everything in the status, unpaged and
 * unexcluded — what a `count` worker compares with its threshold.
 *
 * An unknown slug THROWS (a worker on a deleted vocabulary is a failure, not
 * an empty week). A failed read throws.
 */
export async function listThingsInStatus(params: {
  profileSlug: string;
  /** One status, several (any of them), or null / [] for every status. */
  status?: string | readonly string[] | null;
  userId: string;
  workspaceId: string | null;
  projectId?: string | null;
  limit: number;
  excludeIds?: readonly string[];
  onlyIds?: readonly string[];
  /** The question is about `onlyIds` BY ID: no listing rule (see above). */
  byId?: boolean;
  /** More conditions on the thing (a stored filter, a property status). */
  where?: readonly SQL[];
}): Promise<{
  items: Array<StatusGroupItem & { status: string | null }>;
  total: number;
  hasMore: boolean;
}> {
  if (params.onlyIds && params.onlyIds.length === 0) {
    return { items: [], total: 0, hasMore: false };
  }
  const rows = await profileSlugRows(db, params.profileSlug);
  if (rows.length === 0) {
    throw new Error(
      `"${params.profileSlug}" is not a kind or role in this pod — the worker has nothing to read.`
    );
  }
  const { subject, profileKind, podScopeKind } = statusSubjectOfRows(
    params.profileSlug,
    rows
  );
  const projectId = params.projectId ?? undefined;
  const conditions =
    profileKind === "role"
      ? await roleVisibilityConditions({
          userId: params.userId,
          lensWorkspaceId: params.workspaceId,
          projectId,
          listing: !(params.byId && params.onlyIds),
        })
      : kindVisibilityConditions({
          userId: params.userId,
          lensWorkspaceId: params.workspaceId,
          explicitWorkspace: true,
          projectId,
          podScopeKind,
          listing: !(params.byId && params.onlyIds),
        });
  const narrowed = [
    ...conditions,
    ...(params.onlyIds ? [inArray(entities.id, [...params.onlyIds])] : []),
    ...(params.where ?? []),
  ];
  const statuses =
    typeof params.status === "string"
      ? [params.status]
      : [...(params.status ?? [])];
  const [page, counts] = await Promise.all([
    pageThingsInColumn({
      subject,
      conditions: [
        ...narrowed,
        ...(params.excludeIds?.length
          ? [notInArray(entities.id, [...params.excludeIds])]
          : []),
      ],
      order: "time_in_column",
      column: statuses.length ? { statuses } : { outside: [] },
      offset: 0,
      limit: params.limit,
    }),
    countThingsByProfileAndStatus({
      kind: profileKind,
      profileIds: subject.profileIds,
      conditions: narrowed,
    }),
  ]);
  const total = counts
    .filter(
      (c) =>
        statuses.length === 0 ||
        (c.status !== null && statuses.includes(c.status))
    )
    .reduce((n, c) => n + c.count, 0);
  return { items: page.items, total, hasMore: page.hasMore };
}
