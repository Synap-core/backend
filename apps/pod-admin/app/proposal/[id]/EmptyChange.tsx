"use client";

/**
 * A waiting request whose change its object's page cannot draw (review
 * 0d30741a, must-fix 1: Approve and Reject were offered over an empty
 * change view, so the person approved blind). In place of the change and
 * the bar: one sentence, the fields it changes by name (the pod's own
 * `review.changes` labels), and one door to the request's own page, where
 * it is read whole. Never Approve over nothing, on the object or on the
 * request's own page (`onItsPage`: no door back to the page it is on). That
 * page offers Reject alone beside it (`DecisionBar`'s `rejectOnly`): turning
 * down what nobody can read is safe, and nothing waits with no way out.
 */

import Link from "next/link";
import { proposalPageT } from "./copy";
import { requestDetailsHref } from "./ProposedFrame";
import type { ProposalChangeInput } from "./proposal-review-model";

/** The names of the fields a request changes, each once, in its order. */
export function changedFieldLabels(
  changes: readonly ProposalChangeInput[] | undefined
): string[] {
  const seen = new Set<string>();
  for (const change of changes ?? []) {
    const label = change.label?.trim();
    if (label) seen.add(label);
  }
  return [...seen];
}

export function EmptyChange({
  proposalId,
  changes,
  onItsPage = false,
}: {
  proposalId: string;
  changes: readonly ProposalChangeInput[] | undefined;
  /** Drawn on the request's own page: its door would lead here. */
  onItsPage?: boolean;
}) {
  const t = proposalPageT();
  const labels = changedFieldLabels(changes);
  return (
    <div
      data-empty-change=""
      className="flex min-w-0 flex-col gap-1 text-[length:var(--synap-text-sm)] text-foreground/80"
    >
      <p>{t("emptyChange.text")}</p>
      {labels.length > 0 && (
        <p data-empty-change-fields="">
          {t("emptyChange.fields", { fields: labels.join(", ") })}
        </p>
      )}
      {!onItsPage && (
        <Link
          data-empty-change-door=""
          href={requestDetailsHref(proposalId)}
          className="self-start font-medium rq-ink underline underline-offset-2"
        >
          {t("emptyChange.door")}
        </Link>
      )}
    </div>
  );
}
