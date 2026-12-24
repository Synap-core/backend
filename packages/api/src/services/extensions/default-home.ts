/**
 * The default Home of a space with no chosen one (`workspaces.defaultHome`):
 * its extensions with one first step each, its own types, and the extensions it
 * could add. Reads only, under the reader's floor and their key's grant.
 */
import {
  and,
  asc,
  db,
  declaredLifecycleProfilesStatement,
  desc,
  drizzleSql,
  entityFacets,
  eq,
  exists,
  facetRoleExists,
  facetVisibilityConditions,
  getDb,
  inArray,
  isNull,
  isPackOff,
  listableEntityWhere,
  or,
  personTimeZone,
  ProfileRepository,
  type TemplatePackEntry,
} from "@synap/database";
import { entities, entityPropertyIndex } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { withArticle } from "@synap-core/types/automations";
import { profilePlural } from "@synap-core/types/lens";
import { TERMINAL_LIFECYCLE_CATEGORIES } from "@synap-core/types/lifecycle";
import { dayStartIn, startOfTodayIn } from "@synap-core/types/time";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import { queryCatalogCache } from "../capabilities/catalog-cache-query.js";
import { listsNow } from "../capabilities/market-source-visibility.js";
import { listMarketSources } from "../capabilities/market-sources.js";
import type { ResolvedWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";
import { withKindRelevance } from "../profiles/space-relevance.js";
import { loadTemporalLinks } from "../time-window/read-time-window.js";
import { declaredBy, readDeclaredKinds } from "./contents.js";
import {
  filedInSpace,
  nameOf,
  readerDb,
  readSpace,
  readTemplates,
  type SpaceExtensions,
} from "./switch.js";

const logger = createLogger({ module: "extensions-default-home" });

export interface HomeFirstStep {
  type: string;
  typeName: string;
  title: string;
  body: string;
  button: string;
}
export interface HomeType {
  slug: string;
  name: string;
  plural: string;
  icon: string | null;
  color: string | null;
  /** Worn by records of other types, never made. */
  role: boolean;
  count: number;
}
export interface HomeRecord {
  id: string;
  title: string;
  type: string;
  status: string | null;
  date: string | null;
}
export interface HomeExtension {
  slug: string;
  name: string;
  icon: string | null;
  state: "on" | "off";
  installedAt: string | null;
  /** It could not be read in full: nothing here says it is empty. */
  failed: boolean;
  firstStep: HomeFirstStep | null;
  types: HomeType[];
  recent: HomeRecord[];
}
export interface DefaultHome {
  extensions: HomeExtension[];
  own: {
    types: HomeType[];
    firstStep: HomeFirstStep | null;
    recent: HomeRecord[];
    /** Its records could not be read: nothing here says it is empty. */
    failed: boolean;
    /** An extension is unread, so types that may be its are left out. */
    incomplete: boolean;
  };
  available:
    | {
        status: "ok";
        items: Array<{
          slug: string;
          name: string;
          description: string | null;
        }>;
      }
    | { status: "unavailable" };
}

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : {};
const str = (v: unknown): string | null =>
  typeof v === "string" && v ? v : null;

/**
 * The first step a template DECLARES, at `intent.firstStep` or
 * `onboarding.firstStep`. The one place that knows where it is written.
 */
function declaredFirstStep(
  template: ResolvedWorkspaceTemplate | null | undefined
) {
  const pkg = bag(template?.packageDefinition);
  for (const at of [pkg.intent, pkg.onboarding]) {
    const step = bag(bag(at).firstStep);
    const profile = str(step.profile);
    const title = str(step.title);
    const body = str(step.body);
    const button = str(step.button);
    if (profile && title && body && button)
      return { profile, title, body, button };
  }
  return null;
}

type KindRow = Awaited<
  ReturnType<ProfileRepository["getAccessibleProfiles"]>
>[number];

interface Reading {
  userId: string;
  workspaceId: string;
  /** The kinds and roles the reader resolves in this space. */
  kinds: KindRow[];
  /** Ids of those that declare or inherit a lifecycle. */
  withLifecycle: ReadonlySet<string>;
  facetScope: Awaited<ReturnType<typeof resolveFacetVisibilityScope>>;
  /** The reader's IANA zone: "today" is their day. */
  timeZone: string;
  /** The dated fields of every kind, read once and only when asked. */
  temporalLinks: () => ReturnType<typeof loadTemporalLinks>;
}

/** The entity conditions every record read here shares: the reader's. */
const readable = (r: Reading) => [
  isNull(entities.deletedAt),
  listableEntityWhere(),
  readerDb(r.userId).predicate(entities),
];

/**
 * The space's records of these kinds: the rule `workspaces.extensions` counts
 * by (homed here or filed here).
 */
const kindRecords = (r: Reading, kindIds: string[]) =>
  and(
    filedInSpace(r.workspaceId),
    inArray(entities.profileId, kindIds),
    ...readable(r)
  );

/**
 * The space's records of one type the reader may see. A role: a record filed
 * here that wears it, or one wearing it in this space.
 */
function recordsOf(r: Reading, type: KindRow) {
  if (type.profileKind !== "role") return kindRecords(r, [type.id]);
  return and(
    or(
      facetRoleExists(
        db,
        [type.id],
        r.facetScope,
        eq(entityFacets.workspaceId, r.workspaceId)
      ),
      and(
        filedInSpace(r.workspaceId),
        facetRoleExists(db, [type.id], r.facetScope)
      )
    ),
    ...readable(r)
  );
}

/**
 * The row of each of these types, with its count: ONE grouped query for all the
 * kinds, one per role.
 */
async function countTypes(
  r: Reading,
  types: KindRow[]
): Promise<(type: KindRow) => HomeType> {
  const unique = [...new Map(types.map((t) => [t.id, t])).values()];
  const kindIds = unique
    .filter((t) => t.profileKind !== "role")
    .map((t) => t.id);
  const n = drizzleSql<number>`count(*)`;
  const [grouped, roles] = await Promise.all([
    kindIds.length
      ? db
          .select({ id: entities.profileId, n })
          .from(entities)
          .where(kindRecords(r, kindIds))
          .groupBy(entities.profileId)
      : [],
    Promise.all(
      unique
        .filter((t) => t.profileKind === "role")
        .map(async (t) => {
          const [row] = await db
            .select({ n })
            .from(entities)
            .where(recordsOf(r, t));
          return { id: t.id, n: row?.n };
        })
    ),
  ]);
  const counts = new Map(
    [...grouped, ...roles].map((row) => [row.id, Number(row.n ?? 0)])
  );
  return (type) => ({
    slug: type.slug,
    name: type.displayName,
    plural: profilePlural({
      slug: type.slug,
      name: type.displayName,
      plural: type.plural,
    }),
    icon: str(bag(type.uiHints).icon),
    color: str(bag(type.uiHints).color),
    role: type.profileKind === "role",
    count: counts.get(type.id) ?? 0,
  });
}

/**
 * The declared step when the reader resolves its type, else one derived: never
 * from a role, which is worn, not made.
 */
function firstStepOf(
  r: Reading,
  template: ResolvedWorkspaceTemplate | null | undefined,
  types: KindRow[]
): { step: HomeFirstStep; type: KindRow } | null {
  const declared = declaredFirstStep(template);
  if (declared) {
    const type =
      types.find((t) => t.slug === declared.profile) ??
      r.kinds.find((t) => t.slug === declared.profile);
    if (type) {
      const { title, body, button } = declared;
      return {
        type,
        step: {
          type: type.slug,
          typeName: type.displayName,
          title,
          body,
          button,
        },
      };
    }
  }
  const made = types.filter((t) => t.profileKind !== "role");
  const type = made.find((t) => r.withLifecycle.has(t.id)) ?? made[0];
  if (!type) return null;
  const noun = type.displayName.toLowerCase();
  return {
    type,
    step: {
      type: type.slug,
      typeName: type.displayName,
      title: `Add your first ${noun}`,
      body: str(bag(type.uiHints).description) ?? "",
      button: `Add ${withArticle(noun)}`,
    },
  };
}

/**
 * Three records of one type: open before closed, then the nearest upcoming date
 * (a kind with a date of role `at`, `start` or `due`), then the last update.
 */
async function recentOf(r: Reading, type: KindRow): Promise<HomeRecord[]> {
  const isRole = type.profileKind === "role";
  const closedCategories = [...TERMINAL_LIFECYCLE_CATEGORIES];
  const facetsOf = (ids?: string[]) =>
    and(
      eq(entityFacets.profileId, type.id),
      isNull(entityFacets.deletedAt),
      ...facetVisibilityConditions(r.facetScope),
      ids
        ? inArray(entityFacets.entityId, ids)
        : eq(entityFacets.entityId, entities.id)
    );
  // A role's status is its facet's; a kind's is the record's.
  const closed = isRole
    ? exists(
        db
          .select({ one: drizzleSql`1` })
          .from(entityFacets)
          .where(
            and(
              facetsOf(),
              inArray(entityFacets.statusCategory, closedCategories)
            )
          )
      )
    : drizzleSql`coalesce(${inArray(entities.statusCategory, closedCategories)}, false)`;

  // Only an entity's own dates are indexed, so a role has none here.
  const defIds = isRole
    ? []
    : (await r.temporalLinks()).links
        .filter(
          (l) =>
            l.profileId === type.id &&
            l.role !== "end" &&
            (!l.defWorkspaceId || l.defWorkspaceId === r.workspaceId)
        )
        .map((l) => l.defId);
  const today = startOfTodayIn(r.timeZone);
  // A date with no time is a calendar day: it starts when that day does in the
  // reader's zone.
  const instant = drizzleSql`coalesce(${entityPropertyIndex.valueDay}::timestamp at time zone ${r.timeZone}, ${entityPropertyIndex.valueTs})`;
  const next = defIds.length
    ? drizzleSql`case when ${closed} then null else (${db
        .select({ at: drizzleSql`min(${instant})` })
        .from(entityPropertyIndex)
        .where(
          and(
            eq(entityPropertyIndex.entityId, entities.id),
            inArray(entityPropertyIndex.propertyDefId, defIds),
            drizzleSql`${instant} >= ${today.toISOString()}::timestamptz`
          )
        )}) end`
    : null;

  const rows = await db
    .select({
      id: entities.id,
      title: entities.title,
      status: entities.status,
    })
    .from(entities)
    .where(recordsOf(r, type))
    .orderBy(
      asc(closed),
      ...(next ? [drizzleSql`${next} asc nulls last`] : []),
      desc(entities.updatedAt)
    )
    .limit(3);
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);

  const roleStatus = new Map(
    isRole
      ? (
          await db
            .select({ id: entityFacets.entityId, status: entityFacets.status })
            .from(entityFacets)
            .where(facetsOf(ids))
            .orderBy(asc(entityFacets.updatedAt))
        ).map((f) => [f.id, f.status])
      : []
  );
  const dates = defIds.length
    ? await db
        .select({
          id: entityPropertyIndex.entityId,
          at: entityPropertyIndex.valueTs,
          day: entityPropertyIndex.valueDay,
        })
        .from(entityPropertyIndex)
        .where(
          and(
            inArray(entityPropertyIndex.entityId, ids),
            inArray(entityPropertyIndex.propertyDefId, defIds)
          )
        )
    : [];
  // The nearest upcoming date, else the latest past one.
  const dateOf = (id: string) => {
    const mine = dates
      .flatMap((d) => {
        if (d.id !== id || !d.at) return [];
        return {
          at: d.day ? dayStartIn(d.day, r.timeZone) : d.at,
          text: d.day ?? d.at.toISOString(),
        };
      })
      .sort((a, b) => a.at.getTime() - b.at.getTime());
    return (mine.find((d) => d.at >= today) ?? mine.at(-1))?.text ?? null;
  };

  return rows.map((row) => ({
    id: row.id,
    title: row.title ?? "",
    type: type.slug,
    status: (isRole ? roleStatus.get(row.id) : row.status) ?? null,
    date: dateOf(row.id),
  }));
}

