/**
 * The board of a place, through the ONE resolver (`resolveScopedSurface`)
 * and the place door by place (`placeOnBoard` with `place`), on PGlite with
 * every @synap/database table and the board index as migration 0573 writes it.
 *
 * Rows, each ruling out a wrong outcome:
 *  - two members of one pod: each gets their OWN pod board (0166's index made
 *    the second a conflict), and both share ONE space board;
 *  - `create: false` on a place with no board answers null and writes no row;
 *  - a person who cannot read the space, a project they cannot see, and a key
 *    bound to another space are refused, and nothing is made;
 *  - placing by place on a place with no board makes the board, places on
 *    it, and the first shape on the empty board is centred on (0, 0); the
 *    second call lands on the same board.
 *
 * Faked: storage (the canvas file), the board's room (`read-board-scene.js`:
 * the floor reads the real view row, the records start empty), the realtime
 * bridge (`fetch`), delivery side effects. NEEDS-DOGFOOD: a running realtime
 * server and the desktop app opening the boards.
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
// The board's room: the real view row, an edit floor, empty records.
vi.mock("./read-board-scene.js", async (orig) => ({
  ...(await orig<typeof import("./read-board-scene.js")>()),
  resolveBoardView: async ({ viewId }: { viewId: string }) => {
    const r = await h.client!.query<{
      id: string;
      type: string;
      workspace_id: string | null;
      document_id: string | null;
    }>(`select id, type, workspace_id, document_id from views where id = $1`, [
      viewId,
    ]);
    const row = r.rows[0];
    if (!row) throw new Error(`no view ${viewId}`);
    return {
      view: {
        id: row.id,
        type: row.type,
        workspaceId: row.workspace_id,
        documentId: row.document_id,
        yjsRoomId: null,
      },
      documentId: row.document_id,
      roomId: `whiteboard-${row.document_id}`,
      access: "edit",
    };
  },
  loadBoardRecords: async () => ({
    records: {},
    source: "new",
    asOf: new Date().toISOString(),
  }),
}));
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
      patched: body.patch?.length ?? 0,
      removed: body.remove?.length ?? 0,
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
import {
  ScopedBoardError,
  resolveBoardOfPlace,
  resolveScopedSurface,
} from "./scoped-board.js";
import { placeOnBoard } from "./place-on-board.js";
import { issueRoomTicket } from "../realtime/room-ticket.js";
import { OpenAPIHono } from "@hono/zod-openapi";
import { runWithGrant } from "@synap/database";
import { registerWhiteboardsRoutes } from "../../routers/hub-protocol/rest/whiteboards.js";
import { restDoorAllowed } from "../../access/grant-door-fence.js";
import { viewReadableWhere } from "../../utils/view-visibility.js";
import { resolveDocumentRoomAccess } from "../../utils/document-edit-access.js";
import { and, eq } from "drizzle-orm";
import { views } from "@synap/database/schema";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ALICE = randomUUID();
const BOB = randomUUID();
const CAROL = randomUUID(); // a pod member, not in the space
const DAN = randomUUID(); // a space viewer, in no project
const SPACE = randomUUID();
const OTHER_SPACE = randomUUID();
const PROJECT = randomUUID(); // filed in SPACE
const PRIVATE_PROJECT = randomUUID(); // Alice's pod-personal project
const LEGACY_PROJECT = randomUUID(); // in SPACE, its board made before 0573
const ENTITY = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
/** The document of a board's view row: the id the board is opened by. */
const documentOf = async (viewId: string) => {
  const r = await q<{ document_id: string | null }>(
    `select document_id from views where id = $1`,
    [viewId]
  );
  expect(r.rows[0]?.document_id).toBeTruthy();
  return r.rows[0]!.document_id;
};
/** Through the views floor, as the board's room and every list read it. */
const readableBy = async (userId: string, viewId: string) =>
  Boolean(
    await (h.db as typeof import("@synap/database").db).query.views.findFirst({
      where: and(eq(views.id, viewId), viewReadableWhere(userId, undefined)),
      columns: { id: true },
    })
  );
