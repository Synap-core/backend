/**
 * "Made on your pod" (design 490b7334, Lane D1b): the apps made ON this pod,
 * read for pod admin › Apps.
 *
 * Two sections, read independently (`Promise.all`), each failing on its own
 * (`status: "error"`, never an empty list):
 *   - `records`: the app RECORDS (system kind `app`, `utils/app-record.ts`);
 *   - `sites`: published sites (`resource_shares` with a `site_config`, not
 *     revoked) that no live app record names in `siteId` yet. Joined at read
 *     time: no backfill writes a record for them (a migration would bypass the
 *     governed entity door, a boot reconciler would be a second writer).
 *
 * WHO SEES WHAT (founder, 7 Dec 2026, decision 58ced0a0): every member sees
 * the records and sites they can read, through the access layer's own floors
 * (`scopedDb`: the `entities` and `resource_shares` VisibilityRules); a pod
 * admin sees all. An agent credential never gets the admin widening.
 *
 * A record's status is its lifecycle COLUMNS (`status`, `status_category`),
 * written only by the status door; the site's own `state` stays the authority
 * for its public doors. They are two facts, returned side by side.
 */
import {
  and,
  db,
  desc,
  drizzleSql,
  entities,
  eq,
  inArray,
  isNotNull,
  isNull,
  projects,
  resourceShares,
  uuidFromTextSql,
  APP_KIND,
  APP_MADE_BY,
  APP_TYPES,
  readAppReads,
  type AppMadeBy,
  type AppRead,
  type AppType,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
// The barrel: importing it registers every table's VisibilityRule.
import { scopedDb, type AccessContext } from "../access/index.js";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "made-on-pod" });

/** Rows per section: the page caps and says "Show all" beyond. */
export const MADE_ON_POD_LIMIT = 100;

export interface MadeAppRow {
  id: string;
  title: string;
  appType: AppType | null;
  /** The lifecycle status (`appStatus`) and its category, from the columns. */
  status: string | null;
  statusCategory: string | null;
  address: string | null;
  /** The space it belongs to (the entity's own home). */
  workspaceId: string | null;
  reads: AppRead[];
  madeBy: AppMadeBy | null;
  siteId: string | null;
  updatedAt: string;
}

export interface UnrecordedSiteRow {
  siteId: string;
  projectId: string;
  /** The project's name, when the reader may read the project. */
  name: string | null;
  workspaceId: string | null;
  /** The site's own state (`draft` / `published`): its public doors' authority. */
  state: string | null;
  updatedAt: string;
}

export type MadeOnPodSection<T> =
  { status: "ok"; rows: T[] } | { status: "error" };

export interface MadeOnPod {
  records: MadeOnPodSection<MadeAppRow>;
  sites: MadeOnPodSection<UnrecordedSiteRow>;
}

