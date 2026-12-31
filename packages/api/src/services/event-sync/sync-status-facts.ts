/**
 * The sync-status facts stored OUTSIDE the sync state, joined onto the rows
 * `getConnectionSyncStatus` builds from it.
 */
import { db, inArray } from "@synap/database";
import { ProposalStatus, secrets } from "@synap/database/schema";
import { remedyOf } from "@synap-core/types/failures";
import type { ConnectionSyncStatusDraft } from "./connection-sync.js";
import {
  effectivePhase,
  readProposalStatuses,
  requestsNotShown,
} from "./sync-phase.js";

export {
  effectivePhase,
  readProposalStatuses,
  type ImportDecision,
} from "./sync-phase.js";

/**
 * The facts stored OUTSIDE the sync state, joined in one read each:
 *   - which broker connection a row mirrors, and whether its credential is
 *     known dead (`secrets.account_hint` / `connection_state`);
 *   - the proposals the rows name: a failure's enable request (a decided one
 *     is never offered as the fix; an APPROVED one marks the failure
 *     `resolved`) and the import a `review_ready` row waits on (its decision
 *     is the row's phase, `effectivePhase`). One read for both.
 * Every failure leaves with its ONE remedy, derived from what is left of it
 * once its request is decided (a resolved one is a retry: `temporary`).
 * A failed read throws — never a row that silently lost its identity.
 */
export async function withConnectionFacts(
  rows: ConnectionSyncStatusDraft[],
  /** Who reads them; `null`: everybody's sources, read by a pod admin. */
  viewerId: string | null
): Promise<ConnectionSyncStatusDraft[]> {
  const connectionIds = [
    ...new Set(rows.flatMap((r) => (r.connectionId ? [r.connectionId] : []))),
  ];
  const proposalIds = rows.flatMap((r) => [
    ...(r.failure?.enableProposalId ? [r.failure.enableProposalId] : []),
    ...(r.phase === "review_ready" && r.proposalId ? [r.proposalId] : []),
  ]);
  const [conns, statusOf, notShown] = await Promise.all([
    connectionIds.length === 0
      ? []
      : db
          .select({
            id: secrets.id,
            accountHint: secrets.accountHint,
            connectionState: secrets.connectionState,
          })
          .from(secrets)
          .where(inArray(secrets.id, connectionIds)),
    readProposalStatuses(proposalIds),
    requestsNotShown(
      rows.flatMap((r) => (r.proposalId ? [r.proposalId] : [])),
      viewerId
    ),
  ]);
  const conn = new Map(conns.map((c) => [String(c.id), c]));
  return rows.map((stored) => {
    // An import that waits for its own person is not shown to anybody else:
    // the kind reads as synced.
    const hidden = !!stored.proposalId && notShown.has(stored.proposalId);
    const row: ConnectionSyncStatusDraft = hidden
      ? {
          ...stored,
          proposalId: undefined,
          ...(stored.phase === "review_ready"
            ? { phase: "synced" as const }
            : {}),
        }
      : stored;
    const c = row.connectionId ? conn.get(row.connectionId) : undefined;
    const decided = effectivePhase(
      row.phase,
      row.proposalId,
      row.proposalId ? statusOf.get(row.proposalId) : undefined
    );
    const withIdentity: ConnectionSyncStatusDraft = {
      ...row,
      ...(row.connectionId
        ? {
            brokerConnectionId: c?.accountHint ?? null,
            connectionState:
              c?.connectionState === "needs_reauth" ? "needs_reauth" : null,
          }
        : {}),
      ...(decided.lastImport
        ? { phase: decided.phase ?? undefined, lastImport: decided.lastImport }
        : {}),
    };
    if (!row.failure) return withIdentity;
    const requestId = row.failure.enableProposalId;
    const status = requestId ? statusOf.get(requestId) : undefined;
    const { enableProposalId: _request, ...rest } = row.failure;
    const failure =
      !requestId || status === ProposalStatus.PENDING
        ? row.failure
        : {
            ...rest,
            ...(status === ProposalStatus.APPROVED
              ? { resolved: true as const }
              : {}),
          };
    return {
      ...withIdentity,
      failure: {
        ...failure,
        remedy: failure.resolved
          ? "temporary"
          : remedyOf(failure.errorClass, {
              hasDoor: !!failure.next || !!failure.enableProposalId,
            }),
      },
    };
  });
}
