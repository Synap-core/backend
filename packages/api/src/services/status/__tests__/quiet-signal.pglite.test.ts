/**
 * A record gone QUIET, end to end on PGlite: the declared lifecycle read by
 * the real resolver, the real watcher, the real interaction door
 * (`noteInteraction`), the real outbox and the real trigger matcher.
 *
 * Negative controls: key the episode on the step and "a move is not an
 * exchange" goes red; drop the terminal floor and "a finished record" does;
 * drop the claim (`claimStatusSignals`) and "two passes at once" does; drop
 * `isOldSilence` and "300 old silences" does.
 *
 * What this CANNOT see: two real Postgres connections (PGlite serialises
 * transactions), and the read's cost on a pod with many records.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
vi.mock("../../../notifications/expo-push.js", () => ({
  sendExpoPush: async () => ({ sent: 0, revoked: 0, failed: 0 }),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../status-realtime.js", () => ({
  pushStatusSignal: async () => undefined,
}));

import { db, noteInteraction } from "@synap/database";
import { handleAutomationTriggerMatch } from "@synap/jobs/workers/automation-trigger-matcher.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { runStatusWatcher } from "../watcher.js";

const OWNER = randomUUID();
const ACCOUNT = randomUUID();
const CLIENT = randomUUID();
const LEDGER = randomUUID();
const DAY = 86_400_000;
const NOW = Date.now();
/** `n` days from the test's now. */
const day = (n: number) => new Date(NOW + n * DAY);

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const options = (quietAfterDays?: number) => {
  const rule = quietAfterDays ? { quietAfterDays } : {};
  return JSON.stringify({
    enumOptions: [
      { key: "active", category: "active", ...rule },
      { key: "renewing", category: "active", ...rule },
      { key: "ended", category: "done" },
    ],
  });
};

async function record(o: {
  profile?: string;
  spokenDaysAgo?: number;
  createdDaysAgo?: number;
  status?: string | null;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, status, properties, version, created_at, updated_at, last_interaction_at)
     values ($1, $2, null, $3, 'account', 'Acme', $4, '{}'::jsonb, 1, $5, now(), $6)`,
    [
      id,
      OWNER,
      o.profile ?? ACCOUNT,
      o.status === undefined ? "active" : o.status,
      day(-(o.createdDaysAgo ?? 100)).toISOString(),
      o.spokenDaysAgo === undefined
        ? null
        : day(-o.spokenDaysAgo).toISOString(),
    ]
  );
  return id;
}
const move = (id: string, status: string) =>
  q(`update entities set status = $2 where id = $1`, [id, status]);
const speak = (id: string, at: Date) =>
  noteInteraction(db as never, { entityIds: [id], at, now: at });

interface Fact {
  id: string;
  user_id: string;
  workspace_id: string | null;
  payload: { data: Record<string, unknown> };
}
const facts = () =>
  q<Fact>(
    `select id, user_id, workspace_id, payload from event_outbox where type = 'entity.signal.completed' order by created_at`
  );
const start = (fact: Fact) =>
  handleAutomationTriggerMatch({
    data: {
      eventType: "entity.signal.completed",
      subjectId: fact.payload.data.subjectId,
      userId: fact.user_id,
      workspaceId: fact.workspace_id,
      data: fact.payload.data,
      eventId: fact.id,
      durable: true,
    },
  } as never);
const starts = async () =>
  (await q("select automation_id from automation_runs")).length;
/** An automation that starts when an account goes quiet. */
const listen = () =>
  q(
    `insert into automations (id, name, workspace_id, created_by, status, trigger_type, trigger_config, flow_definition)
     values ($1, 'call them', null, $2, 'active', 'event', $3::jsonb, '{"nodes":[],"edges":[]}'::jsonb)`,
    [
      randomUUID(),
      OWNER,
      JSON.stringify({
        eventPattern: "entity.signal.completed",
        filters: { signal: "quiet", profileSlug: "account" },
      }),
    ]
  );

beforeAll(async () => {
  await h.client!.exec(`SET TIME ZONE 'UTC'`);
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1, 'a@example.test', 'human')`,
    [OWNER]
  );
  for (const [profile, slug, kind, days] of [
    [ACCOUNT, "account", "kind", 30],
    [CLIENT, "client", "role", 30],
    [LEDGER, "ledger", "kind", undefined],
  ] as const) {
    const def = randomUUID();
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope) values ($1, $2, $2, $3, 'system', 'pod')`,
      [profile, slug, kind]
    );
    await q(
      `insert into property_defs (id, slug, value_type, constraints) values ($1, 'status', 'string', $2::jsonb)`,
      [def, options(days)]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle) values ($1, $2, false, 0, true)`,
      [profile, def]
    );
  }
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from status_signal_raised; delete from event_outbox; delete from entity_facets; delete from entities; delete from notifications; delete from automations; delete from automation_runs;"
  );
});

