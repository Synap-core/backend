/**
 * WAIT BEFORE ASKING about an unverified fact (`wait-before-asking.ts`), on one
 * PGlite with the REAL observation door, rules engine, effect, Waits door and
 * Waits worker: what the person is asked, and when.
 *
 * What is blocked is a Wait on the fact (origin `fixture`), so each case also
 * says whether the blocked thing moved. Stubbed: the proposal INSERT's side
 * doors (it writes the row only) and the notice, which is counted.
 *
 * Without the change every "nothing is asked" below is red: the request was
 * filed, and the person told, in the fact's own job.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import { MINUTE_MS } from "@synap-core/types/time";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The proposals a person was told of. */
    told: [] as string[],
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
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { proposals } = await import("@synap/database/schema");
  return {
    ...actual,
    createPendingProposal: async (
      input: Record<string, any>,
      tx: { insert: (t: unknown) => any }
    ) => {
      const [row] = await tx
        .insert(proposals)
        .values({
          id: randomUUID(),
          workspaceId: input.workspaceId,
          targetType: input.targetType,
          targetId: input.targetId,
          proposalType: input.proposalType,
          data: input.data,
          status: "pending",
          createdBy: input.createdBy,
          subjectUserId: input.userId,
        })
        .returning();
      return row;
    },
    notifyProposalCreated: async (p: { id: string }) => {
      h.told.push(p.id);
    },
  };
});

import { createWait, runWithGrant } from "@synap/database";
import { devboxJobWorkflow } from "@synap-core/types";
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
  type WaitsJobData,
} from "@synap/jobs/workers/waits.js";
import {
  followOutsideFactReactionEffect,
  recordObservation,
  registerObservationReactors,
} from "../record-observation.js";
import { askAboutFactWaitEffect } from "../../dev-loop/ask-after-wait.js";
import { VERIFIED_COPY_WAIT_MS } from "../wait-before-asking.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-wait-before-asking";
const REPO = "Synap-core/backend";
const AT = new Date("2026-12-01T10:00:00.000Z");

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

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
  registerReactionsReactor();
  registerWaitsReactor();
  registerReactionEffect(followOutsideFactReactionEffect);
  registerWaitEffect("ask_about_fact", askAboutFactWaitEffect);
  registerWaitEffect("move_status", {
    apply: async () => ({ status: "applied" as const }),
  });
}, 180_000);

beforeEach(async () => {
  await q(`delete from waits`);
  await q(`delete from proposals`);
  h.sent.length = 0;
  h.told.length = 0;
});

const merged = (number: number) => ({
  repo: REPO,
  number,
  url: `https://github.com/${REPO}/pull/${number}`,
  base: "main",
  intoDefault: true,
});

type Over = Partial<Parameters<typeof recordObservation>[0]>;
const unverified = (data: Record<string, unknown>, over: Over = {}) =>
  recordObservation({
    type: "dev.pr_merged",
    subjectRef: `${REPO}#${String(data.number ?? "x")}`,
    subjectType: "observation",
    data,
    userId: USER,
    trust: "asserted",
    occurredAt: AT,
    ...over,
  });
const GRANT = {
  scopes: [{ permissions: ["event.create"] }],
  clientId: "app-1",
};
const verified = (data: Record<string, unknown>, over: Over = {}) =>
  runWithGrant(GRANT as never, () =>
    unverified(data, { agentUserId: randomUUID(), trust: undefined, ...over })
  );

/** Something of the person's that waits on the fact: its Wait's id. */
async function blockedOn(moves: string): Promise<string> {
  const made = await createWait(h.db as never, {
    userId: USER,
    subjectType: "focus_session",
    subjectId: randomUUID(),
    until: { moves },
    then: { kind: "move_status", params: {} },
    origin: "fixture",
  });
  if (made.status !== "created") throw new Error(made.status);
  return made.wait.id;
}
const stateOf = async (id: string) =>
  (await q<{ state: string }>(`select state from waits where id = $1`, [id]))[0]
    ?.state;

/** Runs the queued jobs of one queue (the rules, or the Waits a fact wakes). */
async function run(queue: string, now?: Date) {
  for (let i = 0; i < 30; i++) {
    const next = h.sent.findIndex(
      (s) => s.name === queue && !s.options?.startAfter
    );
    if (next < 0) return;
    const [job] = h.sent.splice(next, 1);
    if (queue === REACTIONS_QUEUE) await handleReactions(job!.data);
    else await handleWaits(job!.data as WaitsJobData, now);
  }
}
/** The sweeper's tick `minutes` from now, then the jobs it sent. */
async function tickAfter(minutes: number) {
  const now = new Date(Date.now() + minutes * MINUTE_MS);
  await handleWaits({}, now);
  await run(WAITS_QUEUE, now);
}

const asked = () =>
  q<{ id: string; status: string; summary: string }>(
    `select id, status, data->>'summary' as summary from proposals where target_type = 'observation'`
  );
const askWaits = () =>
  q<{ id: string; state: string; outcome_code: string | null }>(
    `select id, state, outcome_code from waits where origin = 'unverified_fact' order by created_at`
  );

const BEFORE_DUE = VERIFIED_COPY_WAIT_MS / MINUTE_MS - 1;
const AFTER_DUE = VERIFIED_COPY_WAIT_MS / MINUTE_MS + 1;

