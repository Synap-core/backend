/**
 * PUSH delivery of an owed fact (pollers-vs-push plan b14ac588, step 5, D2):
 * migration 0553's trigger NOTIFYs at the owe's COMMIT, and the ONE listener
 * (`outbox-owed-listener.ts`) delivers what was owed, with no sweeper.
 *
 * Real: the `event_outbox` table (0502) and the trigger (0553), NOTIFY and
 * LISTEN on PGlite, the claim / settle / list of @synap/database, the owe door
 * and `dispatchOwed` / `dispatchFreshOwedEvents` of owed-events.ts.
 * Stubbed, and why: `eventRepository.append` (the `events` hypertable is not
 * in scope: a spy counts the ONE row each delivery appends), the fan-out (it
 * needs pg-boss: a spy counts the reactors reached), and postgres.js
 * `sql.listen` (adapted to PGlite's `listen` through the listener's
 * `NotifySource` seam, the one line that differs in production).
 *
 * Negative control (neg/ branch, never merged): drop the trigger from 0553 or
 * stop starting the listener, and "delivered by the notify path" goes red.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  afterEach,
} from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://u:p@127.0.0.1:1/none";
});

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    listen: (
      channel: string,
      cb: (payload: string) => void
    ) => Promise<() => Promise<void>>;
  },
  appended: [] as string[],
  fanned: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    owedEventLogged: async () => false,
    eventRepository: {
      append: async (e: { id: string }) => {
        h.appended.push(e.id);
        return { id: e.id };
      },
    },
  };
});

vi.mock("../side-effects.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fanOutSideEffects: async (payload: { eventId?: string }) => {
    h.fanned.push(String(payload.eventId));
    return { delivered: ["search-index"], failed: [], queueDown: false };
  },
}));

import { db, listDueOwedEvents, listFreshOwedEvents } from "@synap/database";
import {
  dispatchDueOwedEvents,
  dispatchOwed,
  oweEvent,
  oweEvents,
} from "../owed-events.js";
import {
  startOutboxOwedListener,
  OUTBOX_OWED_CHANNEL,
  type NotifySource,
} from "../outbox-owed-listener.js";

const read = (name: string) =>
  readFileSync(
    fileURLToPath(
      new URL(`../../../database/migrations/${name}`, import.meta.url)
    ),
    "utf8"
  );

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const pgliteSource: NotifySource = {
  listen: async (channel, onNotify, onListen) => {
    const unsub = await h.client!.listen(channel, onNotify);
    onListen?.();
    return { unlisten: () => unsub() };
  },
  notify: async (channel, payload) => {
    await q("select pg_notify($1, $2)", [channel, payload]);
  },
};

const DEBOUNCE_MS = 40;
const settle = (ms = DEBOUNCE_MS * 6) => new Promise((r) => setTimeout(r, ms));
const WORKSPACE = randomUUID();

/** One proposal review fact, owed in the caller's transaction (as the move's CTE does). */
const fact = (id = randomUUID(), subjectId = randomUUID()) => ({
  subjectType: "proposal",
  action: "approved",
  subjectId,
  userId: "u-reviewer",
  workspaceId: WORKSPACE,
  data: { proposalStatus: "approved" },
  source: null,
  delivery: "full" as const,
  id,
});

const emitted = async (id: string) =>
  (
    await q<{ emitted_at: string | null }>(
      `select emitted_at from event_outbox where id = $1`,
      [id]
    )
  ).rows[0]?.emitted_at != null;

let stop: (() => Promise<void>) | null = null;
let drains = 0;

async function listen(
  opts: {
    batchSize?: number;
    source?: NotifySource;
    /** The age a row must reach; 0 here keeps the notify-path tests prompt. */
    minAgeMs?: number;
  } = {}
) {
  const { dispatchFreshOwedEvents } = await import("../owed-events.js");
  const l = await startOutboxOwedListener({
    source: opts.source ?? pgliteSource,
    debounceMs: DEBOUNCE_MS,
    heartbeatMs: 60_000,
    batchSize: opts.batchSize,
    drain: async (limit) => {
      drains++;
      return dispatchFreshOwedEvents(limit, opts.minAgeMs ?? 0);
    },
  });
  stop = l.stop;
  return l;
}

beforeAll(async () => {
  await h.client!.exec(read("0502_event_outbox.sql"));
  await h.client!.exec(read("0553_event_outbox_owed_notify.sql"));
}, 120_000);

afterEach(async () => {
  await stop?.();
  stop = null;
  drains = 0;
  h.appended.length = 0;
  h.fanned.length = 0;
  await q(`delete from event_outbox`);
});

afterAll(async () => h.client && (await q("select 1")));

