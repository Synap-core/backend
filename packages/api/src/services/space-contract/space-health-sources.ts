/**
 * The REAL sources of the space health checks (see `space-health.ts`).
 *
 * The contract is read through the shared, briefly kept contract read (the
 * start block's own), never re-derived. Three reads are added, each existing
 * tables only, each with a stated floor:
 *
 *   playbooks   `spacePlaybooksWhere` (the contract's own predicate: active,
 *               usable in the space, under the reader's access context), plus
 *               its schedule worker
 *               (`listEnabledWorkers` + `playbookScheduleOf`; the `schedule`
 *               column is retired and never read; a grant-bounded key is told
 *               the schedules are withheld)
 *               (projected, never the whole JSONB);
 *   properties  the entity-id properties with no relation def, of the kinds the
 *               CONTRACT names (a kind's definition is pod schema, not a
 *               floored row: the kinds come from the contract the reader is
 *               allowed to see, and the profile row must be pod-wide or this
 *               space's);
 *   ignores     `settings.healthIgnores` of the space row, read only when the
 *               reader can see the space (the contract read already refused it
 *               otherwise);
 *   outputs     what the declaring playbooks' recent runs made: ONE grouped
 *               read (sessions of those playbooks that ENDED, closed or
 *               failed, never cancelled, within a constant
 *               {@link OUTPUT_WINDOW_DAYS}-day bound on when they ended, the last
 *               {@link OUTPUT_WINDOW_RUNS} per playbook, floored like every
 *               session read → their `produced` links → the record's kind,
 *               floored like every entity read), grouped by (playbook, kind),
 *               plus which declared words are kinds of this space;
 *   automations a few of the space's own automations (not archived), floored
 *               like every automation read; a key whose grant does not read
 *               them whole is told so, never "none".
 *   frameLoads  the frames logged in this space per LOAD (`frame_read_log`
 *               rows of this space with a load id, a constant
 *               {@link FRAME_LOAD_WINDOW_DAYS}-day bound): ONE grouped read,
 *               (surface, load) then per surface the p90 calls and depth,
 *               heaviest first, capped. The space's rows, whoever read: the
 *               reader reads the space (the contract read refused it
 *               otherwise); a key whose grant does not read the space's
 *               events (the surface inspect's rule for the same log) is told
 *               they are withheld, never "none".
 *
 * Playbooks, the contract, the ignores and the frame loads start together,
 * then the properties and the outputs together; one failing is a named `unavailable` check, never
 * a silent empty list.
 */
