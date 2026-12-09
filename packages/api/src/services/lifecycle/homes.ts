/**
 * OBJECT-FIRST HOMES — the two reads behind Home / a project page / Work
 * ("Moving now"): `lifecycle.home` and `lifecycle.moving`.
 *
 *   readHome   — every space the caller can see, with WHAT IT PRODUCES (its
 *                intent) and, per produced kind, the pipeline in one line:
 *                the per-status columns, live / done-this-window / total,
 *                needs-you, being-worked and ONE headline thing.
 *   readMoving — the things that have live work on them (an open session
 *                whose subject is the thing, an in-flight worker targeting
 *                it, a scheduled prep), with that work under each.
 *
 * Nothing here is a second derivation:
 *   - a (space, kind) resolves through `resolveBoardLens` — the board that
 *     kind's door opens reads the same lifecycle, conditions and subject;
 *   - columns come from THE status grouping (`groupThingsByStatus`);
 *   - needs-you is `countNeedsYouByScope` — `signals.count`'s own read and
 *     count, read ONCE and narrowed per space / kind; the router hands it in
 *     (`NeedsYouByScopeRead`), so this service imports no router;
 *   - "being worked" is the board's workedBy predicate (`loadOpenWork`).
 *
 * The intent is the template's (`settings.intent`, projected on install); a
 * space with none gets one INFERRED at read time — never stored.
 *
 * MADE (founder decision D4, 8 Dec 2026): a kind a space declares it makes
 * (`intent.produces`, or an output kind of one of THE space's playbooks,
 * the space contract's set `spacePlaybooksWhere`: `playbookOutputKinds`)
 * that has NO lifecycle has no pipeline — a collector
 * (an evening, a venue) is made, not moved. It is listed under `made`: how
 * many were created in the space in the last `MADE_WINDOW_DAYS` days and the
 * newest creation (`countMadeBySpaceAndKind`, ONE grouped read for the page).
 * A kind with a lifecycle is read as a pipeline only, as before.
 *
 * Failures: a needs-you or being-worked sub-read that fails is `null`, never
 * 0 (and the headline skips the reason it could not read). A produced slug the
 * pod does not know, or one that declares no lifecycle, is a fact — that kind
 * has no pipeline, the way `lifecycle.list` leaves out an undeclared one (one
 * with no lifecycle is listed under `made`). Any other failure throws.
 */
