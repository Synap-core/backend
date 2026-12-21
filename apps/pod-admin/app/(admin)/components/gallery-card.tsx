"use client";

/**
 * A list page's item drawn as a card, for the gallery side of its
 * `ViewSwitch` (Tools, Display): the item's glyph and name, a chip naming
 * what it is, two lines of description, then a foot (a status mark, where
 * it lives). It is the item's IDENTITY card, pod admin chrome: what the item
 * looks like when drawn is its own page's business (a cell runs in its
 * frame there), never re-drawn here.
 *
 * `color` (an identity token from the vocabulary door, `objectMark`) tints the
 * glyph chip and draws a thin top edge, so a type reads at a glance; the
 * chip word stays, so colour is never the only cue.
 *
 * The whole card is ONE door to `href`: the name is the link, stretched over
 * the card. `actions` (a menu, a Change button) sit above the stretched link
 * and stay their own controls; nothing nests a button inside the link.
 */
import { Chip } from "@heroui/react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

/**
 * The gallery's grid: as many columns as fit a card of at least 16rem (one on
 * a phone, four in a 1216px column), each sharing the row, so a card's width
 * stays bounded however wide the window. Cards share a height by their own
 * anatomy (a tile of one ratio, a two-line description slot, a foot), never
 * by stretching to the tallest of the row. Never a fixed column count
 * (`grid-cols-3`): it made 380px wide cards at 1440 (founder, 21 Dec 2026).
 */
export const GALLERY_GRID =
  "grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-3";

/**
 * The preview tile's box, shared by every card preview (the generic tile,
 * a kind look's, a cell's): one proportion, so tiles keep their shape as the
 * column width changes; never a fixed height.
 */
export const GALLERY_TILE = "aspect-[3/2]";

/**
 * The tile of a card with nothing to draw: the same box as a real preview
 * (`GALLERY_TILE`), quiet (a film of the surface colour, the type's mark
 * centred, no text), so every card of a gallery has the same anatomy and
 * height whether or not a preview exists (founder, 21 Dec 2026).
 */
export function QuietTile({
  Icon,
  color,
}: {
  Icon: LucideIcon;
  color?: string;
}) {
  return (
    <div
      aria-hidden
      data-gallery-tile="quiet"
      className={`flex ${GALLERY_TILE} w-full items-center justify-center overflow-hidden rounded-xl bg-foreground/[0.03] ring-1 ring-inset ring-foreground/[0.06]`}
    >
      <span
        className={[
          "flex h-9 w-9 items-center justify-center rounded-xl",
          color ? "" : "bg-foreground/[0.06] text-foreground/70",
        ].join(" ")}
        style={color ? markChipStyle(color) : undefined}
      >
        <Icon size={18} aria-hidden />
      </span>
    </div>
  );
}

/**
 * A type's glyph chip tinted by its identity token: the glyph in the token
 * (a graphic, 3:1 on the card ground in both themes), a film of it behind.
 */
export function markChipStyle(color: string): CSSProperties {
  return {
    color,
    backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)`,
  };
}

export function GalleryCard({
  href,
  Icon,
  color,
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
  /** The type's identity colour token (`objectMark(...).color`); none = neutral. */
  color?: string;
  title: string;
  /** What it is, in a word ("Built-in", "Kanban"). */
  chip?: string;
  /** Up to two lines; omitted, its two-line slot stays empty. */
  description?: ReactNode;
  /** The foot line: a `StatusPill`, where it lives. */
  foot?: ReactNode;
  actions?: ReactNode;
  /**
   * A picture of what the item draws, above its name (Display's looks and
   * cells): never a control, the card's one door still covers it. Omitted,
   * the card draws a quiet tile with the type's mark: every card has a tile.
   */
  preview?: ReactNode;
}) {
  return (
    <div
      className={[
        "group relative flex h-full flex-col gap-2 rounded-2xl p-4",
        "bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10",
        href
          ? "transition-colors hover:bg-foreground/[0.07] has-[a:focus-visible]:outline has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-focus"
          : "",
      ].join(" ")}
    >
      {color && (
        <span
          aria-hidden
          data-type-edge
          className="pointer-events-none absolute inset-x-5 top-0 h-[3px] rounded-b-full"
          style={{ backgroundColor: color }}
        />
      )}
      {preview ?? <QuietTile Icon={Icon} color={color} />}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={[
              "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
              color ? "" : "bg-foreground/[0.06] text-foreground/70",
            ].join(" ")}
            style={color ? markChipStyle(color) : undefined}
          >
            <Icon size={14} aria-hidden />
          </span>
          {href ? (
            <Link
              href={href}
              // Many cards at once, and every prefetch is a gate run in
              // `proxy.ts` (the catalog tab's lesson): pages read client-side.
              prefetch={false}
              title={title}
              className="truncate text-[13.5px] font-medium tracking-tight text-foreground after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none"
            >
              {title}
            </Link>
          ) : (
            <span
              title={title}
              className="truncate text-[13.5px] font-medium tracking-tight text-foreground"
            >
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
      {/* Always drawn, two lines tall: a card without a description keeps
          the height of one with it. */}
      <p
        data-gallery-description
        className="line-clamp-2 min-h-10 text-[12px] leading-relaxed text-foreground/65"
      >
        {description}
      </p>
      <div className="mt-auto flex min-h-6 min-w-0 items-center gap-2 pt-1 text-[11px] text-foreground/65">
        <div className="flex min-w-0 flex-1 items-center gap-2">{foot}</div>
        {actions && <div className="relative z-10 shrink-0">{actions}</div>}
      </div>
    </div>
  );
}
