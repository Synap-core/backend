/**
 * ALLOW RUNS IT AGAIN (plan aad5dabc S1): an unattended run a key's refusal
 * failed (`access_refused`, `run-turn-end.ts`) said "Allow it from the access
 * request waiting for you, then run it again". Once the request is allowed,
 * the pod runs again, ONCE per automation, the LATEST run its refusals failed,
 * through the existing trigger door (`automations.trigger`, as the person who
 * allowed it). A run of an earlier day stays failed: only an automation whose
 * newest run is that failed one runs again, and it runs as of now.
 *
 * Which runs: the sessions the key's refusals of these permissions were made
 * in (`access_refusals.last_session_id`, the run's own session, 0484), whose
 * playbook run ended `failed` REFUSED (`REFUSED_RUN_LEAD`, never a run that
 * failed for another reason), and the automation run that session belongs
 * to (`metadata.automationRunId`, stamped by `openRunSession`).
 *
 * What runs again: only an ACTIVE automation (one the person paused, left a
 * draft or archived since stays as they set it), whose rule has not lapsed
 * (the trigger door's own refusal for an agent), fired by a schedule or by
 * hand: those carry no event payload, so a run as of now is the same run.
 * An event-fired automation is left failed (its payload is the event's).
 *
 * Never throws: the Allow already landed; a run that cannot start is logged.
 */

import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  inArray,
  isNotNull,
  uuidFromTextSql,
} from "@synap/database";
import {
  accessRefusals,
  accessRequests,
  automationRuns,
  automations,
  focusSessions,
  playbookRuns,
  skills,
} from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { REFUSED_RUN_LEAD } from "../runs/run-access-refusals.js";

const logger = createLogger({ module: "access-request-rerun" });

/** How many refusal rows of one key are read for its blocked runs. */
const REFUSALS_READ_MAX = 200;

/** The triggers whose run carries no event payload: a re-run as of now is the same run. */
const RERUNNABLE_TRIGGERS = ["cron", "manual"] as const;

/** One failed run a refusal blocked, as the pick reads it. */
export interface BlockedRunCandidate {
  automationId: string;
  automationRunId: string;
  /** The entity the failed run was about, when it named one. */
  subjectEntityId: string | null;
  startedAt: Date;
}

/** What runs again: one per automation. */
export interface BlockedRunPick {
  automationId: string;
  subjectEntityId: string | null;
}

/**
 * THE PICK, pure: per automation, its newest blocked run, kept only when it
 * is ALSO the automation's newest run overall (`latestRunOf`): a run since
 * then (it ran again, or a later day ran) leaves the old one failed.
 */
export function pickBlockedRuns(
  candidates: readonly BlockedRunCandidate[],
  latestRunOf: ReadonlyMap<string, string>
): BlockedRunPick[] {
  const newest = new Map<string, BlockedRunCandidate>();
  for (const c of candidates) {
    const had = newest.get(c.automationId);
    if (!had || c.startedAt.getTime() > had.startedAt.getTime())
      newest.set(c.automationId, c);
  }
  return [...newest.values()]
    .filter((c) => latestRunOf.get(c.automationId) === c.automationRunId)
    .map((c) => ({
      automationId: c.automationId,
      subjectEntityId: c.subjectEntityId,
    }));
}

