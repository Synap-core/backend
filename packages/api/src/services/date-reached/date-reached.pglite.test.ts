/**
 * A record's declared date arrives, on PGlite through the real coverage pass,
 * the real Waits door and evaluator, this effect, the real outbox, the real
 * property-index trigger (migration 0479) and the real trigger matcher.
 *
 * Negative controls: drop the `known` check AND the fact's `dedupeKey` and
 * "fires once" goes red; drop the `until.ref` comparison and "a moved date"
 * does; drop the `due` exclusion and "a due date" does; drop the
 * `LOOKBACK_MS` floor and "an old date" does.
 *
 * What this CANNOT see: two real Postgres connections (PGlite serialises
 * transactions), and the index's cost on a live pod.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => undefined },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => randomUUID() }),
}));

import { evaluateWait, registerWaitEffect } from "@synap/jobs/workers/waits.js";
import { handleAutomationTriggerMatch } from "@synap/jobs/workers/automation-trigger-matcher.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  coverDateReachedWaits,
  dateReachedWaitEffect,
} from "./run-date-reached.js";

const M0479 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../database/migrations/0479_property_index_by_database.sql"
  ),
  "utf8"
);

const OWNER = randomUUID();
const OTHER = randomUUID();
const SPACE = randomUUID();
const EVENT = randomUUID();
const TASK = randomUUID();
const D_START = randomUUID();
const D_DUE = randomUUID();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(Date.now() + ms);
const iso = (ms: number) => at(ms).toISOString();

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

async function event(
  startDate: string,
  opts: { workspaceId?: string | null; due?: boolean } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, version, status_category)
     values ($1,$2,$3,$4,$6,'Call them',$5::jsonb,1,'open')`,
    [
      id,
      OWNER,
      opts.workspaceId === undefined ? SPACE : opts.workspaceId,
      opts.due ? TASK : EVENT,
      JSON.stringify(opts.due ? { dueDate: startDate } : { startDate }),
      opts.due ? "task" : "event",
    ]
  );
  return id;
}
const setStart = (id: string, startDate: string) =>
  q(
    `update entities set properties = jsonb_build_object('startDate', $2::text) where id = $1`,
    [id, startDate]
  );
const waitsOf = (id: string) =>
  q<{ id: string; state: string; outcome_code: string | null }>(
    `select id, state, outcome_code from waits where subject_id = $1 order by created_at, until_at`,
    [id]
  );
const facts = () =>
  q<{
    id: string;
    user_id: string;
    workspace_id: string | null;
    payload: { data: Record<string, unknown> };
  }>(
    `select id, user_id, workspace_id, payload from event_outbox where type = 'entity.date_reached.completed'`
  );
const fire = (waitId: string, now: Date) =>
  evaluateWait({ waitId, eventId: null, why: "due" }, now);

beforeAll(async () => {
  await h.client!.exec(`SET TIME ZONE 'UTC'`);
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index if not exists entity_property_index_pk on entity_property_index (entity_id, property_def_id)`
  );
  await h.client!.exec(M0479);
  await q(
    `insert into users (id, email) values ($1,'a@example.test'), ($2,'b@example.test')`,
    [OWNER, OTHER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope) values ($1,'event','Event','kind','system','workspace'), ($2,'task','Task','kind','system','workspace')`,
    [EVENT, TASK]
  );
  await q(
    `insert into property_defs (id, slug, value_type) values ($1,'startDate','date'), ($2,'dueDate','date')`,
    [D_START, D_DUE]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle, temporal_role) values ($1,$2,false,0,false,'start'), ($3,$4,false,0,false,'due')`,
    [EVENT, D_START, TASK, D_DUE]
  );
  registerWaitEffect("record_date", dateReachedWaitEffect);
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from waits; delete from event_outbox; delete from entities; delete from automations; delete from automation_runs;"
  );
});

describe("a record's declared date arrives", () => {
  it("fires once: one wait, one fact, never armed again", async () => {
    const t = await event(iso(HOUR));
    expect((await coverDateReachedWaits()).armed).toBe(1);
    expect((await coverDateReachedWaits()).armed).toBe(0);
    const [w] = await waitsOf(t);

    expect(await fire(w!.id, at(HOUR / 2))).toBe("waiting");
    expect(await facts()).toEqual([]);
    expect(await fire(w!.id, at(HOUR + 1000))).toBe("fired");
    expect(await fire(w!.id, at(HOUR + 2000))).toBe("ended");
    expect((await coverDateReachedWaits(at(2 * HOUR))).armed).toBe(0);

    const [fact, ...rest] = await facts();
    expect(rest).toEqual([]);
    expect(fact).toMatchObject({ user_id: OWNER, workspace_id: SPACE });
    expect(fact!.payload.data).toMatchObject({
      profileSlug: "event",
      field: "startDate",
      role: "start",
    });
  });

  it("an old date, one far ahead and a value that is no date are never armed", async () => {
    await event(iso(-3 * DAY));
    await event(iso(3 * DAY));
    await event("soon");
    await event("2026-13-45");
    expect((await coverDateReachedWaits()).armed).toBe(0);
  });

  it("a due date is the status watcher's: never armed here", async () => {
    await event(iso(HOUR), { due: true });
    expect((await coverDateReachedWaits()).armed).toBe(0);
  });

  it("today's whole day is due at once, for a record that belongs to no space", async () => {
    const t = await event(new Date().toISOString().slice(0, 10), {
      workspaceId: null,
    });
    expect((await coverDateReachedWaits()).armed).toBe(1);
    expect(await fire((await waitsOf(t))[0]!.id, new Date())).toBe("fired");
    expect((await facts())[0]).toMatchObject({ workspace_id: null });
  });

  it("a moved date: the old wait owes nothing, the new date gets its own", async () => {
    const t = await event(iso(HOUR));
    await coverDateReachedWaits();
    const [old] = await waitsOf(t);
    await setStart(t, iso(3 * HOUR));

    expect(await fire(old!.id, at(HOUR + 1000))).toBe("superseded");
    expect(await facts()).toEqual([]);
    expect((await coverDateReachedWaits()).armed).toBe(1);
    const next = (await waitsOf(t)).find((w) => w.state === "waiting")!;
    expect(await fire(next.id, at(3 * HOUR + 1000))).toBe("fired");
    expect(await facts()).toHaveLength(1);
  });

  it("a deleted record and a missed date end quietly", async () => {
    const gone = await event(iso(HOUR));
    const late = await event(iso(HOUR));
    expect((await coverDateReachedWaits()).armed).toBe(2);
    await q("update entities set deleted_at = now() where id = $1", [gone]);

    for (const [id, when, code] of [
      [gone, at(HOUR + 1000), "record_gone"],
      [late, at(3 * DAY), "missed"],
    ] as const) {
      expect(await fire((await waitsOf(id))[0]!.id, when)).toBe("superseded");
      expect((await waitsOf(id))[0]!.outcome_code).toBe(code);
    }
    expect(await facts()).toEqual([]);
  });

  it("two racing passes and two racing evaluations owe one fact", async () => {
    const t = await event(iso(HOUR));
    await Promise.all([coverDateReachedWaits(), coverDateReachedWaits()]);
    const [w, ...more] = await waitsOf(t);
    expect(more).toEqual([]);
    await Promise.all([
      fire(w!.id, at(HOUR + 1000)),
      fire(w!.id, at(HOUR + 1000)),
    ]);
    expect(await facts()).toHaveLength(1);

    // A pass that read before the fire committed arms a second wait.
    await q("delete from waits");
    await coverDateReachedWaits();
    await fire((await waitsOf(t))[0]!.id, at(HOUR + 2000));
    expect(await facts()).toHaveLength(1);
  });

  it("another person's automation does not start on a record in no space", async () => {
    const mine = randomUUID();
    const theirs = randomUUID();
    for (const [id, owner] of [
      [mine, OWNER],
      [theirs, OTHER],
    ] as const) {
      await q(
        `insert into automations (id, name, workspace_id, created_by, status, trigger_type, trigger_config, flow_definition)
         values ($1,'on date',null,$2,'active','event',$3::jsonb,'{"nodes":[],"edges":[]}'::jsonb)`,
        [
          id,
          owner,
          JSON.stringify({
            eventPattern: "entity.date_reached.completed",
            filters: { profileSlug: "event" },
          }),
        ]
      );
    }
    const t = await event(iso(HOUR), { workspaceId: null });
    await coverDateReachedWaits();
    await fire((await waitsOf(t))[0]!.id, at(HOUR + 1000));
    const [fact] = await facts();

    await handleAutomationTriggerMatch({
      data: {
        eventType: "entity.date_reached.completed",
        subjectId: t,
        userId: fact!.user_id,
        workspaceId: fact!.workspace_id,
        data: fact!.payload.data,
        eventId: fact!.id,
        durable: true,
      },
    } as never);
    expect(await q("select automation_id from automation_runs")).toEqual([
      { automation_id: mine },
    ]);
  });
});
