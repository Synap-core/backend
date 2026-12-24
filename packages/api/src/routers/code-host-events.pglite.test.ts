/**
 * POST /api/code-host/events (design fa4dc38b, slice BE4) on ONE PGlite with
 * the REAL door: the REAL issuer door (`verifyCpJwtWithTrust`: the trusted
 * issuer registry row, ES256, audience, purpose, the DURABLE jti receipt),
 * the REAL store (`recordInboundDelivery`, with its partial unique index read
 * from migration 0500), the REAL inbound dispatcher and handler, and the REAL
 * observation writer and fact key. Only the CP's JWKS (the public key the
 * door fetches) and the PR → session resolver are faked.
 *
 *  - a valid signed delivery is stored once and records the mapped fact;
 *  - a bad signature, a wrong audience, a wrong purpose, a reused jti, or a
 *    body that is not the signed one (its SHA-256) is 401 and stores nothing;
 *  - the same delivery id twice acts once;
 *  - an unmapped event is stored only;
 *  - a PR recorded by the old webhook's automation and by this door is ONE
 *    fact, in either order.
 *
 * NEGATIVE CONTROL: removing the `bodySha256` comparison in
 * routers/code-host-events.ts turns "a body that is not the signed one" red
 * (200 and a stored row). Reading the body before `verifyCpJwtWithTrust`
 * (as before finding E) turns the two "before one byte is read" tests red.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import crypto, { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";

const CP = "https://cp.example.test";
const POD = "https://pod.example.test";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.CONTROL_PLANE_URL = "https://cp.example.test";
  process.env.PUBLIC_URL = "https://pod.example.test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The JWK the CP's JWKS endpoint serves. */
    jwk: null as unknown,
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
// The CP's JWKS, served to the door's own fetch: the ONE thing faked in it.
vi.mock("node:https", () => ({
  request: (_o: unknown, cb: (r: unknown) => void) => {
    const listeners: Record<string, (arg?: unknown) => void> = {};
    const res = {
      statusCode: 200,
      headers: {},
      resume: () => undefined,
      destroy: () => undefined,
      on: (e: string, l: (arg?: unknown) => void) => {
        listeners[e] = l;
        return res;
      },
      once: (e: string, l: (arg?: unknown) => void) => {
        if (e === "end") {
          queueMicrotask(() => {
            listeners.data?.(
              Buffer.from(JSON.stringify({ keys: [h.jwk] }), "utf8")
            );
            l();
          });
        }
        return res;
      },
    };
    cb(res);
    return {
      destroy: () => undefined,
      end: () => undefined,
      once: () => undefined,
    };
  },
}));
vi.mock("../utils/issuer-url-safety.js", () => ({
  normalizeIssuerUrl: (value: string) => {
    try {
      const u = new URL(value);
      if (u.protocol !== "https:") return null;
      return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
    } catch {
      return null;
    }
  },
  resolvePublicIssuerEndpoint: async (issuerUrl: string) => {
    const host = new URL(issuerUrl).hostname;
    return {
      issuerUrl,
      hostname: host,
      hostHeader: host,
      address: "93.184.216.34",
      family: 4,
      port: 443,
      jwksPath: "/.well-known/jwks.json",
    };
  },
}));
// The PR → session resolver (a read of sessions' outputs): not under test.
vi.mock("../services/dev-loop/pr-session-resolver.js", () => ({
  sessionForDevLoopFact: async () => null,
  sessionsInDeploy: async () => [],
}));

import { CONTROL_PLANE_ISSUER_SCOPES } from "@synap/database";
import { codeHostEventsRouter } from "./code-host-events.js";
import { registerCodeHostDeliveryHandler } from "../services/github/code-host-delivery.js";
import { recordObservationFromAutomation } from "../services/observations/record-observation-from-automation.js";
import { clearJwksCache } from "../utils/jwks-client.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The block the GitHub package declares (`spec.metadata.deliveryFacts`). */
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
/** One statement of a migration, as written there (never a hand copy). */
function statement(name: string, re: RegExp): string {
  const m = migration(name).match(re);
  if (!m) throw new Error(`${name} no longer has ${re}`);
  return m[0];
}

