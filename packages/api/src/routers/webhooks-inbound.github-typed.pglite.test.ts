/**
 * A GitHub webhook posted STRAIGHT to the pod (Sources v3 lane B) on ONE
 * PGlite with the REAL inbound door (`POST /api/webhooks/inbound/:id`: HMAC,
 * store-once by `X-GitHub-Delivery`), the REAL dispatcher, the REAL map reader
 * and evaluator, and the REAL observation writer and fact key. Only the PR →
 * session resolver and the queue are faked.
 *
 *  - a hook marked GitHub's, validly signed, with a pull_request opened body
 *    records `dev.pr_opened` in the source's space as the source's owner, and
 *    the row says what it became (type, subject, link);
 *  - a redelivery of the same delivery id records nothing twice, and the same
 *    PR through a second hook (a new delivery id) is the SAME fact, never a
 *    supersede;
 *  - a hook NOT marked records no fact, and the row says nothing typed it;
 *  - an event the map does not cover is kept as "not used yet", no fact;
 *  - a missing map is a FAILED read (owed, retried), never "nothing matched",
 *    and is typed once the package is back;
 *  - a bad signature records nothing and stores nothing;
 *  - "adopt as GitHub" on an existing hook makes its next delivery typed.
 *
 * NEGATIVE CONTROLS (each turns its test red):
 *  - github-webhook-delivery.ts: `typeGithubWebhookDelivery` returns null
 *    (typed facts, adopt);
 *  - apply-delivery-facts.ts `recordMappedFact`: `trust: "system"` (the same
 *    PR through two hooks becomes two events);
 *  - github-webhook-delivery.ts: the `service !== "github"` check removed
 *    (the unmarked hook records a fact);
 *  - `unmapped` returned as a failure (the not-used-yet test);
 *  - `missing`/`unreadable` returned as `not_used` (the failed-read test);
 *  - `retry: true` of a missing map set to false (the retry test);
 *  - webhooks-inbound.ts: the signature check dropped (the bad-signature test);
 *  - setInboundWebhookSourceService: a no-op (the adopt test).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
// The PR → session resolver (a read of sessions' outputs): not under test.
vi.mock("../services/dev-loop/pr-session-resolver.js", () => ({
  sessionForDevLoopFact: async () => null,
  sessionsInDeploy: async () => [],
}));
// The inbound router's other doors reach heavy graphs this door never touches.
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => "job" }),
}));
vi.mock("../connectors/index.js", () => ({
  getMessagingConnector: async () => null,
}));
vi.mock("../services/messaging-account-service.js", () => ({
  MessagingAccountService: {},
}));
vi.mock("../services/connectors/inbound-recorder.js", () => ({
  recordInboundMessage: async () => undefined,
  advanceDeliveryStatus: async () => undefined,
}));
vi.mock("../services/mailgun/hold-mailgun-attachments.js", () => ({
  holdMailgunAttachments: async () => ({ held: 0, failed: 0 }),
}));
vi.mock("../services/connectors/linkedin-reach-sync.js", () => ({
  recordAcceptedRelation: async () => undefined,
}));
vi.mock("../services/intake/record-structure-intake.js", () => ({
  stageCaptureSources: async () => undefined,
}));
vi.mock("../services/capture-agent/submit-capture-graph.js", () => ({
  submitCaptureGraph: async () => undefined,
}));
vi.mock("../services/capture-agent/ensure-capture-agent.js", () => ({
  getCaptureAgentUserId: async () => null,
}));

import { dispatchInboundDelivery } from "@synap/events";
import { registerCodeHostDeliveryHandler } from "../services/github/code-host-delivery.js";
import { setInboundWebhookSourceService } from "../services/webhooks/inbound-source.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const { webhooksInboundRouter } = await import("./webhooks-inbound.js");

const HERE = dirname(fileURLToPath(import.meta.url));
const DECLARED_FACTS = JSON.parse(
  readFileSync(
    resolve(
      HERE,
      "../services/delivery-facts/__fixtures__/delivery-facts.json"
    ),
    "utf8"
  )
);
const migration = (name: string) =>
  readFileSync(resolve(HERE, `../../../database/migrations/${name}`), "utf8");
function statement(name: string, re: RegExp): string {
  const m = migration(name).match(re);
  if (!m) throw new Error(`${name} no longer has ${re}`);
  return m[0];
}

const OWNER = "user-gh-direct-owner";
const WS = randomUUID();
const REPO = "Synap-core/backend";
const SECRET = "whsec-github-direct";
const PACKAGE_ROW = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(migration("0502_event_outbox.sql"));
  // What the door conflicts on is read from its migration (derived DDL has no
  // indexes): a sender's redelivery id is unique per source.
  await h.client!.exec(
    statement(
      "0372_inbound_deliveries_and_observation_keys.sql",
      /CREATE UNIQUE INDEX IF NOT EXISTS "inbound_deliveries_delivery_uq"[\s\S]*?;/
    )
  );
  await q(`insert into workspaces (id, name) values ($1, 'Builder')`, [WS]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), WS, OWNER]
  );
  // The installed GitHub package: its container carries the declared map.
  await q(
    `insert into capabilities (id, created_by, name, template_key, approved, metadata) values ($1, $2, 'GitHub', 'github', true, $3::jsonb)`,
    [PACKAGE_ROW, OWNER, JSON.stringify({ deliveryFacts: DECLARED_FACTS })]
  );
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async () => "job",
  };
  registerCodeHostDeliveryHandler();
}, 180_000);

afterAll(() => {
  delete (globalThis as Record<string, unknown>).__synap_pg_boss__;
});

/** An inbound source of OWNER in WS (a plain `secret`, as before 0562). */
async function hook(service: "github" | null): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into webhook_subscriptions (id, user_id, workspace_id, name, direction, url, event_types, secret, service, active)
     values ($1, $2, $3, $4, 'inbound', null, '{}', $5, $6, true)`,
    [id, OWNER, WS, `hook-${id.slice(0, 6)}`, SECRET, service]
  );
  return id;
}

const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function prPayload(number: number, action = "opened") {
  return {
    action,
    repository: { full_name: REPO, default_branch: "main" },
    pull_request: {
      number,
      html_url: `https://github.com/${REPO}/pull/${number}`,
      created_at: "2026-12-24T10:00:00Z",
      updated_at: "2026-12-24T10:00:00Z",
      merged: false,
      title: `PR ${number}`,
      body: "Pod session: none",
      head: { sha: "a".repeat(40), ref: "feat/x", repo: { full_name: REPO } },
      base: { ref: "main" },
      user: { login: "octocat" },
    },
  };
}

