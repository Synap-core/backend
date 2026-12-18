/**
 * EDITING MAKES IT YOURS through the real door: a person's `documents.update`
 * stores the AI sections it changed as the person's, in the same write.
 * Real router and real content-revision claim on PGlite; stubbed: storage (an
 * in-memory blob map), the audit log, side effects and the owed fact, the
 * read-only guard.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID, createHash } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  blobs: new Map<string, string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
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
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // The update owes its fact (durable events E-gamma); not under test here.
  const { stubOwedFacts } = await import("../__tests__/owed-facts.js");
  return {
    ...actual,
    ...stubOwedFacts(),
    emitSideEffects: vi.fn(async () => undefined),
  };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { documentsRouter } from "./documents.js";

const USER = randomUUID();
const WS = randomUUID();
const DOC = randomUUID();
const KEY = `${USER}/documents/${DOC}.md`;
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const section = (id: string, owner: string, body: string) =>
  [
    `::::synap-section{id="${id}" owner="${owner}" authorName="Claude Code" proposal="p-1"}`,
    `## ${id}`,
    "",
    body,
    "::::",
  ].join("\n");
const stored = (...blocks: string[]) => `# Notes\n\n${blocks.join("\n\n")}\n`;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    USER,
    "p@example.test",
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [WS, USER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, USER]
  );
  await q(
    `insert into documents (id, title, type, mime_type, workspace_id, user_id, storage_key, current_version, content_revision, created_at, updated_at)
     values ($1,'Notes','markdown','text/markdown',$2,$3,$4,1,1,now(),now())`,
    [DOC, WS, USER, KEY]
  );
});

const ctx = { authenticated: true, userId: USER, workspaceId: WS } as never;

async function revision(): Promise<number> {
  return (
    await q<{ r: number }>(
      `select content_revision as r from documents where id = $1`,
      [DOC]
    )
  ).rows[0]!.r;
}

describe("documents.update: editing an AI section makes it the person's", () => {
  it("stores the edited AI section as human and leaves the untouched one with the agent", async () => {
    h.blobs.set(
      KEY,
      stored(section("a", "ai", "One."), section("b", "ai", "Two."))
    );
    await documentsRouter.createCaller(ctx).update({
      documentId: DOC,
      baseRevision: await revision(),
      delta: [
        {
          content: stored(
            section("a", "ai", "One, edited by me."),
            section("b", "ai", "Two.")
          ),
        },
      ],
    } as never);
    const text = h.blobs.get(KEY)!;
    expect(text).toContain(section("a", "human", "One, edited by me."));
    expect(text).toContain(section("b", "ai", "Two."));
  });

  it("a save that changes no AI section leaves every owner as it was", async () => {
    h.blobs.set(KEY, stored(section("a", "ai", "One.")));
    await documentsRouter.createCaller(ctx).update({
      documentId: DOC,
      baseRevision: await revision(),
      delta: [
        {
          content: stored(section("a", "ai", "One.")).replace(
            "# Notes",
            "# Renamed"
          ),
        },
      ],
    } as never);
    expect(h.blobs.get(KEY)).toContain(section("a", "ai", "One."));
  });
});
