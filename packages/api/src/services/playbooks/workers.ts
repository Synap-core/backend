/**
 * STAGE WORKERS — enable, pause, list (work model L4).
 *
 * A worker is DECLARED by a playbook on a lifecycle (`activators[]`, catalog)
 * and ENABLED for a scope. An enablement is ONE governed rule (no new table,
 * no new noun), compiled by `activatorRuleDecl`:
 *
 *   space    — the rule installing an active playbook compiles
 *              (`playbook-activator:<pbId>`, key = the activator key). Shown as
 *              "Runs for the whole space". Never created here: the activator
 *              convergence owns it; a person pauses / resumes it.
 *   project  — `workers.enable` for a project (a track enables for its own
 *              project, and its sessions are filed in the track):
 *              `playbook-worker:<pbId>`, key `<activatorKey>@project:<id>`.
 *   session  — `workers.enable` for a SESSION the caller may write (its
 *              owner — the session write floor), while it is open: works over
 *              the session's project (the space when it is unfiled), files
 *              its runs where the session is filed, and each run is the
 *              session's CHILD (`spawned_from`, the node's `parentSessionId`).
 *              Same namespace, key `<activatorKey>[@project:<id>[@track:<id>]]
 *              @session:<id>`. Once the session is no longer open its rule
 *              files nothing (`session_closed`, `executePlaybookRun`); nothing
 *              on the session moves (decision 5e377b06).
 *
 * Every write goes through the ONE rule door (`createRuleGoverned` /
 * `updateRuleGoverned`): a person's call executes, an agent's files a
 * proposal. Each is followed by the activator pass, which keeps the
 * `playbook_automations` activator links in step with what is live.
 *
 * OVERLAP is refused at enable, at resume and at the approval of an agent's
 * enable or resume (`assertNoWorkerOverlap`), naming the holder: the same activator already
 * LIVE for the whole space, or for the same project (two tracks of one project
 * enabling one worker = overlap — a track's filter is its project). Two
 * different projects never overlap. Two concurrent enables that both pass
 * the check are settled AFTER the write: the later row (larger id) steps back
 * to a draft and its caller is refused — no lock is held across the rule
 * door, which commits on its own connections.
 *
 * `listEnabledWorkers` is the ONE reader: the track page's Workers section,
 * `lifecycle.board`'s `hasWorker`, the relay track page. `listWorkerViews`
 * is the same read plus each worker's trigger words, last and next run and
 * run health (`GoalWorkerView`, goals that run), in a fixed number of reads.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  or,
  eq,
  inArray,
  lte,
  drizzleSql,
  playbooks,
  automations,
  automationRuns,
  skills,
  links,
  liveLinkWhere,
  projectTracks,
  focusSessions,
  countWorkerPendingApprovalsBulk,
  personTimeZone,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { isTerminalSessionStatus } from "@synap-core/types/focus-sessions";
import { AccessContext, scopedDb } from "../../access/index.js";
import type { PlaybookActivator } from "@synap/playbooks";
import {
  DEFAULT_WORKER_MAX_PENDING_APPROVALS,
  DEFAULT_WORKER_MODE,
  effectiveWorkerSize,
  playbookScheduleOf,
  type PlaybookScheduleView,
  type WorkerScopeKind,
  type WorkerSize,
} from "@synap-core/types/workers";
import {
  RUN_HEALTH_MARK_LIMIT,
  deriveRunHealth,
  goalRunHealth,
  type RunHealth,
  runMarkOfRunStatus,
  workerTriggerKind,
  type GoalWorkerView,
  type RunMarkEntry,
} from "@synap-core/types/workers/health";
import { workerWhen } from "@synap-core/types/workers/words";
import {
  howOftenEnable,
  type HowOften,
} from "@synap-core/types/workers/how-often";
import {
  goalRunsRollup,
  type GoalRunsRollup,
} from "@synap-core/types/workers/goal";
import {
  activatorKey,
  readPlaybookProcess,
} from "../../schemas/playbook-process.js";
import { createRuleGoverned } from "../rules/create.js";
import { updateRuleGoverned } from "../rules/update.js";
import { readRuleHealthBulk } from "../rules/lineage.js";
import {
  templateRuleHash,
  type TemplateRuleDecl,
} from "../rules/template-rules.js";
import {
  RULE_CATEGORY,
  readRuleMetadata,
  type RuleMetadata,
} from "../rules/index.js";
import {
  activatorRuleDecl,
  activatorSeedTemplate,
  applyPlaybookActivators,
  chosenClockActivator,
  modeOfCompiledRule,
  parseWorkerEnablementKey,
  readSubjectProfile,
  rulesOfSeedTemplate,
  rulesOfSeedTemplates,
  workerEnablementKey,
  workerSeedTemplate,
} from "./playbook-activators.js";

/** Refused enable: this worker already runs over (part of) the same things. */
export const WORKER_SCOPE_OVERLAP = "WORKER_SCOPE_OVERLAP" as const;

export class WorkerScopeOverlapError extends Error {
  readonly reasonCode = WORKER_SCOPE_OVERLAP;
  constructor(
    message: string,
    readonly holder: {
      ruleId: string;
      scope: WorkerScopeKind;
      projectId: string | null;
      trackId: string | null;
      /** The session that started it (a `session` holder); else null. */
      sessionId: string | null;
    }
  ) {
    super(message);
    this.name = "WorkerScopeOverlapError";
  }
}

/** One enablement as every surface reads it. */
export interface EnabledWorker {
  /** The rule — what pause / resume act on. */
  ruleId: string;
  playbookId: string;
  playbookName: string;
  activatorKey: string;
  /** The declared activator; null when the playbook no longer declares it. */
  activator: PlaybookActivator | null;
  /** The kind or role it works on. */
  profileSlug: string | null;
  size: WorkerSize;
  mode: PlaybookActivator["mode"];
  scope: WorkerScopeKind;
  projectId: string | null;
  trackId: string | null;
  /** The session that started it (`session` scope; its runs' parent). */
  sessionId: string | null;
  /**
   * `paused` = its rule is a draft: nothing fires. `stopped` = a session's
   * worker whose session ended: its rule stays as it was, but each run it
   * would start is skipped `session_closed` (derived from the session's
   * status here, never stored).
   */
  state: "running" | "paused" | "stopped";
  /** The automation that fires it (null while paused or stopped). */
  automationId: string | null;
  /** Approvals waiting on a person, and the limit past which it stops. */
  pendingApprovals: number;
  maxPendingApprovals: number;
}