/**
 * The space's own recent records: its first step's type, else its most used.
 */
async function ownRecent(
  r: Reading,
  first: KindRow | undefined,
  kinds: KindRow[],
  counted: (type: KindRow) => HomeType
): Promise<HomeRecord[]> {
  const recent = first ? await recentOf(r, first) : [];
  if (recent.length > 0) return recent;
  const [most] = kinds
    .filter((k) => k.profileKind !== "role" && counted(k).count > 0)
    .sort((a, b) => counted(b).count - counted(a).count);
  return most ? recentOf(r, most) : [];
}

type Templates = Awaited<ReturnType<typeof readTemplates>>;

/**
 * The kinds an extension brought here, in the order its template lists them:
 * what it declares and the space's own template does not. A kind two
 * extensions bring is each one's, never the space's.
 */
async function broughtBy(
  r: Reading,
  template: ResolvedWorkspaceTemplate,
  spaceKinds: ReadonlySet<string>
): Promise<KindRow[]> {
  const slugs = [...declaredBy(template).kinds].filter(
    (k) => !spaceKinds.has(k)
  );
  const live = await readDeclaredKinds(r.workspaceId, slugs);
  return slugs.flatMap(
    (slug) => r.kinds.find((k) => k.id === live.get(slug)?.id) ?? []
  );
}

