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
 * stays bounded however wide the window. A card is only as tall as its
 * content (a header, a description when there is one, a foot) and keeps its
 * OWN height: `items-start`, so a card with a real 3:2 preview never stretches
 * its no-preview neighbours into tall empty boxes (founder, 23 Dec 2026).
 * Never a fixed column count
 * (`grid-cols-3`): it made 380px wide cards at 1440 (founder, 21 Dec 2026).
 */
export const GALLERY_GRID =
  "grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-3 items-start";

/**
 * The masonry sibling of `GALLERY_GRID`, for a gallery whose cards differ in
 * height because SOME carry a real 3:2 preview (Building blocks): CSS
 * multi-column, so each card keeps its own height and the next card in its
 * column sits directly under it, never a ragged strip under a short card
 * beside a tall one (founder, 24 Dec 2026). Columns are at least 16rem wide,
 * as the grid's are (four at 1216px). Trade-off: multi-column fills a column
 * top to bottom before the next, so the sort order reads column-wise, not
 * row-wise; a JS row-balanced masonry would keep row order but is overkill
 * here (the view renderer's masonry is a virtualised feed, not a card wall).
 * All-compact galleries (Documents, Views, Pages, Tools) keep `GALLERY_GRID`.
 */
export const GALLERY_MASONRY =
  "columns-[16rem] gap-3 [&>*]:mb-3 [&>*]:break-inside-avoid";

/**
 * The preview tile's box, shared by every REAL card preview (a kind look's,
 * a cell's drawn small): one proportion, so tiles keep their shape as the
 * column width changes; never a fixed height. A card with no preview draws
 * no tile at all: its header's type mark is its picture (founder, 21 Dec
 * 2026: never a big empty placeholder).
 */
export const GALLERY_TILE = "aspect-[3/2]";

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
  /** Up to two lines; omitted, nothing is drawn (no filler). */
  description?: ReactNode;
  /** The foot line: a `StatusPill`, where it lives. */
  foot?: ReactNode;
  actions?: ReactNode;
  /**
   * A picture of what the item draws, above its name (Display's looks and
   * cells): never a control, the card's one door still covers it. Omitted
   * (or an element that draws nothing), the card is the compact one: the
   * type's mark in its header is its picture.
   */
  preview?: ReactNode;
}) {
  return (
    <div
      className={[
        "group relative flex flex-col gap-2.5 rounded-2xl p-4",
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
      {preview}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            data-gallery-mark
            className={[
              "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl",
              color ? "" : "bg-foreground/[0.06] text-foreground/70",
            ].join(" ")}
            style={color ? markChipStyle(color) : undefined}
          >
            <Icon size={16} aria-hidden />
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
      {description ? (
        <p
          data-gallery-description
          className="line-clamp-2 text-[12px] leading-relaxed text-foreground/65"
        >
          {description}
        </p>
      ) : null}
      <div className="mt-auto flex min-h-6 min-w-0 items-center gap-2 pt-1 text-[11px] text-foreground/65">
        <div className="flex min-w-0 flex-1 items-center gap-2">{foot}</div>
        {actions && <div className="relative z-10 shrink-0">{actions}</div>}
      </div>
    </div>
  );
}
