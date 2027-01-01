/**
 * Connection sync — the ONE door that mirrors a source-provider CONNECTION into
 * Synap entities.
 *
 * TRIGGERS (all land here): on connect (`enqueueConnectionSync` reason
 * `connect`), the CP webhook poke (`webhook`), and the scheduled tick
 * (`runScheduledConnectionSyncs`). Enqueued runs execute on the pg-boss
 * `connection-sync-run` queue.
 *
 * CONFIG vs STATE.
 *   - CONFIG is on the connection's provider tool row, under `metadata.sync`:
 *     `sync.enabled`, `sync.kinds.<kind>.{enabled,windowDays,itemLimit,sources}`
 *     — template defaults (nango-google.capability.json) ⊕ user override; a
 *     reconcile merges the template UNDER existing values, so overrides survive.
 *   - STATE is per CONNECTION (`cursor`, `phase`, `counts`, `proposalId`,
 *     `error`, `pageToken`, lease, skipped-item samples) and lives with the
 *     person's intake rules in `connection_sync_state` (`sync-state-store.ts`),
 *     never on the tool row: one workspace's tool row serves every member's
 *     connection, each member's mirror has its own cursor, and a tool row is
 *     returned whole to every member (finding b2c546a4).
 *
 * PHASE SWITCH, per connection:
 *   - FIRST run (no cursor) of every enabled kind → one bounded read per kind
 *     (`windowDays` / `itemLimit`) → ONE merged graph → ONE `import.graph`
 *     proposal (`data.connectionSync.keepSyncing: true`) → `review_ready`.
 *     While that proposal is pending, the kind waits (no duplicate proposals).
 *   - STEADY run → `resolveConnectionSyncDecision` (the connection's rule):
 *       `auto`    → page-by-page upsert through `EntityUpsertService`
 *                   (external link → kind dedup → strong identity signals).
 *                   Each write OWES its fact in its own transaction (the
 *                   event outbox): created, updated (a refresh), matched (a
 *                   record merged into one already in the pod, logged only)
 *                   or an edge, each carrying `data.sync` = { connectionId,
 *                   kind, runId, externalId, externalProvider }, tagged
 *                   `origin: "sync"` so search index + embeddings run and
 *                   non-opted automations do not;
 *       `propose` → one grouped proposal (`keepSyncing: false` — approving a
 *                   one-off review must not re-arm a rule the user turned off).
 *
 * RESUMABILITY. A steady auto run checkpoints `pageToken` after every landed
 * page, so a crash resumes from the next page with the same `since`. A
 * proposal-building run is bounded (itemLimit) and holds its graph in memory; a
 * crash re-reads it, and the content idempotency key returns the prior proposal
 * instead of filing a clone. Leases (15 min) keep two triggers from running the
 * same connection × kind at once and expire on their own after a crash.
 *
 * FAILURES are recorded, never swallowed: phase `failed` + `error` on the state,
 * a `failed` progress event, and a reconnect nudge for an auth failure.
 */

