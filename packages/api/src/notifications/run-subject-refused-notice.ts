/**
 * "It was not started for this record": the words of the built-in rule
 * `builtin:run-without-its-subject-told`.
 *
 * Read again from the run (never from the fact): it must still stand as
 * skipped for that reason. The run's own message never names the record,
 * because everybody of the space reads the run. This goes to one person, so
 * the title names it, when that person reads it.
 */
import { and, automationRuns, db, entities, eq, isNull } from "@synap/database";
import { WORKER_SKIP_REASONS } from "@synap-core/types/workers";
import { entityReadVisibleWhere } from "../access/entity-read-floor.js";
import {
  registerReactionNotice,
  type ReactionNoticeBuilder,
} from "../services/reactions/notify-effect.js";

export const runSubjectRefusedNotice: ReactionNoticeBuilder = async ({
  target,
  facts,
}) => {
  if (target.subjectType !== "automation_run") return null;
  const [run] = await db
    .select({
      automationId: automationRuns.automationId,
      status: automationRuns.status,
      subjectEntityId: automationRuns.subjectEntityId,
      outputSummary: automationRuns.outputSummary,
    })
    .from(automationRuns)
    .where(eq(automationRuns.id, target.subjectId))
    .limit(1);
  const last = (run?.outputSummary as Record<string, unknown> | null)
    ?.lastStepOutput as { reason?: unknown; message?: unknown } | undefined;
  if (
    run?.status !== "skipped" ||
    last?.reason !== WORKER_SKIP_REASONS.subjectNotUsable ||
    typeof last.message !== "string"
  )
    return null;
  const subjectId = run.subjectEntityId;
  const [record] = subjectId
    ? await db
        .select({ title: entities.title })
        .from(entities)
        .where(
          and(
            eq(entities.id, subjectId),
            isNull(entities.deletedAt),
            entityReadVisibleWhere(facts.ownerUserId)
          )
        )
        .limit(1)
    : [];
  const name = record?.title?.trim();
  return {
    sourceType: "automation",
    sourceId: run.automationId,
    groupKey: `automation.${run.automationId}.${subjectId ?? target.subjectId}.subject`,
    data: {
      title: `"${facts.name ?? "A playbook"}" was not started${name ? ` for "${name}"` : ""}`,
      body: last.message,
    },
  };
};

/** Let the built-in rule send it. Called once at boot by apps/api. */
export function registerRunSubjectRefusedNotice(): void {
  registerReactionNotice("automation.notification", runSubjectRefusedNotice);
}
