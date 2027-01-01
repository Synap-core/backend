/**
 * What is applied for a person is applied for the one the request's ROW names
 * (`subject_user_id`, written from the key that filed it), or for whoever
 * approves it. No executor, undo or service reads that person from the
 * payload, which its maker wrote.
 *
 * The scan sees a person's field read off a payload by one of its usual names,
 * and `data ->> 'sourceId'`. A reader that only COMPARES, or only asks whether
 * somebody is named, is listed with why.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = join(SRC, "../..");

const FROM =
  "(?:raw|data|existingData|proposalData|inner|innerData|payload|envelope|w|d)";
const PERSON =
  "(?:sourceId|userId|ownerId|ownerUserId|subjectUserId|actorUserId|approvedBy|askedBy|onBehalfOf|author)";
const READS = new RegExp(
  `(?<![\\w.])${FROM}\\??\\.${PERSON}\\b` +
    `|as (?:Record<string, unknown>|\\{[^{}]*\\})(?: \\| null)?\\)\\??\\.${PERSON}\\b` +
    `|->>\\s*'sourceId'`,
  "g"
);

/** Each compares, or asks whether somebody is named; none acts as them. */
const NOT_ACTED_ON: Record<string, string> = {
  "routers/proposals/executors/document.ts":
    "asks whether its door filed it for a person; the row says who",
  "routers/proposals/executors/entity-transition.ts":
    "asks whether somebody asked for it; the row says who",
  "routers/proposals/executors/playbook.ts":
    "compared with the approver: a person's own choice is theirs to approve",
  "services/governance/deferred-writes.ts":
    "each write as the gate kept it, made again through its own door",
  "routers/proposals/review-authority.ts":
    "whose request it is, compared with the viewer: it admits, it acts as nobody",
  "services/proposals/handed-over.ts":
    "held to be the row's own person, else nothing is handed over",
  "utils/proposal-visibility.ts": "compared with the viewer: who may see it",
  "services/surfaces/frame-read.ts":
    "handed to that same rule of who may see it",
  "services/proposals/record-gate.ts":
    "compared with the viewer: whose own history a request about a gone record is",
  "services/proposals/auto-apply-failed.ts":
    "the approval the pod itself kept, held to be the row's own reviewer",
};

/** Every source file under `dir`, tests left out. */
const sourcesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter(
      (f) =>
        f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.includes("__tests__")
    )
    .map((f) => join(dir, f));

const files = [
  join(SRC, "routers/proposals.ts"),
  join(SRC, "utils/proposal-visibility.ts"),
  ...[
    "routers/proposals",
    "services/proposals",
    "services/pod-hygiene",
    "services/entities",
    "services/surfaces",
    "services/governance",
  ].flatMap((dir) => sourcesIn(join(SRC, dir))),
];
const code = (path: string) => stripComments(readFileSync(path, "utf8"), "ts");
const readsOf = (text: string) => text.match(READS) ?? [];

describe("the person a request is applied for", () => {
  it("the scan sees a read of one", () => {
    for (const sample of [
      "const owner = raw.sourceId;",
      "(data.userId as string) || userId",
      "(proposal.data as Record<string, unknown> | null)?.sourceId",
      "sql`${proposals.data} ->> 'sourceId'`",
      "const personId = str(d.userId) ?? person;",
      "userId: w.userId,",
      "author: inner.author as string",
    ])
      expect(readsOf(sample), sample).toHaveLength(1);
    expect(readsOf("proposal.subjectUserId; winner.userId")).toEqual([]);
  });

  it("is not read from its payload", () => {
    expect(files.length).toBeGreaterThan(150);
    const found = files.filter((path) => readsOf(code(path)).length > 0);
    expect(found.map((path) => relative(SRC, path)).sort()).toEqual(
      Object.keys(NOT_ACTED_ON).sort()
    );
  });

  it("the pod's own filers of a merge name its person on the row", () => {
    const filers = [SRC, join(PACKAGES, "jobs/src")]
      .flatMap(sourcesIn)
      .flatMap((path) =>
        [...code(path).matchAll(/insertPendingProposal\(\{[\s\S]*?\n\s*\}\);/g)]
          .filter(([call]) => /proposalType: "merge"/.test(call))
          .map(([call]) => ({
            file: relative(PACKAGES, path),
            named: /subjectUserId: (?:params\.)?userId,/.test(call),
          }))
      );
    expect(filers.map((f) => f.file).sort()).toEqual([
      // A kind merged into another (`profile/merge`): a pod admin's.
      "api/src/services/pod-hygiene/retire-profile.ts",
      // Two records that look the same: filed for their owner.
      "jobs/src/workers/pod-hygiene-near-dup.ts",
    ]);
    expect(filers.filter((f) => !f.named)).toEqual([]);
  });
});