interface PlaybookRow {
  id: string;
  name: string;
  status: string;
  workspaceId: string | null;
  subjectProfile: unknown;
  createdBy: string;
}

/**
 * A playbook with workers: declared ones, or (no subject) a clock a person
 * chose when enabling it (`chosenClockActivator`).
 */
const hasWorkersWhere = () =>
  or(
    drizzleSql`jsonb_array_length(coalesce(${playbooks.subjectProfile}->'activators', '[]'::jsonb)) > 0`,
    drizzleSql`coalesce(${playbooks.subjectProfile}->>'profileSlug', '') = ''`
  );

/**
 * HOW MANY workers are enabled on these goals, of any playbook, seen or not:
 * the total {@link listEnabledWorkers} is read against, so a reader can be
 * told how many are not listed for them. A number only, never which.
 */
export async function countGoalWorkers(
  trackIds: readonly string[]
): Promise<number> {
  if (trackIds.length === 0) return 0;
  const seed = drizzleSql`${skills.metadata}->'rule'->'seed'`;
  const [row] = await db
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(skills)
    .innerJoin(
      playbooks,
      drizzleSql`${seed}->>'template' = ${workerSeedTemplate("")} || ${playbooks.id}::text`
    )
    .where(
      and(
        eq(skills.category, RULE_CATEGORY),
        hasWorkersWhere(),
        // The key's goal, as `parseWorkerEnablementKey` reads it.
        inArray(drizzleSql`substring(${seed}->>'key' from '@track:([^@]+)')`, [
          ...trackIds,
        ])
      )
    );
  return row!.n;
}

async function visiblePlaybooks(input: {
  userId: string;
  playbookId?: string;
  playbookIds?: readonly string[];
  profileSlug?: string;
}): Promise<PlaybookRow[]> {
  if (input.playbookIds && input.playbookIds.length === 0) return [];
  return db
    .select({
      id: playbooks.id,
      name: playbooks.name,
      status: playbooks.status,
      workspaceId: playbooks.workspaceId,
      subjectProfile: playbooks.subjectProfile,
      createdBy: playbooks.createdBy,
    })
    .from(playbooks)
    .where(
      and(
        scopedDb(AccessContext.from({ userId: input.userId })).predicate(
          playbooks
        ),
        ...(input.playbookId ? [eq(playbooks.id, input.playbookId)] : []),
        ...(input.playbookIds
          ? [inArray(playbooks.id, [...input.playbookIds])]
          : []),
        ...(input.profileSlug
          ? [
              drizzleSql`${playbooks.subjectProfile}->>'profileSlug' = ${input.profileSlug}`,
            ]
          : []),
        hasWorkersWhere()
      )
    );
}

/** A rule's enablement scope, read off its seed. */
function enablementOf(
  pbId: string,
  meta: RuleMetadata
): {
  activatorKey: string;
  scope: WorkerScopeKind;
  projectId: string | null;
  trackId: string | null;
  sessionId: string | null;
} | null {
  const seed = meta.seed;
  if (!seed) return null;
  if (seed.template === activatorSeedTemplate(pbId)) {
    return {
      activatorKey: seed.key,
      scope: "space",
      projectId: null,
      trackId: null,
      sessionId: null,
    };
  }
  if (seed.template === workerSeedTemplate(pbId)) {
    const p = parseWorkerEnablementKey(seed.key);
    return p
      ? {
          activatorKey: p.activatorKey,
          scope: p.sessionId ? "session" : "project",
          projectId: p.projectId,
          trackId: p.trackId,
          sessionId: p.sessionId,
        }
      : null;
  }
  return null;
}

/** The automation a rule's worker runs through, as the reads need it. */
interface RuleAutomation {
  id: string;
  status: string;
  errorMessage: string | null;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
}

/**
 * Each rule's automations, in two reads: the rules' activates-edges
 * (`readRuleHealthBulk`, the lineage store) and those automations' rows.
 * `current` is the ACTIVE one, else the one the breaker turned off
 * (`status = 'error'`), newest edge first; null when neither. `all` is every
 * automation the rule ever activated (its runs' history spans recompiles).
 */
async function automationsOfRules(
  ruleIds: readonly string[]
): Promise<Map<string, { current: RuleAutomation | null; all: string[] }>> {
  const out = new Map<
    string,
    { current: RuleAutomation | null; all: string[] }
  >(ruleIds.map((id) => [id, { current: null, all: [] }]));
  if (ruleIds.length === 0) return out;
  const health = await readRuleHealthBulk([...out.keys()]);
  const all = [
    ...new Set([...health.values()].flatMap((h) => h.automationIds)),
  ];
  if (all.length === 0) return out;
  const rows = await db
    .select({
      id: automations.id,
      status: automations.status,
      errorMessage: automations.errorMessage,
      nextRunAt: automations.nextRunAt,
      lastRunAt: automations.lastRunAt,
    })
    .from(automations)
    .where(
      and(
        inArray(automations.id, all),
        inArray(automations.status, ["active", "error"])
      )
    );
  const byId = new Map(rows.map((r) => [r.id, r as RuleAutomation]));
  for (const [ruleId, h] of health) {
    const newestFirst = [...h.automationIds].reverse();
    const pick = (status: string) =>
      newestFirst.map((id) => byId.get(id)).find((a) => a?.status === status);
    out.set(ruleId, {
      current: pick("active") ?? pick("error") ?? null,
      all: h.automationIds,
    });
  }
  return out;
}

/**
 * The newest {@link RUN_HEALTH_MARK_LIMIT} runs of each automation, in ONE
 * read (a window over `automation_runs`), as marks, NEWEST first.
 */