import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  inArray,
  isNull,
  isNotNull,
  or,
  drizzleSql,
  gte,
  declaredLifecycleProfilesStatement,
  getRequestGrant,
  readStoredIntent,
} from "@synap/database";
import { permits } from "@synap/governance-policy/grants";
import {
  entities,
  entityFacets,
  playbooks,
  profiles,
  projects,
  userPreferences,
  workspaces,
} from "@synap/database/schema";
import type { SQL } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import { createLogger } from "@synap-core/core";
import {
  isTerminalLifecycleCategory,
  UNCLASSIFIED_STATUS,
  type LifecycleCategory,
} from "@synap-core/types/lifecycle";
import {
  OBJECT_KINDS,
  resolveObjectNoun,
  resolveObjectNounPlural,
  resolveStatusLabel,
  sentenceCasePlural,
} from "@synap-core/types/vocabulary";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import { playbookOutputKinds } from "@synap-core/types/cell-bridge";
import { getUserWorkspaceIds } from "../../utils/workspace-membership.js";
import { projectLensWhere } from "../../utils/project-scope.js";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { resolveActorNames } from "../../utils/resolve-actor-names.js";
import { rosterReadFor } from "../../access/session-visibility.js";
import { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import {
  grantHoldsAction,
  isFencedGrant,
  needsYouReadableWhole,
} from "../../access/grant-door-fence.js";
import { grantReadPredicate } from "../../access/grant-read.js";
import { listWorkspacesUsedByProjects } from "../../utils/project-workspace.js";
import {
  countThingsByProfileAndStatus,
  groupThingsByStatus,
  kindVisibilityConditions,
  roleVisibilityConditions,
  stuckAfterDaysOf,
  stuckForDays,
  type StatusGroup,
} from "./status-groups.js";
import { asksYouSessionIds } from "../signals/needs-you-owed.js";
import { spacePlaybooksWhere } from "../space-contract/space-contract-sources.js";
import {
  readWaitingOnFor,
  sessionWaitingOnQuestion,
} from "../status/status-facts.js";
import { leadWaitKind, type WaitKind } from "@synap-core/types/units";

/**
 * Each moving session's lead wait kind, through THE waiting-on collector
 * (`readWaitingOnFor`, one bounded batch for the page). A failed read leaves
 * the lines without one (the line then wears its live / quiet mark), never
 * fails the Home read.
 */
async function movingWaitKinds(
  userId: string,
  sessionIds: readonly string[]
): Promise<Map<string, WaitKind>> {
  const out = new Map<string, WaitKind>();
  if (sessionIds.length === 0) return out;
  try {
    const marks = await readWaitingOnFor(
      { userId },
      new Map(
        [...new Set(sessionIds)].map((id) => [id, sessionWaitingOnQuestion(id)])
      )
    );
    for (const [id, m] of marks) {
      const k = leadWaitKind(m);
      if (k) out.set(id, k);
    }
  } catch {
    // The lines keep their live / quiet mark.
  }
  return out;
}
import {
  newBoardLensMemo,
  resolveBoardLens,
  type BoardLensMemo,
} from "./board-lens.js";
import {
  readLeftBehind,
  LEFT_BEHIND_CAP,
  type LeftBehindRead,
} from "./left-behind.js";
import {
  loadOpenWork,
  loadUnattachedWork,
  UNATTACHED_CAP,
  type OpenWorkRow,
} from "./worked-by.js";

const logger = createLogger({ module: "lifecycle-homes" });

/** The home's "done" window: things that entered a done option this week. */
export const HOME_WINDOW_DAYS = 7;
/** The "made" window: records of a kind with no lifecycle created in it (D4). */
export const MADE_WINDOW_DAYS = 14;
/** Items per column the headline pick looks at (the longest in column first). */
const HEADLINE_CANDIDATES = 3;
/** Worked things per column the needs-you / being-worked headline looks at. */
const WORKED_CANDIDATES = 50;

export type HeadlineReason = "needs_you" | "being_worked" | "stuck" | "recent";

export interface ProducedKind {
  profileSlug: string;
  label: string;
  plural: string;
  live: number;
  total: number;
  doneWindowed: number;
  windowDays: number;
  /** Declared options in order, then the unclassified column when it holds any. */
  columns: Array<{
    key: string;
    label: string;
    category: LifecycleCategory | null;
    count: number;
    /** Unclassified column only: things with NO status at all (X2). */
    unset?: number;
  }>;
  needsYou: number | null;
  /** `needsYou` is a floor (a scan hit its cap); null when it is null. */
  needsYouTruncated: boolean | null;
  beingWorked: number | null;
  headline: {
    entityId: string;
    title: string | null;
    status: string | null;
    reason: HeadlineReason;
  } | null;
  /** `helper`: worked here to serve an output, not one (`settings.intent.helpers`); absent = an output. */
  as?: "helper";
}

/**
 * A kind the space makes that has NO lifecycle (D4): no pipeline, only what
 * was made in the window — "made in the last 14 days: N".
 */
export interface MadeKind {
  profileSlug: string;
  label: string;
  plural: string;
  /** Records of this kind created in this space within `windowDays`. */
  count: number;
  windowDays: number;
  /** The newest creation inside the window (ISO); null = none in it. */
  latestAt: string | null;
  /** `helper`: worked here to serve an output, not one (`settings.intent.helpers`); absent = an output. */
  as?: "helper";
}

export interface SpaceIntent {
  workspaceId: string;
  name: string;
  label: string;
  source: "template" | "inferred";
  /** `library` = no PIPELINE kind (`produces` is empty); `made` may still list kinds. */
  kind: "producing" | "library";
  produces: ProducedKind[];
  /**
   * The kinds it declares it makes that have no lifecycle (`intent.produces`,
   * then its playbooks' output kinds), in that order. Absent = none.
   */
  made?: MadeKind[];
}

/**
 * What a home read for a key bounded by a grant leaves out (`homesGrantOf`):
 *  - `otherSpaces`: only the (space, kind) pairs its grant reads are listed;
 *  - `needsYou`: every needs-you number is null (the grant does not read
 *    sessions, proposals, rooms and records everywhere: `needsYouReadableWhole`);
 *  - `beingWorked`: null on every kind (no `session.read`);
 *  - `homeLastSeenAt`: the person's own stamp, never a key's.
 */
export type HomeWithheld =
  "otherSpaces" | "needsYou" | "beingWorked" | "homeLastSeenAt";

export interface HomeRead {
  spaces: SpaceIntent[];
  /** Parts a key bounded by a grant does not read; absent = the whole home. */
  withheld?: HomeWithheld[];
  /**
   * When this person last had Home on screen, ANY device (ISO; null = never
   * stamped) — the brief's "while you were away" window. Written by
   * `preferences.markHomeSeen` when Home leaves the screen.
   */
  homeLastSeenAt: string | null;
  needsYou: {
    total: number | null;
    /** `total` is a floor (a scan hit its cap); null when `total` is. */
    truncated: boolean | null;
    bySpace: Array<{
      workspaceId: string;
      count: number | null;
      truncated: boolean | null;
    }>;
    /** In no space (pod-level rows + unfinished captures); null = unmeasured. */
    podLevel: number | null;
    /** `podLevel` is a floor; null when `podLevel` is. */
    podLevelTruncated: boolean | null;
  };
}

export type WorkKind = "session" | "worker" | "scheduled";

export interface MovingItem {
  entityId: string;
  title: string | null;
  profileSlug: string | null;
  workspaceId: string | null;
  status: string | null;
  category: string | null;
  work: Array<{
    kind: WorkKind;
    sessionId: string;
    label: string;
    actor?: string;
    live: boolean;
    asksYou: boolean;
    since: string;
    /** What it waits on, as one kind (`leadWaitKind`); absent = nothing named. */
    waitKind?: WaitKind;
  }>;
}

/** One line of open work: what it is, who is on it, and where it stands. */
export type MovingWorkLine = MovingItem["work"][number];

/**
 * An open session on NO thing (A7): Moving now draws it as "No thing yet ·
 * attach one" — the session line, without a kind (never a worker).
 */
export type UnattachedLine = Omit<MovingWorkLine, "kind"> & {
  /**
   * The SESSION's own space (null = none) — so a space whose only work is
   * unattached still gets its Moving-now chip (`movingSpaceChips`).
   */
  workspaceId: string | null;
};

export interface MovingRead {
  items: MovingItem[];
  /** Open work sessions with no subject and no worker target; capped. */
  unattached: UnattachedLine[];
  /**
   * The things whose work ENDED while they stayed open or active, with no
   * work on them now (`readLeftBehind`); newest-ended first, capped, with the
   * population's `total`. null = that read failed (logged): never an empty
   * list, and never a failure of the rest of Moving now.
   */
  leftBehind: LeftBehindRead | null;
}

/** What the trpc ctx carries that these reads use. */
export interface HomesCtx {
  userId: string;
  workspaceId?: string | null;
  agentUserId?: string | null;
  isHubProtocol?: boolean;
}

/**
 * The page's ONE needs-you read (`countNeedsYouByScope`, `routers/signals`),
 * handed in by the router over its own ctx — a service never imports a
 * router. Per scope: null = that scope's read failed (never 0).
 */
export type NeedsYouByScopeRead = (scopes: {
  projectId?: string;
  spaces: ReadonlyArray<{ workspaceId: string; profileSlugs: string[] }>;
}) => Promise<{
  total: number | null;
  /** `total` is a floor — THE count's own `truncated`; null when `total` is. */
  truncated: boolean | null;
  bySpace: Map<string, number | null>;
  bySpaceTruncated: Map<string, boolean | null>;
  byKind: Map<string, Map<string, number | null>>;
  byKindTruncated: Map<string, Map<string, boolean | null>>;
  /** Needs-you in NO space (+ captures); null = not measured. */
  podLevel: number | null;
  podLevelTruncated: boolean | null;
}>;

/**
 * What a key bounded by a grant may read of the homes (null = an unfenced
 * caller: everything). The rows are narrowed by the seams already (things
 * `accessScopeWhere`, sessions `sessionReadableWhere`); this narrows what no
 * seam reaches: which spaces and kinds are listed at all (a kind is read in a
 * space only by `entity.<kind>.read` there, a role by `facet.read` there; a
 * scope pinned to projects or objects reads no whole space, so it lists none),
 * the needs-you numbers (owner-floored notifications and captures) and the
 * person's own last-seen stamp. Pure: `permits` probes, never a denial logged.
 */
interface HomesGrant {
  readsKindIn(
    workspaceId: string,
    slug: string,
    kind: "kind" | "role"
  ): boolean;
  needsYou: boolean;
  sessions: boolean;
}

function homesGrantOf(grant = getRequestGrant()): HomesGrant | null {
  if (!grant || !isFencedGrant(grant)) return null;
  const g = grant;
  return {
    readsKindIn: (workspaceId, slug, kind) =>
      g.scopes.some((scope) =>
        permits(
          scope,
          kind === "role"
            ? { subject: "facet", action: "read", workspaceId }
            : {
                subject: "entity",
                qualifier: slug,
                action: "read",
                workspaceId,
              }
        )
      ),
    needsYou: needsYouReadableWhole(g),
    sessions: grantHoldsAction(g, "session", "read"),
  };
}

const readerOf = (ctx: HomesCtx) => ({
  userId: ctx.userId,
  roster: rosterReadFor(ctx),
});

// ─── Spaces + intents ────────────────────────────────────────────────────────

interface HomeSpaceRow {
  id: string;
  name: string;
  settings: Record<string, unknown> | null;
}

/**
 * The caller's visible spaces (member + pod-visible: `getUserWorkspaceIds`,
 * the one door), live ones only. A SYSTEM space (`settings.systemSlug`, e.g.
 * pod-admin) and an agent's own knowledge space (`workspaceType: agent`) are
 * not domains, so a home never lists them.
 */
async function listHomeSpaces(userId: string): Promise<HomeSpaceRow[]> {
  const ids = await getUserWorkspaceIds(userId);
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      settings: workspaces.settings,
      workspaceType: workspaces.workspaceType,
    })
    .from(workspaces)
    .where(and(inArray(workspaces.id, ids), isNull(workspaces.archivedAt)));
  return rows
    .filter(
      (r) =>
        r.workspaceType !== "agent" &&
        !(r.settings as { systemSlug?: unknown } | null)?.systemSlug
    )
    .map((r) => ({
      id: r.id,
      name: r.name,
      settings: (r.settings as Record<string, unknown> | null) ?? null,
    }));
}