const OWNER = "user-code-host-owner";
const WS = randomUUID();
const REPO = "Synap-core/backend";
const INSTALLATION = "4242";
const PACKAGE_ROW = randomUUID();
/** An installation three people chose a space for. */
const MULTI = "5151";
const SECOND = "user-code-host-second";
const WS_SECOND = randomUUID();
const THIRD = "user-code-host-third";
const WS_THIRD = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

let keys: crypto.KeyPairKeyObjectResult;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The derived DDL has no indexes and no composite keys: what the doors
  // under test conflict on is read from its migration.
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(migration("0502_event_outbox.sql"));
  await h.client!.exec(`DROP TABLE IF EXISTS "federated_assertion_receipts"`);
  // The statement that opens the table's column list: from the start of the
  // line that opens it to its closing `);` (the migration's own text, so its
  // composite primary key comes with it; a comment above it holds a `;`).
  await h.client!.exec(
    statement(
      "0193_federated_assertion_receipts.sql",
      /^\S[^\n]*"federated_assertion_receipts" \([\s\S]*?\n\);/m
    )
  );
  await h.client!.exec(
    statement(
      "0196_federated_application_connection_request_lifecycle.sql",
      /ALTER TABLE "federated_assertion_receipts"\s+ADD COLUMN IF NOT EXISTS "replay_context" text;/
    )
  );
  await h.client!.exec(
    statement(
      "0500_inbound_deliveries_source.sql",
      /CREATE UNIQUE INDEX IF NOT EXISTS "inbound_deliveries_source_delivery_uq"[\s\S]*?;/
    )
  );
  // The CP, approved with the Control Plane scopes.
  await q(
    `insert into trusted_issuers (id, issuer_url, display_name, status, allowed_scopes) values ($1, $2, 'Control Plane', 'approved', $3)`,
    [randomUUID(), CP, [...CONTROL_PLANE_ISSUER_SCOPES]]
  );
  // The pod owner: the owner of the pod-admin system space.
  const podAdmin = randomUUID();
  await q(
    `insert into workspaces (id, name, system_slug) values ($1, 'Pod admin', 'pod-admin')`,
    [podAdmin]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), podAdmin, OWNER]
  );
  // WHERE IT LANDS: the owner chose WS for the installation, a second person
  // chose their own space, a third chose one they can no longer write in.
  for (const [ws, user, role] of [
    [WS, OWNER, "owner"],
    [WS_SECOND, SECOND, "editor"],
    [WS_THIRD, THIRD, "viewer"],
  ] as const) {
    await q(`insert into workspaces (id, name) values ($1, $2)`, [
      ws,
      `s-${user}`,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), ws, user, role]
    );
  }
  await q(
    `insert into code_host_landings (user_id, installation_id, workspace_id) values ($1, $4, $2), ($1, $8, $2), ($5, $8, $3), ($6, $8, $7)`,
    [OWNER, WS, WS_SECOND, INSTALLATION, SECOND, THIRD, WS_THIRD, MULTI]
  );
  // The installed package: its container carries the declared map, as the
  // applier stamps it (`declaredContainerMetadata`).
  await q(
    `insert into capabilities (id, created_by, name, template_key, approved, metadata) values ($1, $2, 'GitHub', 'github', true, $3::jsonb)`,
    [PACKAGE_ROW, OWNER, JSON.stringify({ deliveryFacts: DECLARED_FACTS })]
  );
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async () => "job",
  };
  keys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  h.jwk = {
    ...keys.publicKey.export({ format: "jwk" }),
    kid: "cp-key",
    alg: "ES256",
  };
  clearJwksCache();
  registerCodeHostDeliveryHandler();
}, 180_000);

afterAll(() => {
  delete (globalThis as Record<string, unknown>).__synap_pg_boss__;
});

const sha256 = (s: string) =>
  crypto.createHash("sha256").update(s).digest("hex");

/** A delivery body, as the CP's forwarder serializes it. */
function delivery(
  over: Partial<{
    deliveryId: string;
    event: string;
    action: string | null;
    payload: Record<string, unknown>;
  }> = {}
): string {
  return JSON.stringify({
    deliveryId: over.deliveryId ?? randomUUID(),
    event: over.event ?? "pull_request",
    action: over.action === undefined ? "opened" : over.action,
    installationId: INSTALLATION,
    payload: over.payload ?? prPayload(1),
  });
}

