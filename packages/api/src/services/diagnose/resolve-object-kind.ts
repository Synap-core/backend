/**
 * `resolveObjectKind` — ordered polymorphic id → kind probe.
 *
 * A bare `diagnose({ id })` hands over a UUID with no hint of what it is. UUIDs
 * are shape-identical across tables, so we cannot parse the kind — we PROBE, in
 * a fixed order, USER-floored, short-circuiting on the first hit. Cost is a
 * handful of indexed point-lookups.
 *
 * There is no existing single polymorphic id-resolver to reuse — the runs
 * substrate's per-flow scans require you to already know the flow (confirmed by
 * the design audit; re-grepped). This is the net-new piece.
 *
 * ── ONE PROBER, TWO CONSUMERS ────────────────────────────────────────────────
 * `GET /resolve/:id` (the `synap open <bare-id>` door) used to carry a SECOND,
 * unguarded probe list of its own — four kinds against this one's seven — so a
 * bare id could open 4 of the ~21 kinds the browser routes. That list is gone;
 * the endpoint calls this function. The two lists diverged in VOCABULARY as well
 * as coverage (`view`/`document` existed only there), so what merged is the
 * MECHANISM — which table owns this id, under the caller's floor — and the
 * union of the kinds. The LABEL stays per-consumer: diagnose keeps its
 * explanatory kinds (`automation_run`, `playbook_run`, `capability` covering
 * three tables), and `/resolve/:id` projects them onto the browser's route table
 * via `routers/hub-protocol/rest/resolve-browser-route.ts`.
 */

import {
  db,
  and,
  or,
  eq,
  isNull,
  drizzleSql,
  proposals,
  focusSessions,
  capabilities,
  automationRuns,
  playbookRuns,
  users,
  entities,
  views,
  documents,
  skills,
  tools,
  events,
  workspaces,
  projects,
  projectTracks,
  channels,
  playbooks,
  automations,
} from "@synap/database";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import { accessScopeWhere } from "../../utils/project-scope.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import { projectVisibleWhere } from "../../access/project-visibility.js";
import { grantReadPredicate } from "../../access/grant-read.js";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";
import {
  userVisibleWhere,
  ownerPrivateVisibleWhere,
} from "../../utils/user-visible-where.js";
import { visibleWorkspaceWhere } from "./workspace.js";
import { authoredByUser } from "../agent-identity-service.js";
import { agentReadableBy } from "./agent-scorecard.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { EXTERNAL_DISPATCH_SOURCE } from "../../connectors/external-dispatch-constants.js";
import { AI_DECISION } from "../../lib/ai-events.js";
import type { ObjectKind } from "./types.js";
import { rowsOf } from "../../utils/execute-rows.js";
import type { PgColumn } from "drizzle-orm/pg-core";
import { isUuid } from "@synap-core/types/property-render";

/** `events.data.kind` for a capability run's ai_decision event (see runs/index.ts). */
const CAPABILITY_RUN_EVENT_KIND = "capability_run";

export interface ResolvedObject {
  kind: ObjectKind;
  id: string;
  /**
   * Display metadata read off the SAME row the matching probe already had to
   * touch — never a second query. `/resolve/:id` needs a title to print; making
   * that a follow-up lookup per kind would rebuild, in the consumer, exactly the
   * per-table list this prober exists to own. Absent (undefined) for the
   * correlationId fallbacks, which match no display row.
   */
  displayName?: string | null;
  workspaceId?: string | null;
  /**
   * When the matched row last changed, where its table records it (runs and
   * agents do not; the correlationId fallbacks match no row).
   */
  updatedAt?: Date | null;
  /** `entities.type` — the profile slug. Only the `entity` probe sets it. */
  profileSlug?: string | null;
  /**
   * WHICH table under the `capability` umbrella matched. `capability` is one
   * diagnose kind covering three tables (a registered verb, a bare skill, a bare
   * tool), because diagnose explains all three the same way. A consumer that
   * ROUTES cannot collapse them — the browser has a separate door per table — so
   * the distinction is carried here instead of being re-derived by re-probing.
   */
  subKind?: "capability" | "skill" | "tool";
}

