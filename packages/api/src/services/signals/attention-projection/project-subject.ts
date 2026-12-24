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
 * passing, a notification read) are covered by the backfill and the 5-minute
 * sweep (`shadow.ts`).
 */
import {
  and,
  db,
  eq,
  focusSessions,
  inArray,
  isNull,
  needsYouItems,
  playbookRuns,
  proposals,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { resolveScope } from "../../../utils/scope-filter.js";
import { listSessionsAwaitingReview } from "../../projects/project-needs-you.js";
import { listNeedsYouOwed } from "../needs-you-owed.js";
import { unionNeedsYou, type SignalKind } from "../needs-you-union.js";
import { listSessionsWaitingOnYouToRun } from "../permission-sessions.js";
import type { ComputedAttentionRow } from "./diff.js";
import { targetsOfFact } from "./fact-types.js";
import { peopleOfFact, projectPerson } from "./person-projector.js";
import { toAttentionRow, writeAttentionRows } from "./rows.js";

/**
 * The kinds this projector owns: it settles only these, so a later projector
 * may file other kinds under the same session.
 */
export const SESSION_KINDS = [
  "owed-slot",
  "session-permission",
  "session-review",
] as const satisfies readonly SignalKind[];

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
    .select({
      userId: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
      trackId: focusSessions.trackId,
    })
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
  return signals.map((signal) =>
    toAttentionRow(signal, {
      attentionKey: signal.id,
      userId,
      sessionId,
      workspaceId: session.workspaceId,
      projectId: session.projectId,
      trackId: session.trackId,
      subjectType: signal.subjectEntityId ? "entity" : null,
      subjectId: signal.subjectEntityId ?? null,
    })
  );
}

/** Bring one session's open rows to what the reads say. */
export async function projectSession(
  sessionId: string,
  factId: string | null
): Promise<void> {
  const computed = await computeSessionRows(sessionId);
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
  await writeAttentionRows(open, computed, factId);
}

/** One fact → its subjects' rows. */
export async function projectFact(fact: AttentionFact): Promise<void> {
  const sessionId = await sessionOfFact(fact);
  if (sessionId) await projectSession(sessionId, fact.factId);
  for (const target of targetsOfFact(fact.factType)) {
    if (target === "session") continue;
    for (const userId of await peopleOfFact(target, fact.userId)) {
      await projectPerson(userId, target, fact.factId);
    }
  }
}