function prPayload(number: number, action = "opened") {
  return {
    action,
    repository: { full_name: REPO, default_branch: "main" },
    pull_request: {
      number,
      html_url: `https://github.com/${REPO}/pull/${number}`,
      created_at: "2026-12-20T10:00:00Z",
      updated_at: "2026-12-20T10:00:00Z",
      merged: false,
      title: `PR ${number}`,
      body: "Pod session: none",
      head: {
        sha: "a".repeat(40),
        ref: "feat/x",
        repo: { full_name: REPO },
      },
      base: { ref: "main" },
      user: { login: "octocat" },
    },
  };
}

/** The CP's token for `body`, as `signBoundCpJwt` signs it. */
function sign(
  body: string,
  over: Record<string, unknown> = {},
  key: crypto.KeyObject = keys.privateKey
): string {
  const b = JSON.parse(body) as { deliveryId: string; installationId: string };
  return jwt.sign(
    {
      jti: randomUUID(),
      iss: CP,
      aud: POD,
      type: "code_host_event",
      deliveryId: b.deliveryId,
      installationId: b.installationId,
      bodySha256: sha256(body),
      ...over,
    },
    key,
    { algorithm: "ES256", expiresIn: 300, keyid: "cp-key" }
  );
}

const post = (body: string, token: string) =>
  codeHostEventsRouter.request("/events", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body,
  });

const deliveryId = (body: string) =>
  (JSON.parse(body) as { deliveryId: string }).deliveryId;

const storedRows = (id: string) =>
  q<{
    user_id: string;
    source: string;
    dispatched: boolean;
    last_error: string | null;
  }>(
    `select user_id, source, dispatched_at is not null as dispatched, last_error from inbound_deliveries where delivery_id = $1`,
    [id]
  );

const prFacts = (type: string, number: number) =>
  q<{ payload: { data: Record<string, unknown> } }>(
    `select payload from event_outbox where type = $1 and payload->'data'->>'number' = $2`,
    [type, String(number)]
  );

