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
 *  - who may approve: its owner, never another person of no standing;
 *  - a person's own delete applies at once, an editor's of someone else's
 *    document is a proposal;
 *  - a restore finds the versions, the release and its pointer as they were,
 *    opens the room the delete archived (not one archived before), and is
 *    refused to an agent and to a person of no standing;
 *  - each reader that asks the table itself (not the shared floor) finds the
 *    document before its delete and not after: diagnose, the graph, a
 *    question's picture, a session's report, its outputs and its designs;
 *  - a release promoted while the document is being deleted marks nothing;
 *  - a create undone, then approved again: the new document takes the id, and
 *    a deleted one that holds a release refuses and stays;
 *  - the purge takes only what is over 30 days deleted and nothing keeps: a
 *    released document, a Library item and a record's body stay, with files.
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
    removedFiles: [] as string[],
    /** Runs once inside a promote, between its edit floor and its lock. */
    midPromote: null as null | (() => Promise<void>),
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
  getBoss: () => ({ send: async () => null }),
  // The fact a door owes: recorded, so the test reads what it names.
  oweEvent: async (_tx: unknown, fact: Record<string, unknown>) => {
    h.owed.push(fact);
    return { id: globalThis.crypto.randomUUID(), at: new Date() };
  },
  dispatchOwed: async () => 0,
}));
vi.mock("@synap/storage", () => ({
  storage: {
    delete: async (key: string) => {
      h.removedFiles.push(key);
    },
  },
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../../utils/fan-out-origin.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../utils/fan-out-origin.js")>();
  return {
    ...actual,
    resolveFanOutOrigin: async (
      ...args: Parameters<typeof actual.resolveFanOutOrigin>
    ) => {
      const act = h.midPromote;
      h.midPromote = null;
      await act?.();
      return actual.resolveFanOutOrigin(...args);
    },
  };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { and, db, eq, runWithActingAgent } from "@synap/database";
import { documents } from "@synap/database/schema";
import { loadReadableDocument } from "../../utils/document-edit-access.js";
import {
  DocumentDeleteRefusedError,
  applyDocumentDelete,
  documentDeleteApprovalRefusal,
  requestDocumentDelete,
} from "./delete-document.js";
import { restoreDocument } from "./restore-document.js";
import { purgeDeletedDocuments } from "./purge-deleted-documents.js";
import { resolveObjectKind } from "../diagnose/resolve-object-kind.js";
import { hydrationScopeWhere } from "../object-graph/graph-service.js";
import { findSessionDocumentId } from "../session-document/session-document.js";
import { SESSION_DOCUMENT_LABEL } from "../session-document/label.js";
import { readHeroMedia } from "../signals/signal-heroes.js";
import { whiteboardsRouter } from "../../routers/whiteboards.js";
import { listOutputsForSessions } from "../focus-sessions/session-outputs.js";
import { readSessionDesigns } from "../focus-sessions/session-designs.js";
import { promoteDocumentVersion } from "../document-versions/promote-release.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerDocumentExecutors } from "../../routers/proposals/executors/document.js";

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
  h.removedFiles.length = 0;
  h.midPromote = null;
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
    // Nothing about the document is owed; its person alone is told of the
    // request (a document in no space is theirs).
    const told = (f: Record<string, unknown>) =>
      f.subjectType === "notification";
    expect(h.owed.filter((f) => !told(f))).toEqual([]);
    expect(h.owed.filter(told).map((f) => f.userId)).toEqual([OWNER]);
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

/** Deleted `days` ago, with a stored file. */
async function seedDeleted(
  title: string,
  days: number,
  metadata: Record<string, unknown> = {}
): Promise<string> {
  const id = await seedDocument(title, metadata);
  await q(
    `update documents set storage_key = $2,
       deleted_at = now() - make_interval(days => $3::int) where id = $1`,
    [id, `files/${id}.md`, days]
  );
  return id;
}

async function seedRelease(documentId: string): Promise<string> {
  const versionId = randomUUID();
  await q(
    `insert into document_versions
       (id, document_id, version, content, size, author, author_id, kind, release_number, released_by, released_at)
     values ($1, $2, 1, 'v1', 2, 'user', $3, 'release', 1, $3, now())`,
    [versionId, documentId, OWNER]
  );
  await q(`update documents set released_version_id = $2 where id = $1`, [
    documentId,
    versionId,
  ]);
  return versionId;
}

const existing = async (ids: string[]) =>
  (
    await q<{ id: string }>(`select id from documents where id = any($1)`, [
      ids,
    ])
  )
    .map((r) => r.id)
    .sort();

describe("requestDocumentDelete: a person's own act", () => {
  it("the owner's delete applies at once and files nothing", async () => {
    const id = await seedDocument("Mine to delete");
    const before = await proposalCount();
    const done = await requestDocumentDelete({
      userId: OWNER,
      documentId: id,
    });
    expect(done.status).toBe("deleted");
    expect(await deletedAtOf(id)).not.toBeNull();
    expect(await proposalCount()).toBe(before);
  });

  it("an editor of the space asks: someone else's document waits for a yes", async () => {
    const workspaceId = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'W', $2, '{}'::jsonb)`,
      [workspaceId, OWNER]
    );
    for (const [user, role] of [
      [OWNER, "owner"],
      [STRANGER, "editor"],
    ] as const) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
        [randomUUID(), workspaceId, user, role]
      );
    }
    const id = await seedDocument("Shared in the space");
    await q(`update documents set workspace_id = $2 where id = $1`, [
      id,
      workspaceId,
    ]);
    const asked = await requestDocumentDelete({
      userId: STRANGER,
      documentId: id,
    });
    expect(asked.status).toBe("proposed");
    expect(await deletedAtOf(id)).toBeNull();
  });
});

describe("restoreDocument", () => {
  it("brings it back with its versions, its release and the room the delete closed", async () => {
    const id = await seedDocument("Back again");
    const release = await seedRelease(id);
    const room = randomUUID();
    const closedBefore = randomUUID();
    for (const [channel, status, lens] of [
      [room, "active", null],
      [closedBefore, "archived", randomUUID()],
    ] as const) {
      await q(
        `insert into channels (id, user_id, channel_type, status, context_object_type, context_object_id, metadata, updated_at)
         values ($1, $2, 'group', $3, 'document', $4, $5::jsonb, now() - interval '1 day')`,
        [
          channel,
          OWNER,
          status,
          id,
          JSON.stringify(lens ? { lensWorkspaceId: lens } : {}),
        ]
      );
    }
    await applyDocumentDelete({ documentId: id, userId: OWNER });
    h.owed.length = 0;

    await expect(
      restoreDocument({ documentId: id, userId: OWNER })
    ).resolves.toEqual({ documentId: id, title: "Back again", restored: true });

    await expect(loadReadableDocument(OWNER, id)).resolves.toMatchObject({
      id,
      releasedVersionId: release,
    });
    expect(
      await q(`select kind from document_versions where document_id = $1`, [id])
    ).toEqual([{ kind: "release" }]);
    expect(h.owed).toHaveLength(1);
    expect(h.owed[0]).toMatchObject({
      subjectType: "document",
      action: "restore",
      subjectId: id,
    });
    const rooms = await q<{ id: string; status: string }>(
      `select id, status from channels where context_object_id = $1`,
      [id]
    );
    expect(Object.fromEntries(rooms.map((r) => [r.id, r.status]))).toEqual({
      [room]: "active",
      [closedBefore]: "archived",
    });
    // Again: nothing to do, no second fact.
    await expect(
      restoreDocument({ documentId: id, userId: OWNER })
    ).resolves.toMatchObject({ restored: false });
    expect(h.owed).toHaveLength(1);
  });

  it("is refused to a person of no standing, and to an agent", async () => {
    const id = await seedDeleted("Not theirs", 1);
    await expect(
      restoreDocument({ documentId: id, userId: STRANGER })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      runWithActingAgent(AGENT, () =>
        restoreDocument({ documentId: id, userId: OWNER })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await deletedAtOf(id)).not.toBeNull();
  });
});

describe("purgeDeletedDocuments", () => {
  it("removes what is over 30 days deleted, with its files, and nothing else", async () => {
    const old = await seedDeleted("Old", 31);
    const recent = await seedDeleted("Recent", 29);
    const live = await seedDocument("Live");
    const released = await seedDeleted("Released", 400);
    await seedRelease(released);
    // An older release the pointer no longer names keeps it as well.
    const onceReleased = await seedDeleted("Once released", 400);
    await seedRelease(onceReleased);
    await q(`update documents set released_version_id = null where id = $1`, [
      onceReleased,
    ]);
    const library = await seedDeleted("Saved link", 400, {
      importItem: { kind: "url" },
    });
    const body = await seedDeleted("Body of a deleted record", 400);
    await seedEntityBody(body, "Gone record", true);
    const kept = [recent, live, released, onceReleased, library, body];

    await expect(purgeDeletedDocuments()).resolves.toEqual({
      purged: 1,
      failed: 0,
    });

    expect(await existing([old, ...kept])).toEqual([...kept].sort());
    expect(h.removedFiles).toEqual([`files/${old}.md`]);
  });
});

describe("readers that ask the table themselves", () => {
  const READERS: Array<[string, (id: string) => Promise<boolean>]> = [
    ["diagnose", async (id) => (await resolveObjectKind(id, OWNER)) !== null],
    [
      "the graph",
      async (id) =>
        (
          await db
            .select({ id: documents.id })
            .from(documents)
            .where(
              and(
                eq(documents.id, id),
                hydrationScopeWhere("document", documents, OWNER)
              )
            )
        ).length === 1,
    ],
    [
      "a question's picture",
      async (id) => (await readHeroMedia([{ kind: "document", id }])).size > 0,
    ],
  ];
  it.each(READERS)("%s: found, then not", async (_name, finds) => {
    const id = await seedDocument("Read me");
    expect(await finds(id)).toBe(true);
    await applyDocumentDelete({ documentId: id, userId: OWNER });
    expect(await finds(id)).toBe(false);
  });

  it("a version read by its own id: found, then not", async () => {
    const id = await seedDocument("Versioned");
    const versionId = await seedRelease(id);
    const read = () =>
      whiteboardsRouter
        .createCaller({ authenticated: true, userId: OWNER } as never)
        .getVersionPreview({ versionId });
    await expect(read()).resolves.toMatchObject({ version: { id: versionId } });
    await applyDocumentDelete({ documentId: id, userId: OWNER });
    await expect(read()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a session's deleted report is no report, until it is restored", async () => {
    const sessionId = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, goal, status) values ($1, $2, 'Work', 'active')`,
      [sessionId, OWNER]
    );
    const id = await seedDocument("Report");
    await q(
      `insert into artifacts (id, session_id, user_id, kind, ref_id, title, props)
       values ($1, $2, $3, 'document', $4, 'Report', $5::jsonb)`,
      [
        randomUUID(),
        sessionId,
        OWNER,
        id,
        JSON.stringify({ expectedLabel: SESSION_DOCUMENT_LABEL }),
      ]
    );
    expect(await findSessionDocumentId(sessionId)).toBe(id);
    await applyDocumentDelete({ documentId: id, userId: OWNER });
    expect(await findSessionDocumentId(sessionId)).toBeNull();
    await restoreDocument({ documentId: id, userId: OWNER });
    expect(await findSessionDocumentId(sessionId)).toBe(id);
  });

  it("a session's deleted page is no design, and its output has no live name or preview", async () => {
    const sessionId = randomUUID();
    const id = await seedDocument("Page as it is named now");
    await q(`update documents set type = 'html' where id = $1`, [id]);
    await q(
      `insert into artifacts (id, session_id, user_id, kind, ref_id, title)
       values ($1, $2, $3, 'document', $4, 'Page as it was attached')`,
      [randomUUID(), sessionId, OWNER, id]
    );
    const sessions = [{ id: sessionId, userId: OWNER, expectedOutputs: [] }];
    const output = async () =>
      (await listOutputsForSessions(db, sessions, [OWNER])).get(sessionId)!
        .outputs[0]!;
    const designs = async () =>
      (await readSessionDesigns(db, sessions, OWNER))
        .get(sessionId)!
        .map((d) => d.id);

    expect(await designs()).toEqual([id]);
    expect(await output()).toMatchObject({
      title: "Page as it is named now",
      media: { documentId: id, documentType: "html" },
    });

    await applyDocumentDelete({ documentId: id, userId: OWNER });
    expect(await designs()).toEqual([]);
    // The session's own ledger still says it made something.
    expect((await output()).title).toBe("Page as it was attached");
    expect(await output()).not.toHaveProperty("media");
  });
});

describe("a release promoted while its document is being deleted", () => {
  it("is refused and marks nothing", async () => {
    const id = await seedDocument("Racing");
    const versionId = randomUUID();
    await q(
      `insert into document_versions (id, document_id, version, content, size, author, author_id)
       values ($1, $2, 1, 'v1', 2, 'user', $3)`,
      [versionId, id, OWNER]
    );
    let deletedMidWay = false;
    h.midPromote = async () => {
      await applyDocumentDelete({ documentId: id, userId: OWNER });
      deletedMidWay = true;
    };

    await expect(
      promoteDocumentVersion({
        documentId: id,
        versionId,
        userId: OWNER,
        proposalId: randomUUID(),
      })
    ).rejects.toMatchObject({
      name: "DocumentReleaseError",
      code: "NOT_FOUND",
    });

    // It passed the edit floor: the lock is what refused it.
    expect(deletedMidWay).toBe(true);
    expect(
      await q(
        `select v.release_number, d.released_version_id
           from document_versions v join documents d on d.id = v.document_id
          where v.id = $1`,
        [versionId]
      )
    ).toEqual([{ release_number: null, released_version_id: null }]);
  });
});

describe("a document create that was undone, then approved again", () => {
  /** The proposal's own document, deleted by the undo. */
  async function seedUndone(): Promise<{ id: string; proposalId: string }> {
    const id = await seedDeleted("First copy", 1);
    const proposalId = randomUUID();
    await q(
      `insert into proposals (id, target_type, target_id, proposal_type, status, data, created_by)
       values ($1, 'document', $2, 'create', 'pending', '{"actsWithAccountOf":null}'::jsonb, $3)`,
      [proposalId, id, OWNER]
    );
    await q(`update documents set source_proposal_id = $2 where id = $1`, [
      id,
      proposalId,
    ]);
    return { id, proposalId };
  }
  const approve = (id: string, proposalId: string) => {
    registerDocumentExecutors();
    return proposalExecRegistry.resolve("document/create", "create")!.execute({
      proposal: {
        id: proposalId,
        targetType: "document",
        proposalType: "create",
        targetId: id,
        workspaceId: null,
        agentUserId: null,
        // An external link: a document with no bytes to upload.
        data: { title: "Second copy", url: "https://example.test/doc" },
      },
      payload: {},
      userId: OWNER,
      input: { proposalId },
      deps: {
        emitProposalReviewed: () => undefined,
        reportProposalOutcome: () => undefined,
      },
    } as never);
  };
  const titleOf = async (id: string) =>
    (
      await q<{ title: string }>(`select title from documents where id = $1`, [
        id,
      ])
    )[0]?.title;

  it("the deleted copy gives its id to the one approved now", async () => {
    const { id, proposalId } = await seedUndone();
    await expect(approve(id, proposalId)).resolves.toMatchObject({
      primaryId: id,
    });
    expect(await titleOf(id)).toBe("Second copy");
    expect(await deletedAtOf(id)).toBeNull();
    expect(h.removedFiles).toEqual([`files/${id}.md`]);
  });

  it("one that holds a release refuses, and stays as it was", async () => {
    const { id, proposalId } = await seedUndone();
    await seedRelease(id);
    await expect(approve(id, proposalId)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await titleOf(id)).toBe("First copy");
    expect(await deletedAtOf(id)).not.toBeNull();
    expect(h.removedFiles).toEqual([]);
  });
});
