/**
 * A decision's receipt: what the pod ANSWERED an approve, a reject or the
 * Undo of one, in a person's words (rule feedback-and-forms §1, §3, §4).
 *
 * pod-admin cannot import synap-app's `@synap-core/headless/receipt`, and
 * `@synap-core/types` holds no write-outcome reader, so this is pod-admin's
 * ONE reader for a decision's answer. Pure: the toast that draws it is
 * `decision-receipt-toast.tsx`.
 *
 *   - The title is ours. The pod's own sentence goes in the body only when
 *     the refusal is TYPED (a tRPC code other than an internal error) and
 *     reads as a sentence (`readableError`); never a raw exception.
 *   - "Approved" is said only when the answer says it applied: a no-op
 *     (`effect.applied: "none"`) or an approve of an already-approved request
 *     says nothing changed, a partial application (`refusals`,
 *     `relationsFailed`) says not all of it landed, an approved share whose
 *     invitation email is not known to have gone says so (`invitation`), and
 *     `success: false` is a failure.
 *   - Undo is offered only for an applied decision the pod can take back: an
 *     approve whose request the pod marked `revertable`, or any reject
 *     (`proposals.reopen` puts it back). An Undo with nothing behind it would
 *     be a lie.
 */

import { resolveServiceName } from "@synap-core/types/service-marks";
import { readableError } from "../../../lib/format";
import type { InviteMailIssue } from "../object/share/page-people-model";
import { PresenceDeclined } from "../presence/presence-model";
import { receiptT } from "./copy";

/** The Undo window (feedback-and-forms §3, `UNDO_WINDOW_MS` in synap-app). */
export const UNDO_WINDOW_MS = 8_000;

export type DecisionVerb = "approve" | "reject";

/**
 * The fix a capture member that could not be filed offers first, as the pod
 * answers it (`partial.needsYou[].fix`, `member-fixes.ts`).
 */
export interface PartialApplyFix {
  kind: string;
  kindName?: string;
  spaceName?: string;
  provider?: string;
}

export type DecisionOutcome =
  | { state: "applied"; verb: DecisionVerb }
  /** An applied share whose invitation is not known to have been emailed. */
  | {
      state: "unmailed";
      verb: "approve";
      issue: InviteMailIssue;
      on?: "page" | "project";
    }
  | {
      state: "partial_apply";
      verb: "approve";
      filed: number;
      total: number;
      needsYou: number;
      fix?: PartialApplyFix;
    }
  | {
      state: "partial";
      verb: "approve";
      left: number;
      detail?: string;
      /** No part of it was applied: there is nothing to undo. */
      none?: true;
    }
  | { state: "no_effect"; verb: DecisionVerb; already: boolean }
  /** The request ended without being applied: nothing was needed any more. */
  | { state: "not_needed"; verb: "approve"; detail?: string }
  | {
      state: "failed";
      verb: DecisionVerb;
      detail?: string;
      /** The person did not confirm: `detail` says so, and nothing went wrong. */
      declined?: true;
    };

export interface InvitationAnswer {
  /** What it invites to: only a page's share can be stopped and made again. */
  on?: "page" | "project";
  emailSent: boolean;
  emailIssue: InviteMailIssue | null;
}

/** How many approved shares made an invitation not known to be emailed. */
export function unmailedIn(
  results: ReadonlyArray<{ invitation?: InvitationAnswer | null }>
): number {
  return results.filter((r) => r.invitation && !r.invitation.emailSent).length;
}

/**
 * The part of `proposals.approve`'s answer a receipt reads
 * (`ProposalExecutorResult`). `entitiesSkipped` is not read: those records
 * were left out because the reviewer chose the existing ones.
 */
export interface ApproveAnswer {
  success?: boolean;
  alreadyApproved?: boolean;
  effect?: { applied: string; reason?: string } | null;
  /** Parts the pod declined to apply, each a sentence for the reviewer. */
  refusals?: readonly string[];
  /** A share that made a new invitation: did its email go. */
  invitation?: InvitationAnswer | null;
  /** Links of a composite that did not land. */
  relationsFailed?: readonly unknown[];
  /**
   * A capture that filed PART of itself (`success: false`): how much landed
   * and what needs the person, each with the fix to offer first.
   */
  partial?: {
    filed: number;
    total: number;
    needsYou: ReadonlyArray<{ fix?: PartialApplyFix | null }>;
  } | null;
}

