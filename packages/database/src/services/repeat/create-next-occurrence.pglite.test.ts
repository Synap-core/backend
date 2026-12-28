/**
 * createNextOccurrence on a real Postgres (PGlite) with the REAL unique index
 * of migration 0523 — the guarantee "exactly one next item" is the database's,
 * so this file runs the migration's own SQL, never a copy.
 *
 * Pinned:
 *   - two closes racing (both read "no next item yet", both insert) make
 *     exactly ONE next item; the loser answers `exists` with the winner's id.
 *     NEGATIVE CONTROL: without 0523's index the same race makes two;
 *   - a redelivered close (sequential) answers `exists`;
 *   - the next item carries the rule, the moved date, the stamp, and no status;
 *   - a late item gets one next item; its next item, late too, gets none while
 *     the first is still open (at most 2 open per series), and one once it is
 *     closed.
 *
 *   - the item's fact is owed in its insert's transaction: one per item made,
 *     none when it rolls back. NEGATIVE CONTROL: owe on `db` after the
 *     transaction and "takes the next item back" fails.
 *
 * ENGINE: PGlite, ONE instance; `entities` is created from its drizzle
 * definition (enums as text, constraints dropped), then 0523 is applied. The
 * create door is a stub that inserts the row: materializeEntity's own
 * invariants are not what is tested here. PGlite has one connection, so the
 * race is made by a barrier in the last read: both callers are past every read
 * before either inserts, which is the interleaving a real race can take.
 */

import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL, sql } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { entities } from "../../schema/entities.js";
import { eventOutbox } from "../../schema/event-outbox.js";
import { insertEventOutbox } from "../event-outbox.js";
import {
  createNextOccurrence,
  registerNextItemFactDoor,
  type RepeatCreateInput,
  type RepeatNextDeps,
} from "./create-next-occurrence.js";

const MIGRATIONS = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../migrations"
);
const MIGRATION = join(MIGRATIONS, "0523_entities_repeat_previous_unique.sql");
/** The series index of 0527 (the past-due count reads through it). */
const SERIES_MIGRATION = join(
  MIGRATIONS,
  "0527_entities_repeat_series_idx.sql"
);

/** CREATE TABLE from the drizzle definition — columns, types and literal defaults. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

const OWNER = "user-1";
const NOW = new Date("2026-12-14T10:00:00Z");

let pg: PGlite;
let db: ReturnType<typeof drizzle>;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(ddlFor(entities as unknown as PgTable));
  await pg.exec(ddlFor(eventOutbox as unknown as PgTable));
  await pg.exec(readFileSync(MIGRATION, "utf8"));
  await pg.exec(readFileSync(SERIES_MIGRATION, "utf8"));
  db = drizzle(pg, { schema: { entities } });
}, 120_000);

/** @synap/events' door, less its catalog check: one outbox row in `tx`. */
let refuseOwe = false;
beforeEach(async () => {
  refuseOwe = false;
  registerNextItemFactDoor({
    owe: async (tx, f) => {
      if (refuseOwe) throw new Error("outbox refused");
      return insertEventOutbox(tx as never, [
        {
          id: f.echo.id,
          type: "entity.create.completed",
          subjectKey: `entity:${f.entityId}`,
          payload: {
            subjectType: "entity",
            subjectId: f.entityId,
            action: "create",
            data: { profileSlug: f.profileSlug },
            delivery: "full",
          },
          userId: f.userId,
          workspaceId: f.workspaceId,
          cause: null,
          dedupeKey: null,
          createdAt: f.echo.at,
        },
      ]);
    },
  });
  await pg.exec(`delete from entities; delete from event_outbox;`);
});

const owedFacts = async () =>
  (
    await pg.query<{ id: string; subject_key: string }>(
      `select id, subject_key from event_outbox`
    )
  ).rows;

async function seed(opts: {
  due: string;
  repeat?: string;
  statusCategory: string | null;
  status?: string;
  systemData?: Record<string, unknown>;
}): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `insert into entities (id, user_id, type, title, properties, system_data, status, status_category)
     values ($1, $2, 'task', 'Water the plants', $3::jsonb, $4::jsonb, $5, $6)`,
    [
      id,
      OWNER,
      JSON.stringify({
        dueDate: opts.due,
        repeat: opts.repeat ?? "FREQ=WEEKLY",
        status: opts.status ?? "done",
        assignee: "user-2",
        completedAt: "2026-12-14T09:00:00Z",
      }),
      JSON.stringify(opts.systemData ?? {}),
      opts.status ?? "done",
      opts.statusCategory,
    ]
  );
  return id;
}

