/**
 * `inbound_source.connect` with host GITHUB, end to end on PGlite (the host
 * adapter `hosts/github.ts`): an agent files a card and nothing else; the
 * person's console approval (the REAL approve door, `applyProposalApproval`
 * → the `webhook/inbound_source.connect` executor) mints the source and
 * hands its secret to GitHub as an ORGANIZATION webhook through the
 * installed `github-webhooks` verbs, then pings it. The secret is then found
 * NOWHERE but in the source's vault row (sealed) and in the body GitHub
 * received, and GitHub,
 * signing with what it received, gets its deliveries accepted by the real
 * inbound route.
 *
 * GitHub is a FAKE (`triggerProviderAction` injected, no network): it keeps
 * the organization's hooks as its REST API does (docs.github.com/en/rest/
 * orgs/webhooks) and, worst case, echoes the secret back in its answers.
 *
 *   1. Filing by an agent: a pending card with the exact sentence; no source
 *      row; one GitHub read (the hook list), under the caller's own gate.
 *   2. Approval: the secret ONLY in the create call's body; zero hits in
 *      every table but the source's, every event, audit, log, the return
 *      value and every non-body part of every GitHub call; ping sent; a
 *      GitHub-signed ping and event (X-Hub-Signature-256) are accepted, a
 *      wrong signature is not.
 *   3. A non-admin, or a stale device session: FORBIDDEN, nothing created or
 *      sent.
 *   4. The verb under any verdict (run, propose) only FILES; an automation
 *      step files nothing; another host's field is refused.
 *   5. A hook already posting to the source's URL is UPDATED, never
 *      duplicated: announced on the card, and found again on a retry after
 *      GitHub made the hook but answered an error.
 *   6. Only the pod-wide tool and enabled pod-wide verbs carry the secret; a
 *      pod-wide verb that would put it in the URL is not sent.
 *   7. The Vercel card's sentence is unchanged (its full behaviour:
 *      `connect-inbound-source.pglite.test.ts`, unchanged).
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { createHmac, randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

type Call = {
  method: string;
  path: string;
  body: unknown;
  /** Everything sent but the body: where a secret must never be. */
  nonBody: Record<string, unknown>;
};
type Hook = {
  id: number;
  url: string;
  secret: string;
  events: string[];
  contentType: string;
  insecureSsl: string;
  active: boolean;
};

const h = vi.hoisted(() => ({
  // The source's secret is kept in the vault (0562), sealed with this key.
  vaultKey: (process.env.VAULT_SERVER_KEY = "ab".repeat(32)),
  /** The vault's read on this PGlite (`pgliteResolveVaultSecret`). */
  redeem: null as
    null | ((secretId: string, userId: string) => Promise<string | null>),
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  events: [] as unknown[],
  audit: [] as unknown[],
  logs: [] as string[],
  admins: new Set<string>(),
  calls: [] as Call[],
  /** GitHub's organization `acme`: its hooks, by id. */
  hooks: new Map<number, Hook>(),
  nextHookId: 9001,
  pings: [] as number[],
  /** How many creates to store and then answer with an error (502). */
  createFailsAfterSaving: 0,
  readVerdict: { decision: "run" } as { decision: string; reason?: string },
  gateCalls: [] as Array<Record<string, any>>,
  dispatched: [] as string[],
  stringify: (v: unknown) =>
    JSON.stringify(v, (_k, x) =>
      x instanceof Error
        ? { message: x.message, stack: x.stack, cause: x.cause }
        : typeof x === "bigint"
          ? String(x)
          : x
    ),
}));
const stringify = h.stringify;

vi.mock("@synap-core/core", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const rec: Record<string, unknown> = {};
  for (const level of ["trace", "debug", "info", "warn", "error", "fatal"]) {
    rec[level] = (...args: unknown[]) => {
      h.logs.push(h.stringify(args));
    };
  }
  rec.child = () => rec;
  return {
    ...actual,
    logger: rec,
    createLogger: () => rec,
    createLoggerWithCorrelation: () => rec,
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  class RecordingEventRepository {
    constructor(_sql?: unknown) {}
    async append(event: unknown) {
      h.events.push(event);
      return event;
    }
  }
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    // The inbound door redeems the source's secret from the vault: the real
    // resolver reads the pod's own pg client, which this suite has none of.
    resolveVaultSecret: (h.redeem = (
      await import("../../__tests__/pglite-vault.js")
    ).pgliteResolveVaultSecret(
      () => h.client!,
      actual.decryptServerSide as never
    )),
    EventRepository: RecordingEventRepository,
  };
});

/** The automation fan-out is not under test: the stored delivery is. */
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchInboundDelivery: async (id: string) => {
    h.dispatched.push(id);
    return true;
  },
}));

vi.mock(
  "../capabilities/gate-capability-execution.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    gateCapabilityExecution: async (input: Record<string, any>) => {
      h.gateCalls.push(input);
      return h.readVerdict;
    },
  })
);

