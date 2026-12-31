/**
 * The picture of an HTML page (`documents.picture`, frame contract 67), asked
 * through the frame read table (`runFrameReadOp`), the real procedure and the
 * real read floor, on PGlite. Only the blob store and the queue are stood in.
 *
 * Principals: OWNER, STRANGER (no way to the page), GUEST (a project guest:
 * released versions only).
 *
 * Rows, each ruling out a wrong outcome (what to revert to see it red):
 *  - STRANGER is refused exactly as `documents.get` refuses them, with nothing
 *    read from storage (revert: load the row without `loadReadableDocument`);
 *  - the current content's picture is answered in the reader's mode;
 *  - after an edit, or in an older look, the kept picture is NOT answered: the
 *    page is `pending` and its picture is asked for (revert: the
 *    `contentRevision` / `look` match in `readPagePicture`);
 *  - a fresh failure is `none` with why and asks nothing; an old one asks
 *    again (revert: `RETRY_FAILED_AFTER_MS`);
 *  - a pod that draws none, a document that is no page, a picture over the
 *    cap: `none`, each with its own word;
 *  - GUEST sees the released version's picture, never the draft's, through
 *    `versions.preview` too (revert: the `isReleasedOnlyReader` branches);
 *  - a storage failure throws, never "no picture";
 *  - the largest picture fits the bridge's answer cap.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  blobs: new Map<string, Buffer>(),
  downloads: [] as string[],
  enqueue: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("@synap/storage", () => ({
  storage: {
    downloadBuffer: async (key: string) => {
      h.downloads.push(key);
      const blob = h.blobs.get(key);
      if (!blob) throw new Error(`no blob ${key}`);
      return blob;
    },
  },
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  enqueuePagePreview: h.enqueue,
}));
vi.mock("../../middleware/api-key-auth.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../middleware/api-key-auth.js")>();
  const { t } =
    await vi.importActual<typeof import("../../trpc.js")>("../../trpc.js");
  return { ...actual, scopedProcedure: () => t.procedure };
});
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import {
  PAGE_PREVIEW_HEIGHT,
  PAGE_PREVIEW_MAX_BYTES,
  PAGE_PREVIEW_WIDTH,
  pagePreviewLook,
} from "@synap/database";
import {
  cellBridgeAnswer,
  type PagePictureAnswer,
} from "@synap-core/types/cell-bridge";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { documentsRouter } from "../../routers/documents.js";
import { runFrameReadOp } from "../surfaces/frame-read-ops.js";

const OWNER = randomUUID();
const STRANGER = randomUUID();
const GUEST = randomUUID();
const W = randomUUID();
const P = randomUUID();
const PAGE = randomUUID();
const RELEASE = randomUUID();
const DRAFT = randomUUID();

const DRAWN = "sha256:drawn";
const RELEASED = "sha256:released";
const REVISION = 4;

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const ctxOf = (userId: string) =>
  ({ userId, authenticated: true, workspaceId: null }) as never;
const picture = (userId: string, params: Record<string, string> = {}) =>
  runFrameReadOp(
    ctxOf(userId),
    "documents.picture",
    { documentId: PAGE, ...params },
    null
  ) as Promise<PagePictureAnswer>;
const setPage = (
  metadata: unknown,
  over: { type?: string; mime?: string } = {}
) =>
  q(
    `update documents set metadata = $2::jsonb, type = $3, mime_type = $4 where id = $1`,
    [
      PAGE,
      JSON.stringify(metadata),
      over.type ?? "html",
      over.mime ?? "text/html",
    ]
  );
const refusalOf = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (err) {
    const { code, message } = err as { code?: string; message: string };
    return { code, message };
  }
  return "answered";
};
const url = (bytes: string) =>
  `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`;

let look = "";
const entry = (over: Record<string, unknown> = {}) => ({
  key: "dark.jpg",
  lightKey: "light.jpg",
  look,
  renderedAt: "2026-12-27T00:00:00.000Z",
  contentRevision: REVISION,
  ...over,
});

beforeAll(async () => {
  await import("@synap/database");
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [OWNER, STRANGER, GUEST]) {
    await q(`insert into users (id, email) values ($1,$2)`, [
      u,
      `${u}@example.test`,
    ]);
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), W, OWNER]
  );
  await q(
    `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'guest')`,
    [randomUUID(), P, GUEST]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_key, mime_type,
       current_version, last_saved_version, content_revision, metadata, released_version_id,
       size, created_at, updated_at)
     values ($1,$2,$3,'Offer','html','page.html','text/html',2,2,$4,'{}'::jsonb,$5,0,now(),now())`,
    [PAGE, OWNER, W, REVISION, RELEASE]
  );
  for (const [id, version, checksum, release] of [
    [RELEASE, 1, RELEASED, 1],
    [DRAFT, 2, DRAWN, null],
  ] as const) {
    await q(
      `insert into document_versions (id, document_id, version, content, storage_key, mime_type,
         size, author, author_id, checksum, kind, release_number, released_by, released_at)
       values ($1,$2,$3,'x',$4,'text/html',0,'user',$5,$6,$7,$8,$9,$10)`,
      [
        id,
        PAGE,
        version,
        `versions/${id}`,
        OWNER,
        checksum,
        release ? "release" : "draft",
        release,
        release ? OWNER : null,
        release ? new Date("2026-12-01T00:00:00Z") : null,
      ]
    );
  }
  const E = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, title, document_id) values ($1,$2,$3,'e',$4)`,
    [E, OWNER, W, PAGE]
  );
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
     values ($1,$2,$3,$4,$5,'visible_to')`,
    [randomUUID(), OWNER, W, E, P]
  );
  look = await pagePreviewLook(h.db as never);
}, 120_000);

beforeEach(async () => {
  h.enqueue.mockReset();
  h.downloads = [];
  h.blobs = new Map([
    ["dark.jpg", Buffer.from("dark")],
    ["light.jpg", Buffer.from("light")],
    ["released.jpg", Buffer.from("released")],
  ]);
  vi.stubEnv("PAGE_RENDER_URL", "http://page-render:3000");
  await setPage({ pagePreviews: { [DRAWN]: entry() } });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("who may see a page's picture", () => {
  it("refuses a viewer without access exactly as documents.get does", async () => {
    const asDocument = await refusalOf(
      documentsRouter.createCaller(ctxOf(STRANGER)).get({ documentId: PAGE })
    );
    expect(asDocument).toMatchObject({ code: "NOT_FOUND" });
    expect(await refusalOf(picture(STRANGER))).toEqual(asDocument);
    expect(h.downloads).toEqual([]);
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("shows a guest the released version's picture, never the draft's", async () => {
    expect(await picture(GUEST)).toEqual({
      status: "none",
      reason: "not-drawn",
    });
    await setPage({
      pagePreviews: {
        [DRAWN]: entry(),
        [RELEASED]: { key: "released.jpg", renderedAt: "x" },
      },
    });
    expect(await picture(GUEST)).toMatchObject({
      status: "ready",
      versionId: RELEASED,
      dataUrl: url("released"),
    });
    const preview = documentsRouter.createCaller(ctxOf(GUEST)).versions.preview;
    expect((await preview({ documentId: PAGE })).dataUrl).toBe(url("released"));
    expect(
      await refusalOf(preview({ documentId: PAGE, versionId: DRAFT }))
    ).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("the current version's picture", () => {
  it("is answered in the reader's mode", async () => {
    expect(await picture(OWNER)).toEqual({
      status: "ready",
      versionId: DRAWN,
      width: PAGE_PREVIEW_WIDTH,
      height: PAGE_PREVIEW_HEIGHT,
      dataUrl: url("dark"),
    });
    expect(await picture(OWNER, { theme: "light" })).toMatchObject({
      dataUrl: url("light"),
    });
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it.each([
    ["the page was edited since", { contentRevision: REVISION - 1 }],
    ["it was drawn in another look", { look: undefined }],
  ])("is pending, and asked for, when %s", async (_name, over) => {
    await setPage({ pagePreviews: { [DRAWN]: entry(over) } });
    expect(await picture(OWNER)).toEqual({ status: "pending" });
    expect(h.enqueue).toHaveBeenCalledWith({ documentId: PAGE });
  });

  it("is none, with why, after a fresh failure; an old failure is tried again", async () => {
    const failed = (at: string) => ({
      pagePreviewError: {
        reason: "internal words",
        at,
        look,
        contentRevision: REVISION,
      },
    });
    await setPage(failed(new Date().toISOString()));
    expect(await picture(OWNER)).toEqual({ status: "none", reason: "failed" });
    expect(h.enqueue).not.toHaveBeenCalled();
    await setPage(failed("2026-01-01T00:00:00.000Z"));
    expect(await picture(OWNER)).toEqual({ status: "pending" });
    expect(h.enqueue).toHaveBeenCalledTimes(1);
  });

  it("is none on a pod that draws no pictures, which asks for nothing", async () => {
    vi.stubEnv("PAGE_RENDER_URL", "");
    await setPage({});
    expect(await picture(OWNER)).toEqual({ status: "none", reason: "off" });
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("is none for a document that is not a page", async () => {
    await setPage({}, { type: "markdown", mime: "text/markdown" });
    expect(await picture(OWNER)).toEqual({
      status: "none",
      reason: "not-a-page",
    });
  });

  it("throws when the kept picture cannot be read, never 'no picture'", async () => {
    h.blobs.clear();
    await expect(picture(OWNER)).rejects.toThrow(/no blob/);
  });

  it("fits the bridge's answer cap at its largest, and is refused above it", async () => {
    h.blobs.set("dark.jpg", Buffer.alloc(PAGE_PREVIEW_MAX_BYTES, 1));
    const largest = await picture(OWNER);
    expect(largest.status).toBe("ready");
    expect(cellBridgeAnswer("1", largest, "documents.picture")).toHaveProperty(
      "data"
    );
    h.blobs.set("dark.jpg", Buffer.alloc(PAGE_PREVIEW_MAX_BYTES + 1, 1));
    expect(await picture(OWNER)).toEqual({
      status: "none",
      reason: "too-large",
    });
  });
});
