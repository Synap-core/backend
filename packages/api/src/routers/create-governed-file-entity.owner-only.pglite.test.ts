/**
 * An OWNER-ONLY file through the REAL governed file door
 * (`createGovernedFileEntityFromBuffer({ workspaceId: null })`) and the REAL
 * `entities.create`, on PGlite: the one door of a file with no space (the PDF
 * export of a private document, finding 3725e619, via the media door's
 * `home: { kind: "owner-only" }`).
 *
 * Pinned, for a person who OWNS a space (so a default space exists to leak
 * into):
 *  - the entity AND its document have no `workspace_id` and no
 *    `home_workspace_id` (never the space the person owns);
 *  - the owner reads both through the access layer, a member of that space
 *    reads neither;
 *  - non-vacuity: a file filed FOR the space (`workspaceId: W`) IS readable by
 *    its member, so the readers can see a shared file;
 *  - the same holds when the pod's `file` kind is workspace-scoped (the door
 *    names the file pod-wide, `global: true`, so no placement rung can home it).
 *
 * Stubbed: governance (allowed), audit, events, the object store (an in-memory
 * `upload`). Cannot see: production Postgres constraints, the real store.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...(await import("../__tests__/owed-facts.js")).stubOwedFacts(),
  emitSideEffects: async () => {},
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    storage: {
      buildPath: (u: string, k: string, id: string, ext: string) =>
        `${u}/${k}/${id}.${ext}`,
      upload: async (key: string, body: string | Buffer) => ({
        url: key,
        path: key,
        size: body.length,
        checksum: "sha256:x",
      }),
      objectUrl: async (key: string) => key,
      delete: async () => undefined,
    },
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { ProfileResolutionService } from "@synap/database";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import { entitiesRouter } from "./entities.js";
import { createGovernedFileEntityFromBuffer } from "./create-governed-file-entity.js";
import { loadReadableDocument } from "../utils/document-edit-access.js";

const OWNER = randomUUID();
const MEMBER = randomUUID(); // a member of W, not the author
const W = randomUUID(); // the space OWNER owns: the default space a bug would use

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  for (const u of [OWNER, MEMBER]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      u,
      `${u}@x.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,$3)`,
      [randomUUID(), u, u === OWNER ? "owner" : "member"]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, workspace_type, settings) values ($1,'Studio',$2,'team','{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$2,$5,'editor')`,
    [randomUUID(), W, OWNER, randomUUID(), MEMBER]
  );
  // The production shape: `file` is a POD-scope kind.
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'file','File','kind','system','pod',true,'{}'::jsonb,null)`,
    [randomUUID()]
  );
}, 120_000);

const store = (workspaceId: string | null) =>
  createGovernedFileEntityFromBuffer({
    buffer: Buffer.from(`%PDF-1.4 ${randomUUID()}`),
    mimeType: "application/pdf",
    filename: "export.pdf",
    title: "Export",
    userId: OWNER,
    workspaceId,
    scopes: ["hub-protocol.read", "hub-protocol.write"],
  });

async function placement(fileEntityId: string, documentId: string) {
  const entity = (
    await q<{ ws: string | null; home: string | null }>(
      `select workspace_id as ws, home_workspace_id as home from entities where id = $1`,
      [fileEntityId]
    )
  ).rows[0];
  const doc = (
    await q<{ ws: string | null }>(
      `select workspace_id as ws from documents where id = $1`,
      [documentId]
    )
  ).rows[0];
  return { entity, doc };
}

const entityReadBy = async (userId: string, id: string) => {
  try {
    await entitiesRouter
      .createCaller({ authenticated: true, userId, workspaceId: null } as never)
      .get({ id } as never);
    return true;
  } catch (err) {
    if ((err as { code?: string }).code === "NOT_FOUND") return false;
    throw err;
  }
};
const documentReadBy = async (userId: string, id: string) => {
  try {
    await loadReadableDocument(userId, id);
    return true;
  } catch (err) {
    if ((err as { code?: string }).code === "NOT_FOUND") return false;
    throw err;
  }
};

describe("an owner-only file through the real governed file door", () => {
  it("has no space on the entity or its document; the owner reads it, the space's member does not", async () => {
    const made = await store(null);
    expect(made.status).toBe("created");
    const { fileEntityId, documentId } = made as {
      fileEntityId: string;
      documentId: string;
    };
    const where = await placement(fileEntityId, documentId);
    expect(where.entity).toEqual({ ws: null, home: null });
    expect(where.doc).toEqual({ ws: null });
    expect(await entityReadBy(OWNER, fileEntityId)).toBe(true);
    expect(await documentReadBy(OWNER, documentId)).toBe(true);
    expect(await entityReadBy(MEMBER, fileEntityId)).toBe(false);
    expect(await documentReadBy(MEMBER, documentId)).toBe(false);
  });

  it("non-vacuity: a file filed for the space IS readable by its member", async () => {
    const made = (await store(W)) as {
      fileEntityId: string;
      documentId: string;
    };
    const where = await placement(made.fileEntityId, made.documentId);
    expect(where.entity!.home).toBe(W);
    expect(await entityReadBy(MEMBER, made.fileEntityId)).toBe(true);
    expect(await documentReadBy(MEMBER, made.documentId)).toBe(true);
  });

  it("a workspace-scoped `file` kind does not home it either (it is named pod-wide)", async () => {
    await q(
      `update profiles set entity_scope = 'workspace' where slug = 'file'`
    );
    ProfileResolutionService.invalidateEntityScopeCache("file");
    try {
      const made = (await store(null)) as {
        fileEntityId: string;
        documentId: string;
      };
      const where = await placement(made.fileEntityId, made.documentId);
      expect(where.entity).toEqual({ ws: null, home: null });
      expect(await entityReadBy(MEMBER, made.fileEntityId)).toBe(false);
    } finally {
      await q(`update profiles set entity_scope = 'pod' where slug = 'file'`);
      ProfileResolutionService.invalidateEntityScopeCache("file");
    }
  });
});
