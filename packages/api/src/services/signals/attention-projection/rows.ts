/**
 * A needs-you signal as its `needs_you_items` row, and the one write that
 * brings a set of open rows to what a recompute says.
 */
import {
  and,
  db,
  eq,
  focusSessions,
  drizzleSql,
  inArray,
  needsYouItems,
  proposals,
} from "@synap/database";
import { NEEDS_YOU_PRIORITIES } from "@synap-core/types/needs-you";
import { isUuid } from "@synap-core/types/property-render";
import { sessionReadableWhere } from "../../../access/session-visibility.js";
import { targetProjects } from "../../../access/proposal-target-place.js";
import type { Signal } from "../needs-you-union.js";
import { sessionIdOfSignal } from "../signal-goals.js";
import {
  storedId,
  type AttentionRowsDiff,
  type ComputedAttentionRow,
} from "./diff.js";
import { PERSON_KINDS, personKey } from "./kinds.js";

/** The columns a signal does not carry itself. */
type RowPlacement = Pick<
  ComputedAttentionRow,
  | "attentionKey"
  | "userId"
  | "sessionId"
  | "workspaceId"
  | "projectId"
  | "trackId"
  | "subjectType"
  | "subjectId"
>;

function toAttentionRow(
  signal: Signal,
  placement: RowPlacement
): ComputedAttentionRow {
  const groupKey = signal.groupKey && storedId(signal.groupKey);
  // Not unique in the table: two live asks of one cause are two rows, as the
  // union draws them, and `distinctKeyOf` counts them as one item.
  const causeKey = signal.causeKey ? storedId(signal.causeKey) : null;
  return {
    ...placement,
    attentionKey: storedId(placement.attentionKey),
    kind: signal.kind,
    groupKey,
    causeKey,
    title: signal.title,
    why: signal.why ?? null,
    action: null,
    // As jsonb gives it back: dates as strings, no undefined.
    // `id` and `groupKey` are in their stored form (`signalIdOfStored`).
    signal: JSON.parse(
      JSON.stringify({ ...signal, id: storedId(signal.id), groupKey })
    ) as Record<string, unknown>,
    needsYouClass:
      signal.needsYouClass ??
      (signal.reviewLater ? "review_later" : "needs_you"),
    priority: signal.priority
      ? NEEDS_YOU_PRIORITIES.indexOf(signal.priority)
      : null,
    occurredAt: signal.occurredAt,
  };
}

/** The one value they all share, or null. */
const oneOf = (values: Array<string | undefined>): string | null =>
  new Set(values).size === 1 ? (values[0] ?? null) : null;

/**
 * request id → the project the request truly names, for the requests a card
 * samples (its newest 20): its own (`proposals.project_id`), else the one its
 * payload names, else the one project its target is in. Never its session's,
 * and never one of several: such a request has none here.
 */
async function requestProjects(
  signals: readonly Signal[]
): Promise<Map<string, string>> {
  const ids = signals.flatMap((s) =>
    s.kind === "proposal-cluster" ? (s.proposalIds ?? []) : []
  );
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: proposals.id,
      projectId: proposals.projectId,
      inPayload: drizzleSql<
        string | null
      >`coalesce(${proposals.data}->'data'->>'projectId', ${proposals.data}->>'projectId')`,
      targetType: proposals.targetType,
      targetId: proposals.targetId,
    })
    .from(proposals)
    .where(inArray(proposals.id, ids));
  const named = (r: (typeof rows)[number]) =>
    r.projectId ?? (r.inPayload && isUuid(r.inPayload) ? r.inPayload : null);
  const ofTargets = await targetProjects(rows.filter((r) => !named(r)));
  return new Map(
    rows.flatMap((r): Array<[string, string]> => {
      const inOne = ofTargets.get(`${r.targetType}:${r.targetId}`);
      const id = named(r) ?? (inOne?.size === 1 ? [...inOne][0]! : null);
      return id ? [[r.id, id]] : [];
    })
  );
}

/**
 * One person's signals as rows, each with the space, project and goal of its
 * session. ONE placement for a fact's recompute and the tick's read, so the
 * two never write the same row two ways. A session the person may not read
 * places nothing.
 */
export async function placeSignals(
  userId: string,
  signals: readonly Signal[],
  /** signal id → the one space it lives in, where no session says it. */
  spaces: ReadonlyMap<string, string | null> = new Map()
): Promise<ComputedAttentionRow[]> {
  const ids = [
    ...new Set(signals.map(sessionIdOfSignal).filter((id) => isUuid(id))),
  ] as string[];
  const sessions = ids.length
    ? await db
        .select({
          id: focusSessions.id,
          workspaceId: focusSessions.workspaceId,
          projectId: focusSessions.projectId,
          trackId: focusSessions.trackId,
        })
        .from(focusSessions)
        .where(
          and(
            inArray(focusSessions.id, ids),
            // The person themself (`rosterReadFor`).
            sessionReadableWhere({ userId, roster: true })
          )
        )
    : [];
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const named = await requestProjects(signals);
  return signals.map((signal) => {
    const session = byId.get(sessionIdOfSignal(signal) ?? "");
    const own = PERSON_KINDS.includes(signal.kind);

    return toAttentionRow(signal, {
      attentionKey: own ? personKey(userId, signal.id) : signal.id,
      userId,
      sessionId: session?.id ?? null,
      workspaceId: own
        ? (spaces.get(signal.id) ?? null)
        : (session?.workspaceId ?? null),
      projectId:
        signal.kind === "proposal-cluster"
          ? oneOf((signal.proposalIds ?? []).map((id) => named.get(id)))
          : (session?.projectId ?? null),
      trackId: session?.trackId ?? null,
      subjectType: own
        ? (signal.target?.kind ?? null)
        : signal.subjectEntityId
          ? "entity"
          : null,
      subjectId: own
        ? (signal.target?.id ?? null)
        : (signal.subjectEntityId ?? null),
    });
  });
}

/** Insert, update and settle what the diff says. */
export async function applyAttentionDiff(
  diff: AttentionRowsDiff,
  factId: string | null
): Promise<void> {
  if (diff.insert.length + diff.update.length + diff.settle.length === 0)
    return;
  const now = new Date();
  const openedFactId = isUuid(factId) ? factId : null;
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
