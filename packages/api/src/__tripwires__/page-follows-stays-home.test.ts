/**
 * TRIPWIRE: what a made page remembers it shows (`documents.follows`, 0618)
 * never leaves with the page. No read answers it, no event, search index,
 * export or linked pod carries it. It lives beside the structure, and every
 * reader that leaves the structure out leaves it out too.
 *
 * WHAT IT SCANS: every non-test `.ts`/`.tsx` file under every
 * `packages/<pkg>/src` and `apps/<app>` (derived from the directories). A file
 * that reads or writes the column (`documents.follows`, `version.follows`, a
 * `follows: null|false`, or the module `follows.js`) must be listed below with
 * its reason, so whoever touches it next says here why, and keeps it out of
 * what leaves.
 *
 * Then the column lists every read goes through, and the linked pod's
 * payload, are checked for it directly.
 *
 * WHAT IT CANNOT SEE: a whole-row `select()` of `documents` that answers a
 * caller by hand; the answers are proved in `documents.slides.pglite.test.ts`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  documentReadColumns,
  documentVersionPreReleaseColumns,
  documents,
} from "@synap/database/schema";
import { withDefaultColumns } from "../access/scoped-db.js";

const BACKEND = fileURLToPath(new URL("../../../..", import.meta.url));

const HOME: Record<string, string> = {
  "packages/database/src/schema/documents.ts":
    "the column, and the reads that leave it out",
  "packages/database/src/utils/claim-document-revision.ts": "the one writer",
  "packages/database/src/repositories/document-repository.ts":
    "a page's create",
  "packages/api/src/routers/sync.ts": "a linked pod's copy clears it",
  "packages/api/src/access/scoped-db.ts": "every scoped read leaves it out",
  "packages/api/src/utils/stored-file-access.ts": "the file doors leave it out",
  "packages/api/src/utils/document-edit-access.ts":
    "its row type and reads leave it out",
  "packages/api/src/services/make-page/follows.ts": "working it out",
  "packages/api/src/services/make-page/make-page.ts":
    "written when a page is made",
  "packages/api/src/services/make-page/structure.ts":
    "written when a page is saved",
  "packages/api/src/services/make-page/deck.ts":
    "gives the save a deck's texts",
  "packages/api/src/services/make-page/page-layout.ts":
    "gives the save a page's texts",
  "packages/jobs/src/workers/snapshot-worker.ts":
    "a restore passes the version's",
};

const NAMES_IT =
  /\b(?:documents|documentVersions|version|claimed|data|options|input)\.follows\b|\bfollows: (?:null|false)\b|["'][^"']*\bfollows\.js["']|\bfollows: (?:documents|input)\b/;

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", ".next"].includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(full);
    else if (/\.tsx?$/.test(entry.name) && !entry.name.includes(".test."))
      yield full;
  }
}

describe("documents.follows stays home", () => {
  it("is named only where it is written, passed on and left out", () => {
    const roots = [
      ...readdirSync(join(BACKEND, "packages")).map((p) =>
        join(BACKEND, "packages", p, "src")
      ),
      ...readdirSync(join(BACKEND, "apps")).map((a) =>
        join(BACKEND, "apps", a)
      ),
    ].filter((dir) => existsSync(dir));
    let scanned = 0;
    const found: string[] = [];
    for (const root of roots)
      for (const file of sources(root)) {
        scanned++;
        if (NAMES_IT.test(readFileSync(file, "utf8")))
          found.push(relative(BACKEND, file));
      }
    expect(scanned).toBeGreaterThan(2_000);
    expect(found.sort()).toEqual(Object.keys(HOME).sort());
  });

  it("is in none of the column lists a read answers with", () => {
    expect(documentReadColumns).not.toHaveProperty("follows");
    expect(documentVersionPreReleaseColumns).toMatchObject({ follows: false });
    expect(
      (withDefaultColumns(documents, {}) as { columns?: object }).columns
    ).toMatchObject({ follows: false });
  });

  it("is not in what a linked pod is sent", () => {
    expect(
      readFileSync(
        join(BACKEND, "packages/jobs/src/workers/sync-push-files.ts"),
        "utf8"
      )
    ).not.toMatch(/follows/);
  });
});
