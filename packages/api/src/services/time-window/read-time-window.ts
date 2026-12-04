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
 * kind on `profile_properties.temporal_role`, migration 0474) falls in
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
import {
  and,
  drizzleSql as sql,
  facetVisibilityConditions,
  getDb,
  inArray,
  isNull,
  listableEntityWhere,
  type LifecycleCategory,
  type TemporalRole,
} from "@synap/database";
import { entities, entityFacets } from "@synap/database/schema";
import type { SQL } from "drizzle-orm";
import {
  entityLensWhere,
  entityReadVisibleWhere,
} from "../../access/entity-read-floor.js";
import { projectLensWhere } from "../../utils/project-scope.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";

/** The widest window one read may ask for: a quarter (93 days). */
export const TIME_WINDOW_MAX_DAYS = 93;
const DAY_MS = 24 * 60 * 60 * 1000;
export const TIME_WINDOW_DEFAULT_LIMIT = 200;
export const TIME_WINDOW_MAX_LIMIT = 1000;

export interface TimeWindowInput {
  userId: string;
  workspaceId?: string;
  projectId?: string;
  /** Inclusive. */
  from: Date;
  /** Exclusive: consecutive windows tile. */
  to: Date;
  /** Only records (or, for a role's date, facets) in these categories. */
  statusCategories?: readonly LifecycleCategory[];
  limit?: number;
  /** lean (default) = id, title, kind, status, matches; full adds properties. */
  detail?: "lean" | "full";
}