/** 0573's UPDATE that exposes existing project boards, as written there. */
const backfillOf0573 = () => {
  const sql = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../database/migrations/0573_views_scoped_surface_per_person_pod.sql"
    ),
    "utf8"
  );
  const m = sql.match(/UPDATE "views"[\s\S]*?;/);
  if (!m) throw new Error("0573 has no UPDATE of views");
  return m[0];
};
const boardCount = async () =>
  Number(
    (
      await q<{ n: string }>(
        `select count(*)::text as n from views where metadata->>'scopedSurface' = 'true'`
      )
    ).rows[0]!.n
  );

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await h.client!.exec(viewsScopedSurfaceIndexDdl());
  for (const [id, email] of [
    [ALICE, "alice@x.test"],
    [BOB, "bob@x.test"],
    [CAROL, "carol@x.test"],
    [DAN, "dan@x.test"],
  ] as const) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, email]
    );
  }
  for (const id of [SPACE, OTHER_SPACE]) {
    await q(
      `insert into workspaces (id, name, owner_id, provisioning_status, settings) values ($1, $2, $3, 'ready', '{}'::jsonb)`,
      [id, `Space ${id.slice(0, 4)}`, ALICE]
    );
  }
  for (const [user, role] of [
    [ALICE, "owner"],
    [BOB, "editor"],
    [DAN, "viewer"],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), SPACE, user, role]
    );
  }
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Launch')`,
    [PROJECT, ALICE, SPACE]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1, $2, null, 'Private')`,
    [PRIVATE_PROJECT, ALICE]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Legacy')`,
    [LEGACY_PROJECT, ALICE, SPACE]
  );
  // Bob is a member of both shared projects; Dan of none.
  for (const project of [PROJECT, LEGACY_PROJECT]) {
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), project, BOB]
    );
  }
  await q(
    `insert into entities (id, user_id, workspace_id, type, title) values ($1, $2, $3, 'task', 'Acme')`,
    [ENTITY, ALICE, SPACE]
  );
}, 120_000);

beforeEach(() => {
  h.applies = [];
});

