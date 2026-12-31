/**
 * THE PUBLIC READ of a site's CHARTS (owner side: `site-charts.ts`).
 *
 *   GET /public/sites/:siteToken/charts                      the list
 *   GET /public/sites/:siteToken/charts/:slugOrPublicId      one chart
 *
 * Credentialless; the site token IS the capability, exactly as the record
 * doors (`public-site-read.ts`), with the same contract:
 *   - UNIFORM MISS: an unknown/draft/revoked site, an unknown slug or public
 *     id, a chart that is unpublished, revoked, expired, whose cell instance
 *     was deleted, whose space closed its public doors, or whose stored
 *     payload does not decode — all `null` (the byte-identical 404). A FAILED
 *     read throws (a 5xx, never a calm 404, never empty data).
 *   - the home space's switch is decided after every miss (403).
 *   - nothing internal leaves: no project, workspace, owner, share, cell or
 *     entity id.
 *
 * ONE SHAPE, TWO MODES. A chart answers `{ publicId, slug, title?, cellKey,
 * mode, props, data, capturedAt, publishedOn }` whether it is a snapshot (the
 * data frozen at publish) or live (the data re-read now). A LIVE read runs the
 * chart's frozen query AS ITS PUBLISHER through the live chart's own read
 * (`entities.list`, 500 rows, the publisher's floor) and shaper, and is cached
 * {@link LIVE_CHART_TTL_MS} per chart, so anonymous traffic cannot drive pod
 * queries (one read per chart per TTL, whatever the request rate; concurrent
 * misses share one read). Live data holding a UUID fails closed.
 *
 * THE PUBLISHER'S ROLE bounds a live read as it bounds their own (team roles,
 * 0597), hidden fields included. A publisher who has LEFT the pod, or whose
 * role no longer reads the chart's kind, reads
 * nothing: the chart answers with an empty list (what a site built before this
 * draws as an empty chart) and says why (`unavailable`), never a failure.
 */

import { createHash } from "node:crypto";
import {
  db,
  and,
  desc,
  eq,
  inArray,
  isNull,
  isNotNull,
  or,
} from "@synap/database";
import { cellInstances, resourceShares } from "@synap/database/schema";
import { exists, gt, sql, type SQL } from "drizzle-orm";
import {
  getRequestPersonGrant,
  personReadsKind,
  runForPerson,
} from "../../access/person-grant.js";
import { podAccessOf } from "../../access/pod-access.js";
import { publicDoorsOpenFor } from "./public-doors-switch.js";
import type { PublicShareClosed } from "./public-read.js";
import {
  resolveSite,
  type PublicSiteRead,
  type ResolvedSite,
} from "./public-site-read.js";
import { PUBLIC_ID_RE, SLUG_MAX_LENGTH, SLUG_RE } from "./site-config.js";
import { openMemberWorkspaces } from "./site-members.js";
import {
  CHART_COLLECTION,
  SITE_PUBLISH_MAX_CHARTS,
  holdsUuid,
  readChartPayload,
  readLiveChartData,
  type ChartMode,
} from "./site-charts.js";

/** How long a live chart's data is reused before the next read re-runs it. */
export const LIVE_CHART_TTL_MS = 60_000;
/** Live charts kept in memory at once (oldest dropped first). */
export const LIVE_CHART_CACHE_MAX = 500;
/** The list door's cap (one page; a site holds at most this many in practice). */
export const SITE_CHARTS_LIST_MAX = SITE_PUBLISH_MAX_CHARTS * 5;

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface PublicChartSummary {
  publicId: string;
  slug: string | null;
  title?: string;
  cellKey: string;
  mode: ChartMode;
  publishedOn: string;
}

export interface PublicChartList {
  items: PublicChartSummary[];
  total: number;
}

/** Why a live chart has no data to show, in words for the page's visitor. */
export interface PublicChartUnavailable {
  code: "publisher_left" | "publisher_cannot_read";
  message: string;
}

const PUBLISHER_LEFT: PublicChartUnavailable = {
  code: "publisher_left",
  message:
    "This chart is no longer updated: the person who published it has left.",
};

const PUBLISHER_CANNOT_READ: PublicChartUnavailable = {
  code: "publisher_cannot_read",
  message:
    "This chart is no longer updated: the person who published it can no longer see what it counts.",
};

