/**
 * The governed document delete (`document/delete`, plan 76ca8582), on PGlite
 * with EVERY schema table (`pgliteAllTablesDdl`, never a hand-built DDL) and
 * the REAL gate: only delivery side effects (events, audit, realtime) are
 * stubbed.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an agent's ask is a PENDING proposal stamped with that agent, and the
 *    document is untouched (rules out "the agent's delete applied");
 *  - each refusal is named and files NOTHING: another object's body (a live
 *    entity; a deleted entity does not hold it), a live publication (a revoked
 *    one does not), a Library item;
 *  - the apply sets `deleted_at` (the row stays), owes its fact under the
 *    DOCUMENT'S space (the realtime fan-out dropped a null one), and a second
 *    apply finds nothing;
 *  - the shared read floor then hides the document (`loadReadableDocument`),
 *    which it did not before;
 *  - who may approve: its owner, never another person of no standing.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    owed: [] as Array<Record<string, unknown>>,
    /** Every stored file a door deleted. */
    removed: [] as string[],
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // ONE connection: a transaction body runs on the same handle.
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
  // The fact a door owes: recorded, so the test reads what it names.
  oweEvent: async (_tx: unknown, fact: Record<string, unknown>) => {
    h.owed.push(fact);
    return { id: globalThis.crypto.randomUUID(), at: new Date() };
  },
  dispatchOwed: async () => 0,
}));
vi.mock("@synap/storage", () => ({
  storage: { delete: async (key: string) => void h.removed.push(key) },
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { loadReadableDocument } from "../../utils/document-edit-access.js";
import { deleteDocumentAndBlobs } from "../../utils/delete-document-and-blobs.js";
import {
  DocumentDeleteRefusedError,
  applyDocumentDelete,
  documentDeleteApprovalRefusal,
  requestDocumentDelete,
} from "./delete-document.js";

const OWNER = randomUUID();
const STRANGER = randomUUID();
const AGENT = randomUUID();
let NOTE_PROFILE = "";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

async function seedDocument(
  title: string,
  metadata: Record<string, unknown> = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, metadata)
     values ($1, $2, null, $3, 'markdown', $4::jsonb)`,
    [id, OWNER, title, JSON.stringify(metadata)]
  );
  return id;
}

async function seedEntityBody(
  documentId: string,
  title: string,
  deleted = false
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, document_id, deleted_at)
     values ($1, $2, null, $3, 'note', $4, '{}'::jsonb, $5, $6)`,
    [id, OWNER, NOTE_PROFILE, title, documentId, deleted ? new Date() : null]
  );
  return id;
}

async function seedShare(documentId: string, revoked: boolean): Promise<void> {
  await q(
    `insert into resource_shares (id, resource_type, resource_id, audience, state, published_at, revoked_at)
     values (gen_random_uuid(), 'document', $1, 'public', 'published', now(), $2)`,
    [documentId, revoked ? new Date() : null]
  );
}

const deletedAtOf = async (id: string) => {
  const rows = await q<{ deleted_at: unknown }>(
    `select deleted_at from documents where id = $1`,
    [id]
  );
  expect(rows).toHaveLength(1); // a soft delete never removes the row
  return rows[0]!.deleted_at;
};

const proposalCount = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from proposals`))[0]!.n;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, email] of [
    [OWNER, "owner@x.test"],
    [STRANGER, "stranger@x.test"],
  ] as const) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, email]
    );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, OWNER]
  );
  const [profile] = await q<{ id: string }>(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(),'note','Note','kind','system','pod',null,true,'{}'::jsonb) returning id`
  );
  NOTE_PROFILE = profile!.id;
}, 120_000);

beforeEach(() => {
  h.owed.length = 0;
});

describe("requestDocumentDelete: an agent's ask", () => {
  it("is a pending proposal stamped with the agent, and the document is untouched", async () => {
    const id = await seedDocument("Mistaken memo");

    const filed = await requestDocumentDelete({
      userId: OWNER,
      agentUserId: AGENT,
      documentId: id,
      reasoning: "Made it twice",
    });

    expect(filed.status).toBe("proposed");
    if (filed.status !== "proposed") throw new Error("unreachable");
    const [row] = await q<Record<string, unknown>>(
      `select status, agent_user_id, target_type, target_id, proposal_type
       from proposals where id = $1`,
      [filed.proposalId]
    );
    expect(row).toEqual({
      status: "pending",
      agent_user_id: AGENT,
      target_type: "document",
      target_id: id,
      proposal_type: "delete",
    });
    expect(await deletedAtOf(id)).toBeNull();
    expect(h.owed).toEqual([]);
  });
});

