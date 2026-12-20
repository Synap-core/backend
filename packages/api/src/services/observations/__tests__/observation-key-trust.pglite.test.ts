/**
 * A FACT KEY RECORDS WHO CLAIMED IT AND WITH WHAT TRUST (connected sources,
 * wave 1 slice 1; migration 0555), on one PGlite with the REAL door
 * (`recordObservation`), the REAL owe door and delivery, the REAL event outbox
 * and the REAL reactors, as `observation-owed.pglite.test.ts`:
 *
 *  (a) a weaker claim, then a stronger copy: TWO events, the key re-attributed
 *      to the stronger principal, the weaker claim kept as a copy; the sweep
 *      runs once for each event and the first is never delivered again;
 *  (b) a stronger claim, then a weaker copy: a duplicate, nothing written;
 *  (c) another PERSON's copy is kept as corroboration (their own event, the
 *      key unchanged) and THEIR Wait wakes, which reads only their own facts;
 *  (d) a merge is keyed on its time, and a row keyed the old way still dedupes;
 *  (e) a forged merge for a PR number, posted ahead of the real one, no longer
 *      blocks it;
 *  (f) the trust is the pod's stamp: a producer cannot choose it, and the
 *      trigger hop's data does not carry it (a supersede must not fire every
 *      automation twice).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import { HOUR_MS } from "@synap-core/types/time";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The inline dispatch is lost (the process died after the commit). */
    crash: false,
    /** The owe writes its row, then fails (its transaction rolls back). */
    failAfterOwe: false,
    /** Every pg-boss send, in order. */
    sent: [] as Array<{ name: string; data: any; options: any }>,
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

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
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
    // The REAL repository on this PGlite: the ONE `events` row is appended
    // through it, as on a pod.
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const owe = actual.oweEvent as (tx: unknown, f: unknown) => Promise<unknown>;
  const dispatch = actual.dispatchOwed as (o: unknown) => Promise<number>;
  return {
    ...actual,
    oweEvent: async (tx: unknown, fact: unknown) => {
      const owed = await owe(tx, fact);
      if (h.failAfterOwe) throw new Error("owe failed after its row");
      return owed;
    },
    // The REAL dispatch, unless the test kills the process first.
    dispatchOwed: async (owed: unknown) => (h.crash ? 0 : dispatch(owed)),
  };
});
// The PR → session resolver (a read of sessions' outputs): not under test.
vi.mock("../../dev-loop/pr-session-resolver.js", () => ({
  sessionForDevLoopFact: async () => null,
  sessionsInDeploy: async () => [],
}));

import { dispatchDueOwedEvents } from "@synap/events";
import { createWait, runWithGrant } from "@synap/database";
import { registerHoldResumeReactor } from "@synap/jobs/workers/hold-resume.js";
import {
  WAITS_QUEUE,
  handleWaits,
  registerWaitEffect,
  registerWaitsReactor,
  type WaitEffectInput,
  type WaitsJobData,
} from "@synap/jobs/workers/waits.js";
import {
  recordObservation,
  registerObservationReactors,
} from "../record-observation.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);
const M0555 = readFileSync(
  resolve(
    HERE,
    "../../../../../database/migrations/0555_observation_key_trust.sql"
  ),
  "utf8"
);

const USER = "user-key-trust";
const OTHER = "user-key-trust-other";
const WS = randomUUID();
const REPO = "Synap-core/backend";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  // The derived DDL has no indexes: the one-copy-per-principal backstop is
  // read from its migration, never a hand copy.
  await h.client!.exec(
    M0555.slice(M0555.indexOf("CREATE UNIQUE INDEX IF NOT EXISTS"))
  );
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (name: string, data: unknown, options: unknown) => {
      h.sent.push({ name, data, options });
      return "job";
    },
  };
  registerObservationReactors();
  registerHoldResumeReactor();
  registerWaitsReactor();
}, 180_000);

beforeEach(() => {
  h.crash = false;
  h.failAfterOwe = false;
  h.sent.length = 0;
});

/** The fact's outbox row. */
async function owedRow(id: string) {
  const rows = await q<{
    type: string;
    delivered: string[] | null;
    emitted: boolean;
    payload: Record<string, any>;
  }>(
    `select type, delivered, emitted_at is not null as emitted, payload from event_outbox where id = $1`,
    [id]
  );
  return rows[0] ?? null;
}

const merged = (number: number) => ({
  repo: REPO,
  number,
  url: `https://github.com/${REPO}/pull/${number}`,
  intoDefault: true,
});

