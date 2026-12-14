/**
 * The person's time zone on PGlite through the REAL doors:
 *   - `users.setTimeZone` stores an IANA zone on the caller's row only;
 *     `source: "device"` (pod admin's sign-in fill) writes only while the
 *     zone is still the default UTC and never chosen, so it never overwrites
 *     a zone the person set (UTC included); an offset or unknown name is
 *     refused and stores nothing;
 *   - `subscriptions.activityStats` counts "today" from midnight in that
 *     zone: a Paris user at 23:30 local still reads 14 Dec, from Paris
 *     midnight (22:30 UTC would read 14 Dec from UTC midnight, an hour late).
 * The event counts are stubbed: what is checked is the boundary the door
 * asks for, not the SQL that counts (its own repository test).
 */

import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  statsCalls: [] as Array<{ todaySince: Date; weekSince: Date }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  const zero = { total: 0, fromAgents: 0, leftPod: 0, needsLook: 0 };
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      activityStats: async (p: { todaySince: Date; weekSince: Date }) => {
        h.statsCalls.push(p);
        return { today: zero, last7d: zero };
      },
    },
  };
});

import { getTableConfig } from "drizzle-orm/pg-core";
import { syncGeneration, users } from "@synap/database/schema";
import { usersRouter } from "./users.js";
import { subscriptionsRouter } from "./subscriptions.js";

const PARIS = randomUUID();
const OTHER = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: Parameters<typeof getTableConfig>[0]): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary ? " primary key" : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.name === "locale"
          ? " default 'en'"
          : c.name === "timezone"
            ? " not null default 'UTC'"
            : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const ctxOf = (userId: string) =>
  ({ authenticated: true, userId, workspaceId: null, db: h.db }) as never;
const as = (userId: string) => usersRouter.createCaller(ctxOf(userId));

const rowOf = async (id: string) =>
  (
    await h.client!.query<{
      timezone: string;
      timezone_chosen_at: string | null;
    }>(`select timezone, timezone_chosen_at from users where id = $1`, [id])
  ).rows[0];

beforeAll(async () => {
  for (const t of [users, syncGeneration]) await h.client!.exec(ddlFor(t));
  for (const id of [PARIS, OTHER]) {
    await h.client!.query(`insert into users (id, email) values ($1, $2)`, [
      id,
      `${id}@x.io`,
    ]);
  }
});

afterEach(() => {
  vi.useRealTimers();
});

describe("users.setTimeZone", () => {
  it("a device fills in the default UTC, once, and users.me reads it", async () => {
    expect((await as(PARIS).me()).timezone).toBe("UTC");
    expect(
      await as(PARIS).setTimeZone({
        timeZone: "Europe/Paris",
        source: "device",
      })
    ).toEqual({ status: "set", timeZone: "Europe/Paris" });
    expect(await rowOf(PARIS)).toMatchObject({
      timezone: "Europe/Paris",
      timezone_chosen_at: null,
    });
    const me = await as(PARIS).me();
    expect(me.timezone).toBe("Europe/Paris");
    expect(me.timezoneChosen).toBe(false);

    // Not the default any more: another device's zone is kept out.
    expect(
      await as(PARIS).setTimeZone({
        timeZone: "America/New_York",
        source: "device",
      })
    ).toEqual({ status: "kept", timeZone: "Europe/Paris" });
    expect((await rowOf(PARIS)).timezone).toBe("Europe/Paris");
  });

  it("a zone the person chose is never overwritten by a device, UTC included", async () => {
    expect(await as(OTHER).setTimeZone({ timeZone: "UTC" })).toEqual({
      status: "set",
      timeZone: "UTC",
    });
    expect((await rowOf(OTHER)).timezone_chosen_at).not.toBeNull();
    expect((await as(OTHER).me()).timezoneChosen).toBe(true);
    expect(
      await as(OTHER).setTimeZone({
        timeZone: "Asia/Tokyo",
        source: "device",
      })
    ).toEqual({ status: "kept", timeZone: "UTC" });
    expect((await rowOf(OTHER)).timezone).toBe("UTC");
    // PARIS was untouched by OTHER's writes.
    expect((await rowOf(PARIS)).timezone).toBe("Europe/Paris");
  });

  it("refuses an offset or an unknown name, and stores nothing", async () => {
    for (const timeZone of ["+05:00", "Mars/Olympus", "local"]) {
      await expect(
        as(OTHER).setTimeZone({ timeZone }),
        timeZone
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect((await rowOf(OTHER)).timezone).toBe("UTC");
  });

  it("answers NOT_FOUND when the caller has no user row", async () => {
    await expect(
      as(randomUUID()).setTimeZone({ timeZone: "Europe/Paris" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("subscriptions.activityStats: today starts at midnight in the person's zone", () => {
  it("a Paris user at 23:30 local reads today from Paris midnight", async () => {
    // 14 Dec 2026, 23:30 in Paris = 22:30 UTC.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T22:30:00.000Z"));
    h.statsCalls.length = 0;
    const res = await subscriptionsRouter
      .createCaller(ctxOf(PARIS))
      .activityStats({});
    expect(h.statsCalls).toHaveLength(1);
    // Paris midnight of 14 Dec, not UTC midnight (2026-12-14T00:00Z).
    expect(h.statsCalls[0]!.todaySince.toISOString()).toBe(
      "2026-12-13T23:00:00.000Z"
    );
    expect(res.today.sinceIso).toBe("2026-12-13T23:00:00.000Z");
  });

  it("a person still on the default zone reads today from UTC midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T22:30:00.000Z"));
    await h.client!.query(`update users set timezone = 'UTC' where id = $1`, [
      OTHER,
    ]);
    h.statsCalls.length = 0;
    await subscriptionsRouter.createCaller(ctxOf(OTHER)).activityStats({});
    expect(h.statsCalls[0]!.todaySince.toISOString()).toBe(
      "2026-12-14T00:00:00.000Z"
    );
  });
});
