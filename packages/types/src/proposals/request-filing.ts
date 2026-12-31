/**
 * The projects approving a request files its records in, as the pod answers it
 * to the person deciding (`proposals.get`). Absent: it files into none.
 */
export type RequestFiling =
  | {
      status: "read";
      /** Projects the records go in, each one this person may file into. */
      into: Array<{ id: string; name: string }>;
      /**
       * The request asks for a project this person may not file into: it is
       * never named, and their approval files nothing there.
       */
      notThere: boolean;
    }
  /** The read failed: said as such, never as "none". */
  | { status: "unknown" };

/** The answer a `proposals.get` row carries, or null when it has none. */
export function readRequestFiling(row: unknown): RequestFiling | null {
  const given = (row as { filing?: RequestFiling } | null)?.filing;
  if (!given) return null;
  if (given.status !== "read") return { status: "unknown" };
  return Array.isArray(given.into) ? given : { status: "unknown" };
}
