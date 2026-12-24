/**
 * A project's own board: the project's writing members draw on it, only its
 * owner renames, re-scopes or deletes it (founder, 24 Dec 2026, decision
 * 8e10d5f2). PGlite with every @synap/database table, the REAL document room
 * floor and view doors.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an editor member gets an `edit` room and write ticket, writes content and
 *    places shapes; a viewer member only reads; a non-member sees nothing;
 *  - that member cannot rename, delete, or replace the metadata; the owner can;
 *  - the project's owner deletes it with no member row (making a project
 *    writes none);
 *  - any OTHER view stays owner-only to delete: a space editor cannot delete
 *    a colleague's space view (the delete passes the row's owner only for a
 *    project's board);
 *  - every OTHER object exposed to the same project (an ordinary whiteboard, a
 *    scoped bento, a session's scoped board) stays read-only for the member.
 *
 * Faked: storage, the board's records, the realtime bridge (`fetch`), delivery
 * side effects. NEEDS-DOGFOOD: two people in one running room.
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
    applies: [] as Array<Record<string, any>>,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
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

const fakeStorage = vi.hoisted(() => ({
  buildPath: (...parts: string[]) => parts.join("/"),
  upload: async (key: string, body: Buffer) => ({
    url: `memory://${key}`,
    path: key,
    size: body.length,
    checksum: "test",
  }),
  delete: async () => undefined,
}));

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    uploadDocumentVersionSnapshot: async (input: { content: string }) => ({
      storageUrl: "memory://version",
      storageKey: "version",
      size: input.content.length,
      mimeType: "application/json",
      checksum: "test",
      contentPreview: input.content,
    }),
  };
});
vi.mock("@synap/storage", () => ({ storage: fakeStorage }));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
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
// The floor (`resolveBoardView`) is real; only the records are faked.
vi.mock("./read-board-scene.js", async (orig) => {
  const actual = await orig<typeof import("./read-board-scene.js")>();
  return {
    ...actual,
    loadBoardRecords: async () => ({
      records: {},
      source: "new",
      asOf: new Date().toISOString(),
    }),
  };
});
vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
  if (!String(url).endsWith("/apply"))
    return new Response("{}", { status: 200 });
  const body = JSON.parse(init?.body ?? "{}");
  h.applies.push(body);
  return new Response(
    JSON.stringify({
      roomId: "room",
      applied: true,
      target: "stored",
      put: body.put?.length ?? 0,
      patched: 0,
      removed: 0,
      skipped: [],
    }),
    { status: 200 }
  );
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  pgliteTableDdl,
  viewsScopedSurfaceIndexDdl,
} from "../../__tests__/pglite-ddl.js";
import { resolveBoardOfPlace } from "./scoped-board.js";
import { placeOnBoard } from "./place-on-board.js";
import { resolveDocumentRoomAccess } from "../../utils/document-edit-access.js";
import { issueRoomTicket } from "../realtime/room-ticket.js";
import { viewsRouter } from "../../routers/views.js";

const OWNER = randomUUID(); // made the board
const EDITOR = randomUUID(); // project editor
const VIEWER = randomUUID(); // project viewer
const OUTSIDER = randomUUID(); // in no project
const ADMIN = randomUUID(); // project admin, never opened a board
const PROJECT = randomUUID();
// A second project of the same people: one scoped whiteboard per project.
const SESSION_PROJECT = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const as = (userId: string) =>
  viewsRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);

let boardId: string;
let boardDoc: string;
// A view the editor owns: a board in no space takes entities and views only.
let editorViewId: string;

/** An exposed, pod-wide view of the project (its own board when `metadata` says so). */
async function exposedView(
  type: string,
  metadata: Record<string, unknown>,
  projectId = PROJECT,
  owner = OWNER
) {
  const id = randomUUID();
  const documentId = randomUUID();
  await q(
    `insert into documents (id, user_id, type, title, storage_url, storage_key, size, mime_type) values ($1, $2, $3, $3, 'memory://x', 'x', 2, 'application/json')`,
    [documentId, owner, type]
  );
  await q(
    `insert into views (id, user_id, project_id, type, name, document_id, exposed_at, exposed_by, metadata, config) values ($1, $2, $3, $4, 'Other', $5, now(), $2, $6::jsonb, '{}'::jsonb)`,
    [id, owner, projectId, type, documentId, JSON.stringify(metadata)]
  );
  return { id, documentId };
}