describe("migration 0553", () => {
  it("is idempotent: applied again, the trigger exists exactly once", async () => {
    await h.client!.exec(read("0553_event_outbox_owed_notify.sql"));
    const { rows } = await q<{ tgname: string }>(
      `select tgname from pg_trigger where not tgisinternal and tgname = 'event_outbox_owed_notify'`
    );
    expect(rows).toHaveLength(1);
  });
});

describe("a fact owed inside a statement is delivered by the notify path, without the sweeper", () => {
  it("not before its transaction commits, then promptly after; a rollback delivers nothing", async () => {
    await listen();
    const kept = randomUUID();
    const dropped = randomUUID();

    // Rolled back: the NOTIFY dies with the transaction.
    await db
      .transaction(async (tx) => {
        await oweEvent(tx as never, fact(dropped));
        throw new Error("rollback");
      })
      .catch(() => undefined);
    await settle();
    expect(h.appended).toEqual([]);

    // Owed, and no caller dispatches it (as the ~161 transitionProposal sites).
    let midTransaction = true;
    let seenBeforeCommit: string[] = [];
    await db.transaction(async (tx) => {
      await oweEvent(tx as never, fact(kept));
      await settle();
      seenBeforeCommit = [...h.appended];
      midTransaction = false;
    });
    expect(midTransaction).toBe(false);
    expect(seenBeforeCommit).toEqual([]);

    await settle();
    expect(h.appended).toEqual([kept]);
    expect(h.fanned).toEqual([kept]);
    expect(await emitted(kept)).toBe(true);
  });
});

describe("several facts owed in ONE transaction on the SAME subject", () => {
  // The fresh list only holds a subject's next row once the one before it is
  // delivered, so one round delivers x and y waits: the drain must go on.
  it.each([2, 3])(
    "%i facts on one subject are all delivered, in order, by the notify path",
    async (n) => {
      const l = await listen();
      await l.drainNow(); // the initial LISTEN drain, so it cannot deliver the rows below
      const subjectId = randomUUID();
      const ids = Array.from({ length: n }, () => randomUUID());
      await db.transaction(async (tx) => {
        for (const id of ids) await oweEvent(tx as never, fact(id, subjectId));
      });
      await settle(DEBOUNCE_MS * 10);
      expect(h.appended).toEqual(ids);
      expect(h.fanned).toEqual(ids);
      for (const id of ids) expect(await emitted(id)).toBe(true);
    }
  );
});

describe("the age floor: the door's inline dispatch gets the head start", () => {
  const FLOOR_MS = 300;

  it("the fresh list holds a row back until it is old enough, by the database clock", async () => {
    const id = randomUUID();
    await db.transaction(async (tx) => {
      await oweEvent(tx as never, fact(id));
    });
    expect(await listFreshOwedEvents(db as never)).toEqual([]); // default floor
    await q(`update event_outbox set created_at = now() - interval '1 minute'`);
    expect(await listFreshOwedEvents(db as never)).toEqual([id]);
  });

  it("two facts of one transaction (two subjects): the listener leaves both to the inline dispatch, which delivers them in owe order", async () => {
    const l = await listen({ minAgeMs: FLOOR_MS });
    await l.drainNow();
    const [a, b] = [randomUUID(), randomUUID()];
    let owed!: Awaited<ReturnType<typeof oweEvents>>;
    await db.transaction(async (tx) => {
      owed = await oweEvents(tx as never, [fact(a), fact(b)]);
    });
    await settle(DEBOUNCE_MS * 3); // the listener has fired, inside the floor
    expect(h.appended).toEqual([]);
    await dispatchOwed(owed);
    expect(h.appended).toEqual([a, b]);
    await settle(FLOOR_MS * 2); // the row's age comes: nothing is delivered twice
    expect(h.appended).toEqual([a, b]);
  });

  it("a row nobody dispatches inline is still delivered by the listener once it comes of age, long before the sweeper", async () => {
    const l = await listen({ minAgeMs: FLOOR_MS });
    await l.drainNow();
    const id = randomUUID();
    await db.transaction(async (tx) => {
      await oweEvent(tx as never, fact(id));
    });
    await settle(DEBOUNCE_MS * 3);
    expect(h.appended).toEqual([]);
    await settle(FLOOR_MS * 2);
    expect(h.appended).toEqual([id]);
  });
});

