/**
 * Connection-sync persistence — where the runner reads WHICH tool row and
 * connections a run covers, and writes its per-connection state.
 *
 * The tool row carries the kind's CONFIG (`metadata.sync.kinds.<kind>`:
 * `enabled`, `windowDays`, `mapping`, `suggestedRules`…), shared by every
 * member the row serves. What belongs to ONE person's connection — its run
 * state and their intake rules — lives in `connection_sync_state` (0547), one
 * row per tool × kind × connection, never on the tool row: `tools.list` /
 * `tools.get` and every other door that returns a tool row would show it to
 * every member (finding b2c546a4). No door returns these rows: the runner reads
 * them, and the doors that show them check the connection's owner first
 * (`getConnectionSyncStatus({ userId })`, `connection-intake.ts`).
 */

import { IMPORT_GRAPH_PROPOSAL_TYPES } from "../import/import-graph-proposal-types.js";
import {
  db,
  tools,
  secrets,
  links,
  proposals,
  users,
  eq,
  and,
  inArray,
  isNull,
  isNotNull,
  desc,
  drizzleSql,
} from "@synap/database";
import { connectionSyncState } from "@synap/database/schema";
import { resolveTool } from "../tools/resolve-tool.js";
import { rowsOf } from "../../utils/execute-rows.js";
import { SYNC_LEASE_MS } from "./sync-phase.js";
import type { IntakeRules } from "./sync-mapping.js";
import type { SkipSamples } from "./skip-samples.js";
import type {
  SyncCounts,
  SyncFailure,
  SyncPhase,
} from "./sync-kind-registry.js";

const LEASE_MS = SYNC_LEASE_MS;

/** Per-connection run state for one kind. */
export interface KindSyncState {
  /** ISO start of the last COMPLETED run — the next steady run's `since`. */
  cursor?: string | null;
  /** ISO start of the run in progress (kept for a resumed page). */
  runStartedAt?: string | null;
  /** Next page of an interrupted steady run; null when none is pending. */
  pageToken?: string | null;
  phase?: SyncPhase | null;
  lastRunAt?: string;
  counts?: SyncCounts;
  proposalId?: string | null;
  error?: string | null;
  /**
   * The CLASS of `error` and where its fix lives. Never outlives `error`:
   * `patchKindState` clears it whenever a patch clears `error`.
   */
  failure?: SyncFailure | null;
  leaseUntil?: string | null;
  /**
   * What the next read takes, when the handler reads a source named per run
   * rather than a fixed provider account (the storybook sync: the bundle file
   * or the Storybook URL `storybook.sync` was given). Handler-owned: the runner
   * never reads or clears it.
   */
  input?: Record<string, unknown> | null;
  /**
   * A kind whose items land as their own channel records (`writesRecords`):
   * the earliest time whose records are not stored yet. Set by a run that
   * cannot write them (the first import, held for review; a steady run under
   * `propose`); the next run under `auto` reads from it, and clears it (null)
   * once its read is complete. Absent = no run of this kind ever wrote its
   * records (a connection synced before mail landed as records): the next
   * `auto` run reads the first-import window.
   */
  recordsSince?: string | null;
  /**
   * The run the state belongs to (`SyncKindContext.runId`): written with
   * every phase, kept by a read that resumes its page.
   */
  runId?: string | null;
  /**
   * The newest items each skip reason took, per reason key (the keys of
   * `counts.skippedBy`), newest first, at most 20 per reason: the feed's
   * "skipped" rows (`skip-samples.ts`, founder decision "Skipped items in the
   * feed"). Kept across runs; absent until a run skipped an item.
   */
  skipSamples?: SkipSamples | null;
  /**
   * The first import stopped at the item limit: its window was not covered
   * (Sources wave 9783abbc, A7). Set by the first import, kept until a later
   * first import of the same kind covers its window (null).
   */
  firstImportTruncated?: { itemLimit: number; windowDays: number } | null;
  /**
   * When an enqueue marked the kind `fetching` for its job (ISO), before any
   * run holds its lease: a status read tells a queued kind from one whose
   * run stopped (`interruptedRun`).
   */
  queuedAt?: string | null;
}

