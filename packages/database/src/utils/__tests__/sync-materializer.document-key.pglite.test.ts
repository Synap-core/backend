/**
 * A replicated `document.*` event carries the PEER's storage pointer. On this
 * pod the object lives where `/receive-file` put it, under the peer's own
 * namespace (sync-replica-scope.ts, finding 1da8d312), so the materializer
 * writes the same derived key: the row and the object stay in step, and a peer
 * can never point a row at an object it did not write (another person's file).
 * Driven through the real `materializeEvent` upsert on PGlite.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: null as unknown, client: null as unknown }));

vi.mock("../../client-pg.js", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client;
  h.db = drizzle(client);
  return { db: h.db };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { documents } from "../../schema/documents.js";
const { materializeEvent } = await import("../sync-materializer.js");

type Q = {
  exec: (s: string) => Promise<unknown>;
  query: <T>(s: string, p?: unknown[]) => Promise<{ rows: T[] }>;
};
const q = () => h.client as Q;

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const PEER = "11111111-2222-4333-8444-555555555555";

const docEvent = (id: string, storageKey: unknown, action = "create") => ({
  id: crypto.randomUUID(),
  type: `document.${action}.completed`,
  subjectId: id,
  subjectType: "document",
  timestamp: new Date().toISOString(),
  userId: "u1",
  data: { userId: "u1", title: "t", type: "pdf", storageKey },
});

const keyOf = async (id: string) =>
  (
    await q().query<{ storage_key: string | null }>(
      `select storage_key from documents where id = $1`,
      [id]
    )
  ).rows[0]?.storage_key;

beforeAll(async () => {
  await q().exec(ddlFor(documents as unknown as PgTable));
}, 60_000);

describe("sync materializer — a document's storage pointer is the peer's namespace", () => {
  it("create and update write sync/<peerId>/<the peer's key>", async () => {
    const id = crypto.randomUUID();
    expect(
      await materializeEvent(docEvent(id, "users/u1/f.pdf") as never, {
        syncPeerId: PEER,
        checkConflicts: false,
      })
    ).toBe("applied");
    expect(await keyOf(id)).toBe(`sync/${PEER}/users/u1/f.pdf`);

    await materializeEvent(
      docEvent(id, "users/u1/f-v2.pdf", "update") as never,
      { syncPeerId: PEER, checkConflicts: false }
    );
    expect(await keyOf(id)).toBe(`sync/${PEER}/users/u1/f-v2.pdf`);
  });

  it("a pointer at another person's object is confined, never taken as sent", async () => {
    const id = crypto.randomUUID();
    await materializeEvent(docEvent(id, "users/victim/secret.pdf") as never, {
      syncPeerId: PEER,
      checkConflicts: false,
    });
    expect(await keyOf(id)).toBe(`sync/${PEER}/users/victim/secret.pdf`);
  });

  it("an unstorable key is not written, and an update keeps the row's pointer", async () => {
    const id = crypto.randomUUID();
    await materializeEvent(docEvent(id, "../escape") as never, {
      syncPeerId: PEER,
      checkConflicts: false,
    });
    expect(await keyOf(id)).toBeNull();

    await materializeEvent(docEvent(id, "users/u1/ok.pdf", "update") as never, {
      syncPeerId: PEER,
      checkConflicts: false,
    });
    await materializeEvent(docEvent(id, "../escape", "update") as never, {
      syncPeerId: PEER,
      checkConflicts: false,
    });
    expect(await keyOf(id)).toBe(`sync/${PEER}/users/u1/ok.pdf`);
  });
});

describe("sync materializer: a document deleted on the peer", () => {
  it("is kept, deleted, and comes back when the peer restores it", async () => {
    const id = crypto.randomUUID();
    const send = (action: string) =>
      materializeEvent(docEvent(id, "users/u1/f.pdf", action) as never, {
        syncPeerId: PEER,
        checkConflicts: false,
      });
    const deleted = async () =>
      (
        await q().query<{ deleted: boolean }>(
          `select deleted_at is not null as deleted from documents where id = $1`,
          [id]
        )
      ).rows;
    await send("create");
    expect(await send("delete")).toBe("applied");
    expect(await deleted()).toEqual([{ deleted: true }]);
    expect(await send("restore")).toBe("applied");
    expect(await deleted()).toEqual([{ deleted: false }]);
  });
});
