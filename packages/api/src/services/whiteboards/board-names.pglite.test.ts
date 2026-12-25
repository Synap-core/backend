/**
 * The names on a board for one reader, on PGlite, through the real read
 * floors: a name for what they may open, and the same bare reference for what
 * they may not, what was deleted and what never existed.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  reads: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, {
    schema,
    logger: { logQuery: () => void (h.reads += 1) },
  });
  return { ...actual, db, getDb: async () => db };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { withBoardNames } from "./board-names.js";
import type { BoardSceneShape } from "./board-scene.js";

const [ALICE, BOB, WA, WB] = Array.from({ length: 4 }, () => randomUUID());
const ids = {
  open: randomUUID(),
  hidden: randomUUID(),
  deleted: randomUUID(),
  unknown: randomUUID(),
  view: randomUUID(),
  hiddenView: randomUUID(),
  page: randomUUID(),
  hiddenPage: randomUUID(),
  cell: randomUUID(),
  hiddenCell: randomUUID(),
};
const q = (sql: string, params: unknown[]) => h.client!.query(sql, params);

const shape = (
  id: string,
  type: string,
  refs: BoardSceneShape["refs"]
): BoardSceneShape =>
  ({ id, type, x: 0, y: 0, w: 1, h: 1, refs }) as BoardSceneShape;
const card = (key: string, entityId: string) =>
  shape(key, "entityCard", { entityId, entityType: "person" });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [ws, owner] of [
    [WA, ALICE],
    [WB, BOB],
  ]) {
    await q(`insert into workspaces (id, name, owner_id) values ($1,'s',$2)`, [
      ws,
      owner,
    ]);
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
      [ws, owner]
    );
  }
  const entity = (id: string, ws: string, owner: string, title: string) =>
    q(
      `insert into entities (id, user_id, workspace_id, type, title) values ($1,$2,$3,'task',$4)`,
      [id, owner, ws, title]
    );
  await entity(ids.open, WA, ALICE, "Open task");
  await entity(ids.hidden, WB, BOB, "SECRET task");
  await entity(ids.deleted, WA, ALICE, "SECRET deleted");
  await q(`update entities set deleted_at = now() where id = $1`, [
    ids.deleted,
  ]);
  for (const [id, ws, owner, name] of [
    [ids.view, WA, ALICE, "Open view"],
    [ids.hiddenView, WB, BOB, "SECRET view"],
  ])
    await q(
      `insert into views (id, workspace_id, user_id, name, type) values ($1,$2,$3,$4,'table')`,
      [id, ws, owner, name]
    );
  for (const [id, ws, owner, title] of [
    [ids.page, WA, ALICE, "Open page"],
    [ids.hiddenPage, WB, BOB, "SECRET page"],
  ])
    await q(
      `insert into documents (id, workspace_id, user_id, title, type) values ($1,$2,$3,$4,'html')`,
      [id, ws, owner, title]
    );
  // Both cells are in Alice's space; the second shows Bob's page.
  for (const [id, page] of [
    [ids.cell, ids.page],
    [ids.hiddenCell, ids.hiddenPage],
  ])
    await q(
      `insert into cell_instances (id, workspace_id, user_id, cell_type, name, source_document_id, config) values ($1,$2,$3,'html-embed','SECRET copy',$4,'{}'::jsonb)`,
      [id, WA, ALICE, page]
    );
});

describe("the names on a board, for one reader", () => {
  const BOARD = [
    card("open", ids.open),
    card("hidden", ids.hidden),
    card("deleted", ids.deleted),
    card("unknown", ids.unknown),
    shape("view", "view", { viewId: ids.view }),
    shape("hiddenView", "view", { viewId: ids.hiddenView }),
    shape("page", "cell", { cellInstanceId: ids.cell, cellKey: "html-embed" }),
    shape("hiddenPage", "cell", {
      cellInstanceId: ids.hiddenCell,
      cellKey: "html-embed",
    }),
    shape("board", "boardCard", { viewId: ids.view }),
    shape("hiddenBoard", "boardCard", { viewId: ids.hiddenView }),
    shape("document", "cell", { cellKey: "document", documentId: ids.page }),
    shape("hiddenDocument", "cell", {
      cellKey: "document",
      documentId: ids.hiddenPage,
    }),
    shape("sticky", "sticky", undefined),
  ];
  const read = async (userId: string, confinedWorkspaceId?: string) =>
    Object.fromEntries(
      (await withBoardNames(BOARD, { userId, confinedWorkspaceId })).map(
        (s) => [s.id, s]
      )
    );

  it("names what the reader may open, read live", async () => {
    const alice = await read(ALICE);
    expect(alice.open).toMatchObject({
      title: "Open task",
      refs: { entityType: "task" },
    });
    expect(alice.view!.title).toBe("Open view");
    expect(alice.page!.title).toBe("Open page");
    expect(alice.board!.title).toBe("Open view");
    expect(alice.document!.title).toBe("Open page");
    await q(`update entities set title = 'Renamed' where id = $1`, [ids.open]);
    expect((await read(ALICE)).open!.title).toBe("Renamed");
  });

  it("hidden, deleted and unknown read the same: an id, no name, no kind", async () => {
    const alice = await read(ALICE);
    for (const key of ["hidden", "deleted", "unknown"] as const) {
      const { id: _id, refs, ...rest } = alice[key]!;
      const { id: _open, refs: _refs, title: _t, ...plain } = alice.open!;
      expect(rest).toEqual(plain);
      expect(refs).toEqual({ entityId: ids[key] });
    }
    expect(alice.hiddenView!.title).toBeUndefined();
    expect(alice.hiddenPage!.title).toBeUndefined();
    expect(alice.hiddenBoard!.title).toBeUndefined();
    expect(alice.hiddenDocument!.title).toBeUndefined();
    expect(JSON.stringify(alice)).not.toContain("SECRET");
  });

  it("another reader gets their own", async () => {
    const bob = await read(BOB);
    expect(bob.hidden!.title).toBe("SECRET task");
    expect(bob.open!.title).toBeUndefined();
  });

  it("a key bound to one space names nothing of another", async () => {
    const bound = await read(BOB, WA);
    expect(bound.hidden!.title).toBeUndefined();
    expect(bound.hiddenView!.title).toBeUndefined();
    expect(bound.hiddenDocument!.title).toBeUndefined();
  });

  it("200 cards cost no more reads than one", async () => {
    const count = async (shapes: BoardSceneShape[]) => {
      const before = h.reads;
      await withBoardNames(shapes, { userId: ALICE });
      return h.reads - before;
    };
    const one = await count([card("a", ids.open)]);
    const many = await count(
      Array.from({ length: 200 }, (_, i) =>
        card(`c${i}`, i ? randomUUID() : ids.open)
      )
    );
    expect(many).toBe(one);
  });
});
