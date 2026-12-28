/**
 * THE ONE STARTER of an automation run (reactions plan R2): every
 * `automation-execute` job is sent from here, whoever opened the run (the
 * trigger matcher, a cron tick, a person's "run now", a released worker hold,
 * a `delay` step resuming). Tripwire `one-automation-starter`
 * (`@synap-core/types/automations`) holds that.
 *
 * The run's chain travels as THE cause record (`TransitionCause`,
 * `by: "automation"`, its own run as `transitionId`), never under the older
 * `automationContext` names. What rides along with the run and is not part of
 * the chain (the triggering event, the run's session, the agent that asked)
 * travels beside it as `runContext`.
 *
 * The executor still reads a job queued before R2 (`runChainContextOf`): the
 * older form is accepted for one release, then deleted (follow-up in the R2
 * pull request).
 */
import {
  automationChainOfCause,
  type AutomationChainHop,
  type TransitionCause,
} from "@synap-core/types/lifecycle";
import { MAX_AUTOMATION_NESTING } from "@synap-core/types/automations";
import type {
  ExecutionPayload,
  RunChainContext,
  RunRideAlong,
} from "../workers/automation-executor-types.js";
import type { JobDb } from "./send-in-transaction.js";

/** The queue an automation run executes on. Sent to only by {@link startAutomationRun}. */
export const AUTOMATION_EXECUTE_QUEUE = "automation-execute";

/**
 * The cause of a run that roots its own chain: a person's "run now", a cron
 * tick, a released hold. Depth 0, as these runs always started.
 */
export function rootRunCause(
  runId: string,
  automationId: string
): TransitionCause {
  return {
    by: "automation",
    automationId,
    transitionId: runId,
    chainId: runId,
    depth: 0,
    seenAutomationIds: [automationId],
  };
}

/**
 * The cause of a run an event fired: one link deeper than the event's own
 * cause (a reaction's move, another automation's write, or nothing: link 1),
 * with this automation added to the self-cycle list.
 *
 * The chain id is the RUN that roots the chain (`rootRunId`): the
 * correlation id the run's steps stamp (`steps/output.ts`,
 * `lifecycle-move.ts`, `materialize-entity.ts`) and the run the agent-wake
 * clock reads (`agent-wake.ts` `chainStartedAt`) are run ids. So only
 * another automation's run hands its chain id on; a run fired by any other
 * cause (a reaction's move names a transition) roots its own correlation
 * as its own run, and keeps the cause's depth and self-cycle list, which
 * are what bound the chain.
 */
export function nextRunCause(
  parent: TransitionCause | null,
  runId: string,
  automationId: string,
  /** The event that fired it came from an unverified source (see below). */
  fromUnverifiedSource = false
): TransitionCause {
  return {
    by: "automation",
    automationId,
    transitionId: runId,
    chainId: parent?.by === "automation" ? parent.chainId : runId,
    depth: (parent?.depth ?? 0) + 1,
    seenAutomationIds: [...(parent?.seenAutomationIds ?? []), automationId],
    // Once unverified, unverified down the whole chain: a hop that is not an
    // observation (a message, a record, a move) hands the mark on, so a later
    // automation's own `record_observation` records `asserted` too.
    ...(parent?.unverified || fromUnverifiedSource
      ? { unverified: true as const }
      : {}),
  };
}

/** The job a run is started with: the chain as a cause, and what rides along. */
export interface AutomationStart {
  runId: string;
  automationId: string;
  /**
   * The run's space. `null` is what a pod-wide automation's cron tick or
   * "run now" has sent since before R2 (the matcher refuses one instead,
   * `fireAutomation`); the executor cannot scope it. Kept as it was here:
   * the fix is the executor's (`ExecutionPayload.workspaceId`).
   */
  workspaceId: string | null;
  /** This run's own link in its chain (`rootRunCause` / `nextRunCause`). */
  cause: TransitionCause;
  runContext?: RunRideAlong;
  /** A `delay` step resuming: the nodes already run. */
  completedNodeIds?: string[];
  /** The causal-chain producer (see `ExecutionPayload`). */
  producerAgentUserId?: string | null;
}

/** The part of a pg-boss client the starter needs (each caller passes its own). */
export interface AutomationStartSender {
  send(
    queue: string,
    data: object,
    options?: { startAfter?: Date | number | string; db?: JobDb }
  ): Promise<unknown>;
}

/**
 * Send one run to the executor. The cause must be the run's own link: by
 * automation, naming this run and this automation, or the chain would be
 * attributed to another run. A mismatch is a programming error and throws
 * before anything is sent.
 *
 * With `db` (`sendIn(tx)`) the job commits with the caller's rows; one that
 * wrote no job (no such queue) throws, so those rows are not kept without it.
 */