/** Deps whose last read waits until `racers` callers have reached it. */
function deps(racers = 1): RepeatNextDeps {
  let waiting = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  return {
    db,
    kindFields: async () => ({ due: "dueDate", lifecycleSlug: "status" }),
    timeZoneOf: async () => "Europe/Paris",
    // The last read before the write: the barrier sits here, not in `create`,
    // which runs in a transaction and PGlite holds one at a time.
    async projectsOf() {
      waiting += 1;
      if (waiting >= racers) release();
      await gate;
      return [];
    },
    async create(input: RepeatCreateInput, tx: unknown) {
      const id = randomUUID();
      await (tx as typeof db).execute(
        sql`insert into entities (id, user_id, type, title, properties, system_data, status_category)
            values (${id}, ${input.userId}, ${input.profileSlug}, ${input.title},
                    ${JSON.stringify(input.properties)}::jsonb,
                    ${JSON.stringify(input.systemData)}::jsonb, 'open')`
      );
      return { id };
    },
  };
}

async function nextItems(previousId: string) {
  const res = await pg.query<{
    id: string;
    properties: Record<string, unknown>;
  }>(
    `select id, properties from entities
      where system_data #>> '{repeat,previousId}' = $1 and deleted_at is null`,
    [previousId]
  );
  return res.rows;
}

describe("createNextOccurrence — exactly one next item", () => {
  it("two concurrent closes make ONE next item (the unique index of 0523)", async () => {
    const id = await seed({ due: "2026-12-18", statusCategory: "done" });
    const shared = deps(2);
    const results = await Promise.all([
      createNextOccurrence(
        { entityId: id, reason: "closed", now: NOW },
        shared
      ),
      createNextOccurrence(
        { entityId: id, reason: "closed", now: NOW },
        shared
      ),
    ]);
    const rows = await nextItems(id);
    expect(rows).toHaveLength(1);
    expect(results.map((r) => r.status).sort()).toEqual(["created", "exists"]);
    const loser = results.find((r) => r.status === "exists");
    expect(loser && "nextId" in loser && loser.nextId).toBe(rows[0]!.id);
  });

  it("a redelivered close answers exists", async () => {
    const id = await seed({ due: "2026-12-18", statusCategory: "done" });
    const first = await createNextOccurrence(
      { entityId: id, reason: "closed", now: NOW },
      deps()
    );
    const again = await createNextOccurrence(
      { entityId: id, reason: "closed", now: NOW },
      deps()
    );
    expect(first.status).toBe("created");
    expect(again).toEqual({
      status: "exists",
      nextId: (first as { nextId: string }).nextId,
    });
    expect(await nextItems(id)).toHaveLength(1);
  });

  it("the next item carries the rule and the moved date, not the status or completion", async () => {
    const id = await seed({
      due: "2026-12-18",
      repeat: "FREQ=WEEKLY;COUNT=3",
      statusCategory: "done",
    });
    await createNextOccurrence(
      { entityId: id, reason: "closed", now: NOW },
      deps()
    );
    const [row] = await nextItems(id);
    expect(row!.properties).toMatchObject({
      dueDate: "2026-12-25",
      repeat: "FREQ=WEEKLY;COUNT=2",
      assignee: "user-2",
    });
    expect(row!.properties).not.toHaveProperty("status");
    expect(row!.properties).not.toHaveProperty("completedAt");
    const stamp = await pg.query<{ s: Record<string, unknown> }>(
      `select system_data -> 'repeat' as s from entities where id = $1`,
      [row!.id]
    );
    expect(stamp.rows[0]!.s).toMatchObject({
      seriesId: id,
      previousId: id,
      slot: "2026-12-25",
      reason: "closed",
    });
  });

  it("an open item is not closed: no next item on a close that did not happen", async () => {
    const id = await seed({
      due: "2026-12-18",
      statusCategory: "active",
      status: "doing",
    });
    expect(
      await createNextOccurrence(
        { entityId: id, reason: "closed", now: NOW },
        deps()
      )
    ).toMatchObject({
      status: "skipped",
      reason: "not_closed",
    });
  });
});

describe("createNextOccurrence owes its item's fact in the same transaction", () => {
  it.each([
    ["closed", "2026-12-18", "done"],
    ["past_due", "2026-12-01", "open"],
  ] as const)(
    "%s: one fact for the item made, none on a redelivery",
    async (reason, due, statusCategory) => {
      const id = await seed({ due, statusCategory });
      const make = () =>
        createNextOccurrence({ entityId: id, reason, now: NOW }, deps());
      const made = await make();
      await make();
      expect(made).toMatchObject({ status: "created" });
      const { nextId, factId } = made as { nextId: string; factId: string };
      expect(await owedFacts()).toEqual([
        { id: factId, subject_key: `entity:${nextId}` },
      ]);
    }
  );

  it("a fact that cannot be owed takes the next item back", async () => {
    refuseOwe = true;
    const id = await seed({ due: "2026-12-18", statusCategory: "done" });
    await expect(
      createNextOccurrence({ entityId: id, reason: "closed", now: NOW }, deps())
    ).rejects.toThrow("outbox refused");
    expect(await nextItems(id)).toHaveLength(0);
    expect(await owedFacts()).toEqual([]);
  });
});

