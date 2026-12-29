/**
 * `palette.route` (frame contract 67): WHERE a typed line could be sent. The
 * command bar shows "Send to <session>" rows; given the line and what the
 * page shows (its anchor), the pod answers at most `PALETTE_ROUTE_MAX_SUGGESTIONS`
 * of the viewer's live work sessions, each with a reason a person can read.
 * Nothing fits: an empty list. It only suggests; it sends nothing (the writes
 * come later, in their own version).
 *
 * `because` says which evidence admitted the session, strongest first:
 *  - `name`:   the line names the session (the palette's name match);
 *  - `page`:   the session is the page's anchor, is about it or is linked to it;
 *  - `words`:  the words of the line are the words of the session's work;
 *  - `recent`: the session was touched in the last day, in the lens' project.
 *
 * `truncated` is present (true) when the pod read only the newest sessions
 * (`PALETTE_ROUTE_SESSION_CAP`): an older one that fits may be missing, and
 * the frame must not read the list as "all there is".
 */

export const PALETTE_ROUTE_MAX_SUGGESTIONS = 3;
/** The most sessions the pod reads to choose from, newest first. */
export const PALETTE_ROUTE_SESSION_CAP = 200;

export const PALETTE_ROUTE_BECAUSE = [
  "name",
  "page",
  "words",
  "recent",
] as const;
export type PaletteRouteBecause = (typeof PALETTE_ROUTE_BECAUSE)[number];

export interface PaletteRouteSuggestion {
  sessionId: string;
  title: string;
  workspaceId: string | null;
  status: string;
  because: PaletteRouteBecause;
  /** One plain line saying why this session fits. Never an id. */
  reason: string;
}

export interface PaletteRouteAnswer {
  suggestions: PaletteRouteSuggestion[];
  truncated?: true;
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}
function text(v: unknown, max: number): string | null {
  return typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
}

/**
 * The lean `palette.route` answer for a frame: each suggestion trimmed to its
 * fields and held to the cap. An answer with no `suggestions` list was not a
 * route read: it throws (a failed read is never "nothing fits").
 */
export function paletteRouteAnswer(answer: unknown): PaletteRouteAnswer {
  const list = record(answer).suggestions;
  if (!Array.isArray(list)) {
    throw new Error("The palette route could not be read.");
  }
  const suggestions = list
    .map(record)
    .filter(
      (s) =>
        typeof s.sessionId === "string" &&
        (PALETTE_ROUTE_BECAUSE as readonly unknown[]).includes(s.because)
    )
    .slice(0, PALETTE_ROUTE_MAX_SUGGESTIONS)
    .map((s): PaletteRouteSuggestion => ({
      sessionId: String(s.sessionId).slice(0, 64),
      title: text(s.title, 200) ?? "",
      workspaceId: text(s.workspaceId, 64),
      status: text(s.status, 32) ?? "",
      because: s.because as PaletteRouteBecause,
      reason: text(s.reason, 240) ?? "",
    }));
  return {
    suggestions,
    ...(record(answer).truncated === true ? { truncated: true as const } : {}),
  };
}