/**
 * The spaces a project works in: the spaces it USES (`project --uses-->
 * workspace`, the same read `projects.get` shows as its parts), its HOME
 * (`projects.workspace_id`, which an older project may not have a `uses` edge
 * for), and every space holding a thing the caller can read that is FILED into
 * it (`belongs_to_project`) — a thing filed from a space the project never
 * linked must not vanish from the project's page. The project is read through
 * the access layer: one the caller cannot see is NOT_FOUND — never a home that
 * reads as empty.
 */
async function projectSpaceIds(
  ctx: HomesCtx,
  projectId: string
): Promise<Set<string>> {
  const project = await scopedDb(AccessContext.from(ctx)).findFirst<{
    id: string;
    workspaceId: string | null;
  }>(projects, {
    where: eq(projects.id, projectId),
    columns: { id: true, workspaceId: true },
  });
  if (!project) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  }
  const [used, filed] = await Promise.all([
    listWorkspacesUsedByProjects(db, [projectId], ctx.userId),
    db
      .selectDistinct({ workspaceId: entities.workspaceId })
      .from(entities)
      .where(
        and(
          projectLensWhere(entities.id, projectId),
          entityReadVisibleWhere(ctx.userId),
          isNull(entities.deletedAt),
          isNotNull(entities.workspaceId)
        )
      ),
  ]);
  return new Set([
    ...(used.get(projectId) ?? []),
    ...(project.workspaceId ? [project.workspaceId] : []),
    ...filed.flatMap((r) => (r.workspaceId ? [r.workspaceId] : [])),
  ]);
}

/** The stored (template) intent, when well-formed (THE reader, `readStoredIntent`). */
const storedIntentOf = (settings: Record<string, unknown> | null) =>
  readStoredIntent(settings);

/**
 * Counts PER SPACE and profile — what a space with no declared intent
 * produces (homes, `services/lifecycle/homes.ts`): the things of each profile
 * whose OWN space is one of `workspaceIds` (a kind's `entities.workspace_id`,
 * a role's `entity_facets.workspace_id`), under the SAME visibility
 * conditions as `countThingsByProfileAndStatus` (`./status-groups.ts`
 * `kindVisibilityConditions` / `roleVisibilityConditions` — for a role, the
 * facet visibility predicate AND the entity floor), grouped by the space
 * instead of the status. A failed read THROWS.
 */
async function countThingsBySpaceAndProfile(params: {
  kind: "kind" | "role";
  profileIds: string[];
  workspaceIds: string[];
  userId: string;
}): Promise<Array<{ workspaceId: string; profileId: string; count: number }>> {
  if (params.profileIds.length === 0 || params.workspaceIds.at(0) === undefined)
    return [];
  const conditions =
    params.kind === "role"
      ? await roleVisibilityConditions({
          userId: params.userId,
          lensWorkspaceId: undefined,
        })
      : kindVisibilityConditions({
          userId: params.userId,
          lensWorkspaceId: undefined,
          explicitWorkspace: false,
          podScopeKind: false,
        });
  const rows =
    params.kind === "role"
      ? await db
          .select({
            workspaceId: drizzleSql<string>`${entityFacets.workspaceId}::text`,
            profileId: entityFacets.profileId,
            count: drizzleSql<number>`cast(count(*) as integer)`,
          })
          .from(entityFacets)
          .innerJoin(entities, eq(entities.id, entityFacets.entityId))
          .where(
            and(
              inArray(entityFacets.profileId, params.profileIds),
              inArray(entityFacets.workspaceId, params.workspaceIds),
              isNull(entityFacets.deletedAt),
              isNull(entities.deletedAt),
              ...conditions
            )
          )
          .groupBy(entityFacets.workspaceId, entityFacets.profileId)
      : await db
          .select({
            workspaceId: drizzleSql<string>`${entities.workspaceId}::text`,
            profileId: entities.profileId,
            count: drizzleSql<number>`cast(count(*) as integer)`,
          })
          .from(entities)
          .where(
            and(
              inArray(entities.profileId, params.profileIds),
              inArray(entities.workspaceId, params.workspaceIds),
              isNull(entities.deletedAt),
              ...conditions
            )
          )
          .groupBy(entities.workspaceId, entities.profileId);
  return rows.map((r) => ({
    workspaceId: r.workspaceId as string,
    profileId: r.profileId as string,
    count: Number(r.count),
  }));
}

/** The profiles that declare a lifecycle (own or inherited). */
async function declaredLifecycleProfileIds(): Promise<string[]> {
  const res = (await db.execute(declaredLifecycleProfilesStatement())) as
    Array<{ profile_id: string }> | { rows: Array<{ profile_id: string }> };
  // postgres.js returns the rows; the PGlite driver (tests) wraps them.
  return (Array.isArray(res) ? res : res.rows).map((r) => r.profile_id);
}

/**
 * INFERRED intents (read time only, never stored): per space, the profiles
 * that declare a lifecycle and have at least one thing IN that space — most
 * things first. A slug with a role row is a role (the board's rule).
 */
async function inferProduces(
  userId: string,
  workspaceIds: string[]
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (workspaceIds.at(0) === undefined) return out;
  const declaredIds = await declaredLifecycleProfileIds();
  if (declaredIds.length === 0) return out;
  const profileRows = await db
    .select({
      id: profiles.id,
      slug: profiles.slug,
      profileKind: profiles.profileKind,
    })
    .from(profiles)
    .where(inArray(profiles.id, declaredIds));
  const roleSlugs = new Set(
    profileRows.filter((r) => r.profileKind === "role").map((r) => r.slug)
  );
  const slugOf = new Map(profileRows.map((r) => [r.id, r.slug]));
  const [kindCounts, roleCounts] = await Promise.all([
    countThingsBySpaceAndProfile({
      kind: "kind",
      profileIds: profileRows
        .filter((r) => !roleSlugs.has(r.slug))
        .map((r) => r.id),
      workspaceIds,
      userId,
    }),
    countThingsBySpaceAndProfile({
      kind: "role",
      profileIds: profileRows
        .filter((r) => r.profileKind === "role")
        .map((r) => r.id),
      workspaceIds,
      userId,
    }),
  ]);
  const tally = new Map<string, Map<string, number>>();
  for (const c of [...kindCounts, ...roleCounts]) {
    const slug = slugOf.get(c.profileId);
    if (!slug || c.count === 0) continue;
    let m = tally.get(c.workspaceId);
    if (!m) tally.set(c.workspaceId, (m = new Map()));
    m.set(slug, (m.get(slug) ?? 0) + c.count);
  }
  for (const [ws, m] of tally) {
    out.set(
      ws,
      [...m]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([slug]) => slug)
    );
  }
  return out;
}

