/**
 * Every door that hands out a board's content, through the real routers on
 * PGlite: what the board says is there, never the name or a field of what is
 * placed on it. The stored body is left as it was. Which doors exist is
 * derived in `__tripwires__/board-content-readers.tripwire.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  files: new Map<string, string>(),
  signed: [] as string[],
  gated: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    uploadDocumentVersionSnapshot: async (input: { content: string }) => {
      h.files.set("version", input.content);
      return { content: input.content, storageKey: null };
    },
    storedVersionValues: (s: { content: string }) => ({ content: s.content }),
  };
});
vi.mock("@synap/storage", () => ({
  storage: {
    downloadBuffer: async (key: string) => {
      const body = h.files.get(key);
      if (body === undefined)
        throw Object.assign(new Error(`no file ${key}`), { name: "NoSuchKey" });
      return Buffer.from(body, "utf-8");
    },
    upload: async (key: string, body: Buffer) => {
      h.files.set(key, body.toString("utf-8"));
      return { path: key, url: key, size: body.length };
    },
    getSignedUrl: async (key: string) => {
      h.signed.push(key);
      return key;
    },
  },
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { documentsRouter } from "../../routers/documents.js";
import { hubViewsRouter } from "../../routers/hub-protocol/views.js";
import { viewsRouter } from "../../routers/views.js";
import { whiteboardsRouter } from "../../routers/whiteboards.js";
import { loadSignableDocument } from "../../utils/stored-file-access.js";
import { loadPatchDocument } from "../document-patch/apply-document-patch.js";
import { servedBody } from "../document-patch/read-document-at.js";
import { publicBodyFormat } from "../sharing/public-read.js";

const [ALICE, WS, INLINE_DOC, STORED_DOC, INLINE_VIEW, STORED_VIEW, VERSION] =
  Array.from({ length: 7 }, () => randomUUID());
const q = (sql: string, params: unknown[]) => h.client!.query(sql, params);

const at = { typeName: "shape", x: 0, y: 0, parentId: "page:p", meta: {} };
const BODY = JSON.stringify({
  store: {
    "page:p": { typeName: "page", id: "page:p", name: "Page 1" },
    "shape:card": {
      ...at,
      id: "shape:card",
      type: "entityCard",
      props: {
        w: 1,
        h: 1,
        entityId: "e1",
        title: "SECRET name",
        properties: { salary: "SECRET field" },
        status: "SECRET status",
      },
    },
    "shape:view": {
      ...at,
      id: "shape:view",
      type: "view",
      props: { w: 1, h: 1, viewId: "v1", title: "SECRET view" },
    },
    "shape:sticky": {
      ...at,
      id: "shape:sticky",
      type: "sticky",
      props: { w: 1, h: 1, content: "Call Bob" },
    },
  },
  // An old list nothing reads: it stays in the file, and goes nowhere.
  elements: [{ text: "SECRET old list" }],
});

const ctx = () =>
  ({
    db: h.db,
    authenticated: true,
    userId: ALICE,
    workspaceId: WS,
    workspaceRole: "owner",
  }) as never;
const documents = () => documentsRouter.createCaller(ctx());
const views = () => viewsRouter.createCaller(ctx());

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into workspaces (id, name, owner_id) values ($1,'s',$2)`, [
    WS,
    ALICE,
  ]);
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
    [WS, ALICE]
  );
  h.files.set("k/board", BODY);
  for (const [doc, view, key] of [
    [INLINE_DOC, INLINE_VIEW, null],
    [STORED_DOC, STORED_VIEW, "k/board"],
  ]) {
    await q(
      `insert into documents (id, workspace_id, user_id, title, type, mime_type, storage_key, current_version) values ($1,$2,$3,'Board','whiteboard','application/json',$4,1)`,
      [doc, WS, ALICE, key]
    );
    await q(
      `insert into document_versions (id, document_id, version, content, author, author_id) values ($1,$2,1,$3,'user',$4)`,
      [doc === INLINE_DOC ? VERSION : randomUUID(), doc, BODY, ALICE]
    );
    await q(
      `insert into views (id, workspace_id, user_id, name, type, document_id) values ($1,$2,$3,'Board','whiteboard',$4)`,
      [view, WS, ALICE, doc]
    );
  }
});

/** What was handed out: the placed ids and the person's words, no copy. */
function expectReferences(answer: unknown) {
  const text = JSON.stringify(answer);
  expect(text).not.toContain("SECRET");
  for (const kept of ["e1", "v1", "Call Bob"]) expect(text).toContain(kept);
}