describe("the board of a place: one resolver", () => {
  it("two members: each their own pod board, one shared space board", async () => {
    const alicePod = await resolveBoardOfPlace({
      userId: ALICE,
      place: { kind: "pod" },
    });
    const bobPod = await resolveBoardOfPlace({
      userId: BOB,
      place: { kind: "pod" },
    });
    expect(alicePod.created).toBe(true);
    expect(bobPod.created).toBe(true);
    expect(alicePod.viewId).toBeTruthy();
    expect(bobPod.viewId).toBeTruthy();
    expect(bobPod.viewId).not.toBe(alicePod.viewId);
    // The call that makes a board already names its document.
    expect(alicePod.documentId).toBe(await documentOf(alicePod.viewId!));
    // Each finds their own again, never the other's.
    const aliceAgain = await resolveBoardOfPlace({
      userId: ALICE,
      place: { kind: "pod" },
    });
    expect(aliceAgain).toEqual({
      viewId: alicePod.viewId,
      documentId: await documentOf(alicePod.viewId!),
      title: "whiteboard",
      created: false,
      place: { kind: "pod" },
    });

    const space = { kind: "space" as const, workspaceId: SPACE };
    const aliceSpace = await resolveBoardOfPlace({
      userId: ALICE,
      place: space,
    });
    const bobSpace = await resolveBoardOfPlace({ userId: BOB, place: space });
    expect(aliceSpace.created).toBe(true);
    expect(bobSpace).toEqual({
      viewId: aliceSpace.viewId,
      documentId: await documentOf(aliceSpace.viewId!),
      title: "whiteboard",
      created: false,
      place: space,
    });
    const owners = await q<{ user_id: string }>(
      `select user_id from views where id = any($1::uuid[]) order by user_id`,
      [[alicePod.viewId, bobPod.viewId]]
    );
    expect(owners.rows.map((r) => r.user_id).sort()).toEqual(
      [ALICE, BOB].sort()
    );
  });

  it("create: false on a place with no board answers null and writes nothing", async () => {
    const before = await boardCount();
    const junction = {
      kind: "junction" as const,
      workspaceId: SPACE,
      projectId: PROJECT,
    };
    const look = await resolveBoardOfPlace({
      userId: ALICE,
      place: junction,
      create: false,
    });
    expect(look).toEqual({
      viewId: null,
      documentId: null,
      title: null,
      created: false,
      place: junction,
    });
    expect(await boardCount()).toBe(before);
    // The same place with create (the default) makes it; a look then finds it.
    const made = await resolveBoardOfPlace({ userId: ALICE, place: junction });
    expect(made.created).toBe(true);
    expect(await boardCount()).toBe(before + 1);
    const found = await resolveBoardOfPlace({
      userId: BOB,
      place: junction,
      create: false,
    });
    expect(found).toEqual({
      viewId: made.viewId,
      documentId: await documentOf(made.viewId!),
      title: "whiteboard",
      created: false,
      place: junction,
    });
  });

  it("refuses a place the caller cannot read, and makes nothing", async () => {
    const before = await boardCount();
    const refused = async (p: Promise<unknown>) => {
      const err = await p.then(
        () => null,
        (e: unknown) => e
      );
      expect(err).toBeInstanceOf(ScopedBoardError);
      return err as ScopedBoardError;
    };
    // Carol is no member of the space.
    expect(
      (
        await refused(
          resolveScopedSurface({
            userId: CAROL,
            type: "whiteboard",
            place: { kind: "space", workspaceId: SPACE },
          })
        )
      ).reason
    ).toBe("forbidden");
    // Bob cannot see Alice's pod-personal project.
    expect(
      (
        await refused(
          resolveScopedSurface({
            userId: BOB,
            type: "whiteboard",
            place: { kind: "project", projectId: PRIVATE_PROJECT },
          })
        )
      ).reason
    ).toBe("not_found");
    // A key bound to another space reaches neither this space nor the pod.
    for (const place of [
      { kind: "space" as const, workspaceId: SPACE },
      { kind: "pod" as const },
    ]) {
      expect(
        (
          await refused(
            resolveScopedSurface({
              userId: ALICE,
              type: "whiteboard",
              place,
              confinedWorkspaceId: OTHER_SPACE,
            })
          )
        ).reason
      ).toBe("forbidden");
    }
    expect(await boardCount()).toBe(before);
  });

  it("a project's own board is one, shared: a second member resolves it and can read it", async () => {
    const place = { kind: "project" as const, projectId: PROJECT };
    const alice = await resolveBoardOfPlace({ userId: ALICE, place });
    const bob = await resolveBoardOfPlace({ userId: BOB, place });
    expect(await readableBy(BOB, alice.viewId!)).toBe(true);
    // Dan sees the project (a space viewer) but is no member of it: the
    // board is not his to read, so he is refused, not handed its id.
    await expect(
      resolveScopedSurface({ userId: DAN, type: "whiteboard", place })
    ).rejects.toMatchObject({ reason: "forbidden" });
    expect(alice.created).toBe(true);
    expect(bob).toEqual({
      viewId: alice.viewId,
      documentId: await documentOf(alice.viewId!),
      title: "whiteboard",
      created: false,
      place,
    });
    const row = await q<{ exposed_at: unknown; project_id: string }>(
      `select exposed_at, project_id from views where id = $1`,
      [alice.viewId]
    );
    expect(row.rows[0]!.project_id).toBe(PROJECT);
    expect(row.rows[0]!.exposed_at).not.toBeNull();
  });
});