/**
 * The probe order. Most-specific governance objects first (a proposal id is the
 * commonest thing an agent will hand over), then sessions, capabilities, runs,
 * agent-users, and finally the broad `entities` catch. Documented as data so the
 * ordering is testable and reviewable.
 */
export const PROBE_ORDER: ObjectKind[] = [
  "proposal",
  "session",
  "capability",
  "automation_run",
  "playbook_run",
  // The DEFINITIONS behind those runs — an automation and a playbook template.
  // Their tables are disjoint from every other probed table, so the slot only
  // matters for cost: beside their runs, below the commoner governance probes,
  // above the broad `entity` catch like every specific probe.
  "automation",
  "playbook",
  "agent",
  // A WORKSPACE id. Sits above the broad `entity` catch for the same reason
  // every specific probe does; its own table is disjoint from all the others,
  // so its position relative to `view`/`document` is only ever cosmetic.
  "workspace",
  // A PROJECT id. MUST be probed BEFORE `entity` — load-bearing, not cosmetic:
  // migration 0151 copied projects into the first-class `projects` table while
  // PRESERVING their ids, and left the pre-0151 `entities` row live under the
  // same id. An entity-first probe resolves a project id to that stale copy,
  // which opens a profile-entity page that can never load the project (the
  // same precedence the public `/open/:id` bounce has always encoded).
  "project",
  // A GOAL id (`project_tracks`). Disjoint table; beside its project, above
  // the broad `entity` catch like every specific probe.
  "track",
  // A CHANNEL id (rooms, threads, feeds). Disjoint table; sits with the other
  // specific probes above the broad `entity` catch.
  "channel",
  // `view` and `document` sit ABOVE the broad `entity` catch and BELOW every
  // specific governance/capability probe — the same slot they held in the
  // `/resolve/:id` list this prober absorbed (which probed entities → views →
  // documents). Ids are UUIDs from disjoint tables, so relative order between
  // these three only ever matters on a collision; keeping the specific probes
  // first preserves the precedence both lists already had.
  "view",
  "document",
  "entity",
];

/**
 * The id column(s) each probe matches on: a probe can only hit when a row of
 * its table carries the id (every probe ANDs `eq(<table>.id, id)` onto its
 * floor). `candidateKinds` asks all of them in ONE statement of primary-key
 * lookups, so only the kinds that hold the id run their floored probe.
 */
export const PROBE_ID_COLUMNS: Partial<
  Record<ObjectKind, readonly PgColumn[]>
> = {
  proposal: [proposals.id],
  session: [focusSessions.id],
  capability: [capabilities.id, skills.id, tools.id],
  automation_run: [automationRuns.id],
  playbook_run: [playbookRuns.id],
  automation: [automations.id],
  playbook: [playbooks.id],
  agent: [users.id],
  workspace: [workspaces.id],
  project: [projects.id],
  track: [projectTracks.id],
  channel: [channels.id],
  view: [views.id],
  document: [documents.id],
  entity: [entities.id],
};

/**
 * The kinds whose table holds `id` at all, before any floor: one statement of
 * primary-key lookups (each compared in the key's own type, so every lookup
 * is an index probe). Why: the probes used to run one after another, so an id
 * late in `PROBE_ORDER` (a view, a document, an entity: every pod admin
 * `/open` page) paid up to fifteen floored round trips before its own (live,
 * 11 Dec 2026: `diagnose.resolveOpen` 6.8 s cold, 0.2-0.6 s warm, the first
 * hop of every `/open` page). A failed read THROWS, like every probe.
 */
