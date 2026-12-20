"use client";

/**
 * The ONE line a waiting change carries when its object's own view draws it
 * (`changeInViewOf`), just above the decision bar (founder, 7 Dec 2026: the
 * request drawn on the object was too much and repeated itself; its
 * metadata is one line, never chips and sections):
 *
 *   who asked · when · when it ends unanswered · the reason's mark ·
 *   their note, folded
 *
 * The object itself, with the change marked in it, is the page; this line
 * only says whose change it is. Who asked is the asker's name as the pod
 * resolved it (`proposalRequesterParts`); the reason is the request's one
 * mark (its sentence on press, `DisclosedMark`); the note opens in place.
 */

import type { ReactNode } from "react";
import { formatRelative } from "@synap-core/types/value-format";
import { useConsoleLocale } from "../../../../lib/i18n/locale-provider";
import { proposalPageT } from "../../../proposal/[id]/copy";

/** The quiet dot between a line's parts: this line's and the decided line's. */
export function Dot() {
  return (
    <span aria-hidden className="text-foreground/40">
      ·
    </span>
  );
}

export function ChangeLine({
  who,
  at,
  ends = null,
  reason,
  note,
}: {
  /** The asker's name (an agent, an app, a person); null when unknown. */
  who: string | null;
  /** When it was asked. */
  at: string | null;
  /** "Ends 29 Dec if nobody decides" (`requestEndsLine`); null when it does not end. */
  ends?: string | null;
  /** The reason's one mark, when the request carries one. */
  reason: ReactNode;
  /** The asker's own words, as theirs. */
  note: string | null;
}) {
  const t = proposalPageT();
  const locale = useConsoleLocale();
  // In the reader's language, as the decided line says its age.
  const when = at ? formatRelative(at, Date.now(), { locale }) : "";
  return (
    <div
      data-change-line=""
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[length:var(--synap-text-xs)] text-foreground/70"
    >
      {who && (
        <span data-change-who="" className="font-medium text-foreground">
          {who}
        </span>
      )}
      {who && when && <Dot />}
      {when && <span>{when}</span>}
      {ends && (who || when) && <Dot />}
      {ends && <span data-change-ends="">{ends}</span>}
      {reason}
      {note && (
        <details data-change-note="" className="min-w-0 open:basis-full">
          <summary className="cursor-pointer underline decoration-foreground/20 underline-offset-2 hover:text-foreground">
            {t("review.note")}
          </summary>
          {/* An indented quote, never a side stripe. */}
          <p className="mt-1 whitespace-pre-line pl-3 leading-relaxed text-foreground/80">
            {note}
          </p>
        </details>
      )}
    </div>
  );
}