describe("no verified copy comes", () => {
  it("asks nothing before the time is up, then files one request and tells the person once", async () => {
    const blocked = await blockedOn(`pr:${REPO}#1`);
    await unverified(merged(1));
    await run(REACTIONS_QUEUE);
    await run(WAITS_QUEUE);
    expect(await askWaits()).toMatchObject([{ state: "waiting" }]);
    await tickAfter(BEFORE_DUE);
    expect(await asked()).toEqual([]);
    expect(h.told).toEqual([]);

    await tickAfter(AFTER_DUE);
    const [request, ...more] = await asked();
    expect(more).toEqual([]);
    expect(request).toMatchObject({
      status: "pending",
      summary: `An unverified source says ${REPO}#1 merged: accept it?`,
    });
    expect(h.told).toEqual([request!.id]);
    expect(await askWaits()).toMatchObject([{ state: "fired" }]);
    // The rule stays: the unverified fact moved nothing.
    expect(await stateOf(blocked)).toBe("waiting");

    await tickAfter(AFTER_DUE + 10);
    expect(await asked()).toHaveLength(1);
  });

  it("a fact nothing waits on opens no Wait", async () => {
    await unverified(merged(2));
    await run(REACTIONS_QUEUE);
    expect(await askWaits()).toEqual([]);
  });
});

describe("a verified copy comes", () => {
  it("during the wait: the Wait is cancelled, nothing is asked, and what waited moves at once", async () => {
    const blocked = await blockedOn(`pr:${REPO}#10`);
    await unverified(merged(10));
    await run(REACTIONS_QUEUE);
    await verified(merged(10));
    expect(await askWaits()).toMatchObject([
      { state: "cancelled", outcome_code: "verified_copy" },
    ]);
    await run(WAITS_QUEUE);
    expect(await stateOf(blocked)).toBe("fired");
    await tickAfter(AFTER_DUE);
    expect(await asked()).toEqual([]);
    expect(h.told).toEqual([]);
  });

  it("before the unverified fact's own job runs: no Wait is opened", async () => {
    await blockedOn(`pr:${REPO}#11`);
    await unverified(merged(11));
    const [job] = h.sent.filter((s) => s.name === REACTIONS_QUEUE);
    await verified(merged(11));
    await handleReactions(job!.data);
    expect(await askWaits()).toEqual([]);
    expect(await asked()).toEqual([]);
  });

  it("but its cancel was lost: the due check reads the copy and asks nothing", async () => {
    await blockedOn(`pr:${REPO}#12`);
    await unverified(merged(12));
    await run(REACTIONS_QUEUE);
    await verified(merged(12));
    await q(
      `update waits set state = 'waiting', settled_at = null, outcome_code = null where origin = 'unverified_fact'`
    );
    const now = new Date(Date.now() + AFTER_DUE * MINUTE_MS);
    const [wait] = await askWaits();
    await handleWaits({ waitId: wait!.id, eventId: null, why: "due" }, now);
    expect(await askWaits()).toMatchObject([
      { state: "superseded", outcome_code: "verified_copy" },
    ]);
    expect(await asked()).toEqual([]);
  });
});

describe("two forged times for one pull request", () => {
  const forged = async (number: number) => {
    await blockedOn(`pr:${REPO}#${number}`);
    for (const minutes of [1, 2]) {
      await unverified(merged(number), {
        occurredAt: new Date(AT.getTime() + minutes * MINUTE_MS),
      });
    }
    await run(REACTIONS_QUEUE);
    expect(await askWaits()).toHaveLength(1);
  };

  it("share one Wait and one request", async () => {
    await forged(20);
    await tickAfter(AFTER_DUE);
    expect(await asked()).toHaveLength(1);
  });

  it("are both settled by the real merge, whatever its time", async () => {
    await forged(21);
    await verified(merged(21));
    expect(await askWaits()).toMatchObject([{ state: "cancelled" }]);
    await tickAfter(AFTER_DUE);
    expect(await asked()).toEqual([]);
  });
});

describe("the pod restarts during the wait", () => {
  it("every queued job is lost: the sweeper still asks once, when it is due", async () => {
    await blockedOn(`pr:${REPO}#30`);
    await unverified(merged(30));
    await run(REACTIONS_QUEUE);
    h.sent.length = 0;
    await tickAfter(BEFORE_DUE);
    expect(await asked()).toEqual([]);
    h.sent.length = 0;
    await tickAfter(AFTER_DUE);
    expect(await asked()).toHaveLength(1);
  });
});

describe("a fact with no key", () => {
  // A run that names no commit has no fact key: no copy can be matched to it.
  const job = {
    repo: REPO,
    workflow: devboxJobWorkflow("nightly"),
    status: "success",
  };
  const over = { type: "ci.finished", occurredAt: undefined };

  it("two posts share one Wait on what they would settle, then one request", async () => {
    await blockedOn("job:nightly");
    await unverified(job, over);
    await unverified(job, over);
    await run(REACTIONS_QUEUE);
    expect(await askWaits()).toHaveLength(1);
    expect(await asked()).toEqual([]);
    await tickAfter(AFTER_DUE);
    expect(await asked()).toHaveLength(1);
  });

  it("a verified post settles what waited, so nothing is left to ask", async () => {
    const blocked = await blockedOn("job:nightly");
    await unverified(job, over);
    await run(REACTIONS_QUEUE);
    await verified(job, over);
    await run(WAITS_QUEUE);
    expect(await stateOf(blocked)).toBe("fired");
    await tickAfter(AFTER_DUE);
    expect(await askWaits()).toMatchObject([
      { state: "superseded", outcome_code: "nothing_waits" },
    ]);
    expect(await asked()).toEqual([]);
  });
});