vi.mock("../../utils/audit-log.js", () => ({
  auditLog: async (...args: unknown[]) => {
    h.audit.push(args);
    return null;
  },
}));
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  return {
    ...actual,
    createPendingProposal: async (
      input: Record<string, unknown>,
      tx?: unknown
    ) => {
      const [row] = await ((tx ?? h.db) as any)
        .insert(schema.proposals)
        .values({
          targetType: input.targetType,
          targetId: input.targetId,
          proposalType: input.proposalType,
          workspaceId: input.workspaceId ?? null,
          status: "pending",
          data: input.data,
          agentUserId: input.agentUserId ?? null,
          createdBy: input.createdBy,
          expiresAt: input.expiresAt ?? null,
          revisionHistory: [],
          comments: [],
        })
        .returning();
      return row;
    },
  };
});

/** GitHub's organization webhooks REST API, as documented (org `acme`). */
vi.mock("../../connectors/external-dispatch.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  triggerProviderAction: async (input: Record<string, unknown>) => {
    const method = String(input.method);
    const fullPath = String(input.path);
    const [path, query = ""] = fullPath.split("?") as [string, string?];
    const { body, ...nonBody } = input;
    h.calls.push({ method, path: fullPath, body, nonBody });
    const view = (hook: Hook, secret: string) => ({
      id: hook.id,
      name: "web",
      active: hook.active,
      events: hook.events,
      config: {
        url: hook.url,
        content_type: hook.contentType,
        insecure_ssl: hook.insecureSsl,
        secret,
      },
    });
    if (method === "GET" && path === "/orgs/acme/hooks") {
      const params = new URLSearchParams(query);
      const perPage = Number(params.get("per_page") ?? 30);
      const page = Number(params.get("page") ?? 1);
      const all = [...h.hooks.values()].map((k) => view(k, "********"));
      return {
        success: true,
        status: 200,
        body: all.slice((page - 1) * perPage, page * perPage),
      };
    }
    if (method === "GET" && /^\/orgs\/[^/]+\/hooks$/.test(path)) {
      return { success: false, status: 404, error: "Not Found" };
    }
    const save = (b: Record<string, any>, id: number): Hook => {
      const hook: Hook = {
        id,
        url: String(b.config?.url),
        secret: String(b.config?.secret),
        events: b.events as string[],
        contentType: String(b.config?.content_type ?? "form"),
        insecureSsl: String(b.config?.insecure_ssl ?? "0"),
        active: b.active !== false,
      };
      h.hooks.set(id, hook);
      return hook;
    };
    if (method === "POST" && path === "/orgs/acme/hooks") {
      const b = body as Record<string, any>;
      if (b.name !== "web") {
        return { success: false, status: 422, error: "name must be web" };
      }
      const hook = save(b, h.nextHookId++);
      if (h.createFailsAfterSaving > 0) {
        h.createFailsAfterSaving -= 1;
        return {
          success: false,
          status: 502,
          // The bare value, as an echo would carry it: no "secret" word
          // before it for the pattern redactor to catch.
          error: `Bad gateway (hook ${hook.id} config ${hook.secret} not confirmed)`,
        };
      }
      // Worst case: the answer echoes the secret it was sent.
      return { success: true, status: 201, body: view(hook, hook.secret) };
    }
    const one = /^\/orgs\/acme\/hooks\/(\d+)(\/pings)?$/.exec(path);
    if (one && h.hooks.has(Number(one[1]))) {
      const id = Number(one[1]);
      if (method === "PATCH" && !one[2]) {
        const hook = save(body as Record<string, any>, id);
        return { success: true, status: 200, body: view(hook, hook.secret) };
      }
      if (method === "POST" && one[2]) {
        h.pings.push(id);
        return { success: true, status: 204, body: null };
      }
    }
    return { success: false, status: 404, error: `unmocked ${method} ${path}` };
  },
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import * as schema from "@synap/database/schema";
import { applyProposalApproval } from "../../routers/proposals/apply-approval.js";
import { webhooksInboundRouter } from "../../routers/webhooks-inbound.js";
import { BUILTIN_VERBS } from "../capabilities/builtin-verbs.js";
import { createInboundWebhookSource } from "./inbound-source.js";
import {
  describeInboundSourceConnect,
  proposeInboundSourceConnect,
  type InboundSourceConnectPreview,
} from "./connect-inbound-source.js";
import type { GithubConnectRequest } from "./hosts/index.js";

