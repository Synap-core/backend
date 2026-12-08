/**
 * "Made on your pod" (design 490b7334, Lane D1b): the apps made ON this pod,
 * read for pod admin › Apps.
 *
 * Three sections, read independently (`Promise.all`), each failing on its own
 * (`status: "error"`, never an empty list):
 *   - `records`: the app RECORDS (system kind `app`, `utils/app-record.ts`);
 *   - `sites`: published sites (`resource_shares` with a `site_config`, not
 *     revoked) that no live app record names in `siteId` yet. Joined at read
 *     time: no backfill writes a record for them (a migration would bypass the
 *     governed entity door, a boot reconciler would be a second writer).
 *   - `claimable`: the reader's OWN app connections (`apps` rows they own: a
 *     key app they registered, an app they signed in to) that no app record
 *     of theirs names by address. A connection never says who MADE the app (a
 *     member signing in to a Synap app writes the same row its maker does),
 *     so the pod cannot decide it: the page offers "Record it as yours", and
 *     the record that click writes (through the entity door) is the claim.
 *
 * MADE BY YOU = an app record the reader owns (`mine`); a site the reader
 * published (`mine`). Nothing else on the pod says a person made an app.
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
  systemLifecycleKeyIn,
  type AppMadeBy,
  type AppRead,
  type AppType,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import { apps } from "@synap/database/schema";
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
  /** The reader owns the record: an app THEY made. */
  mine: boolean;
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
  /** The reader published it. */
  mine: boolean;
}

/**
 * One of the reader's own app connections no record of theirs names: what
 * "Record it as yours" offers. `address` is where the app is reached (its
 * origin), null when the pod does not know it.
 */
export interface ClaimableAppRow {
  publicId: string;
  /** The app's name without the "(host)" the sign-in door appends. */
  name: string;
  address: string | null;
  /** How it connects: a key app the reader registered, or a pod app they signed in to. */
  via: "key" | "pod-app";
  /**
   * What "Record it as yours" writes through the entity door (`entities.create`
   * input), decided here so the page holds no kind, field or status word: a
   * private app, at its address, in the lifecycle's done option (it already
   * runs). No space: it is the person's own until they move it to one.
   */
  record: {
    profileSlug: typeof APP_KIND;
    title: string;
    properties: Record<string, unknown>;
  };
}

export type MadeOnPodSection<T> =
  { status: "ok"; rows: T[] } | { status: "error" };

export interface MadeOnPod {
  records: MadeOnPodSection<MadeAppRow>;
  sites: MadeOnPodSection<UnrecordedSiteRow>;
  claimable: MadeOnPodSection<ClaimableAppRow>;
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

/** One stored app entity as a row (pure). `viewerUserId` decides `mine`. */
export function toMadeAppRow(
  row: {
    id: string;
    userId: string | null;
    title: string | null;
    workspaceId: string | null;
    status: string | null;
    statusCategory: string | null;
    properties: unknown;
    updatedAt: Date;
  },
  viewerUserId: string | null = null
): MadeAppRow {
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
    mine: viewerUserId !== null && row.userId === viewerUserId,
  };
}

type EntityRow = Parameters<typeof toMadeAppRow>[0];

async function readRecords(
  access: AccessContext,
  podAdmin: boolean,
  viewerUserId: string | null
): Promise<MadeAppRow[]> {
  const where = and(eq(entities.type, APP_KIND), isNull(entities.deletedAt));
  const opts = {
    where,
    columns: {
      id: true,
      userId: true,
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
  return rows.map((r) => toMadeAppRow(r, viewerUserId));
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
  podAdmin: boolean,
  viewerUserId: string | null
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
    createdBy: string;
    updatedAt: Date;
  };
  const opts = {
    where,
    columns: {
      id: true,
      resourceId: true,
      workspaceId: true,
      state: true,
      createdBy: true,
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
    mine: viewerUserId !== null && s.createdBy === viewerUserId,
  }));
}

/** `https://x.example/a` → `https://x.example`; null when it is not a URL. */
export function originOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

function hostOf(value: string | null | undefined): string | null {
  const o = originOf(value);
  return o ? new URL(o).host.replace(/^www\./, "") : null;
}

/**
 * The app's own name (pure): the sign-in door names a pod app
 * "Name (host)" (the host as `new URL().host`, `www.` kept) and, on a name
 * collision, "Name (host) — clientId". The host is the address, not the name.
 */
