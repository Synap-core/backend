/**
 * "Made on your pod" (`apps.madeOnPod`, design 490b7334), on PGlite through
 * the REAL router → `readMadeOnPod` → the REAL `entities` / `resource_shares`
 * / `projects` VisibilityRules (`scopedDb`) and the REAL `isPodAdmin`.
 *
 * Who sees what (decision 58ced0a0): a member sees the records and sites of
 * the spaces they read; a stranger to that space sees none of them; a pod
 * admin, as a person, sees all; the same admin through an agent credential is
 * floored like anyone.
 *
 * What is listed: live `app` entities only (not a deleted one, not another
 * kind); a site appears ONCE: as its record when a record names it in
 * `siteId`, else as "not recorded yet"; a revoked site never.
 *
 * Users:
 *   OWNER    — owner of W (authored every row).
 *   MEMBER   — editor of W.
 *   STRANGER — editor of X only.
 *   ADMIN    — owner of the pod-admin space; member of neither W nor X.
 *
 * What this CANNOT see: production Postgres constraints (tables are generated
 * from the Drizzle definitions without FKs/CHECKs); the page drawing it
 * (pod-admin `made-on-pod.test.ts` covers the model, the screen is
 * NEEDS-DOGFOOD).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  emitSideEffects: async () => {},
}));
vi.mock("../middleware/read-only-guard.js", () => ({
  readOnlyGuardMiddleware: async (opts: { next: () => unknown }) => opts.next(),
}));
vi.mock("../middleware/audit-log.js", () => ({
  auditLogMiddleware: async (opts: { next: () => unknown }) => opts.next(),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { appsRouter } from "../routers/apps.js";
import type { MadeOnPod } from "./made-on-pod.js";

const OWNER = "made-owner";
const MEMBER = "made-member";
const STRANGER = "made-stranger";
const ADMIN = "made-admin";
const AGENT = "made-agent";

const W = randomUUID();
const X = randomUUID();
const POD_ADMIN_WS = randomUUID();
const PROJECT_W = randomUUID();
const PROJECT_W2 = randomUUID();
const PROJECT_X = randomUUID();

const R_LIVE = randomUUID();
const R_DELETED = randomUUID();
const E_NOTE = randomUUID();
const SITE_RECORDED = randomUUID();
const SITE_OPEN = randomUUID();
const SITE_REVOKED = randomUUID();
const SITE_X = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    let def = "";
    if (c.name === "created_at" || c.name === "updated_at")
      def = " default now()";
    else if (
      c.hasDefault &&
      c.default !== undefined &&
      typeof c.default !== "object"
    ) {
      const d = c.default as unknown;
      def =
        typeof d === "string"
          ? ` default '${d.replace(/'/g, "''")}'`
          : ` default ${String(d)}`;
    } else if (c.hasDefault && type === "jsonb") def = ` default '{}'::jsonb`;
    else if (c.hasDefault && type.endsWith("[]")) def = ` default '{}'`;
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function madeOnPod(
  userId: string,
  agentUserId: string | null = null
): Promise<MadeOnPod> {
  const caller = appsRouter.createCaller({
    authenticated: true,
    userId,
    agentUserId,
    workspaceId: null,
  } as never);
  return (await caller.madeOnPod()) as MadeOnPod;
}

const recordIds = (r: MadeOnPod) =>
  r.records.status === "ok" ? r.records.rows.map((x) => x.id).sort() : null;
const siteIds = (r: MadeOnPod) =>
  r.sites.status === "ok" ? r.sites.rows.map((x) => x.siteId).sort() : null;

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  for (const u of [OWNER, MEMBER, STRANGER, ADMIN]) {
    await q(`insert into users (id, email) values ($1, $2)`, [
      u,
      `${u}@x.test`,
    ]);
  }
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner'),($3,$4,'member'),($5,$6,'member'),($7,$8,'admin')`,
    [
      randomUUID(),
      OWNER,
      randomUUID(),
      MEMBER,
      randomUUID(),
      STRANGER,
      randomUUID(),
      ADMIN,
    ]
  );
  await q(
    `insert into workspaces (id, name, owner_id, workspace_type, settings) values ($1,'W',$4,'team','{}'::jsonb),($2,'X',$5,'team','{}'::jsonb),($3,'Pod admin',$6,'team','{}'::jsonb)`,
    [W, X, POD_ADMIN_WS, OWNER, STRANGER, ADMIN]
  );
  await q(`update workspaces set system_slug = 'pod-admin' where id = $1`, [
    POD_ADMIN_WS,
  ]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$2,$5,'editor'),($6,$7,$8,'editor'),($9,$10,$11,'owner')`,
    [
      randomUUID(),
      W,
      OWNER,
      randomUUID(),
      MEMBER,
      randomUUID(),
      X,
      STRANGER,
      randomUUID(),
      POD_ADMIN_WS,
      ADMIN,
    ]
  );
  await q(
    `insert into projects (id, name, workspace_id, user_id) values ($1,'Portfolio',$4,$5),($2,'Old site',$4,$5),($3,'X site',$6,$7)`,
    [PROJECT_W, PROJECT_W2, PROJECT_X, W, OWNER, X, STRANGER]
  );

  // App records (system kind `app`), and two rows that are not listed.
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, status, status_category, deleted_at) values
      ($1,$4,$5,'app','Portfolio',$6::jsonb,'live','done',null),
      ($2,$4,$5,'app','Gone app','{"appType":"landing"}'::jsonb,'draft','open',now()),
      ($3,$4,$5,'note','Not an app','{}'::jsonb,null,null,null)`,
    [
      R_LIVE,
      R_DELETED,
      E_NOTE,
      OWNER,
      W,
      JSON.stringify({
        appType: "site",
        address: "https://portfolio.example",
        siteId: SITE_RECORDED,
        madeBy: "website-factory",
        reads: [{ kind: "note", scope: "space" }, { kind: 42 }],
      }),
    ]
  );

  // Sites: a project published with a site config.
  const site = (id: string, project: string, ws: string, by: string) =>
    q(
      `insert into resource_shares (id, resource_type, resource_id, workspace_id, audience, state, site_config, created_by) values ($1,'project',$2,$3,'public','published','{"title":"t"}'::jsonb,$4)`,
      [id, project, ws, by]
    );
  await site(SITE_RECORDED, PROJECT_W, W, OWNER);
  await site(SITE_OPEN, PROJECT_W2, W, OWNER);
  await site(SITE_REVOKED, PROJECT_W2, W, OWNER);
  await q(`update resource_shares set revoked_at = now() where id = $1`, [
    SITE_REVOKED,
  ]);
  await site(SITE_X, PROJECT_X, X, STRANGER);
  // A plain public link (no site config) is not a site.
  await q(
    `insert into resource_shares (id, resource_type, resource_id, workspace_id, audience, created_by) values ($1,'project',$2,$3,'link',$4)`,
    [randomUUID(), PROJECT_W, W, OWNER]
  );
});

describe("apps.madeOnPod — who sees what", () => {
  it("a member of the space sees its live app record and its unrecorded site, once each", async () => {
    const r = await madeOnPod(MEMBER);
    expect(recordIds(r)).toEqual([R_LIVE]);
    expect(siteIds(r)).toEqual([SITE_OPEN]);
    const rec = r.records.status === "ok" ? r.records.rows[0]! : null;
    expect(rec).toMatchObject({
      title: "Portfolio",
      appType: "site",
      status: "live",
      statusCategory: "done",
      address: "https://portfolio.example",
      workspaceId: W,
      madeBy: "website-factory",
      siteId: SITE_RECORDED,
      // A malformed entry is dropped, never thrown on.
      reads: [{ kind: "note", scope: "space" }],
    });
    const s = r.sites.status === "ok" ? r.sites.rows[0]! : null;
    expect(s).toMatchObject({
      projectId: PROJECT_W2,
      name: "Old site",
      workspaceId: W,
      state: "published",
    });
  });

  it("a stranger to the space sees none of its records or sites", async () => {
    const r = await madeOnPod(STRANGER);
    expect(recordIds(r)).toEqual([]);
    // Only the site of the space they are in.
    expect(siteIds(r)).toEqual([SITE_X]);
  });

  it("a pod admin, as a person, sees every record and every site", async () => {
    const r = await madeOnPod(ADMIN);
    expect(recordIds(r)).toEqual([R_LIVE]);
    expect(siteIds(r)).toEqual([SITE_OPEN, SITE_X].sort());
  });

  it("the same admin through an agent credential is floored like anyone", async () => {
    const r = await madeOnPod(ADMIN, AGENT);
    expect(recordIds(r)).toEqual([]);
    expect(siteIds(r)).toEqual([]);
  });

  it("once a record names a site, the site leaves the unrecorded list", async () => {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, status, status_category) values ($1,$2,$3,'app','Old site',$4::jsonb,'draft','open')`,
      [id, OWNER, W, JSON.stringify({ appType: "site", siteId: SITE_OPEN })]
    );
    const r = await madeOnPod(MEMBER);
    expect(recordIds(r)).toEqual([R_LIVE, id].sort());
    expect(siteIds(r)).toEqual([]);
  });
});

/**
 * Made BY you and connected by you, on the founder's real shape (live pod,
 * 8 Dec 2026): the apps he made are pod-app connections he signed in to (one
 * of them twice), plus a key app he registered; no app record names any of
 * them yet. A member signing in to the same app writes the same kind of row,
 * so a connection is only ever an OFFER to record, never "made".
 */
