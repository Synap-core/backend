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
 * (`getConnectionSyncStatus({ userId })`, `connection-intake.ts`). One fact
 * leaves for a reader of a RECORD: how far what is inside it was read
 * (`readRecordMemberProgress`, behind the record's own read floor).
 */

import { IMPORT_GRAPH_PROPOSAL_TYPES } from "../import/import-graph-proposal-types.js";
import {
  db,
  tools,
  secrets,
  entities,
  entityExternalLinks,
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
  hasActivePodAccess,
  personOfOwner,
  readPodUserAccess,
  type SQL,
} from "@synap/database";
import { connectionSyncState } from "@synap/database/schema";
import { resolveTool } from "../tools/resolve-tool.js";
import { rowsOf } from "../../utils/execute-rows.js";
import { SYNC_LEASE_MS } from "./sync-phase.js";
import { DAY_MS } from "@synap-core/types/time";
import type { IntakeRules } from "./sync-mapping.js";
import type { SkipSamples } from "./skip-samples.js";
import type { SyncPace } from "./sync-pacing.js";
import type { MemberProgress, MemberState } from "./member-progress.js";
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
   * Set by a re-read ({@link rereadState}): the date the person chose. The
   * next read lists EVERY item of the window from it, with no steady-only
   * filter (`steadyParams`: an unedited item is never listed by a "changed
   * since" filter, so a re-read would never reach it). Cleared (null) by the
   * run that reads to the last page; ordinary steady runs follow.
   */
  rereadFrom?: string | null;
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
  /**
   * How the kind paces its provider (`sync-pacing.ts`): rate-limited runs in a
   * row and how many full-content reads run at once. Kept across runs (an
   * enqueue never clears it); absent = the initial pace.
   */
  pace?: SyncPace | null;
  /**
   * The space this connection's records of a DECLARED kind landed in on the
   * last run (resolved per run, `declared-record-kinds.ts`): where the status
   * says the kind lands. Absent for a kind homed on the tool row.
   */
  landedIn?: string | null;
  /**
   * This connection's records of the kind land privately, in no space
   * (`private-landing.ts`): set by the run that first landed them so, and kept
   * until the owner chooses a space for the kind. Absent = the rule decides.
   */
  landedPrivate?: boolean;
  /**
   * A personal connection's items matched to a record somebody but its owner
   * reads (`private-landing.ts`, `privateMatches`): `"<source>:<externalId>"`
   * -> the record and when it was matched. Kept for the owner only, here and
   * nowhere on the record; a later run knows the item and writes nothing.
   * Bounded (the oldest go out past `PRIVATE_MATCHES_CAP`).
   */
  privateMatches?: Record<string, { entityId: string; at: string }>;
  /**
   * The person paused this connection's sync of the kind
   * (`connectors.setPaused`): the scheduled run reads nothing and writes
   * nothing, the cursor and the page token stay where they are. Set apart
   * from every run's own patch, so a run never clears it; cleared with the
   * run state on a disconnect. Absent / false = not paused.
   */
  paused?: boolean | null;
  /**
   * The members read inside each parent record of this kind, and why the pass
   * stopped when it did (`member-sync.ts`). Absent = the kind declares no
   * members, or none was read yet.
   */
  members?: MemberState | null;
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

/** One connection that brings a record, and how far reading what is inside it is. */
export interface RecordMemberProgress {
  provider: string;
  kind: string;
  toolMetadata: Record<string, unknown>;
  /** Null: this connection never read inside the record. */
  progress: MemberProgress | null;
}

/**
 * For ONE record, each connection that keeps it (through its external link)
 * and that connection's progress inside it (`member-sync.ts`). `readable` is the
 * caller's entity read floor: the progress of a record they may not read is
 * never returned. Nothing else of the run state leaves here.
 */
export async function readRecordMemberProgress(
  entityId: string,
  readable: SQL | undefined
): Promise<RecordMemberProgress[]> {
  const L = entityExternalLinks;
  // A declared record's link is `<kind>:<provider id>` (`shape-writers.ts`); its
  // progress is kept under the provider id alone.
  const rows = await db
    .select({
      provider: tools.name,
      kind: S.kind,
      toolMetadata: tools.metadata,
      progress: drizzleSql<MemberProgress | null>`${S.state} -> 'members' -> 'parents' -> substr(${L.externalId}, length(${entities.type}) + 2)`,
    })
    .from(entities)
    .innerJoin(L, eq(L.entityId, entities.id))
    .innerJoin(
      S,
      and(
        drizzleSql`${S.connectionId}::text = ${L.nangoConnectionId}`,
        drizzleSql`${S.kind} = 'record.' || ${entities.type}`,
        drizzleSql`starts_with(${L.externalId}, ${entities.type} || ':')`,
        isNotNull(S.state)
      )
    )
    .innerJoin(tools, and(eq(tools.id, S.toolId), eq(tools.name, L.provider)))
    .where(
      and(eq(entities.id, entityId), isNull(entities.deletedAt), readable)
    );
  return rows.map((r) => ({
    ...r,
    toolMetadata: (r.toolMetadata ?? {}) as Record<string, unknown>,
  }));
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
  return (await writeKindState(key, patch)) !== null;
}

/** `patchKindState`'s one statement: the stored `paused` flag after the write, null = nothing written. */
async function writeKindState(
  key: KindStateKey,
  patch: KindSyncState
): Promise<{ paused: boolean } | null> {
  const normalized = normalizeKindStatePatch(patch);
  const json = JSON.stringify(normalized);
  const written = rowsOf<{ connectionId: string; paused: string | null }>(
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
      RETURNING connection_id AS "connectionId", ${S.state} ->> 'paused' AS paused`)
  );
  return written[0] ? { paused: written[0].paused === "true" } : null;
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
      // The space the person chose for a declared kind lives in the same
      // record: editing the rules never drops it (`setKindLandingSpace`).
      set: {
        intake: drizzleSql`${JSON.stringify(stored)}::jsonb || CASE WHEN ${S.intake} ->> 'space' IS NOT NULL AND (${JSON.stringify(stored)}::jsonb ->> 'space') IS NULL THEN jsonb_build_object('space', ${S.intake} ->> 'space') ELSE '{}'::jsonb END`,
        updatedAt: new Date(),
      },
    });
  return true;
}

/**
 * Choose the space ONE connection's records of a declared kind land in
 * (`null` = no choice: the runner finds it). Kept in the connection's own
 * record for the kind (`intake.space`), beside the rules and never on the shared
 * tool row. The caller checks the person may write in `spaceId`; the runner
 * checks it again on every run. False = no such tool row.
 */
export async function setKindLandingSpace(
  key: KindStateKey,
  spaceId: string | null
): Promise<boolean> {
  const [tool] = await db
    .select({ id: tools.id })
    .from(tools)
    .where(eq(tools.id, key.toolId))
    .limit(1);
  if (!tool) return false;
  // Only the space: an `exclude` list is the person's choice of rules, and
  // without one the tool's suggested rules apply (`readKindMapping`).
  const fresh = spaceId ? { space: spaceId } : {};
  await db
    .insert(S)
    .values({
      toolId: key.toolId,
      kind: key.kind,
      connectionId: key.connectionId,
      intake: fresh,
    })
    .onConflictDoUpdate({
      target: [S.toolId, S.kind, S.connectionId],
      set: {
        intake: spaceId
          ? drizzleSql`COALESCE(${S.intake}, '{}'::jsonb) || ${JSON.stringify({ space: spaceId })}::jsonb`
          : drizzleSql`COALESCE(${S.intake}, '{}'::jsonb) - 'space'`,
        updatedAt: new Date(),
      },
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
 * "paused" = the person paused the source since the run began: stop at this
 * page (the lease is renewed; the run lets it go).
 */
export async function renewLease(
  key: KindStateKey
): Promise<boolean | "paused"> {
  const written = await writeKindState(key, {
    leaseUntil: new Date(Date.now() + LEASE_MS).toISOString(),
  });
  if (written === null) return false;
  return written.paused ? "paused" : true;
}

/**
 * A skip reason that names a RULE (the person's `intake_rule:<key>`, the
 * tool's `skip_when:<condition>`): its samples are the evidence for that rule
 * and stay when a kind is read again. Any other reason is a cause the read
 * decided (`nothing_to_write`, `no_identity`…): a re-read decides it again.
 */
function isRuleReason(reason: string): boolean {
  return reason.startsWith("intake_rule:") || reason.startsWith("skip_when:");
}

/**
 * The run state of a kind brought in again from `since` (`connectors.rereadKind`,
 * Sources wave 9783abbc S-B): its run position moves back to `since` and
 * nothing else of the person's changes. Pure.
 *
 *  - `cursor` and `recordsSince` = `since`: the next steady run reads from it
 *    (a kind that writes its own records reads from the earlier of the two);
 *  - `pageToken` and `runStartedAt` cleared: no interrupted page resumes over
 *    the new position;
 *  - the samples of the causes a read decided are dropped (a re-read decides
 *    them again); the rules' samples stay;
 *  - `firstImportTruncated` is cleared when the re-read reaches back to the
 *    start of the window the first import did not cover.
 *
 * Phase, counts, error and lease are left as they are: the run that takes the
 * kind writes its own. The person's intake rules are not in the run state.
 * Re-reading is safe: a sync write matches by its external link (no
 * duplicate), and a write that changes nothing owes no fact (defect 4).
 */
export function rereadState(
  state: KindSyncState,
  since: string,
  now: number = Date.now()
): KindSyncState {
  const next: KindSyncState = {
    ...state,
    cursor: since,
    recordsSince: since,
    rereadFrom: since,
    pageToken: null,
    runStartedAt: null,
  };
  if (state.skipSamples) {
    const kept = Object.fromEntries(
      Object.entries(state.skipSamples).filter(([reason]) =>
        isRuleReason(reason)
      )
    );
    next.skipSamples = Object.keys(kept).length > 0 ? kept : null;
  }
  const truncated = state.firstImportTruncated;
  if (
    truncated &&
    Date.parse(since) <= now - truncated.windowDays * DAY_MS + DAY_MS
  ) {
    next.firstImportTruncated = null;
  }
  return next;
}

export type RereadKindOutcome =
  /** The position moved: `state` is what the next run reads. */
  | { ok: true; state: KindSyncState }
  /** No completed run to move back: its first import comes first. */
  | { ok: false; reason: "never_ran" }
  /** A run holds the kind (or its state moved meanwhile): nothing was written. */
  | { ok: false; reason: "busy" };

/**
 * Move ONE connection's run position for a kind back to `since`
 * ({@link rereadState}), through this store only. A compare-and-set on the
 * state read: a run that took the lease, or any write meanwhile, makes it
 * `busy` and writes nothing (a held run would overwrite the position with its
 * own checkpoint). The intake rules (`intake`) are another column: untouched.
 */
export async function rereadKindFrom(
  key: KindStateKey,
  since: string
): Promise<RereadKindOutcome> {
  const [row] = await db
    .select({ state: S.state })
    .from(S)
    .where(
      and(
        eq(S.toolId, key.toolId),
        eq(S.kind, key.kind),
        eq(S.connectionId, key.connectionId)
      )
    )
    .limit(1);
  const state = (row?.state ?? null) as KindSyncState | null;
  if (!state?.cursor) return { ok: false, reason: "never_ran" };
  const lease = state.leaseUntil ? Date.parse(state.leaseUntil) : Number.NaN;
  if (!Number.isNaN(lease) && lease > Date.now()) {
    return { ok: false, reason: "busy" };
  }
  const next = rereadState(state, since);
  const written = await db
    .update(S)
    .set({
      state: next as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(S.toolId, key.toolId),
        eq(S.kind, key.kind),
        eq(S.connectionId, key.connectionId),
        drizzleSql`${S.state} = ${JSON.stringify(state)}::jsonb`
      )
    )
    .returning({ connectionId: S.connectionId });
  return written.length > 0
    ? { ok: true, state: next }
    : { ok: false, reason: "busy" };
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
  const rows = await db
    .select({ id: secrets.id, userId: secrets.userId })
    .from(secrets)
    .where(
      and(
        eq(drizzleSql`${secrets.capabilityId}::text`, edge.capabilityId),
        runnableConnection(),
        ...(pinnedConnectionId ? [eq(secrets.id, pinnedConnectionId)] : [])
      )
    );
  const owners = [...new Set(rows.map((r) => r.userId))];
  const holding = new Set<string>();
  for (const owner of owners) {
    if (await ownerHoldsPodAccess(owner)) holding.add(owner);
  }
  return rows.filter((r) => holding.has(r.userId));
}

/**
 * A sync writes as its owner, so it runs only while that owner still holds
 * access to the pod: a person removed from it (their identity kept for what
 * they authored) stops syncing. Read through the ONE access reading
 * (`readPodUserAccess` + `hasActivePodAccess`): a removed person's owned
 * spaces do not count, a seat given after the removal does. An agent's
 * connection follows its person; an agent nobody owns keeps running, as
 * before. A failed read throws: nothing runs on a guess.
 */
export async function ownerHoldsPodAccess(owner: string): Promise<boolean> {
  const person = await personOfOwner(db, owner);
  if (!person) return true;
  return hasActivePodAccess(await readPodUserAccess(person, db));
}

/**
 * A registry row a sync may run: a live, connected pointer whose owner still
 * exists. Every connection resolver reads this ONE predicate; the runner then
 * keeps only owners who still hold access to the pod
 * ({@link ownerHoldsPodAccess}).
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
