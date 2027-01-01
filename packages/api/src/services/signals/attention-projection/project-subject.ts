/**
 * THE needs-you projector (lane C, slice C2): a fact names a subject, the
 * subject's rows are recomputed with THE needs-you reads narrowed to it and
 * `unionNeedsYou`, and `needs_you_items` is brought to match. Recomputing is
 * idempotent, so a redelivered fact changes nothing.
 *
 * Here: the SESSION subject's owed asks, sessions waiting to run (permission,
 * nobody running, dropped dependency) and sessions awaiting review. The kinds
 * that belong to a person are `person-projector.ts`.
 *
 * `holdAsksWithTheirSession` sees only this session's rows, so an old ask held
 * in its session's card by a cluster is not held here: the shadow comparison
 * must expect that. Changes that carry no event (a runner's state, a date
 * passing, a notification read) are covered by the 5-minute tick (`shadow.ts`).
 */
import {
  and,
  db,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
  isNull,
  needsYouItems,
  or,
  playbookRuns,
  proposals,
} from "@synap/database";
import type {
  NeedsYouProjectionJob,
  NeedsYouTarget,
} from "@synap/jobs/workers/needs-you-projection.js";
import { isUuid } from "@synap-core/types/property-render";
import { resolveScope } from "../../../utils/scope-filter.js";
import { listSessionsAwaitingReview } from "../../projects/project-needs-you.js";
import { listNeedsYouOwed } from "../needs-you-owed.js";
import { unionNeedsYou } from "../needs-you-union.js";
import { listSessionsWaitingOnYouToRun } from "../permission-sessions.js";
import { diffAttentionRows, type ComputedAttentionRow } from "./diff.js";
import { targetsOfFact } from "./fact-types.js";
import { peopleOfFact, projectPerson } from "./person-projector.js";
import { isPersonFamily, PERSON_FAMILIES, SESSION_KINDS } from "./kinds.js";
import { applyAttentionDiff, placeSignals } from "./rows.js";

export interface AttentionFact {
  /** `<subjectType>.<action>.completed`. */
  factType: string;
  subjectId: string;
  /** The `events` row's id, when the fact has one. */
  factId: string | null;
  /** Who the fact names (its `userId`), for the person-held kinds. */
  userId?: string | null;
}

/** The session a fact is about, or null (none, or not projected yet). */
export async function sessionOfFact(
  fact: Pick<AttentionFact, "factType" | "subjectId">
): Promise<string | null> {
  if (!targetsOfFact(fact.factType).includes("session")) return null;
  const subjectType = fact.factType.split(".")[0];
  // A slot's subject id is `<session id>/<slot key>`.
  const id =
    subjectType === "slot" ? fact.subjectId.split("/")[0]! : fact.subjectId;
  if (!isUuid(id)) return null;
  if (subjectType === "proposal") {
    const [row] = await db
      .select({ sessionId: proposals.sessionId })
      .from(proposals)
      .where(eq(proposals.id, id));
    return row?.sessionId ?? null;
  }
  if (subjectType === "playbook_run") {
    const [row] = await db
      .select({ sessionId: playbookRuns.sessionId })
      .from(playbookRuns)
      .where(eq(playbookRuns.id, id));
    return row?.sessionId ?? null;
  }
  return id;
}

/** What the needs-you reads say this session owes its owner NOW. */
async function computeSessionRows(
  sessionId: string
): Promise<ComputedAttentionRow[]> {
  const [session] = await db
    .select({ userId: focusSessions.userId })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId));
  // A deleted session owes nothing: its open rows settle.
  if (!session) return [];
  const { userId } = session;
  // A failed read throws (the job retries): an empty answer would settle rows.
  const [owedSlots, permission, review] = await Promise.all([
    listNeedsYouOwed({
      userId,
      // The full floor, as `asksYouSessionIds` reads it.
      scope: resolveScope({}, { workspaceId: [] }),
      sessionId,
      // Bounded by the one session.
      limit: Number.MAX_SAFE_INTEGER,
    }),
    listSessionsWaitingOnYouToRun({ userId, sessionId }),
    listSessionsAwaitingReview({ userId, sessionId }),
  ]);
  const signals = unionNeedsYou({
    clusters: [],
    notifications: [],
    owedSlots,
    permissionSessions: permission.sessions,
    reviewSessions: review.sessions,
  });
  return placeSignals(userId, signals);
}

/** Bring one session's open rows to what the reads say. */
export async function projectSession(
  sessionId: string,
  factId: string | null
): Promise<void> {
  const rows = await computeSessionRows(sessionId);
  const open = await db
    .select()
    .from(needsYouItems)
    .where(
      and(
        eq(needsYouItems.sessionId, sessionId),
        inArray(needsYouItems.kind, [...SESSION_KINDS]),
        isNull(needsYouItems.settledAt)
      )
    );
  await applyAttentionDiff(diffAttentionRows(open, rows), factId);
}

/**
 * The open rows about one entity: an ask that holds it up, and the card of a
 * decision (its own, or the set it is reviewed in). Most entities have none.
 */
async function targetsAbout(entityId: string): Promise<NeedsYouTarget[]> {
  if (!isUuid(entityId)) return [];
  const rows = await db
    .selectDistinct({
      kind: needsYouItems.kind,
      userId: needsYouItems.userId,
      sessionId: needsYouItems.sessionId,
    })
    .from(needsYouItems)
    .where(
      and(
        isNull(needsYouItems.settledAt),
        or(
          and(
            eq(needsYouItems.kind, "owed-slot"),
            drizzleSql`${needsYouItems.signal}->'blocks'->'thing'->>'id' = ${entityId}`
          ),
          and(
            eq(needsYouItems.kind, PERSON_FAMILIES.access),
            drizzleSql`${entityId} = any(string_to_array(${needsYouItems.subjectId}, ','))`
          )
        )
      )
    );
  return rows.flatMap((r): NeedsYouTarget[] =>
    r.kind === PERSON_FAMILIES.access
      ? [{ userId: r.userId, family: "access" }]
      : r.sessionId
        ? [{ sessionId: r.sessionId }]
        : []
  );
}

/** Whose rows this fact may have changed: its session, and people by family. */
export async function targetsMovedBy(
  fact: Omit<AttentionFact, "factId">
): Promise<NeedsYouTarget[]> {
  const sessionId = await sessionOfFact(fact);
  const targets: NeedsYouTarget[] = sessionId ? [{ sessionId }] : [];
  for (const family of targetsOfFact(fact.factType)) {
    if (family === "session") continue;
    if (family === "thing") {
      targets.push(...(await targetsAbout(fact.subjectId)));
      continue;
    }
    for (const userId of await peopleOfFact(family, fact.userId))
      targets.push({ userId, family });
  }
  return targets;
}

/** One queued job → its rows. */
export async function projectTarget(job: NeedsYouProjectionJob): Promise<void> {
  if ("sessionId" in job) await projectSession(job.sessionId, job.factId);
  else if (isPersonFamily(job.family))
    await projectPerson(job.userId, job.family, job.factId);
}

/** One fact → its rows, at once. */
export async function projectFact(fact: AttentionFact): Promise<void> {
  for (const target of await targetsMovedBy(fact))
    await projectTarget({ ...target, factId: fact.factId });
}
