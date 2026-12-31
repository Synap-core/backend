/**
 * ONE ANSWER REACHES EVERY SESSION THAT ASKED (plan aad5dabc S4).
 *
 * The filing step merges an ask into another session's open ask with the same
 * cause (`joinOpenAsk`, `./file-ask-list.ts`): stored retired `merged`, its
 * `mergedInto` naming the FIRST ask, which stays the person's one card. This
 * is what happens to the merged asks when the first one is over:
 *
 *  - the person DID it (a handed-over connection, "I did this"): each merged
 *    ask is given back to the person and at once answered through the SAME door
 *    they used (`answerSessionSlot` / `attestSessionSlot`), which posts in its
 *    room and wakes its agent;
 *  - it ended any other way (refused, answered in words, "Not mine",
 *    withdrawn, lapsed, its session ended): that says nothing about the thing
 *    itself, so the oldest merged ask becomes the card and the others join it.
 *
 * ONCE EACH: a merged ask is taken by removing its `mergedInto` under its
 * session's lock; whoever finds it gone does nothing. An answer refused after
 * that leaves the ask on the person's list, never hidden.
 *
 * Two callers: the `settle_merged_asks` reaction (every end of an ask or a
 * session), and the doors that merged an ask, right after their write, for a
 * first ask that ended between their read and that write.
 */
import {
  and,
  asc,
  db,
  drizzleSql,
  eq,
  focusSessions,
  notInArray,
  or,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { ExpectedOutput } from "@synap/playbooks";
import { deriveSlotKeys } from "@synap-core/types/units";
import { updateExpectedOutputsLocked } from "./delegate-output.js";
import { isOwedSlot } from "./owed-outputs.js";
import { findSlotIndex } from "./slot-keys.js";
import {
  isTerminalSessionStatus,
  TERMINAL_SESSION_STATUSES,
} from "./session-statuses.js";

const logger = createLogger({ module: "merged-asks" });

/** An ask, where it lives: its session and its slot key. */
export interface AskAt {
  sessionId: string;
  key: string;
}

const isMergedInto = (o: ExpectedOutput | undefined, first: AskAt): boolean =>
  o?.retiredReason === "merged" &&
  o.mergedInto?.sessionId === first.sessionId &&
  o.mergedInto.key === first.key;

/**
 * The asks merged into this session's asks (`key`: into that one only), in the
 * same person's sessions still going, oldest session first.
 */
export async function listMergedAsks(
  userId: string,
  first: { sessionId: string; key?: string }
): Promise<Array<{ at: AskAt; into: AskAt }>> {
  return readMergedAsks(userId, [first]);
}

/** The most sessions holding merged asks one batched read looks at. */
const MERGED_ASKS_SCAN_MAX = 500;

/**
 * {@link listMergedAsks} for many sessions in ONE read: how many asks were
 * merged into each of their asks, keyed by {@link mergedAskCountKey}.
 */
export async function countMergedAsks(
  userId: string,
  sessionIds: readonly string[]
): Promise<Map<string, number>> {
  const firsts = [...new Set(sessionIds)].map((sessionId) => ({ sessionId }));
  const out = new Map<string, number>();
  if (firsts.length === 0) return out;
  for (const { into } of await readMergedAsks(userId, firsts)) {
    const k = mergedAskCountKey(into);
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

export const mergedAskCountKey = (first: AskAt): string =>
  `${first.sessionId}\u0000${first.key}`;

async function readMergedAsks(
  userId: string,
  firsts: ReadonlyArray<{ sessionId: string; key?: string }>
): Promise<Array<{ at: AskAt; into: AskAt }>> {
  const rows = await db
    .select({ id: focusSessions.id, outputs: focusSessions.expectedOutputs })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, userId),
        notInArray(focusSessions.status, [...TERMINAL_SESSION_STATUSES]),
        or(
          ...firsts.map(
            (first) =>
              drizzleSql`${focusSessions.expectedOutputs} @> ${JSON.stringify([
                { retiredReason: "merged", mergedInto: first },
              ])}::jsonb`
          )
        )
      )
    )
    .orderBy(asc(focusSessions.createdAt), asc(focusSessions.id))
    .limit(MERGED_ASKS_SCAN_MAX);
  return rows.flatMap((row) => {
    const outputs = (row.outputs ?? []) as ExpectedOutput[];
    const keys = deriveSlotKeys(outputs);
    return outputs.flatMap((o, i) => {
      const into = o?.mergedInto;
      const key = keys[i];
      return key &&
        into &&
        firsts.some(
          (first) =>
            into.sessionId === first.sessionId &&
            (first.key === undefined || into.key === first.key)
        ) &&
        isMergedInto(o, into)
        ? [{ at: { sessionId: row.id, key }, into }]
        : [];
    });
  });
}

