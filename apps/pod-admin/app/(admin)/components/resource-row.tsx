"use client";

/**
 * `ResourceRow` — the canonical list-item used in every tab.
 *
 *   56px tall (`wrap`: at least 56px, primary line up to two lines),
 *   padding-x 12, hover bg-content2/50
 *   [icon 16px, foreground/40] [primary] [secondary] [status pill] [actions | ›]
 *
 * Click anywhere on the row except the actions slot triggers `onSelect`
 * (which a parent typically uses to open a side panel). The actions slot
 * handles its own click-stop so it doesn't bubble. A clickable row without
 * actions ends in a chevron — a cue, not a second control.
 *
 * The row is NOT a `role="button"`: a button's content is presentational to
 * a screen reader, so a link or a button inside it (a run's door in the
 * actions slot, an origin link in the subline) would be unreachable. Its
 * one keyboard and screen-reader control is the primary line, a real
 * `<button>`; a pointer click anywhere else on the row presses it too.
 *
 * Rows carry no border of their own: the list container draws the rules
 * with `divide-y divide-foreground/[0.05]`, so a row never needs to know
 * whether it is last.
 *
 * Skeleton, empty, and error states are sibling components so a list
 * surface can switch between them without bespoke layouts.
 */

import type { LucideIcon } from "lucide-react";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { Button } from "@heroui/react";
import { useId, type ReactNode, type MouseEvent } from "react";
import { StatusPill, type StatusMark } from "./status-pill";
import { useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

interface ResourceRowProps {
  /** The type's glyph; `leading` draws the row's own mark instead. */
  Icon?: LucideIcon;
  /** The object's own mark in the glyph's place (an agent's `AgentMark`). */
  leading?: ReactNode;
  /** The type's identity colour token (`objectMark(...).color`); none = quiet. */
  color?: string;
  primary: string;
  /** The line under it: words, or words holding a door (an origin link). */
  secondary?: ReactNode;
  /** Optional right-aligned status. Absent = healthy / no-op. */
  status?: StatusMark;
  /**
   * Read-only marks at the row's end (a holder stack). Unlike `actions` they
   * are not controls, so a clickable row keeps its chevron.
   */
  marks?: ReactNode;
  /** Optional click handler — called when the body (not actions) is clicked. */
  onSelect?: () => void;
  /** The row opens its own details in place: whether they show now. */
  expanded?: boolean;
  /** Optional actions slot (buttons or a popover trigger) at the row's end. */
  actions?: ReactNode;
  /**
   * Let a long primary line wrap to two lines instead of truncating, and the
   * row grow to fit. Off by default so every other list keeps its fixed 56px.
   * Below `sm` the status pill moves to its own line under the subline (a
   * state mark shows at every width) and the actions drop to their own line
   * under the text, so a phone row never squeezes the headline to a sliver.
   */
  wrap?: boolean;
  /**
   * With `wrap`, for a slot that can be wide (a run of chips): it sits on the
   * primary line's row while it fits, at every width, else drops under the
   * text and wraps within itself.
   */
  actionsFlow?: boolean;
}

export function ResourceRow({
  Icon,
  leading,
  color,
  primary,
  secondary,
  status,
  marks,
  onSelect,
  expanded,
  actions,
  wrap = false,
  actionsFlow = false,
}: ResourceRowProps) {
  const interactive = !!onSelect;
  // The primary button is described by the row's subline and its mark, so
  // a screen reader hears the whole row on the one control.
  const id = useId();
  const subId = secondary ? `${id}-sub` : null;
  const statusId = status ? `${id}-status` : null;
  const describedBy = [subId, statusId].filter(Boolean).join(" ") || undefined;

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (interactive && rowClickSelects(e.target, e.currentTarget)) onSelect?.();
  };

  return (
    <div
      onClick={interactive ? handleClick : undefined}
      className={[
        "group flex items-center gap-3 px-3",
        wrap ? "min-h-14 flex-wrap py-2" : "h-14",
        interactive
          ? "cursor-pointer transition-colors hover:bg-content2/50"
          : "",
      ].join(" ")}
    >
      {leading ??
        (Icon ? (
          <Icon
            className={`h-4 w-4 shrink-0 ${color ? "" : "text-foreground/40"}`}
            style={color ? { color } : undefined}
            strokeWidth={2}
            aria-hidden
          />
        ) : null)}

      <div
        className={`min-w-0 flex-1 flex flex-col ${actionsFlow ? "basis-32" : ""}`}
      >
        {interactive ? (
          <button
            type="button"
            aria-describedby={describedBy}
            aria-expanded={expanded}
            onClick={(e) => {
              e.stopPropagation();
              onSelect?.();
            }}
            className="block w-full min-w-0 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            <span
              className={`${wrap ? "line-clamp-2" : "block truncate"} type-caption font-medium text-foreground`}
            >
              {primary}
            </span>
          </button>
        ) : (
          <span
            className={`${wrap ? "line-clamp-2" : "truncate"} type-caption font-medium text-foreground`}
          >
            {primary}
          </span>
        )}
        {secondary && (
          <span
            id={subId ?? undefined}
            className="truncate type-meta text-foreground/65"
          >
            {secondary}
          </span>
        )}
        {/* A state mark shows at every width: below `sm` a wrapping row
            puts it on its own line under the subline, not beside it. */}
        {status && wrap && (
          <div className="mt-1 sm:hidden">
            <StatusPill {...status} />
          </div>
        )}
      </div>

      {status && (
        <div
          id={statusId ?? undefined}
          className={wrap ? "hidden shrink-0 sm:block" : "shrink-0"}
        >
          <StatusPill {...status} />
        </div>
      )}

      {marks && <div className="shrink-0">{marks}</div>}

      {actions && (
        <div
          className={
            actionsFlow
              ? "min-w-0 max-w-full pl-7"
              : wrap
                ? "shrink-0 basis-full pl-7 sm:basis-auto sm:pl-0"
                : "shrink-0"
          }
          // Stop click propagation so the actions menu doesn't trigger
          // the row's onSelect.
          onClick={(e) => e.stopPropagation()}
        >
          {actions}
        </div>
      )}
      {!actions && interactive && (
        <ChevronRight
          className="h-4 w-4 shrink-0 text-foreground/30 transition-colors group-hover:text-foreground/55"
          aria-hidden
        />
      )}
    </div>
  );
}