async function homeExtension(
  r: Reading,
  pack: TemplatePackEntry,
  templates: Templates,
  spaceKinds: ReadonlySet<string>
): Promise<{
  extension: HomeExtension;
  /** The slugs of the kinds it brought; null when that is not known. */
  brought: string[] | null;
  /** Counted by the caller, with every other type of the read. */
  types: KindRow[];
}> {
  const template = templates.get(pack.slug);
  const extension: HomeExtension = {
    slug: pack.slug,
    name: nameOf(pack.slug, template),
    icon: str(bag(template?.packageDefinition._meta).icon),
    state: isPackOff(pack) ? "off" : "on",
    installedAt: pack.installedAt || null,
    failed: false,
    firstStep: null,
    types: [],
    recent: [],
  };
  const off = pack.off;
  if (off && !("unreadable" in off))
    return { extension, brought: off.hidden.kinds, types: [] };
  let types: KindRow[] | null = null;
  try {
    if (!template) throw new Error("its template could not be read");
    types = await broughtBy(r, template, spaceKinds);
    // An off record that cannot be read names nothing it hid: what the
    // template brought is still the extension's, never the space's own.
    if (isPackOff(pack))
      return { extension, brought: types.map((t) => t.slug), types: [] };
    const first = firstStepOf(r, template, types);
    if (first) {
      extension.recent = await recentOf(r, first.type);
      extension.firstStep = first.step;
    }
  } catch (err) {
    extension.failed = true;
    logger.error(
      { err, workspaceId: r.workspaceId, extension: pack.slug },
      "an extension could not be read in full for the default Home"
    );
  }
  return {
    extension,
    brought: types?.map((t) => t.slug) ?? null,
    types: types ?? [],
  };
}

