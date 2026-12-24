/**
 * "This session needs you" — the ONE producer of `session.needs_you`.
 *
 * WHY. An agent that hands work to the person (an `owner: 'human'` slot:
 * block_output, an `addOutput` with `owner: 'human'`, a PATCH/create that
 * declares one, a followed playbook's unanswered param) used to land it in the
 * needs-you tray and say nothing — the person saw it only if they opened the
 * app and looked (research brief 2026-09-25, M1). A room question from an agent
 * (`post_message` with `kind: 'question'`) is the same news. Both push ONCE per
 * session inside {@link SESSION_ATTENTION_DEDUPE_WINDOW_MS}: the registry row
 * declares a session-keyed `dedupeWindowMs`, so a storm of slots and questions
 * in one working block is one interruption, never N.
 *
 * WHO IS NOT TOLD. The person about their OWN writes — a write with no acting
 * agent is the human, and handing yourself work is not news. That is the only
 * actor rule (`byAgent`); every door derives it from the agent principal it
 * already verified. A headless playbook run (automation, cron) counts as an
 * agent: nobody is in front of it.
 *
 * WHAT COUNTS AS NEW. A slot owed in `after` (`isOwedSlot`, the predicate the
 * needs-you read uses) whose label was NOT owed in `before`. An echoed array
 * that merely repeats an old block is not a new hand-off.
 *
 * A RELAY WAITING FOR THE TAP (`reason.kind === 'relay'`, the relay door) is
 * news of its own: the person answered in a chat, the answer is a commitment,
 * and the agent is stopped until they tap Confirm. It is keyed per SLOT
 * ({@link relayAwaitsTapGroupKey}), so the push that asked the question —
 * still unread inside the window, most likely — does not swallow it.
 *
 * HOW IT IS REACHED. A door owes `focus_session.needs_you_raised` in its own
 * write (`needs-you-raised.ts`) and that fact's reactor calls this, asking for
 * failures to be thrown so the fact is retried. Never touches governance.
 */
import {
  db,
  focusSessions,
  notifications,
  users,
  eq,
  and,
  ne,
  inArray,
  drizzleSql,
  focusSessionWaitsOnPersonWhere,
} from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  isPlannedSessionStatus,
  resolveSessionTitle,
} from "@synap-core/types/focus-sessions";
import {
  ASK_COPY,
  askCardSlotOf,
  askCardView,
  type Ask,
} from "@synap-core/types/ask";
import {
  blockingAskTarget,
  quickAnswerFor,
  quickAnswerPushBody,
  type PushTarget,
} from "@synap-core/types/push";
import {
  NEEDS_YOU_PRIORITY_NOTIFICATION_LEVEL,
  loudestNeedsYouPriority,
  needsYouPriority,
  type NeedsYouPriority,
} from "@synap-core/types/needs-you";
import type { NotificationPriority } from "@synap/database";
import { isFoldedHidden, isParked } from "@synap-core/types/needs-you";
import { createLogger } from "@synap-core/core";
import { NotificationService } from "../../notifications/NotificationService.js";
import { NOTIFICATION_REGISTRY } from "../../notifications/registry.js";
import { isOwedSlot } from "./owed-outputs.js";
import { normalizeExpectedLabel } from "./satisfy-expected-output.js";

const logger = createLogger({ module: "notify-needs-you" });

/**
 * Declared lower-case first, deliberately: `notification-producer-allowlist.test.ts`
 * proves a registry row has a producer by scanning for the literal next to a
 * case-SENSITIVE `(type|notificationType)\s*[:=?]` (same trick as `record.ts`).
 */
const notificationType = "session.needs_you" as const;
export const SESSION_NEEDS_YOU_NOTIFICATION_TYPE = notificationType;

/** The session is the identity: one push per session per dedupe window. */
export function sessionNeedsYouGroupKey(sessionId: string): string {
  return `${SESSION_NEEDS_YOU_NOTIFICATION_TYPE}:${sessionId}`;
}

/**
 * One "back from Later" push per ask per Later (founder D3, 5 Nov 2026): its
 * own key, so the session's earlier push (often within the dedupe window, a
 * Later of three hours) never swallows the return, and a second delivery of
 * the same return is still one push.
 */
export function laterReturnGroupKey(
  sessionId: string,
  label: string,
  laterUntil: string
): string {
  return `${sessionNeedsYouGroupKey(sessionId)}:back:${normalizeExpectedLabel(label) ?? label}:${laterUntil}`;
}

/** One relay-awaiting-tap push per slot per window. */
function relayAwaitsTapGroupKey(sessionId: string, label: string): string {
  return `${sessionNeedsYouGroupKey(sessionId)}:relay:${normalizeExpectedLabel(label) ?? label}`;
}

