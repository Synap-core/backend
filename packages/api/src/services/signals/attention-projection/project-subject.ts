/**
 * THE needs-you projector (lane C, slice C2): a fact names a subject, the
 * subject's rows are recomputed with THE needs-you reads narrowed to it and
 * `unionNeedsYou`, and `needs_you_items` is brought to match. Recomputing is
 * idempotent, so a redelivered fact changes nothing.
 *
 * Covered: the SESSION subject's owed asks, sessions waiting to run
 * (permission, nobody running, dropped dependency) and sessions awaiting
 * review.
 *
 * TODO(C3): proposal clusters and notifications (their reads go through tRPC
 * callers), captures, access requests, space invites, convertible goals. Until
 * clusters are read, `holdAsksWithTheirSession` cannot see a cluster holding
 * an old ask in its session's card, so the shadow comparison must expect that.
 * TODO(C3): facts that carry no event (a runner's state, a date passing) move
 * rows too; the backfill and a sweep must cover them.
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
import { NEEDS_YOU_PRIORITIES } from "@synap-core/types/needs-you";
import { resolveScope } from "../../../utils/scope-filter.js";
import { listSessionsAwaitingReview } from "../../projects/project-needs-you.js";
import { listNeedsYouOwed } from "../needs-you-owed.js";
import { unionNeedsYou, type SignalKind } from "../needs-you-union.js";
import { listSessionsWaitingOnYouToRun } from "../permission-sessions.js";
import { diffAttentionRows, type ComputedAttentionRow } from "./diff.js";
import { isProjectedFactType } from "./fact-types.js";

/**
 * The kinds this projector owns: it settles only these, so a later projector
 * may file other kinds under the same session.
 */
const SESSION_KINDS = [
  "owed-slot",
  "session-permission",
  "session-review",
] as const satisfies readonly SignalKind[];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AttentionFact {
  /** `<subjectType>.<action>.completed`. */
  factType: string;
  subjectId: string;
  /** The `events` row's id, when the fact has one. */
  factId: string | null;
}

/** The session a fact is about, or null (none, or not projected yet). */
export async function sessionOfFact(
  fact: Pick<AttentionFact, "factType" | "subjectId">
): Promise<string | null> {
  if (!isProjectedFactType(fact.factType)) return null;
  const subjectType = fact.factType.split(".")[0];
  // A slot's subject id is `<session id>/<slot key>`.
  const id =
    subjectType === "slot" ? fact.subjectId.split("/")[0]! : fact.subjectId;
  if (!UUID.test(id)) return null;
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
  return signals.map((signal) => ({
    attentionKey: signal.id,
    userId,
    kind: signal.kind,
    groupKey: signal.groupKey,
    causeKey: null,
    sessionId,
    workspaceId: session.workspaceId,
    projectId: session.projectId,
    trackId: session.trackId,
    subjectType: signal.subjectEntityId ? "entity" : null,
    subjectId: signal.subjectEntityId ?? null,
    title: signal.title,
    why: signal.why ?? null,
    action: null,
    // As jsonb gives it back: dates as strings, no undefined.
    signal: JSON.parse(JSON.stringify(signal)) as Record<string, unknown>,
    needsYouClass:
      signal.needsYouClass ??
      (signal.reviewLater ? "review_later" : "needs_you"),
    priority: signal.priority
      ? NEEDS_YOU_PRIORITIES.indexOf(signal.priority)
      : null,
    occurredAt: signal.occurredAt,
  }));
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
  const diff = diffAttentionRows(open, computed);
  if (diff.insert.length + diff.update.length + diff.settle.length === 0)
    return;
  const now = new Date();
  const openedFactId = factId && UUID.test(factId) ? factId : null;
  await db.transaction(async (tx) => {
    for (const row of diff.insert) {
      // A key settled before and owed again reopens its row.
      const reopened = {
        ...row,
        openedFactId,
        settledAt: null,
        settledFactId: null,
        projectedAt: now,
      };
      await tx.insert(needsYouItems).values(reopened).onConflictDoUpdate({
        target: needsYouItems.attentionKey,
        set: reopened,
      });
    }
    for (const row of diff.update) {
      await tx
        .update(needsYouItems)
        .set({ ...row, projectedAt: now })
        .where(eq(needsYouItems.attentionKey, row.attentionKey));
    }
    if (diff.settle.length > 0) {
      await tx
        .update(needsYouItems)
        .set({
          settledAt: now,
          settledFactId: openedFactId,
          projectedAt: now,
        })
        .where(inArray(needsYouItems.attentionKey, diff.settle));
    }
  });
}

/** One fact → its subject's rows. */
export async function projectFact(fact: AttentionFact): Promise<void> {
  const sessionId = await sessionOfFact(fact);
  if (sessionId) await projectSession(sessionId, fact.factId);
}