describe("apps.madeOnPod — mine and the offers to record", () => {
  const app = (
    owner: string,
    name: string,
    mode: "oauth" | "specific",
    clientId: string | null,
    extra: { revoked?: boolean; redirect?: string } = {}
  ) =>
    q(
      `insert into apps (id, owner_user_id, public_id, name, mode, oauth_client_id, redirect_uris, revoked_at) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        randomUUID(),
        owner,
        `app_${randomUUID()}`,
        name,
        mode,
        clientId,
        extra.redirect ? [extra.redirect] : [],
        extra.revoked ? new Date() : null,
      ]
    );

  beforeAll(async () => {
    const doc = (host: string) =>
      `https://${host}/.well-known/synap-client.json`;
    await app(
      OWNER,
      "Content Studio (content-studio.example)",
      "oauth",
      doc("content-studio.example")
    );
    await app(OWNER, "Chat (chat.example)", "oauth", doc("chat.example"));
    // Signed in twice to one host: one offer.
    await app(OWNER, "Chat (chat.example) ", "oauth", doc("chat.example"));
    // Already recorded: R_LIVE's address is https://portfolio.example.
    await app(
      OWNER,
      "Portfolio (portfolio.example)",
      "oauth",
      doc("portfolio.example")
    );
    await app(OWNER, "Old tool", "oauth", doc("old.example"), {
      revoked: true,
    });
    await app(OWNER, "intake", "specific", null, {
      redirect: "https://intake.example/callback",
    });
    // The member signed in to the same Chat: theirs to record, not the owner's.
    await app(MEMBER, "Chat (chat.example)", "oauth", doc("chat.example"));
  });

  const offers = (r: MadeOnPod) =>
    r.claimable.status === "ok"
      ? r.claimable.rows.map((x) => `${x.via}:${x.name}@${x.address}`).sort()
      : null;

  it("offers the owner each live connection no record of theirs names, once per host", async () => {
    const r = await madeOnPod(OWNER);
    expect(offers(r)).toEqual(
      [
        "pod-app:Content Studio@https://content-studio.example",
        "pod-app:Chat@https://chat.example",
        "key:intake@https://intake.example",
      ].sort()
    );
    // What the click writes: a live private app at its address, no space.
    const studio =
      r.claimable.status === "ok"
        ? r.claimable.rows.find((x) => x.name === "Content Studio")
        : undefined;
    expect(studio?.record).toEqual({
      profileSlug: "app",
      title: "Content Studio",
      properties: {
        appType: "private-app",
        appStatus: "live",
        address: "https://content-studio.example",
      },
    });
  });

  it("marks the owner's record and site as theirs, and nobody else's", async () => {
    const mineOf = (r: MadeOnPod) =>
      r.records.status === "ok"
        ? r.records.rows.filter((x) => x.mine).map((x) => x.id)
        : null;
    expect(mineOf(await madeOnPod(OWNER))).toContain(R_LIVE);
    expect(mineOf(await madeOnPod(MEMBER))).toEqual([]);
    const sitesMine = (r: MadeOnPod) =>
      r.sites.status === "ok" ? r.sites.rows.map((s) => s.mine) : null;
    expect(sitesMine(await madeOnPod(STRANGER))).toEqual([true]);
    expect(sitesMine(await madeOnPod(ADMIN))).toEqual([false]);
  });

  it("a member is offered only their own connections, never the owner's", async () => {
    const r = await madeOnPod(MEMBER);
    expect(offers(r)).toEqual(["pod-app:Chat@https://chat.example"]);
  });

  it("an agent credential is offered nothing and owns nothing", async () => {
    const r = await madeOnPod(OWNER, AGENT);
    expect(offers(r)).toEqual([]);
  });

  it("once the owner records an app, its offer leaves (the member's stays)", async () => {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, status, status_category) values ($1,$2,null,'app','Chat',$3::jsonb,'live','done')`,
      [
        randomUUID(),
        OWNER,
        JSON.stringify({
          appType: "private-app",
          address: "https://chat.example",
        }),
      ]
    );
    expect(offers(await madeOnPod(OWNER))).toEqual(
      [
        "pod-app:Content Studio@https://content-studio.example",
        "key:intake@https://intake.example",
      ].sort()
    );
    expect(offers(await madeOnPod(MEMBER))).toEqual([
      "pod-app:Chat@https://chat.example",
    ]);
  });
});