/** `proposals.approve`'s answer, as the person should hear it. */
export function readApproveAnswer(answer: ApproveAnswer): DecisionOutcome {
  // Part of it landed: say what, and what needs the person. Never "failed,
  // nothing changed" while records were filed.
  if (answer.success !== true && answer.partial) {
    const { filed, total, needsYou } = answer.partial;
    const fix = needsYou.find((n) => n.fix)?.fix ?? undefined;
    return {
      state: "partial_apply",
      verb: "approve",
      filed,
      total,
      needsYou: needsYou.length,
      ...(fix ? { fix } : {}),
    };
  }
  if (answer.success !== true) {
    // Nothing was done on purpose, and the pod says why (the record moved on).
    if (answer.effect?.applied === "none") {
      const detail = readableError(answer.effect.reason);
      return {
        state: "not_needed",
        verb: "approve",
        ...(detail ? { detail } : {}),
      };
    }
    return { state: "failed", verb: "approve" };
  }
  if (answer.alreadyApproved) {
    return { state: "no_effect", verb: "approve", already: true };
  }
  const refusals = answer.refusals ?? [];
  const none = answer.effect?.applied === "none";
  if (none && refusals.length === 0) {
    return { state: "no_effect", verb: "approve", already: false };
  }
  const left = refusals.length + (answer.relationsFailed?.length ?? 0);
  if (left > 0) {
    const detail = refusals.length > 0 ? readableError(refusals[0]) : undefined;
    return {
      state: "partial",
      verb: "approve",
      left,
      ...(detail ? { detail } : {}),
      ...(none ? { none } : {}),
    };
  }
  if (answer.invitation && !answer.invitation.emailSent) {
    return {
      state: "unmailed",
      verb: "approve",
      issue: answer.invitation.emailIssue ?? "not_sent",
      ...(answer.invitation.on ? { on: answer.invitation.on } : {}),
    };
  }
  return { state: "applied", verb: "approve" };
}

/** `proposals.reject`'s answer. */
export function readRejectAnswer(answer: {
  success?: boolean;
}): DecisionOutcome {
  return answer.success === true
    ? { state: "applied", verb: "reject" }
    : { state: "failed", verb: "reject" };
}

/** A thrown tRPC error, the shape the client hands an `onError`. */
export interface DecisionError {
  message?: string;
  data?: { code?: string | null } | null;
}

/**
 * The pod's sentence for a refusal, when it is safe to show: a typed refusal
 * (CONFLICT, FORBIDDEN, BAD_REQUEST…) whose message is one plain sentence.
 * An internal error's message is never shown.
 */
export function typedDetail(err: DecisionError): string | undefined {
  const code = err.data?.code;
  if (!code || code === "INTERNAL_SERVER_ERROR") return undefined;
  return readableError(err.message);
}

/** A decision that threw. */
export function decisionFailure(
  verb: DecisionVerb,
  err: DecisionError
): DecisionOutcome {
  if (err instanceof PresenceDeclined) {
    return { state: "failed", verb, detail: err.message, declined: true };
  }
  const detail = typedDetail(err);
  return detail ? { state: "failed", verb, detail } : { state: "failed", verb };
}

export interface Receipt {
  title: string;
  description?: string;
  tone: "success" | "default" | "danger";
  /** Offer Undo for `UNDO_WINDOW_MS`. */
  undo: boolean;
  /**
   * The receipt's one door (rule feedback-and-forms §1: at most one action),
   * e.g. "Review" on a change sent for review. Never beside Undo.
   */
  action?: { label: string; href: string };
}

/**
 * The receipt of one decision. `revertable` is the request's own flag
 * (`proposals.get` / `.list`): whether the pod can take its approval back.
 */