export async function candidateKinds(id: string): Promise<Set<ObjectKind>> {
  const entries = Object.entries(PROBE_ID_COLUMNS) as Array<
    [ObjectKind, readonly PgColumn[]]
  >;
  const holds = (column: PgColumn) =>
    drizzleSql`EXISTS (SELECT 1 FROM ${column.table} WHERE ${column} = ${
      column.getSQLType() === "uuid"
        ? drizzleSql`${id}::uuid`
        : drizzleSql`${id}`
    })`;
  const columns = entries.map(
    ([kind, cols]) =>
      drizzleSql`(${drizzleSql.join(cols.map(holds), drizzleSql` OR `)}) AS ${drizzleSql.identifier(kind)}`
  );
  const res = await db.execute(
    drizzleSql`SELECT ${drizzleSql.join(columns, drizzleSql`, `)}`
  );
  const row = rowsOf<Record<string, unknown>>(res)[0] ?? {};
  return new Set(
    entries.filter(([kind]) => row[kind] === true).map(([kind]) => kind)
  );
}

/** True for a complete UUID — the only shape any probed column can hold. */
export function isFullUuid(id: string): boolean {
  return isUuid(id);
}

/** What a probe returns on a hit: the display metadata off the matched row.
 *  `null` = miss. `{}` is a legitimate hit for a table with nothing to show. */
type ProbeHit = Omit<ResolvedObject, "kind" | "id">;

/**
 * Probe `id` against each candidate table in order, USER-floored per table, and
 * return the first kind that matches — or null if the id resolves to nothing the
 * caller can see.
 */
