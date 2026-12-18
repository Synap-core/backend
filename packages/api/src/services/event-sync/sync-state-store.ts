/**
 * Connection-sync persistence — where the runner reads WHICH tool row and
 * connections a run covers, and writes its per-connection state.
 *
 * State lives on the provider tool row at
 * `metadata.sync.kinds.<kind>.connections.<connectionId>`, written through ONE
 * jsonb path expression that creates missing parents and merges the patch over
 * the existing leaf — so config keys the template/user own beside it
 * (`enabled`, `windowDays`, …) are never rewritten by a run.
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
import type { SQL } from "drizzle-orm";
import { resolveTool } from "../tools/resolve-tool.js";
import type { IntakeRules } from "./sync-mapping.js";
import type { SkipSamples } from "./skip-samples.js";
import type {
  SyncCounts,
  SyncFailure,
  SyncPhase,
} from "./sync-kind-registry.js";

const LEASE_MS = 15 * 60_000;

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

export function readKindState(
  metadata: unknown,
  kind: string,
  connectionId: string
): KindSyncState {
  const sync = (
    metadata as {
      sync?: {
        kinds?: Record<string, { connections?: Record<string, KindSyncState> }>;
      };
    } | null
  )?.sync;
  return sync?.kinds?.[kind]?.connections?.[connectionId] ?? {};
}

/**
 * `metadata` with ONE leaf `sync.kinds.<kind>.<branch>.<connectionId>` set to
 * `leaf`, creating every missing parent and leaving each sibling as it is.
 */
function withKindLeaf(
  kind: string,
  branch: "connections" | "intake",
  connectionId: string,
  leaf: SQL
) {
  const m = tools.metadata;
  return drizzleSql`jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(COALESCE(${m}, '{}'::jsonb), '{sync}', COALESCE(${m}#>'{sync}', '{}'::jsonb), true),
          '{sync,kinds}', COALESCE(${m}#>'{sync,kinds}', '{}'::jsonb), true),
        ARRAY['sync','kinds',${kind}]::text[],
        COALESCE(${m}#>ARRAY['sync','kinds',${kind}]::text[], '{}'::jsonb), true),
      ARRAY['sync','kinds',${kind},${branch}]::text[],
      COALESCE(${m}#>ARRAY['sync','kinds',${kind},${branch}]::text[], '{}'::jsonb), true),
    ARRAY['sync','kinds',${kind},${branch},${connectionId}]::text[],
    ${leaf},
    true)`;
}

function withKindState(
  kind: string,
  connectionId: string,
  patch: KindSyncState
) {
  const m = tools.metadata;
  return withKindLeaf(
    kind,
    "connections",
    connectionId,
    drizzleSql`COALESCE(${m}#>ARRAY['sync','kinds',${kind},'connections',${connectionId}]::text[], '{}'::jsonb)
      || ${JSON.stringify(patch)}::jsonb`
  );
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

export async function patchKindState(
  key: KindStateKey,
  patch: KindSyncState
): Promise<void> {
  const normalized = normalizeKindStatePatch(patch);
  await db
    .update(tools)
    .set({ metadata: withKindState(key.kind, key.connectionId, normalized) })
    .where(eq(tools.id, key.toolId));
}

/**
 * Replace ONE connection's intake rules for a kind
 * (`metadata.sync.kinds.<kind>.intake.<connectionId>`), in one statement: the
 * kind's config, its run state and every other connection's rules stay as
 * they are. Kept beside the run state, never inside it, so a disconnect that
 * clears the run state does not take the person's rules with it. The caller
 * validates `rules` (`intakeRulesSchema`); false = no such tool row.
 */
export async function setKindIntake(
  key: KindStateKey,
  rules: IntakeRules
): Promise<boolean> {
  const rows = await db
    .update(tools)
    .set({
      metadata: withKindLeaf(
        key.kind,
        "intake",
        key.connectionId,
        drizzleSql`${JSON.stringify(rules)}::jsonb`
      ),
      updatedAt: new Date(),
    })
    .where(eq(tools.id, key.toolId))
    .returning({ id: tools.id });
  return rows.length > 0;
}

/**
 * Atomic lease: returns the row's metadata when acquired, null while another
 * run holds it. An expired lease (a crashed run) is simply taken over.
 */
export async function acquireLease(key: KindStateKey): Promise<unknown | null> {
  const leaseUntil = new Date(Date.now() + LEASE_MS).toISOString();
  const rows = await db
    .update(tools)
    .set({
      metadata: withKindState(key.kind, key.connectionId, { leaseUntil }),
    })
    .where(
      and(
        eq(tools.id, key.toolId),
        drizzleSql`COALESCE((${tools.metadata}#>>ARRAY['sync','kinds',${key.kind},'connections',${key.connectionId},'leaseUntil']::text[])::timestamptz, 'epoch'::timestamptz) < now()`
      )
    )
    .returning({ metadata: tools.metadata });
  return rows.length > 0 ? (rows[0]!.metadata ?? {}) : null;
}

/** Extend a held lease, so a long run is not taken over while it is still working. */
export async function renewLease(key: KindStateKey): Promise<void> {
  await patchKindState(key, {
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
 * Remove the run state of connections that are gone from every provider tool
 * and every kind (`metadata.sync.kinds.<kind>.connections.<id>`). Config keys
 * beside the state (`enabled`, `windowDays`, …) are left as they are.
 */
export async function clearConnectionSyncState(
  connectionIds: string[]
): Promise<void> {
  if (connectionIds.length === 0) return;
  const ids = drizzleSql`ARRAY[${drizzleSql.join(
    connectionIds.map((id) => drizzleSql`${id}`),
    drizzleSql`, `
  )}]::text[]`;
  const kinds = drizzleSql`jsonb_each(${tools.metadata}#>'{sync,kinds}') AS e(k, v)`;
  await db
    .update(tools)
    .set({
      metadata: drizzleSql`jsonb_set(${tools.metadata}, '{sync,kinds}', (
        SELECT jsonb_object_agg(k, CASE
          WHEN jsonb_typeof(v->'connections') = 'object'
            THEN jsonb_set(v, '{connections}', (v->'connections') - ${ids})
          ELSE v END)
        FROM ${kinds}))`,
    })
    .where(
      drizzleSql`jsonb_typeof(${tools.metadata}#>'{sync,kinds}') = 'object'
        AND EXISTS (SELECT 1 FROM ${kinds}
          WHERE jsonb_typeof(v->'connections') = 'object'
            AND jsonb_exists_any(v->'connections', ${ids}))`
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