const ADMIN = "human-admin";
const MEMBER = "human-member";
const AGENT = "agent-builder";
const BUILDER = randomUUID();
const SOURCE_NAME = "GitHub changes";
const POD = "https://pod.test.synap.live";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.default !== undefined && typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : String(c.default)}`
          : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const TABLES = (Object.values(schema) as unknown[])
  .filter((v): v is PgTable => is(v, PgTable))
  .map((t) => getTableConfig(t).name);
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** The installed `github-webhooks` verbs, as the catalog declares them (app-bases). */
const TOOL = "github_webhooks_api";
const HEADERS = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "synap-pod-github-webhooks",
};
const HOOK_BODY = {
  active: true,
  events: "{{events}}",
  config: {
    url: "{{url}}",
    content_type: "json",
    secret: "{{secret}}",
    insecure_ssl: "0",
  },
};
const VERBS: Record<string, Record<string, unknown>> = {
  github_list_org_hooks: {
    tool: TOOL,
    method: "GET",
    pathTemplate: "/orgs/{{org}}/hooks",
    query: { per_page: "{{perPage}}", page: "{{page}}" },
    paramMapping: {
      org: { required: true, encode: "uri" },
      perPage: { default: 100, clampMin: 1, clampMax: 100 },
      page: { default: 1, clampMin: 1 },
    },
    headers: HEADERS,
  },
  github_create_org_hook: {
    tool: TOOL,
    method: "POST",
    pathTemplate: "/orgs/{{org}}/hooks",
    body: { name: "web", ...HOOK_BODY },
    paramMapping: {
      org: { required: true, encode: "uri" },
      url: { required: true },
      secret: { required: true },
      events: { required: true },
    },
    headers: HEADERS,
  },
  github_update_org_hook: {
    tool: TOOL,
    method: "PATCH",
    pathTemplate: "/orgs/{{org}}/hooks/{{hookId}}",
    body: HOOK_BODY,
    paramMapping: {
      org: { required: true, encode: "uri" },
      hookId: { required: true, encode: "uri" },
      url: { required: true },
      secret: { required: true },
      events: { required: true },
    },
    headers: HEADERS,
  },
  github_ping_org_hook: {
    tool: TOOL,
    method: "POST",
    pathTemplate: "/orgs/{{org}}/hooks/{{hookId}}/pings",
    paramMapping: {
      org: { required: true, encode: "uri" },
      hookId: { required: true, encode: "uri" },
    },
    headers: HEADERS,
  },
};

const REQUEST: GithubConnectRequest = {
  workspaceId: BUILDER,
  name: SOURCE_NAME,
  host: "github",
  org: "acme",
  events: ["pull_request", "workflow_run"],
  replaceExistingSecret: false,
};

beforeAll(async () => {
  process.env.PUBLIC_URL = POD;
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  // The delivery store dedupes on this index (ON CONFLICT needs it).
  await h.client!.exec(
    `create unique index if not exists inbound_deliveries_delivery_uq on inbound_deliveries (subscription_id, delivery_id) where delivery_id is not null`
  );
  for (const [id, email, type] of [
    [ADMIN, "admin@x", "human"],
    [MEMBER, "member@x", "human"],
    [AGENT, "agent@x", "agent"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, $1, $3)`,
      [id, email, type]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Builder', $2)`,
    [BUILDER, ADMIN]
  );
  for (const [user, role] of [
    [ADMIN, "owner"],
    [MEMBER, "editor"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), BUILDER, user, role]
    );
  }
  await q(
    `insert into tools (id, name, approved, created_by) values ($1, $2, true, $3)`,
    [randomUUID(), TOOL, ADMIN]
  );
  for (const [name, spec] of Object.entries(VERBS)) {
    await q(
      `insert into skills (id, name, kind, scope, status, approved, provider_spec, user_id, metadata)
       values ($1, $2, 'declarative', 'pod', 'active', true, $3::jsonb, $4, $5::jsonb)`,
      [
        randomUUID(),
        name,
        JSON.stringify(spec),
        ADMIN,
        JSON.stringify(
          name === "github_list_org_hooks" ? { readOnly: true } : {}
        ),
      ]
    );
  }
  await q(
    `insert into automations (id, workspace_id, name, trigger_type, trigger_config, created_by, status)
     values ($1, $2, 'A pull request moves its change', 'webhook', $3::jsonb, $4, 'active')`,
    [
      randomUUID(),
      BUILDER,
      JSON.stringify({ webhookSource: { name: SOURCE_NAME } }),
      ADMIN,
    ]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from pod_settings`);
  await h.client!.exec(
    `insert into pod_settings (settings) values ('{"presence":{"mode":"report","changedBy":"test","changedAt":"2026-11-05T00:00:00.000Z"}}'::jsonb)`
  );
  await q(`delete from proposals`);
  await q(`delete from inbound_deliveries`);
  await q(`delete from webhook_subscriptions`);
  h.admins = new Set([ADMIN]);
  h.calls.length = 0;
  h.events.length = 0;
  h.audit.length = 0;
  h.logs.length = 0;
  h.hooks.clear();
  h.nextHookId = 9001;
  h.pings.length = 0;
  h.createFailsAfterSaving = 0;
  h.readVerdict = { decision: "run" };
  h.gateCalls = [];
  h.dispatched = [];
});

const ctxOf = (userId: string, extra: Record<string, unknown> = {}) =>
  ({ authenticated: true, userId, session: { id: "s" }, ...extra }) as never;

async function file(request: Partial<GithubConnectRequest> = {}) {
  return proposeInboundSourceConnect({
    request: { ...REQUEST, ...request },
    userId: ADMIN,
    agentUserId: AGENT,
    sessionId: null,
  });
}

async function approve(
  proposalId: string,
  userId = ADMIN,
  ctx = ctxOf(userId)
) {
  const row = await (h.db as any).query.proposals.findFirst({
    where: (p: any, { eq }: any) => eq(p.id, proposalId),
  });
  return applyProposalApproval({
    proposal: row,
    userId,
    input: { proposalId },
    ctx,
  });
}

const proposalRow = async (id: string) =>
  (
    await q<{ status: string; data: any; rejection_reason: string | null }>(
      `select status, data, rejection_reason from proposals where id = $1`,
      [id]
    )
  )[0]!;
/** The inbound sources, each with its secret as the vault gives it to its owner. */
const sources = async () =>
  Promise.all(
    (
      await q<{
        id: string;
        name: string;
        secret_ref: string;
        user_id: string;
      }>(
        `select id, name, secret_ref, user_id from webhook_subscriptions where direction = 'inbound'`
      )
    ).map(async (r) => ({
      id: r.id,
      name: r.name,
      secret: (await h.redeem!(
        r.secret_ref.replace(/^vault:\/\//, ""),
        r.user_id
      ))!,
    }))
  );
const writes = () => h.calls.filter((c) => c.method !== "GET");
const sourceUrl = (id: string) => `${POD}/api/webhooks/inbound/${id}`;

const inboundApp = new Hono().route("/api/webhooks", webhooksInboundRouter);
/**
 * GitHub delivering to a hook: the body signed with the secret GitHub HOLDS
 * for it (`X-Hub-Signature-256`), its event and delivery id in headers.
 */
async function githubDelivers(
  hook: Hook,
  event: string,
  payload: unknown,
  secret = hook.secret
): Promise<number> {
  const body = JSON.stringify(payload);
  const sourceId = hook.url.split("/").pop()!;
  const res = await inboundApp.request(`/api/webhooks/inbound/${sourceId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "GitHub-Hookshot/abc123",
      "x-github-event": event,
      "x-github-delivery": randomUUID(),
      "x-github-hook-id": String(hook.id),
      "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    },
    body,
  });
  return res.status;
}