describe("requestDocumentDelete: each refusal is named and files nothing", () => {
  it("the body of a live record names the record", async () => {
    const id = await seedDocument("Body text");
    await seedEntityBody(id, "Launch plan");
    const before = await proposalCount();

    await expect(
      requestDocumentDelete({
        userId: OWNER,
        agentUserId: AGENT,
        documentId: id,
      })
    ).rejects.toMatchObject({
      name: "DocumentDeleteRefusedError",
      code: "body_of_entity",
      message: expect.stringContaining("Launch plan"),
    });
    expect(await proposalCount()).toBe(before);
    expect(await deletedAtOf(id)).toBeNull();
  });

  it("the body of a record that is itself deleted holds nothing: the ask is filed", async () => {
    const id = await seedDocument("Orphaned body");
    await seedEntityBody(id, "Gone record", true);

    const filed = await requestDocumentDelete({
      userId: OWNER,
      agentUserId: AGENT,
      documentId: id,
    });
    expect(filed.status).toBe("proposed");
  });

  it("a live publication says to unpublish first; a revoked one does not hold it", async () => {
    const live = await seedDocument("Published memo");
    await seedShare(live, false);
    const before = await proposalCount();

    const err = await requestDocumentDelete({
      userId: OWNER,
      agentUserId: AGENT,
      documentId: live,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DocumentDeleteRefusedError);
    expect((err as DocumentDeleteRefusedError).code).toBe("published");
    expect((err as Error).message).toMatch(/unpublish it first/);
    expect(await proposalCount()).toBe(before);

    const revoked = await seedDocument("Once published memo");
    await seedShare(revoked, true);
    const filed = await requestDocumentDelete({
      userId: OWNER,
      agentUserId: AGENT,
      documentId: revoked,
    });
    expect(filed.status).toBe("proposed");
  });

  it("a Library item goes through the Library's own door", async () => {
    const id = await seedDocument("Saved link", {
      importItem: { kind: "url" },
    });
    await expect(
      requestDocumentDelete({
        userId: OWNER,
        agentUserId: AGENT,
        documentId: id,
      })
    ).rejects.toMatchObject({ code: "library_item" });
  });
});

describe("a board's file and the copies kept beside it", () => {
  const KEY = "users/u/whiteboards/b.json";
  async function seedBoard(withView: boolean): Promise<string> {
    const id = await seedDocument("Board");
    await q(
      `update documents set type = 'whiteboard', storage_key = $2 where id = $1`,
      [id, KEY]
    );
    if (withView)
      await q(
        `insert into views (id, user_id, name, type, document_id) values ($1, $2, 'Board', 'whiteboard', $3)`,
        [randomUUID(), OWNER, id]
      );
    h.removed = [];
    return id;
  }

  it("a live board does not go to the trash: nothing is removed", async () => {
    const id = await seedBoard(true);
    await expect(
      applyDocumentDelete({ documentId: id, userId: OWNER })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await deletedAtOf(id)).toBeNull();
    expect(h.removed).toEqual([]);
  });

  it("in the trash, from where it can come back: every file stays", async () => {
    const id = await seedBoard(false);
    await applyDocumentDelete({ documentId: id, userId: OWNER });
    expect(await deletedAtOf(id)).not.toBeNull();
    expect(h.removed).toEqual([]);
  });

  it("deleted for good: the board and its copies go together", async () => {
    const id = await seedBoard(false);
    await deleteDocumentAndBlobs(id);
    expect(await q(`select id from documents where id = $1`, [id])).toEqual([]);
    expect(h.removed.sort()).toEqual([KEY, `${KEY}.bak`, `${KEY}.original`]);
  });
});

describe("applyDocumentDelete and the read floor", () => {
  it("sets deleted_at, owes the fact under the document's space, and the floor then hides it", async () => {
    const id = await seedDocument("To delete");
    await expect(loadReadableDocument(OWNER, id)).resolves.toMatchObject({
      id,
    });

    const applied = await applyDocumentDelete({
      documentId: id,
      userId: OWNER,
    });

    expect(applied).toEqual({ documentId: id, title: "To delete" });
    expect(await deletedAtOf(id)).not.toBeNull();
    expect(h.owed).toHaveLength(1);
    expect(h.owed[0]).toMatchObject({
      subjectType: "document",
      action: "delete",
      subjectId: id,
      workspaceId: null, // this document is pod-wide: a space's would name it
    });
    // The shared read floor no longer answers for it.
    await expect(loadReadableDocument(OWNER, id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // And a second delete finds nothing to delete.
    await expect(
      applyDocumentDelete({ documentId: id, userId: OWNER })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("the apply re-reads the refusals: a document that became a body since the ask is kept", async () => {
    const id = await seedDocument("Became a body");
    await seedEntityBody(id, "Adopter");
    await expect(
      applyDocumentDelete({ documentId: id, userId: OWNER })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("Adopter"),
    });
    expect(await deletedAtOf(id)).toBeNull();
  });
});

describe("documentDeleteApprovalRefusal: who may approve", () => {
  it("its owner may; a person of no standing may not", async () => {
    const doc = { workspaceId: null, userId: OWNER };
    expect(await documentDeleteApprovalRefusal(OWNER, doc)).toBeNull();
    expect(await documentDeleteApprovalRefusal(STRANGER, doc)).toMatch(
      /Only the owner of this document/
    );
  });
});