async function recentRunMarksOf(
  automationIds: readonly string[]
): Promise<Map<string, RunMarkEntry[]>> {
  const out = new Map<string, RunMarkEntry[]>();
  if (automationIds.length === 0) return out;
  const ranked = db
    .select({
      id: automationRuns.id,
      automationId: automationRuns.automationId,
      status: automationRuns.status,
      stopReason: automationRuns.stopReason,
      startedAt: automationRuns.startedAt,
      rn: drizzleSql<number>`row_number() over (partition by ${automationRuns.automationId} order by ${automationRuns.startedAt} desc, ${automationRuns.id} desc)`.as(
        "rn"
      ),
    })
    .from(automationRuns)
    .where(inArray(automationRuns.automationId, [...automationIds]))
    .as("ranked_runs");
  const rows = await db
    .select()
    .from(ranked)
    .where(lte(ranked.rn, RUN_HEALTH_MARK_LIMIT));
  for (const r of rows) {
    const mark = runMarkOfRunStatus(r.status, r.stopReason);
    if (!mark) continue;
    const list = out.get(r.automationId) ?? [];
    list.push({
      runId: r.id,
      mark,
      at: new Date(r.startedAt).toISOString(),
    });
    out.set(r.automationId, list);
  }
  for (const list of out.values()) list.sort((a, b) => (a.at < b.at ? 1 : -1));
  return out;
}

/**
 * THE reader of enabled workers. Filters compose:
 *   profileSlug — workers whose playbook's subject is this kind or role;
 *   projectId   — workers that run over that project's things: space-wide
 *                 ones (they cover it) and ones enabled for that project;
 *   trackId     — the workers enabled ON that goal, and only those (goals
 *                 that run R1: two goals of one project never see each
 *                 other's workers; a space-wide or project-wide worker is
 *                 not the goal's).
 *   sessionId   — the workers that session started, and only those.
 * `liveOnly` drops paused ones (what `hasWorker` asks).
 */
export async function listEnabledWorkers(
  input: ListEnabledWorkersInput
): Promise<EnabledWorker[]> {
  return (await readEnabledWorkers(input)).found.map((r) => r.worker);
}

/**
 * The enabled workers as the pages read them (`workers.list`): the reader
 * above, plus each worker's trigger words, last run, next run (the pod's
 * `automations.next_run_at`, never computed on a page) and run health
 * (`deriveRunHealth` over its newest runs). Two more reads for the whole
 * list, whatever its size.
 */
export async function listWorkerViews(
  input: ListEnabledWorkersInput
): Promise<GoalWorkerView[]> {
  return workerViewsOf((await readEnabledWorkers(input)).found);
}

/**
 * {@link listWorkerViews} for a caller whose reach stops at some spaces (a
 * scoped key, `listWorkersDoor`): a worker is listed only when
 * `spaceReadable` admits the space its playbook lives in (where its rule,
 * automation, runs and approvals are). `withheld` counts the workers the
 * query matched that were left out, so a page says "not shown" instead of
 * reading an empty list as "no worker".
 */
export async function listWorkerViewsInReach(
  input: ListEnabledWorkersInput,
  spaceReadable: (workspaceId: string | null) => boolean
): Promise<{ items: GoalWorkerView[]; withheld: number }> {
  const { found, withheld } = await readEnabledWorkers(input, spaceReadable);
  return { items: await workerViewsOf(found), withheld };
}

async function workerViewsOf(
  found: Awaited<ReturnType<typeof readEnabledWorkers>>["found"]
): Promise<GoalWorkerView[]> {
  const ruleOfAutomation = new Map<string, string>();
  for (const f of found) {
    for (const id of f.automations.all)
      ruleOfAutomation.set(id, f.worker.ruleId);
  }
  const runs = await recentRunMarksOf([...ruleOfAutomation.keys()]);
  return found.map(({ worker, automations: auto }) => {
    const marksNewestFirst = auto.all
      .flatMap((id) => runs.get(id) ?? [])
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .slice(0, RUN_HEALTH_MARK_LIMIT);
    const marks = [...marksNewestFirst].reverse();
    const current = worker.state === "running" ? auto.current : null;
    const trigger = {
      kind: workerTriggerKind(worker.activator?.on),
      words: workerWhen(worker),
    };
    const lastRun =
      marksNewestFirst[0]?.at ?? auto.current?.lastRunAt?.toISOString() ?? null;
    return {
      ...worker,
      activator: worker.activator
        ? { ...worker.activator, mode: worker.mode }
        : null,
      trigger,
      lastRunAt: lastRun,
      nextRunAt:
        current?.status === "active" && trigger.kind === "schedule"
          ? (current.nextRunAt?.toISOString() ?? null)
          : null,
      health: deriveRunHealth({
        paused: worker.state !== "running",
        automationStatus: current?.status ?? null,
        automationError: current?.errorMessage ?? null,
        marks,
        pendingApprovals: worker.pendingApprovals,
      }),
    };
  });
}

export interface ListEnabledWorkersInput {
  userId: string;
  profileSlug?: string;
  projectId?: string | null;
  trackId?: string | null;
  /**
   * Bulk: the workers enabled on ANY of these goals (strict, like `trackId`).
   * The caller has already read the goals through their visibility floor
   * (`tracks.list`); nothing is looked up per goal.
   */
  trackIds?: readonly string[];
  /** The workers this session started (strict, like `trackId`). */
  sessionId?: string | null;
  playbookId?: string;
  /** Bulk: the workers of any of these playbooks. */
  playbookIds?: readonly string[];
  liveOnly?: boolean;
}

/**
 * Each goal's runs, rolled up from ITS workers (`goalRunsRollup`, the ONE
 * derivation) — for a whole page of goals in the fixed reads of
 * {@link listWorkerViews}, never one read per goal. A goal with no worker
 * gets the empty rollup (`workerCount: 0`), never a missing entry.
 */
export async function goalRunsOf(input: {
  userId: string;
  trackIds: readonly string[];
}): Promise<Map<string, GoalRunsRollup>> {
  const byTrack = new Map<string, GoalWorkerView[]>(
    input.trackIds.map((id) => [id, []])
  );
  if (input.trackIds.length > 0) {
    for (const w of await listWorkerViews({
      userId: input.userId,
      trackIds: input.trackIds,
    })) {
      if (w.trackId) byTrack.get(w.trackId)?.push(w);
    }
  }
  return new Map(
    [...byTrack].map(([id, workers]) => [id, goalRunsRollup(workers)])
  );
}

/**
 * `spaceReadable` (a scoped caller's reach, `listWorkerViewsInReach`) leaves
 * out the workers of a playbook whose space it does not admit, counted in
 * `withheld`; without it nothing is withheld.
 */