export function decisionReceipt(
  outcome: DecisionOutcome,
  { revertable }: { revertable?: boolean | null } = {}
): Receipt {
  const t = receiptT();
  switch (outcome.state) {
    case "applied": {
      const undo = outcome.verb === "reject" || revertable === true;
      return outcome.verb === "approve"
        ? {
            title: t("approve.applied"),
            ...(undo ? { description: t("approve.undoHint") } : {}),
            tone: "success",
            undo,
          }
        : {
            title: t("reject.applied"),
            description: t("reject.undoHint"),
            tone: "default",
            undo,
          };
    }
    case "unmailed":
      return {
        title: t("approve.applied"),
        description: [
          t(`approve.mail.${outcome.issue}`),
          ...(outcome.on ? [t(`approve.link.${outcome.on}`)] : []),
        ].join(" "),
        tone: "default",
        undo: revertable === true,
      };
    case "partial":
      return {
        title: t(outcome.none ? "approve.noneApplied" : "approve.partial"),
        description:
          outcome.detail ?? t("approve.partialHint", { n: outcome.left }),
        tone: "default",
        undo: !outcome.none && revertable === true,
      };
    case "partial_apply": {
      const fix = fixWords(outcome.fix);
      return {
        title: t("approve.partialApply", {
          filed: outcome.filed,
          total: outcome.total,
        }),
        description: fix
          ? t("approve.needsYouFix", { n: outcome.needsYou, fix })
          : t("approve.needsYou", { n: outcome.needsYou }),
        tone: "default",
        undo: false,
      };
    }
    case "no_effect":
      return {
        title: outcome.already ? t("approve.already") : t("approve.noEffect"),
        tone: "default",
        undo: false,
      };
    case "not_needed":
      return {
        title: t("approve.notNeeded"),
        ...(outcome.detail ? { description: outcome.detail } : {}),
        tone: "default",
        undo: false,
      };
    case "failed":
      if (outcome.declined && outcome.detail) {
        return { title: outcome.detail, tone: "default", undo: false };
      }
      return {
        title:
          outcome.verb === "approve" ? t("approve.failed") : t("reject.failed"),
        description: outcome.detail ?? t("failed.hint"),
        tone: "danger",
        undo: false,
      };
  }
}

/**
 * The first fix of a partly filed capture, as a clause of the receipt ("make
 * Source usable in Content OS"); undefined when it names no fix it can say.
 */
export function fixWords(fix: PartialApplyFix | undefined): string | undefined {
  if (!fix) return undefined;
  const t = receiptT();
  switch (fix.kind) {
    case "share_kind":
      return fix.kindName && fix.spaceName
        ? t("fix.shareKind", { kind: fix.kindName, space: fix.spaceName })
        : undefined;
    case "file_elsewhere":
      return fix.spaceName
        ? t("fix.fileElsewhere", { space: fix.spaceName })
        : undefined;
    case "create_kind":
      return fix.kindName
        ? t("fix.createKind", { kind: fix.kindName })
        : undefined;
    case "connect":
      return fix.provider
        ? t("fix.connect", { service: resolveServiceName(fix.provider) })
        : undefined;
    default:
      return undefined;
  }
}

/** The part of `proposals.revert` / `proposals.reopen`'s answer Undo reads. */
export interface UndoAnswer {
  success?: boolean;
  nothingReverted?: boolean;
  partialFailures?: readonly string[];
  skipped?: readonly unknown[];
  permanent?: unknown;
}

/** What the pod answered an Undo. */
export function undoReceipt(answer: UndoAnswer): Receipt {
  const t = receiptT();
  if (answer.nothingReverted) {
    return {
      title: t("undo.nothing"),
      description: t("undo.nothingHint"),
      tone: "default",
      undo: false,
    };
  }
  // `success: false` without `nothingReverted` is a partial revert: some of
  // it is still live (`proposals.revert`'s `stillLive`), the rest came back.
  const partly =
    answer.success === false ||
    (answer.partialFailures?.length ?? 0) > 0 ||
    (answer.skipped?.length ?? 0) > 0;
  const hint = partly ? t("undo.partlyHint") : t("undo.doneHint");
  return {
    title: partly ? t("undo.partly") : t("undo.done"),
    description: answer.permanent ? `${hint} ${t("undo.permanentHint")}` : hint,
    tone: partly ? "default" : "success",
    undo: false,
  };
}

