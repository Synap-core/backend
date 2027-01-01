/**
 * Unified runs read layer — the spine of the runs-substrate consolidation.
 *
 * Maps the pod's several run ledgers to ONE `UnifiedRun` (see ./types) so a
 * single Runs/Activity view + the AI diagnose door read every flow the same way.
 * No new table, no migration (D3): capture runs are SYNTHESISED from the
 * `capture.graph` proposal + its `correlationId`-keyed events — the story capture
 * already emits, finally surfaced.
 *
 * Every read is USER-floored via `userVisibleWhere` (the identical predicate
 * `proposals.list` / `activity.summary` use), so no cross-workspace run leaks.
 */

import { readTrialDraft } from "../playbooks/trial-run.js";
import { stampedGuidanceOf } from "../playbooks/playbook-guidance.js";
import {
  db,
  and,
  or,
  eq,
  ne,
  isNull,
  gt,
  lt,
  asc,
  desc,
  inArray,
  lte,
  exists,
  drizzleSql,
  automations,
  automationRuns,
  playbooks,
  playbookRuns,
  focusSessions,
  proposals,
  channels,
  links,
  entities,
  messages,
  users,
  chatTurns,
  chatTurnEvents,
  ChatTurnStatus,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { DAY_MS } from "@synap-core/types/time";
import { EVENTS_EPOCH, readEvents } from "@synap/database/read-events";
import { readSessionAgentWorkAt } from "./session-work-clock.js";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import { PROPOSAL_TRACK_RUN_WINDOW } from "@synap-core/types/proposals";
import type { SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import { ProposalStatus } from "@synap/database/schema";
import {
  userVisibleWhere,
  workspaceLensWhere,
} from "../../utils/user-visible-where.js";
import { authoredByUser } from "../agent-identity-service.js";
import { accessScopeWhere } from "../../utils/project-scope.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { grantReadPredicate } from "../../access/grant-read.js";
import { AccessContext } from "../../access/index.js";
import { playbookRunTexts } from "./playbook-run-texts.js";
import { listedError, readRunContent } from "./run-content.js";
import {
  runSubjectColumn,
  runSubjectMatches,
} from "../playbooks/run-subject.js";
import { AI_DECISION, AI_PROCESSING } from "../../lib/ai-events.js";
import {
  AGENT_WRITE_EVENT_KIND,
  REFUSED_OUTCOME,
} from "../../lib/run-event-kinds.js";
import type {
  FlowType,
  RunStatus,
  UnifiedRun,
  RunActivityItem,
  UnifiedRunDetail,
  PlaybookRunDetail,
  RunProducedEntity,
  RunProposalItem,
  RunAgent,
  RunGroup,
  RunDefinitionSnapshot,
  AutomationStepActivityItem,
} from "./types.js";
import type {
  AutomationNode,
  FlowDefinition,
  RunPathTaken,
} from "@synap/database";
import {
  decodeRunCursor,
  decodeRunGroupCursor,
  encodeRunCursor,
  encodeRunGroupCursor,
  type RunGroupCursor,
} from "../../utils/keyset-cursor.js";
import { validateFlowDefinition } from "../automations/validate-flow.js";
import { CAPABILITY_RUN_PROPOSAL_TYPE } from "../proposals/proposal-class.js";
import { sessionKindWhere } from "../focus-sessions/session-kind.js";
import {
  deriveRunActivity,
  RECENT_FAILURE_WINDOW_DAYS,
  type SessionActivityWire,
} from "@synap-core/types/run-activity";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { loadSessionActivity } from "./session-activity.js";
import { messagesForReader } from "../../utils/query-channel-messages.js";
import { loadRunCostRecord } from "./run-cost-record.js";
import { withRunWhere } from "./run-where.js";
import { isQueuedBoxRunResult } from "../box-runs/box-runs.js";
import {
  isQueuedHostVerbResult,
  listHostVerbRunsForFeed,
  loadHostVerbRunDetail,
} from "../host-jobs/hosted-verbs.js";
import {
  listBoxRunsForFeed,
  loadBoxRunDetail,
} from "../box-runs/box-run-reads.js";
import {
  playbookRunStatusesReadingAs,
  runStatusOfPlaybookRun,
  runStatusOfSession,
  sessionStatusesReadingAs,
} from "./playbook-run-status.js";
import {
  CAPABILITY_RUN_EVENT_KIND,
  capabilityRunEventWhere,
  capabilityRunProposalWhere,
} from "./capability-run-where.js";
import { leaveUnreadableRequestsUnnamed } from "../proposals/record-gate.js";

const CAPTURE_PROPOSAL_TYPE = "capture.graph";

const logger = createLogger({ module: "runs" });

/**
 * `lastActivityAt` of the runs read off a session: the later of the session's
 * `updated_at` (every real step touches it) and its agent's own Working clock
 * (`readSessionAgentWorkAt`, the clock the reapers read: a lane that only
 * reports in its room never moves `updated_at`, #1383). Read in ONE batched
 * pass APART from the list's own select, so a failed clock read never fails
 * the list. A failed read is UNMEASURED: `null` for those runs, never
 * `updated_at` alone. A row whose session is not joined (`id` null: a
 * colleague's run, decision D1) reads `null`, as before.
 */
async function sessionLastActivity(
  sessions: ReadonlyArray<{ id: string | null; updatedAt: Date | null }>
): Promise<(id: string | null) => Date | null> {
  const ids = [
    ...new Set(sessions.map((s) => s.id).filter((id): id is string => !!id)),
  ];
  const touched = new Map<string, Date | null>();
  for (const s of sessions) if (s.id) touched.set(s.id, s.updatedAt);
  let work: Map<string, Date | null>;
  try {
    work = await readSessionAgentWorkAt(ids);
  } catch (err) {
    logger.warn(
      { err, sessions: ids.length },
      "session work clock read failed: lastActivityAt unmeasured"
    );
    return () => null;
  }
  return (id) => {
    if (!id) return null;
    const times = [touched.get(id), work.get(id)].filter(
      (t): t is Date => t instanceof Date
    );
    return times.length
      ? new Date(Math.max(...times.map((t) => t.getTime())))
      : null;
  };
}
/* `CAPABILITY_RUN_PROPOSAL_TYPE` (the agnostic-capability last-mile executor's
 * `proposals.proposalType`) is imported from `../proposals/proposal-class.js` —
 * the module that classifies on it. A private copy here was one of four. */
/* `CAPABILITY_RUN_EVENT_KIND` and the two capability-run WHERE builders live in
 * `./capability-run-where.ts`, shared with `focusSessions.usage`. */

/**
 * Newest-first comparator for the unified feed — TOLERANT OF A MISSING DATE.
 *
 * `UnifiedRun.startedAt` is declared `Date` (non-optional), but this feed is a
 * UNION over six independently-mapped ledgers, and each mapper reads a different
 * source column (`startedAt`, `createdAt`, an event `timestamp`, …). A mapper
 * that reads a column its row does not carry yields `undefined` at runtime while
 * still typechecking — and the previous `b.startedAt.getTime()` then threw
 * `Cannot read properties of undefined (reading 'getTime')` INSIDE `Array.sort`,
 * taking down the ENTIRE runs feed because ONE row of one ledger was malformed.
 *
 * A union feed must degrade per-row, never per-request: an undateable run sorts
 * last instead of erasing every other run. This is deliberately NOT a silent
 * `?? new Date()` — fabricating "now" would rank a broken row FIRST, which is
 * the opposite of honest.
 */
function byStartedAtDesc(
  a: { startedAt?: Date | null },
  b: { startedAt?: Date | null }
): number {
  const at = a.startedAt?.getTime?.() ?? -Infinity;
  const bt = b.startedAt?.getTime?.() ?? -Infinity;
  return bt - at;
}

/**
 * A capability run's output (`proposal.data.runResult`) can be arbitrarily large
 * (a provider list, a full API envelope). Pass it through the RunDetail's
 * `outputSummary` verbatim when small; otherwise a truncated preview + a flag so
 * a huge payload never bloats the detail response.
 */
/** The slim summary a mirror read's `capability_run` event carries instead of a payload. */

/**
 * A capability run that only QUEUED work on a computer (a box script, a hosted
 * verb): its own row (box run, host job) is the run, so the proposal or event
 * that queued it is not listed a second time as a "completed" run.
 */
function isQueuedRun(result: unknown): boolean {
  return isQueuedBoxRunResult(result) || isQueuedHostVerbResult(result);
}

export function isSlimRunSummary(
  value: unknown
): value is { itemCount: number | null; bytes: number } {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    (v.itemCount === null || typeof v.itemCount === "number") &&
    typeof v.bytes === "number"
  );
}

function boundRunResult(runResult: unknown): unknown {
  if (runResult === undefined || runResult === null) return null;
  const json = JSON.stringify(runResult);
  if (json.length <= 8000) return runResult;
  return { truncated: true, preview: json.slice(0, 8000) };
}

/**
 * Server-side scope — narrows the feed to a lens WITHIN the user floor, so the
 * Activity telescope's altitudes (workspace / project / entity-focus) filter at
 * the DB instead of client-side over one page. Each is applied only where the
 * ledger carries the column (automation runs have no project/subject → they are
 * excluded when project/entity scope is set; see listRuns).
 */
export interface RunScope {
  workspaceId?: string;
  projectId?: string;
  /** Entity-focus: runs about / touching this entity. */
  subjectEntityId?: string;
  /**
   * SESSION lens — "every run that happened inside this focus session".
   *
   * The data has always landed, on two INDEXED columns, and no reader asked for
   * it: a PROPOSED capability run stamps `proposals.session_id`
   * (`proposals_session_id_idx`), and a DIRECT run — which has no proposal row —
   * stamps `events.session_id` (`idx_events_session_id`, partial on
   * `session_id IS NOT NULL`). Both branches of `listCapabilityRuns` filter on
   * it, so the answer spans both paths.
   *
   * SCOPE OF THE LENS, measured: only the `capability` ledger honours it today.
   * Every other ledger (automation / playbook / capture / session / agent_write
   * / chat) carries no session key its rows can be filtered by, so `listRuns`
   * EXCLUDES them when this is set rather than returning their rows unfiltered —
   * the same "a ledger that cannot answer contributes nothing" rule the `status`
   * filter uses. Returning an unfiltered automation run under a session lens
   * would be a confident wrong answer; contributing nothing is a true partial
   * one. Widening the lens means teaching a ledger the filter, not deleting the
   * exclusion.
   */
  sessionId?: string;
}

/**
 * What a ledger adapter reads: the caller's lens plus the page bound the
 * keyset-paginated feed (`listRunsPage`) pushes down. Internal — the router's
 * `scope` schema cannot carry `startedBefore`; only a decoded cursor sets it.
 */
type LedgerScope = RunScope & {
  /** Only runs whose start column is strictly before this instant. */
  startedBefore?: Date;
  /** The tool lens, from `ListRunsInput.skillIds`. */
  skillIds?: readonly string[];
  /** The oldest event the events-backed feeds read, from `ListRunsInput.since`. */
  since?: Date;
};

/**
 * How far back the events-backed feeds (direct capability runs, refused agent
 * writes) look by default (founder decision 3ecea0df). A page that carries a
 * cursor looks this far back from the cursor, so paging walks back through
 * older history. `ListRunsInput.since` overrides it.
 */
export const RUNS_FEED_WINDOW_MS = 30 * DAY_MS;

/**
 * How much earlier than a run's own start its events are still read: the
 * detail of one run reads the events of its correlation id from there.
 */
export const RUN_DETAIL_LEAD_MS = DAY_MS;

/**
 * The lower bound of an events-backed FEED read. An exact-run lookup has no
 * start to anchor on, so it keeps reading all history.
 */
function eventsFeedSince(scope: LedgerScope, exactRunId?: string): Date {
  if (scope.since) return scope.since;
  if (exactRunId)
    return EVENTS_EPOCH; /* read-guard: a run id carries no date, so no window can anchor */
  // The floor is the feed's horizon, anchored to NOW and never to the page
  // cursor: the cursor is only an upper bound (`startedBefore`). Anchoring the
  // floor to the cursor would skip the events between an older table-ledger
  // row that ends a page and `now - window`.
  return new Date(Date.now() - RUNS_FEED_WINDOW_MS);
}

/** The lower bound of reading the events of ONE run whose start is known. */
function runDetailSince(run: { startedAt?: Date | null }): Date {
  const at = run.startedAt?.getTime?.();
  return at === undefined || Number.isNaN(at)
    ? EVENTS_EPOCH /* read-guard: the run has no usable start */
    : new Date(at - RUN_DETAIL_LEAD_MS);
}

/** `col < startedBefore`, or nothing when the feed is not paging. */
function startedBeforeWhere(
  col: AnyPgColumn,
  scope: LedgerScope
): SQL | undefined {
  return scope.startedBefore ? lt(col, scope.startedBefore) : undefined;
}

export interface ListRunsInput {
  userId: string;
  /** Restrict to one ledger; omit for the merged cross-flow feed. */
  flowType?: FlowType;
  /** Restrict to one flow's runs (automationId / playbookId). */
  flowId?: string;
  /**
   * TOOL lens — the runs of these skills: one skill's, or a capability's
   * actions' (`tool-lens.ts` resolves a capability to its member skills).
   * Like the session lens, only the `capability` ledger can answer it (its
   * proposals, direct-run events and box runs name their skill); every other
   * ledger is EXCLUDED rather than returned unfiltered. An empty list matches
   * nothing. Not a `RunScope` key: a door takes a tool's id
   * (`scope.capabilityId` / `scope.skillId` on tRPC `runs.list`) and
   * resolves it, never a list of skill ids from the caller.
   */
  skillIds?: readonly string[];
  /** Narrow to a workspace / project / entity lens (within the user floor). */
  scope?: RunScope;
  /**
   * Filter to one lifecycle status, pushed down into EACH ledger's own vocabulary
   * (so "Running" is a DB predicate, not a client filter over a truncated page —
   * the runs-feed truncation bug). A ledger that cannot produce the requested
   * status contributes nothing. Omit for all statuses.
   */
  status?: RunStatus;
  /**
   * The oldest instant the events-backed feeds (direct capability runs,
   * refused agent writes) read. Omit for the default window
   * (`RUNS_FEED_WINDOW_MS` back from now, on every page). Pass an
   * older date to widen it. The other ledgers read their own tables and
   * ignore it.
   */
  since?: Date;
  /** Per-flow cap before the merge; the merged result is also capped. */
  limit?: number;
  /**
   * Honour the session roster branch (`sessionReadableWhere`): a HUMAN door
   * passes `rosterReadFor(ctx)`. Default false — owner-only session reads.
   */
  roster?: boolean;
}

// ── Status-filter mappers (normalised RunStatus → each ledger's own vocabulary) ─
// Each returns the concrete column values matching the normalised filter; an
// EMPTY array means the ledger can never produce that status (skip the query).
// Sessions and playbook runs have a declaration: their reading and their
// filter both come from it (`./playbook-run-status.ts`).

type AutomationRunStatus =
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped"
  | "blocked_by_policy"
  | "waiting_on_you";
function automationStatusValues(status: RunStatus): AutomationRunStatus[] {
  switch (status) {
    case "running":
    case "completed":
    case "failed":
    case "cancelled":
    case "skipped":
    case "blocked_by_policy":
    case "waiting_on_you":
      return [status];
    case "proposed":
    case "paused":
    case "queued":
    case "blocked":
      return []; // automation_runs has none of these
  }
}

type ChatTurnStatusValue =
  | typeof ChatTurnStatus.RUNNING
  | typeof ChatTurnStatus.COMPLETED
  | typeof ChatTurnStatus.FAILED
  | typeof ChatTurnStatus.CANCELLED;

function chatRunStatus(s: string): RunStatus {
  switch (s) {
    case ChatTurnStatus.COMPLETED:
      return "completed";
    case ChatTurnStatus.FAILED:
      return "failed";
    case ChatTurnStatus.CANCELLED:
      return "cancelled";
    case ChatTurnStatus.RUNNING:
    default:
      return "running";
  }
}

function chatStatusValues(status: RunStatus): ChatTurnStatusValue[] {
  switch (status) {
    case "running":
      return [ChatTurnStatus.RUNNING];
    case "completed":
      return [ChatTurnStatus.COMPLETED];
    case "failed":
      return [ChatTurnStatus.FAILED];
    case "cancelled":
      return [ChatTurnStatus.CANCELLED];
    case "proposed":
    case "skipped":
    case "blocked_by_policy":
    case "waiting_on_you":
    case "paused":
    case "queued":
    case "blocked":
      return []; // chat_turns has none of these
  }
}

// ── Per-ledger adapters (list) ───────────────────────────────────────────────

async function listAutomationRuns(
  userId: string,
  flowId: string | undefined,
  scope: LedgerScope,
  limit: number,
  status?: RunStatus,
  exactRunId?: string
): Promise<UnifiedRun[]> {
  const statusValues = status ? automationStatusValues(status) : null;
  if (statusValues && statusValues.length === 0) return [];
  const rows = await db
    .select({
      id: automationRuns.id,
      automationId: automationRuns.automationId,
      flowName: automations.name,
      status: automationRuns.status,
      startedAt: automationRuns.startedAt,
      completedAt: automationRuns.completedAt,
      workspaceId: automationRuns.workspaceId,
      subjectEntityId: automationRuns.subjectEntityId,
      error: automationRuns.errorMessage,
      stopReason: automationRuns.stopReason,
      triggeredBy: automationRuns.triggeredBy,
      stepsCompleted: automationRuns.stepsCompleted,
      stepsFailed: automationRuns.stepsFailed,
      // NULL snapshot → NULL version (tolerant); ::int for a numeric field.
      definitionVersion: drizzleSql<
        number | null
      >`(${automationRuns.definitionSnapshot}->>'version')::int`,
      // The automation's ONE durable run channel (runs-substrate rule) — same
      // for every run of this automation, bound via contextObjectId.
      channelId: channels.id,
      replayOf: automationRuns.replayOf,
    })
    .from(automationRuns)
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .leftJoin(
      channels,
      and(
        eq(channels.contextObjectType, "automation"),
        eq(channels.contextObjectId, automationRuns.automationId)
      )
    )
    .where(
      and(
        userVisibleWhere(automationRuns.workspaceId, userId),
        exactRunId ? eq(automationRuns.id, exactRunId) : undefined,
        flowId ? eq(automationRuns.automationId, flowId) : undefined,
        scope.workspaceId
          ? eq(automationRuns.workspaceId, scope.workspaceId)
          : undefined,
        scope.subjectEntityId
          ? eq(automationRuns.subjectEntityId, scope.subjectEntityId)
          : undefined,
        statusValues ? inArray(automationRuns.status, statusValues) : undefined,
        startedBeforeWhere(automationRuns.startedAt, scope)
      )
    )
    .orderBy(desc(automationRuns.startedAt))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id,
    flowType: "automation" as const,
    flowId: r.automationId,
    flowName: r.flowName ?? "Automation",
    status: r.status as RunStatus,
    startedAt: r.startedAt,
    completedAt: r.completedAt ?? null,
    // `automation_runs` has no updated_at, and the step-level activity that
    // would stand in for one cannot distinguish a hang from a legitimately
    // delay-suspended run (a delay node can wait DAYS — see
    // `RUN_NOT_DELAY_SUSPENDED`). Reporting UNKNOWN is the honest answer;
    // automation hangs are covered by `automation-run-reaper` instead, which
    // force-fails an orphan within 45min and thereby surfaces it under
    // `failed_flows`, delay-exemption and all.
    lastActivityAt: null,
    workspaceId: r.workspaceId ?? null,
    projectId: null,
    subjectEntityId: r.subjectEntityId ?? null,
    channelId: r.channelId ?? null,
    correlationId: null,
    replayOf: r.replayOf ?? null,
    // Run content: `getRun` gives it, by the reader's rights.
    summary: null,
    error: listedError(r.error) ?? null,
    stopReason: r.stopReason ?? null,
    triggeredBy: r.triggeredBy ?? null,
    stepsCompleted: r.stepsCompleted ?? null,
    stepsFailed: r.stepsFailed ?? null,
    definitionVersion: r.definitionVersion ?? null,
  }));
}