// Reading a place is not enough to MAKE its board (review of #2474): a
// space or junction needs the space's write floor; a project its writing
// members, its owner, or the writers of its space. A reader whose place has
// no board is told "none", as a look tells them, never an error.
describe("who makes a place's board", () => {
  it("a viewer and a project viewer are told none and make nothing; an editor and a project editor make it", async () => {
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, provisioning_status, settings) values ($1, 'Makers', $2, 'ready', '{}'::jsonb)`,
      [space, ALICE]
    );
    const [eve, finn] = [randomUUID(), randomUUID()];
    for (const id of [eve, finn]) {
      await q(
        `insert into users (id, email, user_type) values ($1, $2, 'human')`,
        [id, `${id}@x.test`]
      );
    }
    // Bob writes the space; Dan, Eve and Finn only read it.
    for (const [user, role] of [
      [ALICE, "owner"],
      [BOB, "editor"],
      [DAN, "viewer"],
      [eve, "viewer"],
      [finn, "viewer"],
    ] as const) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
        [randomUUID(), space, user, role]
      );
    }
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Fair')`,
      [project, ALICE, space]
    );
    // Eve writes the project (editor); Finn reads it (viewer).
    for (const [user, role] of [
      [eve, "editor"],
      [finn, "viewer"],
    ] as const) {
      await q(
        `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, $4)`,
        [randomUUID(), project, user, role]
      );
    }
    const none = (place: unknown) => ({
      viewId: null,
      documentId: null,
      title: null,
      created: false,
      place,
    });

    const spacePlace = { kind: "space" as const, workspaceId: space };
    const before = await boardCount();
    expect(
      await resolveBoardOfPlace({ userId: DAN, place: spacePlace })
    ).toEqual(none(spacePlace));
    // The tRPC door's answer: no view, no error.
    expect(
      await resolveScopedSurface({
        userId: DAN,
        type: "whiteboard",
        place: spacePlace,
      })
    ).toEqual({ view: null, status: "none" });
    // An outsider is still refused (the read floor), never told "none".
    await expect(
      resolveScopedSurface({
        userId: CAROL,
        type: "whiteboard",
        place: spacePlace,
      })
    ).rejects.toMatchObject({ reason: "forbidden" });
    expect(await boardCount()).toBe(before);
    const bobSpace = await resolveBoardOfPlace({
      userId: BOB,
      place: spacePlace,
    });
    expect(bobSpace.created).toBe(true);
    // Once it exists, the viewer resolves it.
    expect(
      (await resolveBoardOfPlace({ userId: DAN, place: spacePlace })).viewId
    ).toBe(bobSpace.viewId);

    // A space viewer reads the project, a project viewer reads it: neither
    // makes its board; a project editor does, though only a space reader.
    const projectPlace = { kind: "project" as const, projectId: project };
    for (const userId of [DAN, finn]) {
      expect(
        await resolveBoardOfPlace({ userId, place: projectPlace })
      ).toEqual(none(projectPlace));
    }
    expect(await boardCount()).toBe(before + 1);
    expect(
      (await resolveBoardOfPlace({ userId: eve, place: projectPlace })).created
    ).toBe(true);

    // A junction needs both: Eve writes the project, not the space.
    const junction = {
      kind: "junction" as const,
      workspaceId: space,
      projectId: project,
    };
    expect(await resolveBoardOfPlace({ userId: eve, place: junction })).toEqual(
      none(junction)
    );
    expect(await boardCount()).toBe(before + 2);
    expect(
      (await resolveBoardOfPlace({ userId: BOB, place: junction })).created
    ).toBe(true);
  });
});

describe("a project board made before 0573 (per creator, not exposed)", () => {
  it("is refused to another member until 0573 exposes it; then they resolve and read the same board", async () => {
    const place = { kind: "project" as const, projectId: LEGACY_PROJECT };
    // As the previous resolver left it: Alice's board, no exposure.
    const legacy = randomUUID();
    await q(
      `insert into views (id, type, category, name, project_id, user_id, metadata)
       values ($1, 'whiteboard', 'canvas', 'whiteboard', $2, $3, '{"scopedSurface": true}'::jsonb)`,
      [legacy, LEGACY_PROJECT, ALICE]
    );
    expect(await readableBy(BOB, legacy)).toBe(false);
    await expect(
      resolveScopedSurface({ userId: BOB, type: "whiteboard", place })
    ).rejects.toMatchObject({ reason: "forbidden" });

    // The migration's own backfill statement, as written there.
    await h.client!.exec(backfillOf0573());
    const bob = await resolveBoardOfPlace({ userId: BOB, place });
    expect(bob).toMatchObject({ viewId: legacy, created: false });
    expect(await readableBy(BOB, legacy)).toBe(true);
    expect(await readableBy(DAN, legacy)).toBe(false);
  });
});