/**
 * Take one merged ask: back on the person's list (`next` absent), or joined to
 * another first ask. False when it is no longer merged into `first`.
 */
async function takeMerged(
  userId: string,
  at: AskAt,
  first: AskAt,
  next?: AskAt
): Promise<boolean> {
  return updateExpectedOutputsLocked(
    at.sessionId,
    (current) => {
      const i = findSlotIndex(current, at.key, (o) => !!o);
      if (!isMergedInto(current[i], first)) return null;
      const {
        retiredAt: _at,
        retiredReason: _why,
        mergedInto: _into,
        ...open
      } = current[i]!;
      const taken = next ? { ...current[i]!, mergedInto: next } : open;
      return current.map((o, j) => (j === i ? taken : o));
    },
    {
      actor: { kind: "system", userId },
      reason: "The ask it was merged into is over.",
      guard: (row) => !isTerminalSessionStatus(row.status),
    }
  );
}

/** Settle, or bring back, what was merged into this ask. Returns how many. */
export async function settleMergedAsks(first: AskAt): Promise<number> {
  const [session] = await db
    .select({
      userId: focusSessions.userId,
      status: focusSessions.status,
      outputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, first.sessionId))
    .limit(1);
  if (!session) return 0;
  const { userId } = session;
  const outputs = (session.outputs ?? []) as ExpectedOutput[];
  const slot = outputs[findSlotIndex(outputs, first.key, (o) => !!o)];
  // Still the person's one card for it.
  if (
    slot &&
    isOwedSlot(slot, outputs) &&
    !isTerminalSessionStatus(session.status)
  )
    return 0;
  const merged = (await listMergedAsks(userId, first)).map((m) => m.at);
  if (merged.length === 0) return 0;

  // What the person did, by their own hand: never words, never a relay.
  const answer = slot?.retiredAt == null ? slot?.answer : undefined;
  const handedOver =
    answer?.value?.type === "provide" && !answer.relayedBy ? answer : null;
  const attested = !!slot?.attestedAt && slot.attestedBy === userId;

  let moved = 0;
  if (handedOver || attested) {
    // Lazy: the answer doors sit above the slot writers that import this.
    const { answerSessionSlot, attestSessionSlot } =
      await import("./session-answer.js");
    for (const at of merged) {
      if (!(await takeMerged(userId, at, first))) continue;
      moved += 1;
      const target = {
        sessionId: at.sessionId,
        userId,
        expectedLabel: at.key,
      };
      try {
        const done = handedOver
          ? await answerSessionSlot({
              ...target,
              value: handedOver.value,
              requireOpenAsk: true,
            })
          : await attestSessionSlot(target);
        if (done.status !== "answered" && done.status !== "attested") {
          logger.warn(
            { ...at, first, status: done.status },
            "merged ask not settled by the first one's answer: it is the person's again"
          );
        }
      } catch (err) {
        logger.error(
          { err, ...at, first },
          "settling a merged ask failed: it is the person's again"
        );
      }
    }
    return moved;
  }

  // The others join the oldest BEFORE it becomes the card: a retry after a
  // failure halfway still finds it first, and never makes a second card.
  const [card, ...others] = merged as [AskAt, ...AskAt[]];
  for (const at of others) {
    if (await takeMerged(userId, at, first, card)) moved += 1;
  }
  if (await takeMerged(userId, card, first)) moved += 1;
  // It may have ended before it was the card: the next one is.
  await settleMergedAsks(card);
  return moved;
}

/**
 * After a write that merged asks: a first ask that ended between the door's
 * read and its write has nobody left to settle them, so it is looked at again.
 * Never throws: the write stands.
 */
export async function recheckMergedAsks(
  firsts: ReadonlyArray<AskAt>
): Promise<void> {
  for (const first of firsts) {
    try {
      await settleMergedAsks(first);
    } catch (err) {
      logger.error({ err, first }, "rechecking a merged ask failed");
    }
  }
}
