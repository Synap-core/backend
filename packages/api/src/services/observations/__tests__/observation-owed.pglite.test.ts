/**
 * THE OBSERVATION DOOR OWES ITS FACT (plan c9b5b7ac D5a), on one PGlite with
 * the REAL door (`recordObservation`), the REAL `oweEvent` / `dispatchOwed` /
 * sweeper, the REAL event outbox (migration 0502), the REAL
 * `EventRepository.append`, and the REAL reactors that hear an observation
 * (the trigger hop, the rules', the holds', the Waits'), registered as
 * every process role registers them:
 *
 *  (a) the fact is owed IN the door's transaction, with its fact key's claim
 *      and settle: an owe that fails after its row is written rolls back the
 *      row AND the claim (the retry records it, not a duplicate). Negative control: owe on the pool outside the
 *      transaction, and the row stays. A crash between the commit and the
 *      dispatch leaves it owed; the sweep delivers its ONE `events` row with
 *      the type, subject, data, occurrence time, space and correlation id;
 *  (b) each follow-up the door used to send by hand runs ONCE, from its
 *      reactor, after the delivery, and nothing of the generic fan-out hears
 *      it (no search, no webhook, no generic trigger hop: it would name the
 *      person as producer). A second sweep sends nothing more;
 *  (c) the automation trigger keeps its budget: 120 a minute per producer and
 *      namespace; the next fact is recorded and fires nothing, while the same
 *      producer's other namespace still fires;
 *  (d) a Wait on `pr:` wakes end to end: the observation's delivery, the
 *      Waits reactor, the Waits jobs, and the Wait fires naming the recorded
 *      fact;
 *  (e) a fact the pod could never write is refused at the door, before
 *      anything is claimed or owed (review finding 1): a ref the event schema
 *      refuses as a subject id is hashed, and the row is delivered; a row the
 *      schema refuses anyway throws, owes nothing and holds no key;
 *  (g) the rule that follows an outside fact: its job, delivered twice, moves
 *      the work once; on a fact with only a shared secret behind it the same
 *      rule asks ONE question and never acts, whatever its effect could do;
 *  (f) a row delivered late is still news for a change-feed cursor (review
 *      finding 2): the delivery stamps `ingestedAt`, which the feed reads.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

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
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  handleReactions,
  registerReactionsReactor,
  REACTIONS_QUEUE,
} from "@synap/jobs/workers/reactions.js";
import {
  WAITS_QUEUE,
  handleWaits,
  registerWaitEffect,
  registerWaitsReactor,
  type WaitEffectInput,
  type WaitsJobData,
} from "@synap/jobs/workers/waits.js";
import {
  deriveSubjectUuid,
  recordObservation,
  registerObservationReactors,
} from "../record-observation.js";
import { readSessionOutcomeFacts } from "../../focus-sessions/session-changes.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-observations-owed";
const WS = randomUUID();
const REPO = "Synap-core/backend";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** The reactors the generic fan-out runs: none may hear an observation. */
const GENERIC = [
  "search-index",
  "webhook-delivery",
  "automation-trigger-match",
];
/** The reactors that opt in to observations. */
const HEARS = ["observation-trigger", "reactions", "hold-resume", "waits"];

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (name: string, data: unknown, options: unknown) => {
      h.sent.push({ name, data, options });
      return "job";
    },
  };
  registerObservationReactors();
  registerHoldResumeReactor();
  registerReactionsReactor();
  registerWaitsReactor();
}, 180_000);

beforeEach(() => {
  h.crash = false;
  h.failAfterOwe = false;
  h.sent.length = 0;
});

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

async function eventRow(id: string) {
  const rows = await q<Record<string, any>>(
    `select type, subject_type, subject_id, data, timestamp, workspace_id, correlation_id, agent_user_id, user_id
       from events where id = $1`,
    [id]
  );
  return rows;
}

/** The sends to one queue (of one fact, when its id is named). */
const sentTo = (name: string, eventId?: string) =>
  h.sent.filter(
    (s) =>
      s.name === name && (eventId === undefined || s.data?.eventId === eventId)
  );

