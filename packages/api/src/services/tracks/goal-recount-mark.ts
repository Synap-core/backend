/**
 * What the recount leaves on a goal (`project_tracks.metadata.recounted`). Its
 * own file: the notice reads it without loading the recount.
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
  /** Who accepted it: it was left as they decided. */
  keptBy?: string;
  /** Right when it was made, and not any more (`goal-recheck.ts`). */
  turned?: true;
}

export interface GoalRecounted {
  at: string;
  /** Told while already reached: that goal is never counted again. */
  reached: boolean;
  /** What the owner is told. */
  lines: RecountedLine[];
  /** Written with the corrected grade, and not told yet. */
  untold: RecountedLine[];
  /** Accepted checks looked at once ({@link decidedKey}), never changed. */
  decided: string[];
}

/** One check and one decision on it: decided anew, it is looked at anew. */
export const decidedKey = (criterionKey: string, at: string): string =>
  `${criterionKey}@${at}`;

/** Said in the number's place. */
export const DOES_NOT_PASS = "It does not pass.";

const isLine = (l: unknown): l is RecountedLine => {
  const r = l as Partial<Record<keyof RecountedLine, unknown>> | null;
  return (
    typeof r?.statement === "string" &&
    typeof r.counted === "string" &&
    typeof r.profileSlug === "string" &&
    (r.status === undefined || typeof r.status === "string") &&
    (r.keptBy === undefined || typeof r.keptBy === "string") &&
    (r.turned === undefined || r.turned === true)
  );
};

/**
 * A line of the first version (`{ text, kept }`): one text, its number in it.
 * Read as its statement alone, since what it counted is not recorded.
 */
function oldLine(l: unknown): RecountedLine | null {
  const old = l as { text?: unknown; kept?: unknown } | null;
  if (typeof old?.text !== "string") return null;
  const statement = (
    old.kept === true ? /“(.*?)”(?:\.| was)/ : /^“(.*?)”: /
  ).exec(old.text)?.[1];
  if (!statement) return null;
  return {
    statement,
    counted: DOES_NOT_PASS,
    profileSlug: "",
    // Who accepted it is not recorded either.
    ...(old.kept === true ? { keptBy: "" } : {}),
  };
}

function readLines(raw: unknown): RecountedLine[] {
  return Array.isArray(raw)
    ? raw.flatMap((l: unknown) => (isLine(l) ? [l] : (oldLine(l) ?? [])))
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
