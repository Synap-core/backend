/**
 * WHICH CHECKS AN AGENT MAY DECLARE ON ITS OWN: one answer for every door that
 * takes a session's criteria. Any other check waits for the person.
 *
 *   evidence, human, judge   run no verb.
 *   `session.facts`          runs no verb: the pod answers it from what it
 *                            recorded about this one session.
 *   `measure.check`          reads as the session's owner: the agent's own under
 *                            a stored key that reads all the owner reads (full
 *                            access, bound to no space).
 */
import {
  apiKeys,
  db,
  eq,
  getHeldWritesApprovedBy,
  getRequestApiKeyId,
  getRequestGrant,
  isFullAccessGrant,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { SessionCriterion } from "@synap/playbooks";
import { MEASURE_CHECK_VERB } from "../capabilities/measure-check.js";
import { SESSION_FACTS_VERB } from "./evaluations/session-facts-spec.js";

const logger = createLogger({ module: "focus-sessions/own-checks" });

const KINDS_WITHOUT_A_VERB: ReadonlySet<string> = new Set([
  "evidence",
  "human",
  "judge",
]);

/** Does the calling key read everything its person reads? */
export async function keyReadsAll(): Promise<boolean> {
  const grant = getRequestGrant();
  if (!grant || !isFullAccessGrant(grant)) return false;
  // A held write a person approved is replayed with the grant it was made with;
  // the key in force is the one that person approved with.
  if (getHeldWritesApprovedBy()) return true;
  const keyId = getRequestApiKeyId();
  // A call with no stored key asks, a turn of the pod's own AI included: in a
  // shared room it uses only what the whole room can read.
  if (!keyId) return false;
  try {
    const [key] = await db
      .select({ workspaceId: apiKeys.workspaceId })
      .from(apiKeys)
      .where(eq(apiKeys.id, keyId))
      .limit(1);
    return !!key && key.workspaceId === null;
  } catch (err) {
    logger.warn({ err, keyId }, "the calling key was not read; a measure asks");
    return false;
  }
}

/** Of these criteria, the ones an agent may NOT declare on its own. */
export async function checksForThePerson(
  criteria: readonly SessionCriterion[]
): Promise<SessionCriterion[]> {
  const verbs = criteria.filter(
    ({ check }) =>
      !KINDS_WITHOUT_A_VERB.has(check.kind) &&
      check.capability !== SESSION_FACTS_VERB
  );
  const measures = verbs.some((c) => c.check.capability === MEASURE_CHECK_VERB);
  return measures && (await keyReadsAll())
    ? verbs.filter((c) => c.check.capability !== MEASURE_CHECK_VERB)
    : verbs;
}

/** Said to the person asked about criteria that hold a measure. */
export const MEASURE_REACH_SENTENCE =
  "A measure in it counts everything you can read, not only what this agent can.";

/** Does this request's payload hold a criterion that is a measure? */
export function holdsMeasure(payload: unknown): boolean {
  return JSON.stringify(payload ?? null).includes(
    `"capability":"${MEASURE_CHECK_VERB}"`
  );
}