async function readEnabledWorkers(
  input: ListEnabledWorkersInput,
  spaceReadable?: (workspaceId: string | null) => boolean
): Promise<{
  found: Array<{
    worker: EnabledWorker;
    automations: { current: RuleAutomation | null; all: string[] };
  }>;
  withheld: number;
}> {
  let projectId = input.projectId ?? null;
  if (input.trackId) {
    const { getTrack } = await import("../tracks/tracks-service.js");
    const track = await getTrack(input.trackId, { userId: input.userId });
    if (!track) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Track not found" });
    }
    if (projectId && projectId !== track.projectId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "trackId belongs to another project than projectId.",
      });
    }
    projectId = track.projectId;
  }
  const trackSet = input.trackIds ? new Set(input.trackIds) : null;
  if (trackSet && trackSet.size === 0) return { found: [], withheld: 0 };
  const pbs = await visiblePlaybooks({
    userId: input.userId,
    playbookId: input.playbookId,
    playbookIds: input.playbookIds,
    profileSlug: input.profileSlug,
  });
  // Three reads for the whole list, whatever its size (backend F13): every
  // seed namespace's rules, the live rules' active automations, and their
  // pending approvals.
  const rulesByTemplate = await rulesOfSeedTemplates(
    pbs.flatMap((pb) => [
      activatorSeedTemplate(pb.id),
      workerSeedTemplate(pb.id),
    ])
  );
  const found: Array<{
    pb: PlaybookRow;
    process: ReturnType<typeof readPlaybookProcess>;
    row: { id: string; meta: RuleMetadata };
    en: NonNullable<ReturnType<typeof enablementOf>>;
    paused: boolean;
  }> = [];
  let withheld = 0;
  for (const pb of pbs) {
    const process = readPlaybookProcess(pb.subjectProfile);
    const rows = [
      ...(rulesByTemplate.get(activatorSeedTemplate(pb.id)) ?? []),
      ...(rulesByTemplate.get(workerSeedTemplate(pb.id)) ?? []),
    ];
    for (const row of rows) {
      const en = enablementOf(pb.id, row.meta);
      if (!en) continue;
      // A project's workers: the space's, and every project or session one
      // over THAT project (a session worker of an unfiled session works over
      // the whole space, so it covers every project, like the space's).
      if (
        projectId &&
        en.scope !== "space" &&
        en.projectId !== null &&
        en.projectId !== projectId
      )
        continue;
      if (input.sessionId && en.sessionId !== input.sessionId) continue;
      // A goal's workers are the ones enabled ON it — never its project's
      // or the space's (R1).
      if (input.trackId && en.trackId !== input.trackId) continue;
      if (input.trackIds && !(en.trackId && trackSet!.has(en.trackId)))
        continue;
      const paused = row.meta.draft === true;
      if (input.liveOnly && paused) continue;
      if (spaceReadable && !spaceReadable(pb.workspaceId)) {
        withheld++;
        continue;
      }
      found.push({ pb, process, row, en, paused });
    }
  }
  // A session's worker stops with its session (`session_closed` at run time,
  // `executePlaybookRun`): read as stopped, from the sessions' own status in
  // ONE read. A session gone (deleted) is ended too.
  const sessionIds = [
    ...new Set(
      found.map((f) => f.en.sessionId).filter((id): id is string => !!id)
    ),
  ];
  const sessionStatus = new Map(
    sessionIds.length
      ? (
          await db
            .select({ id: focusSessions.id, status: focusSessions.status })
            .from(focusSessions)
            .where(inArray(focusSessions.id, sessionIds))
        ).map((s) => [s.id, s.status])
      : []
  );
  const sessionEnded = (id: string | null) => {
    if (!id) return false;
    const status = sessionStatus.get(id);
    return status === undefined || isTerminalSessionStatus(status);
  };
  const automationsOf = await automationsOfRules(found.map((f) => f.row.id));
  const activeOf = (ruleId: string): string | null => {
    const c = automationsOf.get(ruleId)?.current;
    return c?.status === "active" ? c.id : null;
  };
  const pending = await countWorkerPendingApprovalsBulk(
    found
      .filter((f) => !f.paused)
      .map((f) => activeOf(f.row.id))
      .filter((id): id is string => !!id)
  );
  const out: Array<{
    worker: EnabledWorker;
    automations: { current: RuleAutomation | null; all: string[] };
  }> = [];
  for (const { pb, process, row, en, paused } of found) {
    const stopped = !paused && sessionEnded(en.sessionId);
    const automationId = paused || stopped ? null : activeOf(row.id);
    if (input.liveOnly && !automationId) continue;
    const declared =
      process.activators.find((a) => activatorKey(a) === en.activatorKey) ??
      (en.scope !== "space"
        ? chosenClockActivator({
            profileSlug: process.profileSlug,
            activatorKey: en.activatorKey,
            mode: modeOfCompiledRule(row.meta),
          })
        : null);
    // A schedule naming no zone runs in the one its rule compiled with.
    const compiledZone = (
      row.meta.sentence as { trigger?: { cronTimezone?: unknown } } | undefined
    )?.trigger?.cronTimezone;
    const activator =
      declared?.on === "schedule" &&
      !declared.timezone &&
      typeof compiledZone === "string"
        ? { ...declared, timezone: compiledZone }
        : declared;
    out.push({
      automations: automationsOf.get(row.id) ?? { current: null, all: [] },
      worker: {
        ruleId: row.id,
        playbookId: pb.id,
        playbookName: pb.name,
        activatorKey: en.activatorKey,
        activator,
        profileSlug: process.profileSlug,
        size: activator ? effectiveWorkerSize(activator) : "per_thing",
        mode: activator?.mode ?? "propose",
        scope: en.scope,
        projectId: en.projectId,
        trackId: en.trackId,
        sessionId: en.sessionId,
        state: paused ? "paused" : stopped ? "stopped" : "running",
        automationId,
        pendingApprovals: automationId ? (pending.get(automationId) ?? 0) : 0,
        maxPendingApprovals:
          activator?.maxPendingApprovals ??
          DEFAULT_WORKER_MAX_PENDING_APPROVALS,
      },
    });
  }
  return { found: out, withheld };
}