/**
 * Official catalog templates that extend this space's template and are not on
 * it, under the marketplace browse's rules. Reads the pod's copy only.
 */
async function availableFor(
  space: SpaceExtensions
): Promise<DefaultHome["available"]> {
  const identity = space.identity;
  if (!identity) return { status: "ok", items: [] };
  try {
    const official = (await listMarketSources()).find((v) => v.source.official);
    if (!official || !listsNow(official)) return { status: "ok", items: [] };
    const present = new Set([identity, ...space.packs.map((p) => p.slug)]);
    const extendsIt = (e: {
      tags: string[] | null;
      definition: Record<string, unknown> | null;
    }) => {
      const deps = e.definition?.dependencies;
      return (
        !!e.tags?.includes(`extends:${identity}`) ||
        (Array.isArray(deps) &&
          deps.some(
            (d) => bag(d).slug === identity && bag(d).relation === "compose"
          ))
      );
    };
    const items = (await queryCatalogCache({ kind: "template" }))
      .filter((e) => !present.has(e.slug) && extendsIt(e))
      .map(({ slug, name, description }) => ({ slug, name, description }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { status: "ok", items };
  } catch (err) {
    logger.error(
      { err, workspaceId: space.id },
      "the extensions available for a space could not be read"
    );
    return { status: "unavailable" };
  }
}

export async function readDefaultHome(
  workspaceId: string,
  userId: string
): Promise<DefaultHome> {
  const space = await readSpace(workspaceId);
  const [templates, kinds, lifecycles, facetScope, timeZone] =
    await Promise.all([
      readTemplates(space),
      new ProfileRepository(await getDb()).getAccessibleProfiles(
        userId,
        workspaceId
      ),
      db.execute(declaredLifecycleProfilesStatement()),
      resolveFacetVisibilityScope(userId, workspaceId),
      personTimeZone(await getDb(), userId),
    ]);
  let temporal: ReturnType<typeof loadTemporalLinks> | undefined;
  const reading: Reading = {
    temporalLinks: () => (temporal ??= getDb().then(loadTemporalLinks)),
    userId,
    workspaceId,
    kinds,
    withLifecycle: new Set(
      // postgres.js returns the rows; the PGlite driver (tests) wraps them.
      (
        (Array.isArray(lifecycles)
          ? lifecycles
          : (lifecycles as unknown as { rows: unknown[] }).rows) as Array<{
          profile_id: string;
        }>
      ).map((row) => row.profile_id)
    ),
    facetScope,
    timeZone,
  };

  // Newest first; the packs are stored in install order, which breaks a tie.
  const packs = [...space.packs]
    .reverse()
    .sort((a, b) =>
      String(b.installedAt ?? "").localeCompare(String(a.installedAt ?? ""))
    );
  const identity = space.identity ? templates.get(space.identity) : null;
  const spaceKinds: ReadonlySet<string> = identity
    ? declaredBy(identity).kinds
    : new Set();
  const read = await Promise.all(
    packs.map((pack) => homeExtension(reading, pack, templates, spaceKinds))
  );

  const brought = new Set(read.flatMap((x) => x.brought ?? []));
  // With an extension unread, only what the space's own template declares is
  // surely the space's: any other type may be that extension's.
  const incomplete = read.some((x) => x.brought === null);
  const labelled = await withKindRelevance({ userId }, workspaceId, kinds);
  // Unlabelled rows would read as "the space has no type of its own".
  if (labelled.relevanceError) throw new Error(labelled.relevanceError);
  const ownKinds = labelled.profiles
    .filter(
      (k) =>
        k.relevance === "own" &&
        !brought.has(k.slug) &&
        (!incomplete || spaceKinds.has(k.slug))
    )
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const counted = await countTypes(reading, [
    ...read.flatMap((x) => x.types),
    ...ownKinds,
  ]);
  const own: DefaultHome["own"] = {
    types: ownKinds.map(counted),
    firstStep: null,
    recent: [],
    failed: false,
    incomplete,
  };
  try {
    const first = firstStepOf(reading, identity, ownKinds);
    own.recent = await ownRecent(reading, first?.type, ownKinds, counted);
    own.firstStep = first?.step ?? null;
  } catch (err) {
    own.failed = true;
    logger.error(
      { err, workspaceId },
      "a space's own records could not be read for its default Home"
    );
  }

  return {
    extensions: read.map((x) => ({
      ...x.extension,
      types: x.types.map(counted),
    })),
    own,
    available: await availableFor(space),
  };
}
