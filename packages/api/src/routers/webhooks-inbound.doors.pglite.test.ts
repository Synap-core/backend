/**
 * The provider webhook doors on ONE PGlite with the REAL routes, the REAL
 * store (`recordInboundDelivery`), the REAL dispatcher (claim, act, settle)
 * and the REAL owe door. Only what each act reaches outside the pod is faked.
 *
 *  - a delivery is stored before anything acts on it; one that could not be
 *    stored is not a 2xx, and nothing acts on it;
 *  - an unverified sender stores nothing;
 *  - a duplicate acts once, and the fact it owes exists once;
 *  - an act that did not end leaves the row owed, and the retry finishes it.
 *
 * NEGATIVE CONTROLS (each turns its test red):
 *  - webhooks-inbound.ts `storeThenAct`: answer 200 in its catch (not stored);
 *  - `actOnCalBooking`: `matched === 0` returns instead of throwing (the
 *    reschedule that came before its event);
 *  - `actOnCalBooking`: always throw on `matched === 0` (the booking never
 *    held), or `bookingStillComes` returns false (the one whose request waits);
 *  - `actOnCalBooking`: `laterReschedule` returns false (the late retry);
 *  - the messaging route: `if (!verified)` dropped (the forged delivery);
 *  - `connectedSince` returns false (the disconnection that came late);
 *  - `connectedSince` returns true before it asks Unipile (the real one);
 *  - `updateBookingEvent`: the `oweEvent` dropped (the fact exists once).
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** Unipile, as the door reads it. */
    connector: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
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

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    resolveVaultSecret: async () => "signing-secret",
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});

vi.mock("../connectors/index.js", () => ({
  getMessagingConnector: async () => h.connector,
}));

import { dispatchInboundDelivery } from "@synap/events";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const { webhooksInboundRouter, registerInboundWebhookHandlers } =
  await import("./webhooks-inbound.js");

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (name: string) =>
  readFileSync(resolve(HERE, `../../../database/migrations/${name}`), "utf8");

const OWNER = "user-doors-owner";
const WS = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

interface DeliveryRow {
  id: string;
  source: string;
  user_id: string;
  event: string | null;
  payload: Record<string, unknown>;
  dispatched: boolean;
  last_error: string | null;
}
const deliveries = (source: string) =>
  q<DeliveryRow>(
    `select id, source, user_id, event, payload, dispatched_at is not null as dispatched, last_error
       from inbound_deliveries where source = $1 order by received_at`,
    [source]
  );
