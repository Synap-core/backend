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
import { useEffect, useRef } from "react";
import { receiptT } from "./copy";
import { typedDetail, type DecisionError } from "./decision-receipt";

/** The body for a write that threw: the pod's typed sentence, else the hint. */
export function writeRefusalDetail(err: DecisionError): string {
  return typedDetail(err) ?? receiptT()("failed.hint");
}

export function WriteRefusal({
  title,
  detail,
  focus = false,
}: {
  title: string;
  detail?: string | null;
  /**
   * Take focus when it appears: for an act whose busy button was disabled,
   * so the reader is put on the refusal, never left on nothing.
   */
  focus?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="alert"
      className="flex items-start gap-2 rounded-lg bg-status-down/10 px-3 py-2.5 text-[12.5px] ring-1 ring-inset ring-status-down/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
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