export interface PublicChartView extends PublicChartSummary {
  props: Record<string, unknown>;
  /** Empty with `unavailable`: a site that does not know it draws an empty chart. */
  data: unknown;
  unavailable?: PublicChartUnavailable;
  /** When the numbers were taken: the freeze (snapshot) or the read (live). */
  capturedAt: string;
}

const weakEtag = (parts: unknown) =>
  `W/"${createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("hex")
    .slice(0, 32)}"`;

const day = (d: Date) => d.toISOString().slice(0, 10);

// ── Live members ─────────────────────────────────────────────────────────────

/** A site's chart rows that are served right now (narrowing is live). */
function liveChartWhere(
  site: ResolvedSite,
  openWorkspaceIds: readonly string[],
  now: Date = new Date()
): SQL {
  if (openWorkspaceIds.length === 0) return sql`false`;
  return and(
    eq(resourceShares.siteShareId, site.id),
    eq(resourceShares.audience, "public"),
    eq(resourceShares.resourceType, "cell"),
    eq(resourceShares.publishedCollection, CHART_COLLECTION),
    eq(resourceShares.state, "published"),
    isNull(resourceShares.revokedAt),
    isNotNull(resourceShares.publishedAt),
    or(isNull(resourceShares.expiresAt), gt(resourceShares.expiresAt, now)),
    inArray(resourceShares.workspaceId, [...openWorkspaceIds]),
    exists(
      db
        .select({ one: sql`1` })
        .from(cellInstances)
        .where(eq(cellInstances.id, resourceShares.resourceId))
    )
  )!;
}

const CHART_COLUMNS = {
  id: resourceShares.id,
  workspaceId: resourceShares.workspaceId,
  publishedAt: resourceShares.publishedAt,
  publishedBy: resourceShares.publishedBy,
  publishedProperties: resourceShares.publishedProperties,
  publicId: resourceShares.publicId,
  publicSlug: resourceShares.publicSlug,
} as const;

// ── The list ─────────────────────────────────────────────────────────────────

export async function readSiteCharts(
  token: string
): Promise<PublicSiteRead<PublicChartList> | PublicShareClosed | null> {
  const site = await resolveSite(token);
  if (!site) return null;
  if (!(await publicDoorsOpenFor(site.homeWorkspaceId))) {
    return { closed: true };
  }
  const open = await openMemberWorkspaces(site.id);
  const rows = await db
    .select(CHART_COLUMNS)
    .from(resourceShares)
    .where(liveChartWhere(site, open))
    .orderBy(desc(resourceShares.publishedAt), desc(resourceShares.id))
    .limit(SITE_CHARTS_LIST_MAX);

  const items: PublicChartSummary[] = [];
  for (const row of rows) {
    const payload = readChartPayload(row.publishedProperties);
    if (!payload || !row.publicId || !row.publishedAt) continue;
    items.push({
      publicId: row.publicId,
      slug: row.publicSlug ?? null,
      ...(payload.title !== undefined ? { title: payload.title } : {}),
      cellKey: payload.cellKey,
      mode: payload.mode,
      publishedOn: day(row.publishedAt),
    });
  }
  const view: PublicChartList = { items, total: items.length };
  const etag = weakEtag([
    "charts",
    site.id,
    rows.map((r) => [r.id, r.publishedAt?.toISOString() ?? null]),
  ]);
  return { view, etag };
}

// ── One chart ────────────────────────────────────────────────────────────────

interface LiveData {
  data: unknown;
  capturedAt: string;
  unavailable?: PublicChartUnavailable;
}

interface CachedLive {
  at: number;
  read: Promise<LiveData>;
}

/** Keyed by member row id + its publish instant (a republish starts fresh). */
const liveCache = new Map<string, CachedLive>();

/** Test hook: forget every cached live read. */
export function clearLiveChartCache(): void {
  liveCache.clear();
}

function liveRead(
  key: string,
  run: () => Promise<LiveData>,
  nowMs: number
): Promise<LiveData> {
  const hit = liveCache.get(key);
  if (hit && nowMs - hit.at < LIVE_CHART_TTL_MS) return hit.read;
  const read = run();
  liveCache.delete(key);
  liveCache.set(key, { at: nowMs, read });
  // A failed read is not cached: the next request tries again.
  read.catch(() => {
    if (liveCache.get(key)?.read === read) liveCache.delete(key);
  });
  while (liveCache.size > LIVE_CHART_CACHE_MAX) {
    const oldest = liveCache.keys().next().value;
    if (oldest === undefined) break;
    liveCache.delete(oldest);
  }
  return read;
}

