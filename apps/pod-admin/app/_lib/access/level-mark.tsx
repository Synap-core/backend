"use client";

/**
 * The ONE access mark: None · See · Change · Full as three bars filled to the
 * level, with its word beside them (founder's UI polish rules, 10 Dec 2026:
 * one scale per measure, a mark that reads without a legend). Drawn by every
 * screen that shows how far someone reaches into an area: Permissions'
 * roles, a role's page, Who can do what, and an agent's May do (lane W2).
 *
 * The level, its tone and its word are the shared model's
 * (`@synap-core/types/grants`: `AREA_LEVELS`, `accessLevelMark`,
 * `areaLevelLabel`); this file only draws them. Filled bars are NEUTRAL at
 * every level (review W3 round 2: orange means only Asks first). Full wears
 * the danger tone only where it is the exception worth noticing, `alarm`:
 * an agent or a key holding Full (`alarmsOnFull`), in the grid and an
 * access panel; a role, a person's Owner or Admin, never. A level that could
 * not be read is its own mark.
 *
 *   bare    the bars alone (a dense grid or table, where the column names
 *           the area): None draws dim bars and no word, the word is the
 *           tooltip and the accessible name stays whole
 *   capped  the name of what holds it below what its own role allows (a
 *           computer, the person who added it): a lock beside the bars
 */

import { Lock } from "lucide-react";
import {
  AREA_LEVELS,
  accessLevelMark,
  areaLevelLabel,
  type AreaLevel,
} from "@synap-core/types/grants";
import type { Locale } from "@synap-core/types/i18n";

/** How many of the three bars a level fills (None 0 … Full 3). */
export function levelBars(level: AreaLevel | "unread"): number {
  return level === "unread" ? 0 : AREA_LEVELS.indexOf(level);
}

/**
 * Whether Full is worth noticing for this holder: an agent or a key holding
 * every right (a person's role, a role itself, never).
 */
export function alarmsOnFull(kind: string): boolean {
  return kind === "agent" || kind === "key";
}

/**
 * The ink of the bars: neutral; None and unread dim; Full danger only with
 * `alarm` (an agent or a key holding it).
 */
export function levelInk(level: AreaLevel | "unread", alarm = false): string {
  const { tone } = accessLevelMark(level);
  return tone === "danger" && alarm
    ? "text-danger"
    : tone === "muted"
      ? "text-foreground/30"
      : "text-foreground/80";
}

/**
 * The three bars alone, for a place that already says the level's word (a
 * level control's option). `inherit`: the bars take the surrounding ink (a
 * selected option's), else the level's own.
 */
export function LevelBars({
  level,
  inherit = false,
  alarm = false,
}: {
  level: AreaLevel | "unread";
  inherit?: boolean;
  /** Full in the danger tone (`alarmsOnFull`). */
  alarm?: boolean;
}) {
  const filled = levelBars(level);
  return (
    <span
      aria-hidden
      className={`inline-flex items-end gap-[2px] ${inherit ? "" : levelInk(level, alarm)}`}
    >
      {[1, 2, 3].map((i) => (
        <span
          key={i}
          className={[
            "inline-block w-[3px] rounded-[1px]",
            i === 1 ? "h-[6px]" : i === 2 ? "h-[9px]" : "h-[12px]",
            i <= filled
              ? "bg-current"
              : level === "unread"
                ? "border border-dashed border-current"
                : "bg-current opacity-25",
          ].join(" ")}
        />
      ))}
    </span>
  );
}

export function AccessLevelMark({
  level,
  bare = false,
  capped = null,
  locale,
  unreadWord,
  cappedWord,
  alarm = false,
}: {
  level: AreaLevel | "unread";
  bare?: boolean;
  /** Who holds it below its own role's level (named in the tooltip). */
  capped?: string | null;
  locale?: Locale;
  /** The word for a level that could not be read (the caller's catalog). */
  unreadWord?: string;
  /** "Capped by {name}", from the caller's catalog. */
  cappedWord?: string;
  /** Full in the danger tone: an agent or a key holds it (`alarmsOnFull`). */
  alarm?: boolean;
}) {
  const word =
    level === "unread" ? (unreadWord ?? "") : areaLevelLabel(level, locale);
  const quiet = level === "none" || level === "unread";
  return (
    <span
      className="inline-flex items-center gap-1.5"
      title={[word, capped ? cappedWord : null].filter(Boolean).join(" · ")}
      data-level={level}
    >
      <LevelBars level={level} alarm={alarm} />
      {bare && quiet ? (
        <span className="sr-only">{word}</span>
      ) : (
        <span
          className={[
            "text-[12.5px]",
            bare
              ? "sr-only"
              : quiet
                ? "text-foreground/45"
                : "text-foreground/85",
          ].join(" ")}
        >
          {word}
        </span>
      )}
      {capped ? (
        <Lock
          aria-label={cappedWord}
          className="h-3 w-3 shrink-0 text-foreground/55"
        />
      ) : null}
    </span>
  );
}