const observe = (
  type: string,
  data: Record<string, unknown>,
  over: Partial<Parameters<typeof recordObservation>[0]> = {}
) =>
  recordObservation({
    type,
    subjectRef: `${REPO}#${String(data.number ?? "x")}`,
    subjectType: "observation",
    data,
    userId: USER,
    workspaceId: WS,
    ...over,
  });

/** What a key-door write carries: a request grant, and the key's agent. */
const GRANT = {
  scopes: [{ permissions: ["event.create"] }],
  clientId: "app-1",
};
const keyed = (
  data: Record<string, unknown>,
  over: Partial<Parameters<typeof recordObservation>[0]> = {}
) =>
  runWithGrant(GRANT as never, () =>
    observe("dev.pr_merged", data, { agentUserId: randomUUID(), ...over })
  );

const keyRow = async (key: string) =>
  (
    await q<{
      event_id: string | null;
      trust: string;
      principal_user_id: string | null;
      principal_agent_user_id: string | null;
    }>(
      `select event_id, trust, principal_user_id, principal_agent_user_id from observation_keys where key = $1`,
      [key]
    )
  )[0];
const copies = (key: string) =>
  q<{
    event_id: string | null;
    user_id: string;
    agent_user_id: string | null;
    trust: string;
  }>(
    `select event_id, user_id, agent_user_id, trust from observation_key_copies where key = $1 order by created_at, id`,
    [key]
  );
const eventsOfKey = async (number: number) =>
  q<{ id: string; user_id: string; data: Record<string, any> }>(
    `select id, user_id, data from events where type = 'dev.pr_merged' and data->>'number' = $1 order by timestamp`,
    [String(number)]
  );

const sentTo = (name: string, eventId?: string) =>
  h.sent.filter(
    (s) =>
      s.name === name && (eventId === undefined || s.data?.eventId === eventId)
  );
const KEY = (n: number) => `dev.pr_merged:synap-core/backend#${n}`;
const AT = new Date("2026-12-01T10:00:00.000Z");
const timed = (n: number, at = AT) => `${KEY(n)}@${at.toISOString()}`;

describe("(a) a weaker claim, then a stronger copy", () => {
  it("records two events, re-attributes the key to the stronger principal, keeps the weak claim; the reactors hear each event once", async () => {
    const weak = await observe("dev.pr_merged", merged(900), {
      trust: "asserted",
      occurredAt: AT,
    });
    expect(weak.duplicate).toBeUndefined();
    expect((await keyRow(timed(900)))!.trust).toBe("asserted");
    expect(sentTo("dev-loop-observation", weak.id)).toHaveLength(1);

    const agent = randomUUID();
    const strong = await keyed(merged(900), {
      agentUserId: agent,
      occurredAt: AT,
    });
    expect(strong.duplicate).toBeUndefined();
    expect(strong.id).not.toBe(weak.id);
    expect(strong.supersedes).toBe(weak.id);

    // ONE fact in the key table, now the stronger principal's, on its event.
    expect(await keyRow(timed(900))).toEqual({
      event_id: strong.id,
      trust: "keyed",
      principal_user_id: USER,
      principal_agent_user_id: agent,
    });
    expect(
      (
        await q(`select key from observation_keys where key like $1`, [
          `${KEY(900)}%`,
        ])
      ).length
    ).toBe(1);
    // The weaker claim is kept, as a copy, on its own event.
    expect(await copies(timed(900))).toEqual([
      {
        event_id: weak.id,
        user_id: USER,
        agent_user_id: null,
        trust: "asserted",
      },
    ]);
    // Both events are on the log, each stamped by the pod.
    const rows = await eventsOfKey(900);
    expect(rows.map((r) => [r.id, r.data.trust])).toEqual([
      [weak.id, "asserted"],
      [strong.id, "keyed"],
    ]);

    // What the reactors saw: each event ONCE (the sweep, the trigger hop, the
    // Wait fan-out), the weak one never again; nothing is sent for either on
    // another sweep of the outbox.
    for (const id of [weak.id, strong.id]) {
      expect(sentTo("dev-loop-observation", id)).toHaveLength(1);
      expect(sentTo("automation-trigger-match", id)).toHaveLength(1);
    }
    expect(sentTo("dev-loop-observation", strong.id)[0]!.data).toMatchObject({
      eventType: "dev.pr_merged",
      producerAgentUserId: agent,
    });
    const before = h.sent.length;
    await dispatchDueOwedEvents();
    expect(h.sent).toHaveLength(before);
    expect(
      (await owedRow(weak.id))!.delivered!.filter(
        (r) => r === "observation-sweep"
      )
    ).toHaveLength(1);
  });
});

