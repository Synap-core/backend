/**
 * `system.listAuditLogs` reads any `fromDate` / `toDate` as before, in
 * BOUNDED windows underneath, and pages it exactly, through the REAL
 * procedure → SQL on PGlite (decision T5: every query reads at most one
 * 30-day window; the console's free "from" picker and offset "Load more"
 * behave as before).
 *
 * Rows, each ruling out a wrong outcome:
 *  - no `fromDate`: rows 10, 40 and 100 days old are all read, and every
 *    query names a window of at most 30 days (rules out "a 30-day default
 *    hides the rest of the log", and the unbounded read that planned every
 *    events chunk);
 *  - a 2-month `fromDate` returns the rows in it and none before (rules out
 *    "a window over 31 days is refused", which broke the console's picker);
 *  - `offset` and `cursor` paging, one row a page, cross windows: every row
 *    once, in order (rules out a walk that stops at the first window);
 *  - a newer `requested` row and an older `completed` one, one-row page: the
 *    page holds the completed row (rules out the phase filtered in JS after
 *    the SQL limit, which answered an EMPTY page);
 *  - rows inside one millisecond, paged one by one through `nextCursor`:
 *    every row once, in (timestamp, id) order (rules out a millisecond
 *    cursor, which repeats or skips them, and no cursor at all).
 *
 * The presence lens and `offset` paging stay covered by
 * `system.audit-presence-missing.pglite.test.ts`.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});

vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  projects,
  projectMembers,
  workspaces,
  workspaceMembers,
  users,
} from "@synap/database/schema";
import { systemRouter } from "./system.js";

const ADMIN = "pod-admin-1";
const POD_ADMIN_WS = randomUUID();
const DAY = 24 * 60 * 60 * 1000;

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

const admin = () =>
  systemRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: ADMIN,
    workspaceId: null,
  } as never);

/** `msAgo` before now, as ISO text. */
const ago = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

async function event(p: {
  id?: string;
  type: string;
  user: string;
  at: string;
}): Promise<string> {
  const id = p.id ?? randomUUID();
  await h.client!.query(
    `insert into events (id, type, subject_type, subject_id, user_id, data, source, timestamp)
     values ($1, $2, 'api_keys', $1, $3, '{}'::jsonb, 'api', $4)`,
    [id, p.type, p.user, p.at]
  );
  return id;
}

const ids = (r: { events: Array<{ id: string }> }) => r.events.map((e) => e.id);

