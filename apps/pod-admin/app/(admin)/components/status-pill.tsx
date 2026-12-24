"use client";

/**
 * `StatusPill` — single source of truth for the four-state status palette
 * used everywhere a row, card, or chip needs to convey health.
 *
 *   • healthy — sage   (success)
 *   • stale   — orange (warning) — expiring soon, behind, overdue
 *   • down    — clay   (danger)  — expired, failed, disconnected
 *   • unknown — grey   (default-500) — no signal yet
 *
 * The colours are the ochre token SSOT's, per mode (tailwind.config.ts).
 *
 * Renders as a HeroUI Chip (size sm, radius sm, variant flat) so the
 * concentric radius rule (pane 24 → card 16 → inner 8) holds inside any
 * card. A leading SVG dot stays the same size (8px) regardless of label;
 * an `icon` takes the dot's place where the state has a glyph of its own
 * (a session's Drafted mark), in the same tone.
 *
 * Status colors are NEVER decorative. Healthy is QUIET (`quiet`): a small
 * dot and, when there is one, its time ("2 min ago"), never a word on the
 * face — the word is kept for assistive tech and the tooltip. A word is drawn
 * only for the exception (Expiring, Revoked, Failing, Paused…).
 */

import { Chip } from "@heroui/react";
import type { LucideIcon } from "lucide-react";

export type StatusKind = "healthy" | "stale" | "down" | "unknown";

/** A state as a row or header carries it. */
export interface StatusMark {
  kind: StatusKind;
  label: string;
  /** A glyph instead of the dot. */
  icon?: LucideIcon;
  /** Healthy: draw the dot (and `time`) only; `label` stays unseen. */
  quiet?: boolean;
  /** Beside a quiet dot: when it was last seen, used or synced. */
  time?: string | null;
}

interface StatusPillProps extends StatusMark {
  className?: string;
}

const palette: Record<
  StatusKind,
  { dot: string; text: string; bg: string; ring: string }
> = {
  healthy: {
    dot: "bg-status-healthy",
    text: "text-status-healthy",
    bg: "bg-status-healthy/10",
    ring: "ring-status-healthy/30",
  },
  stale: {
    dot: "bg-status-stale",
    text: "text-status-stale",
    bg: "bg-status-stale/10",
    ring: "ring-status-stale/30",
  },
  down: {
    dot: "bg-status-down",
    text: "text-status-down",
    bg: "bg-status-down/10",
    ring: "ring-status-down/30",
  },
  unknown: {
    dot: "bg-status-unknown",
    text: "text-foreground/65",
    bg: "bg-foreground/5",
    ring: "ring-foreground/10",
  },
};

export function StatusPill({
  kind,
  label,
  icon: Icon,
  quiet = false,
  time = null,
  className,
}: StatusPillProps) {
  if (quiet)
    return (
      <span
        data-status-quiet={kind}
        className={`inline-flex shrink-0 items-center gap-1 ${className ?? ""}`}
      >
        <StatusDot kind={kind} label={label} />
        {time ? (
          <span className="tabular text-[11.5px] text-foreground/65">
            {time}
          </span>
        ) : null}
      </span>
    );
  const p = palette[kind];
  return (
    <Chip
      size="sm"
      radius="sm"
      variant="flat"
      className={[
        "font-medium tabular",
        p.bg,
        p.text,
        "ring-1 ring-inset",
        p.ring,
        className ?? "",
      ].join(" ")}
      startContent={
        Icon ? (
          <Icon
            aria-hidden
            className="ml-1 mr-0.5 h-3 w-3"
            strokeWidth={2.25}
          />
        ) : (
          <span
            aria-hidden
            className={[
              "ml-1 mr-1 inline-block h-1.5 w-1.5 rounded-full",
              p.dot,
            ].join(" ")}
          />
        )
      }
    >
      {label}
    </Chip>
  );
}

/**
 * The pill's dot alone, for a dense list (Display's sidebar tree): the same
 * tone, its words kept for assistive tech and as a tooltip.
 */
export function StatusDot({
  kind,
  label,
}: {
  kind: StatusKind;
  label: string;
}) {
  return (
    <span
      title={label}
      className="inline-flex h-3 w-3 shrink-0 items-center justify-center"
    >
      <span
        aria-hidden
        className={`inline-block h-1.5 w-1.5 rounded-full ${palette[kind].dot}`}
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}
