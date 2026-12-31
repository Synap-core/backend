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

/** A read's words: a catalog key's last part, and what goes in it. */
export interface ReadWord {
  word: keyof typeof READ_WORDS | "records" | "everyRecord" | "op";
  kind?: string;
  role?: string;
  limit?: string;
  op?: string;
}

/**
 * What each frame read brings, by the first part of its name (or its whole
 * name, first), in a member's words. A read in no list is said by its name, so
 * nothing is ever left out as just "data" (the test holds every read of the
 * pod's list to a word here).
 */
export const READ_WORDS = {
  counts: ["entities.count", "entities.aggregate"],
  record: ["entities"],
  document: ["documents", "page", "pageLayout", "slides"],
  view: ["views", "cellInstances"],
  kinds: ["profiles", "propertyDefs", "kinds", "relations.types"],
  boards: ["lifecycle", "flow", "project"],
  links: ["graph", "relations"],
  work: ["work", "sessions", "proposals", "attention", "lens"],
  tools: [
    "automations",
    "playbook",
    "playbooks",
    "capabilities",
    "connections",
    "engine",
    "intelligence",
    "commands",
    "surfaces",
    "launcher",
  ],
  messages: ["chat", "comments", "sendLine"],
  figures: ["space", "pod", "data"],
  searches: ["find", "search", "palette", "query", "ask"],
  activity: ["events", "resources", "entities.window", "entities.recent"],
  sources: ["source"],
  pictures: ["files", "documents.picture"],
  people: ["users"],
} as const satisfies Record<string, readonly string[]>;

export function readWord(read: SentRead): ReadWord {
  const { op } = read;
  if (op === "entities.list") {
    return read.kind
      ? {
          word: "records",
          kind: read.kindName ?? read.kind,
          ...(read.role ? { role: read.role } : {}),
          ...(read.limit ? { limit: read.limit } : {}),
        }
      : { word: "everyRecord" };
  }
  const named = (name: string) =>
    (Object.keys(READ_WORDS) as (keyof typeof READ_WORDS)[]).find((word) =>
      (READ_WORDS[word] as readonly string[]).includes(name)
    );
  const word = named(op) ?? named(op.split(".")[0]!);
  return word ? { word } : { word: "op", op };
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

/** Two answers about one page: is it the same text, name, space and reads? */
export function sameShown(
  shown: PageSendingAnswer,
  now: PageSendingAnswer
): boolean {
  return (
    shown.pageFingerprint === now.pageFingerprint &&
    shown.versions?.revision === now.versions?.revision &&
    shown.versions?.released?.id === now.versions?.released?.id
  );
}

/** The pod refused at the last moment: the page is not what was shown. */
export function isShownChanged(error: unknown): boolean {
  const e = error as {
    message?: string;
    data?: { code?: string } | null;
  } | null;
  return (
    e?.data?.code === "CONFLICT" &&
    (e.message ?? "").includes("page changed since")
  );
}