describe("a board's content, as it is handed out", () => {
  const reads: Array<[string, () => Promise<unknown>]> = [
    [
      "the document (documents.get; the page frame and the agents' read use it)",
      async () => (await documents().get({ documentId: INLINE_DOC! })).content,
    ],
    [
      "the document at its latest (documents.getAt; the Hub's `at`)",
      async () =>
        (await documents().getAt({ documentId: INLINE_DOC!, at: "latest" }))
          .content,
    ],
    [
      "the document at a version",
      async () =>
        (await documents().getAt({ documentId: INLINE_DOC!, at: VERSION! }))
          .content,
    ],
    [
      "a version preview (documents)",
      async () =>
        (await documents().getVersionPreview({ versionId: VERSION! })).content,
    ],
    [
      "a version preview (whiteboards)",
      async () =>
        whiteboardsRouter
          .createCaller(ctx())
          .getVersionPreview({ versionId: VERSION! }),
    ],
    [
      "the view, from its stored file (views.get)",
      async () => (await views().get({ id: STORED_VIEW! })).content,
    ],
    [
      "the view, executed (views.execute)",
      async () => (await views().execute({ id: INLINE_VIEW! })).content,
    ],
    [
      "the text an AI judge reads of a session's output",
      async () => servedBody("whiteboard", BODY),
    ],
  ];
  it.each(reads)("%s", async (_door, read) => {
    expectReferences(await read());
    expect(h.files.get("k/board")).toBe(BODY);
  });

  it("the raw file is not signed, the text editor does not open it", async () => {
    expect(await loadSignableDocument(ALICE!, STORED_DOC!)).toBeUndefined();
    await expect(loadPatchDocument(STORED_DOC!)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(h.signed).toEqual([]);
  });

  it("a public link serves no board body", () => {
    expect(publicBodyFormat("whiteboard")).toBeNull();
  });

  it("another document's body is served as it is", () => {
    expect(servedBody("markdown", "SECRET is a word")).toBe("SECRET is a word");
  });
});

describe("a board saved whole", () => {
  it("is stored as references (views.save)", async () => {
    await views().save({
      id: STORED_VIEW!,
      content: { version: 1, category: "canvas", ...JSON.parse(BODY) },
    });
    expectReferences(h.files.get("k/board"));
    expectReferences(h.files.get("version"));
    // The file as it was is kept aside, once.
    expect(h.files.get("k/board.original")).toBe(BODY);
  });

  it("takes no old list from a caller that still sends one", async () => {
    const { store } = JSON.parse(BODY);
    await views().updateContent({
      viewId: STORED_VIEW!,
      version: 1,
      store,
      elements: [{ text: "SECRET new list" }],
    });
    expectReferences(h.files.get("k/board"));
    expect(JSON.parse(String(h.files.get("k/board")))).not.toHaveProperty(
      "elements"
    );
  });
});

describe("content no board could be opened from", () => {
  const BAD = { version: 1 as const, category: "canvas", store: { error: {} } };
  const doors: Array<[string, () => Promise<unknown>]> = [
    [
      "views.create",
      () =>
        views().create({
          name: "Board",
          type: "whiteboard",
          workspaceId: WS,
          initialContent: BAD,
        } as never),
    ],
    ["views.save", () => views().save({ id: STORED_VIEW!, content: BAD })],
    [
      "views.updateContent",
      () =>
        views().updateContent({
          viewId: STORED_VIEW!,
          version: 1,
          store: BAD.store,
        }),
    ],
    [
      "the agents' door, before it files a request",
      () =>
        hubViewsRouter
          .createCaller({
            db: h.db,
            authenticated: true,
            userId: ALICE,
            workspaceId: WS,
            apiKeyId: "key-1",
            scopes: ["hub-protocol.read", "hub-protocol.write"],
          } as never)
          .updateContent({
            userId: ALICE!,
            viewId: STORED_VIEW!,
            version: 1,
            store: BAD.store,
          } as never),
    ],
  ];
  it.each(doors)("%s refuses it, and says what to send", async (_d, write) => {
    const files = JSON.stringify([...h.files]);
    const requests = await q(`select id from proposals`, []);
    await expect(write()).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(
        /not a board: .*"error".*Nothing was written.*`store: \{\}`/s
      ),
    });
    expect(JSON.stringify([...h.files])).toBe(files);
    expect(await q(`select id from proposals`, [])).toEqual(requests);
  });
});
