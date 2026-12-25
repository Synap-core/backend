/**
 * A PLAYBOOK RUN'S OWN TEXTS FOLLOW THE READER'S RIGHTS, by the rule of
 * `run-content.ts`: a text is given only when it is proven readable.
 *
 * A playbook run belongs to its space: every member sees that it happened, its
 * status and why it stopped (`stop_reason`). Its `summary` and `error` are the
 * working agent's words about what the run read. Nothing in a sentence says
 * which records it repeats, so what proves it is the run's own room: who may
 * read its SESSION has the same words there already. A one-shot run has no
 * session, and its record is its creator's (`run-subject.ts`).
 *
 * A run whose session is gone, or that a key cannot reach, shows neither.
 */
import {
  and,
  drizzleSql,
  eq,
  focusSessions,
  getRequestGrant,
  isNotNull,
  isNull,
  or,
  playbookRuns,
} from "@synap/database";
import { CONTENT_NOT_SHOWN } from "@synap/jobs/utils/run-error-shown.js";
import { isFencedGrant } from "../../access/grant-door-fence.js";
import { ownAgentUserFilter } from "../agent-identity-service.js";

/**
 * The two texts as columns, for `viewerId`. Needs `focus_sessions` LEFT joined
 * on the run under `sessionReadableWhere` (the person AND the key), as every
 * list of playbook runs does. A text that is not shown is never loaded.
 */
export function playbookRunTexts(viewerId: string) {
  const grant = getRequestGrant();
  const readable = or(
    isNotNull(focusSessions.id),
    // Nothing says what a one-shot run's words hold, so a limited key gets none.
    grant && isFencedGrant(grant)
      ? undefined
      : and(
          isNull(playbookRuns.sessionId),
          or(
            eq(playbookRuns.createdBy, viewerId),
            ownAgentUserFilter(playbookRuns.createdBy, viewerId)
          )
        )
  )!;
  return {
    summary: drizzleSql<
      string | null
    >`case when ${readable} then ${playbookRuns.summary} end`,
    error: drizzleSql<
      string | null
    >`case when ${readable} then ${playbookRuns.error} when ${playbookRuns.error} is not null then ${CONTENT_NOT_SHOWN}::text end`,
  };
}