const draw = (userId: string, viewId: string) =>
  as(userId).updateContent({ viewId, version: 1, store: {} });

const place = (userId: string) =>
  placeOnBoard({
    viewId: boardId,
    userId,
    request: {
      resources: [{ kind: "view", viewId: editorViewId }],
    },
  } as never);

const ticket = (userId: string, documentId: string) =>
  issueRoomTicket({
    userId,
    documentId,
    mayWrite: true,
    apiKeyId: randomUUID(),
  });

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await h.client!.exec(viewsScopedSurfaceIndexDdl());
  for (const [i, id] of [OWNER, EDITOR, VIEWER, OUTSIDER, ADMIN].entries()) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `p${i}@x.test`]
    );
  }
  for (const project of [PROJECT, SESSION_PROJECT]) {
    await q(
      `insert into projects (id, user_id, name) values ($1, $2, 'Launch')`,
      [project, OWNER]
    );
    for (const [user, role] of [
      [OWNER, "owner"],
      [EDITOR, "editor"],
      [VIEWER, "viewer"],
      [ADMIN, "admin"],
    ] as const) {
      await q(
        `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, $4)`,
        [randomUUID(), project, user, role]
      );
    }
  }
  const made = await resolveBoardOfPlace({
    userId: OWNER,
    place: { kind: "project", projectId: PROJECT },
  });
  boardId = made.viewId!;
  editorViewId = (await exposedView("table", {}, PROJECT, EDITOR)).id;
  boardDoc = (
    await q<{ document_id: string }>(
      `select document_id from views where id = $1`,
      [boardId]
    )
  ).rows[0]!.document_id;
}, 120_000);

beforeEach(() => {
  h.applies = [];
});