export interface TimeWindowMatch {
  /** ISO-8601 instant. */
  at: string;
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
  /** Earliest first. */
  matched: TimeWindowMatch[];
  properties?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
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
}): void {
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
  if (
    input.to.getTime() - input.from.getTime() >
    TIME_WINDOW_MAX_DAYS * DAY_MS
  ) {
    throw new TimeWindowInputError(
      `A window spans at most ${TIME_WINDOW_MAX_DAYS} days; ask for consecutive windows (to of one = from of the next).`
    );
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
async function loadTemporalLinks(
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
  input: Pick<TimeWindowInput, "userId" | "workspaceId" | "projectId">,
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
  return and(...parts) as SQL;
}

/**
 * The kinds half: ONE range scan of `entity_property_index` on
 * `(property_def_id, value_ts)` (its plan test: `timeWindowKindSql`).
 */
function timeWindowKindQuery(args: {
  links: readonly TemporalLink[];
  scope: SQL;
  from: Date;
  to: Date;
  statusCategories?: readonly string[];
  limit: number;
  full: boolean;
}): SQL {
  const defIds = [...new Set(args.links.map((l) => l.defId))];
  const pairs = sql.join(
    args.links.map(
      (l) =>
        sql`(${l.profileId}::uuid, ${l.defId}::uuid, ${l.defWorkspaceId}::uuid)`
    ),
    sql`, `
  );
  const status =
    args.statusCategories && args.statusCategories.length > 0
      ? sql`AND entities.status_category IN (${sql.join(
          args.statusCategories.map((c) => sql`${c}`),
          sql`, `
        )})`
      : sql``;
  const full = args.full
    ? sql`, entities.properties, entities.created_at, entities.updated_at`
    : sql``;
  return sql`
    SELECT entities.id, entities.title, entities.type AS kind,
           entities.workspace_id, entities.status, entities.status_category,
           entities.profile_id, entity_property_index.property_def_id AS def_id,
           entity_property_index.value_ts AS matched_at ${full}
      FROM entity_property_index
      JOIN entities ON entities.id = entity_property_index.entity_id
     WHERE entity_property_index.property_def_id IN (${uuidList(defIds)})
       AND entity_property_index.value_ts >= ${args.from.toISOString()}::timestamptz
       AND entity_property_index.value_ts < ${args.to.toISOString()}::timestamptz
       AND EXISTS (
         SELECT 1 FROM (VALUES ${pairs}) AS t(profile_id, def_id, ws)
          WHERE t.profile_id = entities.profile_id
            AND t.def_id = entity_property_index.property_def_id
            AND (t.ws IS NULL OR t.ws = entities.workspace_id))
       AND ${args.scope}
       ${status}
     ORDER BY entity_property_index.value_ts, entities.id
     LIMIT ${args.limit + 1}`;
}

function roleQuery(args: {
  links: readonly TemporalLink[];
  scope: SQL;
  facetScope: SQL[];
  from: Date;
  to: Date;
  statusCategories?: readonly string[];
  limit: number;
  full: boolean;
}): SQL {
  const pairs = sql.join(
    args.links.map(
      (l) =>
        sql`(${l.profileId}::uuid, ${l.slug}::text, ${l.role}::text, ${l.profileSlug}::text)`
    ),
    sql`, `
  );
  const at = sql`synap_try_timestamptz(entity_facets.properties ->> t.slug)`;
  const status =
    args.statusCategories && args.statusCategories.length > 0
      ? sql`AND entity_facets.status_category IN (${sql.join(
          args.statusCategories.map((c) => sql`${c}`),
          sql`, `
        )})`
      : sql``;
  const full = args.full
    ? sql`, entities.properties, entities.created_at, entities.updated_at`
    : sql``;
  const facetScope =
    args.facetScope.length > 0 ? sql`AND ${and(...args.facetScope)}` : sql``;
  return sql`
    SELECT entities.id, entities.title, entities.type AS kind,
           entities.workspace_id, entities.status AS entity_status,
           entities.status_category AS entity_status_category,
           entity_facets.id AS facet_id, entity_facets.status,
           entity_facets.status_category, t.slug, t.role, t.role_slug,
           ${at} AS matched_at ${full}
      FROM entity_facets
      JOIN (VALUES ${pairs}) AS t(profile_id, slug, role, role_slug)
        ON t.profile_id = entity_facets.profile_id
      JOIN entities ON entities.id = entity_facets.entity_id
     WHERE entity_facets.deleted_at IS NULL
       AND entity_facets.profile_id IN (${uuidList([
         ...new Set(args.links.map((l) => l.profileId)),
       ])})
       AND ${at} >= ${args.from.toISOString()}::timestamptz
       AND ${at} < ${args.to.toISOString()}::timestamptz
       ${facetScope}
       AND ${args.scope}
       ${status}
     ORDER BY matched_at, entities.id
     LIMIT ${args.limit + 1}`;
}

const iso = (v: unknown): string =>
  (v instanceof Date ? v : new Date(String(v))).toISOString();

interface PreparedWindow {
  links: TemporalLink[];
  kindQuery: SQL | null;
  roleQuery: SQL | null;
  limit: number;
  full: boolean;
}

/** The declarations, the floor, and the two queries — no rows read yet. */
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
  const { links, podScopeKindIds } = await loadTemporalLinks(db);
  if (links.length === 0) {
    return { links, kindQuery: null, roleQuery: null, limit, full };
  }
  const kindLinks = links.filter((l) => l.profileKind === "kind");
  const roleLinks = links.filter((l) => l.profileKind === "role");
  const scope = entityScopeWhere(input, podScopeKindIds);
  const common = {
    scope,
    from: input.from,
    to: input.to,
    statusCategories: input.statusCategories,
    limit,
    full,
  };
  return {
    links,
    kindQuery: kindLinks.length
      ? timeWindowKindQuery({ ...common, links: kindLinks })
      : null,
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
    limit,
    full,
  };
}

/**
 * The kinds-half query exactly as `readTimeWindow` runs it (null when no kind
 * declares a date) — for its plan test.
 */
export async function timeWindowKindSql(
  input: TimeWindowInput
): Promise<SQL | null> {
  return (await prepareTimeWindow(await getDb(), input)).kindQuery;
}

export async function readTimeWindow(
  input: TimeWindowInput
): Promise<TimeWindowResult> {
  const db = await getDb();
  const {
    links,
    kindQuery,
    roleQuery: facetQuery,
    limit,
    full,
  } = await prepareTimeWindow(db, input);
  const window = { from: input.from.toISOString(), to: input.to.toISOString() };
  if (links.length === 0) {
    return { ...window, items: [], truncated: false, temporalFields: 0 };
  }
  const kindLinks = links.filter((l) => l.profileKind === "kind");
  const [kindRows, roleRows] = await Promise.all([
    kindQuery
      ? db.execute(kindQuery).then(rowsOf)
      : Promise.resolve([] as Row[]),
    facetQuery
      ? db.execute(facetQuery).then(rowsOf)
      : Promise.resolve([] as Row[]),
  ]);

  const linkOf = new Map(
    kindLinks.map((l) => [`${l.profileId}:${l.defId}`, l])
  );
  type Hit = { at: string; entity: Row; match: TimeWindowMatch };
  const hits: Hit[] = [];
  for (const r of kindRows) {
    const link = linkOf.get(`${r.profile_id}:${r.def_id}`);
    if (!link) continue;
    hits.push({
      at: iso(r.matched_at),
      entity: r,
      match: {
        at: iso(r.matched_at),
        field: link.slug,
        role: link.role,
        via: "kind",
      },
    });
  }
  for (const r of roleRows) {
    hits.push({
      at: iso(r.matched_at),
      entity: {
        ...r,
        status: r.entity_status,
        status_category: r.entity_status_category,
      },
      match: {
        at: iso(r.matched_at),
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
    a.at < b.at
      ? -1
      : a.at > b.at
        ? 1
        : String(a.entity.id).localeCompare(String(b.entity.id))
  );
  const truncated =
    hits.length > limit || kindRows.length > limit || roleRows.length > limit;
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
    item.matched.push(h.match);
  }
  return {
    ...window,
    items: [...byId.values()],
    truncated,
    temporalFields: new Set(links.map((l) => `${l.profileId}:${l.slug}`)).size,
  };
}
