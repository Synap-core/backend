/**
 * What goes out when a web page is sent to a person or published, as state:
 * pure (no React, no reads). What it reads is `shares.pageSending` (the
 * versions, the data, what the page is a part of) and the page's own text, as
 * it is on screen (what a copy of it cannot do).
 */

import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import { frameNetworkLoads } from "@synap-core/types/cell-bridge";

export type PageSendingAnswer =
  inferRouterOutputs<AppRouter>["shares"]["pageSending"];
type SentVersion = NonNullable<
  NonNullable<PageSendingAnswer["versions"]>["newest"]
>;
type SentRead = NonNullable<PageSendingAnswer["reads"]>[number];

/** Which text a door sends, and how it stands to the page on screen. */
export type VersionLine =
  /** The page has changes no version holds yet: sending saves them first. */
  | { kind: "now" }
  | { kind: "version"; version: SentVersion }
  /** `older`: the page changed since, and the release does not have it. */
  | { kind: "release"; version: SentVersion; release: number; older: boolean };

/** A person is sent the newest version. Null: this reader does not send it. */
export function personVersion(answer: PageSendingAnswer): VersionLine | null {
  if (!answer.versions) return null;
  const { newest } = answer.versions;
  return newest?.isCurrent
    ? { kind: "version", version: newest }
    : { kind: "now" };
}

/** The public is sent the release when there is one, else the newest. */
export function publicVersion(answer: PageSendingAnswer): VersionLine | null {
  const released = answer.versions?.released;
  return released
    ? {
        kind: "release",
        version: released,
        release: released.releaseNumber,
        older: !released.isCurrent,
      }
    : personVersion(answer);
}

/** Something a copy of this page cannot do, that the page on screen can. */
export type PageLimit =
  | { kind: "code"; hosts: string }
  | { kind: "assets"; hosts: string }
  | { kind: "reads" }
  | { kind: "acts" }
  | { kind: "ids" };

const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const ASKS = /\bsynap\s*\??\.\s*query\b/;
const ACTS = /\bsynap\s*\??\.\s*(?:mutate|open)\b/;

/** Each limit that applies to this page; none for one that holds all it needs. */
export function pageLimits(
  html: string,
  reads: PageSendingAnswer["reads"]
): PageLimit[] {
  const { code, assets } = frameNetworkLoads(html);
  return [
    ...(code.length > 0
      ? [{ kind: "code" as const, hosts: code.join(", ") }]
      : []),
    ...(assets.length > 0
      ? [{ kind: "assets" as const, hosts: assets.join(", ") }]
      : []),
    // It asks for data without having said which: a copy has none to give.
    ...(reads === null && ASKS.test(html) ? [{ kind: "reads" as const }] : []),
    ...(ACTS.test(html) ? [{ kind: "acts" as const }] : []),
    ...(ID.test(html) ? [{ kind: "ids" as const }] : []),
  ];
}

/** The pod is older than this read: it answers that there is no such door. */
export function isUnknownDoor(error: unknown): boolean {
  const e = error as {
    message?: string;
    data?: { code?: string } | null;
  } | null;
  return (
    e?.data?.code === "NOT_FOUND" && /\bprocedure\b/i.test(e.message ?? "")
  );
}

/** What a read brings, as a word a member knows. */
export type ReadWord =
  | { word: "records"; kind: string }
  | { word: "record" | "document" | "view" | "kinds" | "other" };

function readWord({ op, kind }: SentRead): ReadWord {
  if (op === "entities.list" && kind) return { word: "records", kind };
  const of = op.split(".")[0];
  return {
    word:
      of === "entities"
        ? "record"
        : of === "documents"
          ? "document"
          : of === "views"
            ? "view"
            : of === "profiles"
              ? "kinds"
              : "other",
  };
}

/** The data that goes out and what is left out, each said once. */
export function dataSent(reads: PageSendingAnswer["reads"]): {
  goes: ReadWord[];
  left: ReadWord[];
} {
  const words = (out: boolean) => {
    const seen = new Map<string, ReadWord>();
    for (const read of reads ?? []) {
      if (read.goesOut !== out) continue;
      const word = readWord(read);
      seen.set(JSON.stringify(word), word);
    }
    return [...seen.values()];
  };
  return { goes: words(true), left: words(false) };
}
