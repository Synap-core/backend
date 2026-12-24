/**
 * A loop's `cron` trigger is its playbook's `schedule` activator: a playbook
 * is scheduled ONE way (backend #1273). The loop applier
 * (`create-from-definition.ts`) folds each one into the playbook it names
 * before creating it, so the schedule compiles through the one rule door and
 * no cron automation of its own is made. Pure: no database.
 */
import type { LoopPlaybookDef, LoopTriggerDef } from "@synap/playbooks";
import { playbookActivatorSchema } from "../../schemas/playbook-process.js";

/** Why a `cron` trigger cannot become its playbook's activator, or null. */
export function cronTriggerRefusal(trig: LoopTriggerDef): string | null {
  if (trig.params && Object.keys(trig.params).length > 0) {
    return "a schedule activator starts a run with no params: declare them as the playbook's param defaults";
  }
  const parsed = playbookActivatorSchema.safeParse(activatorOf(trig));
  return parsed.success
    ? null
    : parsed.error.issues.map((i) => i.message).join("; ");
}

function activatorOf(trig: LoopTriggerDef) {
  return { on: "schedule", cron: trig.trigger.cron?.trim(), mode: "run" };
}

/**
 * The playbook with each `cron` trigger that names it folded into its
 * declared activators: `{ on: "schedule", cron, mode: "run" }` (the trigger
 * ran the playbook). No zone: it runs in its owner's, as a new schedule does.
 */
export function withScheduleActivators(
  pb: LoopPlaybookDef,
  triggers: readonly LoopTriggerDef[]
): LoopPlaybookDef {
  const clocks = triggers.filter(
    (t) =>
      t.trigger.type === "cron" &&
      t.playbookRef === pb.ref &&
      cronTriggerRefusal(t) === null
  );
  if (clocks.length === 0) return pb;
  const subjectProfile = pb.subjectProfile ?? {};
  const declared = Array.isArray(subjectProfile.activators)
    ? subjectProfile.activators
    : [];
  return {
    ...pb,
    subjectProfile: {
      ...subjectProfile,
      activators: [...declared, ...clocks.map(activatorOf)],
    },
  };
}