export async function readSiteChart(
  token: string,
  slugOrPublicId: string
): Promise<PublicSiteRead<PublicChartView> | PublicShareClosed | null> {
  const site = await resolveSite(token);
  if (!site) return null;

  const ref = typeof slugOrPublicId === "string" ? slugOrPublicId : "";
  const byPublicId = PUBLIC_ID_RE.test(ref);
  if (!byPublicId && (!SLUG_RE.test(ref) || ref.length > SLUG_MAX_LENGTH)) {
    return null;
  }
  // A chart of a CLOSED other space is a miss (404). The home space is
  // counted open HERE so its chart reaches the home switch below, the one
  // switch that answers 403 — like the record door.
  const open = await openMemberWorkspaces(site.id);
  if (site.homeWorkspaceId && !open.includes(site.homeWorkspaceId)) {
    open.push(site.homeWorkspaceId);
  }
  const [row] = await db
    .select(CHART_COLUMNS)
    .from(resourceShares)
    .where(
      and(
        liveChartWhere(site, open),
        byPublicId
          ? eq(resourceShares.publicId, ref)
          : eq(resourceShares.publicSlug, ref)
      )
    )
    .limit(1);
  if (!row || !row.publicId || !row.publishedAt || !row.workspaceId) {
    return null;
  }
  const payload = readChartPayload(row.publishedProperties);
  if (!payload) return null;

  if (!(await publicDoorsOpenFor(site.homeWorkspaceId))) {
    return { closed: true };
  }

  let data: unknown;
  let capturedAt: string;
  let unavailable: PublicChartUnavailable | undefined;
  if (payload.mode === "snapshot") {
    data = payload.data;
    capturedAt = payload.capturedAt!;
  } else {
    if (!row.publishedBy) {
      throw new Error("a live chart has no publisher to read as");
    }
    const publisher = row.publishedBy;
    const workspaceId = row.workspaceId;
    const nowMs = Date.now();
    const result = await liveRead(
      `${row.id}:${row.publishedAt.toISOString()}`,
      async () => {
        const now = new Date(nowMs);
        if ((await podAccessOf(publisher)) !== "member") {
          return {
            data: [],
            capturedAt: now.toISOString(),
            unavailable: PUBLISHER_LEFT,
          };
        }
        const kind = payload.props.profileSlug;
        const fresh = await runForPerson(publisher, null, async () =>
          personReadsKind(
            getRequestPersonGrant(),
            typeof kind === "string" && kind ? kind : undefined,
            workspaceId
          )
            ? readLiveChartData(
                { userId: publisher, workspaceId },
                payload.cellKey,
                payload.props,
                now
              )
            : PUBLISHER_CANNOT_READ
        );
        if (fresh === PUBLISHER_CANNOT_READ) {
          return {
            data: [],
            capturedAt: now.toISOString(),
            unavailable: PUBLISHER_CANNOT_READ,
          };
        }
        // Fail closed: an id reached the data since publish (e.g. a grouping
        // field now holds references). Never served, never cached.
        if (holdsUuid(fresh)) {
          throw new Error("live chart data holds an internal id");
        }
        return { data: fresh, capturedAt: now.toISOString() };
      },
      nowMs
    );
    data = result.data;
    capturedAt = result.capturedAt;
    unavailable = result.unavailable;
  }

  const view: PublicChartView = {
    publicId: row.publicId,
    slug: row.publicSlug ?? null,
    ...(payload.title !== undefined ? { title: payload.title } : {}),
    cellKey: payload.cellKey,
    mode: payload.mode,
    props: payload.props,
    data,
    ...(unavailable ? { unavailable } : {}),
    capturedAt,
    publishedOn: day(row.publishedAt),
  };
  const etag = weakEtag([
    "chart",
    row.id,
    row.publishedAt.toISOString(),
    row.publishedProperties ?? null,
    payload.mode === "live" ? capturedAt : null,
  ]);
  return { view, etag };
}