describe("a fact its door holds until it has finished", () => {
  const owe = () =>
    db.transaction((tx) =>
      oweEvent(tx as never, { ...fact(), holdMs: 60_000 })
    );
  const aged = () =>
    q(`update event_outbox set created_at = now() - interval '5 minutes'`);

  /** RED without `claimedUntil` on the owed row. */
  it("neither the listener nor the sweeper takes it; the door's dispatch delivers it at once", async () => {
    const owed = await owe();
    await aged();
    expect(await listFreshOwedEvents(db as never)).toEqual([]);
    expect(await listDueOwedEvents(db as never)).toEqual([]);
    expect(h.appended).toEqual([]);
    expect(await dispatchOwed(owed)).toBe(1);
    expect(h.appended).toEqual([owed.id]);
  });

  it("a door that died: once the hold runs out, the sweeper delivers it", async () => {
    const owed = await owe();
    await aged();
    await q(
      `update event_outbox set claimed_until = now() - interval '1 second'`
    );
    await dispatchDueOwedEvents();
    expect(h.appended).toEqual([owed.id]);
    // The door's own dispatch, late: nothing twice.
    expect(await dispatchOwed(owed)).toBe(0);
    expect(h.appended).toEqual([owed.id]);
  });
});

describe("exactly once beside the inline dispatch and the sweeper", () => {
  it("an inline dispatchOwed racing the notify path delivers once", async () => {
    const l = await listen();
    await l.drainNow(); // the initial LISTEN drain, so it cannot deliver the row below
    const id = randomUUID();
    let owed!: Awaited<ReturnType<typeof oweEvent>>;
    await db.transaction(async (tx) => {
      owed = await oweEvent(tx as never, fact(id));
    });
    await Promise.all([dispatchOwed(owed), settle()]);
    await settle();
    expect(h.appended).toEqual([id]);
    expect(h.fanned).toEqual([id]);
  });

  it("the sweeper finding a row the notify path delivered delivers nothing more", async () => {
    const l = await listen();
    await l.drainNow(); // the initial LISTEN drain, so it cannot deliver the row below
    const id = randomUUID();
    await db.transaction(async (tx) => {
      await oweEvent(tx as never, fact(id));
    });
    await settle();
    expect(h.appended).toEqual([id]);
    await dispatchDueOwedEvents();
    expect(h.appended).toEqual([id]);
  });
});

describe("bounded and coalesced", () => {
  it("a burst of transactions drains in few runs, each at most batchSize rows", async () => {
    const l = await listen({ batchSize: 4 });
    await l.drainNow(); // the initial LISTEN drain, so it cannot deliver the rows below
    const ids = Array.from({ length: 10 }, () => randomUUID());
    for (const id of ids) {
      await db.transaction(async (tx) => {
        await oweEvent(tx as never, fact(id));
      });
    }
    await settle(DEBOUNCE_MS * 10);
    expect([...h.appended].sort()).toEqual([...ids].sort());
    // 10 notifies, not 10 drains.
    expect(drains).toBeLessThan(ids.length);
  });
});

describe("reconnect: rows owed while no LISTEN was up", () => {
  it("a listener starting after the owe delivers it (the first LISTEN drains)", async () => {
    const id = randomUUID();
    await db.transaction(async (tx) => {
      await oweEvent(tx as never, fact(id));
    });
    await settle();
    expect(h.appended).toEqual([]); // no listener: the NOTIFY was lost
    await listen();
    await settle();
    expect(h.appended).toEqual([id]);
  });

  it("postgres.js re-establishing its LISTEN drains what the gap missed", async () => {
    let reListen: (() => void) | undefined;
    let deaf = true;
    const flaky: NotifySource = {
      listen: async (ch, fn, onListen) => {
        reListen = onListen;
        return pgliteSource.listen(
          ch,
          (p) => (deaf ? undefined : fn(p)),
          undefined
        );
      },
      notify: pgliteSource.notify,
    };
    await listen({ source: flaky });
    await settle();
    const id = randomUUID();
    await db.transaction(async (tx) => {
      await oweEvent(tx as never, fact(id));
    });
    await settle();
    expect(h.appended).toEqual([]); // the connection was down: notify lost
    deaf = false;
    reListen!(); // postgres.js calls `onListen` after its own reconnect
    await settle();
    expect(h.appended).toEqual([id]);
  });

  it("what neither saw stays for the sweeper", async () => {
    const id = randomUUID();
    await db.transaction(async (tx) => {
      await oweEvent(tx as never, fact(id));
    });
    // Older than the sweep grace: the sweeper's own listing takes it.
    await q(
      `update event_outbox set created_at = now() - interval '5 minutes'`
    );
    await dispatchDueOwedEvents();
    expect(h.appended).toEqual([id]);
  });
});

describe("the channel", () => {
  it("carries no payload: nothing of a fact is broadcast", async () => {
    const seen: string[] = [];
    const un = await h.client!.listen(OUTBOX_OWED_CHANNEL, (p) => seen.push(p));
    await db.transaction(async (tx) => {
      await oweEvent(tx as never, fact());
      await oweEvent(tx as never, fact());
    });
    await settle();
    await un();
    expect(seen).toEqual([""]); // two rows, one transaction: one empty wake
  });
});