/** One signed GitHub delivery to a hook, headers as GitHub sends them. */
function post(
  hookId: string,
  payload: unknown,
  over: { event?: string; delivery?: string; secret?: string } = {}
) {
  const body = JSON.stringify(payload);
  return webhooksInboundRouter.request(`/inbound/${hookId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": sign(body, over.secret),
      "x-github-event": over.event ?? "pull_request",
      "x-github-delivery": over.delivery ?? randomUUID(),
    },
    body,
  });
}

interface Arrival {
  kind: string;
  type?: string;
  subjectRef?: string;
  link?: string | null;
  reason?: string;
  retry?: boolean;
  duplicate?: boolean;
}
const rowsOf = (hookId: string) =>
  q<{
    delivery_id: string;
    arrival: Arrival | null;
    dispatched: boolean;
    last_error: string | null;
    attempts: number;
  }>(
    `select delivery_id, arrival, dispatched_at is not null as dispatched, last_error, attempts from inbound_deliveries where subscription_id = $1 order by received_at`,
    [hookId]
  );
const facts = (type: string, number: number) =>
  q<{ user_id: string; workspace_id: string }>(
    `select user_id, workspace_id from event_outbox where type = $1 and payload->'data'->>'number' = $2`,
    [type, String(number)]
  );
const allFacts = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from event_outbox`))[0]!.n;

