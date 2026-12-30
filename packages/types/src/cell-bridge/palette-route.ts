/**
 * `palette.route` (frame contract 69): WHERE a typed line could be sent. The
 * command bar shows "Send to <session or goal>" rows; given the line and what
 * the page shows (its anchor), the pod answers at most
 * `PALETTE_ROUTE_MAX_SUGGESTIONS` of the viewer's live work sessions and
 * live goals together, each with a reason a person can read. Nothing fits: an
 * empty list. It only suggests; it sends nothing (the writes come later, in
 * their own version).
 *
 * Each suggestion says what it is (`kind`): a `session`, or a `track` (a goal;
 * "goal" on screen, `track` in code). Its id is `sessionId` or `trackId`.
 *
 * `because` says which evidence admitted it, strongest first:
 *  - `name`:   the line names it (the palette's name match);
 *  - `page`:   it is the page's anchor, is about it or is linked to it;
 *  - `words`:  the words of the line are the words of its work.
 * Recency only breaks ties, and at equal evidence a goal comes before a
 * session: a line that names nothing gets no suggestion. A goal and a session
 * serving it are never both offered for the same evidence, unless the line
 * names the session.
 *
 * `truncated` is present (true) when the pod read only the newest sessions
 * (`PALETTE_ROUTE_SESSION_CAP`) or the newest goals (`PALETTE_ROUTE_TRACK_CAP`):
 * an older one that fits may be missing, and the frame must not read the list
 * as "all there is".
 */

export const PALETTE_ROUTE_MAX_SUGGESTIONS = 3;
/** The most sessions the pod reads to choose from, newest first. */
export const PALETTE_ROUTE_SESSION_CAP = 200;
/** The most goals the pod reads to choose from, newest first. */
export const PALETTE_ROUTE_TRACK_CAP = 200;

export const PALETTE_ROUTE_BECAUSE = ["name", "page", "words"] as const;
export type PaletteRouteBecause = (typeof PALETTE_ROUTE_BECAUSE)[number];

export const PALETTE_ROUTE_KINDS = ["session", "track"] as const;
export type PaletteRouteKind = (typeof PALETTE_ROUTE_KINDS)[number];

interface PaletteRouteSuggestionBase {
  title: string;
  /** The session's space; for a goal, its project's home space. */
  workspaceId: string | null;
  /** The stored status key; a frame words it through the shared vocabulary. */
  status: string;
  because: PaletteRouteBecause;
  /** One plain line saying why this fits. Never an id. */
  reason: string;
}

export interface PaletteRouteSessionSuggestion extends PaletteRouteSuggestionBase {
  kind: "session";
  sessionId: string;
}

export interface PaletteRouteTrackSuggestion extends PaletteRouteSuggestionBase {
  kind: "track";
  /** The goal (`project_tracks` row). */
  trackId: string;
  /** The project the goal runs in. */
  projectId: string;
}

export type PaletteRouteSuggestion =
  PaletteRouteSessionSuggestion | PaletteRouteTrackSuggestion;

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
        (PALETTE_ROUTE_BECAUSE as readonly unknown[]).includes(s.because) &&
        ((s.kind === "session" && typeof s.sessionId === "string") ||
          (s.kind === "track" &&
            typeof s.trackId === "string" &&
            typeof s.projectId === "string"))
    )
    .slice(0, PALETTE_ROUTE_MAX_SUGGESTIONS)
    .map((s): PaletteRouteSuggestion => {
      const common = {
        title: text(s.title, 200) ?? "",
        workspaceId: text(s.workspaceId, 64),
        status: text(s.status, 32) ?? "",
        because: s.because as PaletteRouteBecause,
        reason: text(s.reason, 240) ?? "",
      };
      return s.kind === "track"
        ? {
            kind: "track",
            trackId: String(s.trackId).slice(0, 64),
            projectId: String(s.projectId).slice(0, 64),
            ...common,
          }
        : {
            kind: "session",
            sessionId: String(s.sessionId).slice(0, 64),
            ...common,
          };
    });
  return {
    suggestions,
    ...(record(answer).truncated === true ? { truncated: true as const } : {}),
  };
}
