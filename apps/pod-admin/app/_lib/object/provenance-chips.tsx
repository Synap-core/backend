"use client";

/**
 * Provenance chips — who, where and when, as one line of chips, each a door
 * to its own page when it names an object (ui-composition §3: provenance is a
 * door, not a caption).
 *
 * Extracted from the proposal review's provenance line
 * (`app/proposal/[id]/ProposalReviewCard.tsx`, lane pa-review2) so the
 * session page draws the same chips rather than a second set; that file keeps
 * its local copies until it switches to these.
 */

import type { ReactNode } from "react";
import { resolveServiceMark } from "@synap-core/types/service-marks";
import type { Exit } from "../../../lib/open-in";
import {
  externalProps,
  rowHref,
  useAppOpenAttempt,
  usePlacedExit,
} from "../../../lib/exit-link";

const PILL =
  "inline-flex h-7 max-w-full items-center gap-1.5 rounded-full bg-foreground/[0.04] px-2.5 text-[12.5px] text-foreground/80 ring-1 ring-inset ring-foreground/10";
const PILL_DOOR =
  "transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
/**
 * The accented door: the one chip on a row that opens the WORK (a request's
 * session), set apart from who and when (founder, 29 Nov 2026: "all the chips
 * are similar … create priority on the chips").
 */
const PILL_ACCENT =
  "inline-flex h-7 max-w-full items-center gap-1.5 rounded-full bg-primary/[0.08] px-2.5 text-[12.5px] text-primary ring-1 ring-inset ring-primary/25";
const PILL_ACCENT_DOOR =
  "transition-colors hover:bg-primary/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/**
 * One provenance chip. With an exit it is a door to that object's own page
 * (or, on a phone that cannot follow it, the console page covering it);
 * without one — or when this device has nowhere to send it — it is a mark.
 */
export function Pill({
  exit,
  title,
  accent = false,
  children,
}: {
  exit?: Exit;
  title?: string;
  /** The row's one accented door (a request's session). */
  accent?: boolean;
  children: ReactNode;
}) {
  const base = accent ? PILL_ACCENT : PILL;
  const door = accent ? PILL_ACCENT_DOOR : PILL_DOOR;
  if (!exit) {
    return (
      <span className={base} title={title}>
        {children}
      </span>
    );
  }
  return (
    <DoorPill exit={exit} title={title} base={base} door={door}>
      {children}
    </DoorPill>
  );
}

function DoorPill({
  exit,
  title,
  base,
  door,
  children,
}: {
  exit: Exit;
  title?: string;
  base: string;
  door: string;
  children: ReactNode;
}) {
  const placed = usePlacedExit(exit);
  const open = useAppOpenAttempt(placed);
  const href = rowHref(placed);
  if (href === null) {
    return (
      <span className={base} title={title}>
        {children}
      </span>
    );
  }
  return (
    <>
      <a
        href={href}
        {...externalProps(href)}
        onClick={open.onOpen}
        title={title}
        className={`${base} ${door}`}
      >
        {children}
      </a>
      {open.offer}
    </>
  );
}

const SEGMENT =
  "inline-flex h-full min-w-0 items-center gap-1.5 px-2.5 first:rounded-l-full last:rounded-r-full";

/**
 * One segment of a split pill: a door when it has an exit the device can
 * follow, else a mark. Same placement rules as a pill.
 */
function PillSegment({ exit, children }: { exit?: Exit; children: ReactNode }) {
  if (!exit) return <span className={SEGMENT}>{children}</span>;
  return <DoorSegment exit={exit}>{children}</DoorSegment>;
}

function DoorSegment({ exit, children }: { exit: Exit; children: ReactNode }) {
  const placed = usePlacedExit(exit);
  const open = useAppOpenAttempt(placed);
  const href = rowHref(placed);
  if (href === null) return <span className={SEGMENT}>{children}</span>;
  return (
    <>
      <a
        href={href}
        {...externalProps(href)}
        onClick={open.onOpen}
        className={`${SEGMENT} ${PILL_DOOR}`}
      >
        {children}
      </a>
      {open.offer}
    </>
  );
}

/**
 * Two facts that read as ONE: "Claude (Web) | for Antoine Servant" — who acts
 * and for whom, in one pill with a hairline between, each segment its own
 * door (founder, 29 Nov 2026: "the agent … along with the user it is for …
 * merged into … a dual chip").
 */
export function SplitPill({
  parts,
  label,
}: {
  parts: ReadonlyArray<{ key: string; exit?: Exit; children: ReactNode }>;
  /** The group's accessible name. */
  label?: string;
}) {
  return (
    <span
      role="group"
      aria-label={label}
      data-split-pill=""
      className="inline-flex h-7 max-w-full items-center divide-x divide-foreground/10 rounded-full bg-foreground/[0.04] text-[12.5px] text-foreground/80 ring-1 ring-inset ring-foreground/10"
    >
      {parts.map((part) => (
        <PillSegment key={part.key} exit={part.exit}>
          {part.children}
        </PillSegment>
      ))}
    </span>
  );
}

/** The agent's service mark (the registry's glyph; neutral when it has none). */
export function AgentMark({ name }: { name: string }) {
  const mark = resolveServiceMark(name, "mono");
  return (
    <span
      aria-hidden
      className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-foreground/10 text-foreground/80"
    >
      <svg viewBox="0 0 24 24" className="h-3 w-3" fill={mark.fill}>
        <path d={mark.path} fillRule={mark.fillRule} />
      </svg>
    </span>
  );
}

export function PersonAvatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-primary/15 text-[9px] font-semibold text-primary"
    >
      {initials(name)}
    </span>
  );
}

/** "Antoine Servant" → "AS"; one word → its first two letters. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0]}${words[words.length - 1]![0]}`.toUpperCase();
}