describe("(b) a stronger claim, then a weaker copy", () => {
  it("is a duplicate: nothing written, nothing swept; the key is unchanged", async () => {
    const agent = randomUUID();
    const strong = await keyed(merged(901), {
      agentUserId: agent,
      occurredAt: AT,
    });
    const sentBefore = h.sent.length;
    const weak = await observe("dev.pr_merged", merged(901), {
      trust: "asserted",
      occurredAt: AT,
    });
    expect(weak).toEqual({ id: strong.id, duplicate: true });
    expect(h.sent).toHaveLength(sentBefore);
    expect(await eventsOfKey(901)).toHaveLength(1);
    expect((await keyRow(timed(901)))!.trust).toBe("keyed");
  });

  it("the same principal again, or an equal trust of another agent, is a duplicate (the second is only remembered)", async () => {
    const agent = randomUUID();
    const first = await keyed(merged(902), {
      agentUserId: agent,
      occurredAt: AT,
    });
    expect(
      await keyed(merged(902), { agentUserId: agent, occurredAt: AT })
    ).toEqual({ id: first.id, duplicate: true });
    expect(await copies(timed(902))).toEqual([]);
    const other = randomUUID();
    expect(
      await keyed(merged(902), { agentUserId: other, occurredAt: AT })
    ).toEqual({ id: first.id, duplicate: true });
    expect((await copies(timed(902))).map((c) => c.agent_user_id)).toEqual([
      other,
    ]);
    expect(await eventsOfKey(902)).toHaveLength(1);
  });
});

describe("(c) another person's copy is kept as corroboration", () => {
  it("is recorded as their own event, the key stays; their Wait, which reads only their facts, wakes", async () => {
    const calls: WaitEffectInput[] = [];
    registerWaitEffect("move_status", {
      async apply(_tx: unknown, input: WaitEffectInput) {
        calls.push(input);
        return { status: "applied" as const };
      },
    } as never);
    try {
      const subject = randomUUID();
      await q(
        `insert into focus_sessions (id, user_id, goal, status, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
         values ($1, $2, 'g', 'active', '[]'::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
        [subject, OTHER]
      );
      const created = await createWait(
        h.db as never,
        {
          userId: OTHER,
          subjectType: "focus_session",
          subjectId: subject,
          until: { moves: `pr:${REPO}#903` },
          then: { kind: "move_status", params: {} },
          origin: "fixture",
        } as never
      );
      const waitId = (created as { wait: { id: string } }).wait.id;
      const drain = async () => {
        const outcomes: unknown[] = [];
        for (let i = 0; i < 20; i++) {
          const next = h.sent.findIndex((s) => s.name === WAITS_QUEUE);
          if (next < 0) break;
          const [job] = h.sent.splice(next, 1);
          outcomes.push(await handleWaits(job!.data as WaitsJobData));
        }
        return outcomes;
      };

      // The first person's merge claims the key. The other person's Wait does
      // not act on it (the owner floor stands).
      const first = await keyed(merged(903), { occurredAt: AT });
      expect(await drain()).not.toContain("fired");
      expect(calls).toHaveLength(0);

      // The other person's copy of the same fact: before, a duplicate that
      // wrote nothing, so their Wait never woke.
      const agent = randomUUID();
      const copy = await keyed(merged(903), {
        userId: OTHER,
        agentUserId: agent,
        occurredAt: AT,
      });
      expect(copy.duplicate).toBeUndefined();
      expect(copy.id).not.toBe(first.id);
      expect((await eventsOfKey(903)).map((r) => [r.id, r.user_id])).toEqual([
        [first.id, USER],
        [copy.id, OTHER],
      ]);
      // The key is still the first claim's; the copy is kept, on its event.
      expect((await keyRow(timed(903)))!).toMatchObject({
        event_id: first.id,
        principal_user_id: USER,
      });
      expect(await copies(timed(903))).toEqual([
        {
          event_id: copy.id,
          user_id: OTHER,
          agent_user_id: agent,
          trust: "keyed",
        },
      ]);
      expect(await drain()).toContain("fired");
      expect(calls).toHaveLength(1);
      const [wait] = await q<{ state: string; settled_event_id: string }>(
        `select state, settled_event_id from waits where id = $1`,
        [waitId]
      );
      expect(wait).toEqual({ state: "fired", settled_event_id: copy.id });

      // Their redelivery is a duplicate of their copy, not a third event.
      expect(
        await keyed(merged(903), {
          userId: OTHER,
          agentUserId: agent,
          occurredAt: AT,
        })
      ).toEqual({ id: copy.id, duplicate: true });
      expect(await eventsOfKey(903)).toHaveLength(2);
    } finally {
      registerWaitEffect("move_status", null);
    }
  });
});

