"use client";

/**
 * A waiting request whose change its object's page cannot draw (review
 * 0d30741a, must-fix 1: Approve and Reject were offered over an empty
 * change view, so the person approved blind). In place of the change and
 * the bar: one sentence, the fields it changes, before and after (the
 * shared field reading), and one door to the request's own page, where
 * it is read whole. Never Approve over nothing, on the object or on the
 * request's own page (`onItsPage`: no door back to the page it is on). That
 * page offers Reject alone beside it (`DecisionBar`'s `rejectOnly`): turning
 * down what nobody can read is safe, and nothing waits with no way out.
 */

import Link from "next/link";
import { proposalPageT } from "./copy";
import { requestDetailsHref } from "./ProposedFrame";
import {
  groupLines,
  type FieldsView,
} from "@synap-core/types/proposals/readings";

export function EmptyChange({
  proposalId,
  fields,
  onItsPage = false,
}: {
  proposalId: string;
  /** The request's fields; null when the pod sent none. */
  fields: FieldsView | null;
  /** Drawn on the request's own page: its door would lead here. */
  onItsPage?: boolean;
}) {
  const t = proposalPageT();
  const lines = fields ? groupLines(fields) : [];
  return (
    <div
      data-empty-change=""
      className="flex min-w-0 flex-col gap-1 text-[length:var(--synap-text-sm)] text-foreground/80"
    >
      <p>{t("emptyChange.text")}</p>
      {lines.length > 0 && (
        <p data-empty-change-fields="">
          {t("emptyChange.fields", { fields: lines.join("; ") })}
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
