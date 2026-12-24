/**
 * The payers' notices about this pod's AI availability (W3 C5). The pod's
 * pull (`@synap/jobs` `cp-entitlement-sync`) calls this through its
 * `registerAiAvailabilityNotifier` slot after every recorded answer; it acts
 * only when the state or its mark (the crossed low threshold) changed:
 *
 *   credits_low                            `ai.credits_low`, the status banner
 *   available, the CP asks to fix payment  `ai.payment_due`, the status banner
 *   (the plan's grace period, decision 4)
 *   credits_empty, limit_reached,          `ai.unavailable`, an item, pushed
 *   suspended, not_entitled
 *   anything else (available, an operator
 *   state, a read the CP could not make)   no new notice
 *
 * To the pod's payers (owner + admins), in the payer's words from the ONE
 * deck (`aiAvailabilityCopy`). The open notices of an earlier state are
 * dismissed on every change, so a pod back to "available" shows none. One
 * notice per (state, mark, reset) while it is unread: the groupKey carries
 * them and the registry's window drops a repeat. The pod is implicit (the
 * rows live on it). Never throws past the pull: the caller logs.
 *
 * A run held because its AI turn was refused for one of those payer states
 * sends the same item (`notifyPayersOfAiRefusal`, run-turn-end.ts): the
 * payer's wait shows in Needs you even when no pull saw the state (the
 * Control Plane has no availability door yet, or the IS refused what the CP
 * still reads available). Founder decision 1ffcfb13.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  inArray,
  notifications,
  NotificationStatus,
  type PodAiAvailabilityChange,
} from "@synap/database";
import {
  aiAvailabilityCopy,
  resolveAiAvailability,
  type AiAction,
  type AiAvailability,
  type AiAvailabilityCopy,
} from "@synap-core/types/ai-availability";
import { NotificationService } from "../../notifications/NotificationService.js";
import { resolvePodAdminUserIds } from "../capabilities/pod-owner.js";
import { aiAvailabilityViewOf } from "./read.js";

const logger = createLogger({ module: "ai-availability-notify" });

/** Spelled as `type:` so the producer tripwire sees this file produce them. */
const lowNotice = { type: "ai.credits_low" } as const;
const paymentDueNotice = { type: "ai.payment_due" } as const;
const unavailableNotice = { type: "ai.unavailable" } as const;
const AI_NOTICE_TYPES = [
  lowNotice.type,
  paymentDueNotice.type,
  unavailableNotice.type,
];

/** The states a payer is told about, and which notice tells them. */
const NOTICE_OF: Partial<Record<string, string>> = {
  credits_low: lowNotice.type,
  credits_empty: unavailableNotice.type,
  limit_reached: unavailableNotice.type,
  suspended: unavailableNotice.type,
  not_entitled: unavailableNotice.type,
};

/**
 * The owner's state, its mark and whether a payment is due while AI still
 * runs (the model's payment grace: kind `ok` with the payer's action
 * `fix_payment`); null = unknown (no answer, or billing unread).
 */
function markOf(a: AiAvailability | null): {
  kind: string;
  mark: number | null;
  resetsAt: string | null;
  paymentDue: boolean;
} | null {
  if (!a || a.kind === null) return null;
  return {
    kind: a.kind,
    mark: a.thresholdPct ?? null,
    resetsAt: a.resetsAt ?? null,
    paymentDue: a.kind === "ok" && a.action === "fix_payment",
  };
}

export interface AiAvailabilityNotifyDeps {
  recipients(): Promise<string[]>;
  create(
    input: Parameters<typeof NotificationService.create>[0]
  ): Promise<string | undefined>;
  /** Dismiss every open AI availability notice. */
  dismissOpen(): Promise<void>;
}