describe("(d) a merge is keyed on its time; a legacy row still dedupes", () => {
  it("the same merge time is one fact, another time is another", async () => {
    const a = await keyed(merged(910), { occurredAt: AT });
    expect(await keyed(merged(910), { occurredAt: AT })).toEqual({
      id: a.id,
      duplicate: true,
    });
    const later = await keyed(merged(910), {
      occurredAt: new Date(AT.getTime() + HOUR_MS),
    });
    expect(later.duplicate).toBeUndefined();
    expect(await keyRow(timed(910))).toBeDefined();
  });

  it("a merge for a PR that already has a number-only key (0372 to 0554) is a duplicate of it", async () => {
    const legacyEvent = randomUUID();
    await q(`insert into observation_keys (key, event_id) values ($1, $2)`, [
      KEY(911),
      legacyEvent,
    ]);
    const sentBefore = h.sent.length;
    const post = await keyed(merged(911), { occurredAt: AT });
    expect(post).toEqual({ id: legacyEvent, duplicate: true });
    expect(h.sent).toHaveLength(sentBefore);
    expect(await keyRow(timed(911))).toBeUndefined();
    // And a stronger copy replaces that legacy claim, the same rules.
    const sys = await observe("dev.pr_merged", merged(911), {
      trust: "system",
      occurredAt: AT,
    });
    expect(sys.supersedes).toBe(legacyEvent);
    expect((await keyRow(KEY(911)))!).toMatchObject({
      event_id: sys.id,
      trust: "system",
    });
  });

  it("a merge with no time keys as it always did", async () => {
    const a = await keyed(merged(912));
    expect(await keyRow(KEY(912))).toMatchObject({ event_id: a.id });
    expect(await keyed(merged(912))).toEqual({ id: a.id, duplicate: true });
  });
});

describe("(e) a forged merge posted ahead of the real one no longer blocks it", () => {
  it("an asserted merge of #9999 with a wrong time, then the real keyed merge with its real time: both recorded, the real one swept", async () => {
    const forged = await observe("dev.pr_merged", merged(9999), {
      trust: "asserted",
      occurredAt: new Date(AT.getTime() - 3 * HOUR_MS),
    });
    const real = await keyed(merged(9999), { occurredAt: AT });
    expect(real.duplicate).toBeUndefined();
    expect(real.id).not.toBe(forged.id);
    expect((await eventsOfKey(9999)).map((r) => r.id).sort()).toEqual(
      [forged.id, real.id].sort()
    );
    expect(sentTo("dev-loop-observation", real.id)).toHaveLength(1);
  });
});

describe("(f) the trust is the pod's stamp", () => {
  it("a producer's data.trust is overwritten; the trigger hop's data carries none", async () => {
    const asserted = await observe(
      "dev.pr_merged",
      { ...merged(920), trust: "system" },
      { occurredAt: AT }
    );
    const [row] = await q<{ data: Record<string, any> }>(
      `select data from events where id = $1`,
      [asserted.id]
    );
    expect(row!.data.trust).toBe("asserted");
    const hop = sentTo("automation-trigger-match", asserted.id);
    expect(hop).toHaveLength(1);
    expect(hop[0]!.data.data).not.toHaveProperty("trust");

    const viaKey = await keyed({ ...merged(921), trust: "system" });
    const [row2] = await q<{ data: Record<string, any> }>(
      `select data from events where id = $1`,
      [viaKey.id]
    );
    expect(row2!.data.trust).toBe("keyed");
  });

  it("the pod's own fact states `system`, and the owed row's observation context carries it", async () => {
    const sys = await observe(
      "dev.deployed",
      { repo: REPO, sha: "a".repeat(40) },
      {
        trust: "system",
      }
    );
    const [row] = await q<{ data: Record<string, any> }>(
      `select data from events where id = $1`,
      [sys.id]
    );
    expect(row!.data.trust).toBe("system");
    expect((await owedRow(sys.id))!.payload.trust).toBe("system");
  });
});
