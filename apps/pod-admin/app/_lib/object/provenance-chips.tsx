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
import { Sparkles } from "lucide-react";
import {
  GENERIC_SERVICE_PATH,
  resolveServiceMark,
} from "@synap-core/types/service-marks";
import type { Exit } from "../../../lib/open-in";
import { externalProps } from "../../../lib/exit-link";

const PILL =
  "inline-flex h-7 max-w-full items-center gap-1.5 rounded-full bg-foreground/[0.04] px-2.5 type-meta text-foreground/80 ring-1 ring-inset ring-foreground/10";
const PILL_DOOR =
  "transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
/**
 * The accented door: the one chip on a row that opens the WORK (a request's
 * session), set apart from who and when (founder, 29 Nov 2026: "all the chips
 * are similar … create priority on the chips").
 */
const PILL_ACCENT =
  "inline-flex h-7 max-w-full items-center gap-1.5 rounded-full bg-primary/[0.08] px-2.5 type-meta text-primary ring-1 ring-inset ring-primary/25";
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
  const href = exit.href;
  return (
    <a
      href={href}
      {...externalProps(href)}
      title={title}
      className={`${base} ${door}`}
    >
      {children}
    </a>
  );
}

const SEGMENT =
  "inline-flex h-full min-w-0 items-center gap-1.5 px-2.5 first:rounded-l-full last:rounded-r-full";

/**
 * One segment of a split pill: a door when it has an exit, else a mark.
 */
function PillSegment({ exit, children }: { exit?: Exit; children: ReactNode }) {
  if (!exit) return <span className={SEGMENT}>{children}</span>;
  return <DoorSegment exit={exit}>{children}</DoorSegment>;
}

function DoorSegment({ exit, children }: { exit: Exit; children: ReactNode }) {
  const href = exit.href;
  return (
    <a
      href={href}
      {...externalProps(href)}
      className={`${SEGMENT} ${PILL_DOOR}`}
    >
      {children}
    </a>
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
      className="inline-flex h-7 max-w-full items-center divide-x divide-foreground/10 rounded-full bg-foreground/[0.04] type-meta text-foreground/80 ring-1 ring-inset ring-foreground/10"
    >
      {parts.map((part) => (
        <PillSegment key={part.key} exit={part.exit}>
          {part.children}
        </PillSegment>
      ))}
    </span>
  );
}

/** The agent mark's sizes: a chip's (xs), a list row's (sm), a page header's (lg). */
const AGENT_MARK_SIZE = {
  xs: { box: "h-[18px] w-[18px] rounded-[5px] text-[8.5px]", glyph: "h-3 w-3" },
  sm: { box: "h-7 w-7 rounded-md type-label", glyph: "h-3.5 w-3.5" },
  lg: { box: "h-11 w-11 rounded-lg type-body", glyph: "h-5 w-5" },
} as const;

/**
 * THE agent's mark, everywhere an agent is drawn (a provenance chip, a holder
 * stack, a row on Agents, its page's header): one object, one look (polish
 * rule 2). A service the registry draws a glyph for wears it; any other
 * agent its fixed initials, read from its name (never a generic glyph). A person's
 * Synap AI (`ai`) is the AI tile: the sparkles in the AI colour.
 */
export function AgentMark({
  name,
  size = "xs",
  ai = false,
}: {
  name: string;
  size?: keyof typeof AGENT_MARK_SIZE;
  /** A person's Synap AI: the AI tile. */
  ai?: boolean;
}) {
  const box = AGENT_MARK_SIZE[size];
  const base = `flex shrink-0 items-center justify-center font-semibold ${box.box}`;
  if (ai)
    return (
      <span
        aria-hidden
        data-agent-mark="ai"
        className={base}
        style={{
          backgroundColor: "var(--synap-ai-light)",
          color: "var(--synap-ai)",
        }}
      >
        <Sparkles className={box.glyph} strokeWidth={2} />
      </span>
    );
  const mark = resolveServiceMark(name, "mono");
  // No glyph of its own (an unknown service, or a known one the registry
  // draws no mark for): its initials, never the neutral placeholder.
  if (!mark.known || mark.path === GENERIC_SERVICE_PATH)
    return (
      <span
        aria-hidden
        data-agent-mark="initials"
        className={`${base} bg-foreground/10 text-foreground/80`}
      >
        {initials(name)}
      </span>
    );
  return (
    <span
      aria-hidden
      data-agent-mark="service"
      className={`${base} bg-foreground/10 text-foreground/80`}
    >
      <svg viewBox="0 0 24 24" className={box.glyph} fill={mark.fill}>
        <path d={mark.path} fillRule={mark.fillRule} />
      </svg>
    </span>
  );
}

/** A person's sizes: a chip's (xs), a list row's (sm, the agent mark's). */
const PERSON_SIZE = {
  xs: "h-[18px] w-[18px] text-[9px]",
  sm: "h-7 w-7 type-label",
} as const;

export function PersonAvatar({
  name,
  size = "xs",
}: {
  name: string;
  size?: keyof typeof PERSON_SIZE;
}) {
  return (
    <span
      aria-hidden
      data-person-avatar=""
      className={`flex shrink-0 items-center justify-center rounded-full bg-primary/15 font-semibold text-primary ${PERSON_SIZE[size]}`}
    >
      {initials(name)}
    </span>
  );
}

/**
 * "Antoine Servant" → "AS"; one word → its first two letters. Bracketed parts
 * and signs are passed over ("Claude (Web)" → "CL"), unless nothing is left.
 */
export function initials(name: string): string {
  const split = (text: string) => text.split(/\s+/).filter(Boolean);
  const plain = split(
    name
      .replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, " ")
      .replace(/[^\p{L}\p{M}\p{N}\s]/gu, "")
  );
  const words = plain.length > 0 ? plain : split(name);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0]}${words[words.length - 1]![0]}`.toUpperCase();
}