import {
  and,
  automations,
  db,
  drizzleSql,
  entities,
  eq,
  focusSessions,
  frameReadLog,
  getRequestGrant,
  inArray,
  isNull,
  links,
  listableEntityWhere,
  or,
  playbooks,
  profileProperties,
  profiles,
  PropertyValueType,
  propertyDefs,
  uuidFromTextSql,
  workspaces,
} from "@synap/database";
import {
  CELL_BRIDGE_DEFAULT_READ_BUDGET,
  playbookOutputKinds,
} from "@synap-core/types/cell-bridge";
import { rowsOf } from "../../utils/execute-rows.js";
import { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import {
  requestGrantEntityKindsIn,
  requestGrantReadsWhole,
} from "../../utils/grant-spaces.js";
import { getUserWorkspaceIds } from "../../utils/workspace-membership.js";
import { playbookScheduleOf } from "@synap-core/types/workers";
import { listEnabledWorkers } from "../playbooks/workers.js";
import { playbookStageOutputSlotsSql } from "../playbooks/output-slots-sql.js";
import { readSpaceContractShared } from "./space-start-read.js";
import { CONTRACT_LIST_CAP, type SpaceContract } from "./space-contract.js";
import {
  spacePlaybooksWhere,
  type SpaceContractReader,
} from "./space-contract-sources.js";
import {
  DEFAULT_SINCE_DAYS,
  FRAME_LOAD_WINDOW_DAYS,
  OUTPUT_WINDOW_DAYS,
  OUTPUT_WINDOW_RUNS,
  assembleSpaceHealth,
  fitSpaceHealth,
  type HealthAutomationsRead,
  type HealthFrameLoadsRead,
  type HealthOutputsRead,
  type HealthPlaybook,
  type HealthPlaybookOutputs,
  type HealthRelationProperty,
  type Read,
  type SpaceHealth,
} from "./space-health.js";

const PLAYBOOK_READ_CAP = 10 * CONTRACT_LIST_CAP;
const PROPERTY_READ_CAP = 10 * CONTRACT_LIST_CAP;
/** Automations shown as evidence: one is enough to say the space works. */
const AUTOMATION_READ_CAP = 5;
/** Rows of the grouped outputs read: one per playbook plus one per (playbook, kind). */
const OUTPUT_ROW_CAP = 10 * PLAYBOOK_READ_CAP;
/** Surfaces of the frame loads read, heaviest first. */
const FRAME_SURFACE_READ_CAP = 200;

const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

function settle<T>(read: () => Promise<T>): Promise<Read<T>> {
  return Promise.resolve()
    .then(read)
    .then(
      (value) => ({ ok: true as const, value }),
      (e: unknown) => ({ ok: false as const, error: errorText(e) })
    );
}

export interface SpaceHealthSources {
  now: () => Date;
  /** Why the key's grant withholds the playbooks (see `SpaceHealthInputs`). */
  playbooksWithheld?: string | null;
  contract: () => Promise<SpaceContract>;
  playbooks: () => Promise<{
    rows: HealthPlaybook[];
    truncated: boolean;
    schedulesUnread: string | null;
  }>;
  relationProperties: (
    kinds: string[]
  ) => Promise<{ rows: HealthRelationProperty[]; truncated: boolean }>;
  ignores: () => Promise<unknown>;
  /** What the declaring playbooks' closed runs in the window made. */
  outputs: (playbooks: HealthPlaybook[]) => Promise<HealthOutputsRead>;
  automations: () => Promise<HealthAutomationsRead>;
  /** The frames logged in this space, per load (`surface-over-budget`). */
  frameLoads: () => Promise<HealthFrameLoadsRead>;
}

export function spaceHealthSources(
  reader: SpaceContractReader,
  workspaceId: string
): SpaceHealthSources {
  const access = AccessContext.from(reader).withLens(workspaceId);
  // A key the grant fences reads only what its scopes cover: the playbooks
  // when one scope reads them whole, the entity kinds it names.
  const readableKinds = requestGrantEntityKindsIn(workspaceId);
  const playbooksWithheld = requestGrantReadsWhole(workspaceId, "playbook")
    ? null
    : "this key's grant does not read this space's playbooks whole";
  return {
    now: () => new Date(),
    playbooksWithheld,
    // A health check after a fix must show the fix: never a kept read.
    contract: () =>
      readSpaceContractShared(reader, workspaceId, { fresh: true }),

    playbooks: async () => {
      const rows = await db
        .select({
          id: playbooks.id,
          name: playbooks.name,
          updatedAt: playbooks.updatedAt,
          workspaceId: playbooks.workspaceId,
          subjectProfile: drizzleSql<
            string | null
          >`${playbooks.subjectProfile}->>'profileSlug'`,
          // What it declares it makes, for `playbookOutputKinds`: its own
          // slots, and each stage's slots in stage order (never the stages'
          // other fields).
          expectedOutputs: playbooks.expectedOutputs,
          stageOutputs: playbookStageOutputSlotsSql(),
        })
        .from(playbooks)
        .where(spacePlaybooksWhere(access, workspaceId))
        .orderBy(playbooks.name)
        .limit(PLAYBOOK_READ_CAP + 1);
      const truncated = rows.length > PLAYBOOK_READ_CAP;
      const kept = rows.slice(0, PLAYBOOK_READ_CAP);
      // A playbook's schedule is its schedule worker (`playbookScheduleOf`),
      // never a column. Workers are bounded by no access seam: a key's grant
      // is told they are withheld (as `flow.of` does), never "no schedule".
      let schedulesUnread: string | null = null;
      const cronOf = new Map<string, string>();
      if (getRequestGrant() !== undefined) {
        schedulesUnread = "withheld by this key's grant";
      } else if (kept.length > 0) {
        try {
          const workers = await listEnabledWorkers({
            userId: reader.userId,
            playbookIds: kept.map((r) => r.id),
          });
          for (const r of kept) {
            const sched = playbookScheduleOf({
              workers: workers.filter((w) => w.playbookId === r.id),
            });
            if (sched?.on) cronOf.set(r.id, sched.cron);
          }
        } catch (e) {
          schedulesUnread = `could not be read: ${errorText(e)}`;
        }
      }
      const mapped: HealthPlaybook[] = kept.map((r) => ({
        id: r.id,
        name: r.name,
        updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
        subjectProfile: r.subjectProfile,
        cron: cronOf.get(r.id) ?? null,
        podWide: r.workspaceId == null,
        outputKinds: playbookOutputKinds({
          expectedOutputs: r.expectedOutputs,
          stages: r.stageOutputs,
        }),
      }));
      return { rows: mapped, truncated, schedulesUnread };
    },

    relationProperties: async (allKinds) => {
      // Property definitions are pod schema, but a kind the key cannot read is
      // not named to it: only the readable kinds.
      const kinds =
        readableKinds === null || readableKinds === "all"
          ? allKinds
          : allKinds.filter((k) => readableKinds.includes(k));
      if (kinds.length === 0) return { rows: [], truncated: false };
      const rows = await db
        .select({
          id: propertyDefs.id,
          slug: propertyDefs.slug,
          kind: profiles.slug,
          updatedAt: propertyDefs.updatedAt,
        })
        .from(propertyDefs)
        .innerJoin(
          profileProperties,
          eq(profileProperties.propertyDefId, propertyDefs.id)
        )
        .innerJoin(profiles, eq(profiles.id, profileProperties.profileId))
        .where(
          and(
            inArray(profiles.slug, kinds),
            or(
              isNull(profiles.workspaceId),
              eq(profiles.workspaceId, workspaceId)
            ),
            or(
              isNull(propertyDefs.workspaceId),
              eq(propertyDefs.workspaceId, workspaceId)
            ),
            eq(propertyDefs.valueType, PropertyValueType.ENTITY_ID),
            isNull(propertyDefs.relationDefId),
            // A property that points at a FILE is an attachment, not a
            // relation (audit 26160d8a, principle 5): exempt. The target kind
            // is the canonical FK `target_profile_id`, or the stored
            // `constraints.targetProfileSlug` (or the in-memory
            // `uiHints.linkedProfileSlug`); the constraint, then the hint, then
            // the FK decides.
            drizzleSql`coalesce(${propertyDefs.constraints}->>'targetProfileSlug', ${propertyDefs.uiHints}->>'linkedProfileSlug', (select p.slug from profiles p where p.id = ${propertyDefs.targetProfileId})) is distinct from 'file'`
          )
        )
        .orderBy(profiles.slug, propertyDefs.slug)
        .limit(PROPERTY_READ_CAP + 1);
      const truncated = rows.length > PROPERTY_READ_CAP;
      return {
        rows: rows.slice(0, PROPERTY_READ_CAP).map((r) => ({
          id: r.id,
          slug: r.slug,
          kind: r.kind,
          updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
        })),
        truncated,
      };
    },

    ignores: async () => {
      const visible = await getUserWorkspaceIds(reader.userId);
      if (!visible.includes(workspaceId))
        throw new Error("The space is not visible to this reader.");
      const [row] = await db
        .select({ settings: workspaces.settings })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1);
      const s = row?.settings;
      return s && typeof s === "object" && !Array.isArray(s)
        ? ((s as Record<string, unknown>).healthIgnores ?? null)
        : null;
    },

    automations: async () => {
      const withheld = requestGrantReadsWhole(workspaceId, "automation")
        ? null
        : "this key's grant does not read this space's automations whole";
      const rows = await db
        .select({
          id: automations.id,
          name: automations.name,
          updatedAt: automations.updatedAt,
        })
        .from(automations)
        .where(
          and(
            scopedDb(access).predicate(automations),
            eq(automations.workspaceId, workspaceId),
            drizzleSql`${automations.status} <> 'archived'`
          )
        )
        .orderBy(automations.name)
        .limit(AUTOMATION_READ_CAP + 1);
      return {
        rows: rows.slice(0, AUTOMATION_READ_CAP).map((r) => ({
          id: r.id,
          name: r.name,
          updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
        })),
        truncated: rows.length > AUTOMATION_READ_CAP,
        withheld,
      };
    },

    frameLoads: async () => {
      const budget = { ...CELL_BRIDGE_DEFAULT_READ_BUDGET };
      if (!requestGrantReadsWhole(workspaceId, "event"))
        return {
          rows: [],
          truncated: false,
          withheld:
            "this key's grant does not read this space's events, where its frame read log is read",
          budget,
        };
      const since = new Date(Date.now() - FRAME_LOAD_WINDOW_DAYS * 86_400_000);
      const result = await db.execute(drizzleSql`
        with per_load as (
          select
            ${frameReadLog.surfaceKind} as surface_kind,
            ${frameReadLog.surfaceKey} as surface_key,
            count(*)::int as calls,
            max(${frameReadLog.depth})::int as depth
          from ${frameReadLog}
          where ${frameReadLog.workspaceId} = ${workspaceId}
            and ${frameReadLog.at} >= ${since.toISOString()}::timestamptz
            and ${frameReadLog.loadId} is not null
          group by ${frameReadLog.surfaceKind}, ${frameReadLog.surfaceKey}, ${frameReadLog.loadId}
        )
        select
          surface_kind,
          surface_key,
          count(*)::int as loads,
          percentile_disc(0.9) within group (order by calls) as p90_calls,
          percentile_disc(0.9) within group (order by depth) as p90_depth
        from per_load
        group by surface_kind, surface_key
        order by p90_calls desc, surface_kind, surface_key
        limit ${FRAME_SURFACE_READ_CAP + 1}`);
      const rows = rowsOf<{
        surface_kind: string;
        surface_key: string;
        loads: number;
        p90_calls: unknown;
        p90_depth: unknown;
      }>(result);
      return {
        rows: rows.slice(0, FRAME_SURFACE_READ_CAP).map((r) => ({
          surfaceKind: r.surface_kind,
          surfaceKey: r.surface_key,
          loads: Number(r.loads),
          p90Calls: Number(r.p90_calls),
          p90Depth:
            r.p90_depth === null || r.p90_depth === undefined
              ? null
              : Number(r.p90_depth),
        })),
        truncated: rows.length > FRAME_SURFACE_READ_CAP,
        withheld: null,
        budget,
      };
    },

    outputs: async (rows) => {
      const declaring = rows.filter((p) => p.outputKinds.length > 0);
      if (declaring.length === 0)
        return {
          rows: [],
          recordKinds: [],
          withheldKinds: [],
          truncated: false,
        };
      const declared = [...new Set(declaring.flatMap((p) => p.outputKinds))];
      const since = new Date(Date.now() - OUTPUT_WINDOW_DAYS * 86_400_000);
      // When a run ENDED: a closed run stamps `closed_at`; a failed one may
      // not, and its last write (`updated_at`) is when it failed.
      const endedAt = drizzleSql`coalesce(${focusSessions.closedAt}, ${focusSessions.updatedAt})`;
      // Sessions: the session read floor in this space's lens (and the key's
      // grant). Records: the entity read floor (and the grant) — a record the
      // reader cannot see is not counted, and its kind is not judged when the
      // grant fences it (`withheldKinds`) — and THE LISTING RULE
      // (`listableEntityWhere`, no project lens here): a probe or sample
      // (demo) record a run made is not "produced".
      const floor = (
        p: ReturnType<ReturnType<typeof scopedDb>["predicate"]>
      ) => {
        // Both tables have a registered rule: no predicate is a broken
        // registry, never an open read.
        if (!p) throw new Error("The read floor could not be built.");
        return p;
      };
      const sessionFloor = floor(scopedDb(access).predicate(focusSessions));
      const entityFloor = floor(
        scopedDb(AccessContext.from(reader)).predicate(entities)
      );
      const [grouped, kindRows] = await Promise.all([
        db.execute(drizzleSql`
          WITH runs AS MATERIALIZED (
            SELECT ranked.id, ranked.playbook_id, ranked.failed FROM (
              SELECT ${focusSessions.id} AS id,
                     ${focusSessions.playbookId} AS playbook_id,
                     ${focusSessions.status} = 'failed' AS failed,
                     row_number() OVER (
                       PARTITION BY ${focusSessions.playbookId}
                       ORDER BY ${endedAt} DESC, ${focusSessions.id}
                     ) AS rn
              FROM ${focusSessions}
              WHERE ${inArray(
                focusSessions.playbookId,
                declaring.map((p) => p.id)
              )}
                AND ${focusSessions.status} IN ('closed', 'failed')
                AND ${endedAt} >= ${since.toISOString()}
                AND ${sessionFloor}
            ) ranked
            WHERE ranked.rn <= ${OUTPUT_WINDOW_RUNS}
          ),
          made AS MATERIALIZED (
            SELECT DISTINCT runs.playbook_id, runs.id AS run_id,
                   ${profiles.slug} AS kind
            FROM runs
            JOIN ${links}
              ON ${links.fromType} = 'session'
             AND ${links.fromId} = runs.id::text
             AND ${links.linkType} = 'produced'
             AND ${links.toType} = 'entity'
            JOIN ${entities}
              ON ${entities.id} = ${uuidFromTextSql(drizzleSql`${links.toId}`)}
             AND ${entities.deletedAt} IS NULL
             AND ${entityFloor}
             AND ${listableEntityWhere()}
            JOIN ${profiles} ON ${profiles.id} = ${entities.profileId}
          )
          SELECT playbook_id::text AS "playbookId", NULL::text AS kind,
                 count(*)::int AS runs,
                 (count(*) FILTER (WHERE failed))::int AS failed
          FROM runs GROUP BY playbook_id
          UNION ALL
          SELECT playbook_id::text, kind, count(DISTINCT run_id)::int, 0
          FROM made GROUP BY playbook_id, kind
          LIMIT ${OUTPUT_ROW_CAP + 1}
        `),
        // Which declared words are kinds of this space (a record kind,
        // pod-wide or its own); `document`, `pull_request` are not.
        db
          .select({ slug: profiles.slug })
          .from(profiles)
          .where(
            and(
              inArray(profiles.slug, declared),
              eq(profiles.profileKind, "kind"),
              or(
                isNull(profiles.workspaceId),
                eq(profiles.workspaceId, workspaceId)
              )
            )
          ),
      ]);
      // postgres-js resolves to the rows; the PGlite driver (tests) wraps them.
      const raw = grouped as unknown;
      const list = (
        Array.isArray(raw)
          ? raw
          : ((raw as { rows?: unknown[] } | null)?.rows ?? [])
      ) as Array<{
        playbookId: string;
        kind: string | null;
        runs: number;
        failed: number;
      }>;
      const truncated = list.length > OUTPUT_ROW_CAP;
      const byPlaybook = new Map<string, HealthPlaybookOutputs>();
      const entry = (id: string) => {
        let e = byPlaybook.get(id);
        if (!e) {
          e = { playbookId: id, runs: 0, failedRuns: 0, produced: [] };
          byPlaybook.set(id, e);
        }
        return e;
      };
      for (const r of list.slice(0, OUTPUT_ROW_CAP)) {
        if (r.kind == null) {
          entry(r.playbookId).runs = Number(r.runs);
          entry(r.playbookId).failedRuns = Number(r.failed);
        } else
          entry(r.playbookId).produced.push({
            kind: r.kind,
            runs: Number(r.runs),
          });
      }
      const known = new Set(kindRows.map((k) => k.slug));
      const recordKinds = declared.filter((k) => known.has(k));
      const readable =
        readableKinds === null || readableKinds === "all"
          ? recordKinds
          : recordKinds.filter((k) => readableKinds.includes(k));
      return {
        rows: [...byPlaybook.values()],
        recordKinds: readable,
        withheldKinds: recordKinds.filter((k) => !readable.includes(k)),
        truncated,
      };
    },
  };
}

