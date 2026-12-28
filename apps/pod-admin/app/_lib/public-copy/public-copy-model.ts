/**
 * The PUBLIC COPY page's one read and its states, pure (no React).
 *
 * The page reads ONE thing: the pod's public read of a published share,
 * `GET <pod>/api/hub/public/shares/<token>` (`packages/api/src/routers/
 * hub-protocol/rest/public-shares.ts`), credentialless (`credentials:
 * "omit"`: a signed-in reader's cookies never ride along, the copy is the
 * same for everyone), from the reader's own browser (the pod's `public_read`
 * rate limit is per visitor IP, never one shared console server).
 *
 * What the pod answers, as the page shows it:
 *   200                       ready: the copy (title, day, text)
 *   404                       missing: every kind of miss, ONE state
 *   403 public_doors_disabled closed: the copy exists, its space's public
 *                             pages are off
 *   anything else, a network
 *   failure, a malformed body failed: with Try again (a failed read is
 *                             never shown as a missing copy)
 *
 * The copy carries no internal id by the pod's contract (ids are redacted
 * before it leaves the pod); nothing here adds one.
 */

export interface PublicCopyBody {
  format: "markdown" | "html";
  content: string;
  /** An HTML page in published mode (runs only in the scripts sandbox). */
  page?: string;
}

/** A copy that is a file or a board: it has no text the pod serves. */
export const PUBLIC_FILE_TYPES = ["pdf", "docx", "whiteboard"] as const;
export type PublicFileType = (typeof PUBLIC_FILE_TYPES)[number];

export interface PublicCopy {
  title: string | null;
  /** The publication day, `YYYY-MM-DD`. */
  publishedOn: string;
  /** The snapshot's plain values, in the pod's order. */
  properties: Array<[string, string | number | boolean]>;
  body: PublicCopyBody | null;
  /** What the copy is, when that is why it has no body. */
  file?: PublicFileType;
}

export type PublicCopyRead =
  | { state: "loading" }
  | { state: "ready"; copy: PublicCopy }
  | { state: "missing" }
  | { state: "closed" }
  | { state: "failed" };

/** The one public read of a copy, on this pod. */
export function publicCopyUrl(podUrl: string, token: string): string {
  return `${podUrl.replace(/(?<!\/)\/+$/, "")}/api/hub/public/shares/${encodeURIComponent(token)}`;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The wire answer as the page draws it, or null when it is not a copy. */
export function parsePublicCopy(data: unknown): PublicCopy | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (typeof d.publishedOn !== "string" || !DAY.test(d.publishedOn)) {
    return null;
  }
  const properties: PublicCopy["properties"] = [];
  if (
    d.properties &&
    typeof d.properties === "object" &&
    !Array.isArray(d.properties)
  ) {
    for (const [k, v] of Object.entries(d.properties)) {
      if (
        typeof v === "string" ||
        typeof v === "boolean" ||
        (typeof v === "number" && Number.isFinite(v))
      ) {
        properties.push([k, v]);
      }
    }
  }
  let body: PublicCopyBody | null = null;
  if (d.body && typeof d.body === "object") {
    const b = d.body as Record<string, unknown>;
    if (
      (b.format === "markdown" || b.format === "html") &&
      typeof b.content === "string"
    ) {
      body = {
        format: b.format,
        content: b.content,
        ...(typeof b.page === "string" ? { page: b.page } : {}),
      };
    } else {
      return null;
    }
  }
  const file = PUBLIC_FILE_TYPES.find((f) => f === d.file);
  return {
    title: typeof d.title === "string" && d.title.trim() ? d.title : null,
    publishedOn: d.publishedOn,
    properties,
    body,
    ...(file ? { file } : {}),
  };
}

type FetchLike = (
  input: string,
  init: RequestInit
) => Promise<Pick<Response, "status" | "ok" | "json">>;

/** Read one copy. Never throws: every outcome is a state. */
export async function readPublicCopy(
  fetchImpl: FetchLike,
  podUrl: string,
  token: string
): Promise<Exclude<PublicCopyRead, { state: "loading" }>> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(publicCopyUrl(podUrl, token), {
      method: "GET",
      credentials: "omit",
      // Revalidate every time (the pod sends an ETag): a stopped copy is
      // gone on the next visit.
      cache: "no-cache",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/json" },
    });
  } catch {
    return { state: "failed" };
  }
  if (res.status === 404) return { state: "missing" };
  if (res.status === 403) {
    const body = (await res.json().catch(() => null)) as {
      code?: unknown;
    } | null;
    return body?.code === "public_doors_disabled"
      ? { state: "closed" }
      : { state: "failed" };
  }
  if (!res.ok) return { state: "failed" };
  const copy = parsePublicCopy(await res.json().catch(() => null));
  return copy ? { state: "ready", copy } : { state: "failed" };
}

/** `YYYY-MM-DD` as a local calendar day (never shifted by the reader's zone). */
export function publishedDay(publishedOn: string): Date {
  const [y, m, d] = publishedOn.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1);
}