/**
 * The level the `session.needs_you` row is stamped with: the loudest P-level
 * (`needsYouPriority`) of the asks it announces, on the EXISTING
 * `notifications.priority` scale. Read as the headline: the agent just handed
 * these over, and the asking itself is not work (`rule.ts`). The row's class
 * can move later (the read derives it live); this stamp is the level at
 * filing, for display. `undefined` = the registry's default.
 */
export function needsYouNotificationPriority(
  slots: readonly ExpectedOutput[],
  now: Date = new Date()
): NotificationPriority | undefined {
  const loudest = loudestSlotPriority(slots, now);
  return loudest ? NEEDS_YOU_PRIORITY_NOTIFICATION_LEVEL[loudest] : undefined;
}

/** The loudest P-level of the asks a `session.needs_you` row announces. */
function loudestSlotPriority(
  slots: readonly ExpectedOutput[],
  now: Date
): NeedsYouPriority | null {
  return loudestNeedsYouPriority(
    slots.map((s) =>
      needsYouPriority(
        {
          needsYouClass: "needs_you",
          urgency: s.ask?.urgency,
          answerBy: s.ask?.answerBy,
        },
        now
      )
    )
  );
}

/**
 * Does this hand-over's push break through Focus? Only when one of the asks
 * it announces is P0 — due within the hour or overdue (founder decision
 * 9bc9f75c; `pushInterruptionLevel`). Any other ask is a normal push.
 */
export function needsYouPushDueSoon(
  slots: readonly ExpectedOutput[],
  now: Date = new Date()
): boolean {
  return loudestSlotPriority(slots, now) === "P0";
}

/** Longest `why` / question quoted in the notification body. */
const SUMMARY_MAX = 160;

function clip(s: string): string {
  const t = s.trim();
  return t.length > SUMMARY_MAX ? `${t.slice(0, SUMMARY_MAX - 1)}…` : t;
}

/**
 * The slots this write newly handed to the person. Pure. Keyed on the
 * normalized label, like every other slot diff (`newlyBlockedSlots`).
 */
export function newlyOwedSlots(
  before: readonly ExpectedOutput[] | null | undefined,
  after: readonly ExpectedOutput[] | null | undefined
): ExpectedOutput[] {
  const owedBefore = new Set<string>();
  const was = before ?? [];
  const now = after ?? [];
  for (const o of was) {
    if (o && typeof o === "object" && isOwedSlot(o, was)) {
      const key = normalizeExpectedLabel(o.label);
      if (key) owedBefore.add(key);
    }
  }
  return now.filter(
    (o) =>
      !!o &&
      typeof o === "object" &&
      isOwedSlot(o, now) &&
      // Filed parked (A4 check 3): owed, but no push until its fact.
      !isParked(o) &&
      // Folded under an open head (A5): no push until it is the head.
      !isFoldedHidden(o, now as never) &&
      !owedBefore.has(normalizeExpectedLabel(o.label) ?? "")
  );
}

/**
 * "Stripe key — the live account's restricted key (+1 more)". Pure. The
 * question is the slot's `why`, else its ask's own prompt (a `confirm` may
 * carry its question there and nowhere else), so the push says what is asked.
 */
export function summarizeOwedSlots(slots: readonly ExpectedOutput[]): string {
  const [first, ...rest] = slots;
  if (!first) return "";
  const question =
    first.why?.trim() ||
    (first.ask?.mode === "confirm" ? first.ask.prompt?.trim() : undefined);
  const head = question ? `${first.label} — ${question}` : first.label;
  return `${clip(head)}${rest.length > 0 ? ` (+${rest.length} more)` : ""}`;
}

/**
 * Where the push lands and what can be answered from the lock screen, for the
 * slots this write newly owed. ONE fresh slot ⇒ the ask itself
 * (`/owed/<sessionId>?slot=<label>`) and, when its ask allows, a quick answer
 * bound to the ask's fingerprint. Several ⇒ the session (no slot is guessed,
 * and no quick answer: the push would answer one of N silently). Pure.
 */
