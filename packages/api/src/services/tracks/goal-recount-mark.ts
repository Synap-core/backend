/**
 * What the recount leaves on a goal (`project_tracks.metadata.recounted`):
 * when, whether the goal was already reached (it is then never counted
 * again), and the lines its owner is told. Its own file: the notice reads it
 * without loading the recount.
 */
export const RECOUNTED_KEY = "recounted";

export interface GoalRecounted {
  at: string;
  reached: boolean;
  lines: string[];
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
    lines: Array.isArray(raw.lines)
      ? raw.lines.filter((l): l is string => typeof l === "string")
      : [],
  };
}
