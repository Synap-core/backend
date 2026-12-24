/**
 * "This session needs you", as a FACT (plan c6c94b76, B4).
 *
 * A door that hands the person something owes
 * `focus_session.needs_you_raised.completed` in its write's own transaction
 * ({@link oweSessionNeedsYou}), then delivers it after the commit
 * ({@link dispatchNeedsYou}). The built-in rule
 * `builtin:handed-to-you-is-pushed` hears the fact and its effect
 * (`services/reactions/push-needs-you-effect.ts`) calls
 * {@link pushNeedsYouRaised}, the one caller of the push producer
 * (`notify-needs-you.ts`): a failed push throws and the reactions job is
 * retried. A repeat inside the window is one row (the producer's group key).
 */
import { createHash } from "node:crypto";
import { db, focusSessions, eq, drizzleSql } from "@synap/database";
import {
  dispatchOwed,
  oweEvent,
  type OwedEvent,
  type OweExecutor,
} from "@synap/events";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  FOCUS_SESSION_NEEDS_YOU_RAISE_ACTION,
  FOCUS_SESSION_SUBJECT_TYPE,
} from "./lifecycle-events.js";
import { newlyOwedSlots, notifySessionNeedsYou } from "./notify-needs-you.js";
import { normalizeExpectedLabel } from "./satisfy-expected-output.js";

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

export interface NeedsYouRaised {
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
export async function pushNeedsYouRaised(
  fact: NeedsYouRaised
): Promise<boolean> {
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
    return tell({
      kind: "question",
      text: fact.text ?? "",
      channelId: fact.channelId ?? "",
    });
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
    return tell({
      kind: "slots",
      before: outputs.filter((o) => !isRaised(o)),
      after: outputs,
    });
  }
  const kind = fact.reason;
  const slot = outputs.find(
    (o) => isRaised(o) && (kind === "relay" ? !!o.pendingRelay : !!o.laterUntil)
  );
  return slot ? tell({ kind, slot }) : false;
}
