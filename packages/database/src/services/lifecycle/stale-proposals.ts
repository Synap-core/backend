/**
 * A PERSON's move leaves pending agent proposals on that thing stale (work
 * model L2; review backend F16). An agent's `entity/transition` proposal
 * carries the status it believed (`expectedFrom`); once a person moves the
 * thing elsewhere, approving it could only fail the replay's compare-and-set.
 * Left pending, it still counts toward a worker's `maxPendingApprovals` and can
 * trip its approvals backlog for a thing a person already decided.
 *
 * So the human move EXPIRES them (`ProposalStatus.EXPIRED`: never decided, its
 * moment passed — not scored), ended `lifecycle_move` on the one stamp. Same
 * lifecycle only (the kind's, or the same facet's); a proposal that expects
 * the status the person just chose stays answerable.
 *
 * FORWARD MOVES (founder, 4 Dec 2026): given the lifecycle, a proposal whose
 * move still applies from the status the person chose (it moved FORWARD along
 * the declared path and the target is still ahead, `planPathApproval`) is not
 * stale either: its approval applies from there (`entity/transition`).
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  movePathOf,
  planPathApproval,
  type LifecycleOption,
} from "@synap-core/types/lifecycle";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../../schema/index.js";
import type { StatusTransition } from "./apply-status-move.js";
import { proposals, ProposalStatus } from "../../schema/proposals.js";
import {
  transitionProposal,
  type ProposalStatusWriter,
} from "../../utils/proposal-transition.js";

type Db = PostgresJsDatabase<typeof schema>;

/** Expire the agent transition proposals a person's move made stale; their ids. */
export async function expireProposalsStaleAfterMove(
  db: Db,
  transition: Pick<
    StatusTransition,
    "transitionId" | "entityId" | "facetId" | "to" | "actorKind"
  >,
  /** The moved lifecycle: a request that still applies forward is spared. */
  lifecycle?: { readonly options: readonly LifecycleOption[] } | null
): Promise<string[]> {
  if (transition.actorKind !== "human") return [];
  const stale = and(
    eq(proposals.targetType, "entity"),
    eq(proposals.proposalType, "transition"),
    eq(proposals.targetId, transition.entityId),
    isNotNull(proposals.agentUserId),
    sql`COALESCE(${proposals.data}->'data'->>'facetId', ${proposals.data}->>'facetId', '')
         = COALESCE(${transition.facetId}::text, '')`,
    sql`COALESCE(${proposals.data}->'data'->>'expectedFrom', ${proposals.data}->>'expectedFrom')
         IS DISTINCT FROM ${transition.to}`
  )!;
  let where = stale;
  if (lifecycle) {
    // The candidates, then the ones whose move no longer applies from here.
    const candidates = await db
      .select({
        id: proposals.id,
        // Only the keys `stillAppliesFrom` reads (read-patterns
        // `proposal-data-whole`): the envelope's `data`, else the flat payload.
        data: sql<unknown>`(select jsonb_build_object('data', jsonb_build_object(
          'to', m -> 'to', 'expectedFrom', m -> 'expectedFrom', 'path', m -> 'path'))
          from (select case when jsonb_typeof(${proposals.data} -> 'data') = 'object'
            then ${proposals.data} -> 'data' else ${proposals.data} end as m) as move)`,
      })
      .from(proposals)
      .where(and(stale, eq(proposals.status, ProposalStatus.PENDING)));
    const expire = candidates
      .filter((c) => !stillAppliesFrom(lifecycle, c.data, transition.to))
      .map((c) => c.id);
    if (expire.length === 0) return [];
    where = and(stale, inArray(proposals.id, expire))!;
  }
  // Through the status door (`transitionProposal`): pending → expired is in
  // the transition table, and the door adds that guard to this predicate.
  const rows = await transitionProposal(db as unknown as ProposalStatusWriter, {
    to: ProposalStatus.EXPIRED,
    from: [ProposalStatus.PENDING],
    ended: { reason: "lifecycle_move" },
    set: { updatedAt: sql`now()` },
    where,
  }).returning({ id: proposals.id });
  return rows.map((r) => r.id);
}

/** Would approving this stored move still apply with the thing at `now`? */
function stillAppliesFrom(
  lifecycle: { readonly options: readonly LifecycleOption[] },
  data: unknown,
  now: string | null
): boolean {
  if (!data || typeof data !== "object") return false;
  const raw = data as Record<string, unknown>;
  const move = (
    raw.data && typeof raw.data === "object" ? raw.data : raw
  ) as Record<string, unknown>;
  if (typeof move.to !== "string") return false;
  return planPathApproval(lifecycle, {
    filedFrom: typeof move.expectedFrom === "string" ? move.expectedFrom : null,
    current: now,
    path: movePathOf({ to: move.to, path: move.path }),
  }).ok;
}
