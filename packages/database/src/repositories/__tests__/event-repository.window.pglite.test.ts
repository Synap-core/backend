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
 *  - a lean read never selects `data` or `metadata`;
 *  - three rows at ONE instant (a batch write) are paged by id across page
 *    boundaries, with and without an offset (rules out "the page boundary
 *    found by timestamp alone cuts a tie group");
 *  - a broad read finds its page boundary by timestamp before it sorts, a
 *    read narrowed to subjects or a session does not (rules out the sort of
 *    a whole chunk, 510-860 ms a page on the founder's pod).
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
  tieA: "00000000-0000-4000-8000-00000000000a",
  tieB: "00000000-0000-4000-8000-00000000000b",
  tieC: "00000000-0000-4000-8000-00000000000c",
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
    [ids.tieB, "entity.update.completed", "2026-12-10T10:00:00.000007Z"],
    [ids.tieA, "entity.update.completed", "2026-12-10T10:00:00.000007Z"],
    [ids.tieC, "entity.update.completed", "2026-12-10T10:00:00.000007Z"],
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

describe("searchEvents — the page boundary, ties at one instant", () => {
  const TIES = {
    fromDate: new Date("2026-12-10T00:00:00Z"),
    toDateExclusive: new Date("2026-12-11T00:00:00Z"),
  };

  it("pages three rows of one instant by id, one and two a page, no skip and no repeat", async () => {
    for (const limit of [1, 2]) {
      const pages: string[][] = [];
      let before: { at: string; id: string } | undefined;
      for (let i = 0; i < 5; i++) {
        const rows = await repo.searchEvents({
          ...TIES,
          lean: true,
          limit,
          ...(before ? { before } : {}),
        });
        if (rows.length === 0) break;
        pages.push(names(rows));
        const last = rows[rows.length - 1]!;
        before = { at: last.cursorAt!, id: last.id };
      }
      expect(pages.flat()).toEqual(["tieC", "tieB", "tieA"]);
      expect(pages[0]).toHaveLength(limit);
    }
  });

  it("an offset inside a tie group reads the same rows as the whole order", async () => {
    const all = await repo.searchEvents({ ...TIES, limit: 10 });
    expect(names(all)).toEqual(["tieC", "tieB", "tieA"]);
    const second = await repo.searchEvents({ ...TIES, limit: 1, offset: 1 });
    expect(names(second)).toEqual(["tieB"]);
    const tail = await repo.searchEvents({ ...TIES, limit: 5, offset: 2 });
    expect(names(tail)).toEqual(["tieA"]);
  });

  it("a broad read finds its boundary by timestamp first; one narrowed to subjects or a session sorts its own rows", async () => {
    const boundary =
      /AND timestamp >= \(SELECT min\(page\.timestamp\) FROM \(SELECT timestamp FROM events WHERE .* ORDER BY timestamp DESC LIMIT \$\d+\) page\) ORDER BY timestamp DESC, id DESC LIMIT/;
    const sqlOf = async (
      filters: Parameters<EventRepository["searchEvents"]>[0]
    ) => {
      seen.length = 0;
      await repo.searchEvents(filters);
      expect(seen).toHaveLength(1);
      return seen[0]!;
    };
    const windowSql = await sqlOf({ ...TIES, lean: true, limit: 2 });
    expect(windowSql).toMatch(boundary);
    // The window's bounds are the caller's constants, bound as parameters:
    // a `now()`-relative bound is not pruned at plan time on the hypertable
    // (68 ms of planning against 11 ms, knowledge 5de6825d).
    expect(windowSql).not.toMatch(/now\(\)|interval/i);
    expect(windowSql).toMatch(/timestamp >= \$\d+ AND timestamp < \$\d+/);
    expect(
      await sqlOf({
        ...TIES,
        workspaceId: "ws",
        includePodWide: true,
        limit: 2,
      })
    ).toMatch(boundary);
    expect(
      await sqlOf({ ...TIES, types: ["entity.update.completed"], limit: 2 })
    ).toMatch(boundary);
    expect(
      await sqlOf({ ...TIES, subjectIds: ["e1"], lean: true, limit: 2 })
    ).not.toMatch(/min\(page\.timestamp\)/);
    expect(
      await sqlOf({
        ...TIES,
        sessionId: "00000000-0000-4000-8000-0000000000ff",
        lean: true,
        limit: 2,
      })
    ).not.toMatch(/min\(page\.timestamp\)/);
    // No limit, no page: nothing to bound.
    expect(await sqlOf({ ...TIES })).not.toMatch(/min\(page\.timestamp\)/);
  });
});
