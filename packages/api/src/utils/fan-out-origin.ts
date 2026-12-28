/**
 * WHERE a fact comes from, when that changes who reacts to it
 * (`SideEffectPayload.origin`): a bulk import must not fire every rule, webhook
 * and notice once per record.
 */
import { isConnectionSyncProposal } from "@synap/database";
import type { OwedFact } from "@synap/events";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "fan-out-origin" });

type FactOrigin = NonNullable<OwedFact["origin"]>;
type LookupExecutor = Parameters<typeof isConnectionSyncProposal>[1];

/**
 * proposalId → "is it a connection-sync proposal". Approving one import graph
 * materializes up to hundreds of entities, each naming the same proposal, so the
 * in-flight PROMISE is memoized (one read per proposal, not per entity). Only
 * settled-true/false results are kept; a failed read is evicted so the next
 * write retries. Bounded; entries expire.
 */
const SYNC_PROPOSAL_TTL_MS = 5 * 60_000;
const SYNC_PROPOSAL_MAX = 500;
const syncProposalMemo = new Map<
  string,
  { at: number; value: Promise<boolean> }
>();

function lookupSyncProposal(
  proposalId: string,
  on?: LookupExecutor
): Promise<boolean> {
  const now = Date.now();
  const hit = syncProposalMemo.get(proposalId);
  if (hit && now - hit.at < SYNC_PROPOSAL_TTL_MS) return hit.value;
  if (syncProposalMemo.size >= SYNC_PROPOSAL_MAX) syncProposalMemo.clear();
  const value = isConnectionSyncProposal(proposalId, on);
  syncProposalMemo.set(proposalId, { at: now, value });
  value.catch(() => syncProposalMemo.delete(proposalId));
  return value;
}

/**
 * The fan-out origin of a fact. An explicit `opts.origin` wins. Otherwise
 * a write that names a proposal carrying `data.connectionSync` (an approved sync
 * import being materialized) is `"sync"` — this is how the approval path gets
 * origin without knowing about sync.
 *
 * A FAILED lookup is logged at error level and resolves to no origin: an
 * automation firing on the write is the pre-sync behaviour, so the failure is
 * visible in logs rather than silently re-labelled.
 */
export async function resolveFanOutOrigin(
  opts: {
    origin?: FactOrigin;
    proposalId?: string | null;
    subjectType: string;
  },
  /** The caller's open transaction: the read never waits on another connection. */
  on?: LookupExecutor
): Promise<FactOrigin | undefined> {
  if (opts.origin) return opts.origin;
  const proposalId = opts.proposalId;
  if (!proposalId) return undefined;
  const lookup = async () =>
    (await lookupSyncProposal(proposalId, on)) ? ("sync" as const) : undefined;
  try {
    return await lookup();
  } catch {
    // ONE retry: a failed read is evicted from the memo, so this is a fresh read.
    try {
      return await lookup();
    } catch (err) {
      logger.error(
        { err, proposalId, subjectType: opts.subjectType },
        "connection-sync proposal lookup failed twice — emitting without origin (automations may fire)"
      );
      return undefined;
    }
  }
}

/** Test seam: drop memoized proposal lookups. */
export function __resetSyncProposalMemo(): void {
  syncProposalMemo.clear();
}
