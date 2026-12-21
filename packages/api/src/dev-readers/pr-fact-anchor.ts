/**
 * Where a PR's own facts can begin: the dev-flow half of the timeline read.
 *
 * The generic timeline reader (`services/timeline/read-timeline.ts`) names no
 * domain (pod skill rules/agnostic-backend); it asks `subjectFactsSince` for a
 * lower bound and reads its events from there. This folder is the dev loop's
 * own readers' home, outside the roots the agnostic-backend ratchet scans.
 *
 * The window opens at the earliest claim of one of the PR's own pod-global
 * fact keys (`observation_keys`, a PRIMARY KEY lookup per exact key from
 * `observationFactKey`), less the lead a PR's first fact has on its claim. The
 * keys with a time suffix (`...@<iso>`) cannot be named exactly and a prefix
 * match would not use the btree (default collation), so the merge key and the
 * untimed keys anchor. A PR with no such key (it predates `observation_keys`,
 * or was never observed; `repo_state` holds the newest snapshot per repo, no PR
 * first-seen time) reads the `PR_TIMELINE_UNANCHORED_LOOKBACK_MS` window and
 * says so (`windowLimited`): an empty page is then not "no such PR".
 */
import { db, inArray, min, observationKeys } from "@synap/database";
import { DEV_LOOP_EVENT_TYPES, type PullRequestRef } from "@synap-core/types";
import { DAY_MS } from "@synap-core/types/time";
import {
  FOLLOW_UP_LEAD_MS,
  PR_FACT_LEAD_MS,
} from "../services/dev-loop/pr-state.js";
import { observationFactKey } from "../services/observations/fact-key.js";

/**
 * How far back a PR no observation key names is read (a PR that predates
 * `observation_keys` or was never observed): a year, stated on the result
 * (`windowLimited`).
 */
export const PR_TIMELINE_UNANCHORED_LOOKBACK_MS = 365 * DAY_MS;

/**
 * The lower bound of a subject's facts, the earlier one of its CI runs (a run
 * on the head can precede the first fact, by `FOLLOW_UP_LEAD_MS`), and whether
 * the bound is only a stated limit.
 */
export interface SubjectFactsSince {
  since: Date;
  ciSince: Date;
  windowLimited: boolean;
}

export async function subjectFactsSince(
  subject: PullRequestRef
): Promise<SubjectFactsSince> {
  const factKeys = [
    DEV_LOOP_EVENT_TYPES.prOpened,
    DEV_LOOP_EVENT_TYPES.prMerged,
    DEV_LOOP_EVENT_TYPES.prClosed,
    DEV_LOOP_EVENT_TYPES.mergeQueued,
  ].flatMap((type) => {
    const key = observationFactKey(type, {
      repo: subject.repo,
      number: subject.number,
    });
    return key ? [key] : [];
  });
  const [anchor] = await db
    .select({ at: min(observationKeys.claimedAt) })
    .from(observationKeys)
    .where(inArray(observationKeys.key, factKeys));
  const since = anchor?.at
    ? new Date(new Date(anchor.at).getTime() - PR_FACT_LEAD_MS)
    : new Date(Date.now() - PR_TIMELINE_UNANCHORED_LOOKBACK_MS);
  return {
    since,
    ciSince: new Date(since.getTime() - FOLLOW_UP_LEAD_MS),
    windowLimited: !anchor?.at,
  };
}