describe("(a) the fact is owed in the door's transaction", () => {
  it("an owe that fails after its row rolls back the row and the key's claim: the retry records it", async () => {
    h.failAfterOwe = true;
    await expect(observe("dev.pr_merged", merged(50))).rejects.toThrow(
      /owe failed/
    );
    h.failAfterOwe = false;
    expect(
      await q(
        `select id from event_outbox where type = 'dev.pr_merged' and payload->'data'->>'number' = '50'`
      )
    ).toEqual([]);
    expect(h.sent).toEqual([]);

    const retry = await observe("dev.pr_merged", merged(50));
    expect(retry.duplicate).toBeUndefined();
    expect((await owedRow(retry.id))?.emitted).toBe(true);
  });

  it("a crash after the commit leaves it owed; the sweep appends its ONE events row, as the door built it", async () => {
    const occurredAt = new Date(Date.now() - 60 * 60_000);
    const correlationId = randomUUID();
    const agent = randomUUID();
    h.crash = true;
    const { id } = await observe("dev.pr_merged", merged(51), {
      occurredAt,
      correlationId,
      agentUserId: agent,
    });
    h.crash = false;

    const owed = await owedRow(id);
    expect(owed).toMatchObject({ type: "dev.pr_merged", emitted: false });
    expect(owed!.payload).toMatchObject({
      delivery: "full",
      columns: { correlationId },
      waitRef: "pr:synap-core/backend#51",
    });
    expect(await eventRow(id)).toEqual([]);
    expect(h.sent).toEqual([]);

    await dispatchDueOwedEvents();
    await dispatchDueOwedEvents(); // nothing left to deliver

    const [row] = await eventRow(id);
    expect(row).toMatchObject({
      type: "dev.pr_merged",
      subject_type: "observation",
      workspace_id: WS,
      correlation_id: correlationId,
      agent_user_id: agent,
      user_id: USER,
    });
    expect(new Date(row!.timestamp).toISOString()).toBe(
      occurredAt.toISOString()
    );
    expect(row!.data).toMatchObject({
      ...merged(51),
      subjectRef: `${REPO}#51`,
      workspaceId: WS,
      ingestedAt: expect.any(String),
    });
    expect(await eventRow(id)).toHaveLength(1);
    expect(sentTo("automation-trigger-match", id)).toHaveLength(1);
  });
});

describe("(b) each follow-up runs once, from its reactor, after the delivery", () => {
  it("a merge: the trigger, the rule's job (with the key's grant), the holds and the Waits, once; nothing generic", async () => {
    const agent = randomUUID();
    const grant = {
      scopes: [{ permissions: ["event.create"] }],
      clientId: "app-1",
    };
    const { id } = await runWithGrant(grant as never, () =>
      observe("dev.pr_merged", merged(52), { agentUserId: agent })
    );

    const hop = sentTo("automation-trigger-match", id);
    expect(hop).toHaveLength(1);
    expect(hop[0]!.data).toMatchObject({
      eventType: "dev.pr_merged",
      userId: USER,
      workspaceId: WS,
      eventId: id,
      producerAgentUserId: agent,
    });
    expect(hop[0]!.data.data.ingestedAt).toBeUndefined();
    expect(hop[0]!.data.data.eventId).toBeUndefined();

    // The rule's job re-reads the fact from its outbox row, grant included.
    expect(sentTo(REACTIONS_QUEUE).map((s) => s.data)).toEqual([
      { eventId: id },
    ]);
    expect((await owedRow(id))!.payload).toMatchObject({
      agentUserId: agent,
      grant,
      podActs: true,
    });

    expect(sentTo("hold-resume").map((s) => s.data)).toEqual([
      { devFact: "pr:synap-core/backend#52" },
    ]);
    expect(sentTo(WAITS_QUEUE).map((s) => s.data)).toEqual([
      {
        fanout: { refs: ["pr:synap-core/backend#52"] },
        eventId: id,
        cause: null,
      },
    ]);
    // Only the opted-in reactors heard it: no generic queue was sent to.
    expect(
      h.sent.filter((s) =>
        ["search-index", "webhook-delivery", "entity-embedding"].includes(
          s.name
        )
      )
    ).toEqual([]);
    expect(
      h.sent.filter((s) =>
        String(s.data?.eventType ?? "").endsWith(".completed")
      )
    ).toEqual([]);

    const row = await owedRow(id);
    expect(row!.emitted).toBe(true);
    expect([...row!.delivered!].sort()).toEqual([...HEARS].sort());
    for (const g of GENERIC) expect(row!.delivered).not.toContain(g);

    const before = h.sent.length;
    await dispatchDueOwedEvents();
    expect(h.sent).toHaveLength(before);
  });

  it("a fact the pod does not act on and no Wait keys on (dev.commit): the trigger only", async () => {
    const { id } = await observe("dev.commit", { repo: REPO, sha: "abc1234" });
    expect(sentTo("automation-trigger-match", id)).toHaveLength(1);
    expect(h.sent.map((s) => s.name)).toEqual(["automation-trigger-match"]);
    expect((await owedRow(id))!.delivered).toEqual(["observation-trigger"]);
  });
});

