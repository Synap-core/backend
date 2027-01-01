/**
 * The automation steps' seam of the door report (`door-report.ts`): an output
 * step whose kind declares a rule (`OUTPUT_STEP_DOORS`) is judged once, its
 * templates resolved, before it writes, and refused nothing. Fills the jobs
 * slot `registerDoorReporter`; its one caller is `executeOutputStep`, which
 * both a step and a step inside a loop go through.
 *
 * WHO IS JUDGED: the automation's owner, and the agent whose ladder judges the
 * run. An agent that only set the run off is not told apart here: such a write
 * may be counted "go ahead, became a request".
 *
 * NOT COUNTED: a dry run (it never calls `executeOutputStep`), and a step held
 * or skipped before it.
 */

import type { DoorReporter } from "@synap/jobs/utils/door-reporter.js";
import { isPolicyBlocked } from "@synap/jobs/utils/automation-governance.js";
import { resolveSingleReferenceParam } from "@synap/jobs/workers/steps/reference-param.js";
import { OUTPUT_STEP_DOORS } from "../services/automations/validate-flow.js";
import { outcomeOfError, reportDoor, type DoorOutcome } from "./door-report.js";
import type { DoorRule } from "./door-rule.js";

/**
 * The `status` words of the steps that have a rule. Another word is "failed",
 * never "went through": a step given a rule adds its own here.
 */
const OUTCOME_OF_STATUS: ReadonlyMap<unknown, DoorOutcome> = new Map<
  unknown,
  DoorOutcome
>([
  ["updated", "went through"],
  ["proposed", "became a request"],
]);

/** The input with its target's id, which a step may hold as a picked reference. */
function withTargetId(
  rule: DoorRule,
  input: Record<string, unknown>
): Record<string, unknown> {
  if (!("field" in rule.target)) return input;
  const { field } = rule.target;
  return {
    ...input,
    [field]: resolveSingleReferenceParam(input[field], field),
  };
}

export const reportStepDoor: DoorReporter = async (step, run) => {
  const doors: Partial<Record<string, DoorRule>> = OUTPUT_STEP_DOORS;
  const rule = Object.hasOwn(doors, step.outputType)
    ? doors[step.outputType]
    : undefined;
  if (!rule) return run();
  // A step refuses by throwing: kept as a value to be counted, then thrown
  // again as it was.
  const settled = await reportDoor(
    { kind: "automation step", name: `output:${step.outputType}`, rule },
    {
      userId: step.ownerId,
      agentUserId: step.agentUserId,
      sessionId: step.sessionId,
      asksFirst: step.asksFirst,
    },
    async () => withTargetId(rule, step.input),
    (): Promise<{ done: Record<string, unknown> } | { error: unknown }> =>
      run().then(
        (done) => ({ done }),
        (error: unknown) => ({ error })
      ),
    (s) => {
      if ("done" in s) return OUTCOME_OF_STATUS.get(s.done.status) ?? "failed";
      return isPolicyBlocked(s.error) ? "refused" : outcomeOfError(s.error);
    }
  );
  if ("error" in settled) throw settled.error;
  return settled.done;
};