export async function resolveObjectKind(
  id: string,
  userId: string,
  /** A person in their own session (`isSignedInPerson`); keys are not. */
  viewer: { signedInPerson?: boolean } = {}
): Promise<ResolvedObject | null> {
  // Every column probed below — row ids AND both correlationId fallbacks — is a
  // Postgres `uuid`. A fragment ("4d3e8f37") reached them as 22P02 and surfaced
  // on `synap_diagnose` as a pod "storage layer" fault (live, 2026-09-14). It
  // can match nothing, so it resolves to nothing, before any query.
  if (!isFullUuid(id)) return null;
  // Each probe is its own tiny query — kept explicit (not a table-map loop) so
  // each table's OWN user-floor predicate is visible and correct. A probe
  // returns the display metadata off the row it matched (or `{}` when the table
  // has none), never a bare boolean: the row was already fetched, and a consumer
  // that needs a title must not have to re-derive "which table was that?".
  const probes: Array<{
    kind: ObjectKind;
    run: () => Promise<ProbeHit | null>;
  }> = [
    {
      kind: "proposal",
      run: async () => {
        const [r] = await db
          .select({
            targetType: proposals.targetType,
            targetId: proposals.targetId,
            workspaceId: proposals.workspaceId,
            updatedAt: proposals.updatedAt,
          })
          .from(proposals)
          .where(
            and(
              eq(proposals.id, id),
              // LENS **or** OWNERSHIP. The bare lens here was a live
              // contradiction: whole-pod health reports "N more of yours sit
              // outside your workspace lens — list proposals to see them", and
              // then this probe answered "no diagnosable object found" for
              // exactly those rows. `authoredByUser` carries no membership
              // term, so this admits nothing beyond the caller's own rows.
              or(
                userVisibleWhere(proposals.workspaceId, userId),
                authoredByUser(userId)
              )
            )
          )
          .limit(1);
        if (!r) return null;
        // Same label `/resolve/:id` printed before it stopped probing itself.
        const target =
          typeof r.targetId === "string" ? r.targetId.slice(0, 8) : "";
        return {
          displayName: `Proposal (${r.targetType}:${target}…)`,
          workspaceId: r.workspaceId ?? null,
          updatedAt: r.updatedAt ?? null,
        };
      },
    },
    {
      kind: "session",
      run: async () => {
        const [r] = await db
          .select({
            title: focusSessions.title,
            goal: focusSessions.goal,
            workspaceId: focusSessions.workspaceId,
            updatedAt: focusSessions.updatedAt,
          })
          .from(focusSessions)
          .where(
            and(
              eq(focusSessions.id, id),
              // The ONE session read rule: a session's title is
              // content. Callers are agent doors (Hub resolve, diagnose), so
              // no roster branch — owner-only; anything else is "unknown".
              sessionReadableWhere({ userId })
            )
          )
          .limit(1);
        if (!r) return null;
        return {
          displayName: resolveSessionTitle(r) || null,
          workspaceId: r.workspaceId ?? null,
          updatedAt: r.updatedAt ?? null,
        };
      },
    },
    {
      kind: "capability",
      run: async () => {
        const [capabilityRow] = await db
          .select({
            name: capabilities.name,
            workspaceId: capabilities.workspaceId,
            updatedAt: capabilities.updatedAt,
          })
          .from(capabilities)
          .where(
            and(
              eq(capabilities.id, id),
              userVisibleWhere(capabilities.workspaceId, userId)
            )
          )
          .limit(1);
        if (capabilityRow)
          return {
            subKind: "capability" as const,
            displayName: capabilityRow.name ?? null,
            workspaceId: capabilityRow.workspaceId ?? null,
            updatedAt: capabilityRow.updatedAt ?? null,
          };

        // A `capability.run`/`capability/run` proposal's skillId is a `skills`
        // (or `tools`) row, not necessarily a registered `capabilities` verb —
        // without this, `diagnose(<skillId>)` fell through to "no diagnosable
        // object" for those. Probed under the SAME "capability" kind (diagnose
        // explains all three identically); `subKind` records WHICH table
        // matched, because a consumer that ROUTES needs the distinction.
        const [skillRow] = await db
          .select({
            name: skills.name,
            workspaceId: skills.workspaceId,
            updatedAt: skills.updatedAt,
          })
          .from(skills)
          .where(
            and(
              eq(skills.id, id),
              visibleSkillsWhere(userId, undefined, { allSpaces: true })
            )
          )
          .limit(1);
        if (skillRow)
          return {
            subKind: "skill" as const,
            displayName: skillRow.name ?? null,
            workspaceId: skillRow.workspaceId ?? null,
            updatedAt: skillRow.updatedAt ?? null,
          };

        const [toolRow] = await db
          .select({
            name: tools.name,
            workspaceId: tools.workspaceId,
            updatedAt: tools.updatedAt,
          })
          .from(tools)
          .where(
            and(eq(tools.id, id), userVisibleWhere(tools.workspaceId, userId))
          )
          .limit(1);
        if (!toolRow) return null;
        return {
          subKind: "tool" as const,
          displayName: toolRow.name ?? null,
          workspaceId: toolRow.workspaceId ?? null,
          updatedAt: toolRow.updatedAt ?? null,
        };
      },
    },
    {
      kind: "automation_run",
      run: async () => {
        const [r] = await db
          .select({ workspaceId: automationRuns.workspaceId })
          .from(automationRuns)
          .where(
            and(
              eq(automationRuns.id, id),
              userVisibleWhere(automationRuns.workspaceId, userId)
            )
          )
          .limit(1);
        return r ? { workspaceId: r.workspaceId ?? null } : null;
      },
    },
    {
      kind: "playbook_run",
      run: async () => {
        const [r] = await db
          .select({ workspaceId: playbookRuns.workspaceId })
          .from(playbookRuns)
          .where(
            and(
              eq(playbookRuns.id, id),
              userVisibleWhere(playbookRuns.workspaceId, userId)
            )
          )
          .limit(1);
        return r ? { workspaceId: r.workspaceId ?? null } : null;
      },
    },
    {
      kind: "agent",
      run: async () => {
        // The agent read floor (`agentReadableBy`): its owner or a pod admin
        // — the same floor the scorecard this kind opens on applies, so a
        // link never resolves to a page that then reads empty.
        const [r] = await db
          .select({ name: users.name, createdByUserId: users.createdByUserId })
          .from(users)
          .where(and(eq(users.id, id), eq(users.userType, "agent")))
          .limit(1);
        if (
          !r ||
          !(await agentReadableBy(r, userId, {
            signedInPerson: viewer.signedInPerson === true,
          }))
        ) {
          return null;
        }
        return { displayName: r.name ?? null };
      },
    },
    {
      kind: "workspace",
      run: async () => {
        const [r] = await db
          .select({ name: workspaces.name, updatedAt: workspaces.updatedAt })
          .from(workspaces)
          // The canonical three-branch workspace floor (member ∪ owner ∪
          // pod-visible) applied to the workspace's OWN id column — the same
          // predicate every workspace-scoped read is floored with, so the
          // prober can never admit a workspace a listing would hide.
          .where(
            // The ONE workspace floor, shared with `diagnose/workspace.ts` so the
            // prober and the probe can never disagree about which workspaces the
            // caller may see. It was written for this and left unused — the
            // predicate was duplicated here byte-for-byte instead.
            visibleWorkspaceWhere(id, userId)
          )
          .limit(1);
        return r
          ? {
              displayName: r.name ?? null,
              workspaceId: id,
              updatedAt: r.updatedAt ?? null,
            }
          : null;
      },
    },
    {
      kind: "automation",
      run: async () => {
        const [r] = await db
          .select({
            name: automations.name,
            workspaceId: automations.workspaceId,
            updatedAt: automations.updatedAt,
          })
          .from(automations)
          // The registered `automations` VisibilityRule (access/registry.ts):
          // `workspace` with NULL = pod-wide config — exactly
          // `userVisibleWhere` with no lens, the floor the sibling
          // `automation_run` probe uses.
          // `userVisibleWhere` carries no key grant: AND it here, as
          // `scopedDb` would (the `automation` subject).
          .where(
            and(
              eq(automations.id, id),
              userVisibleWhere(automations.workspaceId, userId),
              grantReadPredicate(automations)
            )
          )
          .limit(1);
        return r
          ? {
              displayName: r.name ?? null,
              workspaceId: r.workspaceId ?? null,
              updatedAt: r.updatedAt ?? null,
            }
          : null;
      },
    },
    {
      kind: "playbook",
      run: async () => {
        const [r] = await db
          .select({
            name: playbooks.name,
            workspaceId: playbooks.workspaceId,
            updatedAt: playbooks.updatedAt,
          })
          .from(playbooks)
          // The registered `playbooks` VisibilityRule: `workspace`, NULL =
          // pod-wide config — the same floor as `playbook_run` above.
          .where(
            and(
              eq(playbooks.id, id),
              scopedDb(AccessContext.from({ userId })).predicate(playbooks)
            )
          )
          .limit(1);
        return r
          ? {
              displayName: r.name ?? null,
              workspaceId: r.workspaceId ?? null,
              updatedAt: r.updatedAt ?? null,
            }
          : null;
      },
    },
    {
      kind: "project",
      run: async () => {
        const [r] = await db
          .select({
            name: projects.name,
            workspaceId: projects.workspaceId,
            updatedAt: projects.updatedAt,
          })
          .from(projects)
          // THE project predicate (access/project-visibility.ts) — the one the
          // registered `projects` VisibilityRule uses: workspace rows follow
          // membership, a pod-personal (NULL-workspace) project keeps an owner
          // floor, plus the project-member branch. No lens: this prober is
          // user-wide, like every other probe here.
          // `projectVisibleWhere` carries no key grant: AND it here.
          .where(
            and(
              eq(projects.id, id),
              projectVisibleWhere(AccessContext.operator({ userId })),
              grantReadPredicate(projects)
            )
          )
          .limit(1);
        return r
          ? {
              displayName: r.name ?? null,
              workspaceId: r.workspaceId ?? null,
              updatedAt: r.updatedAt ?? null,
            }
          : null;
      },
    },
    {
      kind: "track",
      run: async () => {
        const [r] = await db
          .select({
            name: projectTracks.name,
            workspaceId: projects.workspaceId,
            updatedAt: projectTracks.updatedAt,
          })
          .from(projectTracks)
          .innerJoin(projects, eq(projects.id, projectTracks.projectId))
          // A goal is exactly as visible as its project: the registered
          // `project_tracks` VisibilityRule (access/registry.ts) is this same
          // `projectVisibleWhere`, so the prober never names a goal
          // `tracks.get` would refuse.
          // ...and the calling key's grant on the goal and its project
          // (`projectVisibleWhere` carries none).
          .where(
            and(
              eq(projectTracks.id, id),
              projectVisibleWhere(AccessContext.operator({ userId })),
              grantReadPredicate(projectTracks),
              grantReadPredicate(projects)
            )
          )
          .limit(1);
        return r
          ? {
              displayName: r.name ?? null,
              workspaceId: r.workspaceId ?? null,
              updatedAt: r.updatedAt ?? null,
            }
          : null;
      },
    },
    {
      kind: "channel",
      run: async () => {
        const [r] = await db
          .select({
            title: channels.title,
            workspaceId: channels.workspaceId,
            updatedAt: channels.updatedAt,
          })
          .from(channels)
          // THE channel read floor (utils/channel-visibility.ts — own /
          // explicit member / shared-type in an accessible workspace, AND the
          // calling key's grant). NOT `userVisibleWhere`: a NULL-workspace
          // channel is PERSONAL, not pod-wide, and the flat workspace rule
          // would leak every user's personal channels.
          .where(and(eq(channels.id, id), channelVisibilityWhere(userId)))
          .limit(1);
        return r
          ? {
              displayName: r.title ?? null,
              workspaceId: r.workspaceId ?? null,
              updatedAt: r.updatedAt ?? null,
            }
          : null;
      },
    },
    {
      kind: "view",
      run: async () => {
        const [r] = await db
          .select({
            name: views.name,
            workspaceId: views.workspaceId,
            updatedAt: views.updatedAt,
          })
          .from(views)
          // Mirror the canonical views floor (viewVisibleWhere in views.ts):
          // pod-personal (owner) OR workspace-membership. Views carry no
          // facets. Copied VERBATIM from the `/resolve/:id` probe this
          // absorbed — the floor is unchanged, only its home moved.
          .where(
            and(
              eq(views.id, id),
              ownerPrivateVisibleWhere(views.workspaceId, views.userId, userId)
            )
          )
          .limit(1);
        return r
          ? {
              displayName: r.name ?? null,
              workspaceId: r.workspaceId ?? null,
              updatedAt: r.updatedAt ?? null,
            }
          : null;
      },
    },
    {
      kind: "document",
      run: async () => {
        const [r] = await db
          .select({
            title: documents.title,
            workspaceId: documents.workspaceId,
            updatedAt: documents.updatedAt,
          })
          .from(documents)
          // Canonical DATA-table floor (registry documents rule) — NO
          // facetLens (documents have no facets; their id doesn't map to
          // entity_facets), but the registry's `documentFollowsEntity`.
          .where(
            and(
              eq(documents.id, id),
              isNull(documents.deletedAt),
              accessScopeWhere({
                workspaceIdColumn: documents.workspaceId,
                entityIdColumn: documents.id,
                ownerColumn: documents.userId,
                userId,
                // A document follows its entity (pod-shared bodies), the same
                // predicate as the registered `documents` VisibilityRule.
                documentFollowsEntity: true,
              })
            )
          )
          .limit(1);
        return r
          ? {
              displayName: r.title ?? null,
              workspaceId: r.workspaceId ?? null,
              updatedAt: r.updatedAt ?? null,
            }
          : null;
      },
    },
    {
      kind: "entity",
      run: async () => {
        const [r] = await db
          .select({
            title: entities.title,
            type: entities.type,
            workspaceId: entities.workspaceId,
            updatedAt: entities.updatedAt,
          })
          .from(entities)
          .where(
            and(
              eq(entities.id, id),
              isNull(entities.deletedAt),
              ownerPrivateVisibleWhere(
                entities.workspaceId,
                entities.userId,
                userId
              )
            )
          )
          .limit(1);
        return r
          ? {
              displayName: r.title ?? null,
              workspaceId: r.workspaceId ?? null,
              updatedAt: r.updatedAt ?? null,
              profileSlug: r.type ?? null,
            }
          : null;
      },
    },
  ];

  // Drive the probe sequence from PROBE_ORDER (not the literal's declaration
  // order) so that constant is load-bearing: its test protects real resolution
  // precedence, and reordering it — e.g. floating the broad `entity` catch above
  // `proposal` — actually changes behaviour instead of silently diverging.
  // Only a kind whose table holds the id can hit, so only those run their
  // floored probe, still in PROBE_ORDER: the answer is the one the full
  // sequence gave, without its misses (`candidateKinds`).
  const byKind = new Map(probes.map((p) => [p.kind, p]));
  const held = await candidateKinds(id);
  for (const kind of PROBE_ORDER) {
    const probe = byKind.get(kind);
    // A kind with no id column listed is always probed (never skipped).
    if (!probe || (PROBE_ID_COLUMNS[kind] && !held.has(kind))) continue;
    const hit = await probe.run();
    if (hit) return { kind, id, ...hit };
  }

  // FALLBACK — `id` as a `proposals.correlationId`, not a row id. A capability
  // run (and every governed request chain) is stamped with a correlationId, and
  // that pointer is what an agent gets back from a run and hands to
  // `diagnose(id)`. None of the row-id probes above match it, so without this
  // the pointer dead-ends at "no diagnosable object" even though the run
  // executed and its result sits on the proposal. Resolve it to that proposal
  // (returning the proposal's ROW id, not the correlationId — the caller looks
  // the object up by `resolved.id`). Runs LAST: only when nothing matched by row
  // id, and `correlation_id` is indexed. Most recent wins if a chain shares one.
  const [byCorrelation] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        eq(proposals.correlationId, id),
        // Same reason as the row-id probe above: an agent hands back a
        // correlationId from a run whose proposal may be placed outside the
        // caller's workspace lens.
        or(
          userVisibleWhere(proposals.workspaceId, userId),
          authoredByUser(userId)
        )
      )
    )
    .orderBy(drizzleSql`${proposals.createdAt} DESC`)
    .limit(1);
  if (byCorrelation) return { kind: "proposal", id: byCorrelation.id };

  // FALLBACK 2 — a DIRECT capability run (owner-bypass / read-only builtin /
  // governance-auto-granted agent) has NO proposal: its correlationId lives only
  // on the `capability_run` ai_decision event (executeCapability). Without this,
  // `diagnose(<direct-run correlationId>)` dead-ends at "no diagnosable object"
  // even though the run executed. Resolve it to the backing skill under the SAME
  // "capability" kind the skill/tool probes use — `diagnoseObject`'s capability
  // branch then explains the skill (and getRun({flowType:"capability"}) still
  // renders the run's own timeline for a caller that passes the flow). User-
  // floored on `events.userId` (the acting operator). Most recent wins.
  const [byEvent] = await db
    .select({ data: events.data })
    .from(events)
    .where(
      and(
        eq(events.correlationId, id),
        eq(events.subjectType, AI_DECISION),
        eq(events.userId, userId),
        drizzleSql`${events.data}->>'kind' = ${CAPABILITY_RUN_EVENT_KIND}`
      )
    )
    .orderBy(drizzleSql`${events.timestamp} DESC`)
    .limit(1);
  if (byEvent) {
    const skillId = (byEvent.data as Record<string, unknown> | null)?.skillId;
    if (typeof skillId === "string" && skillId)
      return { kind: "capability", id: skillId };
  }

  // FALLBACK 3 — a completed EXTERNAL SEND (messaging.external.send / provider
  // proxy call, `connectors/external-dispatch.ts`'s `recordExternalAction`) has
  // no row of its own: its ONLY trace is the `correlationId`-keyed audit event
  // that call stamps with `source: EXTERNAL_DISPATCH_SOURCE`. Without this,
  // `diagnose(<send correlationId>)` dead-ended at "no diagnosable object" even
  // though the send happened and its audit event exists — the exact
  // unresolvable-by-diagnose gap this wave closes. User-floored on the event's
  // own `userId` (the acting operator/agent-effective actor). Most recent wins.
  const [byExternalSend] = await db
    .select({ one: drizzleSql<number>`1` })
    .from(events)
    .where(
      and(
        eq(events.correlationId, id),
        eq(events.source, EXTERNAL_DISPATCH_SOURCE),
        eq(events.userId, userId)
      )
    )
    .orderBy(drizzleSql`${events.timestamp} DESC`)
    .limit(1);
  if (byExternalSend) return { kind: "external_send", id };

  return null;
}
