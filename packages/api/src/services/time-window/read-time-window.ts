/**
 * THE cross-kind time window (decision 34706bfd, option A, founder
 * 2026-12-04): "everything dated between `from` and `to` in this space or
 * this project", across every kind, in one read.
 *
 * Before it, the question took ~106 calls and ~55 s by hand and was still
 * wrong (lane opt-time-reads, 3 Dec 2026, Builder, 14 days): an agent had to
 * list every kind, guess which property was its date, and page each list.
 *
 * WHAT IS "DATED". A record is in the window when one of its DATE properties
 * that carries a TEMPORAL ROLE (`at | start | end | due`, declared once per
 * kind on `profile_properties.temporal_role`, migration 0477) falls in
 * `[from, to)`. A date without a role (a history date: decidedAt, checked-at)
 * never puts a record in the window. Each row says WHICH field matched and
 * its role; an event whose start and end both fall in the window carries both.
 *
 * KIND + FACETS. A role-profile may declare a temporal property too (a lead's
 * `nextFollowUpAt`). It COMPOSES ADDITIVELY: the facet's field is one more
 * match on the same entity, never a replacement of the kind's own dates, and
 * it is read only while that facet is live and visible under the same facet
 * lens the entity list uses. Why additive: a role is a hat the thing wears in
 * one space ("Kind + Facets"); the person's own dates stay true whatever hats
 * they wear, and a hat's date is about that hat (the match carries the
 * facet's status, not the entity's). Why the facet half reads
 * `entity_facets.properties` and not the index: one entity can wear the same
 * role several times (per space, per context), and `entity_property_index` is
 * keyed (entity, property def), so it cannot hold them. The facet half is
 * bounded by the declared role profiles (`entity_facets_profile_workspace_idx`).
 *
 * HOW IT READS. Two reads that run together (`Promise.all`), each bounded:
 *   - kinds: ONE range scan of `entity_property_index` on
 *     `(property_def_id, value_ts)` for the declared defs, joined to the
 *     entity under the read floor — asserted in its plan test;
 *   - roles: the live facets of the declared role profiles.
 * Plus one small read of the declarations themselves. No N+1. A failed read
 * throws (the door answers an error); an empty window is `items: []` with
 * `temporalFields` saying how many dated fields were looked at, so "nothing
 * dated" and "nothing declares a date" are told apart.
 *
 * SCOPE. A space (`workspaceId`), a project (`projectId`, the existing
 * `belongs_to_project` membership, across its spaces), or both (the project
 * inside that space). The floor is the entity list's: `entityLensWhere` for a
 * space (a pod-scope kind's pod-wide rows count, as the list counts them),
 * `entityReadVisibleWhere` + `projectLensWhere` for a project, and
 * `listableEntityWhere` (no probe or demo rows).
 */
import { TIME_READ_CAPS, timeCapRefusal } from "@synap-core/types/cell-bridge";
import {
  and,
  drizzleSql as sql,
  facetVisibilityConditions,
  getDb,
  inArray,
  isNull,
  listableEntityWhere,
  personTimeZone,
  type LifecycleCategory,
  type TemporalRole,
} from "@synap/database";
import { entities } from "@synap/database/schema";
import { DURATIONS, isTimeZone } from "@synap-core/types/time";
import type { SQL } from "drizzle-orm";
import {
  entityLensWhere,
  entityReadVisibleWhere,
} from "../../access/entity-read-floor.js";
import { projectLensWhere } from "../../utils/project-scope.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";

const DAY_MS = 24 * 60 * 60 * 1000;
export const TIME_WINDOW_DEFAULT_LIMIT = 200;
export const TIME_WINDOW_MAX_LIMIT = 1000;

export interface TimeWindowInput {
  userId: string;
  workspaceId?: string;
  projectId?: string;
  /**
   * Only things homed in these spaces: the frame door's project lens read by a
   * key bound to a space or granted some. A pure narrow, ANDed with the floor.
   */
  inSpaces?: readonly string[];
  /** Inclusive. */
  from: Date;
  /** Exclusive: consecutive windows tile. */
  to: Date;
  /**
   * The IANA zone an all-day date is read in (a date with no time part names
   * a day, not an instant): "2026-12-12" is in the window when that day, in
   * this zone, overlaps it. Default: the person's own zone
   * (`users.timezone`, `personTimeZone`).
   */
  timeZone?: string;
  /** Only records (or, for a role's date, facets) in these categories. */
  statusCategories?: readonly LifecycleCategory[];
  limit?: number;
  /** lean (default) = id, title, kind, status, matches; full adds properties. */
  detail?: "lean" | "full";
}

