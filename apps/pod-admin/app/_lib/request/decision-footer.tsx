"use client";

/**
 * THE DECISION BAR of every request (an agent's ask, a proposal): the
 * story's own footer (`RequestStoryView` `footer`), pinned by its host to
 * the bottom of the scroll box, on the card's own surface. It holds the verbs
 * (or what was decided) and, for an ask, what refusing does. Nothing else
 * (founder, 17 Nov 2026, on a phone: "everything except the buttons" goes):
 * who decides is the head's "for you", and "recorded in the Audit log" is
 * said once the decision is made, in its outcome (`RecordedInAuditLog`).
 *
 * One component for both kinds of request (UX review M1 / M2): before it, a
 * proposal's bar sat inside Now and cut the rail, and an ask had none.
 */

import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { navItem } from "../../../lib/console-nav";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { proposalPageT } from "../../proposal/[id]/copy";
import { STORY_FOOTER } from "./request-story-view";

/**
 * The decision bar pinned to the window's bottom on a receiver card's page
 * (`ReceiverShell` with `pinsBar`, its `CardBody` at `px-7`): the verbs stay
 * in reach under a long review (a 106-record capture read 34,545 px). It
 * spans the card body's padding, on the card's own surface (`STORY_FOOTER`'s
 * `bg-content1`), so nothing scrolls visibly beneath it and it never runs
 * past the card's edge. Pass it, with `sticky`, as `DecisionFooter`'s
 * `className`. One spelling for every Review page that draws the bar: a
 * proposal, an access request.
 */
export const DECISION_BAR_PIN = "bottom-0 -mx-7 px-7 py-3";

/**
 * One size for every verb in a decision bar: HeroUI's default size with the
 * 44px touch target, the primary filled, the others bordered. A secondary
 * verb drawn smaller than the primary reads as a different kind of control
 * (founder, 29 Nov 2026: "three buttons are different size").
 */
export const DECISION_VERB = "min-h-11 px-3 sm:px-4";

/**
 * Where a control's verbs go: the bar's verb row, when a host draws the bar.
 * A control whose verb needs its own state (an ask's Give, holding the
 * picked secret and how long) draws it through `InDecisionBar`; it lands in
 * the bar, beside Refuse, and stays wired to its control.
 */
export const DecisionBarSlot = createContext<HTMLElement | null>(null);

/** The control's verb row: in the decision bar when there is one, else in place. */
export function InDecisionBar({ children }: { children: ReactNode }) {
  const slot = useContext(DecisionBarSlot);
  const row = (
    <div data-review-verbs="" className="flex flex-wrap items-center gap-2">
      {children}
    </div>
  );
  return slot ? createPortal(row, slot) : row;
}

/**
 * "Recorded in the Audit log", the log a door for an admin: said in a
 * decided request's outcome, never in the bar before the decision.
 */
export function RecordedInAuditLog() {
  const role = useConsoleRole();
  const audit = navItem("audit");
  const t = proposalPageT();
  // A member has no door to the admin-only Audit log, and "Audit log" is not
  // their word: they read that the decision is in "Activity", as plain text.
  return (
    <span data-recorded-in="audit" className="text-[12px] text-foreground/70">
      {role === "admin" ? (
        <>
          {t("decide.recorded")}{" "}
          <a
            href={audit.href}
            className="underline decoration-foreground/30 underline-offset-2 hover:text-foreground hover:decoration-foreground/70"
          >
            {audit.label}
          </a>
        </>
      ) : (
        t("decide.recordedMember")
      )}
    </span>
  );
}

export function DecisionFooter({
  verbs,
  consequence,
  verbsSlot,
  className = "",
}: {
  /** The verbs, or what was decided. */
  verbs?: ReactNode;
  /** What refusing does, one sentence (an ask's; a proposal's says it in its Reject step). */
  consequence?: ReactNode;
  /** Where a control draws its own verb row (`InDecisionBar`), before `verbs`. */
  verbsSlot?: (el: HTMLDivElement | null) => void;
  /** The host's pin (its `bottom`, bleed and padding). */
  className?: string;
}) {
  return (
    <div data-review-decision="" className={`${STORY_FOOTER} ${className}`}>
      {verbsSlot && <div ref={verbsSlot} className="contents" />}
      {verbs}
      {consequence && (
        <p data-review-refusing="" className="text-[12.5px] text-foreground/80">
          {consequence}
        </p>
      )}
    </div>
  );
}