/**
 * Per space, the output kinds of THE space's playbooks — the set the space
 * contract and its health checks read (`spacePlaybooksWhere`: active,
 * session-scoped, usable in the space — homed there or shared with it — under
 * the reader's floor and its key's grant) — through THE union rule of
 * `playbooks.list` (`playbookOutputKinds`), oldest playbook first, first seen
 * first. ONE statement for the page: one branch per listed space, joined by
 * UNION ALL (the predicate is per space: a shared playbook is usable only
 * where it is shared). Only the output slots are read (`expected_outputs`,
 * and of each stage its `expectedOutputs`), never a whole playbook. Throws on
 * failure: an unread declaration must not read as "declares nothing".
 */
async function playbookOutputKindsBySpace(
  ctx: HomesCtx,
  workspaceIds: string[]
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const access = AccessContext.from(ctx);
  const branch = (workspaceId: string) =>
    db
      .select({
        workspaceId: drizzleSql<string>`${workspaceId}::text`,
        id: playbooks.id,
        createdAt: playbooks.createdAt,
        expectedOutputs: playbooks.expectedOutputs,
        stages: drizzleSql<unknown>`coalesce((
          select jsonb_agg(jsonb_build_object('expectedOutputs', st.s -> 'expectedOutputs') order by st.n)
            from jsonb_array_elements(
              case when jsonb_typeof(${playbooks.stages}) = 'array'
                   then ${playbooks.stages} else '[]'::jsonb end
            ) with ordinality as st(s, n)
        ), '[]'::jsonb)`,
      })
      .from(playbooks)
      .where(spacePlaybooksWhere(access.withLens(workspaceId), workspaceId));
  const [first, second, ...rest] = workspaceIds.map(branch);
  if (!first) return out;
  const rows = second ? await unionAll(first, second, ...rest) : await first;
  rows.sort(
    (a, b) =>
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
      a.id.localeCompare(b.id)
  );
  for (const r of rows) {
    const kinds = playbookOutputKinds({
      expectedOutputs: r.expectedOutputs,
      stages: r.stages,
    });
    if (kinds.length === 0) continue;
    const prev = out.get(r.workspaceId) ?? [];
    out.set(r.workspaceId, [...new Set([...prev, ...kinds])]);
  }
  return out;
}

/**
 * Whether a declared output kind names RECORDS (entities) at all. A playbook
 * slot's kind may be an artifact word (`document`, `view`, `automation`…):
 * those objects live in their own stores, so counting entities of that slug
 * would report a false 0. THE object-identity registry (`OBJECT_KINDS`) says
 * which family each known kind belongs to; a slug it does not know (a space's
 * own kind, `soiree`) is a profile slug, i.e. records.
 */
function isMadeRecordKind(slug: string): boolean {
  const def = Object.hasOwn(OBJECT_KINDS, slug)
    ? OBJECT_KINDS[slug]
    : undefined;
  return def === undefined || def.category === "entity";
}

/**
 * MADE (D4): for the candidate (space, slug) pairs of the page, ONE grouped
 * read — the records of each slug created IN each space since `since` (a
 * constant bound) and the newest creation, under the inference's visibility
 * (`kindVisibilityConditions`, narrowed to the project when there is one).
 * A record's space is its own (`workspace_id`), or — a SHARED kind
 * (`entityScope: pod`) is never stamped with a space — the space it was filed
 * for (`home_workspace_id`, set only when `workspace_id` is NULL).
 * Only an active KIND that declares NO lifecycle
 * (`declaredLifecycleProfilesStatement`, the inference's own rule) comes back —
 * a slug with a lifecycle, a role, an inactive profile or a slug the pod does
 * not know returns no row — with a row even when none was made (the left
 * join). An artifact word is dropped before (`isMadeRecordKind`). A failed
 * read THROWS.
 */
async function countMadeBySpaceAndKind(params: {
  slugs: string[];
  workspaceIds: string[];
  userId: string;
  projectId?: string;
  since: Date;
}): Promise<{
  /** The slugs that are kinds with no lifecycle. */
  kinds: Set<string>;
  /** `${workspaceId}|${slug}` → count + newest creation (ISO). */
  made: Map<string, { count: number; latestAt: string | null }>;
}> {
  const out = {
    kinds: new Set<string>(),
    made: new Map<string, { count: number; latestAt: string | null }>(),
  };
  if (params.slugs.length === 0 || params.workspaceIds.at(0) === undefined)
    return out;
  const conditions = kindVisibilityConditions({
    userId: params.userId,
    lensWorkspaceId: undefined,
    explicitWorkspace: false,
    projectId: params.projectId,
    podScopeKind: false,
  });
  // The space a record was made in: its own, else the one a shared row was
  // filed for.
  const madeSpace = drizzleSql`coalesce(${entities.workspaceId}, ${entities.homeWorkspaceId})`;
  const rows = await db
    .select({
      slug: profiles.slug,
      workspaceId: drizzleSql<string | null>`${madeSpace}::text`,
      count: drizzleSql<number>`cast(count(${entities.id}) as integer)`,
      latestAt: drizzleSql<unknown>`max(${entities.createdAt})`,
    })
    .from(profiles)
    .leftJoin(
      entities,
      and(
        eq(entities.profileId, profiles.id),
        or(
          inArray(entities.workspaceId, params.workspaceIds),
          and(
            isNull(entities.workspaceId),
            inArray(entities.homeWorkspaceId, params.workspaceIds)
          )
        ),
        isNull(entities.deletedAt),
        gte(entities.createdAt, params.since),
        ...conditions
      )
    )
    .where(
      and(
        inArray(profiles.slug, params.slugs),
        eq(profiles.profileKind, "kind"),
        eq(profiles.isActive, true),
        drizzleSql`${profiles.id} not in (${declaredLifecycleProfilesStatement()})`
      )
    )
    .groupBy(profiles.slug, madeSpace);
  for (const r of rows) {
    out.kinds.add(r.slug);
    if (!r.workspaceId) continue;
    const key = `${r.workspaceId}|${r.slug}`;
    const prev = out.made.get(key);
    const latest =
      r.latestAt == null
        ? null
        : new Date(r.latestAt as string | Date).toISOString();
    // Two profile rows of one slug (a space overlay) add up, newest wins.
    out.made.set(key, {
      count: (prev?.count ?? 0) + Number(r.count),
      latestAt:
        prev?.latestAt && (!latest || prev.latestAt > latest)
          ? prev.latestAt
          : latest,
    });
  }
  return out;
}

/** label + plural per slug: the profile's own words (a role row wins). */
async function profileWords(
  slugs: string[]
): Promise<Map<string, { label: string; plural: string }>> {
  const out = new Map<string, { label: string; plural: string }>();
  if (slugs.length === 0) return out;
  const rows = await db
    .select({
      slug: profiles.slug,
      displayName: profiles.displayName,
      plural: profiles.plural,
      profileKind: profiles.profileKind,
    })
    .from(profiles)
    .where(inArray(profiles.slug, slugs));
  const pick = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const prev = pick.get(r.slug);
    if (!prev || (r.profileKind === "role" && prev.profileKind !== "role"))
      pick.set(r.slug, r);
  }
  for (const [slug, r] of pick) {
    out.set(slug, {
      label: r.displayName,
      // Sentence case at the door: a stored plural is whatever its author
      // typed ("decisions"), and it renders beside "Features".
      plural: sentenceCasePlural(
        r.plural?.trim() || resolveObjectNounPlural(r.displayName)
      ),
    });
  }
  return out;
}

