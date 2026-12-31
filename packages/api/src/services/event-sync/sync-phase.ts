/**
 * A sync kind's phase as the person should read it: a phase that points at a
 * decision is read from that decision. A leaf (no sync registry), shared by
 * the status read (`sync-status-facts.ts`) and a source's feed
 * (`source-feed.ts`), so the two can never disagree.
 */
import {
  and,
  db,
  inArray,
  not,
  personalRequestSql,
  personalRequestVisibleWhere,
} from "@synap/database";
import { ProposalStatus, proposals } from "@synap/database/schema";
import type { SyncPhase } from "./sync-kind-registry.js";
import type { KindSyncState } from "./sync-state-store.js";

/** How long a run holds its kind before another may take it (a crashed run's lease expires). */
export const SYNC_LEASE_MS = 15 * 60_000;

/** What the person decided on a connection's last import (`lastImport.decision`). */
export type ImportDecision = "approved" | "declined";

/**
 * A phase that POINTS AT a decision is read from that decision (Sources wave
 * 9783abbc, defect 2): `review_ready` names the import proposal it waits on,
 * and the proposal row is the source of truth. Approved (or auto-approved) or
 * declined, the kind is `synced` and says what was decided; still pending, or
 * any other state of the proposal, the stored phase stands. The run state is
 * never rewritten for it: a stale `review_ready` heals at read time.
 */
export function effectivePhase(
  phase: SyncPhase | null | undefined,
  proposalId: string | null | undefined,
  proposalStatus: string | undefined
): {
  phase: SyncPhase | null;
  lastImport?: { proposalId: string; decision: ImportDecision };
} {
  if (phase !== "review_ready" || !proposalId) return { phase: phase ?? null };
  if (
    proposalStatus === ProposalStatus.APPROVED ||
    proposalStatus === ProposalStatus.AUTO_APPROVED
  ) {
    return {
      phase: "synced",
      lastImport: { proposalId, decision: "approved" },
    };
  }
  if (proposalStatus === ProposalStatus.REJECTED) {
    return {
      phase: "synced",
      lastImport: { proposalId, decision: "declined" },
    };
  }
  return { phase };
}

/** The statuses of proposals by id, in ONE read; an empty list asks nothing. */
export async function readProposalStatuses(
  ids: readonly string[]
): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: proposals.id, status: proposals.status })
    .from(proposals)
    .where(inArray(proposals.id, unique));
  return new Map(rows.map((r) => [String(r.id), String(r.status)]));
}

/**
 * Of the requests `ids`, those `viewerId` may not know of: a personal one that
 * is not theirs (a connection's import is its person's alone). `null`: a read
 * of everybody's sources, where no personal request is shown.
 */
export async function requestsNotShown(
  ids: readonly string[],
  viewerId: string | null
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        inArray(proposals.id, [...new Set(ids)]),
        viewerId === null
          ? personalRequestSql()
          : not(personalRequestVisibleWhere(viewerId))
      )
    );
  return new Set(rows.map((r) => String(r.id)));
}

/** What a status read says of a run the pod stopped before it finished. */
export const INTERRUPTED_RUN_ERROR =
  "The last sync stopped before it finished (the pod restarted). It runs again on the next sync.";

/**
 * A kind shown `fetching` or `mapping` while NO run holds it: its run was
 * stopped mid-way (a deploy or a crash killed the process) and nothing will
 * ever move that phase, since only a run writes it. Held = a lease that has
 * not expired, or an enqueue mark younger than a lease (the job is queued,
 * not lost). Pure: `now` in ms.
 */
export function interruptedRun(
  state: KindSyncState,
  now: number = Date.now()
): boolean {
  if (state.phase !== "fetching" && state.phase !== "mapping") return false;
  const lease = state.leaseUntil ? Date.parse(state.leaseUntil) : Number.NaN;
  if (!Number.isNaN(lease) && lease > now) return false;
  const queued = state.queuedAt ? Date.parse(state.queuedAt) : Number.NaN;
  if (!Number.isNaN(queued) && queued + SYNC_LEASE_MS > now) return false;
  return true;
}

/**
 * The run state as a status read shows it: a stopped run reads as a failed
 * one with a temporary remedy (the next sync runs it again), never as
 * `fetching` forever. The stored state is not rewritten: the next run that
 * takes the kind's lease writes its own phase.
 */
export function readableRunState(
  state: KindSyncState,
  now: number = Date.now()
): KindSyncState {
  if (!interruptedRun(state, now)) return state;
  return {
    ...state,
    phase: "failed",
    error: INTERRUPTED_RUN_ERROR,
    failure: { errorClass: "transient", remedy: "temporary" },
  };
}
