/**
 * What the recount leaves on a goal (`project_tracks.metadata.recounted`). Its
 * own file: the notice reads it without loading the recount.
 */
export const RECOUNTED_KEY = "recounted";

/** One check, in the words its owner reads. */
export interface RecountedLine {
  text: string;
  /** A person accepted it, so it was left as they decided. */
  kept: boolean;
}

export interface GoalRecounted {
  at: string;
  /** Told while already reached: that goal is never counted again. */
  reached: boolean;
  /** What the owner is told. */
  lines: RecountedLine[];
  /** Written with the corrected grade, and not told yet. */
  untold: RecountedLine[];
  /** Checks a person had decided: looked at once, never changed. */
  decided: string[];
}

function readLines(raw: unknown): RecountedLine[] {
  return Array.isArray(raw)
    ? raw.flatMap((l: Partial<RecountedLine> | null) =>
        typeof l?.text === "string"
          ? [{ text: l.text, kept: l.kept === true }]
          : []
      )
    : [];
}

/** The mark a goal's metadata holds, or `null`. Tolerant: stored JSON. */
export function readRecounted(metadata: unknown): GoalRecounted | null {
  const raw = (metadata as Record<string, unknown> | null | undefined)?.[
    RECOUNTED_KEY
  ] as Partial<GoalRecounted> | null | undefined;
  if (!raw || typeof raw.at !== "string") return null;
  return {
    at: raw.at,
    reached: raw.reached === true,
    lines: readLines(raw.lines),
    untold: readLines(raw.untold),
    decided: Array.isArray(raw.decided)
      ? raw.decided.filter((k): k is string => typeof k === "string")
      : [],
  };
}
