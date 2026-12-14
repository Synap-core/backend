/**
 * `searchEvents`' window options as REAL SQL on PGlite (frame contract 33,
 * `events.window`): an exclusive upper bound, a keyset cursor at microsecond
 * precision, exact types, dropped intent phases and the lean projection.
 *
 * Rows, each ruling out a wrong outcome:
 *  - `toDateExclusive` leaves out a row AT the bound (rules out "two
 *    consecutive windows both read it");
 *  - two rows in ONE millisecond, a microsecond apart, are paged one by one
 *    with no skip and no repeat (rules out "a millisecond cursor drops one");
 *  - `excludePhases` drops `*.requested` and keeps two-segment types;
 *  - a lean read never selects `data` or `metadata`.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { EventRepository } from "../event-repository.js";

const ids = {
  early: "00000000-0000-4000-8000-000000000001",
  sameMsA: "00000000-0000-4000-8000-000000000002",
  sameMsB: "00000000-0000-4000-8000-000000000003",
  requested: "00000000-0000-4000-8000-000000000004",
  atBound: "00000000-0000-4000-8000-000000000005",
  merged: "00000000-0000-4000-8000-000000000006",
};
const nameOf = new Map(Object.entries(ids).map(([k, v]) => [v, k]));
const names = (rows: Array<{ id: string }>) =>
  rows.map((r) => nameOf.get(r.id) ?? r.id);

let pg: PGlite;
let repo: EventRepository;
const seen: string[] = [];

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`CREATE TABLE events (
    id uuid PRIMARY KEY,
    type text NOT NULL,
    subject_type text,
    subject_id text,
    user_id text,
    data jsonb,
    metadata jsonb,
    source text,
    is_agent boolean,
    agent_user_id text,
    workspace_id text,
    session_id uuid,
    timestamp timestamptz NOT NULL
  );`);
  const rows: Array<[string, string, string]> = [
    [ids.early, "entity.update.completed", "2026-12-01T09:00:00.000001Z"],
    [ids.sameMsA, "entity.update.completed", "2026-12-02T10:00:00.123001Z"],
    [ids.sameMsB, "entity.update.completed", "2026-12-02T10:00:00.123002Z"],
    [ids.requested, "entity.update.requested", "2026-12-03T10:00:00Z"],
    [ids.merged, "dev.pr_merged", "2026-12-04T10:00:00Z"],
    [ids.atBound, "entity.update.completed", "2026-12-08T00:00:00Z"],
  ];
  for (const [id, type, ts] of rows) {
    await pg.query(
      `INSERT INTO events (id, type, subject_type, subject_id, user_id, data, metadata, timestamp)
       VALUES ($1, $2, 'entity', 'e1', 'u1', '{"body":"payload"}'::jsonb, '{"k":1}'::jsonb, $3)`,
      [id, type, ts]
    );
  }
  repo = new EventRepository({
    unsafe: async (sql: string, params: unknown[]) => {
      seen.push(sql);
      return (await pg.query(sql, params)).rows;
    },
  } as never);
});

const WINDOW = {
  fromDate: new Date("2026-12-01T00:00:00Z"),
  toDateExclusive: new Date("2026-12-08T00:00:00Z"),
};

describe("searchEvents — the window options", () => {
  it("[from, to): the row at `to` is the next window's, newest first", async () => {
    const rows = await repo.searchEvents({ ...WINDOW, lean: true, limit: 50 });
    expect(names(rows)).toEqual([
      "merged",
      "requested",
      "sameMsB",
      "sameMsA",
      "early",
    ]);
  });

  it("drops the intent phases asked; a two-segment type stays", async () => {
    const rows = await repo.searchEvents({
      ...WINDOW,
      excludePhases: ["requested", "validated"],
      lean: true,
      limit: 50,
    });
    expect(names(rows)).toEqual(["merged", "sameMsB", "sameMsA", "early"]);
  });

  it("exact types narrow", async () => {
    const rows = await repo.searchEvents({
      ...WINDOW,
      types: ["dev.pr_merged"],
      lean: true,
      limit: 50,
    });
    expect(names(rows)).toEqual(["merged"]);
  });

  it("pages two rows of one millisecond one by one, by the microsecond cursor", async () => {
    const pages: string[] = [];
    let before: { at: string; id: string } | undefined;
    for (let i = 0; i < 10; i++) {
      const [row] = await repo.searchEvents({
        ...WINDOW,
        lean: true,
        limit: 1,
        ...(before ? { before } : {}),
      });
      if (!row) break;
      pages.push(row.id);
      expect(row.cursorAt).toMatch(/\.\d{6}Z$/);
      before = { at: row.cursorAt!, id: row.id };
    }
    expect(names(pages.map((id) => ({ id })))).toEqual([
      "merged",
      "requested",
      "sameMsB",
      "sameMsA",
      "early",
    ]);
  });

  it("a lean read is a window read: without its lower bound it is refused, nothing sent", async () => {
    seen.length = 0;
    await expect(repo.searchEvents({ lean: true, limit: 1 })).rejects.toThrow(
      /needs fromDate/
    );
    expect(seen).toHaveLength(0);
  });

  it("a lean read selects no payload", async () => {
    seen.length = 0;
    const [row] = await repo.searchEvents({ ...WINDOW, lean: true, limit: 1 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toMatch(/SELECT \*/);
    expect(seen[0]).not.toMatch(/\bdata\b,|\bmetadata\b/);
    expect(row!.data).toBeUndefined();
    expect(row!.metadata).toBeUndefined();
  });
});

describe("searchEvents — the page order a window read uses", () => {
  it("orderByTimestampOnly sends ORDER BY timestamp DESC alone (the index walks backward); the default keeps id", async () => {
    seen.length = 0;
    await repo.searchEvents({
      ...WINDOW,
      lean: true,
      orderByTimestampOnly: true,
      limit: 3,
    });
    expect(seen[0]).toMatch(/ORDER BY timestamp DESC LIMIT/);
    seen.length = 0;
    await repo.searchEvents({ ...WINDOW, lean: true, limit: 3 });
    expect(seen[0]).toMatch(/ORDER BY timestamp DESC, id DESC LIMIT/);
  });

  it("the cursor bounds the timestamp index (timestamp <=) and atTimestamp reads one instant", async () => {
    seen.length = 0;
    const rows = await repo.searchEvents({
      ...WINDOW,
      lean: true,
      before: { at: "2026-12-02T10:00:00.123002Z", id: ids.sameMsB },
      atTimestamp: "2026-12-02T10:00:00.123001Z",
      limit: 10,
    });
    expect(seen[0]).toMatch(
      /timestamp <= \$\d+::timestamptz AND \(timestamp < /
    );
    expect(names(rows)).toEqual(["sameMsA"]);
  });
});
