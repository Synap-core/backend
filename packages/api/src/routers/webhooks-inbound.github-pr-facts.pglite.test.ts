/**
 * A GitHub `pull_request` delivery on the inbound door is also the dev-loop
 * fact the GitHub Action posts for it, on one PGlite with the REAL door
 * (`POST /api/webhooks/inbound/:id`), the REAL delivery store, the REAL
 * `recordObservation` (fact key, owe, delivery) and the REAL events row:
 *
 *  (a) one signed GitHub pull_request delivery gives exactly one dev.pr_*
 *      fact, attributed `source: github-webhook`, in the source's space;
 *  (b) a replayed delivery (same delivery id) gives no second fact;
 *  (c) a check_suite / workflow_run / push delivery gives none (`ci.*` stays
 *      with the Action), though it is stored and answered 200 as before;
 *  (d) the org hook and the repo hook of the same PR event (two delivery
 *      ids) are ONE fact;
 *  (e) PARITY: the Action's observation of the same payload (the real
 *      `observationFromEvent`, recorded through the door's own writer) and
 *      the webhook's are ONE fact, in either order: the second is a duplicate;
 *  (f) a fact the pod cannot record never costs the delivery its 200;
 *  (g) a delivery that is not GitHub's (no GitHub agent) records no fact.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { createHmac, randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    dispatched: [] as string[],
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
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
/** The automation fan-out of the raw delivery is not under test. */
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchInboundDelivery: async (id: string) => {
    h.dispatched.push(id);
    return true;
  },
}));
// The PR -> session resolver (a read of sessions' outputs): not under test.
vi.mock("../services/dev-loop/pr-session-resolver.js", () => ({
  sessionForDevLoopFact: async () => null,
  sessionsInDeploy: async () => [],
}));

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { Hono } from "hono";
import { webhooksInboundRouter } from "./webhooks-inbound.js";
import { recordObservation } from "../services/observations/record-observation.js";
import { githubPrPayload } from "../services/observations/github-pr-fixtures.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
// The Action's own map: the producer this one must agree with.
import { observationFromEvent } from "../../../../scripts/pod-observation.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-github-pr-facts";
const WS = randomUUID();
const SECRET = "whsec-github-pr-facts";
const ORG_HOOK = randomUUID();
const REPO_HOOK = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const app = new Hono().route("/api/webhooks", webhooksInboundRouter);

