/**
 * Formatting helpers shared by every pod-admin surface.
 *
 * One copy, so "3d ago" reads the same on Overview, Audit and Trust. Callers
 * that render a missing date differently pass `empty` ("never" for a key that
 * was never used, "—" for a column with no value).
 */
import { ambientCatalogLocale } from "@synap-core/types/i18n";

/** One day in milliseconds — the one spelling every day-count rule uses. */
export const DAY_MS = 24 * 60 * 60 * 1000;

type RelativeUnit = "minute" | "hour" | "day" | "month" | "year";

/** The coarsest whole unit of a gap (ms, positive = past), per the rule below. */
function relativeParts(diff: number): { n: number; unit: RelativeUnit } {
  const abs = Math.abs(diff);
  const minutes = Math.floor(abs / 60_000);
  if (minutes < 60) return { n: minutes, unit: "minute" };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { n: hours, unit: "hour" };
  const days = Math.floor(hours / 24);
  // Future (expiresAt and the like) stays in days.
  if (diff < 0 || days < 30) return { n: days, unit: "day" };
  const months = Math.floor(days / 30);
  if (months < 12) return { n: months, unit: "month" };
  return { n: Math.floor(months / 12), unit: "year" };
}

const EN_UNIT: Record<RelativeUnit, string> = {
  minute: "m",
  hour: "h",
  day: "d",
  month: "mo",
  year: "y",
};

/**
 * "3d ago" / "in 2h" / "just now". English keeps its short spelling; any
 * other catalog language reads through `Intl.RelativeTimeFormat` (the ambient
 * catalog locale the console set, `setAmbientCatalogLocale`).
 */
export function formatRelative(
  date: Date | string | null | undefined,
  {
    empty = "—",
    style = "short",
  }: { empty?: string; style?: "short" | "long" } = {}
): string {
  if (!date) return empty;
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return empty;
  const diff = Date.now() - d.getTime();
  const locale = ambientCatalogLocale();
  // Clock skew between pod and browser makes a fresh row land a few seconds
  // "in the future"; either side of now within a minute is just now.
  if (Math.abs(diff) < 60_000) {
    return locale === "en"
      ? "just now"
      : new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
          0,
          "second"
        );
  }
  const { n, unit } = relativeParts(diff);
  if (locale !== "en") {
    return new Intl.RelativeTimeFormat(locale, {
      numeric: "auto",
      style,
    }).format(diff < 0 ? n : -n, unit);
  }
  return diff < 0 ? `in ${n}${EN_UNIT[unit]}` : `${n}${EN_UNIT[unit]} ago`;
}

export function formatTimestamp(
  date: Date | string | null | undefined,
  /** A BCP 47 tag; none reads the browser's own. */
  locale?: string
): string {
  if (!date) return "—";
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** A calendar day ("3 Aug 2026") — for when something was made, not when it ran. */
/** A time of day, hours and minutes ("14:00"), in the reader's zone. */
export function formatTimeOfDay(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDate(date: Date | string | null | undefined): string {
  if (!date) return "—";
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function shortId(id: string | null | undefined, head = 6, tail = 4) {
  if (!id) return "—";
  if (id.length <= head + tail + 1) return id;
  return `${id.slice(0, head)}…${id.slice(-tail)}`;
}

export function humanizeBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[i]}`;
}

export function truncateMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const half = Math.floor((max - 1) / 2);
  return `${s.slice(0, half)}…${s.slice(s.length - half)}`;
}

/**
 * Text as one line for a row or a sentence: whitespace folded to single
 * spaces, cut at `max` characters with an ellipsis.
 */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max).trimEnd()}…` : flat;
}

/** True for a canonical uuid — the shape every pod object id has. */
export { isUuid } from "@synap-core/types/property-render";

/** An HTTP status or the runtime's own words: nothing a person can act on. */
const TRANSPORT_WORDS =
  /\b(HTTP|status(?: code)?|returned|responded(?: with)?|answered)\s*:?\s*[1-5]\d\d\b|\(\s*[45]\d\d\b[^)]*\)|^[45]\d\d\b|failed to fetch|fetch failed|load failed|networkerror|\bE(CONN|TIMEDOUT|NOTFOUND)[A-Z]*|unexpected token|is not valid json|cannot read propert|is not (a function|defined)/i;

/**
 * A server error message worth showing a person, or `undefined`. tRPC surfaces
 * zod issue arrays, SQL and stack fragments as `message`; those belong in logs,
 * not under a toast title. A readable message is one short plain sentence.
 */
export function readableError(
  message: string | null | undefined
): string | undefined {
  const text = message?.trim();
  if (!text || text.length > 160) return undefined;
  if (/[{}[\]<>]|\bat \S+:\d+|\bERR_|\bTRPC|\bSELECT\b|\bINSERT\b/.test(text))
    return undefined;
  if (TRANSPORT_WORDS.test(text)) return undefined;
  return /\s/.test(text) ? text : undefined;
}