// ─── Work on things ──────────────────────────────────────────────────────────

const workKindOf = (w: OpenWorkRow): WorkKind =>
  w.automationId
    ? "worker"
    : w.status === "scheduled"
      ? "scheduled"
      : "session";

// ─── One produced kind ───────────────────────────────────────────────────────

async function readProducedKind(
  ctx: HomesCtx,
  input: {
    workspaceId: string;
    profileSlug: string;
    projectId?: string;
    words: { label: string; plural: string } | undefined;
    /** Open work per thing; null = that read failed. */
    openWork: Map<string, OpenWorkRow[]> | null;
    /** The open sessions that ASK YOU (`asksYouSessionIds`); null = unknown. */
    asksYou: ReadonlySet<string> | null;
    needsYou: number | null;
    needsYouTruncated: boolean | null;
    memo: BoardLensMemo;
    /** The caller's grant reach (`homesGrantOf`); null = unfenced. */
    grant: HomesGrant | null;
  }
): Promise<ProducedKind | null> {
  let lens;
  try {
    lens = await resolveBoardLens(
      {
        profileSlug: input.profileSlug,
        projectId: input.projectId,
        workspaceId: input.workspaceId,
      },
      ctx,
      input.memo
    );
  } catch (err) {
    // Unknown / undeclared = not a pipeline here (a fact, like lifecycle.list).
    if (
      err instanceof TRPCError &&
      (err.code === "NOT_FOUND" || err.code === "PRECONDITION_FAILED")
    )
      return null;
    throw err;
  }
  // The card counts exactly what its door (`lifecycle.board`, the same lens)
  // shows — pod-wide rows included: a pod-scope thing is visible in every
  // space (Entity Scoping). Whether a space PRODUCES the slug at all is
  // decided only from rows it OWNS (`countThingsBySpaceAndProfile`), so
  // pod-wide rows never make a space a producer (homes X1, review #5).
  const { lifecycle, conditions, subject } = lens;
  // A key bounded by a grant reads this pipeline only where its grant reads
  // the kind (or, for a role, its facets) in this space.
  if (
    input.grant &&
    !input.grant.readsKindIn(input.workspaceId, input.profileSlug, subject.kind)
  )
    return null;
  const now = Date.now();
  const since = new Date(now - HOME_WINDOW_DAYS * 86_400_000);
  const terminalKeys = new Set(
    lifecycle.options
      .filter((o) => isTerminalLifecycleCategory(o.category))
      .map((o) => o.key)
  );
  const workedIds = input.openWork ? [...input.openWork.keys()] : null;

  const [groups, allCounts, worked] = await Promise.all([
    groupThingsByStatus({
      subject,
      conditions,
      firstN: HEADLINE_CANDIDATES,
      order: "time_in_column",
      terminal: { statuses: [...terminalKeys], since },
    }),
    countThingsByProfileAndStatus({
      kind: subject.kind,
      profileIds: subject.profileIds,
      conditions,
    }),
    // The things of THIS board someone is on: the same grouping, narrowed to
    // the ids that carry open work (bounded by open sessions).
    workedIds === null
      ? Promise.resolve(null)
      : workedIds.length === 0
        ? Promise.resolve([] as StatusGroup[])
        : groupThingsByStatus({
            subject,
            conditions: [...conditions, inArray(entities.id, workedIds) as SQL],
            firstN: WORKED_CANDIDATES,
            order: "time_in_column",
          }),
  ]);

  const byStatus = new Map(groups.map((g) => [g.status, g]));
  const declared = new Set(lifecycle.options.map((o) => o.key));
  const columns: ProducedKind["columns"] = lifecycle.options.map((o) => ({
    key: o.key,
    label: o.label,
    category: o.category,
    count: byStatus.get(o.key)?.count ?? 0,
  }));
  const stray = groups.filter(
    (g) => g.status === null || !declared.has(g.status)
  );
  if (stray.length > 0) {
    columns.push({
      key: UNCLASSIFIED_STATUS,
      label: resolveStatusLabel(UNCLASSIFIED_STATUS),
      category: null,
      count: stray.reduce((n, g) => n + g.count, 0),
      unset: stray
        .filter((g) => g.status === null)
        .reduce((n, g) => n + g.count, 0),
    });
  }
  const live = columns
    .filter((c) => !isTerminalLifecycleCategory(c.category))
    .reduce((n, c) => n + c.count, 0);
  const doneWindowed = columns
    .filter((c) => c.category === "done")
    .reduce((n, c) => n + c.count, 0);
  const total = allCounts.reduce((n, g) => n + g.count, 0);

  const isLive = (status: string | null) =>
    status === null || !terminalKeys.has(status);
  const workedLive = worked?.filter((g) => isLive(g.status)) ?? null;
  const beingWorked =
    workedLive === null ? null : workedLive.reduce((n, g) => n + g.count, 0);

  // ── Headline: the ONE thing worth naming, by the first reason that holds.
  type Candidate = { id: string; name: string | null; status: string | null };
  const workedItems: Candidate[] = (workedLive ?? []).flatMap((g) =>
    g.items.map((i) => ({ id: i.id, name: i.name, status: g.status }))
  );
  const workOn = (id: string) => input.openWork?.get(id) ?? [];
  const stuckDays = stuckAfterDaysOf(lifecycle.options);
  const stuckItem = groups
    .flatMap((g) =>
      g.status !== null && stuckDays.has(g.status)
        ? g.items
            .filter(
              (i) =>
                stuckForDays(i.since, stuckDays.get(g.status!), now) !== null
            )
            .map((i) => ({ ...i, status: g.status }))
        : []
    )
    .sort((a, b) => a.since.localeCompare(b.since))[0];
  const recentItem = groups
    .flatMap((g) => g.items.map((i) => ({ ...i, status: g.status })))
    .sort((a, b) => b.since.localeCompare(a.since))[0];

  const pick = (
    c: Candidate | undefined,
    reason: HeadlineReason
  ): ProducedKind["headline"] =>
    c ? { entityId: c.id, title: c.name, status: c.status, reason } : null;
  const asksYou = input.asksYou;
  const headline =
    // An unknown asks-you set skips the reason it could not read.
    pick(
      asksYou
        ? workedItems.find((c) =>
            workOn(c.id).some((w) => asksYou.has(w.sessionId))
          )
        : undefined,
      "needs_you"
    ) ??
    pick(
      workedItems.find((c) => workOn(c.id).some((w) => w.live)),
      "being_worked"
    ) ??
    pick(
      stuckItem && {
        id: stuckItem.id,
        name: stuckItem.name,
        status: stuckItem.status,
      },
      "stuck"
    ) ??
    pick(
      recentItem && {
        id: recentItem.id,
        name: recentItem.name,
        status: recentItem.status,
      },
      "recent"
    );

  return {
    profileSlug: input.profileSlug,
    label: input.words?.label ?? resolveObjectNoun(input.profileSlug),
    plural: input.words?.plural ?? resolveObjectNounPlural(input.profileSlug),
    live,
    total,
    doneWindowed,
    windowDays: HOME_WINDOW_DAYS,
    columns,
    needsYou: input.needsYou,
    needsYouTruncated: input.needsYouTruncated,
    beingWorked,
    headline,
  };
}