describe("a record goes quiet", () => {
  it("starts an automation once per silence; an exchange opens the next", async () => {
    await listen();
    const id = await record({ spokenDaysAgo: 29 });
    await runStatusWatcher(day(0));
    expect(await facts()).toEqual([]);

    await runStatusWatcher(day(1.5));
    const [first, ...none] = await facts();
    expect(none).toEqual([]);
    expect(first!.payload.data).toMatchObject({
      signal: "quiet",
      subjectId: id,
      profileSlug: "account",
      since: day(-29).toISOString(),
      afterDays: 30,
      forDays: 30,
      measuredOn: "lastInteractionAt",
      headline: "No contact recorded with Acme for 30 days",
    });
    await start(first!);
    expect(await starts()).toBe(1);

    // An edit and a status move are not an exchange: the same silence.
    await q(`update entities set updated_at = now() where id = $1`, [id]);
    await move(id, "renewing");
    await runStatusWatcher(day(3));
    expect(await facts()).toHaveLength(1);

    await speak(id, day(3));
    await runStatusWatcher(day(4));
    expect(await facts()).toHaveLength(1);
    await runStatusWatcher(day(33.5));
    const second = (await facts()).filter((f) => f.id !== first!.id);
    expect(second).toHaveLength(1);
    await start(second[0]!);
    expect(await starts()).toBe(2);

    // A finished record is never quiet, however long the silence.
    await speak(id, day(35));
    await move(id, "ended");
    await runStatusWatcher(day(200));
    expect(await facts()).toHaveLength(2);
  });

  it("300 old silences start nothing; one crossing its limit next day starts one", async () => {
    await listen();
    const old: string[] = [];
    for (let i = 0; i < 300; i++) old.push(await record({ spokenDaysAgo: 40 }));
    const crossing = await record({ spokenDaysAgo: 29 });

    expect(await runStatusWatcher(day(0))).toMatchObject({
      raised: 0,
      oldSilences: 300,
    });
    expect(await facts()).toEqual([]);
    expect(await q("select id from notifications")).toEqual([]);

    expect(await runStatusWatcher(day(1.5))).toMatchObject({
      raised: 1,
      oldSilences: 0,
    });
    const [fact] = await facts();
    expect(fact!.payload.data.subjectId).toBe(crossing);
    await start(fact!);
    expect(await starts()).toBe(1);

    // Spoken to, then silent again: a new silence, told like any other.
    await speak(old[0]!, day(2));
    await runStatusWatcher(day(32.5));
    const later = (await facts()).filter((f) => f.id !== fact!.id);
    expect(later.map((f) => f.payload.data.subjectId)).toEqual([old[0]]);
  });

  it("two passes at once raise it once", async () => {
    await record({ spokenDaysAgo: 30.5 });
    await Promise.all([runStatusWatcher(day(0)), runStatusWatcher(day(0))]);
    expect(await facts()).toHaveLength(1);
  });

  it("with no exchange on record, counts from its creation and says so", async () => {
    await record({ createdDaysAgo: 30.5 });
    await runStatusWatcher(day(0));
    const [fact] = await facts();
    expect(fact!.payload.data).toMatchObject({
      measuredOn: "createdAt",
      forDays: 30,
    });
    expect(String(fact!.payload.data.detail)).toMatch(/^No meeting/);
  });

  it("a role counts from when it was taken; a kind that declares nothing raises nothing", async () => {
    await record({ profile: LEDGER, spokenDaysAgo: 400 });
    const person = await record({ profile: LEDGER, status: null });
    const facet = randomUUID();
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, status, properties, created_at, updated_at)
       values ($1, $2, $3, $4, 'active', '{}'::jsonb, $5, now())`,
      [facet, person, CLIENT, OWNER, day(-10).toISOString()]
    );
    await runStatusWatcher(day(0));
    expect(await facts()).toEqual([]);
    await runStatusWatcher(day(20.5));
    await runStatusWatcher(day(22));
    const all = await facts();
    expect(all).toHaveLength(1);
    expect(all[0]!.payload.data).toMatchObject({
      signal: "quiet",
      subjectId: person,
      facetId: facet,
      role: "client",
    });
  });
});
