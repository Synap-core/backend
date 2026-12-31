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

/**
 * Whether a person is told before an approval in one press: it files records
 * in a project, or that could not be checked.
 */
export function filingAsksFirst(
  filing: RequestFiling | null | undefined
): boolean {
  if (!filing) return false;
  return filing.status === "unknown" || filing.into.length > 0;
}

/** What approving several requests files, counted from each one's answer. */
export interface FilingCount {
  /** Requests whose records go in a project. */
  n: number;
  /** They go in more than one project. */
  several: boolean;
  /** Requests whose answer could not be read. */
  unread: number;
}

export function countFilings(
  filings: ReadonlyArray<RequestFiling | null | undefined>
): FilingCount {
  const read = filings.flatMap((f) => (f?.status === "read" ? [f] : []));
  return {
    n: read.filter((f) => f.into.length > 0).length,
    several: new Set(read.flatMap((f) => f.into.map((p) => p.id))).size > 1,
    unread: filings.filter((f) => f?.status === "unknown").length,
  };
}