describe("(c) the automation trigger keeps its budget", () => {
  it("120 a minute per producer and namespace: the next fact is recorded and fires nothing; the other namespace still fires", async () => {
    const agent = randomUUID();
    const ids: string[] = [];
    for (let i = 0; i < 121; i++) {
      const { id } = await observe(
        "dev.commit",
        { repo: REPO, sha: `sha-${i}` },
        { agentUserId: agent }
      );
      ids.push(id);
    }
    const fired = new Set(
      h.sent
        .filter((s) => s.name === "automation-trigger-match")
        .map((s) => s.data.eventId as string)
    );
    expect(fired.size).toBe(120);
    const last = ids[120]!;
    expect(fired.has(last)).toBe(false);
    // Recorded all the same: delivered, its events row written.
    expect((await owedRow(last))!.emitted).toBe(true);
    expect(await eventRow(last)).toHaveLength(1);

    const { id: ci } = await observe(
      "ci.run",
      { repo: REPO, sha: "sha-ci" },
      { agentUserId: agent }
    );
    expect(sentTo("automation-trigger-match", ci)).toHaveLength(1);
  }, 120_000);
});

describe("(d) a Wait on a pull request wakes from the observation", () => {
  it("the merge's delivery → the Waits reactor → the Waits jobs: the Wait fires, naming the recorded fact", async () => {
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
        [subject, USER]
      );
      const created = await createWait(
        h.db as never,
        {
          userId: USER,
          subjectType: "focus_session",
          subjectId: subject,
          until: { moves: `pr:${REPO}#53` },
          then: { kind: "move_status", params: {} },
          origin: "fixture",
        } as never
      );
      expect(created.status).toBe("created");
      const waitId = (created as { wait: { id: string } }).wait.id;

      // A keyed fact (an acting agent): the Wait acts on it. A fact with
      // neither a grant nor an agent is `asserted` and a Wait never fires on
      // it (the sibling test below).
      const { id } = await observe("dev.pr_merged", merged(53), {
        agentUserId: randomUUID(),
      });

      const outcomes: unknown[] = [];
      for (let i = 0; i < 20; i++) {
        const next = h.sent.findIndex((s) => s.name === WAITS_QUEUE);
        if (next < 0) break;
        const [job] = h.sent.splice(next, 1);
        outcomes.push(await handleWaits(job!.data as WaitsJobData));
      }
      expect(outcomes).toContain("fired");
      expect(calls).toHaveLength(1);
      const [wait] = await q<{ state: string; settled_event_id: string }>(
        `select state, settled_event_id from waits where id = $1`,
        [waitId]
      );
      expect(wait).toEqual({ state: "fired", settled_event_id: id });
    } finally {
      registerWaitEffect("move_status", null);
    }
  });
});

describe("(d2) a Wait on a pull request does not wake from an asserted fact", () => {
  it("a merge with neither a grant nor an agent is recorded and delivered, and the Wait keeps waiting", async () => {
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
        [subject, USER]
      );
      const created = await createWait(
        h.db as never,
        {
          userId: USER,
          subjectType: "focus_session",
          subjectId: subject,
          until: { moves: `pr:${REPO}#54` },
          then: { kind: "move_status", params: {} },
          origin: "fixture",
        } as never
      );
      const waitId = (created as { wait: { id: string } }).wait.id;

      const { id } = await observe("dev.pr_merged", merged(54));
      expect(await owedRow(id)).toMatchObject({ emitted: true });

      const outcomes: unknown[] = [];
      for (let i = 0; i < 20; i++) {
        const next = h.sent.findIndex((s) => s.name === WAITS_QUEUE);
        if (next < 0) break;
        const [job] = h.sent.splice(next, 1);
        outcomes.push(await handleWaits(job!.data as WaitsJobData));
      }
      expect(outcomes).not.toContain("fired");
      expect(calls).toHaveLength(0);
      const [wait] = await q<{ state: string }>(
        `select state from waits where id = $1`,
        [waitId]
      );
      expect(wait!.state).toBe("waiting");
    } finally {
      registerWaitEffect("move_status", null);
    }
  });
});

describe("(e) a fact the pod could never write is refused at the door", () => {
  it("a uuid-shaped ref the event schema refuses as a subject id is hashed, and its row is delivered", async () => {
    // Version digit 1 at the wrong place for RFC 9562, variant digit 1: a
    // Postgres uuid, not a schema uuid.
    const ref = "12345678-1234-1234-1234-123456789012";
    const { id } = await recordObservation({
      type: "dev.commit",
      subjectRef: ref,
      subjectType: "observation",
      data: { repo: REPO, sha: "e-hash" },
      userId: USER,
    });
    expect((await owedRow(id))!.emitted).toBe(true);
    const [row] = await eventRow(id);
    expect(row).toMatchObject({ subject_id: deriveSubjectUuid(ref) });
    expect(row!.data.subjectRef).toBe(ref);
  });

  it("a row the schema refuses anyway (a slot subject) throws: nothing owed, the key not held", async () => {
    const slot = {
      type: "dev.pr_merged",
      // A slot's events are keyed `<session uuid>/<slot key>`: neither this
      // ref nor its hash is one.
      subjectRef: `${REPO}#70`,
      subjectType: "slot",
      data: merged(70),
      userId: USER,
    };
    await expect(recordObservation(slot)).rejects.toThrow(
      /the pod cannot record it: subjectId/
    );
    expect(
      await q(
        `select id from event_outbox where type = 'dev.pr_merged' and payload->'data'->>'number' = '70'`
      )
    ).toEqual([]);
    expect(h.sent).toEqual([]);
    // The fact key was never claimed: the same fact, writable, records.
    const ok = await observe("dev.pr_merged", merged(70));
    expect(ok.duplicate).toBeUndefined();
    expect((await owedRow(ok.id))!.emitted).toBe(true);
  });
});

