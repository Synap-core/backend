"use client";

/**
 * The host's WINDOW controls over a page cell (`page-window.ts`): drawn by
 * the host, never by the cell, so they work while the frame loads, fails or
 * never starts (Close and Home always reach the person). Laid over the
 * frame's top edge at fixed sizes (`WINDOW_*_PX`), the rest of the row left
 * to the frame (`pointer-events-none` between the two ends): the cell pads
 * its own header by `hostInset`, so the person sees one header.
 *
 * They come first in the DOM, so Tab reaches the window's controls before
 * the cell's own.
 */

import type { ReactNode } from "react";
import { Button } from "@heroui/react";
import type { LucideIcon } from "lucide-react";

/** One icon control: a named, 32 px square button (`WINDOW_BUTTON_PX`). */
export function WindowButton({
  label,
  Icon,
  onPress,
}: {
  label: string;
  Icon: LucideIcon;
  onPress: () => void;
}) {
  return (
    <Button
      isIconOnly
      size="sm"
      variant="light"
      radius="full"
      aria-label={label}
      title={label}
      onPress={onPress}
      className="bg-background/80 backdrop-blur-sm"
    >
      <Icon aria-hidden className="h-4 w-4" />
    </Button>
  );
}

/** The two ends of the overlay, each in the order given. */
export function WindowControls({
  label,
  start,
  end,
}: {
  /** The group's name ("Window"), for assistive technology. */
  label: string;
  start: readonly ReactNode[];
  end: readonly ReactNode[];
}) {
  return (
    <div
      role="group"
      aria-label={label}
      data-window-controls=""
      className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between p-2"
    >
      <div className="pointer-events-auto flex items-center gap-1">{start}</div>
      <div className="pointer-events-auto flex items-center gap-1">{end}</div>
    </div>
  );
}