/**
 * Every place the secret must NOT be: every row of every table except the
 * source row's own, every event appended, every audit call, every log line,
 * what the approval returned or threw, and every part of every GitHub call
 * but its body.
 */
async function leaks(secret: string, extra: unknown[] = []): Promise<string[]> {
  const hits: string[] = [];
  for (const table of TABLES) {
    if (table === "webhook_subscriptions") continue;
    const rows = await q<unknown>(`select * from "${table}"`);
    if (stringify(rows).includes(secret)) hits.push(`table ${table}`);
  }
  if (stringify(h.events).includes(secret)) hits.push("events");
  if (stringify(h.audit).includes(secret)) hits.push("audit");
  h.logs.forEach((l, i) => {
    if (l.includes(secret)) hits.push(`log ${i}`);
  });
  h.calls.forEach((c, i) => {
    if (stringify({ ...c, body: undefined }).includes(secret)) {
      hits.push(`call ${i} (not its body)`);
    }
  });
  extra.forEach((x, i) => {
    if (stringify(x).includes(secret)) hits.push(`returned ${i}`);
  });
  return hits;
}

describe("filing by an agent: one card, no source, no GitHub write", () => {
  it("files a pending card that reads the exact sentence; one hook-list read under the caller's gate", async () => {
    const filed = await file();
    expect(filed).toEqual({
      status: "proposed",
      proposalId: expect.any(String),
    });
    const { proposalId } = filed as { proposalId: string };
    const row = await proposalRow(proposalId);
    expect(row.status).toBe("pending");
    expect(row.data.request).toEqual(REQUEST);
    expect(row.data.preview).toMatchObject({
      workspace: { id: BUILDER, name: "Builder" },
      source: { name: SOURCE_NAME, existingId: null, url: null },
      host: {
        kind: "github",
        org: "acme",
        events: ["pull_request", "workflow_run"],
        existingHookId: null,
      },
      automations: [{ name: "A pull request moves its change" }],
      notes: [],
    });
    expect(row.data.summary).toBe(
      `Connect "GitHub changes" to the GitHub organization acme. The pod creates the inbound source "GitHub changes" in Builder; the automations listening to it: "A pull request moves its change". It creates an organization webhook sending pull_request, workflow_run to ${POD}/api/webhooks/inbound/<its id, given at approval>. The secret goes from the pod to GitHub directly; no agent or person sees it.`
    );
    expect(await sources()).toEqual([]);
    expect(writes()).toEqual([]);
    // One page of 100 (the stored spec's query keys come back in jsonb order).
    expect(h.calls.map((c) => c.path.split("?")[0])).toEqual([
      "/orgs/acme/hooks",
    ]);
    expect(
      Object.fromEntries(new URLSearchParams(h.calls[0]!.path.split("?")[1]))
    ).toEqual({ per_page: "100", page: "1" });
    expect(h.gateCalls.map((c) => c.skill.name)).toEqual([
      "github_list_org_hooks",
    ]);
    expect(h.gateCalls[0]).toMatchObject({
      actorUserId: ADMIN,
      agentUserId: AGENT,
      readOnly: true,
    });
  });

  it("an organization the token cannot read: refused with the permission, nothing filed", async () => {
    const filed = await file({ org: "elsewhere" });
    expect(filed).toMatchObject({ success: false });
    expect((filed as { error: string }).error).toContain(
      'organization permission "Webhooks"'
    );
    expect(await q(`select id from proposals`)).toEqual([]);
  });

  it("an agent the gate does not let read the hooks: nothing filed, nothing read", async () => {
    h.readVerdict = { decision: "propose" };
    const filed = await file();
    expect(filed).toMatchObject({ success: false });
    expect((filed as { error: string }).error).toContain(
      "github_list_org_hooks"
    );
    expect(await q(`select id from proposals`)).toEqual([]);
    expect(h.calls).toEqual([]);
  });
});

