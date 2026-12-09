"use client";

/**
 * A card of an "app store" grid (founder, 6 Dec 2026, decision 8ec6b558:
 * Spaces, Projects and Kinds): what the thing IS (its mark, name, a word for
 * it, two lines, its counts) and what it is LINKED to (chips, each a door to
 * that thing's own page). Pod admin chrome, the sibling of `GalleryCard` for
 * a card that names other things.
 *
 * The whole card is ONE door to `href`: the name is the link, stretched over
 * the card. The link chips and `actions` sit above the stretched link and stay
 * their own doors; nothing nests a link inside a link. `rowId` lets `?focus=`
 * (the search palette) land on the card (`useFocusRow`).
 *
 * The chips are capped: past `LINKS_SHOWN` the card says how many more, and
 * the card's own page lists them all.
 */
import { Chip } from "@heroui/react";
import Link from "next/link";
import type { ReactNode } from "react";

export const LINKS_SHOWN = 4;

export interface PlaceCardLink {
  key: string;
  href: string;
  label: string;
  /** A small mark before the word (a place's colour dot, a kind glyph). */
  mark?: ReactNode;
}

export function PlaceCard({
  rowId,
  href,
  mark,
  title,
  pill,
  description,
  stats,
  progress,
  links,
  linksEmpty,
  moreLinks,
  actions,
  dimmed = false,
}: {
  rowId: string;
  href: string;
  mark: ReactNode;
  title: string;
  /** What it is, in a word (a purpose, a status, a count). */
  pill?: ReactNode;
  description?: ReactNode;
  /** The counts line, each already a whole message. */
  stats?: readonly ReactNode[];
  /** A bar (0–1) in the thing's colour, with its words beside it. */
  progress?: { value: number; color: string; label: string };
  links: readonly PlaceCardLink[];
  /** Said when it is linked to nothing; omitted = the links row is left out. */
  linksEmpty?: string;
  /** "+N more" past the cap, already a whole message. */
  moreLinks?: (n: number) => string;
  actions?: ReactNode;
  /** An archived thing: drawn quieter, still a door. */
  dimmed?: boolean;
}) {
  const shown = links.slice(0, LINKS_SHOWN);
  const hidden = links.length - shown.length;
  return (
    <div
      data-row-id={rowId}
      className={[
        "group relative flex flex-col gap-2.5 rounded-2xl p-4",
        "bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10",
        "transition-colors hover:bg-foreground/[0.07]",
        "has-[a[data-card-door]:focus-visible]:outline has-[a[data-card-door]:focus-visible]:outline-2 has-[a[data-card-door]:focus-visible]:outline-offset-2 has-[a[data-card-door]:focus-visible]:outline-focus",
        dimmed ? "opacity-60" : "",
      ].join(" ")}
    >
      <div className="flex items-start gap-3">
        {mark}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              href={href}
              data-card-door
              // Many cards at once, and every prefetch is a gate run in
              // `proxy.ts`: pages read client-side.
              prefetch={false}
              className="truncate text-[14px] font-medium tracking-tight text-foreground after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none"
            >
              {title}
            </Link>
            {pill !== undefined && pill !== null && (
              <Chip
                size="sm"
                radius="sm"
                variant="flat"
                className="shrink-0 text-[11px]"
              >
                {pill}
              </Chip>
            )}
          </div>
          {description !== undefined && description !== null && (
            <p className="line-clamp-2 text-[12px] leading-relaxed text-foreground/65">
              {description}
            </p>
          )}
        </div>
        {actions && <div className="relative z-10 shrink-0">{actions}</div>}
      </div>

      {progress && (
        <div className="flex items-center gap-2">
          <div
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/[0.08]"
            aria-hidden
          >
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.round(Math.min(1, Math.max(0, progress.value)) * 100)}%`,
                backgroundColor: progress.color,
              }}
            />
          </div>
          <span className="shrink-0 text-[11.5px] tabular-nums text-foreground/65">
            {progress.label}
          </span>
        </div>
      )}

      {stats && stats.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] tabular-nums text-foreground/65">
          {stats.map((s, i) => (
            <span key={i}>{s}</span>
          ))}
        </div>
      )}

      {(links.length > 0 || linksEmpty) && (
        <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-0.5">
          {links.length === 0 ? (
            <span className="text-[11.5px] text-foreground/55">
              {linksEmpty}
            </span>
          ) : (
            <>
              {shown.map((l) => (
                <Link
                  key={l.key}
                  href={l.href}
                  prefetch={false}
                  className="relative z-10 inline-flex max-w-full items-center gap-1.5 truncate rounded-md bg-foreground/[0.05] px-2 py-0.5 text-[11.5px] text-foreground/80 ring-1 ring-inset ring-foreground/10 hover:bg-foreground/[0.09] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                >
                  {l.mark}
                  <span className="truncate">{l.label}</span>
                </Link>
              ))}
              {hidden > 0 && moreLinks && (
                <span className="text-[11.5px] text-foreground/55">
                  {moreLinks(hidden)}
                </span>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** A place's colour as a small dot before its name in a chip. */
export function ColorDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="h-2 w-2 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
    />
  );
}