// ─── lifecycle.home ──────────────────────────────────────────────────────────

/** Produced-kind reads in flight at once — a pod with 17 spaces stays polite. */
export const HOME_KIND_CONCURRENCY = 6;

/** `fn` over `items`, at most `limit` at once, results in input order. */
/** The person's own Home last-seen stamp (the `user` access rule floors it). */
async function readHomeLastSeen(ctx: HomesCtx): Promise<string | null> {
  const row = await scopedDb(AccessContext.from(ctx)).findFirst<
    typeof userPreferences.$inferSelect
  >(userPreferences, {});
  return row?.homeLastSeenAt ? row.homeLastSeenAt.toISOString() : null;
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const n = next++;
      out[n] = await fn(items[n]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
  return out;
}

export async function readHome(
  ctx: HomesCtx,
  input: { projectId?: string },
  readNeedsYou: NeedsYouByScopeRead
): Promise<HomeRead> {
  const grant = homesGrantOf();
  // Inside a project the home is the project's own spaces (its parts + its
  // home), not every space narrowed to the project's counts.
  const [allSpaces, inProject] = await Promise.all([
    listHomeSpaces(ctx.userId),
    input.projectId ? projectSpaceIds(ctx, input.projectId) : null,
  ]);
  const spaces = inProject
    ? allSpaces.filter((s) => inProject.has(s.id))
    : allSpaces;
  const stored = new Map(spaces.map((s) => [s.id, storedIntentOf(s.settings)]));
  const [inferred, playbookKinds] = await Promise.all([
    inferProduces(
      ctx.userId,
      spaces.filter((s) => !stored.get(s.id)).map((s) => s.id)
    ),
    playbookOutputKindsBySpace(
      ctx,
      spaces.map((s) => s.id)
    ),
  ]);
  const intents = spaces.map((s) => {
    const own = stored.get(s.id);
    // What the space DECLARES it makes (D4): its stored intent, then its own
    // playbooks' output kinds. The made read keeps the kinds with no
    // lifecycle; one with a lifecycle stays a pipeline (or nothing) as before.
    const declared = [
      ...new Set([
        ...(own?.produces ?? []),
        ...(playbookKinds.get(s.id) ?? []),
      ]),
    ].filter(isMadeRecordKind);
    const makes = grant
      ? declared.filter((slug) => grant.readsKindIn(s.id, slug, "kind"))
      : declared;
    const intent = own
      ? {
          space: s,
          label: own.label,
          source: "template" as const,
          produces: own.produces,
          helpers: own.helpers,
          makes,
        }
      : {
          space: s,
          label: s.name,
          source: "inferred" as const,
          produces: inferred.get(s.id) ?? [],
          helpers: [] as string[],
          makes,
        };
    // A key bounded by a grant: only the slugs it may read here, as a kind or
    // a role (the exact one is checked once the lens says which it is).
    return grant
      ? {
          ...intent,
          produces: intent.produces.filter(
            (slug) =>
              grant.readsKindIn(s.id, slug, "kind") ||
              grant.readsKindIn(s.id, slug, "role")
          ),
        }
      : intent;
  });

  const settle = async <T>(what: string, read: () => Promise<T>) => {
    try {
      return await read();
    } catch (err) {
      logger.warn({ err, what }, "home sub-read failed — reported as null");
      return null;
    }
  };

  const openWorkAndAsks = async () => {
    const work = await loadOpenWork(readerOf(ctx), null);
    const asks = await settle("asks you", () =>
      asksYouSessionIds(
        ctx.userId,
        [...work.values()].flatMap((rows) => rows.map((w) => w.sessionId))
      )
    );
    return { work, asks };
  };
  // What a key bounded by a grant does not read (`homesGrantOf`): left
  // unread, and named in `withheld` — never a null that reads as a failure.
  const withheld: HomeWithheld[] = grant
    ? [
        "otherSpaces",
        ...(grant.needsYou ? [] : (["needsYou"] as const)),
        ...(grant.sessions ? [] : (["beingWorked"] as const)),
        "homeLastSeenAt",
      ]
    : [];
  const [words, open, needs, lastSeen, madeRead] = await Promise.all([
    profileWords([
      ...new Set(intents.flatMap((i) => [...i.produces, ...i.makes])),
    ]),
    withheld.includes("beingWorked")
      ? null
      : settle("open work", openWorkAndAsks),
    // ONE attention read for every scope on the page (null per failed scope).
    withheld.includes("needsYou")
      ? null
      : settle("needs-you", () =>
          readNeedsYou({
            ...(input.projectId ? { projectId: input.projectId } : {}),
            spaces: intents.map((i) => ({
              workspaceId: i.space.id,
              profileSlugs: i.produces,
            })),
          })
        ),
    // Not settled: a failed read must not read as "never seen" (the brief
    // would count today as if this were a first visit).
    withheld.includes("homeLastSeenAt") ? null : readHomeLastSeen(ctx),
    // ONE grouped read for every (space, made kind) on the page. Not settled,
    // like the pipeline counts: a failed count must not read as "none made".
    countMadeBySpaceAndKind({
      slugs: [...new Set(intents.flatMap((i) => i.makes))],
      workspaceIds: intents
        .filter((i) => i.makes.length > 0)
        .map((i) => i.space.id),
      userId: ctx.userId,
      projectId: input.projectId,
      since: new Date(Date.now() - MADE_WINDOW_DAYS * 86_400_000),
    }),
  ]);
  const total = needs?.total ?? null;
  const truncated = needs?.truncated ?? null;
  const bySpace = spaces.map((s) => ({
    workspaceId: s.id,
    count: needs?.bySpace.get(s.id) ?? null,
    truncated: needs?.bySpaceTruncated.get(s.id) ?? null,
  }));
  const byKind = intents.map(
    (i) => needs?.byKind.get(i.space.id) ?? new Map<string, number | null>()
  );

  // Every (space, produced kind) is ~3 queries (Q-S4 ratchet in
  // lifecycle.homes.pglite): bounded in flight, the slug rows read once.
  const memo = newBoardLensMemo();
  const pairs = intents.flatMap((i, idx) =>
    i.produces.map((profileSlug) => ({ i, idx, profileSlug }))
  );
  const read = await mapLimit(pairs, HOME_KIND_CONCURRENCY, (pair) =>
    readProducedKind(ctx, {
      workspaceId: pair.i.space.id,
      profileSlug: pair.profileSlug,
      projectId: input.projectId,
      words: words.get(pair.profileSlug),
      openWork: open?.work ?? null,
      asksYou: open?.asks ?? null,
      needsYou: byKind[pair.idx]!.get(pair.profileSlug) ?? null,
      needsYouTruncated:
        needs?.byKindTruncated.get(pair.i.space.id)?.get(pair.profileSlug) ??
        null,
      memo,
      grant,
    })
  );
  const listed = intents.map((i, idx): SpaceIntent => {
    const produced = read
      .filter((p, n): p is ProducedKind => p !== null && pairs[n]!.idx === idx)
      // What the template says each kind is to the space.
      .map((p) => ({
        ...p,
        ...(i.helpers.includes(p.profileSlug) ? { as: "helper" as const } : {}),
      }));
    const piped = new Set(produced.map((p) => p.profileSlug));
    const made = i.makes
      .filter((slug) => madeRead.kinds.has(slug) && !piped.has(slug))
      .map((slug): MadeKind => {
        // No entry = the read ran and found none made here in the window.
        const m = madeRead.made.get(`${i.space.id}|${slug}`);
        const w = words.get(slug);
        return {
          profileSlug: slug,
          label: w?.label ?? resolveObjectNoun(slug),
          plural: w?.plural ?? resolveObjectNounPlural(slug),
          count: m?.count ?? 0,
          windowDays: MADE_WINDOW_DAYS,
          latestAt: m?.latestAt ?? null,
          ...(i.helpers.includes(slug) ? { as: "helper" as const } : {}),
        };
      });
    return {
      workspaceId: i.space.id,
      name: i.space.name,
      label: i.label,
      source: i.source,
      kind: produced.length > 0 ? "producing" : "library",
      produces: produced,
      ...(made.length > 0 ? { made } : {}),
    };
  });

  // A key bounded by a grant sees only the spaces where it reads a produced
  // or made kind: a space it reads nothing of is not listed (`otherSpaces`).
  const out = grant
    ? listed.filter((s) => s.produces.length > 0 || s.made !== undefined)
    : listed;
  const shown = new Set(out.map((s) => s.workspaceId));

  const liveOf = (s: SpaceIntent) => s.produces.reduce((n, p) => n + p.live, 0);
  out.sort(
    (a, b) =>
      Number(b.kind === "producing") - Number(a.kind === "producing") ||
      liveOf(b) - liveOf(a) ||
      a.name.localeCompare(b.name)
  );
  return {
    spaces: out,
    ...(withheld.length > 0 ? { withheld } : {}),
    homeLastSeenAt: lastSeen,
    needsYou: {
      total,
      truncated,
      bySpace: grant
        ? bySpace.filter((b) => shown.has(b.workspaceId))
        : bySpace,
      podLevel: needs?.podLevel ?? null,
      podLevelTruncated: needs?.podLevelTruncated ?? null,
    },
  };
}

// ─── lifecycle.moving ────────────────────────────────────────────────────────

/**
 * A moving thing's IDENTITY: which produced pipeline it sits in. A kind's is
 * the entity's own (`entities.profile_id` / `status` / `workspace_id`); a
 * ROLE's is its facet's (`entity_facets.profile_id` / `status` /
 * `status_category` / `workspace_id`) — a lead is a person whose LEAD stage
 * lives on the facet, in the Sales space, not on the person (homes review M1).
 *
 * The rule: the entity's own kind when ITS space produces it; else a role
 * facet (visible to the caller: `roleVisibilityConditions`) in a space that
 * produces that role — a facet's own space, or, for a pod-wide facet (a
 * shared role is stored with no space), each space whose stored intent
 * produces the role — the one in the narrowed space when the read is
 * narrowed, else the most recently moved facet; else the entity's own kind
 * (an unproduced thing still moves, named by what it is). "Produces" is THE
 * home's rule: the space's stored intent lists the slug, or — a space with no
 * stored intent — the slug declares a lifecycle (the inference counts this
 * very thing, so it is produced there).
 */
interface MovingIdentity {
  profileSlug: string | null;
  workspaceId: string | null;
  status: string | null;
  category: string | null;
}

async function resolveMovingIdentities(
  userId: string,
  things: ReadonlyArray<{
    id: string;
    type: string | null;
    profileId: string | null;
    workspaceId: string | null;
    status: string | null;
    category: string | null;
  }>,
  narrowTo: string | undefined,
  /** The listing's project lens — keeps the listing rule's demo toggle. */
  projectId?: string
): Promise<Map<string, MovingIdentity>> {
  const [spaces, declared, roleConds] = await Promise.all([
    listHomeSpaces(userId),
    declaredLifecycleProfileIds(),
    roleVisibilityConditions({
      userId,
      lensWorkspaceId: undefined,
      ...(projectId ? { projectId } : {}),
    }),
  ]);
  const declaredIds = new Set(declared);
  const facetGrant = grantReadPredicate(entityFacets);
  const intentOf = new Map(
    spaces.map((s) => [s.id, storedIntentOf(s.settings)])
  );
  const produces = (
    workspaceId: string | null,
    slug: string,
    profileId: string
  ): boolean => {
    if (!workspaceId || !intentOf.has(workspaceId)) return false;
    const stored = intentOf.get(workspaceId);
    return stored ? stored.produces.includes(slug) : declaredIds.has(profileId);
  };

  // The spaces whose STORED intent produces a slug, by name (stable order).
  const storedProducers = new Map<string, string[]>();
  for (const sp of [...spaces].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const slug of intentOf.get(sp.id)?.produces ?? []) {
      storedProducers.set(slug, [...(storedProducers.get(slug) ?? []), sp.id]);
    }
  }

  const profileIds = [
    ...new Set(things.map((t) => t.profileId).filter((x): x is string => !!x)),
  ];
  const [kindSlugRows, facetRows] = await Promise.all([
    profileIds.length
      ? db
          .select({ id: profiles.id, slug: profiles.slug })
          .from(profiles)
          .where(inArray(profiles.id, profileIds))
      : Promise.resolve([] as Array<{ id: string; slug: string }>),
    db
      .select({
        entityId: entityFacets.entityId,
        profileId: entityFacets.profileId,
        slug: profiles.slug,
        workspaceId: entityFacets.workspaceId,
        status: entityFacets.status,
        category: entityFacets.statusCategory,
        updatedAt: entityFacets.updatedAt,
      })
      .from(entityFacets)
      .innerJoin(entities, eq(entities.id, entityFacets.entityId))
      .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
      .where(
        and(
          inArray(
            entityFacets.entityId,
            things.map((t) => t.id)
          ),
          eq(profiles.profileKind, "role"),
          isNull(entityFacets.deletedAt),
          ...roleConds,
          // The key's grant on the facet itself (`facet.read`, in its space):
          // a role stage it does not read never names the thing.
          ...(facetGrant ? [facetGrant] : [])
        )
      ),
  ]);
  const slugOf = new Map(kindSlugRows.map((r) => [r.id, r.slug]));
  const facetsOf = new Map<string, typeof facetRows>();
  for (const f of facetRows) {
    const list = facetsOf.get(f.entityId) ?? [];
    list.push(f);
    facetsOf.set(f.entityId, list);
  }

  const out = new Map<string, MovingIdentity>();
  for (const t of things) {
    const kindSlug = (t.profileId && slugOf.get(t.profileId)) || t.type || null;
    const own: MovingIdentity = {
      profileSlug: kindSlug,
      workspaceId: t.workspaceId ?? null,
      status: t.status ?? null,
      category: t.category ?? null,
    };
    const candidates: MovingIdentity[] = [];
    if (
      kindSlug &&
      t.profileId &&
      produces(t.workspaceId, kindSlug, t.profileId)
    )
      candidates.push(own);
    for (const f of (facetsOf.get(t.id) ?? []).sort(
      (a, b) =>
        new Date(b.updatedAt ?? 0).getTime() -
        new Date(a.updatedAt ?? 0).getTime()
    )) {
      if (!f.profileId) continue;
      // A pod-wide facet (a shared role is stored with no space) sits in
      // every space whose intent produces that role — the lens the board of
      // each of those spaces reads it under (`facetVisibilityConditions`).
      const homes = f.workspaceId
        ? [f.workspaceId]
        : (storedProducers.get(f.slug) ?? []);
      for (const ws of homes) {
        if (!produces(ws, f.slug, f.profileId)) continue;
        candidates.push({
          profileSlug: f.slug,
          workspaceId: ws,
          status: f.status ?? null,
          category: f.category ?? null,
        });
      }
    }
    // Narrowed: the identity IN that space when it has one; else its first
    // (so a thing produced elsewhere falls OUT of the narrowed list).
    out.set(
      t.id,
      (narrowTo && candidates.find((c) => c.workspaceId === narrowTo)) ||
        candidates[0] ||
        own
    );
  }
  return out;
}

