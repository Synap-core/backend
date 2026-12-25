/**
 * The `run_flow` effect (R3, an explicit-target effect): an automation's
 * steps run about the target, through THE run-creation door
 * (`fireAutomationRun`, `@synap/jobs`), the one the trigger matcher fires
 * through: the same run row, the same exactly-once claim, the daily cap, the
 * caused-runs guard (P5), the one starter and the executor's governance.
 *
 * An ACT (`kind: "act"`): it starts a run and moves no status itself; the
 * run's own writes are its next link in the chain. Exactly once per rule,
 * move and target: the claim key names the three, so a retried move finds
 * the claim held and starts nothing (`unchanged`).
 *
 * The run is the move's next link (`nextRunCause` from the move's own
 * cause), as if the matcher had fired on the move: the chain cap, the
 * self-cycle list (an automation its chain already ran is refused here, as
 * the matcher skips it) and P5 bound a reaction's run like any other. It runs in
 * the automation's own space, else the target's; an automation that is not
 * active, one whose rule's review date has passed (as the matcher), or
 * one in another space than its target, is refused.
 *
 * Registered at boot by apps/api (`registerReactionEffect`).
 */
import { automations, db, eq } from "@synap/database";
import { getBoss } from "@synap/events";
import {
  fireAutomationRun,
  type AutomationFireOutcome,
} from "@synap/jobs/utils/automation-fire.js";
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import {
  loadExpiredRuleIds,
  ruleIdOfAutomation,
} from "@synap/jobs/workers/automation-trigger-matcher.js";
import {
  isReactionFact,
  type PlannedWrite,
} from "@synap/jobs/utils/reactions.js";
import { readEffectTarget } from "./effect-targets.js";

/** The exactly-once key of one rule's run for one move on one target. */
export function reactionRunClaimKey(
  reactionId: string,
  transitionId: string,
  target: Pick<PlannedWrite["target"], "subjectType" | "subjectId">
): string {
  return `reaction:${reactionId}:${transitionId}:${target.subjectType}:${target.subjectId}`;
}

async function readAutomation(id: string) {
  const [row] = await db
    .select({
      id: automations.id,
      name: automations.name,
      status: automations.status,
      workspaceId: automations.workspaceId,
      triggerConfig: automations.triggerConfig,
      metadata: automations.metadata,
    })
    .from(automations)
    .where(eq(automations.id, id))
    .limit(1);
  return row ?? null;
}

const SKIP_WORDS: Record<
  Exclude<AutomationFireOutcome, { status: "started" }>["reason"],
  string
> = {
  durable_event_already_ran: "this move already started its run",
  claim_held: "this move already started its run",
  daily_cap: "its daily cap is reached",
  caused_run_rate: "it ran too often on this thing in the last minutes",
};

export const runFlowEffect: TargetedEffect<"run_flow"> = {
  key: "run_flow",
  async planFor(target, { automationId }) {
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    const automation = await readAutomation(automationId);
    if (!automation) return null;
    const it = facts.name ? `“${facts.name}”` : "it";
    return {
      kind: "act",
      target,
      to: `run_flow:${automationId}`,
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: { automationId, workspaceId: facts.workspaceId },
      say: {
        name: facts.name ?? "",
        applied: `Ran “${automation.name}” on ${it}.`,
      },
    };
  },
  async apply(write, ctx) {
    const automationId = String(write.detail.automationId);
    const automation = await readAutomation(automationId);
    if (!automation || automation.status !== "active") {
      return {
        status: "refused",
        detail: `automation ${automationId} is ${automation?.status ?? "gone"}`,
      };
    }
    // Rule expiry reaches every autonomous firing door (tripwire
    // `rule-expiry-stops-firing`): an automation compiled from a rule whose
    // review date has passed does not run.
    const ruleId = ruleIdOfAutomation(automation.metadata);
    if (
      ruleId &&
      (await loadExpiredRuleIds([automation.metadata])).has(ruleId)
    ) {
      return {
        status: "refused",
        detail: `automation ${automationId} belongs to rule ${ruleId}, whose review date has passed`,
      };
    }
    const targetSpace = (write.detail.workspaceId as string | null) ?? null;
    if (
      automation.workspaceId &&
      targetSpace &&
      automation.workspaceId !== targetSpace
    ) {
      return {
        status: "refused",
        detail: `automation ${automationId} lives in another space than its target`,
      };
    }
    const runWorkspaceId =
      automation.workspaceId ?? targetSpace ?? ctx.transition.workspaceId;
    if (!runWorkspaceId) {
      return {
        status: "refused",
        detail:
          "no space to run in: the automation and its target are pod-wide",
      };
    }
    const t = ctx.transition;
    const cause = t.cause ?? null;
    // The self-cycle list, as the matcher's dispatcher reads it
    // (`decideDispatch`): an automation the chain already ran never runs
    // again in it, whichever engine would start it.
    if ((cause?.seenAutomationIds ?? []).includes(automationId)) {
      return {
        status: "refused",
        detail: `automation ${automationId} already ran in chain ${cause?.chainId ?? "-"}`,
      };
    }
    const out = await fireAutomationRun({
      boss: getBoss(),
      automationId,
      runWorkspaceId,
      triggerPayload: {
        type: "reaction",
        reactionId: ctx.reaction.id,
        transitionId: t.transitionId,
        subjectType: write.target.subjectType,
        subjectId: write.target.subjectId,
        // A move's statuses, or the durable fact's type (R4): a fact has no
        // `from` or `to`.
        ...(isReactionFact(t)
          ? { fact: t.type, from: null, to: null }
          : { from: t.from, to: t.to }),
        userId: t.userId,
        timestamp: new Date().toISOString(),
      },
      runSubjectEntityId:
        write.target.subjectType === "entity"
          ? write.target.subjectId
          : undefined,
      triggerConfig: automation.triggerConfig,
      claimKey: reactionRunClaimKey(
        ctx.reaction.id,
        t.transitionId,
        write.target
      ),
      cause,
      // As the matcher: an automation's chain runs as its owner, anything
      // else as the move's actor.
      triggeredBy: cause?.by === "automation" ? "system" : t.userId,
      producerAgentUserId: t.agentUserId ?? null,
      logContext: { reactionId: ctx.reaction.id, transitionId: t.transitionId },
    });
    if (out.status === "started") {
      return { status: "applied", transitionIds: [] };
    }
    if (
      out.reason === "claim_held" ||
      out.reason === "durable_event_already_ran"
    ) {
      return { status: "unchanged" };
    }
    return { status: "refused", detail: SKIP_WORDS[out.reason] };
  },
};

export const runFlowReactionEffect = targetedReactionEffect(runFlowEffect);
