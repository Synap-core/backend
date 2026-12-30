/**
 * A COUNT THAT RECORDS OF THE GOAL'S JOB COULD STILL TURN AROUND.
 *
 * "No deliverable is open" reads as met while an open deliverable of the same
 * job stands in the project above (finding 676bb28c). A goal never counts
 * upwards, so the check says that it cannot be counted yet, and what to do.
 *
 * WHAT IS MISSING is `jobRecords`' answer, the list the filing files by: never
 * a second one. Counted once with the missing records and once without: only
 * when the two verdicts differ is the check in doubt. A finished one cannot
 * change "none is open", and one more of five does not make three of five met.
 *
 * NO NUMBER IN THE WORDS. They are stored with the grade and read by everybody
 * who sees the goal, who may not all read the missing records. The goal's page
 * says how many, to each reader their own.
 */
import {
  UNCLASSIFIED_STATUS,
  isTerminalLifecycleCategory,
  type LifecycleCategory,
} from "@synap-core/types/lifecycle";
import {
  nounInSentence,
  resolveRecordKind,
} from "@synap-core/types/vocabulary";
import type { ViewFilter } from "@synap-core/types";
import { kindFiltersWhere } from "../../utils/entity-list-filters.js";
import { jobRecords } from "./goal-job-records.js";

const NOT_ALL_SEEN =
  "Not all of it can be seen: something of this goal's job may be missing that the owner of this run may not read.";

/** What is missing and readable decides the words: waiting for a yes, or to file. */
function missingWords(
  profileSlug: string,
  known: ReadonlyArray<{ asked?: true }>
): string {
  const noun = nounInSentence(resolveRecordKind(profileSlug));
  return known.every((r) => r.asked)
    ? `Cannot be counted yet: what is still missing in this goal's project (kind: ${noun}) waits for a yes to its filing.`
    : `Cannot be counted yet: not every ${noun} of this job is filed in this goal's project. File what is missing into it, and the check counts it.`;
}

export interface BoardColumn {
  key: string;
  category: LifecycleCategory | null;
}

/**
 * Would the board count a record in this status? One that finished may stand
 * outside the check's period: it is taken to count, so the check asks for its
 * filing and then answers by its date.
 */
function counts(
  status: string | null,
  column: string | undefined,
  columns: readonly BoardColumn[]
): boolean {
  if (column === UNCLASSIFIED_STATUS) return true;
  if (column !== undefined) return status === column;
  const category = columns.find((c) => c.key === status)?.category ?? null;
  return !isTerminalLifecycleCategory(category);
}

/** Why the count is in doubt, or `null`: it stands. THROWS on a failed read. */
export async function whyNotCountedYet(p: {
  goalId: string;
  profileSlug: string;
  readerUserId: string;
  /** The status the check counts; none: what is not finished. */
  column: string | undefined;
  columns: readonly BoardColumn[];
  value: number;
  passes: (value: number) => boolean;
  /** Could any number of further records turn the answer around? */
  moreCouldChange: boolean;
  /** The check's own filters: a record they leave out is not missing. */
  filters?: readonly ViewFilter[];
}): Promise<string | null> {
  const { outside, unseen, jobUnseen } = await jobRecords({
    ...p,
    narrow: await kindFiltersWhere(p.filters, p.profileSlug, p.readerUserId),
  });
  const counted = (r: { status: string | null }) =>
    counts(r.status, p.column, p.columns);
  const known = outside.filter(counted);
  const hidden = unseen.filter(counted).length;
  // A job out of the reader's sight: what belongs to it cannot be known, so any
  // number may be missing, and what is known of is not all of it.
  if (jobUnseen) return p.moreCouldChange ? NOT_ALL_SEEN : null;
  // Any number of them may be filed in the end, not only all at once.
  const turns = (from: number, more: number): boolean => {
    for (let n = 1; n <= more; n++)
      if (p.passes(p.value + from + n) !== p.passes(p.value)) return true;
    return false;
  };
  if (turns(0, known.length)) return missingWords(p.profileSlug, known);
  return turns(known.length, hidden) ? NOT_ALL_SEEN : null;
}

/**
 * The same question for a NUMBER of the job's records (`entities.aggregate`):
 * a missing record may add to a total, or move an average, a least, a most or
 * a latest either way. Only "the total is at least" that already holds stands
 * (`turns` false). Records the check would not read (another status, outside
 * its filters) are not missing. THROWS on a failed read.
 */
export async function whyNumberNotCountedYet(p: {
  goalId: string;
  profileSlug: string;
  readerUserId: string;
  /** The statuses it reads; none: every one. */
  statuses: readonly string[] | null;
  filters?: readonly ViewFilter[];
  /** Could a further record turn the answer around? */
  turns: boolean;
}): Promise<string | null> {
  if (!p.turns) return null;
  const { outside, unseen, jobUnseen } = await jobRecords({
    ...p,
    narrow: await kindFiltersWhere(p.filters, p.profileSlug, p.readerUserId),
  });
  if (jobUnseen) return NOT_ALL_SEEN;
  const read = (r: { status: string | null }) =>
    !p.statuses || (r.status !== null && p.statuses.includes(r.status));
  const known = outside.filter(read);
  if (known.length > 0) return missingWords(p.profileSlug, known);
  return unseen.some(read) ? NOT_ALL_SEEN : null;
}