export interface KindStateKey {
  toolId: string;
  kind: string;
  connectionId: string;
}

/**
 * The `isEnabled` predicate for `resolveTool(provider, …)`: an unscoped resolve
 * prefers the row whose sync is actually switched on.
 */
export function isProviderSyncEnabled(metadata: unknown): boolean {
  return (metadata as { sync?: { enabled?: boolean } })?.sync?.enabled === true;
}

/**
 * One connection's private sync record for one kind: its run state and the
 * person's stored intake rules (`IntakeRules`, validated by the reader,
 * `readKindMapping`; undefined = none stored).
 */
export interface ConnectionSyncRecord {
  state: KindSyncState;
  intake?: unknown;
}

const S = connectionSyncState;

/**
 * Every kind's record of ONE connection on a tool row, by kind. A kind with no
 * row is absent (no state, no rules).
 */
export async function readConnectionSync(
  toolId: string,
  connectionId: string
): Promise<Map<string, ConnectionSyncRecord>> {
  const rows = await db
    .select({ kind: S.kind, state: S.state, intake: S.intake })
    .from(S)
    .where(and(eq(S.toolId, toolId), eq(S.connectionId, connectionId)));
  return new Map(
    rows.map((r) => [
      r.kind,
      {
        state: (r.state ?? {}) as unknown as KindSyncState,
        ...(r.intake != null ? { intake: r.intake } : {}),
      },
    ])
  );
}

/**
 * The run state of every connection of a tool row: kind → connection id →
 * state. Rules alone (a cleared run state) are not listed: the status reads it
 * as "which connections ran".
 */
export async function readToolKindStates(
  toolId: string
): Promise<Map<string, Map<string, KindSyncState>>> {
  const rows = await db
    .select({
      kind: S.kind,
      connectionId: S.connectionId,
      state: S.state,
    })
    .from(S)
    .where(and(eq(S.toolId, toolId), isNotNull(S.state)));
  const out = new Map<string, Map<string, KindSyncState>>();
  for (const r of rows) {
    let byConnection = out.get(r.kind);
    if (!byConnection) out.set(r.kind, (byConnection = new Map()));
    byConnection.set(
      r.connectionId,
      (r.state ?? {}) as unknown as KindSyncState
    );
  }
  return out;
}

/**
 * A failure class describes an error; it must never survive the error it
 * describes. Applied at the one write door (`patchKindState`) rather than at
 * each of the runner's `error: null` sites, so a new clear site cannot forget
 * it. Exported so a test that stubs the store can keep the same rule.
 */
export function normalizeKindStatePatch(patch: KindSyncState): KindSyncState {
  return patch.error === null && !("failure" in patch)
    ? { ...patch, failure: null }
    : patch;
}

/** The record's run state with `patch` merged over it (a missing state is `{}`). */
const mergedState = (patch: KindSyncState) =>
  drizzleSql`COALESCE(${S.state}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`;

/**
 * Merge `patch` over one connection's run state for a kind, creating its
 * record when there is none. Keys the patch does not name are kept.
 *
 * Only for a LIVE connection (its registry row is not deleted): a run that
 * outlives its connection (removed mid-read, its state cleared) must not
 * write the state back as a ghost row (Sources wave 9783abbc, A7). One
 * statement: the insert reads the connection in the same snapshot. Returns
 * false when nothing was written because the connection is gone.
 */
export async function patchKindState(
  key: KindStateKey,
  patch: KindSyncState
): Promise<boolean> {
  const normalized = normalizeKindStatePatch(patch);
  const json = JSON.stringify(normalized);
  const written = rowsOf<{ connectionId: string }>(
    await db.execute(drizzleSql`
      INSERT INTO ${S} (tool_id, kind, connection_id, state, updated_at)
      SELECT ${key.toolId}::uuid, ${key.kind}, ${key.connectionId}::uuid, ${json}::jsonb, now()
       WHERE EXISTS (
         SELECT 1 FROM ${secrets}
          WHERE ${secrets.id} = ${key.connectionId}::uuid
            AND ${secrets.deletedAt} IS NULL
       )
      ON CONFLICT (tool_id, kind, connection_id) DO UPDATE
        SET state = COALESCE(${S}.state, '{}'::jsonb) || EXCLUDED.state,
            updated_at = now()
      RETURNING connection_id AS "connectionId"`)
  );
  return written.length > 0;
}