export function needsYouPush(
  sessionId: string,
  fresh: readonly ExpectedOutput[]
): {
  target: Extract<PushTarget, { kind: "owed" | "session" }>;
  slot?: string;
  quickAnswer: ReturnType<typeof quickAnswerFor>;
  /** The lock-screen body when a quick answer rides: what its buttons answer. */
  body?: string;
} {
  const target = blockingAskTarget(
    sessionId,
    fresh.map((o) => o.label)
  ) as Extract<PushTarget, { kind: "owed" | "session" }>;
  if (target.kind !== "owed") return { target, quickAnswer: null };
  // `SlotAsk` is the compile-time mutual mirror of `Ask` (see
  // update-session.ts), and the fingerprint is computed from the same stored
  // shape the answer door re-reads.
  const ask = (fresh[0]?.ask ?? null) as Ask | null;
  const quickAnswer = quickAnswerFor({ sessionId, label: target.slot }, ask);
  const body = quickAnswer
    ? quickAnswerPushBody({ label: target.slot, why: fresh[0]?.why }, ask)
    : null;
  return {
    target,
    slot: target.slot,
    quickAnswer,
    ...(body ? { body } : {}),
  };
}

type Reason =
  | { kind: "slots"; before: unknown; after: unknown }
  | { kind: "question"; text: string; channelId: string }
  /** A commitment's relay, stamped on `slot.pendingRelay`, awaiting the tap. */
  | { kind: "relay"; slot: ExpectedOutput }
  /**
   * An owed ask back from the person's Later (`slot.laterUntil` has come):
   * told again at its level, through the same derivation as a hand-over.
   */
  | { kind: "back"; slot: ExpectedOutput };

/**
 * Tell the session's owner the session needs them. Returns true when a
 * notification row was written (false: nothing new, a human's own write, a
 * missing session, or the dedupe window already holds one).
 */
export async function notifySessionNeedsYou(p: {
  sessionId: string;
  /**
   * WHO handed it over. `true` ⇒ an agent (or a headless run nobody is
   * watching) — the person is told. `false` ⇒ the person did it themselves ⇒
   * no notification. Doors derive it from the agent principal they already
   * verified (`!!agentUserId`), never from a body field.
   */
  byAgent: boolean;
  /**
   * The agent that handed it over, when the door knows it (its verified
   * principal). Stamped on the push so a daily limit the person set on that
   * agent can count it (`PushFacts.agentUserId`). Absent = no agent limit.
   */
  agentUserId?: string | null;
  /**
   * Who to tell, when it is not the session's `userId`. An agent-started RUN
   * is owned by the agent user (`run-playbook.ts` `actorId`), so the run door
   * names the person (`input.userId`) explicitly.
   */
  recipientUserId?: string;
  reason: Reason;
  /** Throw on a failure instead of logging it: the fact's reactor retries. */
  rethrow?: boolean;
}): Promise<boolean> {
  if (!p.byAgent) return false;
  try {
    let summary: string;
    let slotCount = 0;
    let fresh: ExpectedOutput[] = [];
    let groupKey: string | null = null;
    if (p.reason.kind === "relay") {
      const { slot } = p.reason;
      const relay = slot.pendingRelay;
      if (!relay) return false;
      const [agent] = await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, relay.relayedBy))
        .limit(1);
      fresh = [slot];
      slotCount = 1;
      const quote = relay.quote?.trim();
      // The card's heading, not the raw label: the question as every surface
      // draws it ("Decide:" stripped, a confirm's prompt), so the lock screen
      // and the card it opens say the same thing.
      const { heading } = askCardView(askCardSlotOf(slot));
      summary = clip(
        `${heading} · ${ASK_COPY.awaitingYourTap(agent?.name ?? null)}${quote ? ` · ${ASK_COPY.youSaid(quote)}` : ""}`
      );
      groupKey = relayAwaitsTapGroupKey(p.sessionId, slot.label);
    } else if (p.reason.kind === "back") {
      const { slot } = p.reason;
      if (!slot.laterUntil) return false;
      fresh = [slot];
      slotCount = 1;
      summary = summarizeOwedSlots(fresh);
      groupKey = laterReturnGroupKey(p.sessionId, slot.label, slot.laterUntil);
    } else if (p.reason.kind === "slots") {
      fresh = newlyOwedSlots(
        Array.isArray(p.reason.before)
          ? (p.reason.before as ExpectedOutput[])
          : [],
        Array.isArray(p.reason.after)
          ? (p.reason.after as ExpectedOutput[])
          : []
      );
      if (fresh.length === 0) return false;
      slotCount = fresh.length;
      summary = summarizeOwedSlots(fresh);
    } else {
      summary = clip(p.reason.text);
      if (!summary) return false;
    }

    const session = await db.query.focusSessions.findFirst({
      where: eq(focusSessions.id, p.sessionId),
      columns: {
        id: true,
        userId: true,
        workspaceId: true,
        title: true,
        goal: true,
        status: true,
      },
    });
    if (!session) return false;
    // A planned step owes nothing until it starts (P2): no push for it. When
    // it wakes, `session.unblocked` is the news (session-unblock-reactor).
    if (isPlannedSessionStatus(session.status)) return false;

    const asked = fresh.length > 0 ? needsYouPush(session.id, fresh) : null;
    // A relay's push says the relay and asks for the tap: the ask's own quick
    // answer (Yes / No) would record the person's answer over the relayed one,
    // and its body would hide that an agent relayed it. It still lands on the
    // ask, where Confirm is.
    const push =
      asked && p.reason.kind === "relay"
        ? { ...asked, quickAnswer: null, body: undefined }
        : asked;

    // A hand-over and an ask back from Later are told at their level; a relay
    // or a room question keeps the registry's.
    const atItsLevel = p.reason.kind === "slots" || p.reason.kind === "back";
    const priority = atItsLevel
      ? needsYouNotificationPriority(fresh)
      : undefined;
    // What the push decision needs from the hand-over itself: whether an ask
    // is due within the hour (it breaks Focus), and which agent handed it
    // over (its own push limit). A relay's agent is the one that relayed.
    const agentUserId =
      p.reason.kind === "relay"
        ? p.reason.slot.pendingRelay?.relayedBy
        : (p.agentUserId ?? undefined);
    const facts = {
      ...(atItsLevel && needsYouPushDueSoon(fresh) ? { dueSoon: true } : {}),
      ...(agentUserId ? { agentUserId } : {}),
    };
    const id = await NotificationService.create({
      ...(p.rethrow ? { rethrowFailure: true } : {}),
      type: SESSION_NEEDS_YOU_NOTIFICATION_TYPE,
      ...(priority ? { priority } : {}),
      // The session's OWNER — for an agent key that is its operator.
      userId: p.recipientUserId ?? session.userId,
      workspaceId: session.workspaceId ?? null,
      sourceType: "session",
      // The SESSION is the destination (the registry's navigate-object action
      // and the push tap both read `sourceId` as the object id).
      sourceId: session.id,
      groupKey: groupKey ?? sessionNeedsYouGroupKey(session.id),
      // The push lands on the ASK when one slot is owed (the in-app row keeps
      // its registry action: open the session). A room question keeps the
      // session target the registry derives.
      ...(push
        ? {
            target: { kind: push.target.kind, id: push.target.id },
            push: {
              facts,
              slot: push.slot,
              quickAnswer: push.quickAnswer,
              threadId: session.id,
              ...(push.body ? { body: push.body } : {}),
            },
          }
        : { push: { facts, threadId: session.id } }),
      data: {
        sessionId: session.id,
        sessionTitle: resolveSessionTitle(session),
        summary,
        reason: p.reason.kind,
        ...(slotCount > 0 ? { slotCount } : {}),
        ...(p.reason.kind === "question"
          ? { channelId: p.reason.channelId }
          : {}),
      },
    });
    return !!id;
  } catch (err) {
    // The hand-off has committed: its reactor retries, any other caller goes on.
    if (p.rethrow) throw err;
    logger.warn(
      { err, sessionId: p.sessionId },
      "session.needs_you notification failed"
    );
    return false;
  }
}