describe("a GitHub webhook posted straight to the pod", () => {
  it("a marked hook records the typed fact in its space as its owner, and the row says what it became", async () => {
    const id = await hook("github");
    const delivery = randomUUID();
    const res = await post(id, prPayload(201), { delivery });
    expect(res.status).toBe(200);
    const mine = await facts("dev.pr_opened", 201);
    expect(mine).toEqual([{ user_id: OWNER, workspace_id: WS }]);
    const [row] = await rowsOf(id);
    expect(row!.delivery_id).toBe(delivery);
    expect(row!.arrival).toEqual({
      kind: "fact",
      type: "dev.pr_opened",
      subjectType: "pull_request",
      subjectRef: `${REPO}#201`,
      link: `https://github.com/${REPO}/pull/201`,
    });
  });

  it("a redelivery records nothing twice; the same PR through a second hook is the same fact, never a supersede", async () => {
    const id = await hook("github");
    const delivery = randomUUID();
    expect((await post(id, prPayload(202), { delivery })).status).toBe(200);
    const again = await post(id, prPayload(202), { delivery });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ deduped: true });
    expect(await rowsOf(id)).toHaveLength(1);
    expect(await facts("dev.pr_opened", 202)).toHaveLength(1);

    // GitHub gives a hook of another scope (repo and org) its own delivery id.
    const second = await hook("github");
    expect((await post(second, prPayload(202))).status).toBe(200);
    expect(await facts("dev.pr_opened", 202)).toHaveLength(1);
    const [row] = await rowsOf(second);
    expect(row!.arrival).toMatchObject({
      kind: "fact",
      type: "dev.pr_opened",
      duplicate: true,
    });
  });

  it("a hook that is not marked records no fact, and nothing types its delivery", async () => {
    const id = await hook(null);
    expect((await post(id, prPayload(203))).status).toBe(200);
    expect(await facts("dev.pr_opened", 203)).toHaveLength(0);
    const [row] = await rowsOf(id);
    expect(row!.arrival).toBeNull();
    expect(row!.dispatched).toBe(true);
  });

  it("an event the map does not cover is kept and marked not used yet, with no fact", async () => {
    const id = await hook("github");
    const before = await allFacts();
    const res = await post(
      id,
      { action: "created", repository: { full_name: REPO } },
      { event: "issues" }
    );
    expect(res.status).toBe(200);
    expect(await allFacts()).toBe(before);
    const [row] = await rowsOf(id);
    expect(row!.arrival).toMatchObject({ kind: "not_used" });
    expect(row!.arrival!.reason).toMatch(/issues created.*not used yet/);
    expect(row!.dispatched).toBe(true);
  });

  it("a missing map is a failed read, stored and owed (never nothing matched), and is typed once the package is back", async () => {
    const id = await hook("github");
    await q(`update capabilities set metadata = '{}'::jsonb where id = $1`, [
      PACKAGE_ROW,
    ]);
    let rowId: string;
    try {
      const before = await allFacts();
      expect((await post(id, prPayload(204))).status).toBe(200);
      expect(await allFacts()).toBe(before);
      const [row] = await rowsOf(id);
      expect(row!.arrival).toMatchObject({ kind: "failed", retry: true });
      expect(row!.arrival!.reason).toMatch(/no installed package declares/);
      // Owed, not settled: the sweeper will try again.
      expect(row!.dispatched).toBe(false);
      expect(row!.last_error).toMatch(/no installed package declares/);
      rowId = (
        await q<{ id: string }>(
          `select id from inbound_deliveries where subscription_id = $1`,
          [id]
        )
      )[0]!.id;
    } finally {
      await q(`update capabilities set metadata = $2::jsonb where id = $1`, [
        PACKAGE_ROW,
        JSON.stringify({ deliveryFacts: DECLARED_FACTS }),
      ]);
    }
    // The backoff has to lapse before the sweeper claims it again.
    await q(
      `update inbound_deliveries set claimed_until = null where id = $1`,
      [rowId]
    );
    expect(await dispatchInboundDelivery(rowId)).toBe(true);
    const [after] = await rowsOf(id);
    expect(after!.arrival).toMatchObject({
      kind: "fact",
      type: "dev.pr_opened",
    });
    expect(after!.dispatched).toBe(true);
    expect(await facts("dev.pr_opened", 204)).toHaveLength(1);
  });

  it("a bad signature records nothing and stores nothing", async () => {
    const id = await hook("github");
    const before = await allFacts();
    const res = await post(id, prPayload(205), { secret: "not-the-secret" });
    expect(res.status).toBe(401);
    expect(await rowsOf(id)).toHaveLength(0);
    expect(await allFacts()).toBe(before);
    expect(await facts("dev.pr_opened", 205)).toHaveLength(0);
  });

  it("adopting an existing hook as GitHub's makes its next delivery typed (and only in its own space)", async () => {
    const id = await hook(null);
    expect((await post(id, prPayload(206))).status).toBe(200);
    expect(await facts("dev.pr_opened", 206)).toHaveLength(0);

    await expect(
      setInboundWebhookSourceService({
        id,
        workspaceId: randomUUID(),
        service: "github",
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const adopted = await setInboundWebhookSourceService({
      id,
      workspaceId: WS,
      service: "github",
    });
    expect(adopted.service).toBe("github");

    expect((await post(id, prPayload(207))).status).toBe(200);
    expect(await facts("dev.pr_opened", 207)).toHaveLength(1);
    // The delivery before the adoption stays as it was: never re-typed.
    expect(await facts("dev.pr_opened", 206)).toHaveLength(0);
  });
});
