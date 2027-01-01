/**
 * Reads of one AI turn that arrive together share ONE rights check
 * (`turn-rights.ts`), through the REAL Hub auth door: real pod-signed
 * delegations, the real guest, pod-access and ceiling reads run as SQL on
 * PGlite. Stubbed: the api-key store, the AI-service origin list, the route.
 *
 * Every query is counted where it leaves for the database, and can be held
 * there. A check asks its queries in order, so while they are held the number
 * started IS the number of checks running.
 */
import crypto, { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Hono } from "hono";

type Query = (sql: string, params?: unknown[], o?: unknown) => Promise<unknown>;
const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[], o?: unknown) => Promise<unknown>;
  },
  /** The rate limiter's answer, and every time it was asked. */
  rateLimit: vi.fn((_bucket: string, _action: string) => true),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("@synap/intelligence-client", () => ({
  isIntelligenceServiceOrigin: async (origin: string) => origin === IS_ORIGIN,
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: vi.fn(async () => ({ status: "not_found" })),
    recordKeyUse: vi.fn(),
    checkRateLimit: h.rateLimit,
  },
}));

import {
  _resetPodIdentityForTest,
  getRequestGrant,
  mintIsDelegationToken,
  type KeyGrant,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { hubRouteClass } from "../../../access/grant-door-fence.js";
import { hubAuthMiddleware } from "./auth.js";

const IS_ORIGIN = "https://intelligence.synap.test";
/** One check: person, audience, four access reads, agent, its grants. */
const QUERIES_PER_CHECK = 8;

const ALICE = randomUUID();
const ALICE_AI = randomUUID();
const ALICE_PERSONA = randomUUID(); // another agent of hers, not her Synap AI
const BOB = randomUUID();
const BOB_AI = randomUUID();
const OUTSIDER = randomUUID(); // a user nothing lets into the pod
const GUEST = randomUUID(); // a guest of one project, nothing else
const OUTSIDE = randomUUID(); // an outside user of Alice's integration, no seat
const LINKED = randomUUID(); // linked their own account to it, no seat

/** The database itself: neither counted nor held. */
let q: Query;
let started = 0;
let failure: Error | null = null;
let holding: RegExp | null = null;
/** The queries held now, oldest first: call one to let it through. */
const held: Array<() => void> = [];

/** Hold every query from here on (or those that match), until `release()`. */
function hold(matching = /./): void {
  started = 0;
  holding = matching;
}
function release(): void {
  holding = null;
  for (const letThrough of held.splice(0)) letThrough();
}
/** Let every request run as far as it can without the database. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
}

const savedEnv = {
  file: process.env.SYNAP_POD_IDENTITY_KEY_FILE,
  url: process.env.PUBLIC_URL,
};

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "turn-rights-"));
  const keyFile = path.join(dir, "pod.pem");
  const { privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  writeFileSync(
    keyFile,
    privateKey.export({ format: "pem", type: "pkcs8" }) as string,
    { mode: 0o600 }
  );
  process.env.SYNAP_POD_IDENTITY_KEY_FILE = keyFile;
  process.env.PUBLIC_URL = "https://pod.turn-rights.synap.test";
  _resetPodIdentityForTest();

  const client = h.client!;
  q = client.query.bind(client);
  await client.exec(pgliteAllTablesDdl());

  const space = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [space, ALICE]
  );
  for (const [person, ai, permissions] of [
    [ALICE, ALICE_AI, "{entity.read}"],
    [BOB, BOB_AI, "{entity.read,document.read}"],
  ] as const) {
    await q(
      `insert into users (id, email, user_type) values ($1,$1 || '@x.test','human')`,
      [person]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), space, person]
    );
    await q(
      `insert into users (id, email, user_type, created_by_user_id, is_personal_agent)
       values ($1,$1 || '@agent.test','agent',$2,true)`,
      [ai, person]
    );
    const key = randomUUID();
    await q(
      `insert into api_keys (id, user_id, key_type, is_active, instance_id) values ($1,$2,'service',true,'synap-ai')`,
      [key, ai]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, created_by)
       values ($1,$2,$3,$4,$5::text[],$4)`,
      [randomUUID(), key, ai, person, permissions]
    );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id, is_personal_agent)
     values ($1,$1 || '@agent.test','agent',$2,false)`,
    [ALICE_PERSONA, ALICE]
  );
  await q(
    `insert into users (id, email, user_type)
     values ($1,$1 || '@x.test','human'), ($2,$2 || '@x.test','human')`,
    [OUTSIDER, GUEST]
  );
  const project = randomUUID();
  await q(
    `insert into projects (id, name, workspace_id, status) values ($1,'Shared',$2,'active')`,
    [project, space]
  );
  await q(
    `insert into project_members (project_id, user_id, role) values ($1,$2,'guest')`,
    [project, GUEST]
  );

  const integration = randomUUID();
  await q(
    `insert into api_keys (id, user_id, key_type, is_active) values ($1,$2,'user_pat',true)`,
    [integration, ALICE]
  );
  for (const [person, metadata] of [
    [OUTSIDE, "{}"],
    [LINKED, '{"linkMode":"existing"}'],
  ]) {
    await q(
      `insert into users (id, email, user_type) values ($1,$1 || '@x.test','human')`,
      [person]
    );
    await q(
      `insert into api_key_external_users (id, parent_api_key_id, external_user_id, synap_user_id, metadata)
       values ($1,$2,$3,$3,$4)`,
      [randomUUID(), integration, person, metadata]
    );
  }

  // From here on, what the door asks is counted, and held when a test says so.
  client.query = async (...args) => {
    started++;
    if (holding?.test(args[0]))
      await new Promise<void>((letThrough) => held.push(letThrough));
    if (failure) throw failure;
    return q(...args);
  };
}, 120_000);

afterEach(() => {
  release();
  failure = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => {
  if (savedEnv.file === undefined)
    delete process.env.SYNAP_POD_IDENTITY_KEY_FILE;
  else process.env.SYNAP_POD_IDENTITY_KEY_FILE = savedEnv.file;
  if (savedEnv.url === undefined) delete process.env.PUBLIC_URL;
  else process.env.PUBLIC_URL = savedEnv.url;
  _resetPodIdentityForTest();
});

/** The signed ticket of a question Alice asked her Synap AI. */
const ticket = (over: Record<string, unknown> = {}): string =>
  mintIsDelegationToken({
    isUrl: IS_ORIGIN,
    operatorUserId: ALICE,
    agentUserId: ALICE_AI,
    channelId: "channel-1",
    ceilingRequired: true,
    ...over,
  });

/** The grant each request's route ran under, in the order they reached it. */
const grantsSeen: Array<KeyGrant | undefined> = [];
const app = new Hono();
app.use("/api/hub/*", hubAuthMiddleware as never);
app.all("/api/hub/*", (c) => {
  const grant = getRequestGrant();
  grantsSeen.push(grant);
  const permissions = grant?.scopes.flatMap((s) => s.permissions);
  // A route that spoils what it was given: nobody else may notice.
  if (c.req.header("x-spoil") && grant)
    (grant.scopes as unknown as unknown[]).length = 0;
  return c.json({ userId: c.get("userId" as never), permissions });
});

async function call(
  token: string,
  rel = "/entities",
  init: {
    method?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  } = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await app.request(`/api/hub${rel}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...init.headers },
  });
  const body = await res.text();
  return {
    status: res.status,
    body: body.startsWith("{") ? JSON.parse(body) : { text: body },
  };
}

describe("reads of one turn that arrive together share one rights check", () => {
  it("eight reads at once cost one check; one after the other, eight", async () => {
    const token = ticket();
    hold();
    const together = Array.from({ length: 8 }, () => call(token));
    await settle();
    expect(started).toBe(1);
    release();
    for (const r of await Promise.all(together)) {
      expect(r).toEqual({
        status: 200,
        body: { userId: ALICE, permissions: ["entity.read"] },
      });
    }
    expect(started).toBe(QUERIES_PER_CHECK);

    // What eight reads cost when nothing is shared.
    started = 0;
    for (let i = 0; i < 8; i++) await call(token);
    expect(started).toBe(8 * QUERIES_PER_CHECK);
  });
});

describe("rule 1: only the same signed ticket shares", () => {
  const grantOf = (permission: string) => ({
    scopes: [
      {
        permissions: [permission],
        workspaceIds: null,
        projectIds: null,
        entityIds: null,
      },
    ],
    clientId: null,
  });
  const jtiOf = (token: string): string =>
    JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()).jti;

  it.each([
    ["two people", {}, { operatorUserId: BOB, agentUserId: BOB_AI }],
    [
      "two agents",
      { ceilingRequired: false },
      { ceilingRequired: false, agentUserId: ALICE_PERSONA },
    ],
    [
      "two outside AIs' grants",
      { callerGrant: grantOf("entity.read") },
      { callerGrant: grantOf("document.read") },
    ],
    [
      "two apps' grants",
      { appGrant: grantOf("entity.read") },
      { appGrant: grantOf("document.read") },
    ],
    ["two conversations", {}, { channelId: "channel-2" }],
  ])("%s never share, even under one ticket id", async (_l, one, other) => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      "3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8"
    );
    const tokens = [ticket(one), ticket(other)] as const;
    expect(jtiOf(tokens[0])).toBe(jtiOf(tokens[1]));
    hold();
    const pending = tokens.map((t) => call(t));
    await settle();
    expect(started).toBe(2);
    release();
    await Promise.all(pending);
  });

  it("each person is answered as themselves, under their own AI's grant", async () => {
    hold();
    const pending = [
      call(ticket()),
      call(ticket({ operatorUserId: BOB, agentUserId: BOB_AI })),
    ];
    await settle();
    release();
    expect((await Promise.all(pending)).map((r) => r.body)).toEqual([
      { userId: ALICE, permissions: ["entity.read"] },
      { userId: BOB, permissions: ["entity.read", "document.read"] },
    ]);
  });

  it("two questions of one person never share", async () => {
    hold();
    const pending = [call(ticket()), call(ticket())];
    await settle();
    expect(started).toBe(2);
    release();
    await Promise.all(pending);
  });
});

describe("rule 2: the ticket and the door are judged on every request", () => {
  // The refusals below are awaited while the check is HELD: a request that
  // joined it before being verified would wait, and the test time out.
  it("an expired ticket is refused though a check of the same ticket runs", async () => {
    const token = ticket();
    hold();
    const first = call(token);
    await settle();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 16 * 60_000 });
    const late = await call(token);
    expect(late.status).toBe(401);
    expect(late.body.reason).toBe("expired");
    vi.useRealTimers();
    release();
    expect((await first).status).toBe(200);
  });

  it("a forged signature and a header naming someone else are refused", async () => {
    const token = ticket();
    hold();
    const first = call(token);
    await settle();
    const [head, payload] = token.split(".");
    const forged = `${head}.${payload}.${ticket().split(".")[2]}`;
    expect((await call(forged)).status).toBe(401);
    const other = await call(token, "/entities", {
      headers: { "x-delegated-operator-id": BOB },
    });
    expect(other.status).toBe(401);
    expect(started).toBe(1);
    release();
    expect((await first).status).toBe(200);
  });

  it("each door's own rule still answers for its own request", async () => {
    const token = ticket();
    hold();
    const pending = [call(token), call(token, "/messaging/accounts")];
    await settle();
    expect(started).toBe(1);
    release();
    const [entities, accounts] = await Promise.all(pending);
    expect(entities!.status).toBe(200);
    expect(accounts!.status).toBe(403);
    expect(accounts!.body.missing).toEqual(["messaging.read"]);
  });
});

describe("the rate limit counts requests, not checks", () => {
  it("eight joined reads count eight times", async () => {
    const token = ticket();
    h.rateLimit.mockClear();
    hold();
    const pending = Array.from({ length: 8 }, () => call(token));
    await settle();
    expect(started).toBe(1);
    expect(h.rateLimit.mock.calls).toEqual(
      Array.from({ length: 8 }, () => [`is-delegation:${IS_ORIGIN}`, "request"])
    );
    release();
    await Promise.all(pending);
  });

  it("over it, a read is refused at once though it could join a check", async () => {
    const token = ticket();
    hold();
    const first = call(token);
    await settle();
    h.rateLimit.mockReturnValueOnce(false);
    expect((await call(token)).status).toBe(429); // awaited while held
    expect(started).toBe(1);
    release();
    expect((await first).status).toBe(200);
  });
});

describe("rule 3: a write does its own check", () => {
  it.each([
    ["POST", "/entities"],
    ["DELETE", `/entities/${randomUUID()}`],
    // The fence classes these two as reads, and they write.
    ["POST", "/chat/turns"],
    ["POST", `/commands/${randomUUID()}/run`],
  ])("%s %s neither joins a check nor is joined", async (method, rel) => {
    const token = ticket();
    hold();
    const pending = [
      call(token, rel, { method }), // before any read
      call(token),
      call(token, rel, { method }), // while a read's check runs
      call(token),
    ];
    await settle();
    expect(started).toBe(3); // two writes, and one for both reads
    release();
    await Promise.all(pending);
  });

  it("a purge is refused before the database is asked anything", async () => {
    hold();
    const res = await call(ticket(), `/workspaces/${randomUUID()}/purge`, {
      method: "POST",
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("AGENT_CANNOT_PURGE");
    expect(started).toBe(0);
  });

  it("CONTROL: the fence's own class would have let those writes join", () => {
    expect(hubRouteClass("POST", "/chat/turns")).toBe("read");
    expect(hubRouteClass("POST", `/commands/${randomUUID()}/run`)).toBe("read");
  });
});

describe("rule 4: a failed or refused check is shared, never kept", () => {
  it("a failure answers everyone waiting; the next read checks again", async () => {
    const token = ticket();
    hold();
    const pending = [call(token), call(token), call(token)];
    await settle();
    failure = new Error("database down");
    release();
    for (const r of await Promise.all(pending)) expect(r.status).toBe(500);
    expect(started).toBe(1);

    failure = null;
    started = 0;
    expect((await call(token)).status).toBe(200);
    expect(started).toBe(QUERIES_PER_CHECK);
  });

  it("a refusal answers everyone waiting; the next read checks again", async () => {
    const token = ticket();
    await q(`update users set agent_paused_at = now() where id = $1`, [
      ALICE_AI,
    ]);
    hold();
    const pending = [call(token), call(token)];
    await settle();
    expect(started).toBe(1);
    release();
    for (const r of await Promise.all(pending)) expect(r.status).toBe(401);
    await q(`update users set agent_paused_at = null where id = $1`, [
      ALICE_AI,
    ]);
    expect((await call(token)).status).toBe(200);
  });
});

describe("joined reads get the guest, unknown-person and no-access answers", () => {
  /** Three reads at once of a turn of `person` that names no AI. */
  async function joinedReadsOf(person: string) {
    const token = ticket({
      operatorUserId: person,
      agentUserId: null,
      ceilingRequired: false,
    });
    hold();
    const pending = [call(token), call(token), call(token)];
    await settle();
    expect(started).toBe(1);
    release();
    return (await Promise.all(pending)).map((r) => r.status);
  }

  it("a guest is refused on each", async () => {
    expect(await joinedReadsOf(GUEST)).toEqual([403, 403, 403]);
  });
  it("a person this pod does not know is refused on each", async () => {
    expect(await joinedReadsOf(randomUUID())).toEqual([401, 401, 401]);
  });
  it("a person with no access to the pod is refused on each", async () => {
    expect(await joinedReadsOf(OUTSIDER)).toEqual([401, 401, 401]);
    expect(await joinedReadsOf(LINKED)).toEqual([401, 401, 401]);
  });
  it("when their access cannot be read, nothing is served", async () => {
    await q(`alter table project_members rename to project_members_away`);
    grantsSeen.length = 0;
    try {
      expect(await joinedReadsOf(ALICE)).toEqual([500, 500, 500]);
    } finally {
      await q(`alter table project_members_away rename to project_members`);
    }
    expect(grantsSeen).toEqual([]);
    expect(await joinedReadsOf(ALICE)).toEqual([200, 200, 200]);
  });
  it("an outside user with no seat is in through the integration, while its person is", async () => {
    expect(await joinedReadsOf(OUTSIDE)).toEqual([200, 200, 200]);
    await q(
      `insert into pod_members (id, user_id, pod_role, removed_at) values ($1,$2,'member',now())`,
      [randomUUID(), OUTSIDE]
    );
    try {
      expect(await joinedReadsOf(OUTSIDE)).toEqual([401, 401, 401]);
    } finally {
      await q(`delete from pod_members where user_id = $1`, [OUTSIDE]);
    }
  });
});

describe("a check is joined for one second at most", () => {
  /** The last query of a check: by then it has read "not paused". */
  const GRANTS = /from "grants"/;
  let clock = 0;
  beforeEach(() => {
    clock = 5_000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
  });

  it("an AI paused while a check stalls is refused once the second is over", async () => {
    const token = ticket();
    hold(GRANTS);
    const stalled = call(token);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await q(`update users set agent_paused_at = now() where id = $1`, [
      ALICE_AI,
    ]);
    try {
      clock += 1_000;
      expect((await call(token)).status).toBe(401); // the stalled one still held
      expect(held).toHaveLength(1);
    } finally {
      await q(`update users set agent_paused_at = null where id = $1`, [
        ALICE_AI,
      ]);
    }
    release();
    expect((await stalled).status).toBe(200);
  });

  it("a stalled check that ends late does not remove the one after it", async () => {
    const token = ticket();
    hold(GRANTS);
    const old = call(token);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    clock += 999;
    const joined = call(token); // still within the second
    await settle();
    expect(started).toBe(QUERIES_PER_CHECK);
    clock += 1;
    const next = call(token); // the second is over: its own check
    await vi.waitFor(() => expect(held).toHaveLength(2));
    expect(started).toBe(2 * QUERIES_PER_CHECK);

    held.shift()!();
    expect((await old).status).toBe(200);
    expect((await joined).status).toBe(200);
    const last = call(token); // joins `next`, still running
    await settle();
    expect(started).toBe(2 * QUERIES_PER_CHECK);
    release();
    expect((await next).status).toBe(200);
    expect((await last).status).toBe(200);
  });
});

describe("rule 5: an access removed before a read arrives is seen by it", () => {
  it("the same ticket is refused right after its grant is revoked", async () => {
    const token = ticket();
    const both = await Promise.all([call(token), call(token)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    await q(
      `update grants set revoked_at = now() where principal_user_id = $1`,
      [ALICE_AI]
    );
    try {
      expect((await call(token)).status).toBe(401);
    } finally {
      await q(
        `update grants set revoked_at = null where principal_user_id = $1`,
        [ALICE_AI]
      );
    }
  });
});

describe("rule 6: nothing of one request reaches another", () => {
  it("each request holds its own grant; one that spoils it harms nobody", async () => {
    const token = ticket();
    grantsSeen.length = 0;
    hold();
    const pending = [
      call(token, "/entities", { headers: { "x-spoil": "1" } }),
      call(token),
      call(token),
    ];
    await settle();
    expect(started).toBe(1);
    release();
    for (const r of await Promise.all(pending))
      expect(r.body.permissions).toEqual(["entity.read"]);
    expect(new Set(grantsSeen).size).toBe(3);
  });

  it("aborting the request that started the check leaves the others served", async () => {
    const token = ticket();
    const leaving = new AbortController();
    hold();
    const first = call(token, "/entities", { signal: leaving.signal });
    const others = [call(token), call(token)];
    await settle();
    expect(started).toBe(1);
    leaving.abort();
    release();
    for (const r of await Promise.all(others)) expect(r.status).toBe(200);
    await first.catch(() => undefined);
  });
});
