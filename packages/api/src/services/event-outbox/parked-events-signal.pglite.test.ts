/**
 * A parked event becomes visible (durable-events plan E2 follow-up), on a
 * REAL notifications table with the REAL 0281 open-row index and a real
 * event_outbox table:
 *   - the door: `bumpOpenByDedupeKey` rewrites the body of an OPEN row only,
 *     leaves a read or dismissed row as it is, says when there is none, and
 *     sends nothing (no socket, no push);
 *   - the producer: a park raises ONE card; a second park of the type the same
 *     UTC day grows that card's count (no second card); a card dismissed
 *     today stays dismissed; the next UTC day raises a fresh one.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  pushes: [] as Array<Record<string, unknown>>,
  sockets: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, {
      schema: {
        notifications: actual.notifications as never,
        notificationPreferences: actual.notificationPreferences as never,
      },
    }),
    eventRepository: { append: async () => undefined },
  };
});

vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitSideEffects: async () => undefined };
});

vi.mock("../../notifications/expo-push.js", () => ({
  sendExpoPush: async (input: Record<string, unknown>) => {
    h.pushes.push(input);
    return { sent: 1, revoked: 0, failed: 0 };
  },
}));

vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: (e: Record<string, unknown>) => {
    h.sockets.push(e);
  },
}));

vi.mock("../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ granted: true }),
  };
});
vi.mock("../../lib/event-helpers.js", () => ({
  logRequested: async () => undefined,
}));
vi.mock("../proposals/expire-lapsed-proposals.js", () => ({
  expireSessionEphemerals: async () => 0,
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isPodReadOnly: async () => false };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  eventOutbox,
  notifications,
  notificationPreferences,
  users,
} from "@synap/database";
import { NotificationService } from "../../notifications/NotificationService.js";
import {
  EVENTS_PARKED_NOTIFICATION_TYPE,
  eventsParkedKey,
  raiseParkedEventSignals,
  utcDayOf,
} from "./parked-events-signal.js";

const ADMIN = "admin-1";
const TYPE = "focus_session.closed.completed";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}${c.name === "created_at" ? " default now()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  for (const t of [notifications, notificationPreferences, users, eventOutbox])
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  await h.client!.exec(
    `alter table notifications alter column status set default 'unread'`
  );
  await q(`insert into users (id, email, timezone) values ($1, $2, 'UTC')`, [
    ADMIN,
    "admin-1@example.test",
  ]);
  // The REAL migration: the open-row dedupe key's partial unique index.
  await h.client!.exec(
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../database/migrations/0281_notifications_open_dedupe_key.sql"
      ),
      "utf8"
    )
  );
}, 120_000);

afterAll(async () => {
  await h.client?.close();
});

beforeEach(async () => {
  await q(`delete from notifications`);
  await q(`delete from event_outbox`);
  h.pushes.length = 0;
  h.sockets.length = 0;
});

const DAY_MS = 24 * 60 * 60 * 1000;
/** Noon UTC today: a park a second later is still today's. */
const noon = () =>
  new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00.000Z`);

/** A row of `type` parked at `at`, about `subject`, with `error`. */
async function park(at: Date, subject: string, error: string, type = TYPE) {
  await q(
    `insert into event_outbox (type, subject_key, payload, user_id, attempts, last_error, parked_at, delivered)
     values ($1, $2, '{}'::jsonb, 'person-1', 12, $3, $4::timestamptz, '{}')`,
    [type, subject, error, at.toISOString()]
  );
}

const cards = () =>
  q<{
    id: string;
    status: string;
    title: string;
    body: string;
    dedupe_key: string | null;
    created_at: string;
  }>(
    `select id, status, title, body, dedupe_key, created_at from notifications order by created_at`
  ).then((r) => r.rows);

const raise = (now: Date) =>
  raiseParkedEventSignals([TYPE], { now, recipients: async () => [ADMIN] });

describe("bumpOpenByDedupeKey (the one notification door)", () => {
  const key = "pod:system.events_parked:t:2026-12-11";
  const create = () =>
    NotificationService.create({
      type: EVENTS_PARKED_NOTIFICATION_TYPE,
      userId: ADMIN,
      workspaceId: null,
      sourceType: "system",
      groupKey: key,
      data: { eventLabel: "t", summary: "first" },
    });
  const bump = (summary: string) =>
    NotificationService.bumpOpenByDedupeKey({
      userId: ADMIN,
      type: EVENTS_PARKED_NOTIFICATION_TYPE,
      dedupeKey: key,
      data: { eventLabel: "t", summary },
    });

  it("rewrites the body of the OPEN row, nothing else, and sends nothing", async () => {
    expect(await create()).toBeTruthy();
    const [before] = await cards();
    const sent = { pushes: h.pushes.length, sockets: h.sockets.length };
    expect(await bump("second")).toBe("bumped");
    const all = await cards();
    expect(all).toHaveLength(1);
    expect(all[0]!.body).toBe("second");
    expect(all[0]!.status).toBe("unread");
    expect(all[0]!.title).toBe(before!.title);
    expect(all[0]!.created_at).toEqual(before!.created_at);
    expect({ pushes: h.pushes.length, sockets: h.sockets.length }).toEqual(
      sent
    );
  });

  it.each(["read", "dismissed", "actioned"])(
    "leaves a %s row as it is (never reopened)",
    async (status) => {
      expect(await create()).toBeTruthy();
      await q(`update notifications set status = $1`, [status]);
      expect(await bump("second")).toBe("closed");
      const all = await cards();
      expect(all).toHaveLength(1);
      expect(all[0]!.body).toBe("first");
      expect(all[0]!.status).toBe(status);
    }
  );

  it("says when there is no row with the key", async () => {
    expect(await bump("second")).toBe("none");
    expect(await cards()).toHaveLength(0);
  });

  it("refuses a type with no dedupe window (its rows carry no key)", async () => {
    await expect(
      NotificationService.bumpOpenByDedupeKey({
        userId: ADMIN,
        type: "system.intelligence_degraded",
        dedupeKey: key,
        data: {},
      })
    ).rejects.toThrow(/dedupeWindowMs/);
  });
});

describe("a parked event raises one card per type per UTC day", () => {
  it("a park raises ONE card in plain words: what, how many, the error, that nothing is lost, whom to ask", async () => {
    const now = noon();
    await park(now, "focus_session:s-1", "queue unavailable");
    expect(await raise(now)).toEqual({ raised: 1, bumped: 0, closed: 0 });
    const all = await cards();
    expect(all).toHaveLength(1);
    expect(all[0]!.dedupe_key).toBe(eventsParkedKey(TYPE, utcDayOf(now)));
    // The catalog's label, never the type id.
    expect(all[0]!.title).toBe("Updates not delivered: Session closed");
    expect(all[0]!.body).toBe(
      'Some "Session closed" updates could not be delivered after 12 tries (1 today). ' +
        "Nothing is lost: they are kept and can be sent again. " +
        "Last error: queue unavailable. " +
        "Ask your admin or Synap support, quoting this card."
    );
    // No machinery on the card: no type id, no subject key.
    expect(all[0]!.body).not.toContain(TYPE);
    expect(all[0]!.body).not.toContain("focus_session:s-1");
    // In-app only: never a push.
    expect(h.pushes).toHaveLength(0);
  });

  it("a second park of the type the same day adds to the count: the same card, no second one", async () => {
    const now = noon();
    await park(now, "focus_session:s-1", "queue unavailable");
    await raise(now);
    const [first] = await cards();
    await park(
      new Date(now.getTime() + 1000),
      "focus_session:s-2",
      "log append: boom"
    );
    expect(await raise(now)).toEqual({ raised: 0, bumped: 1, closed: 0 });
    const all = await cards();
    expect(all).toHaveLength(1);
    expect(all[0]!.id).toBe(first!.id);
    expect(all[0]!.status).toBe("unread");
    expect(all[0]!.created_at).toEqual(first!.created_at);
    expect(all[0]!.body).toContain("(2 today)");
    expect(all[0]!.body).toContain("Last error: log append: boom.");
  });

  it("a card dismissed today stays dismissed; the next UTC day raises a fresh one", async () => {
    const now = noon();
    await park(now, "focus_session:s-1", "queue unavailable");
    await raise(now);
    await q(`update notifications set status = 'dismissed'`);
    await park(new Date(now.getTime() + 1000), "focus_session:s-2", "again");
    expect(await raise(now)).toEqual({ raised: 0, bumped: 0, closed: 1 });
    expect((await cards()).map((c) => c.status)).toEqual(["dismissed"]);

    const tomorrow = new Date(now.getTime() + DAY_MS);
    await park(tomorrow, "focus_session:s-3", "still down");
    expect(await raise(tomorrow)).toEqual({ raised: 1, bumped: 0, closed: 0 });
    const all = await cards();
    expect(all.map((c) => c.status)).toEqual(["dismissed", "unread"]);
    expect(all[1]!.dedupe_key).toBe(eventsParkedKey(TYPE, utcDayOf(tomorrow)));
    // Tomorrow's count is tomorrow's parks only.
    expect(all[1]!.body).toContain("(1 today)");
  });

  it("across midnight: a park at 23:59:58 signalled at 00:00:02 lands on ITS day's card; a park at 00:00:01 opens the new day's", async () => {
    const midnight = new Date(
      `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`
    );
    const late = new Date(midnight.getTime() - 2000);
    const signalled = new Date(midnight.getTime() + 2000);
    await park(late, "focus_session:s-1", "queue unavailable");
    expect(await raise(signalled)).toEqual({ raised: 1, bumped: 0, closed: 0 });
    let all = await cards();
    expect(all).toHaveLength(1);
    expect(all[0]!.dedupe_key).toBe(eventsParkedKey(TYPE, utcDayOf(late)));
    // Its day is not "today" any more: the card names it.
    expect(all[0]!.body).toContain(`(1 on ${utcDayOf(late)})`);

    await park(
      new Date(midnight.getTime() + 1000),
      "focus_session:s-2",
      "queue unavailable"
    );
    expect(await raise(signalled)).toEqual({ raised: 1, bumped: 0, closed: 0 });
    all = await cards();
    expect(all.map((c) => c.dedupe_key)).toEqual([
      eventsParkedKey(TYPE, utcDayOf(late)),
      eventsParkedKey(TYPE, utcDayOf(signalled)),
    ]);
    // Each day counts its own parks.
    expect(all[1]!.body).toContain("(1 today)");
  });

  it("cuts a long error to about 200 characters on the card", async () => {
    const now = noon();
    const long = `log append: ${"x".repeat(400)} END`;
    await park(now, "focus_session:s-1", long);
    await raise(now);
    const [card] = await cards();
    expect(card!.body).not.toContain("END");
    const shown =
      /Last error: (.*)\. Ask your admin/.exec(card!.body)?.[1] ?? "";
    expect(shown.endsWith("…")).toBe(true);
    expect(shown.length).toBeLessThanOrEqual(200);
    expect(shown.length).toBeGreaterThan(150);
  });

  it("raises nothing for a park older than the one-day look-back", async () => {
    const now = noon();
    await park(
      new Date(now.getTime() - DAY_MS - 60_000),
      "focus_session:s-0",
      "old"
    );
    expect(await raise(now)).toEqual({ raised: 0, bumped: 0, closed: 0 });
    expect(await cards()).toHaveLength(0);
  });
});