/**
 * Replace ONE connection's intake rules for a kind, in one statement: its run
 * state and every other connection's rules stay as they are. Kept beside the
 * run state, never inside it, so a disconnect that clears the run state does
 * not take the person's rules with it. The caller validates `rules`
 * (`intakeRulesSchema`); false = no such tool row.
 */
export async function setKindIntake(
  key: KindStateKey,
  rules: IntakeRules
): Promise<boolean> {
  const [tool] = await db
    .select({ id: tools.id })
    .from(tools)
    .where(eq(tools.id, key.toolId))
    .limit(1);
  if (!tool) return false;
  const stored = rules as unknown as Record<string, unknown>;
  await db
    .insert(S)
    .values({
      toolId: key.toolId,
      kind: key.kind,
      connectionId: key.connectionId,
      intake: stored,
    })
    .onConflictDoUpdate({
      target: [S.toolId, S.kind, S.connectionId],
      set: { intake: stored, updatedAt: new Date() },
    });
  return true;
}

/**
 * Atomic lease: returns the connection's record for the kind when acquired,
 * null while another run holds it. An expired lease (a crashed run) is simply
 * taken over.
 */
export async function acquireLease(
  key: KindStateKey
): Promise<ConnectionSyncRecord | null> {
  const patch: KindSyncState = {
    leaseUntil: new Date(Date.now() + LEASE_MS).toISOString(),
  };
  const rows = await db
    .insert(S)
    .values({
      toolId: key.toolId,
      kind: key.kind,
      connectionId: key.connectionId,
      state: patch as unknown as Record<string, unknown>,
    })
    .onConflictDoUpdate({
      target: [S.toolId, S.kind, S.connectionId],
      set: { state: mergedState(patch), updatedAt: new Date() },
      setWhere: drizzleSql`COALESCE((${S.state} ->> 'leaseUntil')::timestamptz, 'epoch'::timestamptz) < now()`,
    })
    .returning({ state: S.state, intake: S.intake });
  const row = rows[0];
  if (!row) return null;
  return {
    state: (row.state ?? {}) as unknown as KindSyncState,
    ...(row.intake != null ? { intake: row.intake } : {}),
  };
}

/**
 * Extend a held lease, so a long run is not taken over while it is still
 * working. False = the connection is gone (nothing written): stop the run.
 */
export async function renewLease(key: KindStateKey): Promise<boolean> {
  return patchKindState(key, {
    leaseUntil: new Date(Date.now() + LEASE_MS).toISOString(),
  });
}

export interface SyncToolRow {
  id: string;
  createdBy: string;
  workspaceId: string | null;
  metadata: unknown;
}

/** The provider tool row a run covers: pinned row → a connection's tool → scoped resolve. */
export async function resolveSyncTool(opts: {
  provider: string;
  workspaceId?: string | null;
  connectionId?: string;
  toolId?: string;
}): Promise<SyncToolRow | null> {
  if (opts.toolId) {
    const row = await db.query.tools.findFirst({
      where: and(eq(tools.id, opts.toolId), eq(tools.name, opts.provider)),
      columns: { id: true, createdBy: true, workspaceId: true, metadata: true },
    });
    return row ?? null;
  }
  if (opts.connectionId) {
    // The connection names its capability; the capability's member tool of this
    // provider is the row that carries the sync config.
    const [row] = await db
      .select({
        id: tools.id,
        createdBy: tools.createdBy,
        workspaceId: tools.workspaceId,
        metadata: tools.metadata,
      })
      .from(secrets)
      .innerJoin(
        links,
        and(
          eq(links.toType, "capability"),
          eq(links.fromType, "tool"),
          eq(links.linkType, "member_of"),
          eq(links.toId, drizzleSql`${secrets.capabilityId}::text`)
        )
      )
      .innerJoin(tools, eq(drizzleSql`${tools.id}::text`, links.fromId))
      .where(
        and(
          eq(secrets.id, opts.connectionId),
          isNull(secrets.deletedAt),
          eq(tools.name, opts.provider)
        )
      )
      .limit(1);
    return row ?? null;
  }
  return resolveTool(opts.provider, isProviderSyncEnabled, opts.workspaceId);
}