const factsOf = async (type: string, subjectId: string) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from event_outbox where type = $1 and subject_key like '%' || $2`,
      [type, subjectId]
    )
  )[0]!.n;

/** The sweeper's try: its backoff has lapsed. */
async function retry(id: string): Promise<boolean> {
  await q(`update inbound_deliveries set claimed_until = null where id = $1`, [
    id,
  ]);
  return dispatchInboundDelivery(id);
}

/** Run `fn` while the deliveries table cannot be written. */
async function whileStoreIsDown<T>(fn: () => Promise<T>): Promise<T> {
  await q(`alter table inbound_deliveries rename to inbound_deliveries_down`);
  try {
    return await fn();
  } finally {
    await q(`alter table inbound_deliveries_down rename to inbound_deliveries`);
  }
}

async function insertTool(name: string, webhook: Record<string, unknown>) {
  const id = randomUUID();
  await q(
    `insert into tools (id, created_by, workspace_id, name, metadata) values ($1, $2, $3, $4, $5::jsonb)`,
    [
      id,
      OWNER,
      WS,
      name,
      JSON.stringify({
        [name === "cal_com" ? "calcom" : name]: { webhook },
      }),
    ]
  );
  return id;
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The person who connected the tools, seated in their space.
  await q(
    `insert into users (id, email, user_type) values ($1, 'owner@x.test', 'human')`,
    [OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), WS, OWNER]
  );
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(migration("0502_event_outbox.sql"));
  const index = migration("0500_inbound_deliveries_source.sql").match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "inbound_deliveries_source_delivery_uq"[\s\S]*?;/
  );
  if (!index) throw new Error("0500 no longer has its unique index");
  await h.client!.exec(index[0]);
  // What the message recorder conflicts on, as the baseline declares it.
  const baseline = migration("0000_baseline_schema.sql");
  for (const name of [
    "messages_hash_unique",
    "messages_channel_ext_msg_uniq",
    "channels_external_source_id_unique",
    "channels_external_pending_uniq",
  ]) {
    const m = new RegExp(
      `CREATE UNIQUE INDEX IF NOT EXISTS "${name}"[\\s\\S]*?;`
    ).exec(baseline);
    if (!m) throw new Error(`the baseline has no index ${name}`);
    await h.client!.exec(m[0]);
  }
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async () => "job",
  };
  registerInboundWebhookHandlers();
}, 180_000);

afterAll(() => {
  delete (globalThis as Record<string, unknown>).__synap_pg_boss__;
});

beforeEach(async () => {
  await q(`delete from inbound_deliveries`);
});

describe("cal.com", () => {
  const TOKEN = "cal-token-doors";
  let toolId: string;
  beforeAll(async () => {
    toolId = await insertTool("cal_com", {
      token: TOKEN,
      secretVaultRef: "vault://sig",
    });
  });

  const deliver = (
    triggerEvent: string,
    payload: Record<string, unknown>,
    secret = "signing-secret"
  ) => {
    const body = JSON.stringify({ triggerEvent, payload });
    return webhooksInboundRouter.request(`/calcom/${TOKEN}`, {
      method: "POST",
      headers: {
        "x-cal-signature-256": createHmac("sha256", secret)
          .update(body)
          .digest("hex"),
      },
      body,
    });
  };
  async function insertBooking(uid: string) {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'event', 'Call', $4::jsonb)`,
      [id, OWNER, WS, JSON.stringify({ calBookingUid: uid, startDate: "T0" })]
    );
    return id;
  }
  const propsOf = async (id: string) =>
    (
      await q<{ properties: Record<string, unknown> }>(
        `select properties from entities where id = $1`,
        [id]
      )
    )[0]!.properties;

  it("a reschedule moves the booking and owes ONE entity.update; the same delivery again does nothing", async () => {
    const id = await insertBooking("bk-move");
    const send = () =>
      deliver("BOOKING_RESCHEDULED", { uid: "bk-move", startTime: "T1" });
    expect((await send()).status).toBe(200);
    expect(await propsOf(id)).toMatchObject({ startDate: "T1" });
    expect(await factsOf("entity.update.completed", id)).toBe(1);

    const again = await send();
    expect(await again.json()).toMatchObject({ deduped: true });
    expect(await deliveries("calcom")).toHaveLength(1);
    expect(await factsOf("entity.update.completed", id)).toBe(1);
  });

  it("a second reschedule of the same booking is not taken for the first", async () => {
    const id = await insertBooking("bk-twice");
    await deliver("BOOKING_RESCHEDULED", { uid: "bk-twice", startTime: "T1" });
    await deliver("BOOKING_RESCHEDULED", { uid: "bk-twice", startTime: "T2" });
    expect(await propsOf(id)).toMatchObject({ startDate: "T2" });
  });

  it("a cancel that comes before its event waits on the row, and the retry applies it once", async () => {
    const res = await deliver("BOOKING_CANCELLED", { uid: "bk-early" });
    expect(res.status).toBe(200);
    const [row] = await deliveries("calcom");
    expect(row).toMatchObject({
      dispatched: false,
      last_error: "no event holds this booking yet",
    });

    const id = await insertBooking("bk-early");
    expect(await retry(row!.id)).toBe(true);
    expect(await propsOf(id)).toMatchObject({ status: "cancelled" });
    expect(await retry(row!.id)).toBe(false);
    expect(await factsOf("entity.update.completed", id)).toBe(1);
  });

  it("a cancel of a booking this pod never held ends with a note; one whose request waits is kept", async () => {
    await deliver("BOOKING_CANCELLED", { uid: "bk-never" });
    const [never] = await deliveries("calcom");
    expect(await retry(never!.id)).toBe(false);
    expect(await retry(never!.id)).toBe(true);
    expect((await deliveries("calcom"))[0]).toMatchObject({
      dispatched: true,
      last_error: expect.stringContaining("no event here"),
    });

    await q(`delete from inbound_deliveries`);
    await q(
      `insert into proposals (id, workspace_id, created_by, target_type, target_id, proposal_type, status, data)
       values ($1, $2, $3, 'entity', $4, 'import.graph', 'pending', $5::jsonb)`,
      [
        randomUUID(),
        WS,
        OWNER,
        randomUUID(),
        JSON.stringify({
          idempotencyKey: `calcom:${toolId}:bk-asked:BOOKING_CREATED`,
        }),
      ]
    );
    await deliver("BOOKING_CANCELLED", { uid: "bk-asked" });
    const [asked] = await deliveries("calcom");
    for (let i = 0; i < 5; i++) expect(await retry(asked!.id)).toBe(false);
    const id = await insertBooking("bk-asked");
    expect(await retry(asked!.id)).toBe(true);
    expect(await propsOf(id)).toMatchObject({ status: "cancelled" });
  });

  it("a reschedule retried late never undoes a later one", async () => {
    await deliver("BOOKING_RESCHEDULED", { uid: "bk-late", startTime: "T1" });
    const [first] = await deliveries("calcom");
    expect(first!.dispatched).toBe(false);
    await q(
      `update inbound_deliveries set received_at = received_at - interval '1 minute' where id = $1`,
      [first!.id]
    );
    const id = await insertBooking("bk-late");
    await deliver("BOOKING_RESCHEDULED", { uid: "bk-late", startTime: "T2" });
    expect(await retry(first!.id)).toBe(true);
    expect(await propsOf(id)).toMatchObject({ startDate: "T2" });
  });

  it("not stored = not a 2xx and nothing moved; a bad signature stores nothing", async () => {
    const id = await insertBooking("bk-down");
    const payload = { uid: "bk-down", startTime: "T1" };
    const res = await whileStoreIsDown(async () =>
      deliver("BOOKING_RESCHEDULED", payload)
    );
    expect(res.status).toBe(500);
    expect(await propsOf(id)).toMatchObject({ startDate: "T0" });

    const forged = await deliver("BOOKING_RESCHEDULED", payload, "other");
    expect(forged.status).toBe(401);
    expect(await deliveries("calcom")).toEqual([]);
  });
});