/**
 * The things with open work on them, most urgent first: one whose work asks
 * you, then one being worked right now, then the longest-running. Each names
 * its produced identity (`resolveMovingIdentities`: a role's facet status and
 * space, never the person's). Narrowed to that identity's space
 * (`workspaceId`) and/or the project. Beside them, `unattached`: the open
 * work sessions on no thing (`loadUnattachedWork`, narrowed by the session's
 * own space / project), and `leftBehind`: the things whose work ended while
 * they stayed open or active (`readLeftBehind`; null when that read failed).
 * A failed read of the moving things THROWS — "nothing is moving" is a claim
 * this read must have earned.
 */
export async function readMoving(
  ctx: HomesCtx,
  input: { projectId?: string; workspaceId?: string; limit: number }
): Promise<MovingRead> {
  // Moving is sessions on things: a key bounded by a grant that reads no
  // session would read "nothing is moving", which this read must earn.
  const grant = homesGrantOf();
  if (grant && !grant.sessions)
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        'This key\'s grant does not allow "session.read": Moving now lists the sessions on things.',
    });
  const [work, loose, leftBehind] = await Promise.all([
    loadOpenWork(readerOf(ctx), null),
    loadUnattachedWork(readerOf(ctx), {
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      limit: Math.min(input.limit, UNATTACHED_CAP),
    }),
    readLeftBehind(readerOf(ctx), {
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      limit: Math.min(input.limit, LEFT_BEHIND_CAP),
    }).catch((err: unknown) => {
      logger.warn({ err }, "moving: left-behind NOT read — reported null");
      return null;
    }),
  ]);
  const ids = [...work.keys()];

  const things =
    ids.length === 0
      ? []
      : await db
          .select({
            id: entities.id,
            title: entities.title,
            type: entities.type,
            profileId: entities.profileId,
            workspaceId: entities.workspaceId,
            status: entities.status,
            category: entities.statusCategory,
          })
          .from(entities)
          .where(
            and(
              inArray(entities.id, ids),
              isNull(entities.deletedAt),
              ...kindVisibilityConditions({
                userId: ctx.userId,
                lensWorkspaceId: undefined,
                explicitWorkspace: false,
                // The project lens also switches the listing rule's demo half
                // off (the lens is the demo toggle).
                ...(input.projectId ? { projectId: input.projectId } : {}),
                podScopeKind: false,
              }),
              ...(input.projectId
                ? [projectLensWhere(entities.id, input.projectId) as SQL]
                : [])
            )
          );
  if (things.length === 0 && loose.length === 0)
    return { items: [], unattached: [], leftBehind };

  const onThings = things.flatMap((t) => work.get(t.id) ?? []);
  const [identities, names, asksYou, waitKinds] = await Promise.all([
    resolveMovingIdentities(
      ctx.userId,
      things,
      input.workspaceId,
      input.projectId
    ),
    resolveActorNames(
      [...onThings, ...loose].flatMap((w) => w.agentIds.slice(0, 1))
    ),
    // THE needs-you owed predicate (owner floor, drafts out), never a slot scan.
    asksYouSessionIds(
      ctx.userId,
      [...onThings, ...loose].map((w) => w.sessionId)
    ),
    movingWaitKinds(
      ctx.userId,
      [...onThings, ...loose].map((w) => w.sessionId)
    ),
  ]);
  const lineOf = (
    w: Omit<OpenWorkRow, "thingId">
  ): Omit<UnattachedLine, "workspaceId"> => {
    const actor = w.agentIds[0] ? names.get(w.agentIds[0]) : undefined;
    return {
      sessionId: w.sessionId,
      label: resolveSessionTitle({ title: w.title, goal: w.goal }),
      ...(actor ? { actor } : {}),
      live: w.live,
      asksYou: asksYou.has(w.sessionId),
      since: w.startedAt.toISOString(),
      ...(waitKinds.get(w.sessionId)
        ? { waitKind: waitKinds.get(w.sessionId)! }
        : {}),
    };
  };
  const inScope = things.filter(
    (t) =>
      !input.workspaceId ||
      identities.get(t.id)?.workspaceId === input.workspaceId
  );

  const items: Array<MovingItem & { rank: [number, number, number] }> =
    inScope.map((t) => {
      const rows = work.get(t.id) ?? [];
      const lines: MovingWorkLine[] = rows.map((w) => ({
        kind: workKindOf(w),
        ...lineOf(w),
      }));
      lines.sort(
        (a, b) =>
          Number(b.asksYou) - Number(a.asksYou) ||
          Number(b.live) - Number(a.live) ||
          a.since.localeCompare(b.since)
      );
      const earliest = lines.reduce(
        (m, l) => Math.min(m, Date.parse(l.since)),
        Number.POSITIVE_INFINITY
      );
      const id = identities.get(t.id)!;
      return {
        entityId: t.id,
        title: t.title ?? null,
        profileSlug: id.profileSlug,
        workspaceId: id.workspaceId,
        status: id.status,
        category: id.category,
        work: lines,
        rank: [
          Number(lines.some((l) => l.asksYou)),
          Number(lines.some((l) => l.live)),
          earliest,
        ],
      };
    });
  items.sort(
    (a, b) =>
      b.rank[0] - a.rank[0] || b.rank[1] - a.rank[1] || a.rank[2] - b.rank[2]
  );
  return {
    items: items.slice(0, input.limit).map(({ rank: _rank, ...item }) => item),
    // Asks you first, then live, then the most recently moved (the read order).
    unattached: loose
      .map((w): UnattachedLine => ({
        ...lineOf(w),
        workspaceId: w.workspaceId,
      }))
      .map((line, i) => ({ line, i }))
      .sort(
        (a, b) =>
          Number(b.line.asksYou) - Number(a.line.asksYou) ||
          Number(b.line.live) - Number(a.line.live) ||
          a.i - b.i
      )
      .map(({ line }) => line),
    leftBehind,
  };
}
