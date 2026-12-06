/**
 * The CLEANUP ACTION REGISTRY (cleanup pack v3): one handler per action, the
 * one place an item is measured, applied and undone.
 *
 *   inspect  re-measures the subject from the database: what the item would
 *            say if it were filed now (name, evidence, snapshot, params), or
 *            why it cannot be filed. The filing door (`pod_hygiene.propose_pack`)
 *            runs it on every candidate; the executor runs it AGAIN at
 *            approval and refuses an item whose snapshot moved ("changed
 *            since it was proposed").
 *   apply    does the act through the pod's own door for it, as the pack's
 *            owner. Its `materialized` is stored on the pack
 *            (`data.materialized.byItem[ref]`) for the undo.
 *   revert   (optional) undoes ONE applied item from that stored state
 *            (`proposals.revertItem`). No `revert`: the item cannot be undone,
 *            and `CLEANUP_ACTION_REVERSIBLE[action]` stays false.
 *
 * A v3 action with no registered handler is REFUSED at apply, never a silent
 * no-op. The four v2 actions keep their own apply in the executor's switch
 * (`executors/pod-hygiene.ts`); a handler registered for one of them takes
 * its place for v3 items.
 *
 * Handlers register at module load from `./index.ts` (import the handler
 * module there), so every process that applies a pack has them.
 */

import type {
  CleanupActionParams,
  CleanupPackAction,
  CleanupPackItemOf,
  CleanupPackItemV3,
} from "@synap-core/types/pod-hygiene";

/** What `inspect` is asked about: one subject, as the person it is for. */
export interface CleanupInspectInput<
  A extends CleanupPackAction = CleanupPackAction,
> {
  /** The human the pack is for; every read is as them. */
  ownerUserId: string;
  subjectId: string;
  /** The ref's qualifier (`cleanupItemQualifier`), or null when the action has none. */
  qualifier: string | null;
  params: CleanupActionParams[A];
}

/** `inspect`'s answer: the item's measured parts, or why it is not packable. */
export type CleanupInspection<A extends CleanupPackAction = CleanupPackAction> =
  | {
      ok: true;
      subjectName: string;
      evidence: CleanupPackItemV3["evidence"];
      /** Compared field by field at apply: any difference refuses the item. */
      snapshot: CleanupPackItemV3["snapshot"];
      /** The params as measured (names refreshed, ids checked). */
      params: CleanupActionParams[A];
      /** Default `low`. */
      risk?: CleanupPackItemV3["risk"];
    }
  | { ok: false; reason: string };

/**
 * Who acts. At apply `approverUserId` is the person who approved the pack;
 * at revert it is the person undoing the item. Every owner-scoped door runs
 * as `ownerUserId`.
 */
export interface CleanupActionContext {
  approverUserId: string;
  ownerUserId: string;
  packId: string;
}

export interface CleanupApplyResult {
  /** JSON-safe state the item's `revert` reads back. */
  materialized?: unknown;
}

export interface CleanupActionHandler<
  A extends CleanupPackAction = CleanupPackAction,
> {
  action: A;
  /**
   * Only a PERSON's approval may apply this action (lane C sets it for
   * `widen_auto_approve`: a rule that lets an agent act without asking is
   * never granted by an automatic approval). The executor refuses such an
   * item on an auto-approved pack, or one approved by an agent principal.
   */
  humanApprovalOnly?: boolean;
  inspect(input: CleanupInspectInput<A>): Promise<CleanupInspection<A>>;
  /**
   * Throw to refuse THIS item (its message is the reason the reviewer reads).
   *
   * MUST BE IDEMPOTENT. The outcome and `materialized` are written AFTER the
   * act returns: a crash between the side effect and that write leaves the
   * item un-recorded, and a re-approval runs `apply` again. The second run
   * must find its own work done and succeed without a second effect; its
   * `materialized` is then all the undo will see (the first run's is lost —
   * an accepted, named limit).
   */
  apply(
    item: CleanupPackItemOf<A>,
    ctx: CleanupActionContext
  ): Promise<CleanupApplyResult | void>;
  /** Throw to refuse the undo; the item then stays applied. */
  revert?(
    item: CleanupPackItemOf<A>,
    materialized: unknown,
    ctx: CleanupActionContext
  ): Promise<void>;
}

const handlers = new Map<CleanupPackAction, CleanupActionHandler>();

/**
 * Register THE handler for an action. A second, different handler for the
 * same action throws: two modules would otherwise race to decide what an
 * approval does.
 */
export function registerCleanupAction<A extends CleanupPackAction>(
  handler: CleanupActionHandler<A>
): void {
  const existing = handlers.get(handler.action);
  if (existing && existing !== (handler as unknown as CleanupActionHandler)) {
    throw new Error(
      `A cleanup handler for "${handler.action}" is already registered.`
    );
  }
  handlers.set(handler.action, handler as unknown as CleanupActionHandler);
}

/** The handler for an action, or undefined when none is registered. */
export function getCleanupAction(
  action: string
): CleanupActionHandler | undefined {
  return handlers.get(action as CleanupPackAction);
}

/** TEST ONLY: take a handler out again. */
export function unregisterCleanupAction(action: CleanupPackAction): void {
  handlers.delete(action);
}

/**
 * PURE: did anything `inspect` measures move since the item was filed?
 * Timestamps compare as instants (a re-serialised ISO string is the same
 * moment).
 */
export function snapshotDrifted(
  filed: CleanupPackItemV3["snapshot"],
  now: CleanupPackItemV3["snapshot"]
): boolean {
  return (
    Date.parse(filed.updatedAt) !== Date.parse(now.updatedAt) ||
    (filed.revisionCount ?? null) !== (now.revisionCount ?? null) ||
    (filed.fingerprint ?? null) !== (now.fingerprint ?? null)
  );
}

/** The refusal a drifted item carries, word for word on every surface. */
export const CHANGED_SINCE_PROPOSED = "Changed since it was proposed";

/** The refusal of a `humanApprovalOnly` item no person approved. */
export const NEEDS_A_PERSON = "Only a person's approval can apply this";
