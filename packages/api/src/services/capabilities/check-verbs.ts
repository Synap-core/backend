/** Which verbs may be a criterion's check (the run: `check-scope.ts`). */
import { skillRuntime } from "../skills/runner/index.js";
import { PERSON_CAN_JUDGE } from "./check-scope.js";
import { SKILL_METADATA_METERING } from "./capability-drift.js";
import { MEASURE_CHECK_VERB } from "./measure-check.js";

/**
 * The built-in verbs that answer a check. Every other one answers no `passed`,
 * and some read through another verb or on a computer (`library.search`,
 * `web.search`, `web.read`, `computer.run_recipe`).
 */
export const CHECK_BUILTIN_VERBS: ReadonlySet<string> = new Set([
  MEASURE_CHECK_VERB,
  "ai.generate",
]);

/** The intents that read a record of the person's own. Any other may be paid per call. */
const RECORD_INTENTS: ReadonlySet<string> = new Set([
  "fetch_record",
  "list_records",
]);

interface CheckedVerb {
  name: string;
  kind: string;
  intent?: string | null;
  executionMode?: string | null;
  metadata?: unknown;
}

/** Why this verb is not run as a check, or null. Reading is asked apart. */
export function checkRefusal(skill: CheckedVerb): string | null {
  const no = (why: string) =>
    `"${skill.name}" ${why}: nothing was run. ${PERSON_CAN_JUDGE}`;
  if (skill.kind === "builtin" || CHECK_BUILTIN_VERBS.has(skill.name))
    return skill.kind === "builtin" && CHECK_BUILTIN_VERBS.has(skill.name)
      ? null
      : no("answers no yes or no, so it is not run as a check");
  const declares = (skill.metadata ?? {}) as Record<string, unknown>;
  if (
    declares[SKILL_METADATA_METERING] != null ||
    (skill.intent && !RECORD_INTENTS.has(skill.intent))
  )
    return no("may be paid per call, so it is not run as a check");
  if (skill.executionMode === "box")
    return no("runs on a computer, later, so it is not run as a check");
  if (skill.kind !== "declarative" && skillRuntime() !== "pod")
    return no("runs outside this pod, so it is not run as a check");
  return null;
}