describe("a project's own board", () => {
  it("an editor member gets a write room and ticket, a viewer reads, an outsider nothing", async () => {
    expect(await resolveDocumentRoomAccess(EDITOR, boardDoc)).toBe("edit");
    expect(await ticket(EDITOR, boardDoc)).toMatchObject({
      ok: true,
      access: "edit",
    });
    expect(await resolveDocumentRoomAccess(VIEWER, boardDoc)).toBe("read");
    expect(await ticket(VIEWER, boardDoc)).toMatchObject({
      ok: true,
      access: "read",
    });
    expect(await resolveDocumentRoomAccess(OUTSIDER, boardDoc)).toBe("none");
    expect(await ticket(OUTSIDER, boardDoc)).toEqual({
      ok: false,
      reason: "not_found",
    });
  });

  it("an editor member writes its content and places on it", async () => {
    await expect(draw(EDITOR, boardId)).resolves.toMatchObject({
      success: true,
    });
    await expect(
      as(EDITOR).save({
        id: boardId,
        content: { version: 1, category: "canvas", store: {} },
      })
    ).resolves.toBeDefined();
    const placed = await place(EDITOR);
    expect(placed.created).toBeDefined();
    expect(h.applies).toHaveLength(1);
  });

  it("a viewer and an outsider write nothing", async () => {
    for (const userId of [VIEWER, OUTSIDER]) {
      await expect(draw(userId, boardId)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(place(userId)).rejects.toThrow();
    }
    expect(h.applies).toHaveLength(0);
  });

  it("a member cannot rename, re-scope or delete it; the owner can", async () => {
    const forbidden = { code: "FORBIDDEN" };
    await expect(
      as(EDITOR).update({ id: boardId, name: "Mine" })
    ).rejects.toMatchObject(forbidden);
    await expect(
      as(EDITOR).update({ id: boardId, metadata: { scopedSurface: false } })
    ).rejects.toMatchObject(forbidden);
    await expect(
      as(EDITOR).save({
        id: boardId,
        content: { version: 1, category: "canvas", store: {} },
        metadata: { scopedSurface: false },
      })
    ).rejects.toMatchObject(forbidden);
    await expect(as(EDITOR).delete({ id: boardId })).rejects.toMatchObject(
      forbidden
    );
    await as(OWNER).update({ id: boardId, name: "Plan" });
    await as(OWNER).delete({ id: boardId });
    const left = await q(`select id from views where id = $1`, [boardId]);
    expect(left.rows).toHaveLength(0);
  });

  // The rule's two disagreeing inputs (founder, 24 Dec 2026: the project's
  // owner and admins delete its board): the editor who OPENED it (the row's
  // owner, allowed under the old rule) is refused; an admin who never opened
  // it (refused under the old rule, and by the repository's owner filter) is
  // allowed.
  it("the project's owner or an admin deletes it, not the editor who opened it", async () => {
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, name) values ($1, $2, 'Spring')`,
      [project, OWNER]
    );
    for (const [user, role] of [
      [OWNER, "owner"],
      [EDITOR, "editor"],
      [ADMIN, "admin"],
    ] as const) {
      await q(
        `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, $4)`,
        [randomUUID(), project, user, role]
      );
    }
    // The project's board, its row owned by the editor who opened it.
    const { id } = await exposedView(
      "whiteboard",
      { scopedSurface: true },
      project,
      EDITOR
    );

    await expect(as(EDITOR).delete({ id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(as(VIEWER).delete({ id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await as(ADMIN).delete({ id });
    const left = await q(`select id from views where id = $1`, [id]);
    expect(left.rows).toHaveLength(0);
  });

  // A project made writes no member row for its maker: the project's own
  // owner (`projects.user_id`) still deletes its board.
  it("the project's owner deletes its board without a member row", async () => {
    const maker = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [maker, `${maker}@x.test`]
    );
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, name) values ($1, $2, 'Autumn')`,
      [project, maker]
    );
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), project, EDITOR]
    );
    const { id } = await exposedView(
      "whiteboard",
      { scopedSurface: true },
      project,
      EDITOR
    );
    await as(maker).delete({ id });
    const left = await q(`select id from views where id = $1`, [id]);
    expect(left.rows).toHaveLength(0);
  });

  it("every other exposed object of the project stays read-only", async () => {
    const others = [
      await exposedView("whiteboard", {}),
      await exposedView("bento", { scopedSurface: true }),
      await exposedView(
        "whiteboard",
        { scopedSurface: true, sessionId: randomUUID() },
        SESSION_PROJECT
      ),
    ];
    for (const other of others) {
      expect(await resolveDocumentRoomAccess(EDITOR, other.documentId)).toBe(
        "read"
      );
      await expect(draw(EDITOR, other.id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
  });
});

// Only a project's own board is deleted past its row's owner. Any other view
// stays owner-only: a writer of its space passes the write floor, and the
// delete still reaches only their own row (as before #2606).
describe("any other view", () => {
  it("a space editor cannot delete a colleague's space view; its owner can", async () => {
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, provisioning_status, settings) values ($1, 'Team', $2, 'ready', '{}'::jsonb)`,
      [space, OWNER]
    );
    for (const [user, role] of [
      [OWNER, "owner"],
      [EDITOR, "editor"],
    ] as const) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
        [randomUUID(), space, user, role]
      );
    }
    const id = randomUUID();
    await q(
      `insert into views (id, user_id, workspace_id, type, name, metadata, config) values ($1, $2, $3, 'table', 'Deals', '{}'::jsonb, '{}'::jsonb)`,
      [id, OWNER, space]
    );
    const rows = async () =>
      (await q(`select id from views where id = $1`, [id])).rows;

    await expect(as(EDITOR).delete({ id })).rejects.toThrow("View not found");
    expect(await rows()).toHaveLength(1);
    await as(OWNER).delete({ id });
    expect(await rows()).toHaveLength(0);
  });
});
