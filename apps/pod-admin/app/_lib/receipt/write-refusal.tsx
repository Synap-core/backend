"use client";

/**
 * A refused or failed write on an object still on screen, said ON the object
 * until the person acts again (rule feedback-and-forms §1: "a refusal on an
 * object still on screen stays on the object"; web has no `WriteRefusal`
 * yet, pod admin's is this). Never a toast that folds by itself.
 *
 * The title is ours; the body is the caller's words for a typed refusal
 * (`handOffRefusalWords`, `typedDetail`), else "Nothing changed. Try again."
 * (`writeRefusalDetail`). Never a raw exception.
 */

import { CircleAlert } from "lucide-react";
import { receiptT } from "./copy";
import { typedDetail, type DecisionError } from "./decision-receipt";

/** The body for a write that threw: the pod's typed sentence, else the hint. */
export function writeRefusalDetail(err: DecisionError): string {
  return typedDetail(err) ?? receiptT()("failed.hint");
}

export function WriteRefusal({
  title,
  detail,
}: {
  title: string;
  detail?: string | null;
}) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-lg bg-status-down/10 px-3 py-2.5 text-[12.5px] ring-1 ring-inset ring-status-down/25"
      data-write-refusal=""
    >
      <CircleAlert
        aria-hidden
        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-down"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="font-medium text-status-down">{title}</p>
        {detail && <p className="text-foreground/75">{detail}</p>}
      </div>
    </div>
  );
}