export const defaultAiAvailabilityNotifyDeps: AiAvailabilityNotifyDeps = {
  recipients: resolvePodAdminUserIds,
  create: (input) => NotificationService.create(input),
  dismissOpen: async () => {
    await db
      .update(notifications)
      .set({ status: NotificationStatus.DISMISSED })
      .where(
        and(
          inArray(notifications.type, AI_NOTICE_TYPES),
          inArray(notifications.status, [
            NotificationStatus.UNREAD,
            NotificationStatus.SNOOZED,
          ])
        )
      );
  },
};

/** What the change did, for the log and the tests. */
export type AiAvailabilityNotifyOutcome =
  | { action: "none" }
  | { action: "cleared" }
  | { action: "notified"; type: string; sent: number };

export async function notifyAiAvailabilityChange(
  change: PodAiAvailabilityChange,
  deps: AiAvailabilityNotifyDeps = defaultAiAvailabilityNotifyDeps
): Promise<AiAvailabilityNotifyOutcome> {
  const now = aiAvailabilityViewOf(change.current, "payer").availability;
  const was = markOf(
    aiAvailabilityViewOf(change.previous, "payer").availability
  );
  const is = markOf(now);
  // A read the CP could not make says nothing: no notice, none cleared.
  if (!is) return { action: "none" };
  if (
    was &&
    was.kind === is.kind &&
    was.mark === is.mark &&
    was.paymentDue === is.paymentDue
  ) {
    return { action: "none" };
  }
  await deps.dismissOpen();
  const type = is.paymentDue ? paymentDueNotice.type : NOTICE_OF[is.kind];
  const copy = now ? aiAvailabilityCopy(now) : null;
  if (!type || !copy) return { action: "cleared" };

  const sent = await sendToPayers(
    type,
    `ai:${is.paymentDue ? "payment_due" : is.kind}:${is.mark ?? "-"}:${is.resetsAt ?? "-"}`,
    copy,
    deps
  );
  return { action: "notified", type, sent };
}

/** One notice to each of the pod's payers; how many were created. */
async function sendToPayers(
  type: string,
  groupKey: string,
  copy: AiAvailabilityCopy,
  deps: Pick<AiAvailabilityNotifyDeps, "recipients" | "create">
): Promise<number> {
  const recipients = await deps.recipients();
  let sent = 0;
  for (const userId of recipients) {
    try {
      const id = await deps.create({
        type,
        userId,
        workspaceId: null,
        sourceType: "system",
        groupKey,
        data: { title: copy.title, action: copy.cta ?? "" },
      });
      if (id) sent++;
    } catch (err) {
      logger.warn({ err, type }, "AI availability notice not sent");
    }
  }
  return sent;
}

/**
 * A run's AI turn was refused for a PAYER state (out of credits, the plan,
 * a failed payment) and the run waits on it: the pod's payers get the
 * `ai.unavailable` item, pushed, with its way out ("Open credits"), in the
 * deck's words for a payer. Only the states that item exists for: an
 * operator state (the budget, the provider) and a transient code send
 * nothing. Keyed by state alone (no reset date is known from a refusal), so
 * the registry's window drops a repeat while it is unread; nothing else is
 * dismissed (the pull owns that). Never throws past the caller: it logs.
 */
export async function notifyPayersOfAiRefusal(
  refusal: { code: string; action?: AiAction | null },
  deps: Pick<
    AiAvailabilityNotifyDeps,
    "recipients" | "create"
  > = defaultAiAvailabilityNotifyDeps
): Promise<AiAvailabilityNotifyOutcome> {
  const a = resolveAiAvailability({
    failureCode: refusal.code,
    failureAction: refusal.action ?? null,
    role: "payer",
  });
  const type = a.kind ? NOTICE_OF[a.kind] : undefined;
  if (type !== unavailableNotice.type) return { action: "none" };
  const copy = aiAvailabilityCopy(a);
  if (!copy) return { action: "none" };
  const sent = await sendToPayers(type, `ai:${a.kind}:-:-`, copy, deps);
  return { action: "notified", type, sent };
}