describe("(f) a late delivery is still news for a change-feed cursor", () => {
  it("a merge the sweep delivers after a poll's cursor appears on the next poll", async () => {
    const session = randomUUID();
    const read = (floor: string) =>
      readSessionOutcomeFacts({
        sessions: [
          {
            id: session,
            expectedOutputs: [],
            createdAt: new Date(Date.now() - 60 * 60_000),
          },
        ],
        userId: USER,
        kinds: new Set(["pr_merged"]),
        floor,
        limit: 10,
      });
    h.crash = true;
    const { id } = await observe("dev.pr_merged", {
      ...merged(71),
      sessionId: session,
    });
    h.crash = false;
    // The inline delivery was lost; the sweep runs minutes later.
    await q(
      `update event_outbox set created_at = now() - interval '5 minutes' where id = $1`,
      [id]
    );
    const cursor = new Date().toISOString();
    expect((await read(cursor)).events).toEqual([]);
    await new Promise((r) => setTimeout(r, 5));

    await dispatchDueOwedEvents();
    const [row] = await eventRow(id);
    // The row keeps its owe time; when the pod heard of it is its delivery.
    expect(new Date(row!.timestamp).getTime()).toBeLessThan(
      new Date(cursor).getTime()
    );
    expect(Date.parse(row!.data.ingestedAt)).toBeGreaterThan(
      Date.parse(cursor)
    );
    const next = await read(cursor);
    expect(next.events.map((e) => e.event.id)).toEqual([`event:${id}`]);
  });
});

describe("(g) the rule that follows an outside fact acts only on a trusted one", () => {
  it("one job per fact; an unverified fact, or a trust the pod does not know, reaches the effect's question and never its act", async () => {
    // An effect that would act on anything: only the engine holds it back.
    const did: string[] = [];
    registerReactionEffect({
      key: "follow_outside_fact",
      plan: async () => [],
      planFact: async (fact) => [
        {
          kind: "act",
          target: { subjectType: "observation", subjectId: fact.subjectId },
          to: "follow_outside_fact",
          toCategory: "active",
          expectedFrom: null,
          ownerUserId: fact.userId,
          detail: {},
          say: { name: "it", applied: "Did it." },
        },
      ],
      apply: async (_write, ctx) => {
        did.push(`acted:${ctx.transition.transitionId}`);
        return { status: "applied", transitionIds: [] };
      },
      propose: async (_write, ctx) => {
        did.push(`asked:${ctx.transition.transitionId}`);
        return { status: "proposed", proposalId: randomUUID() };
      },
    });
    const run = async (id: string) => {
      const jobs = sentTo(REACTIONS_QUEUE, id);
      expect(jobs).toHaveLength(1);
      return handleReactions(jobs[0]!.data);
    };

    const keyed = await observe("dev.pr_merged", merged(80), {
      agentUserId: randomUUID(),
    });
    expect(await run(keyed.id)).toMatchObject({ applied: 1, proposed: 0 });

    // Nothing but a shared secret behind it. Its data says otherwise: the
    // pod's own stamp on the row is what counts.
    const forged = await observe("dev.pr_merged", {
      ...merged(81),
      trust: "system",
    });
    expect(await run(forged.id)).toMatchObject({ applied: 0, proposed: 1 });

    const unknown = await observe("dev.pr_merged", merged(82), {
      trust: "somebody-else" as never,
    });
    expect(await run(unknown.id)).toMatchObject({ applied: 0, proposed: 1 });

    // Owed by the previous release: no stamp, the same act.
    const older = await observe("dev.pr_closed", merged(83), {
      agentUserId: randomUUID(),
    });
    await q(
      `update event_outbox set payload = payload - 'podActs' where id = $1`,
      [older.id]
    );
    expect(await run(older.id)).toMatchObject({ applied: 1, proposed: 0 });

    expect(did).toEqual([
      `acted:${keyed.id}`,
      `asked:${forged.id}`,
      `asked:${unknown.id}`,
      `acted:${older.id}`,
    ]);
  });
});