/** The failed runs this request's refusals blocked, and each automation's newest run. */
async function readBlockedRuns(requestId: string): Promise<BlockedRunPick[]> {
  const [request] = await db
    .select({
      apiKeyId: accessRequests.apiKeyId,
      permissions: accessRequests.permissions,
    })
    .from(accessRequests)
    .where(eq(accessRequests.id, requestId))
    .limit(1);
  if (!request || request.permissions.length === 0) return [];
  const asked = new Set(request.permissions);
  const refusals = await db
    .select({
      sessionId: accessRefusals.lastSessionId,
      permissions: accessRefusals.permissions,
    })
    .from(accessRefusals)
    .where(
      and(
        eq(accessRefusals.apiKeyId, request.apiKeyId),
        isNotNull(accessRefusals.lastSessionId)
      )
    )
    .orderBy(desc(accessRefusals.lastSeenAt))
    .limit(REFUSALS_READ_MAX);
  const sessionIds = [
    ...new Set(
      refusals
        .filter((r) => r.permissions.some((p) => asked.has(p)))
        .map((r) => r.sessionId!)
    ),
  ];
  if (sessionIds.length === 0) return [];
  const candidates = await db
    .select({
      automationId: automationRuns.automationId,
      automationRunId: automationRuns.id,
      subjectEntityId: automationRuns.subjectEntityId,
      startedAt: automationRuns.startedAt,
    })
    .from(playbookRuns)
    .innerJoin(focusSessions, eq(focusSessions.id, playbookRuns.sessionId))
    .innerJoin(
      automationRuns,
      eq(
        automationRuns.id,
        uuidFromTextSql(
          drizzleSql`${focusSessions.metadata}->>'automationRunId'`
        )
      )
    )
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(
      and(
        inArray(playbookRuns.sessionId, sessionIds),
        eq(playbookRuns.status, "failed"),
        // Failed REFUSED, never for another reason.
        drizzleSql`${playbookRuns.error} LIKE ${`${REFUSED_RUN_LEAD}%`}`,
        eq(automations.status, "active"),
        inArray(automations.triggerType, [...RERUNNABLE_TRIGGERS])
      )
    );
  if (candidates.length === 0) return [];
  const automationIds = [...new Set(candidates.map((c) => c.automationId))];
  const latest = await db
    .selectDistinctOn([automationRuns.automationId], {
      automationId: automationRuns.automationId,
      id: automationRuns.id,
    })
    .from(automationRuns)
    .where(inArray(automationRuns.automationId, automationIds))
    .orderBy(
      automationRuns.automationId,
      desc(automationRuns.startedAt),
      desc(automationRuns.id)
    );
  const picks = pickBlockedRuns(
    candidates,
    new Map(latest.map((l) => [l.automationId, l.id]))
  );
  return withoutLapsedRules(picks);
}

/**
 * The picks whose automation belongs to a rule past its review date left
 * out: the trigger door refuses an agent such a run, and Allow is not the
 * person asking for it either.
 */
async function withoutLapsedRules(
  picks: readonly BlockedRunPick[]
): Promise<BlockedRunPick[]> {
  if (picks.length === 0) return [];
  const rows = await db
    .select({ id: automations.id, metadata: automations.metadata })
    .from(automations)
    .where(
      inArray(
        automations.id,
        picks.map((p) => p.automationId)
      )
    );
  const ruleOf = new Map<string, string>();
  for (const r of rows) {
    const ruleId = (r.metadata as Record<string, unknown> | null)?.["ruleId"];
    if (typeof ruleId === "string" && ruleId.length > 0)
      ruleOf.set(r.id, ruleId);
  }
  if (ruleOf.size === 0) return [...picks];
  const [{ readRuleMetadata }, { isRuleExpired }] = await Promise.all([
    import("../rules/index.js"),
    import("../rules/expiry.js"),
  ]);
  const rules = await db
    .select({ id: skills.id, metadata: skills.metadata })
    .from(skills)
    .where(inArray(skills.id, [...new Set(ruleOf.values())]));
  const lapsed = new Set(
    rules
      .filter((r) => {
        const meta = readRuleMetadata(
          r.metadata as Record<string, unknown> | null
        );
        return !!meta && isRuleExpired(meta.expiresAt);
      })
      .map((r) => r.id)
  );
  return picks.filter((p) => !lapsed.has(ruleOf.get(p.automationId) ?? ""));
}

/** The trigger door, as the person who allowed the request calls it. */
export type TriggerAutomation = (input: {
  id: string;
  subjectEntityId?: string;
}) => Promise<{ status: string; runId: string | null }>;

/**
 * Run again, through `trigger`, the latest failed run per automation that
 * this request's refusals blocked. Resolves to what started; never throws.
 */
export async function rerunBlockedAutomations(args: {
  requestId: string;
  trigger: TriggerAutomation;
}): Promise<
  Array<{ automationId: string; runId: string | null; status: string }>
> {
  let picks: BlockedRunPick[];
  try {
    picks = await readBlockedRuns(args.requestId);
  } catch (err) {
    logger.warn(
      { err, requestId: args.requestId },
      "the runs this access request blocked could not be read; none runs again"
    );
    return [];
  }
  const started: Array<{
    automationId: string;
    runId: string | null;
    status: string;
  }> = [];
  for (const pick of picks) {
    try {
      const r = await args.trigger({
        id: pick.automationId,
        ...(pick.subjectEntityId
          ? { subjectEntityId: pick.subjectEntityId }
          : {}),
      });
      started.push({
        automationId: pick.automationId,
        runId: r.runId,
        status: r.status,
      });
    } catch (err) {
      logger.warn(
        { err, requestId: args.requestId, automationId: pick.automationId },
        "the automation this access request blocked could not run again"
      );
    }
  }
  return started;
}
