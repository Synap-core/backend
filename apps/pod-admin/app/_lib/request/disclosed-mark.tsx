"use client";

/**
 * A request's state as ONE mark (its reason, "Can't be undone"): drawn by
 * the request page's why and by the decision bar (`decision-bar.tsx`).
 * Moved out of `ProposalReviewCard.tsx` with the bar (wave 7 slice 4).
 */

import Link from "next/link";
import { Popover, PopoverContent, PopoverTrigger } from "@heroui/react";
import type { LucideIcon } from "lucide-react";
import { toneMarkClass } from "../tone";
import type { ReviewMark } from "../../proposal/[id]/proposal-review-model";

/**
 * A state as ONE mark: colour + icon + a few words. Its sentence is disclosed
 * on press (a popover, so it reaches touch and keyboard, not only hover) —
 * never a chip with a paragraph beside it.
 */
export function DisclosedMark({
  mark,
  icon: Icon,
  door,
}: {
  mark: ReviewMark;
  icon: LucideIcon;
  /** The rule or setting behind it, where one can be opened. */
  door?: { label: string; href: string } | null;
}) {
  return (
    <Popover placement="bottom-start">
      <PopoverTrigger>
        <button
          type="button"
          data-review-mark={mark.label}
          aria-label={`${mark.label}: why`}
          className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium ring-1 ring-inset transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${toneMarkClass(mark.tone)}`}
        >
          <Icon aria-hidden className="h-3.5 w-3.5" strokeWidth={2} />
          {mark.label}
        </button>
      </PopoverTrigger>
      <PopoverContent className="max-w-[300px] items-start px-3 py-2">
        <p className="text-[12.5px] leading-relaxed text-foreground/80">
          {mark.sentence}
        </p>
        {door ? (
          <Link
            data-reason-door={door.href}
            href={door.href}
            className="mt-1 self-start text-[12.5px] font-medium rq-ink underline underline-offset-2"
          >
            {door.label}
          </Link>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