/**
 * A playbook's runs, newest first: ONE definition, "a run of playbook P is a
 * session that follows P as a run". Two halves, each one bounded query, run
 * together, merged and cut to `limit`, then ONE work-clock read:
 *   1. its `playbook_runs` rows (a dispatched run, a followed session: the
 *      ledger row is written with the session, `followPlaybook`);
 *   2. a RUN session bound to P (`focus_sessions.playbook_id`) with NO
 *      `playbook_runs` row: a door minted it following P by id, as the import
 *      door does with the pod's Import playbook
 *      (`services/import/import-playbook.ts`, intake waves 3+6). Listed under
 *      its session id. Before, such a run was in NEITHER ledger (the session
 *      ledger lists only `work` sessions), while the process read counted it
 *      open or done (`services/playbooks/process-read.ts`).
 * NOT here: the per-playbook GROUP aggregates (`groupPlaybookRuns`: counts,
 * durations, failures) stay over `playbook_runs` only.
 */
async function listPlaybookRuns(
  userId: string,
  flowId: string | undefined,
  scope: LedgerScope,
  limit: number,
  status?: RunStatus,
  exactRunId?: string,
  roster = false
): Promise<UnifiedRun[]> {
  const [ledger, sessionBound] = await Promise.all([
    playbookLedgerRunRows(
      userId,
      flowId,
      scope,
      limit,
      status,
      exactRunId,
      roster
    ),
    playbookSessionBoundRunRows(
      userId,
      flowId,
      scope,
      limit,
      status,
      exactRunId,
      roster
    ),
  ]);
  return withPlaybookRunClock(
    [...ledger, ...sessionBound]
      .sort((a, b) => byStartedAtDesc(a.run, b.run))
      .slice(0, limit)
  );
}

/** A playbook run before its work clock is read, with the session it reads it from. */
interface PlaybookRunRow {
  run: UnifiedRun;
  sessionId: string | null;
  sessionUpdatedAt: Date | null;
}

/** Fill each run's `lastActivityAt` from ONE batched work-clock read. */
async function withPlaybookRunClock(
  rows: readonly PlaybookRunRow[]
): Promise<UnifiedRun[]> {
  const lastActivityOf = await sessionLastActivity(
    rows.map((r) => ({ id: r.sessionId, updatedAt: r.sessionUpdatedAt }))
  );
  return rows.map((r) => ({
    ...r.run,
    lastActivityAt: lastActivityOf(r.sessionId),
  }));
}

/** Half 2 of {@link listPlaybookRuns}: a run session bound to the playbook with no ledger row. */
// SESSION-KIND-LENS-EXEMPT: a ledger half returning UnifiedRun rows, narrowed by the shared `sessionKindWhere("run")`.
async function playbookSessionBoundRunRows(
  userId: string,
  flowId: string | undefined,
  scope: LedgerScope,
  limit: number,
  status?: RunStatus,
  exactRunId?: string,
  roster = false
): Promise<PlaybookRunRow[]> {
  const statusValues = status ? sessionStatusesReadingAs(status) : null;
  if (statusValues && statusValues.length === 0) return [];
  const rows = await db
    .select({
      id: focusSessions.id,
      playbookId: focusSessions.playbookId,
      flowName: playbooks.name,
      status: focusSessions.status,
      startedAt: focusSessions.startedAt,
      closedAt: focusSessions.closedAt,
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
      subjectEntityId: focusSessions.subjectEntityId,
      channelId: focusSessions.channelId,
      sessionUpdatedAt: focusSessions.updatedAt,
    })
    .from(focusSessions)
    .innerJoin(playbooks, eq(playbooks.id, focusSessions.playbookId))
    .where(
      and(
        // The ONE session read rule (decision D1), as the session ledger.
        sessionReadableWhere({ userId, roster }),
        // A run session: a `work` session that follows a playbook is the
        // session ledger's (and carries a ledger row), never listed twice.
        sessionKindWhere("run"),
        ne(focusSessions.status, "scheduled"),
        // An automation's session is its automation run (that ledger).
        drizzleSql`NOT (${focusSessions.metadata} ? 'automationRunId' OR ${focusSessions.metadata} ? 'automationId')`,
        drizzleSql`NOT EXISTS (
          SELECT 1 FROM playbook_runs pr WHERE pr.session_id = ${focusSessions.id}
        )`,
        exactRunId ? eq(focusSessions.id, exactRunId) : undefined,
        flowId ? eq(focusSessions.playbookId, flowId) : undefined,
        scope.workspaceId
          ? eq(focusSessions.workspaceId, scope.workspaceId)
          : undefined,
        scope.projectId
          ? eq(focusSessions.projectId, scope.projectId)
          : undefined,
        scope.subjectEntityId
          ? eq(focusSessions.subjectEntityId, scope.subjectEntityId)
          : undefined,
        statusValues ? inArray(focusSessions.status, statusValues) : undefined,
        startedBeforeWhere(focusSessions.startedAt, scope)
      )
    )
    .orderBy(desc(focusSessions.startedAt))
    .limit(limit);

  return rows.map((r) => ({
    sessionId: r.id,
    sessionUpdatedAt: r.sessionUpdatedAt,
    run: {
      id: r.id,
      flowType: "playbook" as const,
      flowId: r.playbookId ?? null,
      flowName: r.flowName ?? "Playbook",
      status: runStatusOfSession(r.status),
      startedAt: r.startedAt,
      completedAt: r.closedAt ?? null,
      lastActivityAt: null,
      workspaceId: r.workspaceId ?? null,
      projectId: r.projectId ?? null,
      subjectEntityId: r.subjectEntityId ?? null,
      channelId: r.channelId ?? null,
      correlationId: null,
      replayOf: null,
      summary: null,
      error: null,
      stopReason: null,
      triggeredBy: null,
      stepsCompleted: null,
      stepsFailed: null,
      definitionVersion: null,
    },
  }));
}

/** Half 1 of {@link listPlaybookRuns}: the `playbook_runs` ledger. */
async function playbookLedgerRunRows(
  userId: string,
  flowId: string | undefined,
  scope: LedgerScope,
  limit: number,
  status?: RunStatus,
  exactRunId?: string,
  roster = false
): Promise<PlaybookRunRow[]> {
  const statusValues = status ? playbookRunStatusesReadingAs(status) : null;
  if (statusValues && statusValues.length === 0) return [];
  const rows = await db
    .select({
      id: playbookRuns.id,
      playbookId: playbookRuns.playbookId,
      flowName: playbooks.name,
      status: playbookRuns.status,
      startedAt: playbookRuns.startedAt,
      completedAt: playbookRuns.completedAt,
      workspaceId: playbookRuns.workspaceId,
      // The run's own words: only to who may read its session.
      ...playbookRunTexts(userId),
      stopReason: playbookRuns.stopReason,
      // The run's room lives on its session (playbook → 1 channel per run).
      channelId: focusSessions.channelId,
      // A one-shot run's subject is on its record, its creator's alone:
      // another member's one-shot run names no subject (`run-subject.ts`).
      subjectEntityId: runSubjectColumn(userId),
      projectId: focusSessions.projectId,
      // Progress signal: `playbook_runs` has no updated_at, so "actively
      // worked" is read off the linked session — the SAME signal
      // `playbook-run-reaper` uses to decide a run is orphaned: its
      // `updated_at`, or its agent's Working clock (`sessionLastActivity`,
      // #1383). One signal, two consumers (it reports, the reaper acts),
      // never two definitions. NULL when the session is not joined.
      sessionId: focusSessions.id,
      sessionUpdatedAt: focusSessions.updatedAt,
      replayOf: playbookRuns.replayOf,
      // NULL snapshot → NULL version (tolerant); ::int for a numeric field.
      definitionVersion: drizzleSql<
        number | null
      >`(${playbookRuns.definitionSnapshot}->>'version')::int`,
    })
    .from(playbookRuns)
    .innerJoin(playbooks, eq(playbooks.id, playbookRuns.playbookId))
    // The session half is joined ONLY when the viewer may read that session
    // (`sessionReadableWhere`, decision D1): a colleague's run keeps its own
    // workspace-floored row (flow name, status, summary) but its session's
    // room / project / subject / activity come back NULL — never a door into a
    // session they cannot open. A project/subject lens then drops such a run
    // too, so the filter cannot be used as an oracle for where it was filed.
    .leftJoin(
      focusSessions,
      and(
        eq(focusSessions.id, playbookRuns.sessionId),
        sessionReadableWhere({ userId, roster })
      )
    )
    .where(
      and(
        userVisibleWhere(playbookRuns.workspaceId, userId),
        // The key's grant (`playbook` subject; absent for an unfenced caller):
        // the run row names the playbook and carries its summary, so the
        // session half's own readability (the join above) is not enough.
        grantReadPredicate(playbookRuns),
        exactRunId ? eq(playbookRuns.id, exactRunId) : undefined,
        flowId ? eq(playbookRuns.playbookId, flowId) : undefined,
        scope.workspaceId
          ? eq(playbookRuns.workspaceId, scope.workspaceId)
          : undefined,
        scope.projectId
          ? eq(focusSessions.projectId, scope.projectId)
          : undefined,
        // A one-shot run counts only for its creator: the lens is no oracle
        // for what a colleague drafted about (`run-subject.ts`).
        scope.subjectEntityId
          ? runSubjectMatches(scope.subjectEntityId, userId)
          : undefined,
        statusValues ? inArray(playbookRuns.status, statusValues) : undefined,
        startedBeforeWhere(playbookRuns.startedAt, scope)
      )
    )
    .orderBy(desc(playbookRuns.startedAt))
    .limit(limit);

  return rows.map((r) => ({
    sessionId: r.sessionId,
    sessionUpdatedAt: r.sessionUpdatedAt,
    run: {
      id: r.id,
      flowType: "playbook" as const,
      flowId: r.playbookId,
      flowName: r.flowName ?? "Playbook",
      status: runStatusOfPlaybookRun(r.status),
      startedAt: r.startedAt,
      completedAt: r.completedAt ?? null,
      lastActivityAt: null,
      workspaceId: r.workspaceId ?? null,
      projectId: r.projectId ?? null,
      subjectEntityId: r.subjectEntityId ?? null,
      channelId: r.channelId ?? null,
      correlationId: null,
      replayOf: r.replayOf ?? null,
      summary: r.summary ?? null,
      error: r.error ?? null,
      stopReason: r.stopReason ?? null,
      triggeredBy: null,
      stepsCompleted: null,
      stepsFailed: null,
      definitionVersion: r.definitionVersion ?? null,
    },
  }));
}

