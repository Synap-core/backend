/**
 * A RUN THAT COULD NOT RUN SAYS SO (tickets 21c5b6, 2d35c3; founder 7 Dec
 * 2026: "an approval never changes nothing"). A scheduled run whose key, or
 * its agent's limit, refused what its playbook needed used to end its turn
 * `completed`, its session swept `closed` with 0 outcomes met and nothing
 * waiting on anyone.
 *
 * Both refusing gates record the refusal (`noteAccessRefusal`: the grant rung
 * in `grant-write-check.ts`, the limit rung in `permission-check.ts`), which
 * also files the key's ONE access request: that request is the owner's item,
 * and its Allow widens both gates (`allowAccessRequest`). This module reads
 * those records for one run, so the turn's end can end the run `failed` with
 * what was refused instead of `completed`.
 *
 * Attribution is the run's SESSION (`access_refusals.last_session_id`, 0484:
 * a dispatched turn names it on every call), never its agent and a time
 * window: one agent works every session of its person at once. A refusal of
 * the same set made later in another session overwrites the mark, and this
 * run then reads nothing: a miss, never another run's refusal.
 */

import { and, db, eq, gte } from "@synap/database";
import { accessRefusals } from "@synap/database/schema";
import {
  normalizeRequestPermissions,
  permissionLabel,
} from "@synap-core/types/grants";
import {
  nounInSentence,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";

/**
 * The run's noun, from the vocabulary door: the check covers any run nobody
 * watches (an automation's, a playbook's), so never "automation" by hand.
 */
const RUN_NOUN = nounInSentence(resolveObjectNoun("run"));

/** How many refused permissions one run's notice names. */
export const RUN_REFUSALS_MAX = 5;

/**
 * The permissions refused in this run's session since the run started (or
 * since `since`: a person's run reads only its last turn's, so a refusal
 * they allowed since never stops it again), [] for none. Throws when the
 * read fails: the caller keeps its own verdict then, never "nothing was
 * refused".
 */
export async function runRefusedPermissions(
  run: {
    sessionId: string | null;
    startedAt: Date | null;
  },
  since: Date | null = run.startedAt
): Promise<string[]> {
  if (!run.sessionId || !since) return [];
  const rows = await db
    .select({ permissions: accessRefusals.permissions })
    .from(accessRefusals)
    .where(
      and(
        eq(accessRefusals.lastSessionId, run.sessionId),
        gte(accessRefusals.lastSeenAt, since)
      )
    )
    .limit(50);
  return normalizeRequestPermissions(rows.flatMap((r) => r.permissions)).slice(
    0,
    RUN_REFUSALS_MAX
  );
}

/** "Run tools" → "run tools"; a noun that opens with an acronym stays. */
const midSentence = (s: string) =>
  /^[A-Z]{2}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1);

/**
 * How every refused run's failure opens (`playbook_runs.error`): the one
 * mark the access request's Allow reads to re-run only a run that ended
 * refused (`rerun-blocked.ts`), never one that failed for another reason.
 */
export const REFUSED_RUN_LEAD = `This ${RUN_NOUN} can't go on: its key isn't allowed to`;

/** The run's failure, in words: what its key could not do, and the fix. */
export function refusedRunWords(permissions: readonly string[]): string {
  if (permissions.length === 0)
    return `${REFUSED_RUN_LEAD} do what it needs. Allow it from the access request waiting for you, then run it again.`;
  const what = permissions
    .map((p) => `${midSentence(permissionLabel(p))} (${p})`)
    .join(", ");
  return `${REFUSED_RUN_LEAD} ${what}. Allow it from the access request waiting for you, then run it again.`;
}
