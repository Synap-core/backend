"use client";

/**
 * A list page's item drawn as a card, for the gallery side of its
 * `ViewSwitch` (Tools, Display): the item's glyph and name, a chip naming
 * what it is, two lines of description, then a foot (a status mark, where
 * it lives). It is the item's IDENTITY card, pod admin chrome: what the item
 * looks like when drawn is its own page's business (a cell runs in its
 * frame there), never re-drawn here.
 *
 * The whole card is ONE door to `href`: the name is the link, stretched over
 * the card. `actions` (a menu, a Change button) sit above the stretched link
 * and stay their own controls; nothing nests a button inside the link.
 */
import { Chip } from "@heroui/react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

/** The gallery's grid: one column on a phone, up to three at wide windows. */
export const GALLERY_GRID =
  "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3";

export function GalleryCard({
  href,
  Icon,
  title,
  chip,
  description,
  foot,
  actions,
  preview,
}: {
  /** The item's own page; absent = the card is not a door (no page yet). */
  href?: string;
  Icon: LucideIcon;
  title: string;
  /** What it is, in a word ("Built-in", "Kanban"). */
  chip?: string;
  /** Up to two lines; omitted, the card has no description line. */
  description?: ReactNode;
  /** The foot line: a `StatusPill`, where it lives. */
  foot?: ReactNode;
  actions?: ReactNode;
  /**
   * A picture of what the item draws, above its name (Display's looks and
   * cells): never a control, the card's one door still covers it.
   */
  preview?: ReactNode;
}) {
  return (
    <div
      className={[
        "group relative flex flex-col gap-2 rounded-2xl p-4",
        "bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10",
        href
          ? "transition-colors hover:bg-foreground/[0.07] has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-primary/40"
          : "",
      ].join(" ")}
    >
      {preview}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.06] text-foreground/70">
            <Icon size={14} aria-hidden />
          </span>
          {href ? (
            <Link
              href={href}
              // Many cards at once, and every prefetch is a gate run in
              // `proxy.ts` (the catalog tab's lesson): pages read client-side.
              prefetch={false}
              className="truncate text-[13.5px] font-medium tracking-tight text-foreground after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none"
            >
              {title}
            </Link>
          ) : (
            <span className="truncate text-[13.5px] font-medium tracking-tight text-foreground">
              {title}
            </span>
          )}
        </div>
        {chip && (
          <Chip
            size="sm"
            radius="sm"
            variant="flat"
            className="shrink-0 text-[11px]"
          >
            {chip}
          </Chip>
        )}
      </div>
      {description !== undefined && (
        <p className="line-clamp-2 text-[12px] leading-relaxed text-foreground/65">
          {description}
        </p>
      )}
      {(foot || actions) && (
        <div className="mt-auto flex min-w-0 items-center gap-2 pt-1 text-[11px] text-foreground/65">
          <div className="flex min-w-0 flex-1 items-center gap-2">{foot}</div>
          {actions && <div className="relative z-10 shrink-0">{actions}</div>}
        </div>
      )}
    </div>
  );
}