export interface TimeWindowMatch {
  /** ISO-8601 instant (an all-day date: its UTC midnight). */
  at: string;
  /** An all-day date: its day (YYYY-MM-DD), to place by day, not by `at`. */
  day?: string;
  /** The property slug that matched. */
  field: string;
  role: TemporalRole;
  /** `kind`: the record's own date; `role`: a date on one of its facets. */
  via: "kind" | "role";
  /** With `via: "role"`: which role, which facet, and that facet's status. */
  roleSlug?: string;
  facetId?: string;
  status?: string | null;
  statusCategory?: string | null;
}

export interface TimeWindowItem {
  id: string;
  title: string | null;
  kind: string;
  workspaceId: string | null;
  status: string | null;
  statusCategory: string | null;
  /** The dates inside the window, earliest first. */
  matched: TimeWindowMatch[];
  /**
   * The record's start → end span, when it covers the whole window (it began
   * before and ends after it, so neither date is inside): overlap is
   * `start < to AND end >= from`.
   */
  span?: TimeWindowSpan;
  properties?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface TimeWindowSpan {
  start: { at: string; day?: string; field: string };
  end: { at: string; day?: string; field: string };
}

export interface TimeWindowResult {
  from: string;
  to: string;
  items: TimeWindowItem[];
  /** More matches exist past `limit`: narrow the window or raise `limit`. */
  truncated: boolean;
  /** How many (kind or role, date field) pairs were looked at. 0 = nothing declares a date. */
  temporalFields: number;
}

/** A caller mistake the door answers as 400, never an empty window. */
export class TimeWindowInputError extends Error {
  readonly code = "TIME_WINDOW_INVALID" as const;
}

export function assertTimeWindow(input: {
  from: Date;
  to: Date;
  workspaceId?: string;
  projectId?: string;
  timeZone?: string;
}): void {
  if (input.timeZone !== undefined && !isTimeZone(input.timeZone)) {
    throw new TimeWindowInputError(
      `"${input.timeZone}" is not an IANA time zone (e.g. Europe/Paris, America/New_York).`
    );
  }
  if (!input.workspaceId && !input.projectId) {
    throw new TimeWindowInputError(
      "Name a scope: workspaceId (a space), projectId (a project), or both."
    );
  }
  if (Number.isNaN(input.from.getTime()) || Number.isNaN(input.to.getTime())) {
    throw new TimeWindowInputError("from and to must be ISO-8601 dates.");
  }
  if (input.from.getTime() >= input.to.getTime()) {
    throw new TimeWindowInputError(
      "from must be earlier than to — that window is empty or inverted and can never match a record."
    );
  }
  // THE time caps, the dated ladder: a space or a project reads a quarter
  // (`TIME_READ_CAPS.dated.wideDays`). The window names no kind or thing
  // yet, so no narrower scope widens it.
  const maxDays = TIME_READ_CAPS.dated.wideDays;
  if (input.to.getTime() - input.from.getTime() > maxDays * DAY_MS) {
    throw new TimeWindowInputError(timeCapRefusal(maxDays));
  }
}

interface TemporalLink {
  profileId: string;
  defId: string;
  slug: string;
  role: TemporalRole;
  defWorkspaceId: string | null;
  profileKind: "kind" | "role";
  profileSlug: string;
}

type Row = Record<string, unknown>;
function rowsOf(res: unknown): Row[] {
  return Array.isArray(res)
    ? (res as Row[])
    : ((res as { rows: Row[] }).rows ?? []);
}

/**
 * Every declared temporal link, expanded to the profiles that inherit it (a
 * child kind carries its parent's dates; the nearest declaration of a role
 * wins). Two small reads: the declarations, then the profile tree.
 */
export async function loadTemporalLinks(
  db: Awaited<ReturnType<typeof getDb>>
): Promise<{ links: TemporalLink[]; podScopeKindIds: string[] }> {
  const declared = rowsOf(
    await db.execute(sql`
      SELECT pp.profile_id, pp.property_def_id, pp.temporal_role, pd.slug, pd.workspace_id
        FROM profile_properties pp
        JOIN property_defs pd ON pd.id = pp.property_def_id
       WHERE pp.temporal_role IS NOT NULL AND pd.value_type = 'date'`)
  );
  if (declared.length === 0) return { links: [], podScopeKindIds: [] };
  const profiles = rowsOf(
    await db.execute(sql`
      SELECT id, parent_profile_id, profile_kind, entity_scope, slug FROM profiles`)
  );
  const childrenOf = new Map<string, string[]>();
  const byId = new Map<string, Row>();
  for (const p of profiles) {
    byId.set(String(p.id), p);
    if (p.parent_profile_id) {
      const k = String(p.parent_profile_id);
      childrenOf.set(k, [...(childrenOf.get(k) ?? []), String(p.id)]);
    }
  }
  const declaredRoles = new Set(
    declared.map((d) => `${d.profile_id}:${d.temporal_role}`)
  );
  const links: TemporalLink[] = [];
  for (const d of declared) {
    const role = String(d.temporal_role) as TemporalRole;
    // The declaring profile and its descendants, stopping at a descendant
    // that declares the same role itself (nearest wins).
    const queue = [String(d.profile_id)];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      if (id !== String(d.profile_id) && declaredRoles.has(`${id}:${role}`)) {
        continue;
      }
      const p = byId.get(id);
      if (!p) continue;
      links.push({
        profileId: id,
        defId: String(d.property_def_id),
        slug: String(d.slug),
        role,
        defWorkspaceId: d.workspace_id ? String(d.workspace_id) : null,
        profileKind: p.profile_kind === "role" ? "role" : "kind",
        profileSlug: String(p.slug),
      });
      queue.push(...(childrenOf.get(id) ?? []));
    }
  }
  const podScopeKindIds = profiles
    .filter((p) => p.entity_scope === "pod" && p.profile_kind !== "role")
    .map((p) => String(p.id));
  return { links, podScopeKindIds };
}