/**
 * The LIVE enablement this one would overlap, as the refusal to throw, or null
 * when it is free. `projectId` null = the whole space, which overlaps every
 * live project enablement of the activator; a project overlaps the space one
 * and the same project's (any track of it). Two different projects never do.
 * A SESSION enablement's things are its project's (the space's when its
 * session is unfiled), so it overlaps exactly as that project (or the space)
 * would: a worker runs once over the same things, whoever started it.
 * `sessionId` only names the asker in the refusal.
 *
 * Of several holders the one with the SMALLEST id is named: the post-write
 * settle in `enableWorker` keeps the smallest live id, so with three
 * concurrent enables (A < B < C) B must see A, not C, or A and B both stay.
 */
async function findOverlap(input: {
  playbookId: string;
  activatorKey: string;
  projectId: string | null;
  sessionId?: string | null;
  excludeRuleId?: string;
}): Promise<WorkerScopeOverlapError | null> {
  const live = (r: { id: string; meta: RuleMetadata }) =>
    !r.meta.draft && r.id !== input.excludeRuleId;
  const holders: Array<WorkerScopeOverlapError["holder"]> = [];
  for (const r of await rulesOfSeedTemplate(
    activatorSeedTemplate(input.playbookId)
  )) {
    if (r.meta.seed!.key === input.activatorKey && live(r)) {
      holders.push({
        ruleId: r.id,
        scope: "space",
        projectId: null,
        trackId: null,
        sessionId: null,
      });
    }
  }
  for (const r of await rulesOfSeedTemplate(
    workerSeedTemplate(input.playbookId)
  )) {
    const p = parseWorkerEnablementKey(r.meta.seed!.key);
    // Disjoint only when BOTH are over a project and the projects differ; a
    // holder over the space (an unfiled session's) overlaps every asker.
    if (
      !p ||
      p.activatorKey !== input.activatorKey ||
      (input.projectId !== null &&
        p.projectId !== null &&
        p.projectId !== input.projectId) ||
      !live(r)
    )
      continue;
    holders.push({
      ruleId: r.id,
      scope: p.sessionId ? "session" : "project",
      projectId: p.projectId,
      trackId: p.trackId,
      sessionId: p.sessionId,
    });
  }
  if (holders.length === 0) return null;
  const holder = holders.reduce((min, h) => (h.ruleId < min.ruleId ? h : min));
  const here = input.sessionId
    ? "this session"
    : input.projectId === null
      ? "the whole space"
      : "this project";
  return new WorkerScopeOverlapError(
    holder.scope === "space"
      ? `This worker already runs for the whole space — pause it there first, then enable it for ${here}.`
      : holder.scope === "session"
        ? `This worker already runs for a session over the same things — pause it there first, then enable it for ${here}.`
        : input.projectId === null
          ? `This worker already runs for a project — pause it there first, then run it for ${here}.`
          : holder.trackId
            ? "This worker already runs for this project, enabled by one of its tracks — a worker runs once per project."
            : "This worker already runs for this project.",
    holder
  );
}

/**
 * The overlap check for a rule door that knows only the rule — the approval
 * of an agent's enable or resume proposal (`rule/create`, `rule/update`
 * executors). `seed` is the one the replay stamps; with none, an existing
 * rule's (`ruleId`) is read. `ruleId` is also left out of the holders. A rule
 * that is not a worker's passes. Throws the overlap refusal; the caller maps
 * it.
 */
export async function assertNoWorkerOverlap(input: {
  seed?: { template: string; key: string } | null;
  ruleId?: string;
}): Promise<void> {
  let seed = input.seed ?? null;
  if (!seed && input.ruleId) {
    const [row] = await db
      .select({ metadata: skills.metadata })
      .from(skills)
      .where(
        and(eq(skills.id, input.ruleId), eq(skills.category, RULE_CATEGORY))
      )
      .limit(1);
    seed = row
      ? (readRuleMetadata(row.metadata as Record<string, unknown>)?.seed ??
        null)
      : null;
  }
  if (!seed) return;
  let target: {
    playbookId: string;
    activatorKey: string;
    projectId: string | null;
    sessionId?: string | null;
  } | null = null;
  const space = activatorSeedTemplate("");
  const project = workerSeedTemplate("");
  if (seed.template.startsWith(space)) {
    target = {
      playbookId: seed.template.slice(space.length),
      activatorKey: seed.key,
      projectId: null,
    };
  } else if (seed.template.startsWith(project)) {
    const p = parseWorkerEnablementKey(seed.key);
    if (p) {
      target = {
        playbookId: seed.template.slice(project.length),
        activatorKey: p.activatorKey,
        projectId: p.projectId,
        sessionId: p.sessionId,
      };
    }
  }
  if (!target) return;
  const overlap = await findOverlap({
    ...target,
    excludeRuleId: input.ruleId,
  });
  if (overlap) throw overlap;
}

export type EnableWorkerResult =
  | { status: "enabled"; ruleId: string; reactivated: boolean }
  | { status: "proposed"; proposalId: string }
  | { status: "denied"; reason: string };

/**
 * Enable a declared worker for ONE project (or one track, which files its
 * sessions there and enables for the track's project), or for ONE SESSION the
 * caller may write (its runs are the session's children, filed where the
 * session is). See the header for overlap and governance.
 *
 * Name the worker by its `activatorKey`, or answer "How often?" with a clock
 * (`schedule`, daily / weekly), read by the ONE `howOftenEnable`: a clock the
 * playbook declares enables that declared worker; on a playbook that works on
 * no subject (it declares none) the clock is the person's own, compiled in
 * `mode` (default `propose`: each run is asked first). Either way the rule
 * goes through the same governed rule door (an agent's enable is proposed).
 * Event workers are only ever the declared ones.
 */
