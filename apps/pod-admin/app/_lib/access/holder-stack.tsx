"use client";

/**
 * Who holds something, as an avatar stack (founder's UI polish rules, 10 Dec
 * 2026: "an avatar stack says who"): up to `max` marks side by side, then
 * "+N". An agent is its service mark or its initials (the AI tile for a
 * person's Synap AI), a person their initials, the same
 * marks the provenance chips draw (`provenance-chips.tsx`), so an agent or a
 * person looks the same here as everywhere else. Each name is the mark's
 * tooltip; the whole stack is named for assistive tech by the caller. A mark
 * with an `href` is a door to its holder's page, above a card's own link.
 */

import Link from "next/link";

import { AgentMark, PersonAvatar } from "../object/provenance-chips";

export interface StackHolder {
  readonly id: string;
  readonly name: string;
  readonly kind: "agent" | "person";
  /** A person's own Synap AI: drawn as the AI tile. */
  readonly ai?: boolean;
  /** Their page. */
  readonly href?: string;
}

/** The holders drawn, and how many more there are. */
export function stackOf<H>(holders: readonly H[], max: number) {
  return {
    shown: holders.slice(0, max),
    more: Math.max(0, holders.length - max),
  };
}

export function HolderStack({
  holders,
  max = 4,
  label,
}: {
  holders: readonly StackHolder[];
  max?: number;
  /** What the stack says to assistive tech ("6 agents"). */
  label: string;
}) {
  if (holders.length === 0) return null;
  const { shown, more } = stackOf(holders, max);
  // An image's children are not reachable: with doors in it, it is a group.
  const doors = shown.some((h) => h.href);
  return (
    // Side by side, never overlapped: an initials tile half under its
    // neighbour is unreadable (review W3, must 1).
    <span
      role={doors ? "group" : "img"}
      aria-label={label}
      className="inline-flex items-center gap-0.5"
    >
      {shown.map((h) => {
        const mark =
          h.kind === "agent" ? (
            <AgentMark name={h.name} ai={h.ai === true} />
          ) : (
            <PersonAvatar name={h.name} />
          );
        return h.href ? (
          <Link
            key={h.id}
            href={h.href}
            title={h.name}
            aria-label={h.name}
            onClick={(e) => e.stopPropagation()}
            className="relative z-10 inline-flex rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {mark}
          </Link>
        ) : (
          <span key={h.id} title={h.name} className="inline-flex">
            {mark}
          </span>
        );
      })}
      {more > 0 ? (
        <span
          aria-hidden
          className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] bg-foreground/10 px-1 text-[9px] font-semibold text-foreground/75"
        >
          +{more}
        </span>
      ) : null}
    </span>
  );
}