async function listCaptureRuns(
  userId: string,
  scope: LedgerScope,
  limit: number,
  status?: RunStatus,
  exactRunId?: string
): Promise<UnifiedRun[]> {
  // Capture runs are always "completed"; any other status filter excludes them.
  if (status && status !== "completed") return [];
  // A capture run = one auto-approved `capture.graph` proposal. Its correlationId
  // (== the captureId) is the join key that also groups its ai_decision +
  // capture_trace events (surfaced in getRun's activity).
  const rows = await db
    .select({
      id: proposals.id,
      correlationId: proposals.correlationId,
      status: proposals.status,
      createdAt: proposals.createdAt,
      reviewedAt: proposals.reviewedAt,
      workspaceId: proposals.workspaceId,
      projectId: proposals.projectId,
      data: proposals.data,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.proposalType, CAPTURE_PROPOSAL_TYPE),
        userVisibleWhere(proposals.workspaceId, userId),
        exactRunId
          ? or(
              eq(proposals.correlationId, exactRunId),
              eq(proposals.id, exactRunId)
            )
          : undefined,
        scope.workspaceId
          ? eq(proposals.workspaceId, scope.workspaceId)
          : undefined,
        scope.projectId ? eq(proposals.projectId, scope.projectId) : undefined,
        // Entity-focus: captures that materialized this entity (any of the
        // produced ids, not just the primary). JSONB containment on the array.
        scope.subjectEntityId
          ? drizzleSql`${proposals.data}->'materialized'->'entityIds' @> ${JSON.stringify(
              [scope.subjectEntityId]
            )}::jsonb`
          : undefined,
        startedBeforeWhere(proposals.createdAt, scope)
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(limit);

  // A run that is a request names no record the viewer may not read.
  const wordsOf = new Map(
    (await leaveUnreadableRequestsUnnamed(rows, { userId })).map((r) => [
      r.id,
      (r.data ?? {}) as Record<string, unknown>,
    ])
  );
  return rows.map((r) => {
    const data = (r.data ?? {}) as Record<string, unknown>;
    const materialized = (data.materialized ?? {}) as {
      entityIds?: unknown;
    };
    const firstEntity = Array.isArray(materialized.entityIds)
      ? (materialized.entityIds[0] as string | undefined)
      : undefined;
    return {
      // The captureId is the run's identity — fall back to the row id.
      id: r.correlationId ?? r.id,
      flowType: "capture" as const,
      flowId: null,
      flowName: "Capture",
      // An auto-approved capture write is done; traces (if any) surface as
      // activity warnings, not a failed status.
      status: "completed" as const,
      startedAt: r.createdAt,
      completedAt: r.reviewedAt ?? r.createdAt,
      // Synthesised from a terminal proposal — a capture run is never "running",
      // so there is nothing for a progress signal to watch.
      lastActivityAt: null,
      workspaceId: r.workspaceId ?? null,
      projectId: r.projectId ?? null,
      subjectEntityId: firstEntity ?? null,
      channelId: null,
      correlationId: r.correlationId ?? null,
      replayOf: null,
      summary:
        typeof wordsOf.get(r.id)?.summary === "string"
          ? (wordsOf.get(r.id)!.summary as string)
          : null,
      error: null,
      stopReason: null,
      triggeredBy: null,
      stepsCompleted: null,
      stepsFailed: null,
      definitionVersion: null,
    };
  });
}

/** Map a `capability.run` proposal's ProposalStatus to the unified RunStatus. */
function capabilityRunStatus(status: string): RunStatus {
  switch (status) {
    case ProposalStatus.PENDING:
      return "proposed";
    case ProposalStatus.APPROVED:
    case ProposalStatus.AUTO_APPROVED:
      return "completed";
    case ProposalStatus.APPROVAL_FAILED:
      return "failed";
    case ProposalStatus.REJECTED:
    case ProposalStatus.WITHDRAWN:
    case ProposalStatus.REVERTED:
      return "cancelled";
    default:
      return "proposed";
  }
}

/**
 * A capability run = one `capability.run` proposal (Workstream 1's agnostic
 * capability last-mile — approve-executors.ts's `capability.run` executor).
 * Mirrors `listCaptureRuns`: the executor stamps `correlationId` on approval,
 * which is the join key for the run's `ai_decision`-keyed timeline (see
 * getRun's "capability" branch below). Has no `flowId`/channel, exactly like
 * capture (an ad-hoc, non-grouped run).
 */
async function listCapabilityRuns(
  userId: string,
  scope: LedgerScope,
  limit: number,
  status?: RunStatus,
  exactRunId?: string
): Promise<UnifiedRun[]> {
  // CAVEAT 2 — `sessionId` + `projectId` is INCOHERENT, and its silent form is
  // the exact class this repo has shipped four times. `events` carries no
  // project column, so the DIRECT-run branch below is skipped wholesale under a
  // project scope; combined with a session lens that would drop EVERY
  // ungoverned/owner-bypass run in the session while still returning the
  // proposal-backed ones — a half-answer indistinguishable from a whole one.
  // A session already pins its own project, so the combination adds nothing a
  // caller needs. Make it LOUD rather than lossy: `sessionId` is a new field,
  // so no existing caller can reach this, and a future one learns at the first
  // call instead of from a wrong screen.
  if (scope.sessionId && scope.projectId) {
    throw new Error(
      "RunScope: `sessionId` and `projectId` cannot be combined — `events` has no project column, so a session lens under a project scope would silently drop every direct (non-proposal) capability run. Pass one or the other."
    );
  }

  // No entity-subject linkage exists for a capability run (unlike capture's
  // materialized entityIds) — an entity-focused scope has nothing to match.
  //
  // CAVEAT 1 — precedence with `sessionId` is INTERSECTION, deliberately, like
  // every other RunScope field: the scope fields AND together, they do not
  // override one another. "Capability runs in session X that touch entity Y" is
  // genuinely empty, because a capability run has no entity subject at all —
  // not because the session lens lost to the entity lens. `subjectEntityId`
  // therefore still short-circuits with `sessionId` set, and that empty is
  // TRUE, not a swallow.
  if (scope.subjectEntityId) return [];

  const rows = await db
    .select({
      id: proposals.id,
      correlationId: proposals.correlationId,
      status: proposals.status,
      createdAt: proposals.createdAt,
      reviewedAt: proposals.reviewedAt,
      workspaceId: proposals.workspaceId,
      projectId: proposals.projectId,
      data: proposals.data,
    })
    .from(proposals)
    .where(
      // The ONE predicate `focusSessions.usage` also reads — see
      // `./capability-run-where.ts`.
      and(
        capabilityRunProposalWhere(userId, {
          exactRunId,
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          sessionId: scope.sessionId,
          skillIds: scope.skillIds,
        }),
        startedBeforeWhere(proposals.createdAt, scope)
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(limit);

  // A run that is a request names no record the viewer may not read.
  const wordsOf = new Map(
    (await leaveUnreadableRequestsUnnamed(rows, { userId })).map((r) => [
      r.id,
      (r.data ?? {}) as Record<string, unknown>,
    ])
  );
  // An approved run of a BOX skill only QUEUED it: the box run row below is
  // that run (its live status, log and files), so the proposal is not listed
  // a second time as a "completed" run.
  const proposalRuns: UnifiedRun[] = rows
    .filter(
      (r) => !isQueuedRun(((r.data ?? {}) as Record<string, unknown>).runResult)
    )
    .map((r) => {
      const data = (r.data ?? {}) as Record<string, unknown>;
      return {
        id: r.id,
        flowType: "capability" as const,
        flowId: null,
        flowName:
          typeof data.verbId === "string" && data.verbId
            ? data.verbId
            : typeof data.skillId === "string"
              ? data.skillId
              : "Capability",
        status: capabilityRunStatus(r.status),
        startedAt: r.createdAt,
        completedAt: r.reviewedAt ?? null,
        // Synthesised from a proposal row — no per-run progress column exists.
        lastActivityAt: null,
        workspaceId: r.workspaceId ?? null,
        projectId: r.projectId ?? null,
        subjectEntityId: null,
        channelId: null,
        correlationId: r.correlationId ?? null,
        replayOf: null,
        // The executor stores the run output in `data.runResult` on approval;
        // surface a compact one-line form so the Activity feed shows the result
        // (mirrors capture's `data.summary`), not a blank row.
        summary:
          wordsOf.get(r.id)?.runResult !== undefined
            ? `Result: ${JSON.stringify(wordsOf.get(r.id)!.runResult).slice(0, 200)}`
            : null,
        error: null,
        stopReason: null,
        triggeredBy: null,
        stepsCompleted: null,
        stepsFailed: null,
        definitionVersion: null,
      };
    });

  // DIRECT runs — a capability executed via the door WITHOUT a proposal
  // (owner-bypass / read-only builtin / governance-auto-granted agent) emits a
  // `capability_run` ai_decision event keyed by correlationId but has NO
  // proposal row. Synthesise a run from that event so direct runs are observable
  // too. Events carry no project column (workspace lives in `data.workspaceId`),
  // so a project-scoped feed excludes them; user-floored on `events.userId`.
  const eventRuns: UnifiedRun[] = scope.projectId
    ? []
    : await (async () => {
        const eventRows = await readEvents(
          { since: eventsFeedSince(scope, exactRunId) },
          (ev) =>
            db
              .select({
                id: ev.c.id,
                correlationId: ev.c.correlationId,
                timestamp: ev.c.timestamp,
                data: ev.c.data,
              })
              .from(ev.from)
              .where(
                and(
                  ev.where,
                  capabilityRunEventWhere(userId, {
                    exactRunId,
                    workspaceId: scope.workspaceId,
                    sessionId: scope.sessionId,
                    skillIds: scope.skillIds,
                  }),
                  startedBeforeWhere(ev.c.timestamp, scope)
                )
              )
              .orderBy(desc(ev.c.timestamp))
              .limit(limit)
        );
        return (
          eventRows
            // A direct box run's event records only that it was QUEUED; the
            // box run row is the run (see the proposal filter above).
            .filter(
              (e) =>
                !isQueuedRun(
                  ((e.data ?? {}) as Record<string, unknown>).runResult
                )
            )
            .map((e) => {
              const data = (e.data ?? {}) as Record<string, unknown>;
              const runResult = data.runResult;
              // A REFUSED attempt (execute-capability's `recordRefusedCapabilityRun`)
              // rides the SAME event kind as a delivered run — `outcome` is what
              // separates them. Without this branch a refusal would render as
              // `completed`, which is a worse lie than the silence it replaced.
              const refused = data.outcome === REFUSED_OUTCOME;
              const refusalReason =
                typeof data.refusalReason === "string"
                  ? data.refusalReason
                  : null;
              const reasonText =
                typeof data.reason === "string"
                  ? (data.reason as string)
                  : null;
              return {
                // A direct run has no proposal row — its correlationId is its id
                // (mirrors capture's `correlationId ?? id`).
                id: e.correlationId ?? e.id,
                flowType: "capability" as const,
                flowId: null,
                flowName:
                  typeof data.verbId === "string" && data.verbId
                    ? data.verbId
                    : typeof data.skillId === "string"
                      ? data.skillId
                      : "Capability",
                // An emitted direct run reached its handler and returned → completed.
                // A refusal never ran at all: it is a governance OUTCOME, not a
                // transport failure, so it reuses `blocked_by_policy` (the status
                // automation runs already use for the same meaning) — never
                // "failed", which would send the human debugging a working verb.
                status: refused
                  ? ("blocked_by_policy" as const)
                  : ("completed" as const),
                startedAt: e.timestamp,
                completedAt: e.timestamp,
                // Synthesised from a single terminal event — never "running".
                lastActivityAt: null,
                workspaceId:
                  typeof data.workspaceId === "string"
                    ? data.workspaceId
                    : null,
                projectId: null,
                subjectEntityId: null,
                channelId: null,
                correlationId: e.correlationId ?? null,
                replayOf: null,
                summary: refused
                  ? // WHY it was refused is the whole point of the row — and the
                    // three reasons need three different fixes, so the machine code
                    // rides alongside the human text rather than replacing it.
                    `Refused${refusalReason ? ` (${refusalReason})` : ""}${
                      reasonText ? `: ${reasonText.slice(0, 200)}` : ""
                    }`
                  : runResult !== undefined
                    ? `Result: ${JSON.stringify(runResult).slice(0, 200)}`
                    : // A MIRROR read (a sync page) records only a slim summary: no
                      // payload by design (founder decision 2026-09-14, option b).
                      isSlimRunSummary(data.runSummary)
                      ? data.runSummary.itemCount !== null
                        ? `Synced ${data.runSummary.itemCount} item${data.runSummary.itemCount === 1 ? "" : "s"}`
                        : "Synced"
                      : null,
                error: null,
                stopReason: null,
                triggeredBy: null,
                stepsCompleted: null,
                stepsFailed: null,
                definitionVersion: null,
              };
            })
        );
      })();

  // Union + dedupe by correlationId. A proposed→approved run has BOTH a proposal
  // (correlationId stamped on approval) AND a `capability_run` event with the
  // same key — it must appear ONCE, proposal-backed winning (it carries the
  // richer lifecycle status + reviewedAt). PENDING proposals have a null
  // correlationId and collide with nothing.
  const seenCorrelation = new Set(
    proposalRuns
      .map((r) => r.correlationId)
      .filter((c): c is string => typeof c === "string")
  );
  // BOX runs (0356): a box skill's run lives in `box_runs` — its own ids, its
  // own lifecycle; the session lens and the project rule apply as above.
  const boxRunRows = await listBoxRunsForFeed(
    userId,
    scope,
    limit,
    status,
    exactRunId
  );
  // HOSTED VERB runs (0415): a recipe run on a computer lives in `host_jobs`,
  // as a box run lives in `box_runs`.
  const hostVerbRows = await listHostVerbRunsForFeed(
    userId,
    scope,
    limit,
    status,
    exactRunId
  );
  const merged = [
    ...proposalRuns,
    ...eventRuns.filter(
      (r) => !r.correlationId || !seenCorrelation.has(r.correlationId)
    ),
    ...boxRunRows,
    ...hostVerbRows,
  ];
  merged.sort(byStartedAtDesc);
  return merged.slice(0, limit).filter((r) => !status || r.status === status);
}

/**
 * A plain AGENT WRITE — the catch-all ledger for an auto-approved agent action
 * that instantiates no flow.
 *
 * A CLI `synap capture`, an MCP `create_entity`, a `remember_fact` — each leaves
 * an AUTO_APPROVED proposal receipt (permission-check.ts's `gov.decision ===
 * "execute"` branch) plus a `.completed` event on the spine, and belongs to no
 * automation, playbook, chat turn or capability run. Every other flow type keyed
 * off a ledger row or a specific proposalType, so these rendered in NONE of them
 * and were invisible in the unified feed.
 *
 * Synthesis is the SAME correlationId-keyed mechanism `listCaptureRuns` /
 * `listCapabilityRuns` already use (the receipt is the row, its correlationId is
 * the run identity and the join key for its events) — deliberately not a second
 * mechanism.
 *
 * The floor excludes what another flow type already renders:
 *   - `capture.graph` / `capability.run` proposalTypes  → their own flow types
 *   - `stepRunId IS NOT NULL`                            → an automation step's
 *     write, already inside its automation run's timeline
 * and requires `agentUserId IS NOT NULL` (a HUMAN's auto-approved write is not
 * an agent action, and is not what this feed answers for).
 */
async function listAgentWriteRuns(
  userId: string,
  scope: LedgerScope,
  limit: number,
  status?: RunStatus,
  exactRunId?: string
): Promise<UnifiedRun[]> {
  // No entity-subject linkage exists on a plain write receipt (unlike capture's
  // `data.materialized.entityIds`) — an entity-focused scope has nothing to
  // match. Mirrors listCapabilityRuns.
  if (scope.subjectEntityId) return [];

  // REFUSED agent writes — the daily-cap floor (permission-check's
  // `createProposal`) refuses a write PAST the cap: it neither executes nor
  // proposes, so there is NO receipt row and the ledger above renders nothing.
  // A capped agent and a dead agent were byte-identical from the UI. The refusal
  // emits an `agent_write` ai_decision event instead, and this synthesises the
  // run from it — the SAME correlationId-keyed mechanism the direct-capability
  // ledger uses, deliberately not a second one.
  const refusedRuns: UnifiedRun[] =
    // Events carry no project column, so a project-scoped feed excludes them
    // (mirrors listCapabilityRuns' eventRuns).
    scope.projectId || (status && status !== "blocked_by_policy")
      ? []
      : await (async () => {
          const eventRows = await readEvents(
            { since: eventsFeedSince(scope, exactRunId) },
            (ev) =>
              db
                .select({
                  id: ev.c.id,
                  correlationId: ev.c.correlationId,
                  timestamp: ev.c.timestamp,
                  data: ev.c.data,
                })
                .from(ev.from)
                .where(
                  and(
                    ev.where,
                    eq(ev.c.subjectType, AI_DECISION),
                    drizzleSql`${ev.c.data}->>'kind' = ${AGENT_WRITE_EVENT_KIND}`,
                    drizzleSql`${ev.c.data}->>'outcome' = ${REFUSED_OUTCOME}`,
                    eq(ev.c.userId, userId),
                    exactRunId ? eq(ev.c.correlationId, exactRunId) : undefined,
                    scope.workspaceId
                      ? drizzleSql`${ev.c.data}->>'workspaceId' = ${scope.workspaceId}`
                      : undefined,
                    startedBeforeWhere(ev.c.timestamp, scope)
                  )
                )
                .orderBy(desc(ev.c.timestamp))
                .limit(limit)
          );
          return eventRows.map((e) => {
            const data = (e.data ?? {}) as Record<string, unknown>;
            const writeAction =
              typeof data.writeAction === "string" ? data.writeAction : null;
            const subjectType =
              typeof data.subjectType === "string" ? data.subjectType : null;
            const refusalReason =
              typeof data.refusalReason === "string"
                ? data.refusalReason
                : null;
            const reasonText =
              typeof data.reason === "string" ? (data.reason as string) : null;
            return {
              id: e.correlationId ?? e.id,
              flowType: "agent_write" as const,
              flowId: null,
              // Same `{subject}.{action}` shape the receipt rows carry in
              // `flowName` (their `proposalType`), so the two halves of this
              // ledger read as one list.
              flowName:
                subjectType && writeAction
                  ? `${subjectType}.${writeAction}`
                  : (writeAction ?? subjectType ?? "agent_write"),
              // A governance OUTCOME, not a transport failure — the same status
              // the capability ledger gives a refusal.
              status: "blocked_by_policy" as const,
              startedAt: e.timestamp,
              completedAt: e.timestamp,
              lastActivityAt: null,
              workspaceId:
                typeof data.workspaceId === "string" ? data.workspaceId : null,
              projectId: null,
              subjectEntityId: null,
              channelId: null,
              correlationId: e.correlationId ?? null,
              replayOf: null,
              summary: `Refused${refusalReason ? ` (${refusalReason})` : ""}${
                reasonText ? `: ${reasonText.slice(0, 200)}` : ""
              }`,
              error: null,
              stopReason: null,
              triggeredBy:
                typeof data.agentUserId === "string" ? data.agentUserId : null,
              stepsCompleted: null,
              stepsFailed: null,
              definitionVersion: null,
            };
          });
        })();

  // An auto-approved receipt means the write already executed → always
  // "completed"; any other status filter excludes the RECEIPT half (the refusal
  // half above answers `blocked_by_policy`).
  if (status && status !== "completed") return refusedRuns;

  const rows = await db
    .select({
      id: proposals.id,
      correlationId: proposals.correlationId,
      proposalType: proposals.proposalType,
      targetType: proposals.targetType,
      agentUserId: proposals.agentUserId,
      createdAt: proposals.createdAt,
      workspaceId: proposals.workspaceId,
      projectId: proposals.projectId,
      data: proposals.data,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.status, ProposalStatus.AUTO_APPROVED),
        drizzleSql`${proposals.agentUserId} IS NOT NULL`,
        drizzleSql`${proposals.proposalType} NOT IN (${CAPTURE_PROPOSAL_TYPE}, ${CAPABILITY_RUN_PROPOSAL_TYPE})`,
        isNull(proposals.stepRunId),
        // "What did MY agents actually execute?" — this lane is auto-approved
        // agent-authored writes, so LENS **or** OWNERSHIP. On the lens alone a
        // receipt landing outside it disappeared: the agent reported "done" and
        // the runs feed showed nothing ran.
        or(
          userVisibleWhere(proposals.workspaceId, userId),
          authoredByUser(userId)
        ),
        exactRunId
          ? or(
              eq(proposals.correlationId, exactRunId),
              eq(proposals.id, exactRunId)
            )
          : undefined,
        scope.workspaceId
          ? eq(proposals.workspaceId, scope.workspaceId)
          : undefined,
        scope.projectId ? eq(proposals.projectId, scope.projectId) : undefined,
        startedBeforeWhere(proposals.createdAt, scope)
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(limit);

  // A run that is a request names no record the viewer may not read.
  const wordsOf = new Map(
    (await leaveUnreadableRequestsUnnamed(rows, { userId })).map((r) => [
      r.id,
      (r.data ?? {}) as Record<string, unknown>,
    ])
  );
  const receiptRuns: UnifiedRun[] = rows.map((r) => {
    // The model sometimes volunteers a rationale on an auto-approved write
    // (permission-check threads it into `data.reasoning`) — it is the single
    // most useful line to show, so prefer it over the bare action label.
    const reasoning =
      typeof wordsOf.get(r.id)?.reasoning === "string"
        ? (wordsOf.get(r.id)!.reasoning as string) || null
        : null;
    return {
      // Mirrors capture: the correlationId IS the run's identity when present.
      id: r.correlationId ?? r.id,
      flowType: "agent_write" as const,
      flowId: null,
      flowName: r.proposalType,
      status: "completed" as const,
      startedAt: r.createdAt,
      completedAt: r.createdAt,
      // A write receipt is instantaneous — never "running".
      lastActivityAt: null,
      workspaceId: r.workspaceId ?? null,
      projectId: r.projectId ?? null,
      subjectEntityId: null,
      channelId: null,
      correlationId: r.correlationId ?? null,
      replayOf: null,
      summary: reasoning ?? r.proposalType,
      error: null,
      stopReason: null,
      // The AGENT is what did this — the whole point of the flow type.
      triggeredBy: r.agentUserId ?? null,
      stepsCompleted: null,
      stepsFailed: null,
      definitionVersion: null,
    };
  });

  // Two independent halves of ONE ledger (executed receipts + refusals) — merge
  // newest-first and bound to `limit`, the same shape listCapabilityRuns uses.
  // They can never collide: a refusal has no receipt, by definition.
  const merged = [...receiptRuns, ...refusedRuns];
  merged.sort(byStartedAtDesc);
  return merged.slice(0, limit);
}

// SESSION-KIND-LENS-EXEMPT: the run LEDGER returns UnifiedRun rows, which have
// no session-row slot for `attachSessionKind` to ride on. It does NOT get to
// invent its own classification, though — it narrows with the shared
// `sessionKindWhere("work")` below, so the ledger and the row projection can
// never disagree about which population a session belongs to.
async function listSessionRuns(
  userId: string,
  scope: LedgerScope,
  limit: number,
  status?: RunStatus,
  exactRunId?: string,
  roster = false
): Promise<UnifiedRun[]> {
  const statusValues = status ? sessionStatusesReadingAs(status) : null;
  if (statusValues && statusValues.length === 0) return [];
  // Sessions that carry their OWN story — i.e. have NO playbook_runs row. This
  // covers both standalone agent/interactive sessions AND playbook-linked sessions
  // whose run row was never written (safety fallback, Wave 3.F/C): without this a
  // session with a playbookId but no run row is invisible in BOTH ledgers. Sessions
  // that DO have a run row surface via listPlaybookRuns and are excluded here via
  // the LEFT JOIN (no double-count). Automation-origin sessions are still excluded
  // by metadata (they surface via the automation ledger).
  const rows = await db
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
      status: focusSessions.status,
      startedAt: focusSessions.startedAt,
      closedAt: focusSessions.closedAt,
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
      subjectEntityId: focusSessions.subjectEntityId,
      channelId: focusSessions.channelId,
      // Every real step on a session touches updated_at; with its agent's
      // Working clock (`sessionLastActivity`), the minutes-scale "is it still
      // moving?" signal the session reaper reads.
      sessionUpdatedAt: focusSessions.updatedAt,
    })
    .from(focusSessions)
    .leftJoin(playbookRuns, eq(playbookRuns.sessionId, focusSessions.id))
    .where(
      and(
        // A session's title/goal/status is CONTENT (decision D1): the ONE
        // session read rule — owner, or (human door) a human seat on its own
        // room. Workspace membership alone no longer lists a colleague's run.
        sessionReadableWhere({ userId, roster }),
        exactRunId ? eq(focusSessions.id, exactRunId) : undefined,
        // No run row references this session → it is not double-counted by the
        // playbook ledger, so surface it here (see block comment above). Now
        // belt-and-braces: `sessionKindWhere("work")` below already excludes
        // every row carrying a playbookId, and create-session writes the column
        // and the ledger row in ONE transaction. Kept for the row shape it
        // cannot see — a playbook_runs row pointing at a NULL-playbookId
        // session — which would otherwise double-count.
        isNull(playbookRuns.id),
        // ONE predicate, shared with the row projection
        // (`services/focus-sessions/session-kind.ts`). The session flow of the
        // unified feed IS the work population: a machine run belongs to the
        // playbook/automation ledgers, and an agent-write receipt is a proposal
        // container, not a run at all. This used to be a hand-written
        // `metadata->>'automationId' IS NULL`, which classified three row
        // shapes differently from `attachSessionKind`: receipts leaked in,
        // playbook-linked sessions read as ad-hoc, and any producer stamping
        // `automationRunId` without `automationId` was invisible to the
        // exclusion. That divergence is the whole reason the predicate is
        // derived in one place.
        sessionKindWhere("work"),
        // An APPOINTMENT (`scheduled`) is work — `sessionKindWhere` says so on
        // purpose — but it is not a run: it waits for a person and has executed
        // nothing. Without this, a weekly appointment materialised on Monday
        // shows in the feed (and `synap diagnose`) as a RUNNING run. Appointments
        // have their own surface (relay's session board), not the run ledger.
        ne(focusSessions.status, "scheduled"),
        statusValues ? inArray(focusSessions.status, statusValues) : undefined,
        scope.workspaceId
          ? eq(focusSessions.workspaceId, scope.workspaceId)
          : undefined,
        scope.projectId
          ? eq(focusSessions.projectId, scope.projectId)
          : undefined,
        scope.subjectEntityId
          ? eq(focusSessions.subjectEntityId, scope.subjectEntityId)
          : undefined,
        startedBeforeWhere(focusSessions.startedAt, scope)
      )
    )
    .orderBy(desc(focusSessions.startedAt))
    .limit(limit);

  const lastActivityOf = await sessionLastActivity(
    rows.map((r) => ({ id: r.id, updatedAt: r.sessionUpdatedAt }))
  );
  return rows.map((r) => ({
    id: r.id,
    flowType: "session" as const,
    flowId: null,
    flowName: resolveSessionTitle(r) || "Session",
    status: runStatusOfSession(r.status),
    startedAt: r.startedAt,
    completedAt: r.closedAt ?? null,
    lastActivityAt: lastActivityOf(r.id),
    workspaceId: r.workspaceId ?? null,
    projectId: r.projectId ?? null,
    subjectEntityId: r.subjectEntityId ?? null,
    channelId: r.channelId ?? null,
    correlationId: null,
    replayOf: null,
    summary: null,
    error: null,
    stopReason: null,
    triggeredBy: null,
    stepsCompleted: null,
    stepsFailed: null,
    definitionVersion: null,
  }));
}

/**
 * A chat run = one `chat_turns` row (browser `channels.sendMessage` or Discord
 * `/discord/agent-turn`). USER-floored on `chat_turns.userId` (the acting
 * principal). Workspace lens joins `channels`. No project/entity subject —
 * those scopes return empty (same as capability).
 *
 * GLOBAL diagnose only cares about failed + stuck (running past threshold);
 * successful Discord pings stay off the stuck/failed sections. Callers can
 * still list every turn via `listRuns({ flowType: "chat" })`.
 */
async function listChatRuns(
  userId: string,
  scope: LedgerScope,
  limit: number,
  status?: RunStatus,
  exactRunId?: string
): Promise<UnifiedRun[]> {
  if (scope.projectId || scope.subjectEntityId) return [];
  const statusValues = status ? chatStatusValues(status) : null;
  if (statusValues && statusValues.length === 0) return [];

  const rows = await db
    .select({
      id: chatTurns.id,
      status: chatTurns.status,
      startedAt: chatTurns.startedAt,
      completedAt: chatTurns.completedAt,
      channelId: chatTurns.channelId,
      lastActivityAt: chatTurns.updatedAt,
      error: chatTurns.error,
      workspaceId: channels.workspaceId,
      channelTitle: channels.title,
    })
    .from(chatTurns)
    .innerJoin(channels, eq(channels.id, chatTurns.channelId))
    .where(
      and(
        eq(chatTurns.userId, userId),
        exactRunId ? eq(chatTurns.id, exactRunId) : undefined,
        statusValues ? inArray(chatTurns.status, statusValues) : undefined,
        scope.workspaceId
          ? eq(channels.workspaceId, scope.workspaceId)
          : undefined,
        startedBeforeWhere(chatTurns.startedAt, scope)
      )
    )
    .orderBy(desc(chatTurns.startedAt))
    .limit(limit);

  return rows.map((r) => {
    const turnShort = r.id.slice(0, 8);
    const room = (r.channelTitle || "").trim();
    // Primary label: channel title when present, else "AI turn · ab12cd34"
    // so Failed lists are not a wall of identical "Chat" rows.
    const flowName = room
      ? room.length > 48
        ? `${room.slice(0, 45)}…`
        : room
      : `AI turn · ${turnShort}`;
    const err = r.error?.trim() || null;
    return {
      id: r.id,
      flowType: "chat" as const,
      flowId: null,
      flowName,
      status: chatRunStatus(r.status),
      startedAt: r.startedAt,
      completedAt: r.completedAt ?? null,
      lastActivityAt: r.lastActivityAt ?? null,
      workspaceId: r.workspaceId ?? null,
      projectId: null,
      subjectEntityId: null,
      channelId: r.channelId,
      correlationId: null,
      replayOf: null,
      summary: err
        ? err.length > 120
          ? `${err.slice(0, 117)}…`
          : err
        : `Chat turn ${turnShort}`,
      error: err,
      stopReason: null,
      triggeredBy: userId,
      stepsCompleted: null,
      stepsFailed: null,
      definitionVersion: null,
    };
  });
}

// ── Session lens coverage — a COMPILE-TIME floor, not a hand list ───────────
//
// Which ledgers can honour `RunScope.sessionId`. A ledger that cannot must be
// EXCLUDED under a session lens, never queried unfiltered — see RunScope's
// `sessionId` docblock. Every `FlowType` has to be classified into exactly one
// of these two sets: adding an eighth member without saying which side it is on
// makes `_SessionLensClassified` resolve to `never` and the BUILD stops, so a
// new ledger can never inherit "returns unfiltered rows under a session lens"
// by omission. (Positive-controlled: see the report for the induced error.)
const SESSION_LENSED_FLOWS = [
  "capability",
] as const satisfies ReadonlyArray<FlowType>;
const _SESSION_BLIND_FLOWS = [
  "automation",
  "playbook",
  "capture",
  "session",
  "chat",
  "agent_write",
] as const satisfies ReadonlyArray<FlowType>;
type _SessionLensClassified =
  Exclude<
    FlowType,
    (typeof SESSION_LENSED_FLOWS)[number]
  > extends (typeof _SESSION_BLIND_FLOWS)[number]
    ? true
    : never;
const _sessionLensClassified: _SessionLensClassified = true;
void _sessionLensClassified;

// ── Public: list (merged cross-flow feed) ────────────────────────────────────

/**
 * List runs across flows (or one flow), newest first. USER-floored. When
 * `flowType` is set only that ledger is read; otherwise all ledgers are merged.
 */
export async function listRuns(input: ListRunsInput): Promise<UnifiedRun[]> {
  const perFlow = Math.min(input.limit ?? 25, 100);
  const unique = await collectRuns(input, input.scope ?? {}, perFlow);
  unique.sort(byStartedAtDesc);
  return withRunWhere(unique.slice(0, perFlow));
}

/**
 * Every ledger the input asks for, each capped at `perFlow`, merged and
 * deduped — UNSORTED. The one fan-out both `listRuns` and `listRunsPage` read,
 * so a ledger added to the feed joins both.
 */
async function collectRuns(
  input: ListRunsInput,
  baseScope: LedgerScope,
  perFlow: number
): Promise<UnifiedRun[]> {
  const { userId, flowType, flowId, status, roster = false } = input;
  const scope: LedgerScope = {
    ...baseScope,
    ...(input.skillIds ? { skillIds: input.skillIds } : {}),
    ...(input.since ? { since: input.since } : {}),
  };

  // Automation runs have no project lens, but do carry a durable entity subject.
  // Only a project focus excludes them; entity focus is filtered in
  // `listAutomationRuns` like every other ledger.
  const automationExcluded = !!scope.projectId;

  // SESSION lens: a ledger that cannot filter by session contributes NOTHING
  // rather than its unfiltered rows. Read from the classified sets above, so a
  // new ledger joins the right side by being classified, not by someone
  // remembering to edit this line.
  // The TOOL lens likewise: only the capability ledger names a run's skill.
  const lensed = (f: FlowType): boolean =>
    (!scope.sessionId ||
      (SESSION_LENSED_FLOWS as ReadonlyArray<FlowType>).includes(f)) &&
    (!scope.skillIds || f === "capability");

  const jobs: Array<Promise<UnifiedRun[]>> = [];
  if (
    (!flowType || flowType === "automation") &&
    !automationExcluded &&
    lensed("automation")
  )
    jobs.push(listAutomationRuns(userId, flowId, scope, perFlow, status));
  if ((!flowType || flowType === "playbook") && lensed("playbook"))
    jobs.push(
      listPlaybookRuns(
        userId,
        flowId,
        scope,
        perFlow,
        status,
        undefined,
        roster
      )
    );
  // capture/capability/session/chat have no per-flow id, so a flowId filter
  // excludes them.
  if ((!flowType || flowType === "capture") && !flowId && lensed("capture"))
    jobs.push(listCaptureRuns(userId, scope, perFlow, status));
  if ((!flowType || flowType === "capability") && !flowId)
    jobs.push(listCapabilityRuns(userId, scope, perFlow, status));
  if ((!flowType || flowType === "session") && !flowId && lensed("session"))
    jobs.push(
      listSessionRuns(userId, scope, perFlow, status, undefined, roster)
    );
  if (
    (!flowType || flowType === "agent_write") &&
    !flowId &&
    lensed("agent_write")
  )
    jobs.push(listAgentWriteRuns(userId, scope, perFlow, status));
  // Chat in the merged feed only when the caller is looking for trouble
  // (running/failed) or explicitly filters flowType=chat — avoids flooding the
  // Activity feed with every successful Discord ping. Explicit flowType=chat
  // still lists all statuses (completed included).
  const includeChat =
    flowType === "chat" ||
    (!flowType && !flowId && (status === "running" || status === "failed"));
  if (includeChat && lensed("chat"))
    jobs.push(listChatRuns(userId, scope, perFlow, status));

  const merged = (await Promise.all(jobs)).flat();
  // Dedupe by (flowType,id) — a defensive guard against a run row being
  // multiplied by a 1:many join (e.g. a rare duplicate automation channel).
  const seen = new Set<string>();
  const unique = merged.filter((r) => {
    const key = `${r.flowType}:${r.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique;
}

export interface ListRunsPageInput extends ListRunsInput {
  /** Opaque keyset cursor returned by a previous `listRunsPage`. */
  cursor?: string;
}

export interface RunsPage {
  runs: UnifiedRun[];
  nextCursor: string | null;
}

/**
 * The feed's total order: newest start first, then flow kind and run id
 * ascending — a deterministic tie-break so a page boundary inside one
 * millisecond is reproducible. Undateable rows sort last (`byStartedAtDesc`).
 */
export function compareRunsForPage(
  a: Pick<UnifiedRun, "startedAt" | "flowType" | "id">,
  b: Pick<UnifiedRun, "startedAt" | "flowType" | "id">
): number {
  const time = byStartedAtDesc(a, b);
  if (time !== 0) return time;
  if (a.flowType !== b.flowType) return a.flowType < b.flowType ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Keyset-paginated `listRuns` — the same `{startedAt, id}` approach
 * `listRunGroupsPage` uses, over the merged feed.
 *
 * Each ledger maps a DIFFERENT start column (and capture / capability /
 * agent-write runs synthesise their id from a correlationId), so the exact
 * keyset cannot be one SQL predicate. It is applied in two halves:
 *   1. pushed down: every ledger reads only rows that started before the
 *      cursor's millisecond ENDS (`< at + 1ms`) — index-friendly, and safe for
 *      a microsecond column the millisecond cursor cannot name exactly;
 *   2. here: rows inside that millisecond that the previous page already
 *      returned are dropped by the total order (`compareRunsForPage`).
 * Each ledger over-fetches two rows (the cursor's own row, and one to know
 * "more exists") so no count is needed.
 *
 * Bound: if one ledger holds more than `limit` runs in the cursor's exact
 * millisecond, step 2 can eat a page's worth of them — the feed then ends
 * early rather than repeating rows. Not reachable by any producer today.
 *
 * No cursor → the first `limit` rows `listRuns` returns, in the same order
 * except that ties within one millisecond now break by kind and id.
 */
export async function listRunsPage(
  input: ListRunsPageInput
): Promise<RunsPage> {
  const limit = Math.min(input.limit ?? 25, 100);
  const cursor = input.cursor ? decodeRunCursor(input.cursor) : undefined;
  const scope: LedgerScope = {
    ...(input.scope ?? {}),
    ...(cursor
      ? { startedBefore: new Date(new Date(cursor.at).getTime() + 1) }
      : {}),
  };
  // +2: the cursor's own row is read again (`< at + 1ms`) and occupies one
  // slot of its ledger, and one more row says "more exists". With +1 a ledger
  // that held the cursor row and the next page's rows ended the feed early.
  const collected = await collectRuns(input, scope, limit + 2);
  const after = cursor
    ? collected.filter(
        (r) =>
          compareRunsForPage(r, {
            startedAt: new Date(cursor.at),
            flowType: cursor.flowType,
            id: cursor.id,
          }) > 0
      )
    : collected;
  after.sort(compareRunsForPage);
  const runs = after.slice(0, limit);
  const last = runs.at(-1);
  // An undateable last row cannot anchor a cursor; it already sorts last, so
  // nothing dateable can follow it in this order.
  const anchored =
    last !== undefined &&
    last.startedAt instanceof Date &&
    !Number.isNaN(last.startedAt.getTime());
  return {
    runs: await withRunWhere(runs),
    nextCursor:
      after.length > limit && last && anchored
        ? encodeRunCursor({
            at: last.startedAt,
            flowType: last.flowType,
            id: last.id,
          })
        : null,
  };
}

// ── Public: run GROUPS (one row per template/flow) ───────────────────────────

export interface ListRunGroupsInput {
  userId: string;
  /** Restrict to one flow ledger; omit for automation + playbook merged. */
  flowType?: "automation" | "playbook";
  /** Narrow to a workspace lens (within the user floor). */
  scope?: { workspaceId?: string };
  /** Cap on groups returned (newest-active first). */
  limit?: number;
  /** Opaque keyset cursor returned by `listRunGroupsPage`. */
  cursor?: string;
  /**
   * One flow's group only (an automation or playbook id) — the server's group
   * facts for a single template or rule, so no client re-derives them.
   */
  flowId?: string;
}

/**
 * A run that STOPPED at its budget: `failed` with `stop_reason = 'budget'` (its
 * token budget or step limit, `run-turn-end.ts`; an automation parent whose
 * every failed child stopped so, `automation-parent-settle.ts`). Nothing broke,
 * so it is never a failure: the breakers skip it, the worker mark reads it
 * `skipped`, and every count here keeps it apart from `failedCount`.
 */
export function budgetStopWhere(cols: {
  status: AnyPgColumn;
  stopReason: AnyPgColumn;
}): SQL {
  return drizzleSql`(${cols.status} = 'failed' and ${cols.stopReason} is not distinct from 'budget')`;
}

/**
 * A run that FAILED within the health window: `failed` only (a
 * `blocked_by_policy` run is a calm governance outcome, a budget stop is not a
 * failure: `budgetStopWhere`), dated by `coalesce(completedAt, startedAt)`,
 * newer than `RECENT_FAILURE_WINDOW_DAYS`. ONE rule for both ledgers and both
 * readers: the groupers' `recentFailedCount` and `listRecentlyFailingFlows`
 * read this same predicate, so "failing" can never mean two things.
 * `isRecentFailure` is its client-side twin for chat (a chat turn has no
 * stop reason).
 */
function recentFailureWhere(cols: {
  status: AnyPgColumn;
  stopReason: AnyPgColumn;
  startedAt: AnyPgColumn;
  completedAt: AnyPgColumn;
}): SQL {
  return drizzleSql`${cols.status} = 'failed' and not ${budgetStopWhere(cols)} and coalesce(${cols.completedAt}, ${cols.startedAt}) > now() - (${RECENT_FAILURE_WINDOW_DAYS}::int * interval '1 day')`;
}

/**
 * A run that STOPPED at its budget within the health window: `budgetStopWhere`,
 * dated and windowed exactly like `recentFailureWhere`, so the health read can
 * name the flows that stopped over the same days it names the failing ones,
 * and never count them as failing.
 */
function recentBudgetStopWhere(cols: {
  status: AnyPgColumn;
  stopReason: AnyPgColumn;
  startedAt: AnyPgColumn;
  completedAt: AnyPgColumn;
}): SQL {
  return drizzleSql`${budgetStopWhere(cols)} and coalesce(${cols.completedAt}, ${cols.startedAt}) > now() - (${RECENT_FAILURE_WINDOW_DAYS}::int * interval '1 day')`;
}

/**
 * The merged order of flows across the two ledgers: latest start descending,
 * then flow kind and flow id ascending (deterministic, keyset-safe).
 */
function compareFlowsNewestFirst(
  a: { latestStartedAt: Date; flowType: string; flowId: string },
  b: { latestStartedAt: Date; flowType: string; flowId: string }
): number {
  const time = b.latestStartedAt.getTime() - a.latestStartedAt.getTime();
  if (time !== 0) return time;
  const kind = a.flowType.localeCompare(b.flowType);
  return kind !== 0 ? kind : a.flowId.localeCompare(b.flowId);
}

/**
 * The MEASURED duration aggregates of a run group, over one rule: a run counts
 * toward the sample only when it COMPLETED and carries a `completedAt` at or
 * after its `startedAt`. A running, failed or cancelled run has no duration to
 * measure, and a clock-skewed row would be a negative lie. Both groupers read
 * these same three expressions, so the sample can never mean two things.
 */
function durationAggregates(cols: {
  status: typeof automationRuns.status | typeof playbookRuns.status;
  startedAt: typeof automationRuns.startedAt | typeof playbookRuns.startedAt;
  completedAt:
    typeof automationRuns.completedAt | typeof playbookRuns.completedAt;
  id: typeof automationRuns.id | typeof playbookRuns.id;
}) {
  const sampled = drizzleSql`${cols.status} = 'completed' and ${cols.completedAt} is not null and ${cols.completedAt} >= ${cols.startedAt}`;
  const ms = drizzleSql`(extract(epoch from (${cols.completedAt} - ${cols.startedAt})) * 1000)`;
  return {
    durationSampleCount: drizzleSql<number>`(count(*) filter (where ${sampled}))::int`,
    // percentile_cont yields float8; `null` over an empty sample.
    medianDurationMs: drizzleSql<
      number | string | null
    >`percentile_cont(0.5) within group (order by ${ms}) filter (where ${sampled})`,
    lastDurationMs: drizzleSql<
      number | string | null
    >`(array_agg(${ms} order by ${cols.startedAt} desc, ${cols.id} asc) filter (where ${sampled}))[1]`,
  };
}

/** A raw float aggregate → whole ms, keeping `null` as `null` (absent is not 0). */
function roundMs(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

export interface RunTracksInput {
  userId: string;
  /** Flow ids already floored by the caller's own visibility read. */
  playbookIds?: readonly string[];
  automationIds?: readonly string[];
}

/**
 * The TRACK RECORD of specific flows — the same `RunGroup` aggregate the runs
 * feed groups by, narrowed to the given ids (one grouped query per ledger, no
 * second aggregator) and to each flow's most recent
 * `PROPOSAL_TRACK_RUN_WINDOW` visible runs, so a flow with a long history
 * costs the same as a young one. `runCount` is therefore the SAMPLE size.
 * Keyed `${flowType}:${flowId}`. A flow with no visible run is ABSENT from the
 * map: "never ran" is the caller's reading of absence.
 */
export async function listRunTracks(
  input: RunTracksInput
): Promise<Map<string, RunGroup>> {
  const playbookIds = [...new Set(input.playbookIds ?? [])];
  const automationIds = [...new Set(input.automationIds ?? [])];
  const [automationGroups, playbookGroups] = await Promise.all([
    automationIds.length > 0
      ? groupAutomationRuns(
          input.userId,
          undefined,
          automationIds.length,
          undefined,
          automationIds,
          PROPOSAL_TRACK_RUN_WINDOW
        )
      : Promise.resolve([] as RunGroup[]),
    playbookIds.length > 0
      ? groupPlaybookRuns(
          input.userId,
          undefined,
          playbookIds.length,
          undefined,
          playbookIds,
          PROPOSAL_TRACK_RUN_WINDOW
        )
      : Promise.resolve([] as RunGroup[]),
  ]);
  return new Map(
    [...automationGroups, ...playbookGroups].map((g) => [
      `${g.flowType}:${g.flowId}`,
      g,
    ])
  );
}

/**
 * The EXACT run group of each given playbook (the whole visible ledger, not a
 * recent window), in ONE grouped query: the process read's batch over a
 * space's processes (no per-flow page). Keyed by playbook id; a playbook with
 * no visible run is ABSENT (zero runs, exactly). Ids must already be floored
 * by the caller's playbook visibility read. THROWS on a failed read.
 */
export async function listPlaybookRunGroups(input: {
  userId: string;
  playbookIds: readonly string[];
}): Promise<Map<string, RunGroup>> {
  const ids = [...new Set(input.playbookIds)];
  if (ids.length === 0) return new Map();
  const groups = await groupPlaybookRuns(
    input.userId,
    undefined,
    ids.length,
    undefined,
    ids
  );
  return new Map(groups.map((g) => [g.flowId, g]));
}

/**
 * Runs collapsed to ONE row per flow (automation / playbook), newest-active
 * first. USER-floored via the SAME `userVisibleWhere` predicate `listRuns` uses,
 * so a group never counts a run the user can't see. Each ledger is grouped in the
 * DB (GROUP BY flowId) — the counts + latest run are exact over the whole ledger,
 * never a client fold over a truncated page. capture/session runs have no flowId
 * and are intentionally absent (they stay individual rows in the feed).
 */
export async function listRunGroups(
  input: ListRunGroupsInput
): Promise<RunGroup[]> {
  return (await listRunGroupsPage(input)).groups;
}

export interface RunGroupsPage {
  groups: RunGroup[];
  nextCursor: string | null;
}

/**
 * Keyset-paginated variant of `listRunGroups`. Sort is deterministic across the
 * two ledgers: latest start descending, then flow kind and flow id ascending.
 */
export async function listRunGroupsPage(
  input: ListRunGroupsInput
): Promise<RunGroupsPage> {
  const { userId, flowType } = input;
  const scope = input.scope ?? {};
  const limit = Math.min(input.limit ?? 50, 100);
  const cursor = input.cursor ? decodeRunGroupCursor(input.cursor) : undefined;
  const flowIds = input.flowId ? [input.flowId] : undefined;

  const jobs: Array<Promise<RunGroup[]>> = [];
  if (!flowType || flowType === "automation")
    jobs.push(
      groupAutomationRuns(userId, scope.workspaceId, limit + 1, cursor, flowIds)
    );
  if (!flowType || flowType === "playbook")
    jobs.push(
      groupPlaybookRuns(userId, scope.workspaceId, limit + 1, cursor, flowIds)
    );

  const merged = (await Promise.all(jobs)).flat();
  merged.sort(compareFlowsNewestFirst);
  const hasNextPage = merged.length > limit;
  const groups = hasNextPage ? merged.slice(0, limit) : merged;
  const last = groups.at(-1);
  return {
    groups,
    nextCursor:
      hasNextPage && last
        ? encodeRunGroupCursor({
            at: last.latestStartedAt,
            flowType: last.flowType,
            id: last.flowId,
          })
        : null,
  };
}

// ── Public: the flows failing NOW (health read) ──────────────────────────────

/** One flow with at least one recent failure (see `recentFailureWhere`). */
export interface FailingFlow {
  flowType: "automation" | "playbook";
  flowId: string;
  flowName: string;
  /** Failures inside the health window (> 0 by construction). */
  recentFailedCount: number;
  /** Any visible run of this flow still running (any age). */
  hasRunning: boolean;
  /** The flow's newest visible run start (any status): the sort key. */
  latestStartedAt: Date;
}

/**
 * The flows that failed within the health window, newest-active first: the
 * rows `listRunGroups` would return with `recentFailedCount > 0`, with the same
 * `recentFailedCount`, `hasRunning` and `latestStartedAt`, in the same order,
 * under the same user floor and lens. The difference is cost: this reads only
 * the recent failed runs (the `status` / activity-time indexes), then per
 * failing flow its newest start and whether one runs, instead of aggregating
 * every run of every flow (64k automation runs on the founder's pod, an
 * external-merge sort, about 220 ms per call vs about 13 ms).
 *
 * One deliberate difference: `listRunGroups({ limit })` keeps the `limit`
 * most recently ACTIVE flows before anything filters for failures, so a
 * failing flow ranked below `limit` active flows was dropped; here the
 * `limit` applies to failing flows only. THROWS on a failed read.
 */
export async function listRecentlyFailingFlows(input: {
  userId: string;
  scope?: { workspaceId?: string };
  limit?: number;
}): Promise<FailingFlow[]> {
  const limit = Math.min(input.limit ?? 50, 100);
  const workspaceId = input.scope?.workspaceId;
  const merged = (
    await Promise.all([
      failingAutomationFlows(input.userId, workspaceId, limit),
      failingPlaybookFlows(input.userId, workspaceId, limit),
    ])
  ).flat();
  merged.sort(compareFlowsNewestFirst);
  return merged.slice(0, limit);
}

/** Flows that stopped at their budget within the health window. */
export interface RecentlyStoppedFlows {
  /** Distinct flows (automations + playbooks) with a budget stop. */
  flows: number;
  /** Their budget-stopped runs inside the window. */
  runs: number;
}

/**
 * The flows that STOPPED at their budget within the health window
 * (`recentBudgetStopWhere`), under the same floor, lens and flow join as
 * {@link listRecentlyFailingFlows}: the budget stops #1369 took out of the
 * failing flows, counted apart so the health read can still name them. Counts
 * only (the recent budget-stopped rows, one aggregate per ledger). THROWS on a
 * failed read.
 */
export async function countRecentlyStoppedFlows(input: {
  userId: string;
  scope?: { workspaceId?: string };
}): Promise<RecentlyStoppedFlows> {
  const workspaceId = input.scope?.workspaceId;
  const [automationRow, playbookRow] = await Promise.all([
    db
      .select({
        flows: drizzleSql<number>`count(distinct ${automationRuns.automationId})::int`,
        runs: drizzleSql<number>`count(*)::int`,
      })
      .from(automationRuns)
      .innerJoin(automations, eq(automations.id, automationRuns.automationId))
      .where(
        and(
          runFloor(automationRuns.workspaceId, input.userId, workspaceId),
          recentBudgetStopWhere(automationRuns)
        )
      ),
    db
      .select({
        flows: drizzleSql<number>`count(distinct ${playbookRuns.playbookId})::int`,
        runs: drizzleSql<number>`count(*)::int`,
      })
      .from(playbookRuns)
      .innerJoin(playbooks, eq(playbooks.id, playbookRuns.playbookId))
      .where(
        and(
          runFloor(playbookRuns.workspaceId, input.userId, workspaceId),
          recentBudgetStopWhere(playbookRuns)
        )
      ),
  ]);
  return {
    flows: (automationRow[0]?.flows ?? 0) + (playbookRow[0]?.flows ?? 0),
    runs: (automationRow[0]?.runs ?? 0) + (playbookRow[0]?.runs ?? 0),
  };
}

/** The grouper's floor + lens, on any copy of a ledger's `workspace_id`. */
function runFloor(
  workspaceIdColumn: AnyPgColumn,
  userId: string,
  workspaceId: string | undefined
): SQL | undefined {
  return and(
    userVisibleWhere(workspaceIdColumn, userId),
    workspaceId ? eq(workspaceIdColumn, workspaceId) : undefined
  );
}

async function failingAutomationFlows(
  userId: string,
  workspaceId: string | undefined,
  limit: number
): Promise<FailingFlow[]> {
  // A second copy of the ledger for the per-flow lookups (correlated on the
  // outer row's flow id, under the same floor as the outer read).
  const other = alias(automationRuns, "flow_run");
  const sameFlow = and(
    eq(other.automationId, automationRuns.automationId),
    runFloor(other.workspaceId, userId, workspaceId)
  );
  const latest = drizzleSql<string>`(${db
    .select({ startedAt: other.startedAt })
    .from(other)
    .where(sameFlow)
    .orderBy(desc(other.startedAt))
    .limit(1)})`;
  const rows = await db
    .select({
      flowId: automationRuns.automationId,
      flowName: automations.name,
      recentFailedCount: drizzleSql<number>`count(*)::int`,
      hasRunning: drizzleSql<boolean>`${exists(
        db
          .select({ one: drizzleSql`1` })
          .from(other)
          .where(and(sameFlow, drizzleSql`${other.status} = 'running'`))
      )}`,
      latestStartedAt: latest,
    })
    .from(automationRuns)
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(
      and(
        runFloor(automationRuns.workspaceId, userId, workspaceId),
        recentFailureWhere(automationRuns)
      )
    )
    .groupBy(automationRuns.automationId, automations.name)
    .orderBy(desc(latest), asc(automationRuns.automationId))
    .limit(limit);
  return rows.map((r) => ({
    flowType: "automation" as const,
    flowId: r.flowId,
    flowName: r.flowName ?? "Automation",
    recentFailedCount: r.recentFailedCount,
    hasRunning: r.hasRunning === true,
    // A raw SQL value: postgres.js returns a timestamp here as a STRING.
    latestStartedAt: new Date(r.latestStartedAt),
  }));
}

async function failingPlaybookFlows(
  userId: string,
  workspaceId: string | undefined,
  limit: number
): Promise<FailingFlow[]> {
  const other = alias(playbookRuns, "flow_run");
  const sameFlow = and(
    eq(other.playbookId, playbookRuns.playbookId),
    runFloor(other.workspaceId, userId, workspaceId)
  );
  const latest = drizzleSql<string>`(${db
    .select({ startedAt: other.startedAt })
    .from(other)
    .where(sameFlow)
    .orderBy(desc(other.startedAt))
    .limit(1)})`;
  const rows = await db
    .select({
      flowId: playbookRuns.playbookId,
      flowName: playbooks.name,
      recentFailedCount: drizzleSql<number>`count(*)::int`,
      hasRunning: drizzleSql<boolean>`${exists(
        db
          .select({ one: drizzleSql`1` })
          .from(other)
          .where(and(sameFlow, drizzleSql`${other.status} = 'running'`))
      )}`,
      latestStartedAt: latest,
    })
    .from(playbookRuns)
    .innerJoin(playbooks, eq(playbooks.id, playbookRuns.playbookId))
    .where(
      and(
        runFloor(playbookRuns.workspaceId, userId, workspaceId),
        recentFailureWhere(playbookRuns)
      )
    )
    .groupBy(playbookRuns.playbookId, playbooks.name)
    .orderBy(desc(latest), asc(playbookRuns.playbookId))
    .limit(limit);
  return rows.map((r) => ({
    flowType: "playbook" as const,
    flowId: r.flowId,
    flowName: r.flowName ?? "Playbook",
    recentFailedCount: r.recentFailedCount,
    hasRunning: r.hasRunning === true,
    latestStartedAt: new Date(r.latestStartedAt),
  }));
}

/**
 * Narrow a grouper to each flow's most recent `window` runs matching `where`
 * (newest `started_at` first, ties by id — the same order the "latest run"
 * aggregates read). The window is taken INSIDE the same predicate the grouper
 * applies, so it is the latest `window` runs the viewer can see.
 */
function withinRecentRuns(
  table: typeof automationRuns | typeof playbookRuns,
  cols: { id: AnyPgColumn; flowId: AnyPgColumn; startedAt: AnyPgColumn },
  where: SQL | undefined,
  window: number
): SQL {
  const ranked = db
    .select({
      id: cols.id,
      rn: drizzleSql<number>`row_number() over (partition by ${cols.flowId} order by ${cols.startedAt} desc, ${cols.id} asc)`.as(
        "rn"
      ),
    })
    .from(table)
    .where(where)
    .as("recent_runs");
  return inArray(
    cols.id,
    db.select({ id: ranked.id }).from(ranked).where(lte(ranked.rn, window))
  );
}

async function groupAutomationRuns(
  userId: string,
  workspaceId: string | undefined,
  limit: number,
  cursor?: RunGroupCursor,
  flowIds?: readonly string[],
  recentPerFlow?: number
): Promise<RunGroup[]> {
  const latest = drizzleSql<Date>`max(${automationRuns.startedAt})`;
  const afterCursor = cursor
    ? cursor.flowType === "automation"
      ? or(
          lt(latest, new Date(cursor.at)),
          and(
            eq(latest, new Date(cursor.at)),
            gt(automationRuns.automationId, cursor.id)
          )
        )
      : lt(latest, new Date(cursor.at))
    : undefined;
  const scope = and(
    userVisibleWhere(automationRuns.workspaceId, userId),
    workspaceId ? eq(automationRuns.workspaceId, workspaceId) : undefined,
    flowIds ? inArray(automationRuns.automationId, [...flowIds]) : undefined
  );
  const rows = await db
    .select({
      flowId: automationRuns.automationId,
      flowName: automations.name,
      runCount: drizzleSql<number>`count(*)::int`,
      completedCount: drizzleSql<number>`(count(*) filter (where ${automationRuns.status} = 'completed'))::int`,
      // A policy-block still needs a human's eye, so it counts toward the
      // needs-attention 'failed' rollup alongside genuine failures (the run-detail
      // surface renders the two with distinct calm/red tones).
      failedCount: drizzleSql<number>`(count(*) filter (where ${automationRuns.status} in ('failed', 'blocked_by_policy') and not ${budgetStopWhere(automationRuns)}))::int`,
      stoppedCount: drizzleSql<number>`(count(*) filter (where ${budgetStopWhere(automationRuns)}))::int`,
      recentFailedCount: drizzleSql<number>`(count(*) filter (where ${recentFailureWhere(automationRuns)}))::int`,
      hasRunning: drizzleSql<boolean>`bool_or(${automationRuns.status} = 'running')`,
      runningCount: drizzleSql<number>`(count(*) filter (where ${automationRuns.status} = 'running'))::int`,
      ...durationAggregates(automationRuns),
      latestStartedAt: drizzleSql<Date>`max(${automationRuns.startedAt})`,
      latestRunId: drizzleSql<string>`(array_agg(${automationRuns.id} order by ${automationRuns.startedAt} desc, ${automationRuns.id} asc))[1]`,
      latestStatus: drizzleSql<string>`(array_agg(${automationRuns.status} order by ${automationRuns.startedAt} desc, ${automationRuns.id} asc))[1]`,
    })
    .from(automationRuns)
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(
      recentPerFlow
        ? and(
            scope,
            withinRecentRuns(
              automationRuns,
              {
                id: automationRuns.id,
                flowId: automationRuns.automationId,
                startedAt: automationRuns.startedAt,
              },
              scope,
              recentPerFlow
            )
          )
        : scope
    )
    .groupBy(automationRuns.automationId, automations.name)
    .having(afterCursor)
    .orderBy(desc(latest), asc(automationRuns.automationId))
    .limit(limit);

  return rows.map((r) => ({
    flowType: "automation" as const,
    flowId: r.flowId,
    flowName: r.flowName ?? "Automation",
    runCount: r.runCount,
    latestRunId: r.latestRunId,
    latestStatus: r.latestStatus as RunStatus,
    // `max(startedAt)` is a RAW SQL aggregate — postgres.js returns it as a
    // STRING, not a Date (the `drizzleSql<Date>` above is a compile-time cast
    // only). Coerce so `latestStartedAt` really is the `Date` its type claims;
    // without it the `.getTime()` sort in listRunGroups throws at runtime.
    latestStartedAt: new Date(r.latestStartedAt),
    hasRunning: r.hasRunning ?? false,
    completedCount: r.completedCount,
    failedCount: r.failedCount,
    stoppedCount: r.stoppedCount,
    recentFailedCount: r.recentFailedCount,
    runningCount: r.runningCount,
    durationSampleCount: r.durationSampleCount,
    medianDurationMs: roundMs(r.medianDurationMs),
    lastDurationMs: roundMs(r.lastDurationMs),
  }));
}

async function groupPlaybookRuns(
  userId: string,
  workspaceId: string | undefined,
  limit: number,
  cursor?: RunGroupCursor,
  flowIds?: readonly string[],
  recentPerFlow?: number
): Promise<RunGroup[]> {
  const latest = drizzleSql<Date>`max(${playbookRuns.startedAt})`;
  const afterCursor = cursor
    ? cursor.flowType === "playbook"
      ? or(
          lt(latest, new Date(cursor.at)),
          and(
            eq(latest, new Date(cursor.at)),
            gt(playbookRuns.playbookId, cursor.id)
          )
        )
      : or(lt(latest, new Date(cursor.at)), eq(latest, new Date(cursor.at)))
    : undefined;
  const scope = and(
    userVisibleWhere(playbookRuns.workspaceId, userId),
    workspaceId ? eq(playbookRuns.workspaceId, workspaceId) : undefined,
    flowIds ? inArray(playbookRuns.playbookId, [...flowIds]) : undefined
  );
  const rows = await db
    .select({
      flowId: playbookRuns.playbookId,
      flowName: playbooks.name,
      runCount: drizzleSql<number>`count(*)::int`,
      completedCount: drizzleSql<number>`(count(*) filter (where ${playbookRuns.status} = 'completed'))::int`,
      failedCount: drizzleSql<number>`(count(*) filter (where ${playbookRuns.status} = 'failed' and not ${budgetStopWhere(playbookRuns)}))::int`,
      stoppedCount: drizzleSql<number>`(count(*) filter (where ${budgetStopWhere(playbookRuns)}))::int`,
      recentFailedCount: drizzleSql<number>`(count(*) filter (where ${recentFailureWhere(playbookRuns)}))::int`,
      hasRunning: drizzleSql<boolean>`bool_or(${playbookRuns.status} = 'running')`,
      runningCount: drizzleSql<number>`(count(*) filter (where ${playbookRuns.status} = 'running'))::int`,
      ...durationAggregates(playbookRuns),
      latestStartedAt: drizzleSql<Date>`max(${playbookRuns.startedAt})`,
      latestRunId: drizzleSql<string>`(array_agg(${playbookRuns.id} order by ${playbookRuns.startedAt} desc, ${playbookRuns.id} asc))[1]`,
      latestStatus: drizzleSql<string>`(array_agg(${playbookRuns.status} order by ${playbookRuns.startedAt} desc, ${playbookRuns.id} asc))[1]`,
    })
    .from(playbookRuns)
    .innerJoin(playbooks, eq(playbooks.id, playbookRuns.playbookId))
    .where(
      recentPerFlow
        ? and(
            scope,
            withinRecentRuns(
              playbookRuns,
              {
                id: playbookRuns.id,
                flowId: playbookRuns.playbookId,
                startedAt: playbookRuns.startedAt,
              },
              scope,
              recentPerFlow
            )
          )
        : scope
    )
    .groupBy(playbookRuns.playbookId, playbooks.name)
    .having(afterCursor)
    .orderBy(desc(latest), asc(playbookRuns.playbookId))
    .limit(limit);

  return rows.map((r) => ({
    flowType: "playbook" as const,
    flowId: r.flowId,
    flowName: r.flowName ?? "Playbook",
    runCount: r.runCount,
    latestRunId: r.latestRunId,
    latestStatus: runStatusOfPlaybookRun(r.latestStatus),
    // `max(startedAt)` is a RAW SQL aggregate — postgres.js returns it as a
    // STRING, not a Date (the `drizzleSql<Date>` above is a compile-time cast
    // only). Coerce so `latestStartedAt` really is the `Date` its type claims;
    // without it the `.getTime()` sort in listRunGroups throws at runtime.
    latestStartedAt: new Date(r.latestStartedAt),
    hasRunning: r.hasRunning ?? false,
    completedCount: r.completedCount,
    failedCount: r.failedCount,
    stoppedCount: r.stoppedCount,
    recentFailedCount: r.recentFailedCount,
    runningCount: r.runningCount,
    durationSampleCount: r.durationSampleCount,
    medianDurationMs: roundMs(r.medianDurationMs),
    lastDurationMs: roundMs(r.lastDurationMs),
  }));
}

// ── Public: get one run + its activity timeline ──────────────────────────────

export interface GetRunInput {
  userId: string;
  flowType: FlowType;
  /** The run id (ledger row id, or captureId/correlationId for capture). */
  id: string;
  /** Honour the session roster branch — see {@link ListRunsInput.roster}. */
  roster?: boolean;
  /**
   * The run's start, when the caller knows it (the feed row it opened). The
   * events-backed runs then read from `startedAt - RUN_DETAIL_LEAD_MS`
   * instead of the whole history.
   */
  startedAt?: Date;
}

/**
 * One run + its flow-agnostic activity timeline. Rich timelines: automation
 * steps, capture decision/trace events. Playbook/session runs carry a channelId
 * — their message-level story is the channel, opened by the UI (not duplicated).
 */
/** One run's detail, with where it ran (`run-where.ts`) on its run. */
export async function getRun(
  input: GetRunInput
): Promise<UnifiedRunDetail | null> {
  const detail = await getRunDetail(input);
  if (!detail) return null;
  const [run] = await withRunWhere([detail.run]);
  return { ...detail, run: run! } as UnifiedRunDetail;
}

async function getRunDetail(
  input: GetRunInput
): Promise<UnifiedRunDetail | null> {
  const { userId, flowType, id, roster = false } = input;
  const hinted: LedgerScope =
    input.startedAt && !Number.isNaN(input.startedAt.getTime())
      ? { since: runDetailSince({ startedAt: input.startedAt }) }
      : {};

  if (flowType === "automation") {
    const [run] = await listAutomationRuns(
      userId,
      undefined,
      {},
      1,
      undefined,
      id
    );
    if (!run) return null;
    // Detail-only fields not carried on the list-row: the run's content
    // (trigger payload, outputSummary, error texts, steps), as this reader may
    // read it, and the definition snapshot — the source of the node labels.
    const read = await readRunContent(
      AccessContext.operator({ userId }),
      run.id
    );
    if (!read) return null;
    const { run: meta, steps } = read;
    // nodeId → human label / node type, from the snapshot the run executed (no
    // new query — the snapshot rides on the run row). Falls back to the nodeId
    // per step; nodeType is null where the snapshot has none.
    const definitionSnapshot = parseRunDefinitionSnapshot(
      meta.definitionSnapshot
    );
    const pathTaken = parseRunPathTaken(meta.pathTaken);
    // The session the worker opened for this run, when the viewer may read it
    // (D1). Newest first: a run whose first delivery was retried may have been
    // re-opened.
    const [runSession] = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          drizzleSql`${focusSessions.metadata}->>'automationRunId' = ${run.id}::text`,
          sessionReadableWhere({ userId, roster })
        )
      )
      .orderBy(desc(focusSessions.createdAt))
      .limit(1);
    const nodeLabelById = buildNodeLabelMap(definitionSnapshot);
    const nodeTypeById = buildNodeTypeMap(definitionSnapshot);
    const activity: AutomationStepActivityItem[] = steps
      .map((s) => {
        const nodeLabel = nodeLabelById.get(s.nodeId) ?? null;
        return {
          id: s.id,
          at: s.completedAt ?? s.startedAt ?? null,
          kind: "step" as const,
          status: s.status,
          // Human node name where the snapshot has one; the node id otherwise.
          label: nodeLabel ?? s.nodeId,
          hint: s.errorMessage ?? null,
          detail: {
            output: s.output,
            resolvedInputs: s.resolvedInputs,
            // Per-step timing for the RunDetailPanel duration bars.
            startedAt: s.startedAt,
            completedAt: s.completedAt,
            // Per-node drill: raw id + resolved label + the command (if any).
            nodeId: s.nodeId,
            nodeLabel,
            commandId: s.commandId ?? null,
            // AI diagnose payload (RunDetailPanel's "Explain failure"): the
            // step's own error and its node type from the snapshot.
            errorMessage: s.errorMessage ?? null,
            nodeType: nodeTypeById.get(s.nodeId) ?? null,
            // AI telemetry across the pod↔IS seam (0224). NULL on a non-AI
            // step, and on any step run before the IS started returning it.
            // `finishReason` is what turns `out (empty)` from a dead end into
            // an answer — `length` = truncated, `content-filter` = refused,
            // `stop` + tokensOut 0 = the model said nothing.
            finishReason: s.finishReason ?? null,
            tokensIn: s.tokensIn ?? null,
            tokensOut: s.tokensOut ?? null,
            tokensUsed: s.tokensUsed ?? null,
          },
        };
      })
      .sort(byAtAsc);
    return {
      run: {
        ...run,
        flowType: "automation",
        error: meta.errorMessage ?? null,
        summary:
          typeof meta.outputSummary?.summary === "string"
            ? meta.outputSummary.summary
            : null,
      },
      activity,
      trigger: {
        triggeredBy: run.triggeredBy,
        payload: meta.triggerPayload ?? null,
      },
      outputSummary: meta.outputSummary ?? null,
      playbookDetail: null,
      sessionId: runSession?.id ?? null,
      // The flow definition this run executed — lets the UI render the graph.
      definitionSnapshot,
      // Which edges of that graph the run actually walked. NULL = unknown
      // (pre-0214 run, or one that never executed a node) — not "nothing pruned".
      pathTaken,
    };
  }

  if (flowType === "capture") {
    const [run] = await listCaptureRuns(userId, {}, 1, undefined, id);
    if (!run || !run.correlationId)
      return run
        ? {
            run: { ...run, flowType: "capture" },
            activity: [],
            trigger: null,
            outputSummary: null,
            playbookDetail: null,
            definitionSnapshot: null,
            pathTaken: null,
          }
        : null;
    // Narrowed above; a const keeps it narrowed inside the query callback.
    const correlationId = run.correlationId;
    const rows = await readEvents({ since: runDetailSince(run) }, (ev) =>
      db
        .select({
          id: ev.c.id,
          at: ev.c.timestamp,
          subjectType: ev.c.subjectType,
          action: ev.c.type,
          data: ev.c.data,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.correlationId, correlationId),
            inArray(ev.c.subjectType, [AI_DECISION, AI_PROCESSING])
          )
        )
    );
    const activity: RunActivityItem[] = rows
      .map((e) => {
        const data = (e.data ?? {}) as Record<string, unknown>;
        const kind =
          typeof data.kind === "string" ? (data.kind as string) : e.subjectType;
        const reason =
          typeof data.reason === "string" ? (data.reason as string) : null;
        return {
          id: e.id,
          at: e.at ?? null,
          kind,
          status: null,
          label: reason ? `${e.action}: ${reason}` : e.action,
          hint:
            typeof data.fixHint === "string" ? (data.fixHint as string) : null,
          detail: data,
        };
      })
      .sort(byAtAsc);
    return {
      run: { ...run, flowType: "capture" },
      activity,
      trigger: null,
      outputSummary: null,
      playbookDetail: null,
      definitionSnapshot: null,
      pathTaken: null,
    };
  }

  // Mirrors the "capture" branch above (same correlationId-keyed event join) —
  // permission-check now writes correlationId as a COLUMN on the auto-approve
  // receipt, which is what makes the receipt joinable to its spine events at all.
  if (flowType === "agent_write") {
    const [run] = await listAgentWriteRuns(userId, hinted, 1, undefined, id);
    if (!run) return null;
    const base = {
      trigger: null,
      outputSummary: null,
      playbookDetail: null,
      definitionSnapshot: null,
      pathTaken: null,
    } as const;
    if (!run.correlationId)
      return {
        run: { ...run, flowType: "agent_write" as const },
        activity: [],
        ...base,
      };
    // Narrowed above; a const keeps it narrowed inside the query callback.
    const correlationId = run.correlationId;
    const rows = await readEvents({ since: runDetailSince(run) }, (ev) =>
      db
        .select({
          id: ev.c.id,
          at: ev.c.timestamp,
          subjectType: ev.c.subjectType,
          action: ev.c.type,
          data: ev.c.data,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.correlationId, correlationId),
            eq(ev.c.userId, userId)
          )
        )
    );
    const activity: RunActivityItem[] = rows
      .map((e) => {
        const data = (e.data ?? {}) as Record<string, unknown>;
        return {
          id: e.id,
          at: e.at ?? null,
          kind:
            typeof data.kind === "string"
              ? (data.kind as string)
              : e.subjectType,
          status: null,
          label: e.action,
          hint:
            typeof data.fixHint === "string" ? (data.fixHint as string) : null,
          detail: data,
        };
      })
      .sort(byAtAsc);
    return {
      run: { ...run, flowType: "agent_write" as const },
      activity,
      ...base,
    };
  }

  // Mirrors the "capture" branch above verbatim (same correlationId-keyed
  // ai_decision/ai_processing join) — the executor stamps correlationId +
  // emits an ai_decision on approval (see approve-executors.ts's
  // `capability.run` executor).
  if (flowType === "capability") {
    // A BOX run answers with its own story (script, computer, evidence).
    const box = await loadBoxRunDetail(userId, id);
    if (box) {
      return {
        run: { ...box.run, flowType: "capability" },
        activity: [],
        trigger: null,
        outputSummary: null,
        playbookDetail: null,
        definitionSnapshot: null,
        pathTaken: null,
        boxRun: box.boxRun,
      };
    }
    // A HOSTED VERB run answers with its host job: its steps as activity,
    // its evidence (files, log, verdict) as the output.
    const hosted = await loadHostVerbRunDetail(userId, id);
    if (hosted) {
      const steps = hosted.job.evidence?.steps ?? [];
      return {
        run: { ...hosted.run, flowType: "capability" },
        activity: steps.map((st, i) => ({
          id: `${hosted.job.id}:${i}`,
          at: hosted.job.finishedAt ?? hosted.job.queuedAt,
          kind: "host_job_step",
          status: st.ok ? "completed" : "failed",
          label: st.name,
          hint: st.detail ?? null,
          detail: st as unknown as Record<string, unknown>,
        })),
        trigger: null,
        outputSummary: {
          computer: hosted.computerName,
          recipe: (hosted.job.spec as { recipe?: string }).recipe ?? null,
          capabilityKey:
            (hosted.job.spec as { capabilityKey?: string }).capabilityKey ??
            null,
          parameters: hosted.job.parameters,
          evidence: hosted.job.evidence,
        },
        playbookDetail: null,
        definitionSnapshot: null,
        pathTaken: null,
      };
    }
    const [run] = await listCapabilityRuns(userId, hinted, 1, undefined, id);
    if (!run) return null;
    // A PROPOSAL-backed run stores its output in `data.runResult` on approval
    // (approve-executors.ts) — its `run.id` is the proposal row id. A DIRECT run
    // has NO proposal (`run.id` is its correlationId), and carries its output in
    // the `capability_run` event's `data.runResult` instead — read below.
    const [proposalRow] = await db
      .select({ data: proposals.data })
      .from(proposals)
      .where(eq(proposals.id, run.id))
      .limit(1);
    let runResult = (proposalRow?.data as Record<string, unknown> | null)
      ?.runResult;
    if (!run.correlationId)
      return {
        run: { ...run, flowType: "capability" },
        activity: [],
        trigger: null,
        outputSummary:
          runResult !== undefined ? boundRunResult(runResult) : null,
        playbookDetail: null,
        definitionSnapshot: null,
        pathTaken: null,
      };
    // Narrowed above; a const keeps it narrowed inside the query callback.
    const correlationId = run.correlationId;
    const rows = await readEvents({ since: runDetailSince(run) }, (ev) =>
      db
        .select({
          id: ev.c.id,
          at: ev.c.timestamp,
          subjectType: ev.c.subjectType,
          action: ev.c.type,
          data: ev.c.data,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.correlationId, correlationId),
            inArray(ev.c.subjectType, [AI_DECISION, AI_PROCESSING])
          )
        )
    );
    // DIRECT-run fallback: no proposal carried the output, so pull it off the
    // `capability_run` ai_decision event (executeCapability stamps a bounded copy
    // there). Proposal-backed runs keep the proposal value already read above.
    if (runResult === undefined) {
      for (const e of rows) {
        const d = (e.data ?? {}) as Record<string, unknown>;
        if (d.kind === CAPABILITY_RUN_EVENT_KIND && d.runResult !== undefined) {
          runResult = d.runResult;
          break;
        }
      }
    }
    const outputSummary =
      runResult !== undefined ? boundRunResult(runResult) : null;
    const activity: RunActivityItem[] = rows
      .map((e) => {
        const data = (e.data ?? {}) as Record<string, unknown>;
        const kind =
          typeof data.kind === "string" ? (data.kind as string) : e.subjectType;
        const reason =
          typeof data.reason === "string" ? (data.reason as string) : null;
        return {
          id: e.id,
          at: e.at ?? null,
          kind,
          status: null,
          label: reason ? `${e.action}: ${reason}` : e.action,
          hint:
            typeof data.fixHint === "string" ? (data.fixHint as string) : null,
          detail: data,
        };
      })
      .sort(byAtAsc);
    return {
      run: { ...run, flowType: "capability" },
      activity,
      trigger: null,
      outputSummary,
      playbookDetail: null,
      definitionSnapshot: null,
      pathTaken: null,
    };
  }

  if (flowType === "chat") {
    const [run] = await listChatRuns(userId, {}, 1, undefined, id);
    if (!run) return null;

    // Prefer durable chat_turn_events when present; fall back to the assistant
    // message's metadata.aiSteps (Discord agent-turn path does not always
    // append turn events, but does persist aiSteps on the reply).
    const eventRows = await db
      .select({
        id: chatTurnEvents.id,
        seq: chatTurnEvents.seq,
        type: chatTurnEvents.type,
        payload: chatTurnEvents.payload,
        createdAt: chatTurnEvents.createdAt,
      })
      .from(chatTurnEvents)
      .where(eq(chatTurnEvents.turnId, id));
    eventRows.sort((a, b) => a.seq - b.seq);

    let activity: RunActivityItem[];
    if (eventRows.length > 0) {
      activity = eventRows.map((e) => ({
        id: e.id,
        at: e.createdAt ?? null,
        kind: e.type,
        status: null,
        label: e.type,
        hint:
          typeof (e.payload as { error?: unknown } | null)?.error === "string"
            ? ((e.payload as { error: string }).error as string)
            : null,
        detail: e.payload ?? null,
      }));
    } else {
      const [turnMeta] = await db
        .select({
          assistantMessageId: chatTurns.assistantMessageId,
          error: chatTurns.error,
          status: chatTurns.status,
          startedAt: chatTurns.startedAt,
          completedAt: chatTurns.completedAt,
        })
        .from(chatTurns)
        .where(and(eq(chatTurns.id, id), eq(chatTurns.userId, userId)))
        .limit(1);

      const lifecycle: RunActivityItem = {
        id: run.id,
        at: turnMeta?.startedAt ?? run.startedAt,
        kind: "lifecycle",
        status: run.status,
        label: run.summary ?? run.flowName,
        hint: run.error ?? turnMeta?.error ?? null,
        detail: null,
      };

      let stepItems: RunActivityItem[] = [];
      if (turnMeta?.assistantMessageId) {
        const [msg] = await db
          .select({
            metadata: messages.metadata,
            timestamp: messages.timestamp,
            userId: messages.userId,
            channelId: messages.channelId,
          })
          .from(messages)
          .where(eq(messages.id, turnMeta.assistantMessageId))
          .limit(1);
        const [readable] = msg
          ? await messagesForReader(db, msg.channelId, [msg], userId)
          : [];
        const meta = (readable?.metadata ?? {}) as {
          aiSteps?: Array<Record<string, unknown>>;
        };
        const steps = Array.isArray(meta.aiSteps) ? meta.aiSteps : [];
        stepItems = steps.map((s, i) => {
          const stepId =
            typeof s.id === "string" ? s.id : `${run.id}-step-${i}`;
          const toolName =
            typeof s.toolName === "string" ? s.toolName : undefined;
          const content = typeof s.content === "string" ? s.content : "";
          const stepType = typeof s.type === "string" ? s.type : "step";
          return {
            id: stepId,
            at: msg?.timestamp ?? run.startedAt,
            kind: stepType,
            status: typeof s.status === "string" ? s.status : null,
            label: toolName ?? (content.slice(0, 80) || stepType),
            hint: typeof s.error === "string" ? s.error : null,
            detail: s,
          };
        });
      }
      activity = [...stepItems, lifecycle].sort(byAtAsc);
    }

    return {
      run: { ...run, flowType: "chat" },
      activity,
      trigger: null,
      outputSummary: null,
      playbookDetail: null,
      definitionSnapshot: null,
      pathTaken: null,
    };
  }

  // playbook / session — the run's story is what its agents DID: the SAME
  // session-activity read the session pages use, bookended by the run's own
  // lifecycle marker. (Until 2026-10-04 this returned the marker ALONE, so
  // run-detail's spine was empty for exactly the runs agents do.)
  // A playbook run is a ledger row, else a run session bound to the playbook
  // with no ledger row (listed under its session id, `listPlaybookRuns`).
  const ledgerRows =
    flowType === "playbook"
      ? await playbookLedgerRunRows(
          userId,
          undefined,
          {},
          1,
          undefined,
          id,
          roster
        )
      : [];
  const sessionBound =
    flowType === "playbook" && ledgerRows.length === 0
      ? await withPlaybookRunClock(
          await playbookSessionBoundRunRows(
            userId,
            undefined,
            {},
            1,
            undefined,
            id,
            roster
          )
        )
      : [];
  const [run] =
    flowType === "playbook"
      ? ledgerRows.length > 0
        ? await withPlaybookRunClock(ledgerRows)
        : sessionBound
      : await listSessionRuns(userId, {}, 1, undefined, id, roster);
  if (!run) return null;
  // Ledger runs get the rich per-kind footprint: produced / proposals / agents
  // / session card. Session runs, and a session bound to a playbook with no
  // ledger row, ARE their session.
  const playbookDetail =
    ledgerRows.length > 0
      ? await loadPlaybookRunDetail(userId, run.id, roster)
      : null;
  const activitySessionId =
    ledgerRows.length > 0 ? (playbookDetail?.session?.id ?? null) : run.id;
  const sessionActivity = activitySessionId
    ? await loadSessionActivity({ userId, roster }, activitySessionId)
    : null;
  const lifecycle: RunActivityItem = {
    id: run.id,
    at: run.startedAt,
    kind: "lifecycle",
    status: run.status,
    label: run.summary ?? run.flowName,
    hint: run.error ?? null,
    detail: null,
  };
  const activity: RunActivityItem[] = [
    lifecycle,
    ...sessionActivityItems(sessionActivity),
  ];
  return {
    run: { ...run, flowType },
    activity,
    trigger: null,
    outputSummary: null,
    playbookDetail,
    sessionActivity,
    definitionSnapshot: null,
    pathTaken: null,
  };
}

/**
 * The session activity as flat run-activity items, labelled by the ONE
 * derivation — so a reader of the flat list (the CLI's `synap diagnose`, Hub
 * `GET /runs/:id`) sees the same words run-detail groups.
 *
 * ONE representation of the facts: the wire (`sessionActivity`, beside this
 * list) is it. A flat item is its id, time, kind, status and WORDS only —
 * `detail` stays null rather than copying the wire item a second time.
 *
 * A partial read is never a silent short list: when a source was unreadable
 * the flat list ends with a `partial` item naming the sources — the flat
 * reader's copy of the wire's `unreadable`.
 */
function sessionActivityItems(
  wire: SessionActivityWire | null
): RunActivityItem[] {
  if (!wire) return [];
  const view = deriveRunActivity(wire);
  const labelled = new Map<string, string>();
  for (const s of view.waiting) labelled.set(s.id, s.label);
  for (const g of view.groups)
    for (const s of g.steps) labelled.set(s.id, s.label);
  if (view.now?.step) labelled.set(view.now.step.id, view.now.step.label);
  const items: RunActivityItem[] = wire.items.map((item) => ({
    id: item.id,
    at: item.at instanceof Date ? item.at : new Date(item.at),
    kind: item.kind,
    status: item.status,
    label: labelled.get(item.id) ?? item.title ?? item.kind,
    hint: item.error,
    detail: null,
  }));
  if (wire.unreadable.length > 0) {
    items.push({
      id: `partial:${wire.sessionId}`,
      at: null,
      kind: "partial",
      status: "failed",
      label: `Partly unreadable: ${wire.unreadable.map(humanizeToken).join(", ")}`,
      hint: "Some of this session's activity could not be read; what is listed is not all of it.",
      detail: { unreadable: [...wire.unreadable] },
    });
  }
  return items;
}

// ── Playbook run detail (produced / proposals / agents / session card) ────────

/** Per-derivation caps — one run's detail stays a handful of bounded queries. */
const RUN_PRODUCED_CAP = 200;
const RUN_PROPOSAL_CAP = 50;
const RUN_MESSAGE_SCAN_CAP = 500;

/**
 * A playbook run's rich footprint. The run's ONE session (playbook → one session
 * per run) is the derivation anchor; every list is user-floored and capped.
 */
async function loadPlaybookRunDetail(
  userId: string,
  runId: string,
  roster: boolean
): Promise<PlaybookRunDetail> {
  // The run's session card — through the ONE session read rule (decision D1).
  // The run row is workspace-floored; its session is content and is not.
  const [sess] = await db
    .select({
      id: focusSessions.id,
      goal: focusSessions.goal,
      status: focusSessions.status,
      currentStage: focusSessions.currentStage,
      progress: focusSessions.progress,
      expectedOutputs: focusSessions.expectedOutputs,
      verificationReport: focusSessions.verificationReport,
      channelId: focusSessions.channelId,
      metadata: focusSessions.metadata,
      runSnapshot: playbookRuns.definitionSnapshot,
      runStartedAt: playbookRuns.startedAt,
      runStopReason: playbookRuns.stopReason,
    })
    .from(playbookRuns)
    .innerJoin(focusSessions, eq(focusSessions.id, playbookRuns.sessionId))
    .where(
      and(eq(playbookRuns.id, runId), sessionReadableWhere({ userId, roster }))
    )
    .limit(1);

  if (!sess) {
    // Tell "this run has a session you may not open" apart from "no session",
    // so the run page renders a private-session placeholder instead of a blank.
    // Only the run's own `session_id` is read — never a session column.
    const [link] = await db
      .select({
        sessionId: playbookRuns.sessionId,
        createdBy: playbookRuns.createdBy,
        generation: playbookRuns.generation,
        runSnapshot: playbookRuns.definitionSnapshot,
      })
      .from(playbookRuns)
      .where(eq(playbookRuns.id, runId))
      .limit(1);
    // A ONE-SHOT run (`executor: "generate"`) has no session by design: its
    // record is the run row's `generation` (prompt, model, tokens) and its
    // result is the ONE proposal it filed on its subject. No room, so no
    // agents and no door to a session. The record is its CREATOR's: the
    // prompt quotes the subject's document and the person's own past drafts
    // and reject reasons, so for anyone else who sees the run row it is the
    // private placeholder, like a session they may not open.
    const generation = !link?.sessionId ? (link?.generation ?? null) : null;
    if (generation && link?.createdBy !== userId) {
      return {
        session: null,
        sessionPrivate: true,
        produced: [],
        proposals: [],
        agents: [],
      };
    }
    if (generation) {
      const filed = generation.proposal
        ? await loadRunProposals({ proposalId: generation.proposal.id }, userId)
        : { items: [] };
      return {
        session: null,
        sessionPrivate: false,
        produced: [],
        proposals: filed.items,
        agents: [],
        guidance: stampedGuidanceOf(link?.runSnapshot),
        generation,
      };
    }
    return {
      session: null,
      sessionPrivate: !!link?.sessionId,
      produced: [],
      proposals: [],
      agents: [],
    };
  }

  const [produced, proposalResult, trial, cost] = await Promise.all([
    loadRunProduced([sess.id], userId),
    loadRunProposals({ sessionId: sess.id }, userId),
    // A trial run's drafted text (the rule lab). THROWS on a failed read.
    readTrialDraft({
      metadata: sess.metadata,
      channelId: sess.channelId ?? null,
    }),
    // Why the run cost what it cost (plan 08e4fba7 §3.5): its turn ledger and
    // its agent-run telemetry, read on the session the viewer may open.
    loadNextRunStart(sess.id, runId, sess.runStartedAt).then(
      (nextRunStartedAt) =>
        loadRunCostRecord({
          runId,
          sessionId: sess.id,
          metadata: sess.metadata,
          startedAt: sess.runStartedAt,
          nextRunStartedAt,
          stopReason: sess.runStopReason ?? null,
        })
    ),
  ]);
  const agents = await loadRunAgents(
    sess.channelId ?? null,
    proposalResult.agentUserIds
  );

  return {
    sessionPrivate: false,
    session: {
      id: sess.id,
      goal: sess.goal,
      status: sess.status,
      currentStage: sess.currentStage ?? null,
      progress: sess.progress ?? null,
      expectedOutputs: sess.expectedOutputs ?? null,
      verificationReport: sess.verificationReport ?? null,
      channelId: sess.channelId ?? null,
    },
    produced,
    proposals: proposalResult.items,
    agents,
    guidance: stampedGuidanceOf(sess.runSnapshot),
    ...(trial ? { trial } : {}),
    cost,
  };
}

/**
 * When the session's NEXT run started, after `runId` (a session can host a
 * later run, a re-run): the telemetry from then on is that run's, not this
 * one's. `null` = this is the session's latest run.
 */
async function loadNextRunStart(
  sessionId: string,
  runId: string,
  startedAt: Date
): Promise<Date | null> {
  const [next] = await db
    .select({ startedAt: playbookRuns.startedAt })
    .from(playbookRuns)
    .where(
      and(
        eq(playbookRuns.sessionId, sessionId),
        gt(playbookRuns.startedAt, startedAt),
        ne(playbookRuns.id, runId)
      )
    )
    .orderBy(asc(playbookRuns.startedAt))
    .limit(1);
  return next?.startedAt ?? null;
}

/**
 * Entities the session produced — the SAME `session --produced--> entity` query
 * shape workflow-place's loadResults uses. Only entities the user can still see
 * (visible + not deleted) are surfaced.
 */
async function loadRunProduced(
  sessionIds: string[],
  userId: string
): Promise<RunProducedEntity[]> {
  if (sessionIds.length === 0) return [];
  const edges = await db
    .select({ toId: links.toId, createdAt: links.createdAt })
    .from(links)
    .where(
      and(
        eq(links.fromType, "session"),
        inArray(links.fromId, sessionIds),
        eq(links.toType, "entity"),
        eq(links.linkType, "produced"),
        workspaceLensWhere(links.workspaceId, userId)
      )
    )
    .orderBy(desc(links.createdAt))
    .limit(RUN_PRODUCED_CAP);
  if (edges.length === 0) return [];

  const entityIds = [...new Set(edges.map((e) => e.toId))];
  const rows = await db
    .select({ id: entities.id, title: entities.title, type: entities.type })
    .from(entities)
    .where(
      and(
        inArray(entities.id, entityIds),
        isNull(entities.deletedAt),
        // `entities` is ownerPrivate — bare `userVisibleWhere` admits pod-wide
        // NULL-workspace rows to ALL users. Use the canonical entity READ floor
        // (owner-gated NULL + membership + exposure + role-lens), identical to
        // entities.list, so a produced-entity title never leaks cross-tenant.
        accessScopeWhere({
          workspaceIdColumn: entities.workspaceId,
          entityIdColumn: entities.id,
          ownerColumn: entities.userId,
          userId,
          facetLens: true,
        })
      )
    );
  const byId = new Map(rows.map((r) => [r.id, r]));

  const out: RunProducedEntity[] = [];
  for (const e of edges) {
    const ent = byId.get(e.toId);
    if (!ent) continue;
    out.push({
      entityId: ent.id,
      title: ent.title ?? null,
      type: ent.type,
      producedAt: e.createdAt,
    });
  }
  return out;
}

/**
 * The proposalType → compact change class map. Honest: only where the vocabulary
 * carries a create/update/delete intent. Unknowns (capability.run,
 * messaging.external.send, run, join, import.graph, vault.request, …) map to
 * null and the caller reads the raw proposalType.
 */
function deriveChangeKind(
  proposalType: string
): "create" | "update" | "delete" | null {
  const t = proposalType.toLowerCase();
  if (t === "delete" || t.startsWith("delete") || t.endsWith(".delete"))
    return "delete";
  if (
    t === "create" ||
    t === "create_composite" ||
    // Structured imports create entities (import-orchestrator stamps
    // "capture.graph" with the sessionId set, so it reaches this ledger).
    t === "capture.graph" ||
    t === "import.graph" || // pre-unification rows still in the ledger
    t.startsWith("create") ||
    t.endsWith(".create")
  )
    return "create";
  if (
    t === "update" ||
    t === "edit" ||
    t === "ai_edit" ||
    t === "user_edit" ||
    t === "merge" ||
    t.endsWith(".update") ||
    t.endsWith(".edit")
  )
    return "update";
  return null;
}

/**
 * The session's proposals — the created/updated/removed ledger, capped. Mirrors
 * workflow-place's loadProposals shape; also harvests the distinct agent-user
 * ids (proposals.agentUserId) so the caller can resolve "who worked it".
 */
async function loadRunProposals(
  /** The session's proposals, or — a one-shot run has none — the one it filed. */
  of: { sessionId: string } | { proposalId: string },
  userId: string
): Promise<{ items: RunProposalItem[]; agentUserIds: string[] }> {
  const rows = await db
    .select({
      id: proposals.id,
      proposalType: proposals.proposalType,
      status: proposals.status,
      targetType: proposals.targetType,
      targetId: proposals.targetId,
      rejectionReason: proposals.rejectionReason,
      revisionHistory: proposals.revisionHistory,
      agentUserId: proposals.agentUserId,
      createdAt: proposals.createdAt,
      reviewedAt: proposals.reviewedAt,
    })
    .from(proposals)
    .where(
      and(
        "sessionId" in of
          ? eq(proposals.sessionId, of.sessionId)
          : eq(proposals.id, of.proposalId),
        userVisibleWhere(proposals.workspaceId, userId)
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(RUN_PROPOSAL_CAP);

  const agentUserIds = [
    ...new Set(rows.map((r) => r.agentUserId).filter((x): x is string => !!x)),
  ];
  const items: RunProposalItem[] = rows.map((r) => ({
    id: r.id,
    proposalType: r.proposalType,
    changeKind: deriveChangeKind(r.proposalType),
    status: r.status,
    targetType: r.targetType,
    targetId: r.targetId,
    rejectionReason: r.rejectionReason ?? null,
    revisionCount: Array.isArray(r.revisionHistory)
      ? r.revisionHistory.length
      : 0,
    createdAt: r.createdAt,
    reviewedAt: r.reviewedAt ?? null,
  }));
  return { items, agentUserIds };
}

/**
 * Best-effort distinct actors who worked the run. Two reliable agent-user
 * signals are unioned: proposal authors (proposals.agentUserId, FK-backed) and
 * routed AI-agent message authors (messages.routedTeammateId) in the run's
 * channel. Plain AI-agent messages are excluded — their `userId` is the
 * requesting owner, not the agent. Names resolve via the same fields the
 * proposal review UI uses (name / agentType / email); unresolved ids get a null
 * name rather than being dropped.
 */
async function loadRunAgents(
  channelId: string | null,
  proposalAgentIds: string[]
): Promise<RunAgent[]> {
  const sources = new Map<string, Set<"proposal" | "message">>();
  const mark = (id: string, src: "proposal" | "message") => {
    let set = sources.get(id);
    if (!set) sources.set(id, (set = new Set()));
    set.add(src);
  };
  for (const id of proposalAgentIds) mark(id, "proposal");

  if (channelId) {
    // One bounded scan of the run's channel — routed AI-agent authors only.
    const authorRows = await db
      .selectDistinct({ teammateId: messages.routedTeammateId })
      .from(messages)
      .where(
        and(
          eq(messages.channelId, channelId),
          eq(messages.authorType, "ai_agent"),
          isNull(messages.deletedAt),
          drizzleSql`${messages.routedTeammateId} IS NOT NULL`
        )
      )
      .limit(RUN_MESSAGE_SCAN_CAP);
    for (const r of authorRows) if (r.teammateId) mark(r.teammateId, "message");
  }

  const ids = [...sources.keys()];
  if (ids.length === 0) return [];

  const userRows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      userType: users.userType,
      agentType: users.agentType,
      agentMetadata: users.agentMetadata,
    })
    .from(users)
    .where(inArray(users.id, ids));
  const byId = new Map(userRows.map((u) => [u.id, u]));

  return ids.map((id) => {
    const u = byId.get(id);
    const set = sources.get(id)!;
    const source: RunAgent["source"] =
      set.has("proposal") && set.has("message")
        ? "both"
        : set.has("proposal")
          ? "proposal"
          : "message";
    return { id, name: u ? runAgentDisplayName(u) : null, source };
  });
}

/** Same precedence the proposal review UI uses: name → agentType → email. */
function runAgentDisplayName(row: {
  name: string | null;
  email: string;
  userType: string;
  agentType: string | null;
  agentMetadata: { agentType?: string; description?: string } | null;
}): string | null {
  if (row.name) return row.name;
  if (row.userType === "agent")
    return (
      row.agentType ??
      row.agentMetadata?.agentType ??
      row.agentMetadata?.description ??
      row.email ??
      null
    );
  return row.email || null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFinitePosition(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value.x === "number" &&
    Number.isFinite(value.x) &&
    typeof value.y === "number" &&
    Number.isFinite(value.y)
  );
}

function isAutomationNode(value: unknown): value is AutomationNode {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    isAutomationNodeType(value.type) &&
    isFinitePosition(value.position) &&
    isRecord(value.data)
  );
}

function isFlowDefinition(value: unknown): value is FlowDefinition {
  if (!isRecord(value)) return false;
  if (!Array.isArray(value.nodes) || !value.nodes.every(isAutomationNode)) {
    return false;
  }
  if (
    !Array.isArray(value.edges) ||
    !value.edges.every(
      (edge) =>
        isRecord(edge) &&
        typeof edge.id === "string" &&
        typeof edge.source === "string" &&
        typeof edge.target === "string"
    )
  ) {
    return false;
  }
  return (
    value.precondition === undefined || typeof value.precondition === "string"
  );
}

/**
 * Validate JSONB at the service boundary. Drizzle's `$type` is compile-time
 * only, while old imports and direct database writes can still carry malformed
 * shapes. Returning null keeps the UI honest: no trustworthy snapshot means no
 * graph, rather than a crash or a graph of the current definition.
 */
export function parseRunDefinitionSnapshot(
  value: unknown
): RunDefinitionSnapshot | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.version !== "number" ||
    !Number.isInteger(value.version) ||
    value.version < 1 ||
    !isFlowDefinition(value.flowDefinition) ||
    !validateFlowDefinition(value.flowDefinition).valid
  ) {
    return null;
  }
  return {
    version: value.version,
    flowDefinition: value.flowDefinition,
  };
}

/**
 * Validate path evidence independently from the definition snapshot. `null`
 * means unknown; empty arrays are meaningful and therefore preserved.
 */
export function parseRunPathTaken(value: unknown): RunPathTaken | null {
  if (!isRecord(value)) return null;
  if (
    !Array.isArray(value.traversedEdgeIds) ||
    !value.traversedEdgeIds.every((id) => typeof id === "string") ||
    !Array.isArray(value.prunedEdgeIds) ||
    !value.prunedEdgeIds.every((id) => typeof id === "string")
  ) {
    return null;
  }
  return {
    traversedEdgeIds: [...new Set(value.traversedEdgeIds)],
    prunedEdgeIds: [...new Set(value.prunedEdgeIds)],
  };
}

/**
 * nodeId → human label from an automation run's definition snapshot. Tolerant of
 * a missing/partial snapshot (returns an empty map). Prefers `data.label`, then
 * a command node's `commandTitle`, then a generic `name`.
 */
export function buildNodeLabelMap(
  snapshot: { flowDefinition?: { nodes?: unknown } | null } | null | undefined
): Map<string, string> {
  const map = new Map<string, string>();
  const nodes = snapshot?.flowDefinition?.nodes;
  if (!Array.isArray(nodes)) return map;
  for (const n of nodes) {
    if (!n || typeof n !== "object") continue;
    const node = n as { id?: unknown; data?: Record<string, unknown> };
    if (typeof node.id !== "string") continue;
    const d = node.data ?? {};
    const label =
      (typeof d.label === "string" && d.label) ||
      (typeof d.commandTitle === "string" && d.commandTitle) ||
      (typeof d.name === "string" && d.name) ||
      null;
    if (label) map.set(node.id, label);
  }
  return map;
}

/**
 * nodeId → node type (e.g. "command", "condition") from an automation run's
 * definition snapshot. Same tolerance/shape as `buildNodeLabelMap` — reads the
 * top-level `node.type` (the `AutomationNodeBase.type` union in
 * schema/automations.ts), not `node.data`.
 */
export function buildNodeTypeMap(
  snapshot: { flowDefinition?: { nodes?: unknown } | null } | null | undefined
): Map<string, AutomationNode["type"]> {
  const map = new Map<string, AutomationNode["type"]>();
  const nodes = snapshot?.flowDefinition?.nodes;
  if (!Array.isArray(nodes)) return map;
  for (const n of nodes) {
    if (!n || typeof n !== "object") continue;
    const node = n as { id?: unknown; type?: unknown };
    if (typeof node.id !== "string") continue;
    if (isAutomationNodeType(node.type)) map.set(node.id, node.type);
  }
  return map;
}

const AUTOMATION_NODE_TYPES: ReadonlySet<AutomationNode["type"]> = new Set([
  "trigger",
  "command",
  "condition",
  "delay",
  "output",
  "loop",
  "transform",
  "fetch",
  "query",
  "messages_query",
  "runs_query",
  "proposals_query",
  "switch",
  "skill",
  "capability",
  "sub_automation",
  "playbook_run",
  "entity_read",
  "related_entities",
  "compute",
  "select",
  "claim",
  "guard",
]);

function isAutomationNodeType(value: unknown): value is AutomationNode["type"] {
  return (
    typeof value === "string" &&
    AUTOMATION_NODE_TYPES.has(value as AutomationNode["type"])
  );
}

// ── helpers ──────────────────────────────────────────────────────────────────

function byAtAsc(a: { at: Date | null }, b: { at: Date | null }): number {
  return (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0);
}