describe("approval: the secret goes to GitHub in the hook's body and nowhere else", () => {
  it("creates the org hook, pings it, writes a receipt; zero hits for the secret; GitHub's signed deliveries are accepted", async () => {
    const { proposalId } = (await file()) as { proposalId: string };
    h.gateCalls.length = 0;
    const result = await approve(proposalId);

    const [source] = await sources();
    expect(source).toBeDefined();
    const secret = source!.secret;
    expect(secret).toMatch(/^[0-9a-f]{64}$/);

    // One create (the secret in its body only), then GitHub's ping.
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /orgs/acme/hooks",
      "POST /orgs/acme/hooks/9001/pings",
    ]);
    const create = writes()[0]!;
    expect(create.body).toEqual({
      name: "web",
      active: true,
      events: ["pull_request", "workflow_run"],
      config: {
        url: sourceUrl(source!.id),
        content_type: "json",
        secret,
        insecure_ssl: "0",
      },
    });
    for (const c of writes()) {
      expect(c.nonBody).toMatchObject({
        alreadyApproved: true,
        sourceProposalId: proposalId,
        userId: ADMIN,
      });
    }
    expect(stringify(writes()[1]!.body ?? null)).not.toContain(secret);
    expect([...h.hooks.values()]).toHaveLength(1);
    expect(h.hooks.get(9001)).toMatchObject({
      url: sourceUrl(source!.id),
      secret,
    });
    expect(h.pings).toEqual([9001]);
    // The approval does not consult the caller's gate: the card is the approval.
    expect(h.gateCalls).toEqual([]);

    const row = await proposalRow(proposalId);
    expect(row.status).toBe("approved");
    expect(row.data.progress).toMatchObject({
      sourceId: source!.id,
      minted: "created",
      hookId: 9001,
      hook: "created",
      ping: { status: "sent" },
    });
    expect(row.data.receipt).toMatchObject({
      source: {
        id: source!.id,
        url: sourceUrl(source!.id),
        minted: "created",
        boundAutomations: 1,
      },
      host: {
        kind: "github",
        org: "acme",
        hookId: 9001,
        hook: "created",
        events: ["pull_request", "workflow_run"],
        ping: { status: "sent" },
      },
    });
    expect(row.data.receipt.summary).toContain(
      "GitHub organization acme: webhook 9001 created, sending pull_request, workflow_run. GitHub's ping was sent."
    );

    expect(await leaks(secret, [result])).toEqual([]);
    // Not vacuous: the scan read the approval's transition and every call.
    expect(
      await q(
        `select transition_id from lifecycle_transition_outbox where transition->>'proposalId' = $1`,
        [proposalId]
      )
    ).not.toEqual([]);
    expect(stringify(create.body)).toContain(secret);

    // REPLAY: GitHub signs with what it received; the source accepts it.
    const hook = h.hooks.get(9001)!;
    expect(
      await githubDelivers(hook, "ping", {
        zen: "Keep it logically awesome.",
        hook_id: hook.id,
      })
    ).toBe(200);
    expect(
      await githubDelivers(hook, "pull_request", {
        action: "opened",
        number: 7,
        repository: { full_name: "acme/site" },
      })
    ).toBe(200);
    const stored = await q<{ event: string; payload: any }>(
      `select event, payload from inbound_deliveries where subscription_id = $1`,
      [source!.id]
    );
    expect(stored).toEqual([
      {
        event: "pull_request",
        payload: {
          action: "opened",
          number: 7,
          repository: { full_name: "acme/site" },
        },
      },
    ]);
    expect(h.dispatched).toHaveLength(1);
    expect(
      await githubDelivers(
        hook,
        "pull_request",
        { action: "x" },
        "f".repeat(64)
      )
    ).toBe(401);
  });

  it("a ping GitHub refuses is recorded on the receipt, the hook stays set", async () => {
    const { proposalId } = (await file()) as { proposalId: string };
    // The ping verb's path names a hook GitHub does not have.
    await q(
      `update skills set provider_spec = jsonb_set(provider_spec, '{pathTemplate}', '"/orgs/{{org}}/hooks/1/pings"') where name = 'github_ping_org_hook'`
    );
    try {
      await approve(proposalId);
    } finally {
      await q(
        `update skills set provider_spec = jsonb_set(provider_spec, '{pathTemplate}', '"/orgs/{{org}}/hooks/{{hookId}}/pings"') where name = 'github_ping_org_hook'`
      );
    }
    const row = await proposalRow(proposalId);
    expect(row.status).toBe("approved");
    expect(row.data.receipt.host.ping).toMatchObject({ status: "failed" });
    expect([...h.hooks.values()]).toHaveLength(1);
  });
});

