/**
 * `statusMove` — a lifecycle move proposal (`entity.transition`) read as the
 * move ON the object: which status property, from what to what (each with the
 * kind's own label and category), on which subject.
 *
 * WHY. The stored payload is `{ entityId, role, facetId, property,
 * expectedFrom, to }` — raw option keys. A card that shows "Move · Lead Acme ·
 * Qualified → Won" needs the labels and categories the KIND declares (its
 * lifecycle), which no client can read off the row.
 *
 * SOURCE. The lifecycle comes from `resolveStatusMoveTarget` — the SAME
 * resolution the move door (`moveStatus`) governs and applies with, so the
 * card and the door can never disagree on what an option means. `from` is the
 * belief the proposal was filed against (`expectedFrom`), never the live
 * value, which on a decided row is already the `to`.
 *
 * VISIBILITY. The caller passes the subject only when the viewer may read the
 * entity under the proposal's lens; no subject ⇒ no `statusMove`.
 */

import {
  db,
  resolveStatusMoveTarget,
  findLifecycleOption,
} from "@synap/database";
import type { EffectiveLifecycle, LifecycleCategory } from "@synap/database";
import { resolveProposalAction } from "@synap-core/types/proposals";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";
import {
  movePathOf,
  planPathApproval,
  type ForwardRefusal,
} from "@synap-core/types/lifecycle";

export interface ProposalStatusOption {
  key: string;
  /** The option's authored label, else the vocabulary's. */
  label: string;
  /** Absent when the key is not an option of the lifecycle (a stale belief). */
  category?: LifecycleCategory;
}

export interface ProposalStatusMove {
  /** The lifecycle property's slug. */
  property: string;
  /**
   * The status the proposal believed it moved FROM. `null` = no status yet (an
   * initial status). Absent = unknown (a row filed before `expectedFrom`).
   */
  from?: ProposalStatusOption | null;
  to: ProposalStatusOption;
  /**
   * Every step, in order, the last one `to`: present only for a move of
   * several steps (two moves an AI asked one after the other, merged at
   * filing, `merge-pending-move.ts`).
   */
  path?: ProposalStatusOption[];
  /**
   * A PENDING request whose subject moved after it was filed (its status is
   * no longer `from`): where it stands now, and whether approving still
   * applies from there (`planPathApproval`, the decision the approval itself
   * takes). `remaining`: the steps approving would still take, in order.
   */
  movedSince?: {
    now: ProposalStatusOption | null;
    applies: boolean;
    refusal?: ForwardRefusal;
    remaining?: string[];
  };
  /** The role slug for a facet move, else the entity's kind (profile slug). */
  subjectKind: string | null;
  subjectName: string | null;
}

export interface StatusMoveCandidate {
  proposalType: string;
  /** The stored envelope (`proposals.data`) — `resolveProposalAction` reads it. */
  envelope: unknown;
  /** The move payload (`request.data`). */
  payload: Record<string, unknown> | undefined;
  /** The entity the row targets (`request.targetId`) when the payload has none. */
  targetId: string;
  workspaceId: string | null;
  /** The subject as the viewer may read it under this row's lens; absent ⇒ skip. */
  subject?: { name: string | null };
  /** Still to decide: only then is where the subject stands NOW compared. */
  pending?: boolean;
}

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;

function optionOf(
  lifecycle: EffectiveLifecycle,
  key: string
): ProposalStatusOption {
  const option = findLifecycleOption(lifecycle, key);
  return {
    key,
    label: str(option?.label) ?? resolveStatusLabel(key),
    ...(option ? { category: option.category } : {}),
  };
}

/** Is this row a lifecycle move? The one verb reading (`resolveProposalAction`). */
export function isStatusMoveRow(
  proposalType: string,
  envelope: unknown
): boolean {
  return (
    resolveProposalAction({
      proposalType,
      data: envelope as Record<string, unknown> | undefined,
    }) === "move"
  );
}

/** One lifecycle resolution per distinct target on the page. */
export async function resolveStatusMoves(
  candidates: StatusMoveCandidate[]
): Promise<Array<ProposalStatusMove | undefined>> {
  const plans = candidates.map((c) => {
    if (!c.subject || !isStatusMoveRow(c.proposalType, c.envelope)) return null;
    const entityId = str(c.payload?.entityId) ?? str(c.targetId);
    const to = str(c.payload?.to);
    if (!entityId || !to) return null;
    const role = str(c.payload?.role);
    const facetId = str(c.payload?.facetId);
    return {
      key: [entityId, role ?? "", facetId ?? "", c.workspaceId ?? ""].join("|"),
      target: { entityId, role, facetId, workspaceId: c.workspaceId },
      to,
      hasFrom: !!c.payload && "expectedFrom" in c.payload,
      from: str(c.payload?.expectedFrom),
      path: movePathOf({ to, path: c.payload?.path }),
      pending: c.pending === true,
      subjectName: c.subject.name,
    };
  });

  const resolved = new Map<
    string,
    Awaited<ReturnType<typeof resolveStatusMoveTarget>>
  >();
  await Promise.all(
    [
      ...new Map(
        plans.flatMap((p) => (p ? [[p.key, p.target]] : []))
      ).entries(),
    ].map(async ([key, target]) => {
      resolved.set(key, await resolveStatusMoveTarget(db, target));
    })
  );

  return plans.map((plan) => {
    if (!plan) return undefined;
    const hit = resolved.get(plan.key);
    if (!hit?.ok) return undefined;
    const { lifecycle, role, entityType, current } = hit.target;
    return {
      property: lifecycle.propertySlug,
      ...(plan.hasFrom
        ? { from: plan.from ? optionOf(lifecycle, plan.from) : null }
        : {}),
      to: optionOf(lifecycle, plan.to),
      ...(plan.path.length > 1
        ? { path: plan.path.map((key) => optionOf(lifecycle, key)) }
        : {}),
      ...(plan.pending && plan.hasFrom && current !== plan.from
        ? { movedSince: movedSinceOf(lifecycle, plan, current) }
        : {}),
      subjectKind: role ?? entityType ?? null,
      subjectName: plan.subjectName,
    };
  });
}

/** Where a pending move's subject stands now, read as its approval would. */
function movedSinceOf(
  lifecycle: EffectiveLifecycle,
  plan: { from: string | null; path: string[] },
  current: string | null
): NonNullable<ProposalStatusMove["movedSince"]> {
  const now = current === null ? null : optionOf(lifecycle, current);
  const decided = planPathApproval(lifecycle, {
    filedFrom: plan.from,
    current,
    path: plan.path,
  });
  return decided.ok
    ? { now, applies: true, remaining: decided.steps }
    : { now, applies: false, refusal: decided.reason };
}