/** The controls of a row's own (a link in the subline, a button in the slot). */
const ROW_CONTROLS =
  "a,button,input,select,textarea,[role=button],[role=link],[role=switch],[role=menuitem]";

/**
 * Whether a pointer click on a row selects it: a click on the row's body
 * does; a click on a control of its own (the primary button, a link in the
 * subline, the actions slot) is that control's.
 */
export function rowClickSelects(
  target: EventTarget | null,
  row: EventTarget | null
): boolean {
  const el = target as { closest?: (sel: string) => unknown } | null;
  const control = el?.closest?.(ROW_CONTROLS) ?? null;
  return !control || control === row;
}

// ─── Standardized states ────────────────────────────────────────────

/** Marked busy: a screen reader and the page-timing runner know it still loads. */
export function ResourceRowSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div
      aria-busy="true"
      className="flex flex-col divide-y divide-foreground/[0.05]"
    >
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="flex h-14 items-center gap-3 px-3">
          <div className="h-4 w-4 shrink-0 rounded bg-foreground/10 shimmer-pulse" />
          <div className="flex flex-1 flex-col gap-1.5">
            <div className="h-2.5 w-1/3 rounded bg-foreground/10 shimmer-pulse" />
            <div className="h-2 w-1/4 rounded bg-foreground/[0.07] shimmer-pulse" />
          </div>
          <div className="h-5 w-16 shrink-0 rounded bg-foreground/[0.07] shimmer-pulse" />
        </div>
      ))}
    </div>
  );
}

export function ResourceRowEmpty({
  message = "Nothing here yet.",
}: {
  message?: ReactNode;
}) {
  return (
    <p className="px-3 py-8 text-center type-meta text-foreground/65">
      {message}
    </p>
  );
}

/**
 * THE failed read (founder, 16 Dec): an inline banner, the words on the left
 * and Retry on the right. `compact` is the same thing inside a row or a card:
 * one small line, no box. `message` is readable words (a catalog sentence or
 * `personError`), never a raw `error.message`. No `onRetry` = a refusal with
 * nothing to press. Every page draws this one; the tripwire
 * `no-hand-rolled-failed-read` refuses a second layout.
 */
export function ResourceRowError({
  message,
  hint,
  onRetry,
  retrying = false,
  compact = false,
}: {
  message: ReactNode;
  /** Under the message: what failed, in quieter words. */
  hint?: ReactNode;
  onRetry?: () => void;
  /** The read is running again: Retry shows it. */
  retrying?: boolean;
  compact?: boolean;
}) {
  const t = useT(CATALOGS);
  if (compact) {
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2 type-meta text-status-down">
        {/* A failed read is announced when it appears, not only drawn. */}
        <span role="alert">{message}</span>
        {hint}
        {onRetry && (
          <Button
            size="sm"
            variant="light"
            radius="md"
            className="h-7 min-w-0 px-2"
            isLoading={retrying}
            onPress={onRetry}
          >
            {t("retry")}
          </Button>
        )}
      </span>
    );
  }
  return (
    <div className="flex items-center gap-3 rounded-medium bg-status-down/[0.06] px-3 py-2.5 ring-1 ring-inset ring-status-down/30">
      <AlertTriangle
        className="h-3.5 w-3.5 shrink-0 text-status-down"
        strokeWidth={2}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p role="alert" className="type-meta font-medium text-status-down">
          {message}
        </p>
        {hint}
      </div>
      {onRetry && (
        <Button
          size="sm"
          variant="flat"
          radius="md"
          className="shrink-0"
          isLoading={retrying}
          onPress={onRetry}
        >
          {t("retry")}
        </Button>
      )}
    </div>
  );
}