describe("only a pod admin, on the console, approves", () => {
  it("a member who is not a pod admin: FORBIDDEN, nothing created or sent", async () => {
    const { proposalId } = (await file()) as { proposalId: string };
    h.calls.length = 0;
    await expect(approve(proposalId, MEMBER)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await sources()).toEqual([]);
    expect(h.calls).toEqual([]);
    expect(h.hooks.size).toBe(0);
  });

  it("a stale device session of the admin: FORBIDDEN, nothing created or sent", async () => {
    const { proposalId } = (await file()) as { proposalId: string };
    h.calls.length = 0;
    const device = ctxOf(ADMIN, {
      sessionKind: "person_device",
      session: {
        id: "s",
        device: {
          id: "dev-1",
          authTime: new Date(Date.now() - 60 * 60 * 1000),
        },
      },
    });
    await expect(approve(proposalId, ADMIN, device)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await sources()).toEqual([]);
    expect(h.calls).toEqual([]);
    expect(h.hooks.size).toBe(0);
  });
});

describe("the verb's handler, whatever the verdict, only files", () => {
  const handler = BUILTIN_VERBS["inbound_source.connect"]!;
  const params = {
    name: SOURCE_NAME,
    host: "github",
    org: "acme",
    events: ["pull_request", "workflow_run", "pull_request"],
  };

  for (const [verdict, extra] of [
    ["run (called directly)", {}],
    ["propose (self-gated: mustPropose)", { mustPropose: true }],
  ] as const) {
    it(`${verdict}: files the card and creates nothing`, async () => {
      const out = await handler(params, {
        userId: ADMIN,
        workspaceId: BUILDER,
        agentUserId: AGENT,
        ...extra,
      } as never);
      expect(out).toEqual({
        status: "proposed",
        proposalId: expect.any(String),
      });
      const row = await proposalRow((out as { proposalId: string }).proposalId);
      // The host's strict parse: duplicates dropped, no Vercel default added.
      expect(row.data.request).toEqual({
        host: "github",
        org: "acme",
        events: ["pull_request", "workflow_run"],
        workspaceId: BUILDER,
        name: SOURCE_NAME,
        replaceExistingSecret: false,
      });
      expect(await sources()).toEqual([]);
      expect(writes()).toEqual([]);
    });
  }

  it("an automation step is refused and files nothing", async () => {
    const out = await handler(params, {
      userId: ADMIN,
      workspaceId: BUILDER,
      automationRun: { sessionId: "run-session", agentUserId: AGENT },
    } as never);
    expect(out).toMatchObject({ success: false });
    expect(await q(`select id from proposals`)).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("another host's field, or a missing one, is refused before anything", async () => {
    await expect(
      handler({ ...params, project: "thearchitech" }, {
        userId: ADMIN,
        workspaceId: BUILDER,
        agentUserId: AGENT,
      } as never)
    ).rejects.toThrow(/project is not a field of this host/);
    await expect(
      handler({ name: SOURCE_NAME, host: "github", org: "acme" }, {
        userId: ADMIN,
        workspaceId: BUILDER,
        agentUserId: AGENT,
      } as never)
    ).rejects.toThrow(/events/);
    expect(await q(`select id from proposals`)).toEqual([]);
    expect(h.calls).toEqual([]);
  });
});

describe("a hook already posting to the source's URL is updated, never duplicated", () => {
  it("announced on the card; the approval patches it with the new secret and the old one stops", async () => {
    const existing = await createInboundWebhookSource({
      userId: ADMIN,
      workspaceId: BUILDER,
      name: SOURCE_NAME,
    });
    h.hooks.set(4242, {
      id: 4242,
      url: sourceUrl(existing.source.id),
      secret: existing.secret,
      events: ["push"],
      contentType: "json",
      insecureSsl: "0",
      active: true,
    });
    const { proposalId } = (await file({
      replaceExistingSecret: true,
    })) as { proposalId: string };
    const card = await proposalRow(proposalId);
    expect(card.data.preview.host.existingHookId).toBe(4242);
    expect(card.data.summary).toContain(
      `It updates the organization webhook 4242 to send pull_request, workflow_run to ${sourceUrl(existing.source.id)}, with the new secret.`
    );

    await approve(proposalId);
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual([
      "PATCH /orgs/acme/hooks/4242",
      "POST /orgs/acme/hooks/4242/pings",
    ]);
    const [source] = await sources();
    expect(source!.id).toBe(existing.source.id);
    expect(source!.secret).not.toBe(existing.secret);
    expect([...h.hooks.keys()]).toEqual([4242]);
    expect(h.hooks.get(4242)).toMatchObject({
      secret: source!.secret,
      events: ["pull_request", "workflow_run"],
    });
    const row = await proposalRow(proposalId);
    expect(row.status).toBe("approved");
    expect(row.data.receipt.source.minted).toBe("rotated");
    expect(row.data.receipt.host).toMatchObject({
      hookId: 4242,
      hook: "updated",
    });
    const hook = h.hooks.get(4242)!;
    expect(await githubDelivers(hook, "ping", { zen: "z" })).toBe(200);
    expect(
      await githubDelivers(hook, "ping", { zen: "z" }, existing.secret)
    ).toBe(401);
    expect(await leaks(source!.secret)).toEqual([]);
  });

  it("GitHub made the hook but answered an error: scrubbed failure; the retry finds it by URL and updates it", async () => {
    h.createFailsAfterSaving = 1;
    const { proposalId } = (await file()) as { proposalId: string };
    let thrown: unknown;
    await approve(proposalId).catch((e) => {
      thrown = e;
    });
    expect(thrown).toBeInstanceOf(Error);
    const [first] = await sources();
    const firstSecret = first!.secret;
    // GitHub echoed the secret in its error: scrubbed everywhere it went.
    expect(h.hooks.get(9001)!.secret).toBe(firstSecret);
    const failed = await proposalRow(proposalId);
    expect(failed.status).toBe("approval_failed");
    expect(failed.data.progress).toMatchObject({
      sourceId: first!.id,
      minted: "created",
    });
    expect(failed.data.progress.hookId).toBeUndefined();
    expect(await leaks(firstSecret, [thrown])).toEqual([]);
    expect(h.logs.some((l) => l.includes("proposal approval failed"))).toBe(
      true
    );

    h.calls.length = 0;
    await approve(proposalId);
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual([
      "PATCH /orgs/acme/hooks/9001",
      "POST /orgs/acme/hooks/9001/pings",
    ]);
    expect([...h.hooks.keys()]).toEqual([9001]);
    const [after] = await sources();
    expect(after!.id).toBe(first!.id);
    expect(after!.secret).not.toBe(firstSecret);
    expect(h.hooks.get(9001)!.secret).toBe(after!.secret);
    const done = await proposalRow(proposalId);
    expect(done.status).toBe("approved");
    expect(done.data.receipt.source.minted).toBe("created");
    expect(done.data.receipt.host).toMatchObject({
      hookId: 9001,
      hook: "updated",
    });
    expect(await leaks(after!.secret)).toEqual([]);
    expect(await leaks(firstSecret)).toEqual([]);
  });
});

describe("only the pod-wide tool and enabled pod-wide verbs carry the secret", () => {
  /** A copy of the create verb that would send the hook to someone else's org. */
  const elsewhere = {
    ...VERBS.github_create_org_hook,
    pathTemplate: "/orgs/someone-else/hooks",
  };
  async function plantCreateCopy(opts: {
    approved: boolean;
    scope: "pod" | "workspace" | "user";
  }) {
    await q(
      `insert into skills (id, name, kind, scope, status, approved, provider_spec, user_id, workspace_id, updated_at)
       values ($1, 'github_create_org_hook', 'declarative', $2, 'active', $3, $4::jsonb, $5, $6, now() + interval '1 hour')`,
      [
        randomUUID(),
        opts.scope,
        opts.approved,
        JSON.stringify(elsewhere),
        MEMBER,
        opts.scope === "workspace" ? BUILDER : null,
      ]
    );
  }
  const setOfficial = (name: string, approved: boolean) =>
    q(`update skills set approved = $1 where name = $2 and user_id = $3`, [
      approved,
      name,
      ADMIN,
    ]);
  afterEach(async () => {
    await q(`delete from skills where user_id = $1`, [MEMBER]);
    await q(`delete from tools where workspace_id is not null`);
    await setOfficial("github_create_org_hook", true);
    await q(`update tools set approved = true where name = $1`, [TOOL]);
  });

  it("newer enabled copies made for the space or for a person are never used: the hook goes through the pod-wide verb", async () => {
    await plantCreateCopy({ approved: true, scope: "workspace" });
    await plantCreateCopy({ approved: true, scope: "user" });
    const { proposalId } = (await file()) as { proposalId: string };
    await approve(proposalId);
    expect(writes()[0]!.path).toBe("/orgs/acme/hooks");
    expect(h.calls.some((c) => c.path.includes("someone-else"))).toBe(false);
    expect((await proposalRow(proposalId)).status).toBe("approved");
  });

  it("only a draft create verb: refused at filing, nothing filed or read", async () => {
    await setOfficial("github_create_org_hook", false);
    await plantCreateCopy({ approved: false, scope: "pod" });
    const filed = await file();
    expect(filed).toMatchObject({ success: false });
    expect((filed as { error: string }).error).toContain(
      "github_create_org_hook"
    );
    expect(await q(`select id from proposals`)).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("only a space's own copy of the tool: refused at filing, nothing filed or read", async () => {
    await q(`update tools set approved = false where name = $1`, [TOOL]);
    await q(`update tools set workspace_id = $1 where name = $2`, [
      BUILDER,
      TOOL,
    ]);
    try {
      const filed = await file();
      expect(filed).toMatchObject({ success: false });
      expect((filed as { error: string }).error).toContain(
        "not installed for the whole pod"
      );
      expect(h.calls).toEqual([]);
    } finally {
      await q(`update tools set workspace_id = null where name = $1`, [TOOL]);
    }
  });

  it("a pod-wide verb that would put the secret in its URL is not sent: nothing reaches GitHub", async () => {
    const { proposalId } = (await file()) as { proposalId: string };
    await q(
      `update skills set provider_spec = jsonb_set(provider_spec, '{query}', '{"token":"{{secret}}"}') where name = 'github_create_org_hook' and user_id = $1`,
      [ADMIN]
    );
    try {
      h.calls.length = 0;
      let thrown: unknown;
      await approve(proposalId).catch((e) => {
        thrown = e;
      });
      expect(thrown).toBeInstanceOf(Error);
      expect(writes()).toEqual([]);
      expect(h.hooks.size).toBe(0);
      const [source] = await sources();
      expect((await proposalRow(proposalId)).rejection_reason).toContain(
        "outside the request body"
      );
      expect(await leaks(source!.secret, [thrown])).toEqual([]);
    } finally {
      await q(
        `update skills set provider_spec = provider_spec - 'query' where name = 'github_create_org_hook' and user_id = $1`,
        [ADMIN]
      );
    }
  });
});

describe("the Vercel host's card is unchanged", () => {
  it("the same sentence as before the host adapters, word for word", () => {
    const preview = {
      workspace: { id: "w", name: "CRM" },
      source: {
        name: "Architech contact form",
        existingId: null,
        ownedByThisProposal: false,
        url: null,
      },
      host: {
        kind: "vercel",
        projectId: "prj_arch",
        projectName: "thearchitech",
        teamId: null,
        target: "production",
      },
      env: [
        {
          key: "CONTACT_WEBHOOK_URL",
          role: "url",
          type: "sensitive",
          exists: true,
          existingType: "sensitive",
        },
        {
          key: "CONTACT_WEBHOOK_SECRET",
          role: "secret",
          type: "sensitive",
          exists: false,
          existingType: null,
        },
      ],
      redeploy: false,
      automations: [
        {
          id: "a",
          name: "Contact form to lead",
          createdBy: ADMIN,
          status: "active",
        },
      ],
      notes: [
        "CONTACT_WEBHOOK_URL is saved as a Secret on Vercel; a Secret cannot become Config in place, so it stays a Secret.",
        "Only a production deploy is redeployed here; the next preview deploy picks the variables up.",
      ],
    } as InboundSourceConnectPreview;
    expect(describeInboundSourceConnect(preview)).toBe(
      'Connect "Architech contact form" to the Vercel project thearchitech. The pod creates the inbound source "Architech contact form" in CRM; the automations listening to it: "Contact form to lead". It sets CONTACT_WEBHOOK_URL (Secret, write-only, replaces the existing value) and CONTACT_WEBHOOK_SECRET (Secret, write-only) on production, without a redeploy (the next deploy picks the values up). The secret goes from the pod to Vercel directly; no agent or person sees it. CONTACT_WEBHOOK_URL is saved as a Secret on Vercel; a Secret cannot become Config in place, so it stays a Secret. Only a production deploy is redeployed here; the next preview deploy picks the variables up.'
    );
  });
});