function oneOf<T extends string>(
  values: readonly T[],
  value: unknown
): T | null {
  return typeof value === "string" &&
    (values as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** One stored app entity as a row (pure). */
export function toMadeAppRow(row: {
  id: string;
  title: string | null;
  workspaceId: string | null;
  status: string | null;
  statusCategory: string | null;
  properties: unknown;
  updatedAt: Date;
}): MadeAppRow {
  const p = (row.properties ?? {}) as Record<string, unknown>;
  return {
    id: row.id,
    title: text(row.title) ?? text(p.title) ?? "",
    appType: oneOf(APP_TYPES, p.appType),
    status: row.status,
    statusCategory: row.statusCategory,
    address: text(p.address),
    workspaceId: row.workspaceId,
    reads: readAppReads(p.reads),
    madeBy: oneOf(APP_MADE_BY, p.madeBy),
    siteId: text(p.siteId),
    updatedAt: row.updatedAt.toISOString(),
  };
}

type EntityRow = Parameters<typeof toMadeAppRow>[0];

async function readRecords(
  access: AccessContext,
  podAdmin: boolean
): Promise<MadeAppRow[]> {
  const where = and(eq(entities.type, APP_KIND), isNull(entities.deletedAt));
  const opts = {
    where,
    columns: {
      id: true,
      title: true,
      workspaceId: true,
      status: true,
      statusCategory: true,
      properties: true,
      updatedAt: true,
    },
    orderBy: [desc(entities.updatedAt)],
    limit: MADE_ON_POD_LIMIT,
  };
  const rows: EntityRow[] = podAdmin
    ? ((await db.query.entities.findMany(opts)) as EntityRow[])
    : await scopedDb(access).findMany<EntityRow>(entities, opts);
  return rows.map(toMadeAppRow);
}

/**
 * A live app record names this site (any record: it is recorded either way).
 * The `entities` side is written as raw SQL on purpose: a relational
 * `findMany` re-aliases EVERY Drizzle column in its `where` to the queried
 * table (`mapColumnsInSQLToAlias`), so `entities.type` here would be read as
 * a `resource_shares` column. Only `resourceShares.id` stays a column.
 */
const recordNamesSite: SQL = drizzleSql`EXISTS (
  SELECT 1 FROM entities app_record
  WHERE app_record.type = ${APP_KIND}
    AND app_record.deleted_at IS NULL
    AND ${uuidFromTextSql(drizzleSql.raw(`app_record.properties ->> 'siteId'`))} = ${resourceShares.id}
)`;

async function readUnrecordedSites(
  access: AccessContext,
  podAdmin: boolean
): Promise<UnrecordedSiteRow[]> {
  const where = and(
    eq(resourceShares.resourceType, "project"),
    isNotNull(resourceShares.siteConfig),
    isNull(resourceShares.revokedAt),
    drizzleSql`NOT ${recordNamesSite}`
  );
  type SiteRow = {
    id: string;
    resourceId: string;
    workspaceId: string | null;
    state: string | null;
    updatedAt: Date;
  };
  const opts = {
    where,
    columns: {
      id: true,
      resourceId: true,
      workspaceId: true,
      state: true,
      updatedAt: true,
    },
    orderBy: [desc(resourceShares.updatedAt)],
    limit: MADE_ON_POD_LIMIT,
  };
  const sites: SiteRow[] = podAdmin
    ? ((await db.query.resourceShares.findMany(opts)) as SiteRow[])
    : await scopedDb(access).findMany<SiteRow>(resourceShares, opts);
  if (sites.length === 0) return [];

  // The projects' names: ONE read for the page, under the same floor.
  const ids = [...new Set(sites.map((s) => s.resourceId))];
  const nameOpts = {
    where: inArray(projects.id, ids),
    columns: { id: true, name: true },
  };
  const named: Array<{ id: string; name: string }> = podAdmin
    ? ((await db.query.projects.findMany(nameOpts)) as Array<{
        id: string;
        name: string;
      }>)
    : await scopedDb(access).findMany<{ id: string; name: string }>(
        projects,
        nameOpts
      );
  const nameOf = new Map(named.map((p) => [p.id, p.name]));
  return sites.map((s) => ({
    siteId: s.id,
    projectId: s.resourceId,
    name: text(nameOf.get(s.resourceId)),
    workspaceId: s.workspaceId,
    state: s.state,
    updatedAt: s.updatedAt.toISOString(),
  }));
}

async function section<T>(
  name: string,
  read: () => Promise<T[]>
): Promise<MadeOnPodSection<T>> {
  try {
    return { status: "ok", rows: await read() };
  } catch (err) {
    logger.error({ err, section: name }, "Made on your pod: a read failed");
    return { status: "error" };
  }
}

/**
 * The two sections for one reader. `podAdmin`: the caller is a pod admin
 * acting as a person (the router decides; an agent credential never is).
 */
export async function readMadeOnPod(input: {
  access: AccessContext;
  podAdmin: boolean;
}): Promise<MadeOnPod> {
  const [records, sites] = await Promise.all([
    section("records", () => readRecords(input.access, input.podAdmin)),
    section("sites", () => readUnrecordedSites(input.access, input.podAdmin)),
  ]);
  return { records, sites };
}