export async function enableWorker(input: {
  userId: string;
  agentUserId?: string | null;
  playbookId: string;
  activatorKey?: string;
  schedule?: HowOften;
  /** A chosen clock's mode; a declared worker runs in its declared mode. */
  mode?: "run" | "propose";
  projectId?: string | null;
  trackId?: string | null;
  /** A SESSION enablement: the session that starts the worker. */
  sessionId?: string | null;
}): Promise<EnableWorkerResult> {
  const [pb] = await visiblePlaybooks({
    userId: input.userId,
    playbookId: input.playbookId,
  });
  if (!pb) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Playbook not found, or it declares no workers.",
    });
  }
  if (pb.status !== "active") {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `"${pb.name}" is not active — only a live playbook's workers can run.`,
    });
  }
  const process = readPlaybookProcess(pb.subjectProfile);
  const picked = pickWorkerToEnable(pb.name, process, input);
  const activator = picked.activator;
  const workerKey = picked.activatorKey;
  if (activator.on === "manual") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "A manual worker is a button, not a trigger — run the playbook over the project instead of enabling it.",
    });
  }

  // Filing: a session brings its own; a track names its project; a bare
  // project must be visible.
  let projectId = input.projectId ?? null;
  let trackId: string | null = null;
  let sessionId: string | null = null;
  if (input.sessionId) {
    if (input.projectId || input.trackId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "A session's worker is filed where its session is — name the session alone, without a project or goal.",
      });
    }
    const session = await loadWritableOpenSession(
      input.sessionId,
      input.userId
    );
    sessionId = session.id;
    projectId = session.projectId;
    trackId = session.projectId ? session.trackId : null;
  } else if (input.trackId) {
    const { resolveTrackFiling } = await import("../tracks/tracks-service.js");
    const filed = await resolveTrackFiling({
      trackId: input.trackId,
      projectId,
      trackStage: null,
      actor: { userId: input.userId },
    });
    projectId = filed.projectId;
    trackId = filed.trackId;
  } else if (projectId) {
    const { loadVisibleProject } =
      await import("../projects/load-visible-project.js");
    const { getDb } = await import("@synap/database");
    const project = await loadVisibleProject(
      await getDb(),
      projectId,
      input.userId
    );
    if (!project) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
    }
  }
  if (!projectId && !sessionId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Name the project (or track) to enable this worker for. Its space-wide run comes with the playbook — pause or resume that one instead.",
    });
  }

  const key = workerEnablementKey({
    activatorKey: workerKey,
    projectId,
    trackId,
    sessionId,
  });
  const subject = process.profileSlug
    ? await readSubjectProfile(process.profileSlug, pb.workspaceId)
    : { profileKind: "kind" as const, lifecycleProperty: null };
  const decl = activatorRuleDecl({
    activator,
    playbookId: pb.id,
    playbookName: pb.name,
    profileSlug: process.profileSlug,
    statusProperty: process.statusProperty,
    subject,
    defaultTimezone: await personTimeZone(db, pb.createdBy),
    scope: { projectId, trackId, parentSessionId: sessionId },
  });
  if ("error" in decl) return { status: "denied", reason: decl.error };
  if ("manual" in decl) {
    return { status: "denied", reason: "A manual worker compiles no rule." };
  }
  // Narrowed once, for the closures below. `project` null = a session
  // worker of an unfiled session: over the whole space, no project lens.
  const rule: TemplateRuleDecl = decl;
  const project: string | null = projectId;
  const ruleScope = pb.workspaceId
    ? {
        kind: "workspace" as const,
        workspaceId: pb.workspaceId,
        ...(project ? { projectId: project } : {}),
      }
    : { kind: "pod" as const, ...(project ? { projectId: project } : {}) };
  const seed = {
    template: workerSeedTemplate(pb.id),
    key,
    hash: templateRuleHash(rule),
  };
  const agent = input.agentUserId ? { agentUserId: input.agentUserId } : {};

  // Overlap: refused BEFORE anything is written, naming the holder.
  const before = await findOverlap({
    playbookId: pb.id,
    activatorKey: workerKey,
    projectId: project,
    sessionId,
  });
  if (before) throw before;

  const result = await writeEnablement();

  // Two concurrent enables can both pass the check. Close the race AFTER the
  // write, deterministically: of two live overlapping rows the one with the
  // larger id steps back (made a draft) and its caller gets the refusal, so
  // exactly one survives. No lock is held across the rule door, which commits
  // on its own connections.
  if (result.status === "enabled") {
    const after = await findOverlap({
      playbookId: pb.id,
      activatorKey: workerKey,
      projectId: project,
      sessionId,
      excludeRuleId: result.ruleId,
    });
    if (after && after.holder.ruleId < result.ruleId) {
      const back = await updateRuleGoverned({
        userId: input.userId,
        ruleId: result.ruleId,
        workspaceId: pb.workspaceId,
        intent: rule.intent,
        scope: ruleScope,
        draft: true,
        auditSource: "playbook-worker",
      });
      // A step-back that did not apply leaves this rule LIVE beside the
      // holder: never report "refused" over it.
      if (back.status !== "updated") {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `This worker overlapped another enablement and could not step back (${back.status}) — it is still running. Pause one of the two.`,
        });
      }
      throw after;
    }
  }

  async function writeEnablement(): Promise<EnableWorkerResult> {
    const same = (await rulesOfSeedTemplate(workerSeedTemplate(pb!.id))).find(
      (r) => r.meta.seed!.key === key
    );
    if (same) {
      // The same enablement, disabled earlier: turn it back on.
      const r = await updateRuleGoverned({
        userId: input.userId,
        ...agent,
        ruleId: same.id,
        workspaceId: pb!.workspaceId,
        intent: rule.intent,
        scope: same.meta.scope,
        sentence: rule.sentence,
        draft: false,
        seed,
        auditSource: "playbook-worker",
      });
      if (r.status === "updated")
        return { status: "enabled", ruleId: same.id, reactivated: true };
      if (r.status === "proposed")
        return { status: "proposed", proposalId: r.proposalId };
      return {
        status: "denied",
        reason: "reason" in r ? String(r.reason) : r.status,
      };
    }
    const r = await createRuleGoverned({
      userId: input.userId,
      ...agent,
      workspaceId: pb!.workspaceId,
      intent: rule.intent,
      scope: ruleScope,
      sentence: rule.sentence,
      seed,
      auditSource: "playbook-worker",
    });
    if (r.status === "created")
      return { status: "enabled", ruleId: r.ruleId, reactivated: false };
    if (r.status === "proposed")
      return { status: "proposed", proposalId: r.proposalId };
    return { status: "denied", reason: r.reason };
  }

  // Keep the activator links in step with what is now live.
  if (result.status === "enabled") {
    await applyPlaybookActivators({ playbookId: pb.id, userId: input.userId });
  }
  return result;
}