export async function startAutomationRun(
  boss: AutomationStartSender,
  start: AutomationStart,
  options?: { startAfter?: Date; db?: JobDb }
): Promise<void> {
  const { cause } = start;
  if (
    cause.by !== "automation" ||
    cause.automationId !== start.automationId ||
    cause.transitionId !== start.runId
  ) {
    throw new Error(
      `startAutomationRun: the cause must be run ${start.runId}'s own link (by automation ${start.automationId}), got by ${cause.by ?? "unset (a reaction)"} ${cause.automationId ?? cause.reactionId ?? "?"} / ${cause.transitionId}`
    );
  }
  const chain = automationChainOfCause(cause)!;
  const rideAlong =
    start.runContext && Object.keys(start.runContext).length > 0
      ? start.runContext
      : undefined;
  const payload: ExecutionPayload = {
    runId: start.runId,
    automationId: start.automationId,
    workspaceId: start.workspaceId as string,
    cause,
    ...(rideAlong ? { runContext: rideAlong } : {}),
    // ROLLBACK, one release: the same chain and ride-alongs under the older
    // name, so an executor from before R2 (which reads
    // `automationContext.requestedByAgentUserId` unguarded) still runs a job
    // this one queued. Never read here (`runChainContextOf` takes `cause`
    // first). Deleted with the rest of the older form (removal trigger in
    // the R2 pull request).
    automationContext: { ...chain, ...(rideAlong ?? {}) },
    ...(start.completedNodeIds
      ? { completedNodeIds: start.completedNodeIds }
      : {}),
    ...(start.producerAgentUserId !== undefined
      ? { producerAgentUserId: start.producerAgentUserId }
      : {}),
  };
  // One send; the options argument only when given, so a job with no
  // schedule is sent exactly as before (two arguments).
  const job: [
    data: ExecutionPayload,
    options?: { startAfter?: Date; db?: JobDb },
  ] = options ? [payload, options] : [payload];
  const sent = await boss.send(AUTOMATION_EXECUTE_QUEUE, ...job);
  if (options?.db && sent === null) {
    throw new Error(`run ${start.runId}: no job was written for it`);
  }
}

/**
 * What rides along with a run, kept from its chain context: never its
 * principal (`actorAgentUserId`, `authorAgentUserId`), which the executor
 * resolves itself on every delivery.
 */
export function rideAlongOf(ctx: RunRideAlong): RunRideAlong {
  return {
    ...(ctx.triggerEventId ? { triggerEventId: ctx.triggerEventId } : {}),
    ...(ctx.focusSessionId ? { focusSessionId: ctx.focusSessionId } : {}),
    ...(ctx.focusSessionOwned !== undefined
      ? { focusSessionOwned: ctx.focusSessionOwned }
      : {}),
    ...(ctx.requestedByAgentUserId
      ? { requestedByAgentUserId: ctx.requestedByAgentUserId }
      : {}),
  };
}

/**
 * The run's chain as the executor reads it: from its cause (every job the
 * starter sends), else from the older `automationContext` (a job queued
 * before R2, accepted for one release), else the run roots its own chain.
 */
export function runChainContextOf(payload: ExecutionPayload): RunChainContext {
  const chain = payload.cause ? automationChainOfCause(payload.cause) : null;
  if (chain) return { ...chain, ...rideAlongOf(payload.runContext ?? {}) };
  if (payload.automationContext) return payload.automationContext;
  return automationChainOfCause(
    rootRunCause(payload.runId, payload.automationId)
  )!;
}

/**
 * A `sub_automation` step's child run, nested inside its parent's run
 * (decision f1834397). The child is one link deeper in the SAME chain, with
 * its parent added to the self-cycle list, so its own writes count toward
 * THE chain cap (`MAX_AUTOMATION_CHAIN_DEPTH`) like any run's. Refused when
 * the parent already stands {@link MAX_AUTOMATION_NESTING} deep (the depth
 * read is the chain's: a run deep in an event chain nests fewer levels, as
 * it always did), or when the child already ran in this chain. Pure.
 */
export function nestedRunChain(
  parent: RunChainContext,
  child: { runId: string; automationId: string }
): { ok: true; chain: AutomationChainHop } | { ok: false; reason: string } {
  const depth = parent.chainDepth ?? 0;
  if (depth >= MAX_AUTOMATION_NESTING) {
    return {
      ok: false,
      reason: `Maximum automation nesting (${MAX_AUTOMATION_NESTING}) exceeded`,
    };
  }
  if (parent.chainAutomationIds?.includes(child.automationId)) {
    return {
      ok: false,
      reason: `Circular automation reference detected: ${child.automationId}`,
    };
  }
  return {
    ok: true,
    chain: {
      automationRunId: child.runId,
      automationId: child.automationId,
      chainDepth: depth + 1,
      rootRunId: parent.rootRunId,
      // The self-cycle list as `nextRunCause` keeps it: every automation in
      // the chain, the child itself included (so a grandchild naming it is
      // refused), each once.
      chainAutomationIds: [
        ...new Set([
          ...(parent.chainAutomationIds ?? []),
          parent.automationId,
          child.automationId,
        ]),
      ],
      ...(parent.unverified ? { unverified: true as const } : {}),
    },
  };
}