/**
 * The live connections (secrets rows) of the tool's capability. A row whose
 * owner no longer exists never runs: a sync writes as its owner.
 */
export async function resolveSyncConnections(
  toolId: string,
  pinnedConnectionId: string | undefined
): Promise<Array<{ id: string; userId: string }>> {
  const [edge] = await db
    .select({ capabilityId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "tool"),
        eq(links.fromId, toolId),
        eq(links.linkType, "member_of"),
        eq(links.toType, "capability")
      )
    )
    .limit(1);
  if (!edge) return [];
  return db
    .select({ id: secrets.id, userId: secrets.userId })
    .from(secrets)
    .where(
      and(
        eq(drizzleSql`${secrets.capabilityId}::text`, edge.capabilityId),
        runnableConnection(),
        ...(pinnedConnectionId ? [eq(secrets.id, pinnedConnectionId)] : [])
      )
    );
}

/**
 * A registry row a sync may run: a live, connected pointer whose owner still
 * exists. Every connection resolver reads this ONE predicate.
 */
function runnableConnection() {
  return and(
    isNotNull(secrets.accountHint),
    isNull(secrets.deletedAt),
    drizzleSql`COALESCE(${secrets.connectionState}, 'connected') <> 'disconnected'`,
    drizzleSql`EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = ${secrets.userId})`
  );
}

/**
 * Remove the run state of connections that are gone, from every tool and every
 * kind. The person's intake rules stay (a reconnect keeps them); a record left
 * with neither is deleted.
 */
export async function clearConnectionSyncState(
  connectionIds: string[]
): Promise<void> {
  if (connectionIds.length === 0) return;
  await db
    .update(S)
    .set({ state: null, updatedAt: new Date() })
    .where(and(inArray(S.connectionId, connectionIds), isNotNull(S.state)));
  await db
    .delete(S)
    .where(
      and(
        inArray(S.connectionId, connectionIds),
        isNull(S.state),
        isNull(S.intake)
      )
    );
}

/**
 * The connection registry rows a user owns — the ownership rule for sync status
 * (a per-connection row carries that connection's error, proposal and counts).
 */
export async function readOwnedConnectionIds(
  userId: string
): Promise<Set<string>> {
  const rows = await db
    .select({ id: secrets.id })
    .from(secrets)
    .where(
      and(
        eq(secrets.userId, userId),
        isNotNull(secrets.capabilityId),
        isNull(secrets.deletedAt)
      )
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * The connection's most recently approved first import — the consent automatic
 * syncing is earned from. Null until one is approved. The keep-syncing toggle
 * and the status row's `keepSyncing.available` both read this, so they cannot
 * disagree about when the switch may turn on.
 */
export async function findApprovedConnectionImport(
  connectionId: string
): Promise<{ id: string } | null> {
  const [approved] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        inArray(proposals.proposalType, [...IMPORT_GRAPH_PROPOSAL_TYPES]),
        eq(proposals.status, "approved"),
        drizzleSql`${proposals.data} -> 'connectionSync' ->> 'connectionId' = ${connectionId}`
      )
    )
    .orderBy(
      drizzleSql`${proposals.reviewedAt} desc nulls last`,
      desc(proposals.updatedAt)
    )
    .limit(1);
  return approved ?? null;
}

/** A proposal's status; null when the row does not exist. */
export async function proposalStatus(
  proposalId: string
): Promise<string | null> {
  const [row] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  return row?.status ?? null;
}
