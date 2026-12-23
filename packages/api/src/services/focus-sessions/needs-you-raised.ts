/**
 * "This session needs you", as a FACT (plan c6c94b76, B4).
 *
 * A door that hands the person something owes
 * `focus_session.needs_you_raised.completed` in its write's own transaction
 * ({@link oweSessionNeedsYou}), then delivers it after the commit
 * ({@link dispatchNeedsYou}). The fact's reactor here is what calls the push
 * producer (`notify-needs-you.ts`), so a hand-off that committed is never
 * silently missed: a failed push leaves the fact owed and the sweeper retries
 * it. A redelivery is skipped by the outbox once delivered, and a repeat
 * inside the window is one row anyway (the producer's group key).
 */
import { createHash } from "node:crypto";
import { db, focusSessions, eq, drizzleSql } from "@synap/database";
import {
  dispatchOwed,
  oweEvent,
  registerReactor,
  type OwedEvent,
  type OweExecutor,
  type Reactor,
} from "@synap/events";
import type { ExpectedOutput } from "@synap/playbooks";
import { createLogger } from "@synap-core/core";
import {
  FOCUS_SESSION_NEEDS_YOU_RAISE_ACTION,
  FOCUS_SESSION_SUBJECT_TYPE,
} from "./lifecycle-events.js";
import { newlyOwedSlots, notifySessionNeedsYou } from "./notify-needs-you.js";
import { normalizeExpectedLabel } from "./satisfy-expected-output.js";

const logger = createLogger({ module: "needs-you-raised" });

export type SessionNeedsYouInput = Omit<
  Parameters<typeof notifySessionNeedsYou>[0],
  "rethrow"
>;

/** Longest question carried on the fact (the push clips shorter still). */
const TEXT_MAX = 500;

const slotsOf = (v: unknown): ExpectedOutput[] =>
  Array.isArray(v) ? (v as ExpectedOutput[]) : [];

const labelKey = (label: string): string =>
  normalizeExpectedLabel(label) ?? label;

/**
 * Owe the hand-off in the caller's transaction. Null when there is no news: a
 * person's own write, nothing newly owed, or no such session. A repeat of the
 * same hand-off inside one transaction owes nothing new.
 */
export async function oweSessionNeedsYou(
  tx: OweExecutor,
  p: SessionNeedsYouInput
): Promise<OwedEvent | null> {
  if (!p.byAgent) return null;
  const { reason } = p;
  const labels =
    reason.kind === "slots"
      ? newlyOwedSlots(slotsOf(reason.before), slotsOf(reason.after)).map(
          (o) => o.label
        )
      : reason.kind === "question"
        ? []
        : [reason.slot.label];
  const text = reason.kind === "question" ? reason.text.trim() : "";
  if (labels.length === 0 && !text) return null;

  const [session] = await (tx as unknown as typeof db)
    .select({
      userId: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
      txid: drizzleSql<string>`txid_current()::text`,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, p.sessionId))
    .limit(1);
  if (!session) return null;

  const recipientUserId = p.recipientUserId ?? session.userId;
  const what = createHash("sha256")
    .update(JSON.stringify([reason.kind, labels, text]))
    .digest("hex");
  return oweEvent(tx, {
    subjectType: FOCUS_SESSION_SUBJECT_TYPE,
    action: FOCUS_SESSION_NEEDS_YOU_RAISE_ACTION,
    subjectId: p.sessionId,
    userId: recipientUserId,
    workspaceId: session.workspaceId ?? null,
    sessionId: p.sessionId,
    agentUserId: p.agentUserId ?? null,
    source: "api",
    dedupeKey: `needs_you_raised:${session.txid}:${p.sessionId}:${what}`,
    data: {
      sessionId: p.sessionId,
      reason: reason.kind,
      labels,
      byAgent: true,
      agentUserId: p.agentUserId ?? null,
      recipientUserId,
      ...(reason.kind === "question"
        ? { channelId: reason.channelId, text: text.slice(0, TEXT_MAX) }
        : {}),
    },
    delivery: "full",
  });
}

/** Deliver what {@link oweSessionNeedsYou} owed: call after the commit. */
export async function dispatchNeedsYou(
  owed: OwedEvent | null | undefined
): Promise<void> {
  if (owed) await dispatchOwed(owed);
}

/**
 * For a room question ONLY: its message is already written, and no message
 * writer hands out its transaction. The fact is durable from here, but a crash
 * between that commit and this call loses it (named in the owe-only ledger).
 * Never throws.
 */
export async function raiseSessionNeedsYouAfterCommit(
  p: SessionNeedsYouInput
): Promise<void> {
  try {
    await dispatchNeedsYou(
      await db.transaction((tx) => oweSessionNeedsYou(tx, p))
    );
  } catch (err) {
    logger.error(
      { err, sessionId: p.sessionId },
      "session.needs_you could not be owed: the person is not told"
    );
  }
}

interface NeedsYouRaised {
  sessionId: string;
  reason: "slots" | "question" | "relay" | "back";
  labels: string[];
  agentUserId: string | null;
  recipientUserId: string;
  channelId?: string;
  text?: string;
}

/**
 * Push one raised fact, reading the slots as they stand NOW: an ask answered
 * or withdrawn meanwhile is no longer news. Throws on a failure.
 */
async function pushRaised(fact: NeedsYouRaised): Promise<void> {
  const tell = (reason: SessionNeedsYouInput["reason"]) =>
    notifySessionNeedsYou({
      sessionId: fact.sessionId,
      byAgent: true,
      agentUserId: fact.agentUserId,
      recipientUserId: fact.recipientUserId,
      reason,
      rethrow: true,
    });
  if (fact.reason === "question") {
    await tell({
      kind: "question",
      text: fact.text ?? "",
      channelId: fact.channelId ?? "",
    });
    return;
  }
  const [row] = await db
    .select({ expectedOutputs: focusSessions.expectedOutputs })
    .from(focusSessions)
    .where(eq(focusSessions.id, fact.sessionId))
    .limit(1);
  const outputs = slotsOf(row?.expectedOutputs);
  const raised = new Set(fact.labels.map(labelKey));
  const isRaised = (o: ExpectedOutput) => raised.has(labelKey(o.label));
  if (fact.reason === "slots") {
    await tell({
      kind: "slots",
      before: outputs.filter((o) => !isRaised(o)),
      after: outputs,
    });
    return;
  }
  const kind = fact.reason;
  const slot = outputs.find(
    (o) => isRaised(o) && (kind === "relay" ? !!o.pendingRelay : !!o.laterUntil)
  );
  if (slot) await tell({ kind, slot });
}

export const sessionNeedsYouReactor: Reactor = {
  id: "session-needs-you",
  match: (payload) =>
    payload.subjectType === FOCUS_SESSION_SUBJECT_TYPE &&
    payload.action === FOCUS_SESSION_NEEDS_YOU_RAISE_ACTION &&
    payload.owedDelivery === "full",
  async handler(payload) {
    await pushRaised(payload.data as unknown as NeedsYouRaised);
  },
};

let registered = false;

/** Register the reactor, in every process role. Idempotent. */
export function registerSessionNeedsYouReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(sessionNeedsYouReactor);
}