describe("unipile", () => {
  const ACCOUNT = "acc-doors";
  let failing = false;
  let live: Array<Record<string, unknown>> = [];
  beforeAll(async () => {
    await q(
      `insert into messaging_accounts (id, user_id, provider, external_id, display_name, status, workspace_id, metadata)
       values ($1, $2, 'linkedin', $3, 'Me', 'connected', $4, '{}'::jsonb)`,
      [randomUUID(), OWNER, ACCOUNT, WS]
    );
    h.connector = {
      verifyWebhook: async (headers: Record<string, string>) =>
        headers["unipile-signature"] === "good",
      parseWebhook: async (raw: string) => {
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      },
      getChat: async () => null,
      getProfile: async () => null,
      getAccounts: async () => {
        if (failing) throw new Error("unipile unreachable");
        return live;
      },
    };
  });

  const send = (body: string, signature = "good") =>
    webhooksInboundRouter.request("/messaging", {
      method: "POST",
      headers: { "unipile-signature": signature },
      body,
    });
  const message = (id: string) =>
    JSON.stringify({
      type: "message.created",
      accountExternalId: ACCOUNT,
      provider: "linkedin",
      threadId: `chat-${id}`,
      message: {
        externalMessageId: id,
        threadId: `chat-${id}`,
        senderName: "Ada",
        body: "Hello",
        sentAt: "2026-12-20T10:00:00.000Z",
        direction: "inbound",
      },
    });

  it("a message is stored for the account's person and lands once, with its fact once", async () => {
    expect((await send(message("u1"))).status).toBe(200);
    expect(await (await send(message("u1"))).json()).toMatchObject({
      deduped: true,
    });
    expect(await deliveries("unipile")).toMatchObject([
      { user_id: OWNER, dispatched: true, last_error: null },
    ]);
    const landed = await q<{ channel_id: string }>(
      `select channel_id from messages where external_message_id = 'u1'`
    );
    expect(landed).toHaveLength(1);
    expect(await factsOf("message.received", landed[0]!.channel_id)).toBe(1);
  });

  it("a crash after storing is finished by the retry", async () => {
    failing = true;
    const body = JSON.stringify({
      type: "account.created",
      accountExternalId: "acc-new",
      provider: "linkedin",
      userId: OWNER,
    });
    expect((await send(body)).status).toBe(200);
    const [row] = await deliveries("unipile");
    expect(row).toMatchObject({
      dispatched: false,
      last_error: "unipile unreachable",
    });
    failing = false;
    expect(await retry(row!.id)).toBe(true);
  });

  describe.each([
    ["account.disconnected", "disconnected"],
    ["account.reconnection_required", "reconnection_required"],
  ])("%s, whose first try failed", (type, status) => {
    const external = `acc-${status}`;
    const statusNow = async () =>
      (
        await q<{ status: string }>(
          `select status from messaging_accounts where external_id = $1`,
          [external]
        )
      )[0]!.status;

    /** Received, not applied (the queue was down), then our row is written. */
    async function lateRetry(liveStatus: string) {
      await q(`delete from messaging_accounts where external_id = $1`, [
        external,
      ]);
      await q(
        `insert into messaging_accounts (id, user_id, provider, external_id, display_name, status, metadata, updated_at)
         values ($1, $2, 'linkedin', $3, 'Me', 'connected', '{}'::jsonb, now() - interval '1 day')`,
        [randomUUID(), OWNER, external]
      );
      await q(`alter table event_outbox rename to event_outbox_down`);
      try {
        await send(
          JSON.stringify({
            type,
            accountExternalId: external,
            provider: "linkedin",
          })
        );
      } finally {
        await q(`alter table event_outbox_down rename to event_outbox`);
      }
      const [row] = await deliveries("unipile");
      expect(row!.dispatched).toBe(false);
      expect(await statusNow()).toBe("connected");
      await q(
        `update messaging_accounts set updated_at = now() + interval '1 second' where external_id = $1`,
        [external]
      );
      live = [
        { externalId: external, provider: "linkedin", status: liveStatus },
      ];
      expect(await retry(row!.id)).toBe(true);
      live = [];
      return (await deliveries("unipile"))[0]!;
    }

    it("does not undo a later reconnection", async () => {
      const row = await lateRetry("connected");
      expect(await statusNow()).toBe("connected");
      expect(row.last_error).toMatch(/connected again since/);
    });

    it("is applied when something else wrote the account since", async () => {
      await lateRetry(status);
      expect(await statusNow()).toBe(status);
    });
  });

  it("a forged delivery stores nothing; one that could not be stored is not a 2xx", async () => {
    expect((await send(message("u2"), "forged")).status).toBe(401);
    expect(await deliveries("unipile")).toEqual([]);
    const res = await whileStoreIsDown(async () => send(message("u2")));
    expect(res.status).toBe(500);
    expect(
      await q(`select id from messages where external_message_id = 'u2'`)
    ).toEqual([]);
  });

  describe("account.created (a hosted sign-in finished)", () => {
    beforeAll(async () => {
      // The upsert's conflict target; the schema-derived tables carry no
      // unique index, so the one the door relies on is added here.
      await q(
        `create unique index if not exists messaging_accounts_identity on messaging_accounts (user_id, provider, external_id)`
      );
    });
    const other = "someone-else";
    const created = (userId: string, external: string) =>
      JSON.stringify({
        type: "account.created",
        accountExternalId: external,
        provider: "linkedin",
        userId,
      });
    const holders = async (external: string) =>
      (
        await q<{ user_id: string }>(
          `select user_id from messaging_accounts where external_id = $1`,
          [external]
        )
      ).map((r) => r.user_id);

    it("does not give a second owner to an account someone already holds, and says why on the stored event", async () => {
      await q(`delete from inbound_deliveries where source = 'unipile'`);
      live = [
        {
          externalId: ACCOUNT,
          provider: "linkedin",
          displayName: "Me",
          status: "connected",
        },
      ];
      expect((await send(created(other, ACCOUNT))).status).toBe(200);
      live = [];
      expect(await holders(ACCOUNT)).toEqual([OWNER]);
      const [row] = await deliveries("unipile");
      expect(row).toMatchObject({ dispatched: true });
      expect(row!.last_error).toMatch(/already held by someone else/);
    });

    it("lets the holder reconnect their own account", async () => {
      await q(`delete from inbound_deliveries where source = 'unipile'`);
      live = [
        {
          externalId: ACCOUNT,
          provider: "linkedin",
          displayName: "Me again",
          status: "connected",
        },
      ];
      expect((await send(created(OWNER, ACCOUNT))).status).toBe(200);
      live = [];
      expect(await holders(ACCOUNT)).toEqual([OWNER]);
      const [row] = await deliveries("unipile");
      expect(row).toMatchObject({ dispatched: true, last_error: null });
      const [account] = await q<{ display_name: string }>(
        `select display_name from messaging_accounts where external_id = $1`,
        [ACCOUNT]
      );
      expect(account!.display_name).toBe("Me again");
    });

    it("gives an account nobody holds to the person who connected it", async () => {
      await q(`delete from inbound_deliveries where source = 'unipile'`);
      live = [
        {
          externalId: "acc-fresh",
          provider: "linkedin",
          displayName: "Fresh",
          status: "connected",
        },
      ];
      expect((await send(created(other, "acc-fresh"))).status).toBe(200);
      live = [];
      expect(await holders("acc-fresh")).toEqual([other]);
    });
  });
});

