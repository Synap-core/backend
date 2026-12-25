/**
 * Every file that reads a stored body, a version's content, or signs a stored
 * file, DERIVED from the code: each says why no copy of a placed thing's name
 * or fields leaves with it when the body is a board's. A new reader, or one
 * that is gone, fails here until it says so.
 *
 *  references  it hands out `boardReferences` of the content (checked: the
 *              file names the helper);
 *  not-a-board it only ever reads another kind of body, for the reason given;
 *  server      the server's own copy, handed to no reader.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../../..");
const READS =
  /\bdownloadBuffer\(|\breadDocumentVersion(?:Content|Buffer)\(|\bdocumentVersions\.content\b|\bgetSignedUrl\(|\breadCurrentDocumentBody\(|\bgetBytes\(|\breadLiveRecords\(|\bloadBoardRecords\(/;
const HELPER =
  /\b(?:boardReferences|boardContentReferences|boardBodyReferences|boardWrittenText|servedBody|servedViewContent)\(/;

type Why = "references" | readonly ["not-a-board" | "server", string];
const api = (path: string) => `packages/api/src/${path}`;

const LEDGER: Record<string, Why> = {
  [api("routers/documents.ts")]: "references",
  [api("routers/views.ts")]: "references",
  [api("routers/whiteboards.ts")]: "references",
  [api("services/document-patch/read-document-at.ts")]: "references",
  [api("services/focus-sessions/evaluations/judge-material.ts")]: "references",
  [api("services/whiteboards/read-board-scene.ts")]: "references",
  "packages/database/src/utils/document-body-text.ts": "references",

  [api("routers/captures.ts")]: ["not-a-board", "a capture's source text"],
  [api("routers/file-upload.ts")]: [
    "not-a-board",
    "uploaded files; `loadSignableDocument` refuses a board",
  ],
  [api("routers/files.ts")]: [
    "server",
    "pod admins only, a raw storage path: the operator's own store",
  ],
  [api("routers/hub-protocol/rest/entities.ts")]: [
    "not-a-board",
    "the file just uploaded",
  ],
  [api("routers/mcp/handlers/files.ts")]: ["not-a-board", "a file entity"],
  [api("services/captures/give-to-agent.ts")]: [
    "not-a-board",
    "a capture's source text",
  ],
  [api("services/designs/app-kit.ts")]: ["not-a-board", "a file entity"],
  [api("services/document-generate/generate-document.ts")]: [
    "not-a-board",
    "an office template",
  ],
  [api("services/document-patch/apply-document-patch.ts")]: [
    "not-a-board",
    "`loadPatchDocument` refuses a board",
  ],
  [api("services/document-patch/draft-merge.ts")]: [
    "not-a-board",
    "the draft of a text edit, which refuses a board",
  ],
  [api("services/document-title/backfill-title-heading.ts")]: [
    "not-a-board",
    "markdown documents",
  ],
  [api("services/entity-body/promote-property-to-body.ts")]: [
    "not-a-board",
    "an entity's text body",
  ],
  [api("services/event-sync/storybook-sync.ts")]: [
    "not-a-board",
    "a file entity",
  ],
  [api("services/focus-sessions/rerun-session.ts")]: [
    "not-a-board",
    "captured and imported sources",
  ],
  [api("services/imports/build.ts")]: ["not-a-board", "an import's files"],
  [api("services/intake/capture-room.ts")]: [
    "not-a-board",
    "a capture's source text",
  ],
  [api("services/intake/structure-again.ts")]: [
    "not-a-board",
    "a capture's source text",
  ],
  [api("services/library/ask-lane.ts")]: ["not-a-board", "library items"],
  [api("services/library/light-read-deps.ts")]: [
    "not-a-board",
    "library items",
  ],
  [api("services/media-copy/library-handoff.ts")]: ["not-a-board", "media"],
  [api("services/pdf/run-pdf-verb.ts")]: ["not-a-board", "a PDF's bytes"],
  [api("services/sharing/public-read.ts")]: [
    "not-a-board",
    "`publicBodyFormat` serves no board",
  ],
  [api("services/surfaces/frame-room-reads.ts")]: [
    "not-a-board",
    "a room's file",
  ],
  [api("services/surfaces/inspect.ts")]: ["not-a-board", "an HTML page"],
  [api("services/document-versions/promote-release.ts")]: [
    "server",
    "copies a version row; answers no content",
  ],
  [api("services/document-versions/propose-release.ts")]: [
    "server",
    "checks a version row; answers no content",
  ],
  [api("services/whiteboards/place-on-board.ts")]: [
    "server",
    "plans a placement; answers shape ids",
  ],
  "packages/database/src/scripts/backfill-yjs-version-rows.ts": [
    "server",
    "a repair script",
  ],
  "packages/database/src/services/entity-body-service.ts": [
    "server",
    "the storage reader itself; its board callers are above",
  ],
  "packages/database/src/utils/claim-document-revision.ts": [
    "server",
    "checkpoints the previous body",
  ],
  "packages/database/src/utils/document-version-storage.ts": [
    "server",
    "the storage reader itself; its board callers are above",
  ],
  "packages/jobs/src/workers/entity-embedding.ts": [
    "not-a-board",
    "an entity's text body",
  ],
  "packages/jobs/src/workers/snapshot-worker.ts": [
    "server",
    "saves and restores versions",
  ],
  "packages/jobs/src/workers/sync-push-files.ts": [
    "server",
    "copies the pod to its owner's other pod",
  ],
  "packages/realtime/src/yjs-server.ts": [
    "server",
    "the live board, whose readers receive it through its room",
  ],
};

const files = readdirSync(join(ROOT, "packages"))
  .filter((pkg) => pkg !== "storage" && pkg !== "test-e2e")
  .map((pkg) => `packages/${pkg}/src`)
  .concat("apps/api/src")
  .filter((dir) => existsSync(join(ROOT, dir)))
  .flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" }).map(
      (path) => `${dir}/${path.split("\\").join("/")}`
    )
  )
  .filter(
    (path) =>
      path.endsWith(".ts") &&
      !/\.(?:test|d)\.ts$|\/__(?:tests|tripwires)__\//.test(path)
  );
/** Code only: a comment that names a reader is not one. */
const code = (path: string) =>
  readFileSync(join(ROOT, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("who reads a stored body", () => {
  const readers = files.filter((path) => READS.test(code(path)));

  it("is exactly this list", () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(readers.sort()).toEqual(Object.keys(LEDGER).sort());
  });

  it.each(Object.keys(LEDGER).filter((f) => LEDGER[f] === "references"))(
    "%s hands out references",
    (path) => {
      expect(code(path)).toMatch(HELPER);
    }
  );

  it("notifications, templates and exports read no board body", () => {
    const apart = readers.filter((path) =>
      /notif|template|export|pack|market|shar/i.test(
        path.replace(/^packages\/[^/]+\/src\//, "")
      )
    );
    expect(apart).toEqual([api("services/sharing/public-read.ts")]);
  });
});