/**
 * The session a SESSION enablement is for: one the caller may WRITE — its
 * owner, the floor every session write door keeps (`eq(focus_sessions.user_id,
 * me)`; `recordSessionSpawn` floors the `spawned_from` edge on the same) —
 * and still open: a worker started from an ended session would never run.
 * Anything else, a malformed id included, is NOT_FOUND (never "exists but is
 * not yours").
 */
export async function loadWritableOpenSession(
  sessionId: string,
  userId: string
): Promise<{ id: string; projectId: string | null; trackId: string | null }> {
  const [row] = isUuid(sessionId)
    ? await db
        .select({
          id: focusSessions.id,
          status: focusSessions.status,
          projectId: focusSessions.projectId,
          trackId: focusSessions.trackId,
        })
        .from(focusSessions)
        .where(
          and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
        )
        .limit(1)
    : [];
  if (!row) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Session not found" });
  }
  if (isTerminalSessionStatus(row.status)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "This session has ended — a worker started from it would never run.",
    });
  }
  return { id: row.id, projectId: row.projectId, trackId: row.trackId };
}

/**
 * Which worker an enable names: the declared one of `activatorKey`, or the
 * one a "How often?" clock reads as (`howOftenEnable`, the one derivation).
 * Throws BAD_REQUEST, naming what the playbook declares, for anything else.
 */
function pickWorkerToEnable(
  playbookName: string,
  process: ReturnType<typeof readPlaybookProcess>,
  input: {
    activatorKey?: string;
    schedule?: HowOften;
    mode?: "run" | "propose";
  }
): { activatorKey: string; activator: PlaybookActivator } {
  const declared = process.activators;
  const refuse = (what: string): never => {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `"${playbookName}" declares no worker ${what}. Declared: ${declared.map((a) => activatorKey(a)).join(", ") || "none"}.`,
    });
  };
  if ((input.activatorKey === undefined) === (input.schedule === undefined)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Name the worker to enable: its activatorKey, or a schedule (daily or weekly).",
    });
  }
  if (input.schedule) {
    if (input.schedule.kind !== "daily" && input.schedule.kind !== "weekly") {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "schedule is a clock (daily or weekly); a worker on an event is enabled by its activatorKey.",
      });
    }
    const read = howOftenEnable(input.schedule, declared, {
      runsWithoutSubject: !process.profileSlug,
    });
    if (read.status === "invalid") {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "That is not a time (HH:MM, in the playbook owner's time zone) or a day (0-6).",
      });
    }
    if (read.status !== "enable") return refuse("on that schedule");
    if (read.chosen) {
      return {
        activatorKey: read.activatorKey,
        activator: {
          on: "schedule",
          cron: read.activator.cron ?? "",
          mode: input.mode ?? DEFAULT_WORKER_MODE,
        },
      };
    }
    const hit = declared.find((a) => activatorKey(a) === read.activatorKey);
    return hit
      ? { activatorKey: read.activatorKey, activator: hit }
      : refuse("on that schedule");
  }
  const key = input.activatorKey!;
  const hit = declared.find((a) => activatorKey(a) === key);
  if (hit && process.profileSlug) return { activatorKey: key, activator: hit };
  // A chosen clock named by its key (a resume, or a client that kept it).
  const chosen = chosenClockActivator({
    profileSlug: process.profileSlug,
    activatorKey: key,
    mode: input.mode ?? DEFAULT_WORKER_MODE,
  });
  return chosen ? { activatorKey: key, activator: chosen } : refuse(`"${key}"`);
}

export type SetWorkerPausedResult =
  | { status: "updated"; state: "running" | "paused" }
  | { status: "proposed"; proposalId: string }
  | { status: "denied"; reason: string };

/**
 * Pause or resume ONE enablement (space-wide or project). Pausing makes its
 * rule a draft (the automation is archived: nothing fires; sessions already
 * running finish). The activator convergence leaves a person's pause alone on
 * every later pass. Resuming recompiles through the rule door, and is refused
 * (the overlap error) when another enablement of the same worker is live over
 * the same things.
 */
export async function setWorkerPaused(input: {
  userId: string;
  agentUserId?: string | null;
  ruleId: string;
  paused: boolean;
}): Promise<SetWorkerPausedResult> {
  const workers = await listEnabledWorkers({ userId: input.userId });
  const w = workers.find((x) => x.ruleId === input.ruleId);
  if (!w) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Worker not found" });
  }
  const [pb] = await visiblePlaybooks({
    userId: input.userId,
    playbookId: w.playbookId,
  });
  const rows = await rulesOfSeedTemplate(
    w.scope === "space"
      ? activatorSeedTemplate(w.playbookId)
      : workerSeedTemplate(w.playbookId)
  );
  const row = rows.find((r) => r.id === input.ruleId)!;
  if (!input.paused) {
    const overlap = await findOverlap({
      playbookId: w.playbookId,
      activatorKey: w.activatorKey,
      projectId: w.scope === "space" ? null : w.projectId,
      sessionId: w.sessionId,
      excludeRuleId: w.ruleId,
    });
    if (overlap) throw overlap;
  }
  const r = await updateRuleGoverned({
    userId: input.userId,
    ...(input.agentUserId ? { agentUserId: input.agentUserId } : {}),
    ruleId: input.ruleId,
    workspaceId: pb?.workspaceId ?? null,
    intent: row.meta.intent,
    scope: row.meta.scope,
    draft: input.paused,
    auditSource: "playbook-worker",
    // Pausing or resuming a playbook's worker is a change to how THAT
    // playbook runs, so `playbook.update` in its space also permits it at
    // rung 0 (the key's grant): a pod app the person gave `playbook.update`
    // (Content Studio's "Runs on its own") pauses and resumes as the person,
    // while `rule.update` stays out of every key's grant. Rung 0 only: an
    // agent's press still proposes (`rule/update` is a gate door). A
    // pod-wide playbook names no space, so no named permission there.
    ...(pb?.workspaceId
      ? {
          grantNamedPermission: {
            subject: "playbook",
            action: "update",
            workspaceId: pb.workspaceId,
          },
        }
      : {}),
  });
  if (r.status === "updated") {
    await applyPlaybookActivators({
      playbookId: w.playbookId,
      userId: input.userId,
    });
    return { status: "updated", state: input.paused ? "paused" : "running" };
  }
  if (r.status === "proposed")
    return { status: "proposed", proposalId: r.proposalId };
  return {
    status: "denied",
    reason: "reason" in r ? String(r.reason) : r.status,
  };
}

