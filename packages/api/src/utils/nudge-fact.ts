/**
 * The fact a proactive nudge owes: `ai.nudge.posted` (durable events E-δ1).
 *
 * A fact is owed in the transaction of the write it describes. A nudge that
 * wrote a message (the feed's, the chat's) owes it HERE, `tx` being the
 * message insert's own transaction: the message and its fact commit together
 * or not at all. A nudge that wrote no message (a notification, an outside
 * connector) has nothing to share a transaction with: `oweWithNoWrite` owes it
 * alone, after the send. That one helper is the named entry in the owe-only
 * ledger (`owe-after-commit-ledger.test.ts`).
 *
 * The subject is the message (`subjectId` = its id). `ai.nudge.posted` is
 * catalogued `reach: "log"`: its delivery appends ONE `events` row and
 * reaches no reactor.
 */
import { randomUUID } from "crypto";
import { db } from "@synap/database";
import {
  dispatchOwed,
  oweEvent,
  type OweExecutor,
  type OwedEvent,
} from "@synap/events";

export interface NudgeFactInput {
  /** The message written; for a standalone nudge, the delivery's own id. */
  messageId: string;
  /** What the subject is: the message (default), else what was delivered. */
  subjectType?: "message" | "notification" | "external";
  channelId?: string;
  userId: string;
  workspaceId?: string | null;
  proactiveType?: string;
  content: string;
}

/** Owe the nudge's fact on `tx`: the transaction that wrote its message. */
export function oweNudgePosted(
  tx: OweExecutor,
  i: NudgeFactInput
): Promise<OwedEvent> {
  return oweEvent(tx, {
    type: "ai.nudge.posted",
    subjectType: i.subjectType ?? "message",
    subjectId: i.messageId,
    action: "nudge_posted",
    userId: i.userId,
    workspaceId: i.workspaceId ?? null,
    data: {
      ...((i.subjectType ?? "message") === "message"
        ? { messageId: i.messageId }
        : {}),
      ...(i.channelId ? { channelId: i.channelId } : {}),
      proactiveType: i.proactiveType,
      summary: i.content.slice(0, 200),
      ...(i.workspaceId ? { workspaceId: i.workspaceId } : {}),
    },
    source: "intelligence",
    delivery: "log",
  });
}

/**
 * Owe a fact that describes NO write of the pod (a send outside, the end of a
 * run), alone in its own transaction, then deliver it. A fact about a row is
 * never owed here: owe it in the row's transaction. Throws when the fact
 * cannot be owed: the caller says it loudly.
 */
export async function oweWithNoWrite(
  owe: (tx: OweExecutor) => Promise<OwedEvent | OwedEvent[]>
): Promise<void> {
  const owed = await db.transaction((tx) => owe(tx));
  await dispatchOwed(owed);
}

/**
 * After the surfaces ran: owe the fact of a nudge that WROTE NO MESSAGE.
 * Each feed or chat message already owed its own, in its transaction
 * (`factOwed`); only when none did, and something was delivered (a
 * notification, an outside connector), is the nudge owed here, once.
 * Returns whether it owed one.
 */
export async function oweUnwrittenNudge(
  route: {
    delivered: boolean;
    results: ReadonlyArray<{
      surface?: string;
      success: boolean;
      messageId?: string;
      factOwed?: boolean;
    }>;
  },
  i: Omit<NudgeFactInput, "messageId">
): Promise<boolean> {
  if (!route.delivered || route.results.some((r) => r.factOwed)) return false;
  const sent = route.results.find((r) => r.success);
  // The real subject: the notification, or the outside send. No channel:
  // no message was written anywhere.
  await oweWithNoWrite((tx) =>
    oweNudgePosted(tx, {
      ...i,
      channelId: undefined,
      subjectType: sent?.surface === "external" ? "external" : "notification",
      messageId: sent?.messageId ?? randomUUID(),
    })
  );
  return true;
}