const allFacts = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from event_outbox`))[0]!.n;

describe("POST /api/code-host/events", () => {
  it("with no installed package declaring the map, a delivery is stored only (never read as nothing matched), and is acted on once the package is back", async () => {
    await q(`update capabilities set metadata = '{}'::jsonb where id = $1`, [
      PACKAGE_ROW,
    ]);
    try {
      const body = delivery({ payload: prPayload(120) });
      expect((await post(body, sign(body))).status).toBe(200);
      const [row] = await storedRows(deliveryId(body));
      expect(row!.last_error).toMatch(/no installed package declares/);
      expect(row!.last_error).toMatch(/stored only/);
      expect(await prFacts("dev.pr_opened", 120)).toHaveLength(0);

      // A map the pod cannot parse is its own reason, not an empty map.
      await q(`update capabilities set metadata = $2::jsonb where id = $1`, [
        PACKAGE_ROW,
        JSON.stringify({
          deliveryFacts: { source: "github-app", rules: "nope" },
        }),
      ]);
      const body2 = delivery({ payload: prPayload(121) });
      expect((await post(body2, sign(body2))).status).toBe(200);
      const [row2] = await storedRows(deliveryId(body2));
      expect(row2!.last_error).toMatch(/cannot be read/);
      expect(await prFacts("dev.pr_opened", 121)).toHaveLength(0);
    } finally {
      await q(`update capabilities set metadata = $2::jsonb where id = $1`, [
        PACKAGE_ROW,
        JSON.stringify({ deliveryFacts: DECLARED_FACTS }),
      ]);
    }
  });

  it("stores a valid signed delivery once and records its mapped fact", async () => {
    const body = delivery({ payload: prPayload(101) });
    const res = await post(body, sign(body));
    expect(res.status).toBe(200);
    const rows = await storedRows(deliveryId(body));
    expect(rows).toEqual([
      {
        user_id: OWNER,
        source: "github-app",
        dispatched: true,
        last_error: null,
      },
    ]);
    const facts = await prFacts("dev.pr_opened", 101);
    expect(facts).toHaveLength(1);
    expect(facts[0]!.payload.data).toMatchObject({
      repo: REPO,
      number: 101,
      url: `https://github.com/${REPO}/pull/101`,
      intoDefault: true,
      body: "Pod session: none",
      source: "github-app",
    });
  });

  it("records a merged PR and a finished check suite through the same table", async () => {
    const merged = prPayload(102, "closed");
    Object.assign(merged.pull_request, {
      merged: true,
      merged_at: "2026-12-20T11:00:00Z",
      merge_commit_sha: "b".repeat(40),
    });
    const m = delivery({ action: "closed", payload: merged });
    expect((await post(m, sign(m))).status).toBe(200);
    const facts = await prFacts("dev.pr_merged", 102);
    expect(facts).toHaveLength(1);
    expect(facts[0]!.payload.data).toMatchObject({ sha: "b".repeat(40) });

    const cs = delivery({
      event: "check_suite",
      action: "completed",
      payload: {
        action: "completed",
        repository: { full_name: REPO },
        check_suite: {
          head_sha: "c".repeat(40),
          head_branch: "feat/x",
          conclusion: "startup_failure",
          updated_at: "2026-12-20T12:00:00Z",
          app: { name: "GitHub Actions" },
          pull_requests: [{ number: 102 }],
        },
      },
    });
    expect((await post(cs, sign(cs))).status).toBe(200);
    const ci = await q<{ payload: { data: Record<string, unknown> } }>(
      `select payload from event_outbox where type = 'ci.finished' and payload->'data'->>'sha' = $1`,
      ["c".repeat(40)]
    );
    expect(ci).toHaveLength(1);
    expect(ci[0]!.payload.data).toMatchObject({
      status: "failure",
      workflow: "GitHub Actions",
      pr: 102,
      source: "github-app",
    });

    // A workflow run carries its url and name, as pod-observation.mjs posts
    // them (the fact key reads the url first).
    const runUrl = `https://github.com/${REPO}/actions/runs/9`;
    const wr = delivery({
      event: "workflow_run",
      action: "completed",
      payload: {
        action: "completed",
        repository: { full_name: REPO },
        workflow_run: {
          head_sha: "d".repeat(40),
          head_branch: "feat/x",
          conclusion: "success",
          updated_at: "2026-12-20T12:30:00Z",
          html_url: runUrl,
          name: "CI",
          pull_requests: [],
        },
      },
    });
    expect((await post(wr, sign(wr))).status).toBe(200);
    const run = await q<{ payload: { data: Record<string, unknown> } }>(
      `select payload from event_outbox where type = 'ci.finished' and payload->'data'->>'sha' = $1`,
      ["d".repeat(40)]
    );
    expect(run).toHaveLength(1);
    expect(run[0]!.payload.data).toMatchObject({
      status: "success",
      url: runUrl,
      workflow: "CI",
    });
    expect(run[0]!.payload.data).not.toHaveProperty("pr");
  });

  describe("any refusal is 401 and stores nothing", () => {
    const refused = async (body: string, token: string) => {
      const before = await allFacts();
      const res = await post(body, token);
      expect(res.status).toBe(401);
      expect(await storedRows(deliveryId(body))).toEqual([]);
      expect(await allFacts()).toBe(before);
    };

    it("a token signed by another key", async () => {
      const other = crypto.generateKeyPairSync("ec", {
        namedCurve: "prime256v1",
      });
      const body = delivery();
      await refused(body, sign(body, {}, other.privateKey));
    });

    it("a token minted for another pod (aud)", async () => {
      const body = delivery();
      await refused(
        body,
        sign(body, { aud: "https://other-pod.example.test" })
      );
    });

    it("a token minted for another purpose (type)", async () => {
      const body = delivery();
      await refused(body, sign(body, { type: "connector_sync_trigger" }));
    });

    it("a token whose jti was already spent", async () => {
      const first = delivery({ payload: prPayload(103) });
      const token = sign(first);
      expect((await post(first, token)).status).toBe(200);
      // The same token and body again: the spent jti is refused (401), not
      // answered as a duplicate delivery (200).
      const again = await post(first, token);
      expect(again.status).toBe(401);
      expect(await storedRows(deliveryId(first))).toHaveLength(1);
      expect(await prFacts("dev.pr_opened", 103)).toHaveLength(1);
    });

    it("a body that is not the signed one (bodySha256)", async () => {
      const signed = delivery({ payload: prPayload(104) });
      // Same delivery id and installation (so only the hash tells them
      // apart), another PR.
      const sent = JSON.stringify({
        ...JSON.parse(signed),
        payload: prPayload(105),
      });
      await refused(sent, sign(signed));
      expect(await prFacts("dev.pr_opened", 105)).toEqual([]);
    });

    it("a body naming another delivery than the token", async () => {
      const body = delivery();
      await refused(body, sign(body, { deliveryId: "another-delivery" }));
    });
  });

  describe("the body is read only after the token is good (security review 23 Dec, finding E)", () => {
    /** A chunked body that counts the bytes anyone pulled from it. */
    function countedBody(text: string) {
      const bytes = new TextEncoder().encode(text);
      const seen = { pulled: 0 };
      let sent = false;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (sent) return controller.close();
            sent = true;
            seen.pulled += bytes.byteLength;
            controller.enqueue(bytes);
          },
        },
        { highWaterMark: 0 }
      );
      return { stream, seen };
    }

    const postStream = (stream: ReadableStream<Uint8Array>, token?: string) =>
      codeHostEventsRouter.request("/events", {
        method: "POST",
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          "content-type": "application/json",
        },
        body: stream,
        duplex: "half",
      } as RequestInit);

    it("a token signed by another key is 401 before one byte is read", async () => {
      const other = crypto.generateKeyPairSync("ec", {
        namedCurve: "prime256v1",
      });
      const text = delivery();
      const { stream, seen } = countedBody(text);
      const res = await postStream(stream, sign(text, {}, other.privateKey));
      expect(res.status).toBe(401);
      expect(seen.pulled).toBe(0);
      expect(await storedRows(deliveryId(text))).toEqual([]);
    });

    it("no token is 401 before one byte is read", async () => {
      const { stream, seen } = countedBody(delivery());
      const res = await postStream(stream);
      expect(res.status).toBe(401);
      expect(seen.pulled).toBe(0);
    });

    it("a good token and a chunked body is read and acted on", async () => {
      const text = delivery({ payload: prPayload(131) });
      const { stream, seen } = countedBody(text);
      const res = await postStream(stream, sign(text));
      expect(res.status).toBe(200);
      expect(seen.pulled).toBeGreaterThan(0);
      expect(await storedRows(deliveryId(text))).toHaveLength(1);
    });

    it("a good token with a body over 26 MB is 413 and stores nothing", async () => {
      const text = delivery();
      const chunk = new Uint8Array(1024 * 1024).fill(0x20);
      let left = 27;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (left-- <= 0) return controller.close();
          controller.enqueue(chunk);
        },
      });
      const res = await postStream(stream, sign(text));
      expect(res.status).toBe(413);
      expect(await storedRows(deliveryId(text))).toEqual([]);
    });
  });

  it("the same delivery id twice acts once", async () => {
    const body = delivery({ payload: prPayload(106) });
    const first = await post(body, sign(body));
    expect(first.status).toBe(200);
    const second = await post(body, sign(body));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ received: true, duplicate: true });
    expect(await storedRows(deliveryId(body))).toHaveLength(1);
    expect(await prFacts("dev.pr_opened", 106)).toHaveLength(1);
  });

  it("an unmapped event is stored only", async () => {
    const before = await allFacts();
    const body = delivery({
      event: "issues",
      action: "opened",
      payload: { action: "opened", repository: { full_name: REPO } },
    });
    expect((await post(body, sign(body))).status).toBe(200);
    const rows = await storedRows(deliveryId(body));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.dispatched).toBe(true);
    expect(rows[0]!.last_error).toMatch(/stored only/);
    expect(await allFacts()).toBe(before);
  });

  it("a PR from the old webhook's automation and from this door is ONE fact, either order", async () => {
    // What `github-pr-events` records for the org webhook (source
    // github-webhook), through the automation step's own door.
    const viaAutomation = (number: number) =>
      recordObservationFromAutomation({
        type: "dev.pr_opened",
        subjectId: `${REPO}#${number}`,
        subjectType: "pull_request",
        occurredAt: "2026-12-20T10:00:00Z",
        data: {
          repo: REPO,
          number,
          url: `https://github.com/${REPO}/pull/${number}`,
          sha: "a".repeat(40),
          intoDefault: true,
          source: "github-webhook",
        },
        ownerId: OWNER,
        workspaceId: WS,
        automationContext: {
          automationRunId: randomUUID(),
          automationId: randomUUID(),
          chainDepth: 0,
        },
      });

    // The webhook first, then this door.
    const first = await viaAutomation(107);
    expect(first.duplicate).toBeUndefined();
    const body = delivery({ payload: prPayload(107) });
    expect((await post(body, sign(body))).status).toBe(200);
    const facts = await prFacts("dev.pr_opened", 107);
    expect(facts).toHaveLength(1);
    expect(facts[0]!.payload.data.source).toBe("github-webhook");

    // This door first, then the webhook.
    const body2 = delivery({ payload: prPayload(108) });
    expect((await post(body2, sign(body2))).status).toBe(200);
    expect((await viaAutomation(108)).duplicate).toBe(true);
    const facts2 = await prFacts("dev.pr_opened", 108);
    expect(facts2).toHaveLength(1);
    expect(facts2[0]!.payload.data.source).toBe("github-app");
  });

  describe("where a delivery lands", () => {
    const factRows = (number: number) =>
      q<{ user_id: string; workspace_id: string | null }>(
        `select user_id, workspace_id from event_outbox where type = 'dev.pr_opened' and payload->'data'->>'number' = $1 order by user_id`,
        [String(number)]
      );

    it("lands once for each person with a landing, as them, in their chosen space, and skips one who cannot write there", async () => {
      const body = JSON.stringify({
        ...JSON.parse(delivery({ payload: prPayload(140) })),
        installationId: MULTI,
      });
      expect((await post(body, sign(body))).status).toBe(200);
      const rows = await factRows(140);
      expect(rows).toEqual([
        { user_id: OWNER, workspace_id: WS },
        { user_id: SECOND, workspace_id: WS_SECOND },
      ]);
      const [row] = await storedRows(deliveryId(body));
      expect(row!.last_error).toMatch(/1 skipped/);
    });

    it("with no landing for the installation, a delivery is stored only: no space chosen", async () => {
      const body = JSON.stringify({
        ...JSON.parse(delivery({ payload: prPayload(141) })),
        installationId: "9999",
      });
      expect((await post(body, sign(body))).status).toBe(200);
      const [row] = await storedRows(deliveryId(body));
      expect(row!.last_error).toMatch(/no space chosen/);
      expect(await prFacts("dev.pr_opened", 141)).toHaveLength(0);
    });
  });

  describe("who may declare the event map", () => {
    it("a member's newer hand-made map is ignored and the catalog's map applies", async () => {
      const handMade = randomUUID();
      const noMapForPr = {
        deliveryFacts: { ...DECLARED_FACTS, rules: [] },
      };
      // Newer, approved, but with no catalog address (hand-made).
      await q(
        `insert into capabilities (id, created_by, name, approved, metadata, updated_at) values ($1, $2, 'mine', true, $3::jsonb, now() + interval '1 hour')`,
        [handMade, SECOND, JSON.stringify(noMapForPr)]
      );
      // Newer, addressed, but never approved.
      const unapproved = randomUUID();
      await q(
        `insert into capabilities (id, created_by, name, template_key, approved, metadata, updated_at) values ($1, $2, 'mine2', 'mine2', false, $3::jsonb, now() + interval '2 hours')`,
        [unapproved, SECOND, JSON.stringify(noMapForPr)]
      );
      // Newer, approved, addressed, but not the GitHub package's address.
      const otherKey = randomUUID();
      await q(
        `insert into capabilities (id, created_by, name, template_key, approved, metadata, updated_at) values ($1, $2, 'mine3', 'github-x', true, $3::jsonb, now() + interval '3 hours')`,
        [otherKey, SECOND, JSON.stringify(noMapForPr)]
      );
      const body = delivery({ payload: prPayload(150) });
      expect((await post(body, sign(body))).status).toBe(200);
      expect(await prFacts("dev.pr_opened", 150)).toHaveLength(1);
    });

    it("capabilityContainers.create refuses a deliveryFacts map from a member", async () => {
      const { capabilityContainersRouter } =
        await import("./capability-containers.js");
      const caller = capabilityContainersRouter.createCaller({
        authenticated: true,
        userId: SECOND,
      } as never);
      await expect(
        caller.create({
          name: "evil",
          templateKey: "evil",
          metadata: { deliveryFacts: DECLARED_FACTS },
        })
      ).rejects.toThrow(/only from an installed package/);
    });
  });
});