const uuidList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `
  );

/**
 * The entity floor + lens, the entity list's rule (`entities.list`): a space
 * → that space, and a pod-scope kind's pod-wide rows (their home); a project
 * → the user floor narrowed to the project; both → the space narrowed to the
 * project.
 */
function entityScopeWhere(
  input: Pick<
    TimeWindowInput,
    "userId" | "workspaceId" | "projectId" | "inSpaces"
  >,
  podScopeKindIds: readonly string[]
): SQL {
  const parts: SQL[] = [
    isNull(entities.deletedAt) as SQL,
    listableEntityWhere({ projectLens: input.projectId }),
  ];
  if (input.workspaceId) {
    const inSpace = entityLensWhere(input.userId, input.workspaceId) as SQL;
    parts.push(
      podScopeKindIds.length > 0
        ? (sql`(${inSpace} OR (${entityLensWhere(
            input.userId,
            input.workspaceId,
            {
              includePodWide: true,
            }
          )} AND ${inArray(entities.profileId, [...podScopeKindIds])}))` as SQL)
        : inSpace
    );
  } else {
    parts.push(entityReadVisibleWhere(input.userId) as SQL);
  }
  if (input.projectId) {
    parts.push(projectLensWhere(entities.id, input.projectId));
  }
  if (input.inSpaces) {
    parts.push(inArray(entities.workspaceId, [...input.inSpaces]) as SQL);
  }
  return and(...parts) as SQL;
}

/** The window's bounds and the zone an all-day date is read in. */
interface WindowBounds {
  from: Date;
  to: Date;
  timeZone: string;
}

const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

/**
 * Is one dated value in the window? An instant: `from <= at < to`. An
 * all-day value (`day`, a date with no time part): its whole day, read in
 * the window's zone, overlaps `[from, to)` — so it lands on its own day for a
 * person west of UTC too, never on the day before.
 */
function inWindow(at: SQL, day: SQL, w: WindowBounds): SQL {
  return sql`(CASE WHEN ${day} IS NULL
      THEN ${at} >= ${ts(w.from)} AND ${at} < ${ts(w.to)}
      ELSE (${day}::timestamp AT TIME ZONE ${w.timeZone}) < ${ts(w.to)}
       AND ((${day} + 1)::timestamp AT TIME ZONE ${w.timeZone}) > ${ts(w.from)}
    END)`;
}

/** The value begins before the window ends (an instant, or its day's start). */
function beginsBefore(at: SQL, day: SQL, w: WindowBounds): SQL {
  return sql`(CASE WHEN ${day} IS NULL THEN ${at} < ${ts(w.to)}
      ELSE (${day}::timestamp AT TIME ZONE ${w.timeZone}) < ${ts(w.to)} END)`;
}

/** The value ends at or after the window starts (an instant, or its day's end). */
function endsAfter(at: SQL, day: SQL, w: WindowBounds): SQL {
  return sql`(CASE WHEN ${day} IS NULL THEN ${at} >= ${ts(w.from)}
      ELSE ((${day} + 1)::timestamp AT TIME ZONE ${w.timeZone}) > ${ts(w.from)} END)`;
}

const statusIn = (column: SQL, categories?: readonly string[]): SQL =>
  categories && categories.length > 0
    ? sql`AND ${column} IN (${sql.join(
        categories.map((c) => sql`${c}`),
        sql`, `
      )})`
    : sql``;

const fullColumns = (full: boolean): SQL =>
  full
    ? sql`, entities.properties, entities.created_at, entities.updated_at`
    : sql``;

/**
 * How far around the window the range scan reaches for an ALL-DAY value,
 * which the index stores at its day's UTC midnight. Its day, read in a zone
 * from UTC-12 to UTC+14, runs from (midnight - 14 h) to (midnight + 36 h):
 * it overlaps `[from, to)` only if midnight > from - 36 h and
 * midnight < to + 14 h. The scan before the window must reach 36 h (finding
 * 0ed0393e: at 1 day, an evening window west of UTC, e.g. 22:00 in UTC-10,
 * dropped the day's value); after it, a day covers the 14 h.
 */
const DAY_SCAN_BEFORE = sql.raw(`interval '36 hours'`);
const DAY_SCAN_AFTER = sql.raw(`interval '1 day'`);

/**
 * The kinds half: ONE range scan of `entity_property_index` on
 * `(property_def_id, value_ts)` (its plan test: `timeWindowKindSql`). The
 * scan is a day wider on each side, so an all-day value (stored at its UTC
 * midnight) read in any zone is seen; `inWindow` then decides exactly.
 */
function timeWindowKindQuery(
  args: WindowBounds & {
    links: readonly TemporalLink[];
    scope: SQL;
    statusCategories?: readonly string[];
    limit: number;
    full: boolean;
  }
): SQL {
  const defIds = [...new Set(args.links.map((l) => l.defId))];
  const pairs = sql.join(
    args.links.map(
      (l) =>
        sql`(${l.profileId}::uuid, ${l.defId}::uuid, ${l.defWorkspaceId}::uuid)`
    ),
    sql`, `
  );
  return sql`
    SELECT entities.id, entities.title, entities.type AS kind,
           entities.workspace_id, entities.status, entities.status_category,
           entities.profile_id, entity_property_index.property_def_id AS def_id,
           entity_property_index.value_ts AS matched_at,
           entity_property_index.value_day::text AS matched_day ${fullColumns(args.full)}
      FROM entity_property_index
      JOIN entities ON entities.id = entity_property_index.entity_id
     WHERE entity_property_index.property_def_id IN (${uuidList(defIds)})
       AND entity_property_index.value_ts >= ${ts(args.from)} - ${DAY_SCAN_BEFORE}
       AND entity_property_index.value_ts < ${ts(args.to)} + ${DAY_SCAN_AFTER}
       AND ${inWindow(sql`entity_property_index.value_ts`, sql`entity_property_index.value_day`, args)}
       AND EXISTS (
         SELECT 1 FROM (VALUES ${pairs}) AS t(profile_id, def_id, ws)
          WHERE t.profile_id = entities.profile_id
            AND t.def_id = entity_property_index.property_def_id
            AND (t.ws IS NULL OR t.ws = entities.workspace_id))
       AND ${args.scope}
       ${statusIn(sql`entities.status_category`, args.statusCategories)}
     ORDER BY entity_property_index.value_ts, entities.id
     LIMIT ${args.limit + 1}`;
}

/** The longest start → end span the window looks back for: a year. */
export const TIME_WINDOW_MAX_SPAN_DAYS = DURATIONS.readCapYear.days;

interface SpanPair {
  profileId: string;
  start: TemporalLink;
  end: TemporalLink;
}

/**
 * The SPANS half: a record whose kind has a `start` and an `end` date and
 * whose span covers the whole window (it began before and ends after, so
 * neither date is in it — the kinds half finds every other overlapping one).
 * Overlap is `start < to AND end >= from`. One range scan on the start dates,
 * bounded by the longest span looked back for (`TIME_WINDOW_MAX_SPAN_DAYS`).
 */
function timeWindowSpanQuery(
  args: WindowBounds & {
    pairs: readonly SpanPair[];
    scope: SQL;
    statusCategories?: readonly string[];
    limit: number;
    full: boolean;
  }
): SQL {
  const values = sql.join(
    args.pairs.map(
      (p) =>
        sql`(${p.profileId}::uuid, ${p.start.defId}::uuid, ${p.end.defId}::uuid, ${p.start.defWorkspaceId}::uuid)`
    ),
    sql`, `
  );
  const s = { at: sql`s.value_ts`, day: sql`s.value_day` };
  const e = { at: sql`e.value_ts`, day: sql`e.value_day` };
  return sql`
    SELECT entities.id, entities.title, entities.type AS kind,
           entities.workspace_id, entities.status, entities.status_category,
           entities.profile_id, s.value_ts AS start_at,
           s.value_day::text AS start_day, e.value_ts AS end_at,
           e.value_day::text AS end_day ${fullColumns(args.full)}
      FROM entity_property_index s
      JOIN entities ON entities.id = s.entity_id
      JOIN (VALUES ${values}) AS t(profile_id, start_def, end_def, ws)
        ON t.profile_id = entities.profile_id AND t.start_def = s.property_def_id
      JOIN entity_property_index e
        ON e.entity_id = s.entity_id AND e.property_def_id = t.end_def
     WHERE s.property_def_id IN (${uuidList([...new Set(args.pairs.map((p) => p.start.defId))])})
       AND s.value_ts >= ${ts(args.from)} - ${sql.raw(`interval '${TIME_WINDOW_MAX_SPAN_DAYS + 1} days'`)}
       AND s.value_ts < ${ts(args.to)} + ${DAY_SCAN_AFTER}
       AND (t.ws IS NULL OR t.ws = entities.workspace_id)
       AND ${beginsBefore(s.at, s.day, args)}
       AND ${endsAfter(e.at, e.day, args)}
       AND NOT ${inWindow(s.at, s.day, args)}
       AND NOT ${inWindow(e.at, e.day, args)}
       AND ${args.scope}
       ${statusIn(sql`entities.status_category`, args.statusCategories)}
     ORDER BY s.value_ts, entities.id
     LIMIT ${args.limit + 1}`;
}

function roleQuery(
  args: WindowBounds & {
    links: readonly TemporalLink[];
    scope: SQL;
    facetScope: SQL[];
    statusCategories?: readonly string[];
    limit: number;
    full: boolean;
  }
): SQL {
  const pairs = sql.join(
    args.links.map(
      (l) =>
        sql`(${l.profileId}::uuid, ${l.slug}::text, ${l.role}::text, ${l.profileSlug}::text)`
    ),
    sql`, `
  );
  // The one parser rule of the index (migration 0479), on the facet's value.
  const at = sql`synap_try_timestamptz(entity_facets.properties ->> t.slug)`;
  const day = sql`synap_try_day(entity_facets.properties ->> t.slug)`;
  const facetScope =
    args.facetScope.length > 0 ? sql`AND ${and(...args.facetScope)}` : sql``;
  return sql`
    SELECT entities.id, entities.title, entities.type AS kind,
           entities.workspace_id, entities.status AS entity_status,
           entities.status_category AS entity_status_category,
           entity_facets.id AS facet_id, entity_facets.status,
           entity_facets.status_category, t.slug, t.role, t.role_slug,
           ${at} AS matched_at, ${day}::text AS matched_day ${fullColumns(args.full)}
      FROM entity_facets
      JOIN (VALUES ${pairs}) AS t(profile_id, slug, role, role_slug)
        ON t.profile_id = entity_facets.profile_id
      JOIN entities ON entities.id = entity_facets.entity_id
     WHERE entity_facets.deleted_at IS NULL
       AND entity_facets.profile_id IN (${uuidList([
         ...new Set(args.links.map((l) => l.profileId)),
       ])})
       AND ${at} IS NOT NULL
       AND ${inWindow(at, day, args)}
       ${facetScope}
       AND ${args.scope}
       ${statusIn(sql`entity_facets.status_category`, args.statusCategories)}
     ORDER BY matched_at, entities.id
     LIMIT ${args.limit + 1}`;
}

const iso = (v: unknown): string =>
  (v instanceof Date ? v : new Date(String(v))).toISOString();
const dayOf = (v: unknown): string | null =>
  v === null || v === undefined ? null : String(v).slice(0, 10);

/** A date on a match: the instant, and the day when it is an all-day one. */
function dated(atRaw: unknown, dayRaw: unknown): { at: string; day?: string } {
  const day = dayOf(dayRaw);
  return { at: iso(atRaw), ...(day ? { day } : {}) };
}

interface PreparedWindow {
  links: TemporalLink[];
  kindQuery: SQL | null;
  spanQuery: SQL | null;
  roleQuery: SQL | null;
  pairs: SpanPair[];
  limit: number;
  full: boolean;
}

/** A start and an end on the same kind (after inheritance): a span. */
function spanPairsOf(kindLinks: readonly TemporalLink[]): SpanPair[] {
  const byProfile = new Map<
    string,
    { start?: TemporalLink; end?: TemporalLink }
  >();
  for (const l of kindLinks) {
    if (l.role !== "start" && l.role !== "end") continue;
    const slot = byProfile.get(l.profileId) ?? {};
    slot[l.role] = l;
    byProfile.set(l.profileId, slot);
  }
  return [...byProfile.entries()].flatMap(([profileId, p]) =>
    p.start && p.end ? [{ profileId, start: p.start, end: p.end }] : []
  );
}

/** The declarations, the floor, and the queries — no rows read yet. */
async function prepareTimeWindow(
  db: Awaited<ReturnType<typeof getDb>>,
  input: TimeWindowInput
): Promise<PreparedWindow> {
  assertTimeWindow(input);
  const limit = Math.min(
    Math.max(1, Math.floor(input.limit ?? TIME_WINDOW_DEFAULT_LIMIT)),
    TIME_WINDOW_MAX_LIMIT
  );
  const full = input.detail === "full";
  const [{ links, podScopeKindIds }, timeZone] = await Promise.all([
    loadTemporalLinks(db),
    input.timeZone ?? personTimeZone(db, input.userId),
  ]);
  if (links.length === 0) {
    return {
      links,
      kindQuery: null,
      spanQuery: null,
      roleQuery: null,
      pairs: [],
      limit,
      full,
    };
  }
  const kindLinks = links.filter((l) => l.profileKind === "kind");
  const roleLinks = links.filter((l) => l.profileKind === "role");
  const pairs = spanPairsOf(kindLinks);
  const common = {
    scope: entityScopeWhere(input, podScopeKindIds),
    from: input.from,
    to: input.to,
    timeZone,
    statusCategories: input.statusCategories,
    limit,
    full,
  };
  return {
    links,
    kindQuery: kindLinks.length
      ? timeWindowKindQuery({ ...common, links: kindLinks })
      : null,
    spanQuery: pairs.length ? timeWindowSpanQuery({ ...common, pairs }) : null,
    roleQuery: roleLinks.length
      ? roleQuery({
          ...common,
          links: roleLinks,
          facetScope: facetVisibilityConditions(
            await resolveFacetVisibilityScope(
              input.userId,
              input.workspaceId ?? undefined
            )
          ),
        })
      : null,
    pairs,
    limit,
    full,
  };
}

/**
 * The kinds-half and spans-half queries exactly as `readTimeWindow` runs them
 * (null when no kind declares a date) — for their plan test.
 */
export async function timeWindowKindSql(
  input: TimeWindowInput
): Promise<{ kinds: SQL | null; spans: SQL | null }> {
  const p = await prepareTimeWindow(await getDb(), input);
  return { kinds: p.kindQuery, spans: p.spanQuery };
}

export async function readTimeWindow(
  input: TimeWindowInput
): Promise<TimeWindowResult> {
  const db = await getDb();
  const prepared = await prepareTimeWindow(db, input);
  const { links, limit, full } = prepared;
  const window = { from: input.from.toISOString(), to: input.to.toISOString() };
  if (links.length === 0) {
    return { ...window, items: [], truncated: false, temporalFields: 0 };
  }
  const run = (q: SQL | null) =>
    q ? db.execute(q).then(rowsOf) : Promise.resolve([] as Row[]);
  const [kindRows, spanRows, roleRows] = await Promise.all([
    run(prepared.kindQuery),
    run(prepared.spanQuery),
    run(prepared.roleQuery),
  ]);

  const kindLinks = links.filter((l) => l.profileKind === "kind");
  const linkOf = new Map(
    kindLinks.map((l) => [`${l.profileId}:${l.defId}`, l])
  );
  const pairOf = new Map(prepared.pairs.map((p) => [p.profileId, p]));
  type Hit = {
    sortAt: string;
    entity: Row;
    match?: TimeWindowMatch;
    span?: TimeWindowSpan;
  };
  const hits: Hit[] = [];
  for (const r of kindRows) {
    const link = linkOf.get(`${r.profile_id}:${r.def_id}`);
    if (!link) continue;
    const when = dated(r.matched_at, r.matched_day);
    hits.push({
      sortAt: when.at,
      entity: r,
      match: { ...when, field: link.slug, role: link.role, via: "kind" },
    });
  }
  for (const r of spanRows) {
    const pair = pairOf.get(String(r.profile_id));
    if (!pair) continue;
    hits.push({
      // An ongoing span sorts at the window's start.
      sortAt: window.from,
      entity: r,
      span: {
        start: { ...dated(r.start_at, r.start_day), field: pair.start.slug },
        end: { ...dated(r.end_at, r.end_day), field: pair.end.slug },
      },
    });
  }
  for (const r of roleRows) {
    const when = dated(r.matched_at, r.matched_day);
    hits.push({
      sortAt: when.at,
      entity: {
        ...r,
        status: r.entity_status,
        status_category: r.entity_status_category,
      },
      match: {
        ...when,
        field: String(r.slug),
        role: String(r.role) as TemporalRole,
        via: "role",
        roleSlug: String(r.role_slug),
        facetId: String(r.facet_id),
        status: (r.status as string | null) ?? null,
        statusCategory: (r.status_category as string | null) ?? null,
      },
    });
  }
  hits.sort((a, b) =>
    a.sortAt < b.sortAt
      ? -1
      : a.sortAt > b.sortAt
        ? 1
        : String(a.entity.id).localeCompare(String(b.entity.id))
  );
  const truncated =
    hits.length > limit ||
    kindRows.length > limit ||
    spanRows.length > limit ||
    roleRows.length > limit;
  const kept = hits.slice(0, limit);

  const byId = new Map<string, TimeWindowItem>();
  for (const h of kept) {
    const id = String(h.entity.id);
    let item = byId.get(id);
    if (!item) {
      const e = h.entity;
      item = {
        id,
        title: (e.title as string | null) ?? null,
        kind: String(e.kind),
        workspaceId: (e.workspace_id as string | null) ?? null,
        status: (e.status as string | null) ?? null,
        statusCategory: (e.status_category as string | null) ?? null,
        matched: [],
        ...(full
          ? {
              properties: (e.properties as Record<string, unknown>) ?? {},
              ...(e.created_at ? { createdAt: iso(e.created_at) } : {}),
              ...(e.updated_at ? { updatedAt: iso(e.updated_at) } : {}),
            }
          : {}),
      };
      byId.set(id, item);
    }
    if (h.match) item.matched.push(h.match);
    if (h.span) item.span = h.span;
  }
  return {
    ...window,
    items: [...byId.values()],
    truncated,
    temporalFields: new Set(links.map((l) => `${l.profileId}:${l.slug}`)).size,
  };
}