import "../../utils/object-room-floors.js";
import {
  keepConnectionRecordsPrivate,
  privateMatchingFor,
  type PrivateMatching,
  readerOfOwner,
} from "./private-landing.js";
import { roleVerdict } from "./role-verdict.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createLogger } from "@synap-core/core";
import {
  db,
  getDb,
  tools,
  eq,
  and,
  inArray,
  isNull,
  or,
  EntityUpsertService,
  RelationRepository,
  eventRepository,
  extractSignalsFromProperties,
  holdNoticesUntilCommit,
  resolveIdentity,
  resolveConnectionSyncDecision,
  type MailProvenance,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { withConnectionFacts } from "./sync-status-facts.js";
import { readableRunState } from "./sync-phase.js";
import { withLandsScope } from "./sync-lands-scope.js";
import { mergeSkipSamples, type SkipSamples } from "./skip-samples.js";
import {
  paceAfterCleanRun,
  paceAfterRateLimit,
  paceOf,
  samePace,
  type SyncPace,
} from "./sync-pacing.js";
import { dispatchOwed, getBoss, oweEvent, type OwedEvent } from "@synap/events";
import {
  memberPlanOf,
  membersSummary,
  type MemberPlan,
} from "./member-progress.js";
import {
  listedParents,
  runMemberPass,
  skippedParents,
  type ListedParent,
  type MemberEnv,
} from "./member-sync.js";
import {
  humanizeToken,
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import {
  acquireLease,
  findApprovedConnectionImport,
  isProviderSyncEnabled,
  patchKindState,
  proposalStatus,
  readOwnedConnectionIds,
  readToolKindStates,
  renewLease,
  resolveSyncConnections,
  resolveSyncTool,
  type KindStateKey,
  type KindSyncState,
} from "./sync-state-store.js";
import { scopeSyncStatusToUser } from "../../connectors/sync-status-scope.js";
import { resolveBroker } from "../../connectors/index.js";
import {
  FAILURE_ERROR_CLASSES,
  SOURCE_REMEDIES,
} from "@synap-core/types/failures";
import { sourceDisplayName } from "@synap-core/types/service-marks";
import {
  makeExternalLinkIdempotency,
  removedExternalIds,
} from "../../utils/entity-link-idempotency.js";
import {
  isConnectionAuthError,
  notifyConnectorUnhealthy,
  resolveNoticeChannelId,
} from "../connection-health/notify-connector-unhealthy.js";
import { submitSyncGraphToImport } from "../connector-import-bridge.js";
import { importGraphIdempotencyKey } from "../import/structuring.js";
import { findRejectedConnectionSyncImport } from "../../utils/pending-capture-dedup.js";
import { oweWithNoWrite } from "../../utils/nudge-fact.js";
import { auditLog } from "../../utils/audit-log.js";
import {
  echoAsRow,
  entityFactReceipt,
  type EchoRow,
} from "../entities/entity-fact.js";
import {
  channelMessageKey,
  emptySyncGraph,
  foldEventTwins,
  foldSameAsTwins,
  mergeSyncGraph,
  personRef,
  separateSyncCreates,
  type SyncGraph,
  type SyncGraphEntity,
  type SyncItemKey,
} from "./sync-graph.js";
import {
  bindChannelRecord,
  landChannelRecord,
} from "./land-channel-records.js";
import {
  getSyncKinds,
  getSyncProviders,
  type ResolvedKindSyncConfig,
  type SyncCounts,
  type SyncKindContext,
  type SyncKindHandler,
  type SyncPhase,
  type SyncProfileCounts,
  SyncReadError,
  syncFailureRemedy,
  type SyncFailure,
  type SyncWriteTx,
} from "./sync-kind-registry.js";
import {
  SKIP_REASONS,
  addMappedSkips,
  tallySkip,
  type SyncSkipCounts,
} from "./sync-skips.js";
import {
  declaredRecordRowsWhere,
  syncKindsFor,
} from "./declared-record-kinds.js";
import "./google-sync-kinds.js";
import "./storybook-sync.js";

export {
  registerSyncKind,
  getSyncKinds,
  getSyncProviders,
  type ResolvedKindSyncConfig,
  type SyncCounts,
  type SyncFetchPage,
  type SyncFetchRequest,
  type SyncKindContext,
  type SyncKindHandler,
  type SyncPhase,
  type SyncProfileCounts,
} from "./sync-kind-registry.js";
export {
  isProviderSyncEnabled,
  type ConnectionSyncRecord,
  type KindSyncState,
} from "./sync-state-store.js";

const logger = createLogger({ module: "connection-sync" });

/** The pg-boss queue runs are enqueued on. Mirrors `CONNECTION_SYNC_RUN_QUEUE` in @synap/jobs (pinned by connection-sync.test.ts). */
export const CONNECTION_SYNC_QUEUE = "connection-sync-run";
/** Duplicate triggers for one connection inside this window collapse into one job. */
const ENQUEUE_DEBOUNCE_SECONDS = 30;
const DAY_MS = 86_400_000;

export type SyncTriggerReason = "connect" | "cron" | "webhook" | "manual";

// ── Stored shapes ────────────────────────────────────────────────────────────────

export interface StoredKindSyncConfig {
  enabled?: boolean;
  windowDays?: number;
  itemLimit?: number;
  sources?: string[];
}

export interface ProviderSyncConfig {
  /** Master enable for this connection tool's sync. */
  enabled?: boolean;
  /** Pin the sync to ONE connection (secrets row) for this provider. */
  connectionId?: string;
  /** Optional channel (external id) for connection-health nudges. */
  announceChannelId?: string;
  kinds?: Record<string, StoredKindSyncConfig>;
}

interface ProviderToolMetadata {
  sync?: ProviderSyncConfig;
  [k: string]: unknown;
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : fallback;
}

export function resolveKindConfig(
  handler: SyncKindHandler,
  syncCfg: ProviderSyncConfig | undefined
): ResolvedKindSyncConfig {
  const stored = syncCfg?.kinds?.[handler.kind] ?? {};
  return {
    enabled:
      typeof stored.enabled === "boolean"
        ? stored.enabled
        : handler.defaults.enabled,
    windowDays: positiveInt(stored.windowDays, handler.defaults.windowDays),
    itemLimit: positiveInt(stored.itemLimit, handler.defaults.itemLimit),
    sources: Array.isArray(stored.sources)
      ? stored.sources.filter((s): s is string => typeof s === "string")
      : handler.defaults.sources,
  };
}

// ── Progress ─────────────────────────────────────────────────────────────────────

function zeroCounts(): SyncCounts {
  return { fetched: 0, created: 0, merged: 0, skipped: 0, byProfile: {} };
}

/** Tally one entity outcome under its profile — what a run FOUND, not what it read. */
function tallyProfile(
  byProfile: SyncProfileCounts,
  profileSlug: string,
  outcome: "created" | "merged",
  n = 1
): void {
  const tally = (byProfile[profileSlug] ??= { created: 0, merged: 0 });
  tally[outcome] += n;
}

/**
 * Add a page's skips (per reason) and the intake rules that made them (per
 * rule key) to a run's counts.
 */
function tallySkipped(
  counts: SyncCounts,
  mapped: {
    skipped: number;
    skippedBy?: SyncSkipCounts;
    skippedByRule?: Record<string, number>;
  }
): void {
  addMappedSkips(counts, mapped);
  for (const [key, n] of Object.entries(mapped.skippedByRule ?? {})) {
    const byRule = (counts.skippedByRule ??= {});
    byRule[key] = (byRule[key] ?? 0) + n;
  }
}

/**
 * What a kind's failure is stored as (`KindRun.fail`): its raw message (the
 * detail, never the headline) and its classified failure with ONE remedy
 * (Sources wave 9783abbc, defect 5). A read failure carries its class from
 * the capability layer; anything else thrown inside a kind (a mapper bug, a
 * DB fault) is classified only as far as the message honestly allows, and an
 * unclassified one is ours (`our_bug`).
 */
export function classifyKindFailure(err: unknown): {
  message: string;
  failure: SyncFailure;
} {
  const message = err instanceof Error ? err.message : String(err);
  const classified: SyncFailure =
    err instanceof SyncReadError
      ? err.failure
      : {
          errorClass: isConnectionAuthError(message) ? "auth" : "unknown",
        };
  return {
    message,
    failure: { ...classified, remedy: syncFailureRemedy(classified) },
  };
}

/**
 * One connection's provider quota within ONE tick (Sources wave 9783abbc,
 * live finding of 18 Dec 2026: the mail kind's reads spent Google's quota and
 * the contacts read that followed failed on the same 429). Kinds of a
 * connection already run one after another; once one is rate-limited, every
 * kind after it is HELD (it releases its lease and keeps its state, its
 * position and its phase), and the next tick runs it. The held kind is not
 * a failure: nothing it holds was read.
 *
 * A held kind gets the next turn ({@link longestWaitingFirst}): a kind
 * rate-limited every tick can never starve the kinds behind it (live, 19 Dec
 * 2026: mail hit 429 each tick before contacts, which had not run for nine
 * hours).
 */
class ConnectionQuota {
  readonly held = new Set<KindRun>();
  private limited = false;

  /** Whether `run` must wait for the next tick; notes a rate limit seen before it. */
  async holds(run: KindRun): Promise<boolean> {
    if (!this.limited) return false;
    this.held.add(run);
    await patchKindState(run.ctx, { leaseUntil: null });
    return true;
  }

  /** A run that failed on the provider's rate limit spends the connection's quota for this tick. */
  note(run: KindRun): void {
    if (run.failure?.errorClass === "rate_limited") this.limited = true;
  }
}

/**
 * When a kind last had its turn: its last run's end (`lastRunAt`, stamped
 * whatever the run's outcome), 0 when it never ran. A kind HELD by the
 * connection's quota, or left alone while it waits for a retry, keeps its
 * older time.
 */
function lastTurn(run: KindRun): number {
  const at = run.state.lastRunAt ? Date.parse(run.state.lastRunAt) : 0;
  return Number.isNaN(at) ? 0 : at;
}

/**
 * The order the kinds of one connection read in within a tick: the kind that
 * waited longest first (the kinds' own order breaks a tie). A kind the
 * connection's quota held, or one rate-limited every tick, cannot keep the
 * others behind it: the rate-limited kind ran last, so it goes after them
 * next time (Sources dogfood round 3, 19 Dec 2026).
 */
function longestWaitingFirst(runs: readonly KindRun[]): KindRun[] {
  return [...runs].sort((a, b) => lastTurn(a) - lastTurn(b));
}

/** The connection was removed while its run was reading: stop, record nothing. */
class ConnectionGoneError extends Error {
  constructor() {
    super("The connection was removed during the run");
    this.name = "ConnectionGoneError";
  }
}

/** Whether any kind of the connection carries the person's pause. */
function pausedConnection(
  states: Map<string, Map<string, KindSyncState>>,
  connectionId: string
): boolean {
  return [...states.values()].some((m) => m.get(connectionId)?.paused === true);
}

/** The person paused the source while its run was reading: stop at this page. */
class SourcePausedError extends Error {
  constructor() {
    super("The source was paused during the run");
    this.name = "SourcePausedError";
  }
}

/** One connection × kind inside a run: its context, state, and phase reporter. */
class KindRun {
  phase: SyncPhase | undefined;
  counts: SyncCounts;
  proposalId: string | undefined;
  error: string | undefined;
  failure: SyncFailure | undefined;
  /** The read stopped at `itemLimit` with records still unread. */
  truncated = false;
  /** The newest skipped items per reason (the feed's samples), once this run skipped one. */
  private skipSamples: SkipSamples | undefined;
  /**
   * Channel records read by a run that cannot write them (a proposal run):
   * they land on the first `auto` run (`recordsSince`).
   */
  heldRecords = { channels: 0, messages: 0 };

  constructor(
    readonly handler: SyncKindHandler,
    readonly ctx: SyncKindContext,
    readonly state: KindSyncState
  ) {
    this.counts = zeroCounts();
  }

  /**
   * Count a mapped page's skips and keep the items it skipped as samples
   * (founder: 20 per rule), stored with the run's next state write.
   */
  tallyMapped(mapped: ReturnType<SyncKindHandler["mapItems"]>): void {
    tallySkipped(this.counts, mapped);
    if (!mapped.skippedItems?.length) return;
    this.skipSamples = mergeSkipSamples(
      this.skipSamples ?? this.state.skipSamples,
      mapped.skippedItems,
      new Date().toISOString()
    );
  }

  /** Persist state and emit a progress event when the phase changes. */
  async advance(phase: SyncPhase, patch: KindSyncState = {}): Promise<void> {
    const changed = phase !== this.phase;
    this.phase = phase;
    await patchKindState(this.ctx, {
      ...patch,
      phase,
      counts: this.counts,
      runId: this.ctx.runId ?? null,
      ...(this.skipSamples ? { skipSamples: this.skipSamples } : {}),
    });
    if (changed) await emitProgress(this);
  }

  /**
   * Extend the lease at a page boundary, so a long read is not taken over. A
   * connection removed while the run reads has no state to write any more
   * (`patchKindState` writes only for a live connection): the run stops
   * quietly (`ConnectionGoneError`), never leaving a ghost row behind.
   */
  async renew(): Promise<void> {
    const renewed = await renewLease(this.ctx);
    if (!renewed) throw new ConnectionGoneError();
    if (renewed === "paused") throw new SourcePausedError();
  }

  /**
   * Terminal phase: stamp lastRunAt, release the lease. A run that did not
   * fail paces its provider back up (`paceAfterCleanRun`): its rate-limit
   * streak resets, one more full-content read at once.
   */
  async finish(phase: SyncPhase, patch: KindSyncState = {}): Promise<void> {
    const pace = phase === "failed" ? undefined : this.cleanPace();
    await this.advance(phase, {
      ...patch,
      ...(pace ? { pace } : {}),
      lastRunAt: new Date().toISOString(),
      leaseUntil: null,
    });
  }

  /** The pace a clean run leaves; undefined when it is unchanged. */
  private cleanPace(): SyncPace | undefined {
    const was = paceOf(this.state);
    const next = paceAfterCleanRun(was);
    return samePace(was, next) ? undefined : next;
  }

  async fail(err: unknown): Promise<void> {
    if (err instanceof ConnectionGoneError) {
      // Removed mid-run: nothing to record (the state went with it), nobody
      // to tell. The result says so.
      this.phase = "failed";
      this.error = err.message;
      logger.info(
        {
          provider: this.ctx.provider,
          kind: this.ctx.kind,
          connectionId: this.ctx.connectionId,
        },
        "connection sync: the connection was removed during the run; stopped"
      );
      return;
    }
    if (err instanceof SourcePausedError) {
      // Paused mid-run: not a failure. What a page checkpointed stays (the
      // resume reads on from it); only the lease is let go.
      await patchKindState(this.ctx, { leaseUntil: null });
      return;
    }
    const { message, failure } = classifyKindFailure(err);
    // A rate limit paces the kind (`sync-pacing.ts`): it waits before its next
    // run, until the provider's own time or, when it named none (Google's 429
    // carries no Retry-After), a backoff that doubles per rate-limited run in
    // a row; and it reads fewer at once. The wait is the failure's `retryAt`:
    // the scheduler honours it, the page says it.
    let pace: SyncPace | undefined;
    if (failure.errorClass === "rate_limited") {
      const paced = paceAfterRateLimit(
        paceOf(this.state),
        Date.now(),
        failure.retryAt
      );
      pace = paced.pace;
      failure.retryAt = paced.retryAt;
    }
    this.error = message;
    this.failure = failure;
    logger.warn(
      {
        err,
        provider: this.ctx.provider,
        kind: this.ctx.kind,
        connectionId: this.ctx.connectionId,
      },
      "connection sync: kind run failed"
    );
    // pageToken + cursor are left as they were, so the next run resumes.
    await this.finish("failed", {
      error: message,
      failure,
      ...(pace ? { pace } : {}),
    });
    if (this.handler.brokered !== false) {
      await reportSyncFailure(this.ctx, failure, message, this.state);
    }
    if (
      failure.errorClass === "auth" ||
      failure.errorClass === "no_connection" ||
      isConnectionAuthError(message)
    ) {
      await notifyConnectorUnhealthy({
        connectorKey: this.ctx.provider,
        connectorName: humanizeToken(this.ctx.provider),
        reconnectHint: "Sign in again in the app (Sources › Add a source).",
        userId: this.ctx.owner,
        workspaceId: this.ctx.workspaceId,
        watermarkToolId: this.ctx.toolId,
        discordTeamChannelId: resolveNoticeChannelId(
          this.ctx.toolMetadata,
          (this.ctx.toolMetadata.sync as ProviderSyncConfig | undefined)
            ?.announceChannelId
        ),
        errorMessage: message,
      });
    }
  }

  result(): KindSyncResult {
    return {
      phase: this.phase ?? "failed",
      counts: this.counts,
      ...(this.proposalId ? { proposalId: this.proposalId } : {}),
      ...(this.error ? { error: this.error } : {}),
      ...(this.failure ? { failure: this.failure } : {}),
    };
  }
}

/**
 * Tell the broker's operator (the Control Plane, on a managed pod) that a kind
 * failed — only when the failure CHANGED since this kind's last run. A cron
 * tick re-running into the same wall every 15 minutes is one incident, not
 * ninety-six a day. `prior` is the state read at lease time, before this run
 * advanced it; a manual "sync now" clears the prior error first, so a retry the
 * user asked for that fails again IS reported — a new data point.
 *
 * Best-effort by design: the failure is already persisted on the pod's own
 * sync status (what the user sees). An undelivered report is LOGGED at error,
 * never silently dropped, and never turns the run itself into a crash.
 */
async function reportSyncFailure(
  ctx: SyncKindContext,
  failure: SyncFailure,
  message: string,
  prior: KindSyncState
): Promise<void> {
  if (
    prior.phase === "failed" &&
    prior.error === message &&
    prior.failure?.errorClass === failure.errorClass
  ) {
    return;
  }
  try {
    const resolved = await resolveBroker("nango");
    if (!resolved.ok) {
      logger.error(
        { reason: resolved.reason, provider: ctx.provider, kind: ctx.kind },
        "connection sync: failure not reported — no broker resolved"
      );
      return;
    }
    await resolved.broker.reportSyncFailure({
      provider: ctx.provider,
      kind: ctx.kind,
      connectionId: ctx.connectionId,
      errorClass: failure.errorClass,
      message: message.slice(0, 2000),
    });
  } catch (err) {
    logger.error(
      { err, provider: ctx.provider, kind: ctx.kind },
      "connection sync: failure report was not delivered"
    );
  }
}

/**
 * The progress SIGNAL (a projection signal, plan decision E2): owed through
 * the event outbox, merged per connection and kind per minute (the minute's first
 * inline, the rest folded into ONE trailing row with the latest counts), no
 * `events` row. The signal is this transaction's only write. Never throws: a
 * sync never fails for its progress hint.
 */
async function emitProgress(run: KindRun): Promise<void> {
  try {
    const owed = await db.transaction((tx) =>
      oweEvent(tx, {
        subjectType: "connection_sync",
        action: "progress",
        subjectId: run.ctx.connectionId,
        userId: run.ctx.owner,
        workspaceId: run.ctx.workspaceId,
        data: {
          provider: run.ctx.provider,
          kind: run.ctx.kind,
          phase: run.phase,
          counts: run.counts,
          ...(run.proposalId ? { proposalId: run.proposalId } : {}),
          ...(run.error ? { error: run.error } : {}),
          ...(run.failure ? { failure: run.failure } : {}),
        },
        origin: "sync",
        // One connection syncs several kinds: each kind's minute folds apart,
        // so one kind's latest counts never overwrite another's.
        signalPart: run.ctx.kind,
        delivery: "signal",
      })
    );
    await dispatchOwed(owed);
  } catch (err) {
    logger.warn(
      { err, provider: run.ctx.provider, kind: run.ctx.kind },
      "connection sync: progress signal not owed"
    );
  }
}

// ── Reading ──────────────────────────────────────────────────────────────────────

interface ReadWindow {
  mode: "initial" | "steady";
  since: string | null;
  windowStart: string;
  windowEnd: string;
  /** A re-read: every item of the window, no steady-only filter. */
  reread?: boolean;
}

function readWindow(
  run: KindRun,
  mode: "initial" | "steady",
  /** The run writes the items' own channel records (steady `auto`). */
  records = false
): ReadWindow {
  const now = Date.now();
  const span = run.ctx.kindConfig.windowDays * DAY_MS;
  const ordinaryStart = new Date(now - span).toISOString();
  // A re-read lists the items of the window from the date the person chose
  // (the intake allows a day before the window: its grace for a midnight pick).
  const reread =
    mode === "steady" && records ? (run.state.rereadFrom ?? null) : null;
  const windowStart = reread ?? ordinaryStart;
  return {
    ...(reread ? { reread: true } : {}),
    mode,
    since:
      mode !== "steady"
        ? null
        : records && run.handler.writesRecords
          ? recordsReadSince(run.state, windowStart)
          : (run.state.cursor ?? null),
    windowStart,
    windowEnd: new Date(now + span).toISOString(),
  };
}

/**
 * Where a run that writes a kind's channel records reads from: the earliest
 * time whose records are not stored (`recordsSince`), else the cursor. A
 * connection that synced before its items landed as records (no
 * `recordsSince` at all) reads the first-import window once.
 */
function recordsReadSince(
  state: KindSyncState,
  windowStart: string
): string | null {
  if (state.recordsSince === undefined) return windowStart;
  if (state.recordsSince === null) return state.cursor ?? null;
  const cursor = state.cursor ?? null;
  return cursor && Date.parse(cursor) < Date.parse(state.recordsSince)
    ? cursor
    : state.recordsSince;
}

/**
 * Read pages from `pageToken` until `itemLimit` (per call) or the last page and
 * fold them into one graph. `nextPageToken` is non-null when the limit stopped
 * the read with records still unread.
 */
async function readAll(
  run: KindRun,
  window: ReadWindow,
  pageToken: string | null = null
): Promise<{ graph: SyncGraph; nextPageToken: string | null }> {
  const graph = emptySyncGraph();
  const limit = run.ctx.kindConfig.itemLimit;
  let fetched = 0;
  do {
    const remaining = limit - fetched;
    const page = await run.handler.fetchPage(run.ctx, {
      ...window,
      pageToken,
      pageSize: remaining,
    });
    const items = page.items.slice(0, remaining);
    fetched += items.length;
    run.counts.fetched += items.length;
    const mapped = run.handler.mapItems(items, run.ctx);
    run.tallyMapped(mapped);
    mergeSyncGraph(graph, mapped.graph);
    pageToken = page.nextPageToken;
    if (pageToken && fetched < limit) await run.renew();
  } while (pageToken && fetched < limit);
  run.truncated = pageToken !== null;
  return { graph, nextPageToken: pageToken };
}

// ── Writing ──────────────────────────────────────────────────────────────────────

async function findExistingAcross(
  handlers: SyncKindHandler[],
  entity: SyncGraphEntity,
  ctx: SyncKindContext
): Promise<string | null> {
  for (const h of handlers) {
    if (!h.findExisting) continue;
    const id = await h.findExisting(entity, ctx);
    if (id) return id;
  }
  return null;
}

function linkIdempotency(owner: string, source: string) {
  return makeExternalLinkIdempotency(db, {
    namespace: "connection-sync",
    provider: source,
    userId: owner,
  });
}

/**
 * The records of a graph a person removed from the pod: this source's link to
 * them is known, and what it names is gone. They are not proposed again as new
 * (a write the rule applies already lands on the removed record and brings
 * nothing back, `EntityUpsertService`). A record removed because its import was
 * UNDONE is not one of them: that import may be asked again. Asked only about a
 * record NOTHING live matched (its link, a universal code, a strong identity).
 */
async function removedRefs(
  read: readonly SyncGraphEntity[],
  ctx: SyncKindContext
): Promise<ReadonlySet<string>> {
  const bySource = new Map<string, SyncGraphEntity[]>();
  for (const e of read) {
    const of = bySource.get(e.identity.source);
    if (of) of.push(e);
    else bySource.set(e.identity.source, [e]);
  }
  const refs = new Set<string>();
  for (const [source, of] of bySource) {
    const removed = await removedExternalIds(db, {
      provider: source,
      externalIds: of.map((e) => e.identity.externalId),
      userId: ctx.owner,
      connectionId: ctx.connectionId,
    });
    for (const { ref, identity } of of) {
      if (removed.has(identity.externalId)) refs.add(ref);
    }
  }
  return refs;
}

/** The graph without these records, nor the links they were an end of. */
function withoutRefs(graph: SyncGraph, refs: ReadonlySet<string>): SyncGraph {
  if (refs.size === 0) return graph;
  return {
    ...graph,
    entities: graph.entities.filter((e) => !refs.has(e.ref)),
    relations: graph.relations.filter(
      (r) => !refs.has(r.sourceRef) && !refs.has(r.targetRef)
    ),
  };
}

/**
 * Graph → composite operations for ONE proposal. Events that are the same event
 * (title + start) are folded into one first (`foldEventTwins`). An entity
 * already in the pod (external link → kind dedup → strong identity signal) is
 * pinned as `existingEntityId`, so approval links rather than duplicates.
 */
export async function buildSyncGraphOperations(
  input: SyncGraph,
  handlers: SyncKindHandler[],
  ctx: SyncKindContext,
  /** The space a pod-level record is filed for, by entity (creates only). */
  homeOf: (e: SyncGraphEntity) => string | null | undefined = () =>
    ctx.landing?.homeWorkspaceId
): Promise<{
  operations: CompositeProposalOperation[];
  /** ref → the entity it already matches in the pod. */
  existingIds: Map<string, string>;
  /** The graph the operations were built from (twins folded). */
  graph: SyncGraph;
  /** Refs matched by a universal code that still need their own link written. */
  newLinkRefs: Set<string>;
  /** Refs left out: a person removed the record and nothing live matches it. */
  leftOut: ReadonlySet<string>;
}> {
  const read = foldSameAsTwins(foldEventTwins(input));
  const removed = await removedRefs(read.entities, ctx);
  const leftOut = new Set<string>();
  const operations: CompositeProposalOperation[] = [];
  const existingIds = new Map<string, string>();
  /**
   * Records matched onto a record already in the pod by a universal code, with
   * no link of their own yet: their link is NEW work even though the record is
   * not (`nothingNew` must not call it a re-read).
   */
  const newLinkRefs = new Set<string>();
  /** Refs of a personal connection's items matched to a record others read: nothing is written on it. */
  const privateHeld = new Set<string>();
  const personal = await privateMatchingFor(ctx);
  if (personal) await primeMatches(read.entities, handlers, ctx, personal);
  for (const e of read.entities) {
    const match = await findMatch(e, handlers, ctx, personal);
    if (match.held) {
      privateHeld.add(e.ref);
      continue;
    }
    const adopted = match.knownId ? null : match.adopted;
    const existingId = match.knownId ?? match.adopted ?? match.strongId;
    if (!existingId && removed.has(e.ref)) {
      leftOut.add(e.ref);
      continue;
    }
    if (existingId) existingIds.set(e.ref, existingId);
    // A second link of a record another source holds only fills what is empty.
    const secondary = !!adopted && (e.sameAs?.length ?? 0) > 0;
    if (secondary) newLinkRefs.add(e.ref);
    operations.push({
      op: "create_entity",
      ref: e.ref,
      profileSlug: e.profileSlug,
      title: e.title,
      properties: e.properties,
      // Approval registers these through the link door, so the approved
      // import carries provider link + url + connection stamp immediately.
      externalLinks: [e.identity, ...(e.alsoIdentities ?? [])].map((id) => {
        // What the source wrote, kept on the primary link when the approval
        // creates it: a later refresh keeps a person's edit by value.
        const fillOnly = secondary || id.fillOnly === true;
        const syncHash =
          id === e.identity || id.fillOnly
            ? handlers
                .map((h) =>
                  h.linkSyncHash?.(e, fillOnly ? { fillOnly } : undefined)
                )
                .find((v) => !!v)
            : undefined;
        return {
          provider: id.source,
          externalId: id.externalId,
          url: id.url,
          connectionId: ctx.connectionId,
          ...(syncHash ? { syncHash } : {}),
          // The record's universal codes ride on its primary link.
          ...(id === e.identity && e.sameAs?.length
            ? { sameAs: e.sameAs }
            : {}),
        };
      }),
      ...(existingId ? { existingEntityId: existingId } : {}),
      // Only a record this approval CREATES is filed: a matched one keeps its home.
      ...(!existingId && homeOf(e) ? { homeWorkspaceId: homeOf(e)! } : {}),
    });
  }
  await personal?.flush();
  // What touches a record others read is not proposed: no item, no edge.
  const graph = withoutRefs(read, new Set([...leftOut, ...privateHeld]));
  for (const r of graph.relations) {
    operations.push({
      op: "create_relation",
      type: r.type,
      sourceRef: r.sourceRef,
      targetRef: r.targetRef,
    });
  }
  return { operations, existingIds, graph, newLinkRefs, leftOut };
}

/**
 * File a graph for review as ONE `import.graph` — unless the owner already
 * REJECTED this exact graph for this connection and kinds. A sync re-reads the
 * same records every run; a declined import is not asked again until its
 * content changes. Returns the proposal id, or null when nothing was filed.
 */
async function fileSyncProposal(
  ctx: SyncKindContext,
  kinds: string[],
  operations: CompositeProposalOperation[],
  summary: string,
  keepSyncing: boolean,
  /**
   * The kind each created ref was read by (Sources wave 9783abbc, defect 1):
   * a feed row's kind is what this door recorded for that item, never a guess
   * from the proposal's kind list. Stamped here only (`proposals-service`
   * strips a client-supplied `connectionSync`).
   */
  kindByRef: Record<string, string>
): Promise<string | null> {
  const idempotencyKey = importGraphIdempotencyKey({
    workspaceId: ctx.workspaceId,
    operations,
  });
  if (idempotencyKey) {
    const rejected = await findRejectedConnectionSyncImport(db, {
      userId: ctx.owner,
      idempotencyKey,
      connectionId: ctx.connectionId,
      kinds,
    });
    if (rejected) return null;
  }
  const proposedIdentityResolutionByRef = separateSyncCreates(operations);
  const { proposalId } = await submitSyncGraphToImport({
    userId: ctx.owner,
    workspaceId: ctx.workspaceId,
    operations,
    ...(Object.keys(proposedIdentityResolutionByRef).length > 0
      ? { proposedIdentityResolutionByRef }
      : {}),
    summary,
    connectionSync: {
      connectionId: ctx.connectionId,
      toolId: ctx.toolId,
      provider: ctx.provider,
      kinds,
      keepSyncing,
      kindByRef,
    },
  });
  return proposalId;
}

/** Each create operation's ref → the kind `kindOfRef` names for it (refs it cannot name are left out). */
export function kindByRefOf(
  operations: readonly CompositeProposalOperation[],
  kindOfRef: (ref: string) => string | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const op of operations) {
    if (op.op !== "create_entity" || !op.ref) continue;
    const kind = kindOfRef(op.ref);
    if (kind) out[op.ref] = kind;
  }
  return out;
}

/**
 * Where a finished read leaves the kind's window. An exhausted read moves the
 * cursor to the run's start. A read the item limit stopped keeps the cursor and
 * stores the next page, so the next run resumes it with the same `since` —
 * moving the cursor would skip every unread record.
 */
function windowCheckpoint(
  runStartedAt: string,
  nextPageToken: string | null
): KindSyncState {
  return nextPageToken
    ? { runStartedAt, pageToken: nextPageToken }
    : { cursor: runStartedAt, runStartedAt: null, pageToken: null };
}

/** What an item matches in the pod, by each way a run matches. */
interface ItemMatch {
  /** The record this source's own link names. */
  knownId: string | null;
  /** The record the kind's own match (a universal code, an event's title + start) names. */
  adopted: string | null;
  /** The record a strong identity signal names. */
  strongId: string | null;
  /** A personal connection's item matched to a record others read: nothing is written on it. */
  held: string | null;
}

/**
 * A personal connection's page: the candidate records of its items are read
 * ahead and the one question is asked of all of them together (`prime`), so
 * the readers' reads are made once per page, not once per record. The matching
 * itself stays item by item (a record an earlier item made is one a later item
 * may match), each answered from the batch when its candidate was primed.
 */
async function primeMatches(
  entities: readonly SyncGraphEntity[],
  handlers: SyncKindHandler[],
  ctx: SyncKindContext,
  personal: PrivateMatching
): Promise<void> {
  const reader = await readerOfOwner(ctx);
  const ids: Array<string | null> = [];
  for (const e of entities) {
    ids.push(
      await linkIdempotency(ctx.owner, e.identity.source).lookup(
        e.identity.source,
        e.identity.externalId
      ),
      await findExistingAcross(handlers, e, ctx),
      await strongIdentityMatch(e, reader, true)
    );
  }
  await personal.prime(ids);
}

/**
 * The first match of an item, in the order a run has always tried them: its
 * link, the kind's own match, a strong identity signal. Each candidate is
 * asked what the connection's person may do with it (`roleVerdict`), so that
 * a record they may not change is neither planned nor refreshed. For a
 * personal connection each candidate is asked the ONE question
 * (`PrivateMatching`) instead:
 * `none` goes on to the next way of matching (a record the owner may not read
 * is no match), `held` stops, `own` is the match.
 */
export async function findMatch(
  e: SyncGraphEntity,
  handlers: SyncKindHandler[],
  ctx: SyncKindContext,
  personal: PrivateMatching | null
): Promise<ItemMatch> {
  const out: ItemMatch = {
    knownId: null,
    adopted: null,
    strongId: null,
    held: null,
  };
  const ways: Array<
    [Exclude<keyof ItemMatch, "held">, () => Promise<string | null>]
  > = [
    [
      "knownId",
      () =>
        linkIdempotency(ctx.owner, e.identity.source).lookup(
          e.identity.source,
          e.identity.externalId
        ),
    ],
    ["adopted", () => findExistingAcross(handlers, e, ctx)],
    [
      "strongId",
      async () => strongIdentityMatch(e, await readerOfOwner(ctx), !!personal),
    ],
  ];
  // An item this connection once matched to a record others read: that record
  // again while it still is one; once only the owner reads it, it is the match.
  if (personal) {
    const known = await personal.heldRecord(
      e.identity.source,
      e.identity.externalId
    );
    if (known?.verdict === "held") return { ...out, held: known.entityId };
    if (known) return { ...out, adopted: known.entityId };
  }
  for (const [way, find] of ways) {
    const id = await find();
    if (!id) continue;
    if (!personal) {
      const role = await roleVerdict(db, ctx.owner, id, way === "knownId");
      if (role === "none") continue;
      if (role === "held") {
        return { knownId: null, adopted: null, strongId: null, held: id };
      }
      out[way] = id;
      return out;
    }
    const verdict = await personal.classify(id);
    if (verdict === "held") {
      personal.remember(e.identity.source, e.identity.externalId, id);
      return { knownId: null, adopted: null, strongId: null, held: id };
    }
    if (verdict === "own") {
      out[way] = id;
      return out;
    }
  }
  return out;
}

async function strongIdentityMatch(
  entity: SyncGraphEntity,
  owner: string,
  /** A personal connection matches by the item's own kind (url-matched kinds count as one). */
  byKind = false
): Promise<string | null> {
  const signals = byKind
    ? extractSignalsFromProperties(
        entity.properties,
        entity.identity.source,
        entity.profileSlug
      )
    : extractSignalsFromProperties(entity.properties, entity.identity.source);
  if (signals.length === 0) return null;
  const resolution = await resolveIdentity(db, {
    userId: owner,
    signals,
    ...(byKind ? { kindSlug: entity.profileSlug } : {}),
  });
  return resolution.match === "strong" && resolution.entity
    ? resolution.entity.id
    : null;
}

/** Is THIS write (subject × action) auto-approved by the connection's rule? */
export type SyncWriteGate = (
  subjectType: "entity" | "relation",
  action: "create" | "update"
) => Promise<boolean>;

/** One rule evaluation per (subject, action) per run — the floors differ by action. */
export function makeWriteGate(ctx: SyncKindContext): SyncWriteGate {
  const memo = new Map<string, Promise<boolean>>();
  return (subjectType, action) => {
    const key = `${subjectType}.${action}`;
    let verdict = memo.get(key);
    if (!verdict) {
      verdict = resolveConnectionSyncDecision({
        userId: ctx.owner,
        workspaceId: ctx.workspaceId,
        connectionId: ctx.connectionId,
        subjectType,
        action,
      }).then((d) => d.verdict === "auto");
      memo.set(key, verdict);
    }
    return verdict;
  };
}

export interface UpsertSyncGraphResult {
  created: number;
  merged: number;
  /** Exact re-reads that wrote nothing (no fact owed): checked, not changed. */
  unchanged: number;
  /** Matched entities whose refresh the rule did not auto-approve (not written). */
  refreshSkipped: number;
  /** Items of a personal connection matched to a record others read. */
  matchedToShared: number;
  /** Records whose universal code another record already holds (neither changed). */
  sameAsHeld: number;
  /** `created` / `merged` per profile slug. */
  byProfile: SyncProfileCounts;
  /**
   * Item keys left out because a person removed the record from the pod: said
   * by the run, never brought back and never counted as merged.
   */
  leftOut: string[];
  /** Writes the rule did not auto-approve — filed for review, never written. */
  deferred: SyncGraph;
  /** The items' own channel records: channels touched, messages stored now. */
  records: { channels: number; messages: number };
  /** Each record landed now: its ref → the entity it is (a deferred one is absent). */
  entityIds: ReadonlyMap<string, string>;
}

/**
 * Where a sync write came from: `data.sync` on every fact a sync write owes,
 * so the feed of what a source brought (and what it became) reads it from the
 * event log. `externalProvider` + `externalId` name the record as its external
 * link does (a correspondent's provider is `email`, not the connection's).
 *
 * ONE CHAIN per item (founder rule, 17 Dec 2026: an item lands first as its
 * own record, what is extracted from it links back). An item's own record is
 * the chain's head: its fact's id is the chain id. What was extracted from it
 * says `extractedFrom` (the item) and `chainId` (that head's fact id; null
 * while the item has no record in the pod, e.g. a Gmail thread, or its record
 * was held for review). An edge carries the chain of its source entity.
 */
function syncWriteSource(
  ctx: SyncKindContext,
  opts: {
    identity?: { source: string; externalId: string };
    match?: "link" | "identity";
    extractedFrom?: SyncItemKey;
    chainId?: string | null;
  } = {}
): Record<string, unknown> {
  return {
    connectionId: ctx.connectionId,
    kind: ctx.kind,
    runId: ctx.runId ?? null,
    // Who delivered it, in the shape every intake door stamps (agreed with
    // the trust-model lane): this connection, and the item's provider id.
    provenance: {
      source: { kind: "connection", id: ctx.connectionId },
      deliveryId: opts.identity?.externalId ?? null,
    } satisfies MailProvenance,
    ...(opts.identity
      ? {
          externalId: opts.identity.externalId,
          externalProvider: opts.identity.source,
        }
      : {}),
    // A merge: matched by its own external link, or by a strong identity.
    ...(opts.match ? { match: opts.match } : {}),
    ...(opts.extractedFrom
      ? {
          extractedFrom: {
            externalProvider: opts.extractedFrom.source,
            externalId: opts.extractedFrom.externalId,
          },
        }
      : {}),
    ...(opts.chainId !== undefined ? { chainId: opts.chainId } : {}),
  };
}

/** The key an item's record is found under when its extractions land. */
function itemKey(item: SyncItemKey): string {
  return `${item.source}:${item.externalId}`;
}

/** What landing one record did. */
interface LandedEntity {
  entityId: string;
  /** The chain its fact heads (an item's record) or belongs to; null: none. */
  chainId: string | null;
  /**
   * `unchanged`: an exact re-read (its own external link) that wrote nothing
   * (no new link, signal or role, no refresh written): it owes no fact
   * (Sources wave 9783abbc, defect 4).
   */
  outcome: "created" | "merged" | "unchanged" | "held";
  /** A matched record's refresh: written, held by the rule, or none to do. */
  refresh: "written" | "held" | "none";
  /** 1 when a universal code of the record is held by another record (`same-as.ts`). */
  codesHeld: number;
}

/**
 * The chain an extraction joins: its item's fact id, null when the item has
 * no record, or the item's LAZY head: an item whose own record changed
 * nothing owes no fact of its own, until something extracted from it (or an
 * edge from it) is written. Then its match fact is owed in that write's
 * transaction, and its id is the chain (`oweHead`).
 */
type ItemChain = string | null | ((tx: SyncWriteTx) => Promise<string>);

/**
 * A matched record's refresh, in the landing's transaction. It WRITES the
 * entity, so it needs the rule's update verdict.
 */
async function refreshMatched(
  entityId: string,
  e: SyncGraphEntity,
  handlers: SyncKindHandler[],
  ctx: SyncKindContext,
  gate: SyncWriteGate,
  tx: SyncWriteTx
): Promise<LandedEntity["refresh"]> {
  if (!handlers.some((h) => h.refreshExisting)) return "none";
  if (!(await gate("entity", "update"))) return "held";
  let refreshed = false;
  for (const h of handlers) {
    if (h.refreshExisting && (await h.refreshExisting(entityId, e, ctx, tx))) {
      refreshed = true;
    }
  }
  return refreshed ? "written" : "none";
}

/**
 * Register the universal codes a landed record carries (`registerCodes`), in
 * the landing's transaction. Never gated by the rule: a code is an index entry,
 * it changes no value of the record.
 */
async function registerCodesAcross(
  entityId: string,
  e: SyncGraphEntity,
  handlers: SyncKindHandler[],
  ctx: SyncKindContext,
  tx: SyncWriteTx
): Promise<{ registered: number; held: number }> {
  let registered = 0;
  let held = 0;
  for (const h of handlers) {
    if (!h.registerCodes) continue;
    const r = await h.registerCodes(entityId, e, ctx, tx);
    registered += r.registered;
    held += r.held;
  }
  return { registered, held };
}

/**
 * Land ONE record: its upsert (and a matched record's refresh) and the fact
 * it owes commit in ONE transaction (the event outbox, durable-events E2):
 *   - created → `entity.create.completed`;
 *   - matched and refreshed → `entity.update.completed`;
 *   - matched (merged into a record already in the pod) with a write to say
 *     (a new link, signal or role) → `entity.match.completed`, logged only
 *     (no reaction: no field changed);
 *   - an exact re-read that wrote nothing → no fact at all (`unchanged`): an
 *     event means something changed, the run's counts say what was checked.
 * The repositories' notices are held until the commit (none for a landing
 * that rolls back). After commit the create's echo and the update's log row
 * stand under the owed id (ONE `events` row, adopted by the delivery); a crash in
 * between leaves the owed rows to the sweeper, never a write without its event.
 */
async function landSyncEntity(
  database: Awaited<ReturnType<typeof getDb>>,
  e: SyncGraphEntity,
  handlers: SyncKindHandler[],
  ctx: SyncKindContext,
  gate: SyncWriteGate,
  /** An extraction: the chain of the item it came from (`ItemChain`). */
  itemChain: ItemChain
): Promise<LandedEntity> {
  const personal = await privateMatchingFor(ctx);
  /** The chain keys of this write's fact, resolved only when it owes one. */
  const chainIn = async (
    tx: SyncWriteTx
  ): Promise<{ extractedFrom?: SyncItemKey; chainId?: string | null }> =>
    e.extractedFrom
      ? {
          extractedFrom: e.extractedFrom,
          chainId:
            typeof itemChain === "function" ? await itemChain(tx) : itemChain,
        }
      : {};
  // The repositories' own notices (the entity's and its role's event-bus
  // rows, realtime, the attach fan-out) wait for the commit: a rolled-back
  // landing announces nothing.
  // A created record's echo IS its fact's one `events` row (`echoAsRow`).
  let echo: EchoRow | null = null;
  const { result: landed, release } = await holdNoticesUntilCommit(() =>
    database.transaction(async (tx) => {
      const upserter = new EntityUpsertService(
        tx as unknown as typeof database,
        echoAsRow(eventRepository, "entity.create.completed", () => echo)
      );
      const res = await upserter.upsert({
        // A run that meets a busy contact fails and reads it again next time.
        whenIdentityBusy: "fail",
        profileSlug: e.profileSlug,
        title: e.title,
        properties: e.properties,
        source: e.identity.source,
        externalId: e.identity.externalId,
        url: e.identity.url,
        // Which user's connection produced this link (Places opens only the
        // caller's own) — stamped on `nango_connection_id`.
        connectionId: ctx.connectionId,
        signals: personal
          ? extractSignalsFromProperties(
              e.properties,
              e.identity.source,
              e.profileSlug
            )
          : extractSignalsFromProperties(e.properties, e.identity.source),
        // A personal connection writes only on records its owner alone reads:
        // the ONE question, asked here inside this transaction.
        ...(personal
          ? {
              matchGuard: personal.guardFor(
                {
                  source: e.identity.source,
                  externalId: e.identity.externalId,
                },
                tx as unknown as typeof db
              ),
            }
          : {}),
        workspaceId: ctx.workspaceId,
        // A pod-level kind's record is filed for its home space on CREATE
        // only (a matched record keeps its own).
        homeWorkspaceId: ctx.landing?.homeWorkspaceId ?? null,
        userId: ctx.owner,
        provenance: { createdByKind: "system", createdByUserId: ctx.owner },
        // A role this mirror attaches is announced as sync, like every other
        // write of this run.
        origin: "sync",
      });
      const entityId = res.entity.id;
      // Matched a record others read: nothing was written on it.
      if (res.action === "held") {
        return {
          entityId,
          outcome: "held" as const,
          refresh: "none" as const,
          codesHeld: 0,
          log: null,
          owed: null,
          chainId: null,
        };
      }
      if (res.action === "created") {
        for (const h of handlers) {
          if (h.afterCreate) await h.afterCreate(entityId, e, ctx, tx);
        }
        const codes = await registerCodesAcross(entityId, e, handlers, ctx, tx);
        const chain = await chainIn(tx);
        const data = {
          profileSlug: e.profileSlug,
          source: ctx.provider,
          sync: syncWriteSource(ctx, { identity: e.identity, ...chain }),
        };
        const owed = await oweEvent(tx, {
          subjectType: "entity",
          action: "create",
          subjectId: entityId,
          userId: ctx.owner,
          workspaceId: ctx.workspaceId,
          source: "sync",
          origin: "sync",
          data,
          delivery: "full",
        });
        echo = syncEchoRow(ctx, owed, data);
        return {
          entityId,
          outcome: "created" as const,
          refresh: "none" as const,
          codesHeld: codes.held,
          log: null,
          owed,
          chainId: chain.chainId,
        };
      }
      const match = res.action === "updated" ? "link" : "identity";
      const codes = await registerCodesAcross(entityId, e, handlers, ctx, tx);
      const refresh = await refreshMatched(
        entityId,
        e,
        handlers,
        ctx,
        gate,
        tx
      );
      // An exact re-read that wrote nothing owes nothing (defect 4).
      if (
        res.action === "updated" &&
        res.changed === false &&
        codes.registered === 0 &&
        refresh !== "written"
      ) {
        return {
          entityId,
          outcome: "unchanged" as const,
          refresh,
          codesHeld: codes.held,
          log: null,
          owed: null,
          chainId: null,
        };
      }
      const chain = await chainIn(tx);
      const data = {
        profileSlug: e.profileSlug,
        source: ctx.provider,
        sync: syncWriteSource(ctx, { identity: e.identity, match, ...chain }),
      };
      if (refresh === "written") {
        const owed = await oweEvent(tx, {
          subjectType: "entity",
          action: "update",
          subjectId: entityId,
          userId: ctx.owner,
          workspaceId: ctx.workspaceId,
          source: "sync",
          origin: "sync",
          // profileSlug is the catalog's declared filter key for entity facts:
          // named at the call so the emit's carried keys are readable here.
          data: { ...data, profileSlug: e.profileSlug },
          delivery: "full",
        });
        return {
          entityId,
          outcome: "merged" as const,
          refresh,
          codesHeld: codes.held,
          log: { data },
          owed,
          chainId: chain.chainId,
        };
      }
      const owed = await oweEvent(tx, {
        subjectType: "entity",
        action: "match",
        subjectId: entityId,
        userId: ctx.owner,
        workspaceId: ctx.workspaceId,
        source: "sync",
        origin: "sync",
        // profileSlug is the catalog's declared filter key for entity facts.
        data: { ...data, profileSlug: e.profileSlug },
        // Logged only: a match changes no field, so nothing reacts to it.
        delivery: "log",
      });
      return {
        entityId,
        outcome: "merged" as const,
        refresh,
        codesHeld: codes.held,
        log: null,
        owed,
        chainId: chain.chainId,
      };
    })
  );
  await releaseSyncNotices(release);
  if (landed.log && landed.owed) {
    await recordSyncUpdate(ctx, landed.entityId, landed.owed, landed.log.data);
  }
  if (landed.owed) await dispatchOwed(landed.owed);
  return {
    entityId: landed.entityId,
    // An item's own record heads its chain: its fact's id (none when it
    // wrote nothing: its head is owed lazily, `ItemChain`).
    chainId: e.extractedFrom
      ? (landed.chainId ?? null)
      : (landed.owed?.id ?? null),
    outcome: landed.outcome,
    refresh: landed.refresh,
    codesHeld: landed.codesHeld,
  };
}

/**
 * ONE edge a sync run writes, in its own transaction with the fact it owes
 * (the repositories' notices held until the commit): the row through the
 * relation repository, its echo under the owed id (the fact's one `events`
 * row), then the fan-out.
 * `sourceChain` is the chain of the item the edge comes from (`ItemChain`;
 * none for an edge that belongs to no item). `afterCommit` runs once the row
 * is committed, before its fact is delivered (the landing's lazy heads settle
 * there). Returns the relation's id.
 */
export async function createSyncEdge(
  database: Awaited<ReturnType<typeof getDb>>,
  ctx: SyncKindContext,
  edge: {
    sourceId: string;
    targetId: string;
    type: string;
    metadata?: Record<string, unknown>;
  },
  sourceChain: ItemChain = null,
  afterCommit?: () => Promise<void>
): Promise<string> {
  const { sourceId, targetId } = edge;
  let sync: Record<string, unknown> = syncWriteSource(ctx, {
    chainId: typeof sourceChain === "string" ? sourceChain : null,
  });
  // The fan-out speaks the relation door's keys (`relations.create`), so a
  // reactor reads ONE shape whoever made the edge — the interaction reactor
  // reads `relationType` (a synced meeting's `attended_by`).
  let fanOut = {
    relationType: edge.type,
    fromEntityId: sourceId,
    toEntityId: targetId,
    sync,
  };
  // The edge's echo IS its fact's one `events` row (`echoAsRow`).
  let echo: EchoRow | null = null;
  const { result: written, release } = await holdNoticesUntilCommit(() =>
    database.transaction(async (tx) => {
      if (typeof sourceChain === "function") {
        sync = syncWriteSource(ctx, { chainId: await sourceChain(tx) });
        fanOut = { ...fanOut, sync };
      }
      const relation = await new RelationRepository(
        tx as unknown as typeof database,
        echoAsRow(eventRepository, "relation.create.completed", () => echo)
      ).create(
        {
          sourceEntityId: sourceId,
          targetEntityId: targetId,
          type: edge.type,
          workspaceId: ctx.workspaceId,
          userId: ctx.owner,
          ...(edge.metadata ? { metadata: edge.metadata } : {}),
          createdByKind: "system",
          createdByUserId: ctx.owner,
        },
        ctx.owner
      );
      const owed = await oweEvent(tx, {
        subjectType: "relation",
        action: "create",
        subjectId: relation.id,
        userId: ctx.owner,
        workspaceId: ctx.workspaceId,
        source: "sync",
        origin: "sync",
        data: fanOut,
        delivery: "full",
      });
      echo = syncEchoRow(ctx, owed, {
        ...fanOut,
        type: edge.type,
        sourceEntityId: sourceId,
        targetEntityId: targetId,
        source: ctx.provider,
      });
      return { relation, owed };
    })
  );
  await releaseSyncNotices(release);
  if (afterCommit) await afterCommit();
  await dispatchOwed(written.owed);
  return written.relation.id;
}

/**
 * Steady `auto`: land a graph through `EntityUpsertService` and its relations
 * through the relation repository. Each write is gated on the connection rule
 * for ITS action (entity create, entity update, relation create) and OWES its
 * fact in its own transaction (`landSyncEntity`; an edge below), tagged
 * `origin: "sync"` and carrying where it came from (`syncWriteSource`).
 */
export async function upsertSyncGraph(
  graph: SyncGraph,
  handlers: SyncKindHandler[],
  ctx: SyncKindContext,
  gate: SyncWriteGate = makeWriteGate(ctx)
): Promise<UpsertSyncGraphResult> {
  const database = await getDb();
  const refToId = new Map<string, string>();
  /** ref → the chain its fact heads or belongs to (an edge takes its source's). */
  const refToChain = new Map<string, string | null>();
  /** An item's record → its fact's id: the chain its extractions join. */
  const chainByItem = new Map<string, string>();
  const deferred = emptySyncGraph();
  const byRef = new Map(graph.entities.map((e) => [e.ref, e]));
  let created = 0;
  let merged = 0;
  let unchanged = 0;
  let refreshSkipped = 0;
  let sameAsHeld = 0;
  const byProfile: SyncProfileCounts = {};

  /**
   * Items whose own record changed nothing (`unchanged`): their match fact is
   * owed only once something under them is written, in that write's
   * transaction, and its id is then their chain (the lazy head, defect 4).
   */
  const lazyHeads = new Map<
    string,
    { e: SyncGraphEntity; entityId: string; owed: OwedEvent | null }
  >();
  const headChain = (item: SyncItemKey): ItemChain => {
    const key = itemKey(item);
    const known = chainByItem.get(key);
    if (known) return known;
    const head = lazyHeads.get(key);
    if (!head) return null;
    return async (tx) => {
      head.owed ??= await oweEvent(tx, {
        subjectType: "entity",
        action: "match",
        subjectId: head.entityId,
        userId: ctx.owner,
        workspaceId: ctx.workspaceId,
        source: "sync",
        origin: "sync",
        data: {
          source: ctx.provider,
          sync: syncWriteSource(ctx, {
            identity: head.e.identity,
            match: "link",
          }),
          // profileSlug is the catalog's declared filter key for entity facts.
          profileSlug: head.e.profileSlug,
        },
        // Logged only, as the landing's own match fact: nothing reacts to it.
        delivery: "log",
      });
      return head.owed.id;
    };
  };
  /** After a write committed: a head it owed is dispatched, and is the item's chain from now on. */
  const settleHeads = async () => {
    for (const [key, head] of lazyHeads) {
      if (!head.owed) continue;
      lazyHeads.delete(key);
      chainByItem.set(key, head.owed.id);
      refToChain.set(head.e.ref, head.owed.id);
      await dispatchOwed(head.owed);
    }
  };

  /** Read at the first record nothing live matches: what a person removed. */
  let gone: ReadonlySet<string> | null = null;
  const leftOut: string[] = [];
  const deferEntity = (e: SyncGraphEntity) => {
    if (!deferred.entities.some((d) => d.ref === e.ref))
      deferred.entities.push(e);
  };

  // Items whose own record is a channel (a mail thread) land first: each new
  // message's fact heads the chain of what is extracted from it. Written only
  // under the connection's `auto` verdict (the one caller, `runAuto`).
  const records = { channels: 0, messages: 0 };
  /** A channel record's thread → its channel, and whether a person holds it. */
  const recordChannel = new Map<string, { id: string; bound: boolean }>();
  for (const rec of graph.records ?? []) {
    const landedRecord = await landChannelRecord(rec, ctx, (messageId) =>
      syncWriteSource(ctx, {
        identity: channelMessageKey(rec, messageId),
      })
    );
    for (const [messageId, factId] of landedRecord.factIds) {
      if (factId) {
        chainByItem.set(itemKey(channelMessageKey(rec, messageId)), factId);
      }
    }
    if (landedRecord.channelId) {
      records.channels += 1;
      recordChannel.set(itemKey(rec), {
        id: landedRecord.channelId,
        bound: landedRecord.bound,
      });
    }
    records.messages += landedRecord.recorded;
  }

  // A personal connection writes nothing on a record others read: its items
  // matched to one are held here, with the edges that touch them.
  const personal = await privateMatchingFor(ctx);
  const privateHeld = new Set<string>();
  if (personal) await primeMatches(graph.entities, handlers, ctx, personal);

  // Each item's own record lands first, so what is extracted from it can name
  // its chain.
  const ordered = [
    ...graph.entities.filter((e) => !e.extractedFrom),
    ...graph.entities.filter((e) => e.extractedFrom),
  ];
  for (const e of ordered) {
    const idem = linkIdempotency(ctx.owner, e.identity.source);
    // A personal connection matches only records its owner reads, and writes
    // nothing on one others read (`private-landing.ts`).
    // Kind dedup BEFORE the upsert: an adopted entity gets the provider link, so
    // the upsert's exact external-link step lands on it instead of creating.
    const match = await findMatch(e, handlers, ctx, personal);
    if (match.held) {
      privateHeld.add(e.ref);
      continue;
    }
    let knownId = match.knownId;
    const adopted = knownId ? null : match.adopted;
    const strongId = match.strongId;
    if (adopted && !knownId) {
      // The record is asked again right before the link is written on it.
      if (
        personal &&
        (await personal.guardFor(e.identity, database)(adopted)) !== "own"
      ) {
        privateHeld.add(e.ref);
        continue;
      }
      // A record matched by a universal code: this connection's link is a
      // SECOND link, stamped with this connection (the upsert's exact-link
      // step only lands on an entity the user owns or a link their own
      // connection produced) and fill-only digests, so it never owns a value.
      const fillOnly = (e.sameAs?.length ?? 0) > 0;
      const syncHash = fillOnly
        ? handlers
            .map((h) => h.linkSyncHash?.(e, { fillOnly }))
            .find((v) => !!v)
        : undefined;
      if (fillOnly) {
        await idem.register(adopted, e.identity.source, e.identity.externalId, {
          url: e.identity.url,
          connectionId: ctx.connectionId,
          ...(syncHash ? { syncHash } : {}),
        });
      } else {
        await idem.register(adopted, e.identity.source, e.identity.externalId);
      }
      knownId = adopted;
    }
    // A write that would CREATE needs the rule's create verdict.
    let removed = false;
    if (!knownId && !strongId) {
      gone ??= await removedRefs(graph.entities, ctx);
      removed = gone.has(e.ref);
      if (removed) leftOut.push(itemKey(e.identity));
      if (!(await gate("entity", "create"))) {
        if (!removed) deferEntity(e);
        continue;
      }
    }
    const landed = await landSyncEntity(
      database,
      e,
      handlers,
      ctx,
      gate,
      e.extractedFrom ? headChain(e.extractedFrom) : null
    );
    if (landed.outcome === "held") {
      // The upsert found a record others read, after the run's own check: the
      // item is that record's, and nothing was written on it.
      privateHeld.add(e.ref);
      continue;
    }
    await settleHeads();
    refToId.set(e.ref, landed.entityId);
    refToChain.set(e.ref, landed.chainId);
    if (!e.extractedFrom && landed.chainId) {
      chainByItem.set(itemKey(e.identity), landed.chainId);
    }
    if (!e.extractedFrom && landed.outcome === "unchanged") {
      lazyHeads.set(itemKey(e.identity), {
        e,
        entityId: landed.entityId,
        owed: null,
      });
    }
    sameAsHeld += landed.codesHeld;
    // A removed record takes the write and stays removed: counted as left out.
    if (removed) continue;
    if (landed.outcome === "created") {
      created += 1;
      tallyProfile(byProfile, e.profileSlug, "created");
    } else if (landed.outcome === "unchanged") {
      unchanged += 1;
      if (landed.refresh === "held") refreshSkipped += 1;
    } else {
      merged += 1;
      tallyProfile(byProfile, e.profileSlug, "merged");
      if (landed.refresh === "held") refreshSkipped += 1;
    }
  }

  const relationIdem = linkIdempotency(ctx.owner, ctx.provider);
  await personal?.flush();
  // The edges' ends asked again, in one batch, right before the edges: a
  // record others read since the items landed gets no edge.
  const notOwnNow = personal
    ? await personal.notOwn([...refToId.values()])
    : new Set<string>();
  const endNotOwn = (ref: string) => {
    const id = refToId.get(ref);
    return !!id && notOwnNow.has(id);
  };
  for (const r of graph.relations) {
    if (privateHeld.has(r.sourceRef) || privateHeld.has(r.targetRef)) continue;
    if (endNotOwn(r.sourceRef) || endNotOwn(r.targetRef)) continue;
    const sourceDeferred = !refToId.has(r.sourceRef);
    const targetDeferred = !refToId.has(r.targetRef);
    if (
      (sourceDeferred && gone?.has(r.sourceRef)) ||
      (targetDeferred && gone?.has(r.targetRef))
    )
      continue;
    if (sourceDeferred || targetDeferred) {
      // An endpoint was deferred: the edge goes to review with it, and the
      // landed endpoint rides along (pinned as existing when the proposal is built).
      for (const ref of [r.sourceRef, r.targetRef]) {
        const endpoint = byRef.get(ref);
        if (endpoint) deferEntity(endpoint);
      }
      deferred.relations.push(r);
      continue;
    }
    const sourceId = refToId.get(r.sourceRef)!;
    const targetId = refToId.get(r.targetRef)!;
    if (sourceId === targetId) continue;
    if (await relationIdem.relationExists(sourceId, targetId, r.type)) continue;
    if (!(await gate("relation", "create"))) {
      deferEntity(byRef.get(r.sourceRef)!);
      deferEntity(byRef.get(r.targetRef)!);
      deferred.relations.push(r);
      continue;
    }
    // The edge joins its source's chain; a source item that changed nothing
    // owes its head now, with the edge (the lazy head).
    const sourceEntity = byRef.get(r.sourceRef);
    const sourceChain: ItemChain =
      refToChain.get(r.sourceRef) ??
      (sourceEntity && !sourceEntity.extractedFrom
        ? headChain(sourceEntity.identity)
        : null);
    await createSyncEdge(
      database,
      ctx,
      { sourceId, targetId, type: r.type },
      sourceChain,
      settleHeads
    );
  }

  // A conversation with ONE person is that person's channel, once they landed.
  for (const rec of graph.records ?? []) {
    const channel = recordChannel.get(itemKey(rec));
    const one = rec.counterparts.length === 1 ? rec.counterparts[0] : null;
    if (!channel || channel.bound || !one) continue;
    const personId = refToId.get(personRef(one.email));
    if (personId) await bindChannelRecord(channel.id, personId, ctx.owner, rec);
  }
  return {
    created,
    merged,
    unchanged,
    refreshSkipped,
    matchedToShared: privateHeld.size,
    sameAsHeld,
    byProfile,
    leftOut,
    deferred,
    records,
    entityIds: refToId,
  };
}

/**
 * The one `events` row of a sync CREATE, carried by the repository's echo:
 * the owed fact's id and time, the run's space, `source = "sync"` (what a
 * replayed rule reads, `dry-run.ts`) and the keys the feed reads (`data.sync`).
 */
function syncEchoRow(
  ctx: SyncKindContext,
  owed: OwedEvent,
  data: Record<string, unknown>
): EchoRow {
  return {
    ...entityFactReceipt({ workspaceId: ctx.workspaceId, data }),
    id: owed.id,
    at: owed.at,
    source: "sync",
  };
}

/**
 * Send what a landing held, now that it committed. A failed notice never fails
 * the committed write: its owed fact is still delivered, which logs the row.
 */
async function releaseSyncNotices(release: () => Promise<void>): Promise<void> {
  try {
    await release();
  } catch (err) {
    logger.warn({ err }, "a held sync notice failed after the commit");
  }
}

/**
 * The log row of a matched record's REFRESH, whose fact was owed in its
 * transaction: the refresh writes no repository echo, so this row takes the
 * owed id and time and the delivery adopts it. Call it after the commit,
 * before `dispatchOwed`.
 */
async function recordSyncUpdate(
  ctx: SyncKindContext,
  entityId: string,
  owed: OwedEvent,
  data: Record<string, unknown>
): Promise<void> {
  await auditLog({
    subjectType: "entity",
    action: "update",
    phase: "completed",
    subjectId: entityId,
    userId: ctx.owner,
    workspaceId: ctx.workspaceId,
    source: "sync",
    data,
    id: owed.id,
    timestamp: owed.at,
  });
}

// ── Run modes ────────────────────────────────────────────────────────────────────

/** Steady `auto`: page → upsert → checkpoint, resumable from `pageToken`. */
async function runAuto(run: KindRun): Promise<void> {
  const resuming = !!run.state.pageToken && !!run.state.runStartedAt;
  const runStartedAt = resuming
    ? run.state.runStartedAt!
    : new Date().toISOString();
  if (resuming && run.state.counts) {
    run.counts = { ...zeroCounts(), ...structuredClone(run.state.counts) };
  }
  const window = readWindow(run, "steady", true);
  const limit = run.ctx.kindConfig.itemLimit;
  let pageToken: string | null = resuming ? run.state.pageToken! : null;

  const gate = makeWriteGate(run.ctx);
  // A kept kind that lists members inside its records (`read.items`): the
  // parents this run lands are collected for the member pass that follows.
  const memberPlan = memberPlanOf(run.ctx);
  const listed: ListedParent[] = [];
  /** Records a person removed from the pod, each once however often it is read. */
  const leftOut = new Set<string>();
  const skipped: string[] = [];
  // Writes the rule did not auto-approve, gathered across pages and filed as
  // ONE proposal for the run.
  const deferred = emptySyncGraph();
  // The item budget is per call: a run resuming a truncated read reads a fresh
  // `itemLimit`, while `counts` keep adding up until the cursor moves.
  let fetched = 0;

  await run.advance("fetching", {
    runStartedAt,
    pageToken,
    error: null,
    // A connection's first run that writes records reads the first-import
    // window: pinned, so a resumed page reads the same window.
    ...(run.handler.writesRecords && run.state.recordsSince === undefined
      ? { recordsSince: window.since }
      : {}),
  });
  do {
    const remaining = limit - fetched;
    const page = await run.handler.fetchPage(run.ctx, {
      ...window,
      pageToken,
      pageSize: remaining,
      // This run writes the items' own channel records: their bodies are read.
      records: true,
    });
    const items = page.items.slice(0, remaining);
    fetched += items.length;
    run.counts.fetched += items.length;
    const mapped = run.handler.mapItems(items, run.ctx);
    run.tallyMapped(mapped);
    await run.advance("mapping");
    const landed = await upsertSyncGraph(
      mapped.graph,
      [run.handler],
      run.ctx,
      gate
    );
    if (memberPlan) {
      const parents = listedParents(memberPlan, items, landed.entityIds);
      listed.push(...parents);
      skipped.push(...skippedParents(memberPlan, items, parents));
    }
    run.counts.created += landed.created;
    run.counts.merged += landed.merged;
    if (landed.unchanged > 0) {
      run.counts.unchanged = (run.counts.unchanged ?? 0) + landed.unchanged;
    }
    if (landed.sameAsHeld > 0) {
      run.counts.sameAsHeld = (run.counts.sameAsHeld ?? 0) + landed.sameAsHeld;
    }
    if (landed.records.channels > 0 || landed.records.messages > 0) {
      const into = (run.counts.records ??= { channels: 0, messages: 0 });
      into.channels += landed.records.channels;
      into.messages += landed.records.messages;
    }
    tallySkip(
      run.counts,
      SKIP_REASONS.refreshNotApproved,
      landed.refreshSkipped
    );
    tallySkip(run.counts, SKIP_REASONS.matchedToShared, landed.matchedToShared);
    for (const key of landed.leftOut) leftOut.add(key);
    for (const [slug, t] of Object.entries(landed.byProfile)) {
      const into = (run.counts.byProfile ??= {});
      tallyProfile(into, slug, "created", t.created);
      tallyProfile(into, slug, "merged", t.merged);
    }
    mergeSyncGraph(deferred, landed.deferred);
    pageToken = page.nextPageToken;
    // Checkpoint AFTER the page landed, and only while nothing is held for
    // review: a resumed run never re-reads a checkpointed page, so a deferred
    // write behind a checkpoint would be lost. A crash re-reads from the last
    // checkpoint, and landed writes match their external link again.
    const holding =
      deferred.entities.length > 0 || deferred.relations.length > 0;
    if (pageToken && fetched < limit && !holding) {
      await run.advance("fetching", { runStartedAt, pageToken });
    }
    if (pageToken && fetched < limit) await run.renew();
  } while (pageToken && fetched < limit);
  run.truncated = pageToken !== null;
  tallySkip(run.counts, SKIP_REASONS.removedFromPod, leftOut.size);

  let filedProposalId: string | null = null;
  if (deferred.entities.length > 0 || deferred.relations.length > 0) {
    const { operations } = await buildSyncGraphOperations(
      deferred,
      [run.handler],
      run.ctx
    );
    filedProposalId = await fileSyncProposal(
      run.ctx,
      [run.ctx.kind],
      operations,
      syncProposalSummary([run], "steady"),
      false,
      kindByRefOf(operations, () => run.ctx.kind)
    );
    if (filedProposalId) run.proposalId = filedProposalId;
  }

  // The members of the parents just landed: read after the parents, so the
  // parents are saved whatever the members meet. Held writes make no member
  // pass: its links would hang from a parent that is not written yet.
  let memberStop: unknown = null;
  if (memberPlan && !filedProposalId) {
    const passed = await runMemberPass(
      run,
      memberPlan,
      {
        parents: listed,
        skipped,
        // Read from its first page to its last, with no "changed since" filter.
        whole:
          !resuming &&
          pageToken === null &&
          Object.keys(memberPlan.mapping.read.steadyParams).length === 0,
      },
      gate,
      memberEnv(run.ctx)
    );
    memberStop = passed.stop;
    tallySkip(run.counts, SKIP_REASONS.removedFromPod, passed.leftOut.size);
    for (const [slug, t] of Object.entries(passed.byProfile)) {
      const into = (run.counts.byProfile ??= {});
      tallyProfile(into, slug, "created", t.created);
      tallyProfile(into, slug, "merged", t.merged);
    }
  }

  // Writes held for review make this run's outcome a review, not a clean sync.
  await run.finish(filedProposalId ? "review_ready" : "synced", {
    ...windowCheckpoint(runStartedAt, pageToken),
    error: null,
    ...(filedProposalId ? { proposalId: filedProposalId } : {}),
    // A complete read stored every record from where they were owed.
    ...(run.handler.writesRecords && pageToken === null
      ? { recordsSince: null }
      : {}),
    // The re-read's pages are done: ordinary steady runs follow.
    ...(pageToken === null && run.state.rereadFrom ? { rereadFrom: null } : {}),
  });
  // A rate limit or a dead connection met by the members is the kind's too:
  // the parents are saved, the kind waits as any rate-limited kind does.
  if (memberStop !== null) throw memberStop;
}

/** What the member pass borrows from this runner (it cannot import it back). */
function memberEnv(ctx: SyncKindContext): MemberEnv {
  return {
    upsertSyncGraph,
    makeWriteGate,
    createEdge: async (edgeCtx, edge) =>
      createSyncEdge(await getDb(), edgeCtx, edge),
    classifyKindFailure,
    resolveKindConfig: (handler) =>
      resolveKindConfig(
        handler,
        (ctx.toolMetadata as ProviderToolMetadata).sync
      ),
    patchKindState,
  };
}

/**
 * Initial kinds (or steady kinds under `propose`) of ONE connection: read each
 * kind, merge into one graph, file ONE proposal for all of them.
 */
async function runGroupedProposal(
  runs: KindRun[],
  mode: "initial" | "steady",
  quota: ConnectionQuota = new ConnectionQuota()
): Promise<void> {
  const now = new Date().toISOString();
  const graph = emptySyncGraph();
  const refKind = new Map<string, KindRun>();
  const read: KindRun[] = [];
  /** Per kind: the window start it keeps, and the page it stopped before. */
  const window = new Map<
    KindRun,
    { runStartedAt: string; nextPageToken: string | null }
  >();

  for (const run of runs) {
    if (await quota.holds(run)) continue;
    try {
      // A steady read the item limit stopped resumes its page with its window.
      const resume =
        mode === "steady" && run.state.pageToken && run.state.runStartedAt
          ? {
              pageToken: run.state.pageToken,
              runStartedAt: run.state.runStartedAt,
            }
          : null;
      const runStartedAt = resume?.runStartedAt ?? now;
      await run.advance("fetching", { runStartedAt, error: null });
      const { graph: kindGraph, nextPageToken } = await readAll(
        run,
        readWindow(run, mode),
        resume?.pageToken ?? null
      );
      for (const e of kindGraph.entities) {
        if (!refKind.has(e.ref)) refKind.set(e.ref, run);
      }
      for (const rec of kindGraph.records ?? []) {
        run.heldRecords.channels += 1;
        run.heldRecords.messages += rec.messages.length;
      }
      mergeSyncGraph(graph, kindGraph);
      read.push(run);
      // The first import is a bounded read by design: its cursor moves even
      // when truncated, and its summary says the window was not covered.
      window.set(run, {
        runStartedAt,
        nextPageToken: mode === "steady" ? nextPageToken : null,
      });
    } catch (err) {
      await run.fail(err);
      quota.note(run);
    }
  }
  if (read.length === 0) return;

  const checkpoint = (run: KindRun) => {
    const w = window.get(run)!;
    return {
      ...windowCheckpoint(w.runStartedAt, w.nextPageToken),
      ...heldRecordsSince(run, mode),
    };
  };

  for (const run of read) await run.advance("mapping");
  const ctx = read[0]!.ctx;
  const handlers = read.map((r) => r.handler);

  try {
    const built = await buildSyncGraphOperations(
      graph,
      handlers,
      ctx,
      (e) => refKind.get(e.ref)?.ctx.landing?.homeWorkspaceId
    );
    const { operations, existingIds, newLinkRefs } = built;
    for (const ref of built.leftOut) {
      const owner = refKind.get(ref);
      if (owner) tallySkip(owner.counts, SKIP_REASONS.removedFromPod);
    }
    for (const e of built.graph.entities) {
      const owner = refKind.get(e.ref);
      if (!owner) continue;
      const outcome = existingIds.has(e.ref) ? "merged" : "created";
      owner.counts[outcome] += 1;
      tallyProfile((owner.counts.byProfile ??= {}), e.profileSlug, outcome);
    }

    // New = an entity with no match, or an edge between matched entities that
    // does not exist yet. A re-read of records already in the pod (every
    // contact re-emits its `works_at`) is not new.
    const relationIdem = linkIdempotency(ctx.owner, ctx.provider);
    let newRelations = 0;
    for (const r of built.graph.relations) {
      const sourceId = existingIds.get(r.sourceRef);
      const targetId = existingIds.get(r.targetRef);
      const exists =
        !!sourceId &&
        !!targetId &&
        (sourceId === targetId ||
          (await relationIdem.relationExists(sourceId, targetId, r.type)));
      if (!exists) newRelations += 1;
    }
    const nothingNew =
      built.graph.entities.every(
        (e) => existingIds.has(e.ref) && !newLinkRefs.has(e.ref)
      ) && newRelations === 0;

    const kinds = read.map((r) => r.ctx.kind);
    // Consent to keep syncing is asked until an import of this connection was
    // approved, not only on its first run: an empty or all-matched first
    // import files nothing, so the next import is the first the person sees
    // (Sources wave 9783abbc, A7). Once one was approved, a later import
    // never re-arms a rule the person turned off.
    const keepSyncing =
      (await findApprovedConnectionImport(ctx.connectionId)) === null;
    const proposalId = nothingNew
      ? null
      : await fileSyncProposal(
          ctx,
          kinds,
          operations,
          syncProposalSummary(read, mode),
          keepSyncing,
          kindByRefOf(operations, (ref) => refKind.get(ref)?.ctx.kind)
        );
    for (const run of read) {
      if (proposalId) run.proposalId = proposalId;
      await run.finish(proposalId ? "review_ready" : "synced", {
        ...checkpoint(run),
        proposalId,
        error: null,
        // A first import the item limit stopped did not cover its window:
        // kept for the Source page to say so (founder default 10).
        ...(mode === "initial"
          ? {
              firstImportTruncated: run.truncated
                ? {
                    itemLimit: run.ctx.kindConfig.itemLimit,
                    windowDays: run.ctx.kindConfig.windowDays,
                  }
                : null,
            }
          : {}),
      });
    }
  } catch (err) {
    for (const run of read) await run.fail(err);
  }
}

/**
 * A proposal run cannot write a kind's channel records (nothing lands before
 * the person says yes, and `propose` holds every write): it keeps where they
 * are owed from, for the first `auto` run. The first import owes its window;
 * a steady run owes from its cursor unless an earlier time is already owed. A
 * connection that never wrote records (no `recordsSince`) already owes the
 * first-import window.
 */
function heldRecordsSince(
  run: KindRun,
  mode: "initial" | "steady"
): Pick<KindSyncState, "recordsSince"> {
  if (!run.handler.writesRecords) return {};
  const owed = run.state.recordsSince;
  if (mode === "initial") {
    const windowStart = readWindow(run, "initial").windowStart;
    return {
      recordsSince:
        owed && Date.parse(owed) < Date.parse(windowStart) ? owed : windowStart,
    };
  }
  return owed === null ? { recordsSince: run.state.cursor ?? null } : {};
}

/** "a", "a and b", "a, b and c". */
function listSentence(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function syncProposalSummary(
  runs: KindRun[],
  mode: "initial" | "steady"
): string {
  const provider = humanizeToken(runs[0]!.ctx.provider);
  const created = runs.reduce((n, r) => n + r.counts.created, 0);
  const merged = runs.reduce((n, r) => n + r.counts.merged, 0);
  // Kind nouns inside a sentence: the vocabulary plural, lowercased, as the
  // connectors model phrases them ("Brings events and contacts").
  const kindNoun = (r: KindRun) =>
    resolveObjectNounPlural(r.ctx.kind).toLowerCase();
  const kinds = listSentence(runs.map(kindNoun));
  const days = Math.max(...runs.map((r) => r.ctx.kindConfig.windowDays));
  // A read the item limit stopped does not cover its window — never claim it does.
  const truncated = runs
    .filter((r) => r.truncated)
    .map((r) => `${kindNoun(r)} (${r.ctx.kindConfig.itemLimit} records)`);
  const scope =
    mode === "steady"
      ? `${provider} sync`
      : truncated.length === 0
        ? `first ${provider} sync, last ${days} days`
        : `first ${provider} sync; reading stopped at the limit for ${listSentence(truncated)}, so it does not cover all of the last ${days} days`;
  // The items' own records this proposal does not carry: what happens to them.
  const held = runs
    .filter((r) => r.heldRecords.channels > 0)
    .map((r) => {
      const n = r.heldRecords.channels;
      const m = r.heldRecords.messages;
      // One thread is "1 thread", not "1 threads": the vocabulary's own singular.
      const noun =
        n === 1 ? resolveObjectNoun(r.ctx.kind).toLowerCase() : kindNoun(r);
      return `${n} ${noun} (${m} ${m === 1 ? "message" : "messages"})`;
    });
  const records =
    held.length === 0
      ? ""
      : mode === "initial"
        ? `; ${listSentence(held)} are stored after you approve`
        : `; ${listSentence(held)} are stored once syncing runs on its own again`;
  // What a record lists inside it (`read.items`, its members) is read only by
  // a run that writes on its own: say so, with how many records hold members.
  const inside = runs.flatMap((r) => {
    const plan = memberPlanOf(r.ctx);
    if (!plan || r.counts.fetched === 0) return [];
    const members = resolveObjectNounPlural(
      plan.items.record.kind
    ).toLowerCase();
    return [`the ${members} inside ${r.counts.fetched} ${kindNoun(r)}`];
  });
  const members =
    inside.length === 0
      ? ""
      : `; ${listSentence(inside)} are read once syncing runs on its own, and none are read if it stays off`;
  // Consent to keep syncing is carried by `data.connectionSync`, which clients
  // render as its own row and switch — never repeated in this text.
  return `${created} new and ${merged} matching records from ${kinds} (${scope})${records}${members}`;
}

// ── Runner ───────────────────────────────────────────────────────────────────────

/**
 * The run a read the item limit stopped belongs to: it resumes its page with
 * its window and its counts, so it keeps its run id too.
 */
function resumedRunId(state: KindSyncState): string | null {
  return state.pageToken && state.runStartedAt && state.runId
    ? state.runId
    : null;
}

export type KindSyncResult =
  | { skipped: true; reason: string; proposalId?: string }
  | {
      phase: SyncPhase;
      counts: SyncCounts;
      proposalId?: string;
      error?: string;
      failure?: SyncFailure;
    };

/** Runs grouped by the space they land in, in order of first appearance. */
function bySpace(runs: KindRun[]): Array<[string | null, KindRun[]]> {
  const groups = new Map<string | null, KindRun[]>();
  for (const run of runs) {
    const space = run.ctx.workspaceId ?? null;
    groups.set(space, [...(groups.get(space) ?? []), run]);
  }
  return [...groups];
}

export interface RunConnectionSyncResult {
  skipped?: boolean;
  reason?: string;
  provider?: string;
  connections?: Array<{
    connectionId: string;
    kinds: Record<string, KindSyncResult>;
  }>;
}

/**
 * Sync ONE provider connection tool → Synap entities. The ONE runner every
 * trigger reaches (directly for the scheduled tick, via the queue otherwise).
 */
export async function runConnectionSync(opts: {
  /** Provider connection tool name, e.g. `"google"`. */
  provider: string;
  /** Caller workspace: narrows to that workspace's tool row. */
  workspaceId?: string | null;
  /** Sync only this connection (secrets row). */
  connectionId?: string;
  /** Pin the exact tool row (the scheduled tick walks rows explicitly). */
  toolId?: string;
  reason?: SyncTriggerReason;
}): Promise<RunConnectionSyncResult> {
  const registered = getSyncKinds(opts.provider);

  const tool = await resolveSyncTool(opts);
  if (!tool) {
    if (registered.length === 0) {
      return { skipped: true, reason: "no_sync_kinds_registered" };
    }
    return {
      skipped: true,
      reason: opts.connectionId
        ? "connection_not_found"
        : `no_${opts.provider}_tool`,
      provider: opts.provider,
    };
  }
  const metadata = (tool.metadata ?? {}) as ProviderToolMetadata;
  // The kinds registered in code, then the records this row declares as data.
  const handlers = syncKindsFor(opts.provider, metadata);
  if (handlers.length === 0) {
    return { skipped: true, reason: "no_sync_kinds_registered" };
  }
  const syncCfg = metadata.sync;
  if (syncCfg?.enabled !== true) {
    return { skipped: true, reason: "sync_disabled", provider: opts.provider };
  }

  const connections = await resolveSyncConnections(
    tool.id,
    opts.connectionId ?? syncCfg.connectionId
  );
  if (connections.length === 0) {
    // Sync is ON for this tool row but no live connection registry row backs
    // it — a reconnect is needed. Surfaced, never a silent no-op.
    logger.warn(
      { provider: opts.provider, toolId: tool.id, reason: opts.reason },
      "connection sync: sync enabled but no live connection"
    );
    return { skipped: true, reason: "no_connection", provider: opts.provider };
  }

  const workspaceId = tool.workspaceId ?? opts.workspaceId ?? null;
  const out: NonNullable<RunConnectionSyncResult["connections"]> = [];

  // The person's pause is read before any lease or provider call.
  const toolStates = await readToolKindStates(tool.id);
  for (const conn of connections) {
    // Paused is the connection's: a kind a package update adds later is
    // paused with it.
    const paused = pausedConnection(toolStates, conn.id);
    const kinds: Record<string, KindSyncResult> = {};
    const initial: KindRun[] = [];
    const steady: KindRun[] = [];
    // Kinds whose landing space could not be resolved: failed before any read.
    const unplaced: KindRun[] = [];

    for (const handler of handlers) {
      const kindConfig = resolveKindConfig(handler, syncCfg);
      if (!kindConfig.enabled) {
        kinds[handler.kind] = { skipped: true, reason: "kind_disabled" };
        continue;
      }
      if (paused) {
        kinds[handler.kind] = { skipped: true, reason: "paused" };
        continue;
      }
      // A live kind is read on demand by the person and never copied: no
      // lease, no provider call, no state.
      if (handler.live) {
        kinds[handler.kind] = { skipped: true, reason: "live" };
        continue;
      }
      const leased = await acquireLease({
        toolId: tool.id,
        kind: handler.kind,
        connectionId: conn.id,
      });
      if (leased === null) {
        kinds[handler.kind] = { skipped: true, reason: "already_running" };
        continue;
      }
      const state = leased.state;
      const ctx: SyncKindContext = {
        provider: opts.provider,
        kind: handler.kind,
        owner: conn.userId,
        // A kind that resolves its own landing space starts from the tool
        // row's (never the caller's): who triggered a run never moves it.
        workspaceId: handler.landing ? (tool.workspaceId ?? null) : workspaceId,
        toolWorkspaceId: tool.workspaceId ?? null,
        connectionId: conn.id,
        runId: resumedRunId(state) ?? randomUUID(),
        kindConfig,
        toolId: tool.id,
        toolMetadata: metadata as Record<string, unknown>,
        connectionSync: leased,
      };
      const run = new KindRun(handler, ctx, state);

      // The provider asked to wait (a rate limit, `failure.retryAt`): the
      // scheduled tick leaves the kind alone until then. A sync the person
      // asked for runs (its enqueue cleared the failure).
      if (opts.reason === "cron" && waitsForRetry(state)) {
        await patchKindState(ctx, { leaseUntil: null });
        kinds[handler.kind] = { skipped: true, reason: "rate_limited" };
        continue;
      }

      if (state.phase === "review_ready" && state.proposalId) {
        const status = await proposalStatus(state.proposalId);
        if (status === ProposalStatus.PENDING) {
          await patchKindState(ctx, { leaseUntil: null });
          kinds[handler.kind] = {
            skipped: true,
            reason: "awaiting_review",
            proposalId: state.proposalId,
          };
          continue;
        }
      }
      if (handler.landing) {
        // Resolved per connection and kind, on every run: everything after
        // (proposal, upsert, dedup, facts) uses THIS space.
        try {
          const landing = await handler.landing(ctx);
          ctx.workspaceId = landing.workspaceId;
          ctx.landing = landing;
          await patchKindState(ctx, { landedIn: landing.workspaceId });
        } catch (err) {
          await run.fail(err);
          unplaced.push(run);
          continue;
        }
      }
      // One person's connection lands privately unless its owner chose a
      // space; a connection that landed records before this rule keeps a
      // space only its owner reads (`private-landing.ts`).
      try {
        if (
          await keepConnectionRecordsPrivate(ctx, {
            firstLanding: !state.cursor,
            landedPrivate: state.landedPrivate === true,
          })
        ) {
          await patchKindState(ctx, {
            landedPrivate: true,
            ...(handler.landing ? { landedIn: null } : {}),
          });
        }
      } catch (err) {
        await run.fail(err);
        unplaced.push(run);
        continue;
      }
      (state.cursor ? steady : initial).push(run);
    }

    // The provider's quota is the connection's, shared by its kinds: once
    // one is rate-limited, the rest of this tick waits for the next one. The
    // kind that waited longest reads first, whichever group it is in, so the
    // kinds of a connection take turns (`longestWaitingFirst`).
    const quota = new ConnectionQuota();
    const initialTurn = longestWaitingFirst(initial);
    const steadyTurn = longestWaitingFirst(steady);
    const runInitial = async () => {
      // One proposal per landing space: the kinds registered in code share
      // the tool row's; a declared kind may land in another.
      for (const [, group] of bySpace(initialTurn)) {
        await runGroupedProposal(group, "initial", quota);
      }
    };
    const runSteady = async () => {
      for (const [space, group] of bySpace(steadyTurn)) {
        // The connection's rule. Approving the first import mints it for BOTH
        // workspace-scoped and pod-wide proposals (the proposal approval door), so a
        // steady run only reads it — it never mints one itself.
        const decision = await resolveConnectionSyncDecision({
          userId: conn.userId,
          // The SAME workspace the grouped proposal was filed under — rules are
          // workspace-scoped.
          workspaceId: space,
          connectionId: conn.id,
        });
        if (decision.verdict === "auto") {
          for (const run of group) {
            if (await quota.holds(run)) continue;
            try {
              await runAuto(run);
            } catch (err) {
              await run.fail(err);
            }
            quota.note(run);
          }
        } else {
          await runGroupedProposal(group, "steady", quota);
        }
      }
    };
    const steadyFirst =
      steadyTurn.length > 0 &&
      initialTurn.length > 0 &&
      lastTurn(steadyTurn[0]!) < lastTurn(initialTurn[0]!);
    if (steadyFirst) {
      await runSteady();
      await runInitial();
    } else {
      await runInitial();
      await runSteady();
    }

    for (const run of quota.held) {
      kinds[run.ctx.kind] = { skipped: true, reason: "rate_limited" };
    }
    const ran = [...unplaced, ...initial, ...steady].filter(
      (r) => !quota.held.has(r)
    );
    for (const run of ran) {
      kinds[run.ctx.kind] = run.result();
    }
    if (ran.length > 0) {
      await recordRunCompleted(opts.provider, conn, workspaceId, ran);
    }
    out.push({ connectionId: conn.id, kinds });
  }

  logger.info(
    { provider: opts.provider, reason: opts.reason, connections: out },
    "connection sync run complete"
  );
  return { provider: opts.provider, connections: out };
}

/** A failed kind whose provider named a time to try again that has not come yet. */
function waitsForRetry(state: KindSyncState, now = Date.now()): boolean {
  const at = state.phase === "failed" ? state.failure?.retryAt : undefined;
  return typeof at === "string" && Date.parse(at) > now;
}

/**
 * `connector_sync.complete.completed` — ONE fact per connection per run, once
 * every kind that ran has finished. It is a run fact, not a mirrored write, so
 * it carries no `origin` and event automations fire on it without opting in.
 * `counts.created` / `counts.merged` of a kind in `review_ready` are proposed,
 * not yet written.
 */
async function recordRunCompleted(
  provider: string,
  conn: { id: string; userId: string },
  workspaceId: string | null,
  runs: KindRun[]
): Promise<void> {
  const sum = (key: "fetched" | "created" | "merged" | "skipped") =>
    runs.reduce((n, r) => n + r.counts[key], 0);
  const proposalIds = [
    ...new Set(
      runs.map((r) => r.proposalId).filter((id): id is string => !!id)
    ),
  ];
  const data = {
    provider,
    connectionId: conn.id,
    syncStatus: runs.some((r) => r.phase === "failed") ? "error" : "success",
    kinds: Object.fromEntries(
      runs.map((r) => [r.ctx.kind, r.phase ?? "failed"])
    ),
    // WHY each failed kind failed. Without it this fact said only
    // `syncStatus: "error"`, and an automation reacting to it had nothing to
    // act on — the message lived solely in the tool row's metadata.
    ...(runs.some((r) => r.error)
      ? {
          failures: Object.fromEntries(
            runs
              .filter((r) => r.error)
              .map((r) => [
                r.ctx.kind,
                {
                  error: r.error,
                  errorClass: r.failure?.errorClass ?? "unknown",
                },
              ])
          ),
        }
      : {}),
    counts: {
      fetched: sum("fetched"),
      created: sum("created"),
      merged: sum("merged"),
      skipped: sum("skipped"),
      // Per kind, the records each of the connection's intake rules skipped.
      ...(runs.some((r) => r.counts.skippedByRule)
        ? {
            skippedByKindRule: Object.fromEntries(
              runs
                .filter((r) => r.counts.skippedByRule)
                .map((r) => [r.ctx.kind, r.counts.skippedByRule])
            ),
          }
        : {}),
    },
    ...(proposalIds.length > 0 ? { proposalIds } : {}),
  };
  // The kinds' own states are written; the run's end is no write of its own.
  try {
    await oweWithNoWrite((tx) =>
      oweEvent(tx, {
        subjectType: "connector_sync",
        action: "complete",
        subjectId: conn.id,
        userId: conn.userId,
        workspaceId,
        source: "sync",
        data,
        delivery: "full",
      })
    );
  } catch (err) {
    logger.error(
      { err, provider, connectionId: conn.id },
      "connector_sync.complete could not be owed: rules on this run did not hear it"
    );
  }
}

/** Scheduled tick: every sync-enabled tool row of every registered provider. */
export async function runScheduledConnectionSyncs(
  reason: SyncTriggerReason = "cron"
): Promise<
  Array<RunConnectionSyncResult & { toolId: string; error?: string }>
> {
  const results: Array<
    RunConnectionSyncResult & { toolId: string; error?: string }
  > = [];
  const tick = async (
    provider: string,
    row: { id: string; workspaceId: string | null; metadata: unknown }
  ) => {
    if (!isProviderSyncEnabled(row.metadata)) return;
    try {
      const res = await runConnectionSync({
        provider,
        toolId: row.id,
        workspaceId: row.workspaceId,
        reason,
      });
      results.push({ ...res, toolId: row.id });
    } catch (err) {
      // One tool row's failure must not starve the rest — but it is REPORTED.
      logger.error(
        { err, provider, toolId: row.id },
        "scheduled connection sync failed"
      );
      results.push({
        provider,
        toolId: row.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };
  const registered = getSyncProviders();
  for (const provider of registered) {
    // A provider whose every kind is run per call (its source is handed over,
    // not polled) is never ticked.
    if (getSyncKinds(provider).every((h) => h.scheduled === false)) continue;
    const rows = await db.query.tools.findMany({
      where: eq(tools.name, provider),
      columns: { id: true, workspaceId: true, metadata: true },
    });
    for (const row of rows) await tick(provider, row);
  }
  // Tool rows of a provider no code registers that declare records as data:
  // only those rows are read (sync on, a `record.` key), and only what a run
  // needs of them.
  const declaring = await db.query.tools.findMany({
    where: declaredRecordRowsWhere,
    columns: { id: true, name: true, workspaceId: true, metadata: true },
  });
  for (const row of declaring) {
    if (registered.includes(row.name)) continue;
    await tick(row.name, row);
  }
  return results;
}

// ── Enqueue and status ───────────────────────────────────────────────────────────

/**
 * What an enqueue did. `debounced` = pg-boss refused the job because this
 * provider + connection already had one (queued, running, or finished) inside
 * the debounce window — no new run was queued.
 */
export type EnqueueConnectionSyncResult =
  { queued: true; jobId: string } | { queued: false; reason: "debounced" };

/**
 * Enqueue a sync run. Duplicate triggers for the same provider + connection
 * inside the debounce window collapse into one job; a run already in flight is
 * guarded by the per-kind lease. Throws when the queue is unavailable.
 */
export async function enqueueConnectionSync(input: {
  provider: string;
  connectionId?: string;
  workspaceId?: string | null;
  reason: SyncTriggerReason;
}): Promise<EnqueueConnectionSyncResult> {
  const boss = getBoss();
  // Mark BEFORE the send: a job cannot start before its mark has landed, so a
  // fast run's terminal phase is never overwritten by a late `fetching`.
  const marked: QueuedMark[] = [];
  try {
    await markQueued(input, marked);
  } catch (err) {
    // The runner writes the real phase; a failed mark must not stop the enqueue.
    logger.error(
      { err, provider: input.provider, connectionId: input.connectionId },
      "connection sync: queued-phase mark failed"
    );
  }
  let jobId: string | null;
  try {
    jobId = await boss.send(
      CONNECTION_SYNC_QUEUE,
      {
        provider: input.provider,
        ...(input.connectionId ? { connectionId: input.connectionId } : {}),
        ...(input.workspaceId !== undefined
          ? { workspaceId: input.workspaceId }
          : {}),
        reason: input.reason,
      },
      {
        singletonKey: `${input.provider}:${input.connectionId ?? input.workspaceId ?? "pod"}`,
        singletonSeconds: ENQUEUE_DEBOUNCE_SECONDS,
      }
    );
  } catch (err) {
    await restoreQueued(input.provider, marked);
    throw err;
  }
  // null = the window already holds a job (queued, running or finished): no run
  // was queued for this mark, so each kind gets back the phase it had.
  if (!jobId) {
    await restoreQueued(input.provider, marked);
    return { queued: false, reason: "debounced" };
  }
  return { queued: true, jobId };
}

/** A kind's state before the queued mark — what a send that queued nothing restores. */
interface QueuedMark {
  key: KindStateKey;
  phase: SyncPhase | null;
  error: string | null;
  failure: SyncFailure | null;
  lastRunAt: string | null;
}

/**
 * Give each marked kind back its previous phase and error. A kind a run has
 * touched since the mark (phase moved, a new `lastRunAt`, or a held lease) keeps
 * what that run wrote. Failures are logged: the enqueue outcome stands.
 */
async function restoreQueued(
  provider: string,
  marked: QueuedMark[]
): Promise<void> {
  if (marked.length === 0) return;
  try {
    const states = await readToolKindStates(marked[0]!.key.toolId);
    for (const m of marked) {
      const now: KindSyncState =
        states.get(m.key.kind)?.get(m.key.connectionId) ?? {};
      const leased =
        !!now.leaseUntil && Date.parse(now.leaseUntil) > Date.now();
      if (
        now.phase !== "fetching" ||
        (now.lastRunAt ?? null) !== m.lastRunAt ||
        leased
      ) {
        continue;
      }
      await patchKindState(m.key, {
        phase: m.phase,
        error: m.error,
        failure: m.failure,
      });
    }
  } catch (err) {
    logger.error(
      { err, provider },
      "connection sync: restoring the pre-enqueue phase failed"
    );
  }
}

/**
 * Persist `fetching` for each enabled kind × connection the job will run, in
 * the runner's own state store, so a status read right after connect shows the
 * run instead of a null phase. A kind held on a PENDING review keeps
 * `review_ready`: the runner reads it to skip, and overwriting it would re-file.
 * Each kind's prior state is pushed to `marked` before it is overwritten.
 */
async function markQueued(
  input: {
    provider: string;
    connectionId?: string;
    workspaceId?: string | null;
  },
  marked: QueuedMark[]
): Promise<void> {
  const tool = await resolveSyncTool(input);
  const syncCfg = (tool?.metadata as ProviderToolMetadata | null | undefined)
    ?.sync;
  if (!tool || syncCfg?.enabled !== true) return;
  const connections = await resolveSyncConnections(
    tool.id,
    input.connectionId ?? syncCfg.connectionId
  );
  const states = await readToolKindStates(tool.id);
  for (const conn of connections) {
    for (const handler of syncKindsFor(
      input.provider,
      tool.metadata as Record<string, unknown> | null
    )) {
      if (!resolveKindConfig(handler, syncCfg).enabled) continue;
      // A live kind is never copied, so it is never queued.
      if (handler.live) continue;
      const state: KindSyncState = states.get(handler.kind)?.get(conn.id) ?? {};
      // A paused connection runs nothing, so it is never marked as queued.
      if (pausedConnection(states, conn.id)) continue;
      if (
        state.phase === "review_ready" &&
        state.proposalId &&
        (await proposalStatus(state.proposalId)) === ProposalStatus.PENDING
      ) {
        continue;
      }
      const key = {
        toolId: tool.id,
        kind: handler.kind,
        connectionId: conn.id,
      };
      marked.push({
        key,
        phase: state.phase ?? null,
        error: state.error ?? null,
        failure: state.failure ?? null,
        lastRunAt: state.lastRunAt ?? null,
      });
      await patchKindState(key, {
        phase: "fetching",
        error: null,
        queuedAt: new Date().toISOString(),
      });
    }
  }
}

/** Wire shape of a sync-status row; every door derives its response from it. */
export const ConnectionSyncStatusSchema = z.object({
  provider: z.string(),
  /**
   * The ONE name of this source, as the person knows the service ("Google",
   * never "Nango — Google Workspace"): `sourceDisplayName` (Sources wave
   * 9783abbc, defect 6).
   */
  sourceName: z.string(),
  /**
   * Where this kind's records land (Sources wave 9783abbc, defect 10):
   * `pod` = every kind it writes belongs to the whole pod (every space sees
   * them), `workspace` = a kind it writes lives in one space, `channel` = its
   * items land as conversations. Derived from the kinds' declared scope,
   * never guessed; absent when it could not be read.
   */
  landsScope: z.enum(["pod", "workspace", "channel"]).optional(),
  /**
   * The person's decision on the import this kind last waited on, read from
   * the proposal itself (`effectivePhase`): present once it was decided.
   */
  lastImport: z
    .object({
      proposalId: z.string(),
      decision: z.enum(["approved", "declined"]),
    })
    .optional(),
  /**
   * The first import stopped at the kind's item limit (`itemLimit` records),
   * so it did not bring everything in its window (`windowDays`). Bringing the
   * rest is a later wave (founder default 10); this says it, never hides it.
   */
  firstImportTruncated: z
    .object({ itemLimit: z.number(), windowDays: z.number() })
    .optional(),
  /**
   * With `firstImportTruncated`: the kind reads its list on in every later
   * run, so what the first import left arrives by itself.
   */
  firstImportContinues: z.boolean().optional(),
  connectionId: z.string().optional(),
  /**
   * The tool row's workspace — the scope this connection's runs resolve their
   * rule under and file proposals in (null = pod-wide).
   */
  workspaceId: z.string().nullable(),
  kind: z.string(),
  enabled: z.boolean(),
  /**
   * The person paused this connection's sync of the kind: nothing is read or
   * written until they resume. Absent = not paused.
   */
  paused: z.boolean().optional(),
  /**
   * `live`: the person reads this kind's list on demand and the pod keeps
   * nothing of it (`connectors.liveRecords`). Absent = keep (the pod copies it).
   */
  mode: z.literal("live").optional(),
  /** Profile slugs this kind writes. */
  profileSlugs: z.array(z.string()),
  /** Slugs whose entities carry a source-app url ("open where it lives"). */
  openableProfileSlugs: z.array(z.string()),
  lastRunAt: z.string().optional(),
  // `SyncPhase`, as literals (zod-openapi needs them). "not_connected" = sync
  // is on but no live connection backs it; `failed` = a run started and errored.
  phase: z
    .enum([
      "fetching",
      "mapping",
      "review_ready",
      "synced",
      "failed",
      "not_connected",
    ])
    .optional(),
  counts: z
    .object({
      fetched: z.number(),
      created: z.number(),
      merged: z.number(),
      skipped: z.number(),
      /** Per-profile created/merged breakdown; absent on older state. */
      byProfile: z
        .record(
          z.string(),
          z.object({ created: z.number(), merged: z.number() })
        )
        .optional(),
      /** Of `skipped`, what each intake rule skipped, by rule key; absent when none did. */
      skippedByRule: z.record(z.string(), z.number()).optional(),
      /** Records read again that changed nothing (checked, no fact owed); absent when none. */
      unchanged: z.number().optional(),
      /** Records whose universal code another record already holds (neither changed); absent when none. */
      sameAsHeld: z.number().optional(),
    })
    .optional(),
  /**
   * The records listed INSIDE each record of this kind (its members), when
   * the kind declares any and has run: how far bringing them in is. A row with
   * `filling` true, or an `error` here, is not up to date whatever its
   * `phase` says (the phase is the parents' own).
   */
  members: z
    .object({
      /** The members' own intake key (`record.<kind>`). */
      kind: z.string(),
      /** Parents whose members are all read, of the parents known. */
      parents: z.object({ done: z.number(), known: z.number() }),
      /** Member places read so far (a record listed twice counts twice). */
      read: z.number(),
      /** What the service says they hold in all; null until it said so for every parent. */
      announced: z.number().nullable(),
      /** Members are still missing, or none was ever read. */
      filling: z.boolean(),
      /** Parents whose last read failed (tried again). */
      failed: z.number(),
      /** Why the members were not read at all, or stopped: the raw detail. */
      error: z.string().optional(),
      /** The error's class and its ONE remedy; present only alongside `error`. */
      failure: z
        .object({
          errorClass: z.enum(FAILURE_ERROR_CLASSES),
          remedy: z.enum(SOURCE_REMEDIES).optional(),
          retryAt: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  proposalId: z.string().optional(),
  /**
   * "Keep syncing automatically", on every row. `available` = the connection
   * has an approved first import (the predicate `setKeepSyncing` uses).
   */
  keepSyncing: z.object({
    enabled: z.boolean(),
    ruleId: z.string().optional(),
    available: z.boolean(),
  }),
  /**
   * The broker connection this registry row mirrors (`secrets.account_hint` —
   * the id `connectors.connections` lists), so a client can put each row on
   * the card of the connection it belongs to. Two connections of one provider
   * are two cards; joining by provider showed both on each (2026-09-25).
   */
  brokerConnectionId: z.string().nullable().optional(),
  /** The pod's recorded credential state for that connection. */
  connectionState: z.enum(["needs_reauth"]).nullable().optional(),
  error: z.string().optional(),
  /**
   * The CLASS of `error` (`@synap-core/types/failures`) and, when known, where
   * its fix is performed — so a client can say "Turn on Google" or
   * "Reconnect" instead of "Try again" for a failure no retry clears. Present
   * only alongside `error`; absent on state written before it existed.
   */
  failure: z
    .object({
      errorClass: z.enum(FAILURE_ERROR_CLASSES),
      /**
       * What the person does about it: ONE remedy from a closed set
       * (`SOURCE_REMEDIES`), never the raw `error`, which stays the detail.
       * Present on every failure this pod reports (older state derives it).
       */
      remedy: z.enum(SOURCE_REMEDIES).optional(),
      /** `rate_limited`: when the provider said to try again (ISO); syncing waits until then. */
      retryAt: z.string().optional(),
      /** `provider_setup`: the provider's own link to turn the missing thing on. */
      setupUrl: z.string().optional(),
      /**
       * The owner-approvable pack-enable request (`permission` only). Present
       * only while that request is still PENDING — a decided one is never
       * offered as the fix.
       */
      enableProposalId: z.string().optional(),
      /**
       * The cause was removed after this run failed (its enable request has
       * since been approved): the next run should pass, so the fix is "sync
       * again", not the request the user already approved.
       */
      resolved: z.literal(true).optional(),
      next: z
        .object({
          // The pod's ONE next-action vocabulary (`CapabilityNextAction`).
          kind: z.enum(["add", "connect", "enable", "update", "run", "none"]),
          hint: z.string(),
          url: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

export type ConnectionSyncStatus = z.infer<
  typeof ConnectionSyncStatusSchema
> & {
  phase?: SyncPhase;
  counts?: SyncCounts;
};

// Compile-time equality with `SyncPhase`, in both directions.
type SchemaPhase = NonNullable<
  z.infer<typeof ConnectionSyncStatusSchema>["phase"]
>;
type _PhaseParity = [SchemaPhase] extends [SyncPhase]
  ? [SyncPhase] extends [SchemaPhase]
    ? true
    : never
  : never;
const _phaseParity: _PhaseParity = true;
void _phaseParity;

/** A status row before `keepSyncing` is computed. */
export type ConnectionSyncStatusDraft = Omit<
  ConnectionSyncStatus,
  "keepSyncing"
>;

/**
 * Sync status per provider tool × kind × connection, read from the stored state.
 * `workspaceId` undefined = every row; null = pod-wide rows only.
 */
export async function getConnectionSyncStatus(input: {
  provider?: string;
  workspaceId?: string | null;
  /** Only rows this user may see: their own connections, plus rows naming none. */
  userId?: string;
}): Promise<ConnectionSyncStatus[]> {
  const providers = input.provider ? [input.provider] : getSyncProviders();
  const rows = await db.query.tools.findMany({
    where: and(
      // The providers registered in code, and the tool rows that declare
      // records as data (a filter in SQL, not every row's metadata).
      input.provider
        ? eq(tools.name, input.provider)
        : providers.length > 0
          ? or(inArray(tools.name, providers), declaredRecordRowsWhere)
          : declaredRecordRowsWhere,
      input.workspaceId === null
        ? isNull(tools.workspaceId)
        : input.workspaceId
          ? eq(tools.workspaceId, input.workspaceId)
          : undefined
    ),
    columns: { id: true, name: true, workspaceId: true, metadata: true },
  });

  // Rows gain `keepSyncing` in `withKeepSyncing`, after the user filter.
  const out: ConnectionSyncStatusDraft[] = [];
  /** Live connection id → its owner. */
  const liveOwner = new Map<string, string>();
  for (const row of rows) {
    const syncCfg = (row.metadata as ProviderToolMetadata | null)?.sync;
    // Live connections behind a sync-enabled row — a row with sync ON and none
    // is reported per kind as `not_connected` (a connect prompt, not a failed
    // run), never silently absent.
    const live =
      syncCfg?.enabled === true
        ? await resolveSyncConnections(row.id, syncCfg.connectionId)
        : [];
    for (const c of live) liveOwner.set(c.id, c.userId);
    const toolStates = await readToolKindStates(row.id);
    for (const handler of syncKindsFor(
      row.name,
      row.metadata as Record<string, unknown> | null
    )) {
      const cfg = resolveKindConfig(handler, syncCfg);
      const memberPlan = memberPlanOf({
        provider: row.name,
        kind: handler.kind,
        toolMetadata: (row.metadata ?? {}) as Record<string, unknown>,
      });
      const base = {
        provider: row.name,
        sourceName: sourceDisplayName({
          provider: row.name,
          service: (row.metadata as { service?: unknown } | null)?.service as
            string | undefined,
        }),
        workspaceId: row.workspaceId ?? null,
        kind: handler.kind,
        enabled: syncCfg?.enabled === true && cfg.enabled,
        profileSlugs: handler.profileSlugs,
        openableProfileSlugs: handler.openableProfileSlugs,
        ...(handler.live ? { mode: "live" as const } : {}),
      };
      if (syncCfg?.enabled === true && live.length === 0) {
        out.push({ ...base, phase: "not_connected" });
        continue;
      }
      const states =
        toolStates.get(handler.kind) ?? new Map<string, KindSyncState>();
      const connectionIds = new Set([
        ...live.map((c) => c.id),
        ...states.keys(),
      ]);
      if (connectionIds.size === 0) {
        out.push(base);
        continue;
      }
      for (const connectionId of connectionIds) {
        // A run the pod stopped mid-way (a deploy, a crash) is not shown as
        // still running once its lease is gone (`readableRunState`).
        const state: KindSyncState = readableRunState(
          states.get(connectionId) ?? {}
        );
        out.push({
          ...base,
          // A declared kind lands where the last run resolved it (null: a
          // pod-level kind), not on the tool row's space.
          ...(handler.landing && state.landedIn !== undefined
            ? { workspaceId: state.landedIn }
            : {}),
          connectionId,
          ...(state.lastRunAt ? { lastRunAt: state.lastRunAt } : {}),
          ...(state.phase ? { phase: state.phase } : {}),
          ...(state.counts ? { counts: state.counts } : {}),
          ...(memberPlan && (state.members || state.lastRunAt)
            ? { members: statusMembers(memberPlan, state) }
            : {}),
          ...(state.proposalId ? { proposalId: state.proposalId } : {}),
          ...(state.error ? { error: state.error } : {}),
          // Every reported error carries its failure (and so its remedy,
          // `withConnectionFacts`): state written before the class existed
          // reads as `unknown`, which is ours (founder default 1).
          ...(state.error
            ? { failure: statusFailure(state.failure ?? null) }
            : {}),
          ...(state.firstImportTruncated
            ? {
                firstImportTruncated: state.firstImportTruncated,
                ...(handler.continuesAfterFirstImport
                  ? { firstImportContinues: true }
                  : {}),
              }
            : {}),
          ...(state.paused === true ? { paused: true } : {}),
        });
      }
    }
  }
  const visible = input.userId
    ? scopeSyncStatusToUser(out, await readOwnedConnectionIds(input.userId))
    : out;
  return withKeepSyncing(
    await withLandsScope(await withConnectionFacts(visible)),
    liveOwner
  );
}

/** How far a kind's members are, and why they stopped, as a status read reports it. */
export function statusMembers(
  plan: MemberPlan,
  state: KindSyncState
): NonNullable<ConnectionSyncStatusDraft["members"]> {
  const { error, failure } = state.members ?? {};
  return {
    kind: `record.${plan.items.record.kind}`,
    ...membersSummary(state.members),
    ...(error
      ? {
          error,
          failure: {
            errorClass: failure?.errorClass ?? "unknown",
            remedy:
              failure?.remedy ??
              syncFailureRemedy(failure ?? { errorClass: "unknown" }),
            ...(failure?.retryAt ? { retryAt: failure.retryAt } : {}),
          },
        }
      : {}),
  };
}

/** A stored failure as the status row reports it (only the keys the wire declares). */
export function statusFailure(
  failure: SyncFailure | null
): NonNullable<ConnectionSyncStatusDraft["failure"]> {
  if (!failure) return { errorClass: "unknown", remedy: "our_bug" };
  return {
    errorClass: failure.errorClass,
    ...(failure.remedy ? { remedy: failure.remedy } : {}),
    ...(failure.enableProposalId
      ? { enableProposalId: failure.enableProposalId }
      : {}),
    ...(failure.retryAt ? { retryAt: failure.retryAt } : {}),
    ...(failure.setupUrl ? { setupUrl: failure.setupUrl } : {}),
    ...(failure.next
      ? {
          next: {
            kind: failure.next.kind,
            hint: failure.next.hint,
            ...(failure.next.url ? { url: failure.next.url } : {}),
          },
        }
      : {}),
  };
}

type KeepSyncing = { enabled: boolean; ruleId?: string; available: boolean };

/**
 * "Keep syncing automatically", computed once here so no client re-derives the
 * rule precedence: the connection rule exactly as a steady run resolves it,
 * under the row's own workspace (one rule read per connection × scope).
 * `available` = the switch may turn on — the connection has an approved first
 * import (one lookup per connection). A row naming no live connection has
 * nothing that would sync, so it is off and unavailable.
 */
async function withKeepSyncing(
  rows: ConnectionSyncStatusDraft[],
  liveOwner: ReadonlyMap<string, string>
): Promise<ConnectionSyncStatus[]> {
  const decisions = new Map<string, Promise<Omit<KeepSyncing, "available">>>();
  const approvals = new Map<string, Promise<boolean>>();
  return Promise.all(
    rows.map(async (row) => {
      const owner = row.connectionId
        ? liveOwner.get(row.connectionId)
        : undefined;
      if (!row.connectionId || !owner) {
        const off: KeepSyncing = { enabled: false, available: false };
        return { ...row, keepSyncing: off };
      }
      const key = `${row.workspaceId ?? ""}|${row.connectionId}`;
      let decision = decisions.get(key);
      if (!decision) {
        decision = resolveConnectionSyncDecision({
          userId: owner,
          workspaceId: row.workspaceId,
          connectionId: row.connectionId,
        }).then((d) => ({
          enabled: d.verdict === "auto",
          ...(d.ruleId ? { ruleId: d.ruleId } : {}),
        }));
        decisions.set(key, decision);
      }
      let available = approvals.get(row.connectionId);
      if (!available) {
        available = findApprovedConnectionImport(row.connectionId).then(
          (approved) => approved !== null
        );
        approvals.set(row.connectionId, available);
      }
      const keepSyncing: KeepSyncing = {
        ...(await decision),
        available: await available,
      };
      return { ...row, keepSyncing };
    })
  );
}