export function appNameWithoutHost(
  raw: string,
  address: string | null
): string {
  let name = raw.trim();
  const origin = originOf(address);
  if (!origin) return name;
  const hosts = new Set([new URL(origin).host, hostOf(origin) ?? ""]);
  const dash = name.lastIndexOf(" — ");
  for (const h of hosts) {
    if (!h) continue;
    const suffix = ` (${h})`;
    // "Name (host) — clientId": drop the collision tail first.
    if (dash > 0 && name.slice(0, dash).endsWith(suffix))
      name = name.slice(0, dash);
    if (name.endsWith(suffix) && name.length > suffix.length)
      return name.slice(0, -suffix.length).trim();
  }
  return name;
}

/**
 * One owned `apps` row as an offer (pure). A pod app is reached at the origin
 * of its client document; a key app at its first sign-in address, if any.
 * The sign-in door names a pod app "Name (host)": the host is the address,
 * not the name.
 */
export function toClaimableApp(app: {
  publicId: string;
  name: string;
  mode: string;
  oauthClientId: string | null;
  redirectUris: readonly string[] | null;
}): ClaimableAppRow {
  const podApp = app.mode === "oauth";
  const address = podApp
    ? originOf(app.oauthClientId)
    : originOf(app.redirectUris?.[0] ?? null);
  const name = appNameWithoutHost(app.name, address);
  const properties: Record<string, unknown> = {
    appType: "private-app" satisfies AppType,
    appStatus: systemLifecycleKeyIn("appStatus", "done"),
  };
  if (address) properties.address = address;
  return {
    publicId: app.publicId,
    name,
    address,
    via: podApp ? "pod-app" : "key",
    record: { profileSlug: APP_KIND, title: name, properties },
  };
}

/** A record title as compared with an offer's name. */
function nameKey(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * The reader's own live connections that no app record of theirs names
 * (pure): by host when the connection has an address, else by name (the
 * record "Record it as yours" writes carries the offer's name as its title, so
 * a recorded address-less app leaves the list and is never recorded twice).
 * Two connections to one host (a sign-in made twice) are one offer.
 */
export function claimableApps(
  owned: readonly ClaimableAppRow[],
  records: readonly { address: string | null; title: string | null }[]
): ClaimableAppRow[] {
  const recorded = new Set(
    records.map((r) => hostOf(r.address)).filter((h): h is string => h !== null)
  );
  const recordedNames = new Set(
    records.map((r) => nameKey(r.title)).filter((n) => n !== "")
  );
  const seen = new Set<string>();
  const out: ClaimableAppRow[] = [];
  for (const app of owned) {
    const host = hostOf(app.address);
    if (host && recorded.has(host)) continue;
    if (!host && recordedNames.has(nameKey(app.name))) continue;
    const key = host ?? `app:${app.publicId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(app);
  }
  return out;
}

async function readClaimable(
  viewerUserId: string | null
): Promise<ClaimableAppRow[]> {
  // Only a person claims an app; an agent credential is offered nothing.
  if (!viewerUserId) return [];
  // Self-scoped by construction: the reader's own rows, as `apps.list` is.
  const [owned, records] = await Promise.all([
    db
      .select({
        publicId: apps.publicId,
        name: apps.name,
        mode: apps.mode,
        oauthClientId: apps.oauthClientId,
        redirectUris: apps.redirectUris,
      })
      .from(apps)
      .where(
        and(
          eq(apps.ownerUserId, viewerUserId),
          isNull(apps.revokedAt),
          isNull(apps.removedAt)
        )
      )
      .orderBy(desc(apps.createdAt))
      .limit(MADE_ON_POD_LIMIT),
    db
      .select({
        address: drizzleSql<
          string | null
        >`${entities.properties} ->> 'address'`,
        title: entities.title,
      })
      .from(entities)
      .where(
        and(
          eq(entities.type, APP_KIND),
          eq(entities.userId, viewerUserId),
          isNull(entities.deletedAt)
        )
      ),
  ]);
  return claimableApps(owned.map(toClaimableApp), records);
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
 * The three sections for one reader. `podAdmin`: the caller is a pod admin
 * acting as a person (the router decides; an agent credential never is).
 * `personUserId`: the reader as a person (`mine`, the claim offers); null for
 * an agent credential, which owns nothing here.
 */
export async function readMadeOnPod(input: {
  access: AccessContext;
  podAdmin: boolean;
  personUserId: string | null;
}): Promise<MadeOnPod> {
  const viewer = input.personUserId;
  const [records, sites, claimable] = await Promise.all([
    section("records", () => readRecords(input.access, input.podAdmin, viewer)),
    section("sites", () =>
      readUnrecordedSites(input.access, input.podAdmin, viewer)
    ),
    section("claimable", () => readClaimable(viewer)),
  ]);
  return { records, sites, claimable };
}