describe("the place door by place", () => {
  it("the first placement makes the place's board, centred on (0, 0)", async () => {
    const place = { kind: "space" as const, workspaceId: OTHER_SPACE };
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), OTHER_SPACE, ALICE]
    );
    await q(
      `insert into entities (id, user_id, workspace_id, type, title) values ($1, $2, $3, 'task', 'Beta')`,
      [randomUUID(), ALICE, OTHER_SPACE]
    );
    const entity = (
      await q<{ id: string }>(
        `select id from entities where workspace_id = $1`,
        [OTHER_SPACE]
      )
    ).rows[0]!.id;
    expect(
      (await resolveBoardOfPlace({ userId: ALICE, place, create: false }))
        .viewId
    ).toBeNull();

    const result = await placeOnBoard({
      place,
      userId: ALICE,
      request: { resources: [{ kind: "entity", entityId: entity }] },
    });
    const board = await resolveBoardOfPlace({
      userId: ALICE,
      place,
      create: false,
    });
    expect(board.viewId).toBeTruthy();
    expect(result.viewId).toBe(board.viewId);
    expect(result.created).toMatchObject({ status: "applied" });
    expect(h.applies).toHaveLength(1);
    const card = (h.applies[0]!.put as Array<Record<string, any>>).find(
      (r) => r.typeName === "shape"
    )!;
    // A 240 x 160 card, its centre on the origin.
    expect([card.x, card.y]).toEqual([-120, -80]);

    // A second call lands on the same board, makes no second one.
    const before = await boardCount();
    const again = await placeOnBoard({
      place,
      userId: ALICE,
      request: {
        resources: [{ kind: "entity", entityId: entity }],
        idempotencyKey: "second",
      },
    });
    expect(again.viewId).toBe(board.viewId);
    expect(await boardCount()).toBe(before);
  });

  it("a call that only changes shapes never makes a board", async () => {
    const before = await boardCount();
    await expect(
      placeOnBoard({
        place: { kind: "project", projectId: PRIVATE_PROJECT },
        userId: ALICE,
        request: { remove: ["shape:nothing"] },
      })
    ).rejects.toMatchObject({ reason: "not_found" });
    expect(await boardCount()).toBe(before);
  });
});

/** Hub `GET /whiteboards/:viewId/state`, the route itself, as `userId`. */
const readState = async (
  userId: string,
  viewId: string,
  keyWorkspaceId: string | null = null
) => {
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    for (const [k, v] of Object.entries({
      userId,
      scopes: ["hub-protocol.read"],
      keyWorkspaceId,
    }))
      c.set(k as never, v as never);
    await next();
  });
  registerWhiteboardsRoutes(app as never);
  const res = await app.request(`/whiteboards/${viewId}/state`);
  return { status: res.status, body: (await res.json()) as any };
};

