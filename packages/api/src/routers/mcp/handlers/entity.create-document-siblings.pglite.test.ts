/**
 * `synap_create_document` refuses a new document that is a new VERSION of one
 * the person has (`services/document-siblings/`): agents kept writing "Plan
 * v2", "Plan v3 (extends plan v2)" beside the plan, and the text rule against
 * it was ignored (28 Dec 2026).
 *
 * Driven through the MCP handler into the REAL look-up and the REAL hub
 * `documents.createDocument` on PGlite: the assertions are on the reply and on
 * the number of stored documents.
 *
 * Stubbed: the governance gate (always auto-apply; its own tests), storage,
 * audit log, side effects, the scoped-key middleware.
 *
 * Negative control: return no `same` from `findDocumentSiblings` and the three
 * refusal cases go red. Not covered: `attachTo` and `entityId` through the
 * handler (their rule, `forAnObject`, is in `title-match.test.ts`).
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID, createHash } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  blobs: new Map<string, string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const { databaseMock } = await import("@synap/database/testing");
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  // ONE database however often this factory runs: the fixtures and the code
  // under test must read the same rows.
  h.client ??= new PGlite() as unknown as NonNullable<typeof h.client>;
  const db = drizzle(h.client as unknown as InstanceType<typeof PGlite>, {
    schema,
  });
  return databaseMock(
    importOriginal as () => Promise<Record<string, unknown>>,
    {
      db,
      getDb: async () => db,
      eventRepository: {
        append: async () => ({ id: randomUUID() }),
        emitCompleted: async () => undefined,
      },
    }
  );
});

vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => {
      const text = Buffer.isBuffer(body) ? body.toString("utf-8") : body;
      h.blobs.set(key, text);
      const checksum = `sha256:${createHash("sha256").update(text).digest("hex")}`;
      return { url: key, path: key, size: text.length, checksum };
    },
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
  },
}));

vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
}));
vi.mock("../../../middleware/api-key-auth.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../middleware/api-key-auth.js")
    >();
  const { t } =
    await vi.importActual<typeof import("../../../trpc.js")>(
      "../../../trpc.js"
    );
  return { ...actual, scopedProcedure: () => t.procedure };
});
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { documentsRouter as hubDocumentsRouter } from "../../hub-protocol/documents.js";
import { entityHandlers } from "./entity.js";
import type { McpToolContext } from "./shared.js";

const USER = randomUUID();
const COLLEAGUE = randomUUID();
const SPACE = randomUUID();
const OTHER_SPACE = randomUUID();
const SESSION = randomUUID();

const TITLE = "Plan: markdown as the write surface, layouts and outputs";
const TITLE_V3 =
  "Plan v3: markdown as the write surface, layouts and outputs (extends plan v2)";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

interface Reply {
  isError?: boolean;
  status?: string;
  code?: string;
  documentId?: string;
  existing?: Array<{
    id: string;
    title: string;
    link: string;
    currentVersion: number;
  }>;
  next?: string;
  warnings?: string[];
}

/** The MCP call, with the REAL hub documents router as its caller. */
async function mcpCreate(
  args: Record<string, unknown>,
  extra: Partial<McpToolContext> = {}
): Promise<Reply> {
  const caller = {
    documents: hubDocumentsRouter.createCaller({
      userId: USER,
      scopes: [],
    } as never),
  };
  const result = (await entityHandlers.synap_create_document!({
    toolName: "synap_create_document",
    args: { content: "Text.", ...args },
    userId: USER,
    apiKeyScopes: ["mcp.read", "mcp.write"],
    caller,
    lensCaller: caller,
    workspaceAccessible: true,
    confinedWorkspaceId: SPACE,
    ...extra,
  } as unknown as McpToolContext)) as {
    isError?: boolean;
    content: Array<{ text?: string }>;
  };
  return {
    ...(JSON.parse(result.content[0]!.text!) as Reply),
    ...(result.isError ? { isError: true } : {}),
  };
}