// ── What an automation or a playbook serves, and how it is doing ───────────

/** A goal a worker serves, named. */
export interface ServedGoal {
  id: string;
  name: string;
}

/** The names of the goals the caller may see, in one read (their floor). */
async function visibleGoalNames(
  userId: string,
  trackIds: readonly string[]
): Promise<Map<string, string>> {
  if (trackIds.length === 0) return new Map();
  const rows = await scopedDb(AccessContext.from({ userId })).findMany<{
    id: string;
    name: string;
  }>(projectTracks, {
    where: inArray(projectTracks.id, [...new Set(trackIds)]),
    columns: { id: true, name: true },
  });
  return new Map(rows.map((r) => [r.id, r.name]));
}

/**
 * For a page of AUTOMATIONS (pod admin's inventory): the goal each one serves
 * (through its worker enablement: the rule that activates it, filed on a
 * goal) and its run health, in a fixed number of reads for the whole page.
 * An automation that serves no goal reads `goal: null`; every one gets a
 * health. `paused` is a person's pause of the automation itself.
 */
export async function automationGoalsAndHealth(input: {
  userId: string;
  automations: ReadonlyArray<{
    id: string;
    status: string;
    errorMessage: string | null;
  }>;
}): Promise<Map<string, { goal: ServedGoal | null; health: RunHealth }>> {
  const ids = input.automations.map((a) => a.id);
  const out = new Map<string, { goal: ServedGoal | null; health: RunHealth }>();
  if (ids.length === 0) return out;
  const edges = await db
    .select({ ruleId: links.fromId, automationId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "skill"),
        eq(links.toType, "automation"),
        eq(links.linkType, "activates"),
        inArray(links.toId, ids),
        liveLinkWhere()
      )
    );
  const ruleIds = [...new Set(edges.map((e) => e.ruleId))];
  const rules = ruleIds.length
    ? await db
        .select({ id: skills.id, metadata: skills.metadata })
        .from(skills)
        .where(
          and(inArray(skills.id, ruleIds), eq(skills.category, RULE_CATEGORY))
        )
    : [];
  const trackOfRule = new Map<string, string>();
  const workerTemplate = workerSeedTemplate("");
  for (const r of rules) {
    const seed = readRuleMetadata(r.metadata as Record<string, unknown>)?.seed;
    if (!seed?.template.startsWith(workerTemplate)) continue;
    const trackId = parseWorkerEnablementKey(seed.key)?.trackId;
    if (trackId) trackOfRule.set(r.id, trackId);
  }
  const trackOfAutomation = new Map<string, string>();
  for (const e of edges) {
    const t = trackOfRule.get(e.ruleId);
    if (t) trackOfAutomation.set(e.automationId, t);
  }
  const [names, runs, pending] = await Promise.all([
    visibleGoalNames(input.userId, [...trackOfAutomation.values()]),
    recentRunMarksOf(ids),
    countWorkerPendingApprovalsBulk(ids),
  ]);
  for (const a of input.automations) {
    const trackId = trackOfAutomation.get(a.id);
    const name = trackId ? names.get(trackId) : undefined;
    out.set(a.id, {
      goal: trackId && name !== undefined ? { id: trackId, name } : null,
      health: deriveRunHealth({
        paused: a.status === "paused",
        automationStatus: a.status,
        automationError: a.errorMessage,
        marks: [...(runs.get(a.id) ?? [])].reverse(),
        pendingApprovals: pending.get(a.id) ?? 0,
      }),
    });
  }
  return out;
}

/**
 * For a page of PLAYBOOKS: the goals its workers serve and how they are
 * doing — the worst of its workers' health (`goalRunHealth` order), as that
 * worker's `RunHealth`; null when it has no worker enabled. Reads: the
 * workers of the page's playbooks (`listWorkerViews`, fixed reads) and the
 * goals' names.
 */
export async function playbookGoalsAndHealth(input: {
  userId: string;
  playbookIds: readonly string[];
}): Promise<Map<string, { goals: ServedGoal[]; health: RunHealth | null }>> {
  const out = new Map<
    string,
    { goals: ServedGoal[]; health: RunHealth | null }
  >(input.playbookIds.map((id) => [id, { goals: [], health: null }]));
  if (input.playbookIds.length === 0) return out;
  const workers = await listWorkerViews({
    userId: input.userId,
    playbookIds: input.playbookIds,
  });
  const names = await visibleGoalNames(
    input.userId,
    workers.flatMap((w) => (w.trackId ? [w.trackId] : []))
  );
  for (const id of input.playbookIds) {
    const mine = workers.filter((w) => w.playbookId === id);
    if (mine.length === 0) continue;
    const worst = goalRunHealth(mine);
    const goals: ServedGoal[] = [];
    for (const w of mine) {
      const name = w.trackId ? names.get(w.trackId) : undefined;
      if (
        w.trackId &&
        name !== undefined &&
        !goals.some((g) => g.id === w.trackId)
      )
        goals.push({ id: w.trackId, name });
    }
    out.set(id, {
      goals,
      health: mine.find((w) => w.health.state === worst)?.health ?? null,
    });
  }
  return out;
}

/**
 * Each playbook's schedule (`playbookScheduleOf`), for a page of rows in one
 * read: the `schedule` a playbook read returns, in place of the retired column.
 */
export async function withPlaybookSchedules<
  R extends { id: string; schedule: unknown },
>(
  userId: string,
  rows: readonly R[]
): Promise<
  Array<Omit<R, "schedule"> & { schedule: PlaybookScheduleView | null }>
> {
  const workers =
    rows.length > 0
      ? await listEnabledWorkers({ userId, playbookIds: rows.map((r) => r.id) })
      : [];
  return rows.map((r) => ({
    ...r,
    schedule: playbookScheduleOf({
      workers: workers.filter((w) => w.playbookId === r.id),
      retired: r.schedule,
    }),
  }));
}