describe("a board says which place it is the board of (GET state)", () => {
  const boardOf = async (
    place: Parameters<typeof resolveBoardOfPlace>[0]["place"]
  ) => (await resolveBoardOfPlace({ userId: ALICE, place })).viewId!;

  it("answers each kind of place, the same the resolver was asked", async () => {
    for (const place of [
      { kind: "pod" as const },
      { kind: "space" as const, workspaceId: SPACE },
      { kind: "project" as const, projectId: PROJECT },
      { kind: "junction" as const, workspaceId: SPACE, projectId: PROJECT },
    ]) {
      const read = await readState(ALICE, await boardOf(place));
      expect(read.status).toBe(200);
      expect(read.body.place).toEqual(place);
    }
  });

  it("answers null for a view that is no place's board", async () => {
    // An ordinary whiteboard, a place's Home and a desktop session surface.
    for (const [type, metadata] of [
      ["whiteboard", "{}"],
      ["bento", '{"scopedSurface": true}'],
      ["whiteboard", `{"scopedSurface": true, "sessionId": "${randomUUID()}"}`],
    ]) {
      const id = randomUUID();
      await q(
        `insert into views (id, type, category, name, workspace_id, project_id, user_id, metadata)
         values ($1, $2, 'canvas', 'other', $3, $4, $5, $6::jsonb)`,
        // A project of its own per row keeps clear of the board index.
        [id, type, SPACE, randomUUID(), ALICE, metadata]
      );
      const read = await readState(ALICE, id);
      expect(read.status).toBe(200);
      expect(read.body.place).toBeNull();
    }
  });

  it("tells a project member its board's place, and nobody outside", async () => {
    const place = { kind: "project" as const, projectId: PROJECT };
    const id = await boardOf(place);
    expect((await readState(BOB, id)).body.place).toEqual(place);
    for (const outsider of [CAROL, DAN])
      expect((await readState(outsider, id)).status).toBe(404);
  });

  it("a key's grant reaches a place's board by its view.read, not by the spaces its writes name", async () => {
    // An app's grant (chat app, 25 Dec 2026): pod-wide reads, writes pinned
    // to the spaces the person picked. Its pinned writes once hid the pod's
    // board from its pod-wide view.read: "Permission needed" after every
    // consent.
    const scope = (permissions: string[], workspaceIds: string[] | null) => ({
      permissions,
      workspaceIds,
      projectIds: null,
      entityIds: null,
    });
    const app = {
      scopes: [
        scope(["view.read", "session.read"], null),
        scope(["view.create", "view.update_content"], [SPACE]),
      ],
    } as never;
    const spaceOnly = {
      scopes: [scope(["view.read", "view.create"], [SPACE])],
    } as never;
    const pod = { kind: "pod" as const };
    const own = await resolveBoardOfPlace({ userId: ALICE, place: pod });

    const look = await runWithGrant(app, () =>
      resolveBoardOfPlace({ userId: ALICE, place: pod, create: false })
    );
    expect(look.viewId).toBe(own.viewId);

    // A grant that reads views only in its named space does not reach it ...
    const refusal = await runWithGrant(spaceOnly, () =>
      resolveScopedSurface({
        userId: ALICE,
        type: "whiteboard",
        place: pod,
        create: false,
      }).then(
        () => null,
        (e: unknown) => e
      )
    );
    expect(refusal).toBeInstanceOf(ScopedBoardError);
    expect((refusal as ScopedBoardError).reason).toBe("forbidden");
    // ... and reads its space's board.
    const space = { kind: "space" as const, workspaceId: SPACE };
    const spaceBoard = await boardOf(space);
    const inSpace = await runWithGrant(spaceOnly, () =>
      resolveBoardOfPlace({ userId: ALICE, place: space, create: false })
    );
    expect(inSpace.viewId).toBe(spaceBoard);
  });

  it("is never wider than the key: its bound space and its grant", async () => {
    const space = { kind: "space" as const, workspaceId: SPACE };
    const id = await boardOf(space);
    expect((await readState(ALICE, id, SPACE)).status).toBe(200);
    expect((await readState(ALICE, id, OTHER_SPACE)).status).toBe(404);

    const grant = (permissions: string[], workspaceIds: string[]) =>
      ({
        scopes: [
          { permissions, workspaceIds, projectIds: null, entityIds: null },
        ],
      }) as never;
    // An app (pinned to spaces, holding view.read) reaches the door ...
    const path = `/whiteboards/${id}/state`;
    expect(restDoorAllowed("GET", path, grant(["view.read"], [SPACE]))).toBe(
      true
    );
    expect(
      restDoorAllowed("GET", path, grant(["entity.*.read"], [SPACE]))
    ).toBe(false);
    // ... and reads only the rows its grant names.
    const inGrant = await runWithGrant(grant(["view.read"], [SPACE]), () =>
      readState(ALICE, id)
    );
    expect(inGrant.body.place).toEqual(space);
    const outside = await runWithGrant(
      grant(["view.read"], [OTHER_SPACE]),
      () => readState(ALICE, id)
    );
    expect(outside.status).toBe(404);
  });
});