async function deliver(
  sourceId: string,
  event: string,
  payload: unknown,
  over: { deliveryId?: string; userAgent?: string } = {}
): Promise<number> {
  const body = JSON.stringify(payload);
  const res = await app.request(`/api/webhooks/inbound/${sourceId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": over.userAgent ?? "GitHub-Hookshot/abc123",
      "x-github-event": event,
      "x-github-delivery": over.deliveryId ?? randomUUID(),
      "x-hub-signature-256": `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`,
    },
    body,
  });
  return res.status;
}

/** The dev.* facts recorded (the time bound keeps the read off old rows). */
const facts = () =>
  q<{ id: string; type: string; data: Record<string, any>; ts: string }>(
    `select id, type, data, timestamp as ts from events
      where type like 'dev.%' and timestamp >= '2026-01-01' and timestamp < '2027-12-31'
      order by timestamp, id`
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  // The delivery store dedupes on this index (ON CONFLICT needs it).
  await h.client!.exec(
    `create unique index if not exists inbound_deliveries_delivery_uq on inbound_deliveries (subscription_id, delivery_id) where delivery_id is not null`
  );
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async () => "job",
  };
  for (const [id, name] of [
    [ORG_HOOK, "GitHub org hook"],
    [REPO_HOOK, "GitHub repo hook"],
  ]) {
    await q(
      `insert into webhook_subscriptions (id, user_id, workspace_id, direction, name, url, event_types, secret, active)
       values ($1, $2, $3, 'inbound', $4, null, '{}', $5, true)`,
      [id, USER, WS, name, SECRET]
    );
  }
}, 180_000);

beforeEach(async () => {
  await q(`delete from inbound_deliveries`);
  await q(`delete from events`);
  await q(`delete from event_outbox`);
  await q(`delete from observation_keys`).catch(() => undefined);
  h.dispatched.length = 0;
});

describe("a GitHub pull_request delivery is one dev.pr_* fact", () => {
  it("(a) one delivery, one fact, heard through the webhook, in the source's space", async () => {
    expect(await deliver(ORG_HOOK, "pull_request", githubPrPayload())).toBe(
      200
    );
    const rows = await facts();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.type).toBe("dev.pr_opened");
    expect(rows[0]!.data).toMatchObject({
      repo: "Synap-core/backend",
      number: 77,
      source: "github-webhook",
      workspaceId: WS,
    });
    // The raw delivery is stored and dispatched as before.
    expect(h.dispatched).toHaveLength(1);
  });

  it("(b) a replayed delivery gives no second fact", async () => {
    const deliveryId = randomUUID();
    await deliver(ORG_HOOK, "pull_request", githubPrPayload(), { deliveryId });
    expect(
      await deliver(ORG_HOOK, "pull_request", githubPrPayload(), {
        deliveryId,
      })
    ).toBe(200);
    expect(await facts()).toHaveLength(1);
    expect(h.dispatched).toHaveLength(1);
  });

  it("(c) check_suite, workflow_run and push deliveries give none, and are still answered 200", async () => {
    for (const event of ["check_suite", "workflow_run", "push", "status"]) {
      expect(await deliver(ORG_HOOK, event, githubPrPayload())).toBe(200);
    }
    expect(await facts()).toEqual([]);
    expect(h.dispatched).toHaveLength(4);
  });

  it("(d) the org hook and the repo hook of the same PR event are ONE fact", async () => {
    await deliver(ORG_HOOK, "pull_request", githubPrPayload());
    await deliver(REPO_HOOK, "pull_request", githubPrPayload());
    expect(await facts()).toHaveLength(1);
    // Each hook's raw delivery is its own row.
    expect(h.dispatched).toHaveLength(2);
  });

  it("(d2) a later close and a merge of the same PR are their own facts", async () => {
    await deliver(ORG_HOOK, "pull_request", githubPrPayload());
    await deliver(
      ORG_HOOK,
      "pull_request",
      githubPrPayload({ action: "closed", merged: true })
    );
    expect((await facts()).map((r) => r.type).sort()).toEqual([
      "dev.pr_merged",
      "dev.pr_opened",
    ]);
  });

  it("(e) the Action's observation of the same payload is the same fact, in either order", async () => {
    for (const payload of [
      githubPrPayload(),
      githubPrPayload({ action: "reopened" }),
      githubPrPayload({ action: "closed", merged: true }),
      githubPrPayload({ action: "closed", merged: false }),
      githubPrPayload({ action: "enqueued" }),
    ]) {
      for (const first of ["webhook", "action"] as const) {
        await q(`delete from events`);
        await q(`delete from event_outbox`);
        await q(`delete from observation_keys`);
        const viaAction = async () => {
          const obs = observationFromEvent("pull_request", payload)!;
          return recordObservation({
            type: obs.type,
            subjectRef: obs.subjectId,
            subjectType: obs.subjectType,
            data: obs.data,
            userId: USER,
            workspaceId: WS,
            ...(obs.occurredAt ? { occurredAt: new Date(obs.occurredAt) } : {}),
          });
        };
        const viaWebhook = () => deliver(ORG_HOOK, "pull_request", payload);
        let second: { duplicate?: true } | number;
        if (first === "webhook") {
          await viaWebhook();
          second = await viaAction();
          expect((second as { duplicate?: true }).duplicate).toBe(true);
        } else {
          await viaAction();
          second = await viaWebhook();
          expect(second).toBe(200);
        }
        expect(
          await facts(),
          `${payload.action}/${payload.pull_request.merged} ${first} first`
        ).toHaveLength(1);
      }
    }
  });

  it("(f) a fact the pod cannot record never costs the delivery its 200", async () => {
    // A title the contract refuses nothing of, but a PR number it does: 0.
    const payload = githubPrPayload({ number: 0 });
    expect(await deliver(ORG_HOOK, "pull_request", payload)).toBe(200);
    expect(await facts()).toEqual([]);
    expect(h.dispatched).toHaveLength(1);
  });

  it("(g) a delivery that does not come from GitHub records no fact", async () => {
    expect(
      await deliver(ORG_HOOK, "pull_request", githubPrPayload(), {
        userAgent: "curl/8.0",
      })
    ).toBe(200);
    expect(await facts()).toEqual([]);
    expect(h.dispatched).toHaveLength(1);
  });
});