/** A stored document, as one already on the pod. */
async function existing(
  title: string,
  over: {
    userId?: string;
    space?: string;
    type?: string;
    deleted?: boolean;
    session?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_key, current_version, deleted_at)
     values ($1,$2,$3,$4,$5,$6,4,$7)`,
    [
      id,
      over.userId ?? USER,
      over.space ?? SPACE,
      title,
      over.type ?? "markdown",
      `k/${id}.md`,
      over.deleted ? new Date().toISOString() : null,
    ]
  );
  if (over.session)
    await q(
      `insert into artifacts (id, user_id, kind, ref_id, title, session_id) values ($1,$2,'document',$3,$4,$5)`,
      [randomUUID(), USER, id, title, over.session]
    );
  return id;
}

const documentCount = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from documents`))[0]!.n;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [USER, COLLEAGUE])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
  for (const ws of [SPACE, OTHER_SPACE]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
      [ws, USER]
    );
    for (const id of [USER, COLLEAGUE])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
        [randomUUID(), ws, id]
      );
  }
}, 120_000);

beforeEach(async () => {
  await q(`delete from artifacts`);
  await q(`delete from documents`);
});

describe("synap_create_document refuses a new version of an existing document", () => {
  it("THE LIVE CASE: nothing is written, and the reply is the next call", async () => {
    const id = await existing(TITLE);
    const res = await mcpCreate({ title: TITLE_V3 });
    expect(res).toMatchObject({
      isError: true,
      status: "refused",
      code: "DOCUMENT_EXISTS",
      existing: [{ id, title: TITLE, currentVersion: 4 }],
    });
    expect(res.existing![0]!.link).toContain(`/open/${id}`);
    expect(res.next).toContain(
      `synap_update_document({documentId: "${id}", baseRevision, ops})`
    );
    expect(res.next).toContain("synap_list_document_versions");
    expect(await documentCount()).toBe(1);
  });

  it("`whyNew` passes; a blank one does not", async () => {
    await existing(TITLE);
    const blank = await mcpCreate({ title: TITLE_V3, whyNew: "  " });
    expect(blank.status).toBe("refused");
    const res = await mcpCreate({
      title: TITLE_V3,
      whyNew: "The person asked to keep the first plan as it was sent.",
    });
    expect(res.status).toBe("created");
    expect(await documentCount()).toBe(2);
  });

  it("a document of the same session is found in another space", async () => {
    const id = await existing(TITLE, { space: OTHER_SPACE, session: SESSION });
    const res = await mcpCreate({ title: TITLE_V3 }, { sessionId: SESSION });
    expect(res.status).toBe("refused");
    expect(res.existing!.map((d) => d.id)).toEqual([id]);
  });
});

describe("synap_create_document writes everything else", () => {
  it("another subject of the same sort: no refusal, no warning", async () => {
    await existing("Report: agent costs in December");
    const res = await mcpCreate({
      title: "Report: what the document editor cannot do",
    });
    expect(res.status).toBe("created");
    expect(res.warnings ?? []).toEqual([]);
  });

  it("a close title in another space: written, and the reply names it", async () => {
    const id = await existing(TITLE, { space: OTHER_SPACE });
    const res = await mcpCreate({ title: TITLE_V3 });
    expect(res.status).toBe("created");
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings![0]).toContain(id);
  });

  it("a deleted document, a page and a colleague's document do not count", async () => {
    await existing(TITLE, { deleted: true });
    await existing(TITLE, { type: "html" });
    await existing(TITLE, { userId: COLLEAGUE });
    const res = await mcpCreate({ title: TITLE_V3 });
    expect(res.status).toBe("created");
    expect(res.warnings ?? []).toEqual([]);
  });

  it("a page may carry its document's title", async () => {
    await existing(TITLE);
    const res = await mcpCreate({
      title: TITLE,
      type: "html",
      content: "<!doctype html><p>Plan</p>",
    });
    expect(res.status).toBe("created");
  });
});