// The POD PLACE (decision 097415a5, plan 1f943464 §5): an app's writes may
// reach the rows in no space. The chat app holds a pod-wide `view.read` and
// `view.create` + `view.update_content` at the pod place (`[NO_SPACE_ID]`):
// it makes the person's pod board and edits it live. CONTROL: the same app
// with those writes pinned to a space is refused the make (no board is
// written) and opens the board read-only.
describe("an app's writes at the pod place: the person's pod board", () => {
  const NIL = "00000000-0000-0000-0000-000000000000";
  const scope = (permissions: string[], workspaceIds: string[] | null) => ({
    permissions,
    workspaceIds,
    projectIds: null,
    entityIds: null,
  });
  const writesAt = (workspaceIds: string[]) =>
    ({
      clientId: "app_chat",
      scopes: [
        scope(["view.read"], null),
        scope(["view.create", "view.update_content"], workspaceIds),
      ],
    }) as never;
  const podPlaceApp = writesAt([NIL]);
  const spaceWritesApp = writesAt([SPACE]);
  const pod = { kind: "pod" as const };
  const person = async () => {
    const id = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
    return id;
  };
  const podBoardsOf = async (userId: string) =>
    Number(
      (
        await q<{ n: string }>(
          `select count(*)::text as n from views
            where metadata->>'scopedSurface' = 'true' and workspace_id is null
              and project_id is null and user_id = $1`,
          [userId]
        )
      ).rows[0]!.n
    );

  it("makes the pod board; CONTROL: writes pinned to a space are refused it", async () => {
    const erin = await person();
    const refused = await runWithGrant(spaceWritesApp, () =>
      resolveScopedSurface({ userId: erin, type: "whiteboard", place: pod })
    ).then(
      () => null,
      (e: unknown) => e
    );
    expect(refused).toBeInstanceOf(ScopedBoardError);
    expect((refused as ScopedBoardError).reason).toBe("forbidden");
    expect(await podBoardsOf(erin)).toBe(0);

    const made = await runWithGrant(podPlaceApp, () =>
      resolveScopedSurface({ userId: erin, type: "whiteboard", place: pod })
    );
    expect(made.status).toBe("created");
    expect(made.view?.workspaceId ?? null).toBeNull();
    expect(await podBoardsOf(erin)).toBe(1);
  });

  it("its room ticket edits the pod board; CONTROL: read-only without the pod place", async () => {
    const fay = await person();
    const board = await runWithGrant(podPlaceApp, () =>
      resolveScopedSurface({ userId: fay, type: "whiteboard", place: pod })
    );
    const documentId = await documentOf(board.view!.id);
    const ticket = (grant: never) =>
      runWithGrant(grant, () =>
        issueRoomTicket({
          userId: fay,
          documentId: documentId!,
          mayWrite: true,
          apiKeyId: randomUUID(),
        })
      );
    expect(await ticket(podPlaceApp)).toMatchObject({
      ok: true,
      access: "edit",
    });
    expect(await ticket(spaceWritesApp)).toMatchObject({
      ok: true,
      access: "read",
    });
  });
});

/** The migration after 0576 that drops an adopted board's `sessionId`. */
const DROPS_ADOPTED_SESSION_ID = "0580_pod_board_drops_adopted_session_id.sql";
const dropsAdoptedSessionId = () =>
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../database/migrations",
      DROPS_ADOPTED_SESSION_ID
    ),
    "utf8"
  );