describe("fireflies", () => {
  const TOKEN = "ff-token-doors";
  const boss = () =>
    (globalThis as Record<string, unknown>).__synap_pg_boss__ as {
      send: (queue: string, data: unknown) => Promise<string>;
    };

  it("a meeting announced while the queue is down is queued by the retry, once", async () => {
    const toolId = await insertTool("fireflies", { token: TOKEN });
    const jobs: unknown[] = [];
    const before = boss().send;
    boss().send = async () => {
      throw new Error("queue down");
    };
    const announce = () =>
      webhooksInboundRouter.request(`/fireflies/${TOKEN}`, {
        method: "POST",
        body: JSON.stringify({
          meetingId: "meet-1",
          eventType: "Transcription completed",
        }),
      });
    try {
      expect((await announce()).status).toBe(200);
      const [row] = await deliveries("fireflies");
      expect(row).toMatchObject({
        dispatched: false,
        last_error: "queue down",
      });

      boss().send = async (_queue, data) => {
        jobs.push(data);
        return "job";
      };
      expect(await retry(row!.id)).toBe(true);
      expect(await (await announce()).json()).toMatchObject({ deduped: true });
      expect(jobs).toEqual([
        {
          meetingId: "meet-1",
          clientReferenceId: null,
          toolId,
          workspaceId: WS,
          ownerUserId: OWNER,
        },
      ]);
    } finally {
      boss().send = before;
    }
  });
});