/** An Undo that threw. */
export function undoFailureReceipt(err: DecisionError): Receipt {
  const t = receiptT();
  return {
    title: t("undo.failed"),
    description: typedDetail(err) ?? t("failed.hint"),
    tone: "danger",
    undo: false,
  };
}

/**
 * A batch approve's receipt, counted per ROW like the page shows them
 * (`summarizeBatch`): a row is approved when every request in it landed. The
 * rows that did not are listed on the page with the pod's reason; so are the
 * ones Approve all left out because each needs the person's input
 * (`needsInput`, decision d3bf0b7b). One line: N applied, M refused, K need
 * your input. A request that was no longer needed is said apart.
 */
export function batchApproveReceipt(outcome: {
  approved: number;
  failed: number;
  /** Ended with nothing applied: no longer needed. Neither other count. */
  notNeeded?: number;
  needsInput?: number;
  unmailed?: number;
}): Receipt {
  const t = receiptT();
  const { approved, failed } = outcome;
  const notNeeded = outcome.notNeeded ?? 0;
  const needsInput = outcome.needsInput ?? 0;
  const unmailed = outcome.unmailed ?? 0;
  const hints = [
    ...(failed > 0 ? [t("batchApprove.failedHint", { n: failed })] : []),
    ...(notNeeded > 0
      ? [t("batchApprove.notNeededHint", { n: notNeeded })]
      : []),
    ...(needsInput > 0
      ? [t("batchApprove.needsInputHint", { n: needsInput })]
      : []),
    ...(unmailed > 0 ? [t("batchApprove.unmailedHint", { n: unmailed })] : []),
  ];
  const description = hints.length > 0 ? hints.join(" ") : undefined;
  if (approved === 0) {
    const nothingFailed = failed === 0 && notNeeded > 0;
    return {
      title: nothingFailed ? t("approve.notNeeded") : t("batchApprove.none"),
      ...(description ? { description } : {}),
      tone: nothingFailed ? "default" : "danger",
      undo: false,
    };
  }
  if (failed === 0) {
    return {
      title: t("batchApprove.all", { n: approved }),
      ...(description ? { description } : {}),
      tone: "success",
      undo: false,
    };
  }
  return {
    title: t("batchApprove.some", { approved, picked: approved + failed }),
    ...(description ? { description } : {}),
    tone: "default",
    undo: false,
  };
}

/**
 * A batch reject's receipt, counted per ROW from the pod's answer
 * (`rejectedRows` over `rejectedIds`), not from the rows picked: a request
 * decided meanwhile is not counted.
 */
export function batchRejectReceipt(picked: number, rejected: number): Receipt {
  const t = receiptT();
  const left = picked - rejected;
  if (rejected === 0) {
    return {
      title: t("batchReject.none"),
      description: t("batchReject.notRejectedHint", { n: left }),
      tone: "default",
      undo: false,
    };
  }
  if (left === 0) {
    return {
      title: t("batchReject.all", { n: rejected }),
      tone: "default",
      undo: false,
    };
  }
  return {
    title: t("batchReject.some", { rejected, picked }),
    description: t("batchReject.notRejectedHint", { n: left }),
    tone: "default",
    undo: false,
  };
}

/**
 * Any other write of the decision pages that threw ("Keep this layout", an
 * "always" rule): the page's title, the pod's typed sentence or "Nothing
 * changed. Try again.", and it stays until closed.
 */
export function failureReceipt(title: string, err: DecisionError): Receipt {
  return {
    title,
    description: typedDetail(err) ?? receiptT()("failed.hint"),
    tone: "danger",
    undo: false,
  };
}

/** A batch decision that threw. */
export function batchFailureReceipt(
  verb: DecisionVerb,
  err: DecisionError
): Receipt {
  const t = receiptT();
  return {
    title:
      verb === "approve" ? t("batchApprove.failed") : t("batchReject.failed"),
    description: typedDetail(err) ?? t("failed.hint"),
    tone: "danger",
    undo: false,
  };
}