/**
 * Every type whose rows point at a session's live need (`needsYou:
 * "session-pointer"`: `session.needs_you`, `session.criterion_escalated`).
 * Read from the registry, so a new pointer type is settled without a list here.
 */
const SESSION_POINTER_TYPES = NOTIFICATION_REGISTRY.filter(
  (d) => d.needsYou === "session-pointer"
).map((d) => d.type);

/**
 * The session's pointer rows ({@link SESSION_POINTER_TYPES}) leave the bell
 * once it no longer waits on the person (no owed slot, no open question). Called by the close
 * door, after it stamped what the end of a session settles: the needs-you
 * read already drops such a row by reading the session's state
 * (`dedupeNotifications`), so this only stops the bell keeping it unread
 * forever. One SQL statement, so the state it reads is the state it acts on.
 * Never throws.
 */
export async function settleSessionNeedsYou(sessionId: string): Promise<void> {
  try {
    await db
      .update(notifications)
      .set({ status: "actioned", readAt: new Date() })
      .where(
        and(
          inArray(notifications.type, SESSION_POINTER_TYPES),
          eq(notifications.sourceType, "session"),
          eq(notifications.sourceId, sessionId),
          ne(notifications.status, "actioned"),
          drizzleSql`NOT EXISTS (
            SELECT 1 FROM ${focusSessions}
            WHERE ${focusSessions.id} = ${sessionId}
              AND ${focusSessionWaitsOnPersonWhere()}
          )`
        )
      );
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "session.needs_you rows not settled (the close stands)"
    );
  }
}