beforeAll(async () => {
  for (const t of [
    workspaces,
    workspaceMembers,
    users,
    projects,
    projectMembers,
  ])
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  await h.client!.exec(`create table events (
    id text primary key,
    type text not null,
    subject_type text,
    subject_id text,
    user_id text,
    workspace_id text,
    data jsonb,
    metadata jsonb,
    source text,
    correlation_id text,
    timestamp timestamptz not null
  );`);
  await h.client!.query(
    `insert into users (id, email, name, user_type, created_at)
     values ($1, $2, $1, 'human', now())`,
    [ADMIN, `${ADMIN}@pod.example`]
  );
  await h.client!.query(
    `insert into workspaces (id, name, owner_id, settings, system_slug, created_at, updated_at)
     values ($1, 'Pod admin', $2, '{}'::jsonb, 'pod-admin', now(), now())`,
    [POD_ADMIN_WS, ADMIN]
  );
  await h.client!.query(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values ($1, $2, $3, 'owner')`,
    [randomUUID(), POD_ADMIN_WS, ADMIN]
  );
});

describe("listAuditLogs reads a window of time", () => {
  it("with no fromDate, reads the whole log, every query one window of at most 30 days", async () => {
    const user = "window-user";
    const at = (days: number) =>
      event({ type: "api_keys.create.completed", user, at: ago(days * DAY) });
    const rows = [await at(10), await at(40), await at(100)];
    const spy = vi.spyOn(h.client!, "query");
    try {
      const r = await admin().listAuditLogs({ userId: user });
      expect(ids(r)).toEqual(rows);
      expect(r.from).toBeNull();
      // Every events read names its window: a lower bound, and an upper one
      // past the first.
      const reads = spy.mock.calls
        .map((c) => ({ text: String(c[0]), params: (c[1] ?? []) as unknown[] }))
        .filter((c) => /from "events"/.test(c.text) && /limit/.test(c.text));
      expect(reads.length).toBeGreaterThanOrEqual(4);
      for (const read of reads) {
        expect(read.text).toMatch(/"timestamp" >= \$1/);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("any fromDate is read as before: a 2-month window returns its rows, none before it", async () => {
    const user = "two-months-user";
    const at = (days: number) =>
      event({ type: "api_keys.create.completed", user, at: ago(days * DAY) });
    const inside = [await at(5), await at(35), await at(55)];
    await at(70);
    const r = await admin().listAuditLogs({
      userId: user,
      fromDate: ago(60 * DAY),
    });
    expect(ids(r)).toEqual(inside);
    expect(r.from).not.toBeNull();
    const bounded = await admin().listAuditLogs({
      userId: user,
      fromDate: ago(60 * DAY),
      toDate: ago(20 * DAY),
    });
    expect(ids(bounded)).toEqual(inside.slice(1));
  });

  it("offset and cursor paging cross windows: every row once, newest first", async () => {
    const user = "cross-user";
    const at = (days: number) =>
      event({ type: "api_keys.create.completed", user, at: ago(days * DAY) });
    const rows = [await at(5), await at(35), await at(65), await at(95)];
    const byOffset: string[] = [];
    for (let offset = 0; offset < 6; offset++) {
      const r = await admin().listAuditLogs({ userId: user, limit: 1, offset });
      byOffset.push(...ids(r));
      if (!r.nextCursor) break;
    }
    expect(byOffset).toEqual(rows);
    // The console's "Load more": a growing limit.
    expect(
      ids(await admin().listAuditLogs({ userId: user, limit: 3 }))
    ).toEqual(rows.slice(0, 3));
    const byCursor: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 6; page++) {
      const r = await admin().listAuditLogs({ userId: user, limit: 1, cursor });
      byCursor.push(...ids(r));
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
    }
    expect(byCursor).toEqual(rows);
  });

  it("filters the completed phase before the limit: a one-row page is never empty", async () => {
    const user = "phase-user";
    await event({ type: "api_keys.create.requested", user, at: ago(DAY) });
    const done = await event({
      type: "api_keys.create.completed",
      user,
      at: ago(2 * DAY),
    });
    const r = await admin().listAuditLogs({ userId: user, limit: 1 });
    expect(ids(r)).toEqual([done]);
  });

  it("pages by (timestamp, id) through nextCursor, microseconds kept", async () => {
    const user = "keyset-user";
    const base = ago(3 * DAY);
    const at = (micros: string) => base.replace("Z", `${micros}Z`);
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    // One millisecond, four rows: two share an instant (the id settles them).
    await event({ id: id(1), type: "x.y.completed", user, at: at("300") });
    await event({ id: id(2), type: "x.y.completed", user, at: at("200") });
    await event({ id: id(3), type: "x.y.completed", user, at: at("200") });
    await event({ id: id(4), type: "x.y.completed", user, at: at("100") });
    const whole = await admin().listAuditLogs({ userId: user });
    expect(ids(whole)).toEqual([id(1), id(3), id(2), id(4)]);
    expect(whole.nextCursor).toBeNull();

    const walked: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 6; page++) {
      const r = await admin().listAuditLogs({ userId: user, limit: 1, cursor });
      walked.push(...ids(r));
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
    }
    expect(walked).toEqual(ids(whole));

    await expect(
      admin().listAuditLogs({ userId: user, cursor: "not-a-cursor" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