describe("createNextOccurrence — late items (keep it open, one more)", () => {
  it("a late item gets one next item; its late next item none while the first is open", async () => {
    const first = await seed({
      due: "2026-12-01",
      repeat: "FREQ=DAILY",
      statusCategory: "open",
      status: "todo",
    });
    const made = await createNextOccurrence(
      { entityId: first, reason: "past_due", now: NOW },
      deps()
    );
    // Missed slots are skipped: the next is today in Paris, not 2 Dec.
    expect(made).toMatchObject({ status: "created", due: "2026-12-14" });
    const second = (made as { nextId: string }).nextId;

    const tomorrow = new Date("2026-12-15T10:00:00Z");
    expect(
      await createNextOccurrence(
        { entityId: second, reason: "past_due", now: tomorrow },
        deps()
      )
    ).toEqual({ status: "skipped", reason: "previous_still_open" });

    await pg.query(
      `update entities set status_category = 'done' where id = $1`,
      [first]
    );
    expect(
      await createNextOccurrence(
        { entityId: second, reason: "past_due", now: tomorrow },
        deps()
      )
    ).toMatchObject({ status: "created", due: "2026-12-15" });
  });

  it("an item due today is not late", async () => {
    const id = await seed({
      due: "2026-12-14",
      statusCategory: "open",
      status: "todo",
    });
    expect(
      await createNextOccurrence(
        { entityId: id, reason: "past_due", now: NOW },
        deps()
      )
    ).toEqual({
      status: "skipped",
      reason: "not_late",
    });
  });
});

describe("createNextOccurrence — at most 2 open per series (the founder's pick)", () => {
  it("a third open item is never made while two are open (a reopened first item)", async () => {
    // The series: its first item R was reopened (open), its second I2 is
    // done, its third I3 is open and late. I3's predecessor is closed, so the
    // cheap check lets it through: only the locked series count refuses it.
    const r = await seed({
      due: "2026-11-30",
      repeat: "FREQ=DAILY",
      statusCategory: "open",
      status: "todo",
    });
    const i2 = await seed({
      due: "2026-12-01",
      repeat: "FREQ=DAILY",
      statusCategory: "done",
      systemData: {
        repeat: {
          seriesId: r,
          previousId: r,
          slot: "2026-12-01",
          reason: "closed",
        },
      },
    });
    const i3 = await seed({
      due: "2026-12-02",
      repeat: "FREQ=DAILY",
      statusCategory: "open",
      status: "todo",
      systemData: {
        repeat: {
          seriesId: r,
          previousId: i2,
          slot: "2026-12-02",
          reason: "closed",
        },
      },
    });
    expect(
      await createNextOccurrence(
        { entityId: i3, reason: "past_due", now: NOW },
        deps()
      )
    ).toEqual({
      status: "skipped",
      reason: "series_full",
      detail: "2 open",
    });
    expect(await nextItems(i3)).toHaveLength(0);

    // Once the reopened first item is closed again, the late one gets its one more.
    await pg.query(
      `update entities set status_category = 'done' where id = $1`,
      [r]
    );
    expect(
      await createNextOccurrence(
        { entityId: i3, reason: "past_due", now: NOW },
        deps()
      )
    ).toMatchObject({
      status: "created",
      due: "2026-12-14",
    });
  });

  it("concurrent sweeps of one late item still make exactly one next item", async () => {
    const late = await seed({
      due: "2026-12-01",
      repeat: "FREQ=DAILY",
      statusCategory: "open",
      status: "todo",
    });
    const shared = deps();
    const results = await Promise.all([
      createNextOccurrence(
        { entityId: late, reason: "past_due", now: NOW },
        shared
      ),
      createNextOccurrence(
        { entityId: late, reason: "past_due", now: NOW },
        shared
      ),
      createNextOccurrence(
        { entityId: late, reason: "past_due", now: NOW },
        shared
      ),
    ]);
    expect(await nextItems(late)).toHaveLength(1);
    expect(results.filter((r) => r.status === "created")).toHaveLength(1);
    // The losers are refused by the series count or the unique index, never a second row.
    for (const r of results.filter((x) => x.status !== "created")) {
      expect(["exists", "skipped"]).toContain(r.status);
    }
  });
});