describe('0576: an old "Table" whiteboard is adopted as the pod board', () => {
  const migration = () =>
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../database/migrations/0576_pod_board_adopts_table_whiteboard.sql"
      ),
      "utf8"
    );
  const person = async () => {
    const id = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), SPACE, id]
    );
    return id;
  };
  /** A whiteboard as the chat app made it: view and document in a space. */
  const oldBoard = async (
    userId: string,
    opts: {
      name?: string;
      viewAt?: string;
      docAt?: string;
      docDeleted?: boolean;
    } = {}
  ) => {
    const viewId = randomUUID();
    const documentId = randomUUID();
    const viewAt = opts.viewAt ?? "2026-12-01T00:00:00Z";
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, updated_at, deleted_at) values ($1, $2, $3, $4, 'whiteboard', $5, $6)`,
      [
        documentId,
        userId,
        SPACE,
        opts.name ?? "Table",
        opts.docAt ?? viewAt,
        opts.docDeleted ? viewAt : null,
      ]
    );
    await q(
      `insert into views (id, user_id, workspace_id, type, category, name, document_id, metadata, updated_at) values ($1, $2, $3, 'whiteboard', 'canvas', $4, $5, $6::jsonb, $7)`,
      [
        viewId,
        userId,
        SPACE,
        opts.name ?? "Table",
        documentId,
        JSON.stringify({ entityCount: 0, createdBy: userId }),
        viewAt,
      ]
    );
    return { viewId, documentId };
  };
  const spaceOf = async (b: { viewId: string; documentId: string }) =>
    (
      await q(
        `select v.workspace_id as view, d.workspace_id as doc from views v join documents d on d.id = v.document_id where v.id = $1 and d.id = $2`,
        [b.viewId, b.documentId]
      )
    ).rows[0];
  const inSpace = { view: SPACE, doc: SPACE };

  it("the resolver finds the board last drawn on; nothing else moves; a second run changes nothing", async () => {
    const eve = await person();
    const frank = await person();
    // Drawing saves the document, not the view.
    const drawnOn = await oldBoard(eve, {
      viewAt: "2026-12-01T00:00:00Z",
      docAt: "2026-12-20T00:00:00Z",
    });
    const newerView = await oldBoard(eve, { viewAt: "2026-12-10T00:00:00Z" });
    const otherName = await oldBoard(eve, {
      name: "Sketch",
      viewAt: "2026-12-22T00:00:00Z",
    });
    const deleted = await oldBoard(frank, { docDeleted: true });
    // A person who already has a pod board keeps it.
    const grace = await person();
    const graceBoard = await resolveBoardOfPlace({
      userId: grace,
      place: { kind: "pod" },
    });
    const graceTable = await oldBoard(grace);
    expect(await resolveDocumentRoomAccess(frank, drawnOn.documentId)).toBe(
      "edit"
    );

    await h.client!.exec(migration());

    expect(
      await resolveBoardOfPlace({
        userId: eve,
        place: { kind: "pod" },
        create: false,
      })
    ).toMatchObject({ viewId: drawnOn.viewId, title: "whiteboard" });
    expect(await spaceOf(drawnOn)).toEqual({ view: null, doc: null });
    expect(await resolveDocumentRoomAccess(eve, drawnOn.documentId)).toBe(
      "edit"
    );
    // The space's members no longer reach the person's own board.
    expect(await resolveDocumentRoomAccess(frank, drawnOn.documentId)).toBe(
      "none"
    );
    for (const left of [newerView, otherName, deleted, graceTable]) {
      expect(await spaceOf(left)).toEqual(inSpace);
    }
    expect(
      (
        await resolveBoardOfPlace({
          userId: grace,
          place: { kind: "pod" },
          create: false,
        })
      ).viewId
    ).toBe(graceBoard.viewId);

    await h.client!.exec(migration());
    expect(await spaceOf(newerView)).toEqual(inSpace);
  });

  // 0576 merges its marker into the old metadata, so a "Table" board that
  // carried a `sessionId` kept it: invisible to the pod resolver (it finds
  // `sessionId` null) while holding the person's slot in the index. The next
  // migration drops the key from the boards 0576 adopted.
  it("a board adopted with a sessionId resolves once the next migration ran", async () => {
    const hana = await person();
    const table = await oldBoard(hana);
    await q(
      `update views set metadata = metadata || '{"sessionId": "s-1"}'::jsonb where id = $1`,
      [table.viewId]
    );
    await h.client!.exec(migration());
    // As 0576 leaves it: adopted, yet not found, and a first open conflicts.
    expect(await spaceOf(table)).toEqual({ view: null, doc: null });
    expect(
      (
        await resolveBoardOfPlace({
          userId: hana,
          place: { kind: "pod" },
          create: false,
        })
      ).viewId
    ).toBeNull();

    await h.client!.exec(dropsAdoptedSessionId());
    await h.client!.exec(dropsAdoptedSessionId());
    expect(
      await resolveBoardOfPlace({ userId: hana, place: { kind: "pod" } })
    ).toMatchObject({ viewId: table.viewId, created: false });
  });
});
