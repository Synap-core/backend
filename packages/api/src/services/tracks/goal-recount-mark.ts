/**
 * What the recount leaves on a goal (`project_tracks.metadata.recounted`):
 * when, whether the goal was already reached (it is then never counted
 * again), and the lines its owner is told. Its own file: the notice reads it
 * without loading the recount.
 */
export const RECOUNTED_KEY = "recounted";

/** One check that read as met and is not. */
export interface RecountedLine {
  statement: string;
  /** Day, both numbers and the bar: only for a reader of all it counted. */
  counted: string;
  /** The kind or role it counts, and the one status when it counts one. */
  profileSlug: string;
  status?: string;
}

export interface GoalRecounted {
  at: string;
  reached: boolean;
  lines: RecountedLine[];
}

const isLine = (l: unknown): l is RecountedLine => {
  const r = l as Partial<Record<keyof RecountedLine, unknown>> | null;
  return (
    typeof r?.statement === "string" &&
    typeof r.counted === "string" &&
    typeof r.profileSlug === "string" &&
    (r.status === undefined || typeof r.status === "string")
  );
};

/**
 * A line of the first version: one text, its number in it. Read as its
 * statement alone, since what it counted is not recorded.
 */
function oldLine(l: unknown): RecountedLine | null {
  const statement = typeof l === "string" ? /^“(.*?)”: /.exec(l)?.[1] : null;
  return statement
    ? { statement, counted: "it does not pass.", profileSlug: "" }
    : null;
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
      ? (raw.lines as unknown[]).flatMap((l) =>
          isLine(l) ? [l] : (oldLine(l) ?? [])
        )
      : [],
  };
}