/** Run the checks on injected sources (testable without a database). */
export async function readSpaceHealthFrom(
  src: SpaceHealthSources,
  opts: { since?: Date } = {}
): Promise<SpaceHealth> {
  const now = src.now();
  const since =
    opts.since ?? new Date(now.getTime() - DEFAULT_SINCE_DAYS * 86_400_000);
  // The contract throws only when the space is not there for the reader: that
  // is the caller's "not found", never a health report.
  const contractRead = src.contract();
  const [contract, playbooksRead, ignores, automationsRead, frameLoads] =
    await Promise.all([
      contractRead,
      settle(src.playbooks),
      settle(src.ignores),
      settle(src.automations),
      settle(src.frameLoads),
    ]);
  const kinds =
    contract.objects.status === "derived"
      ? contract.objects.value.map((k) => k.profileSlug)
      : [];
  const [relationProperties, outputs] = await Promise.all([
    settle(() => src.relationProperties(kinds)),
    playbooksRead.ok
      ? settle(() => src.outputs(playbooksRead.value.rows))
      : Promise.resolve<Read<HealthOutputsRead>>({
          ok: false,
          error: playbooksRead.error,
        }),
  ]);
  return fitSpaceHealth(
    assembleSpaceHealth({
      now,
      since,
      contract,
      playbooks: playbooksRead,
      relationProperties,
      ignores,
      outputs,
      automations: automationsRead,
      frameLoads,
      playbooksWithheld: src.playbooksWithheld ?? null,
    })
  );
}

/** The ONE entry: the health of a space, from the real reads. */
export function readSpaceHealth(
  reader: SpaceContractReader,
  workspaceId: string,
  opts: { since?: Date } = {}
): Promise<SpaceHealth> {
  return readSpaceHealthFrom(spaceHealthSources(reader, workspaceId), opts);
}
