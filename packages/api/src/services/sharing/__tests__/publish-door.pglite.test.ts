/**
 * The PUBLISH door, end to end on PGlite.
 *
 * Driven through the REAL `shares` tRPC router (publish / unpublish), the REAL
 * Hub REST `/shares/publish` route, the REAL publish core, the REAL
 * `share/create` approval executor, the REAL 0276 constraints +
 * revoke-is-permanent trigger — and read back through the REAL public read route
 * `GET /public/shares/:token`. Nothing between the owner's click and the served
 * bytes is hand-built.
 *
 * THE GATE is the same thin adapter as `share-doors.pglite.test.ts`: an agent
 * goes through the REAL `resolveAgentGovernanceDecision` against stored
 * `governance_rules`; a human is granted (the production gate's non-agent path).
 * What this cannot see: the gate's own proposal insert / notifications,
 * production Postgres, object-storage checkpoints (every version is inline).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  gateCalls: [] as Array<Record<string, unknown>>,
  /** Called when a page's declared read runs, before it does. */
  onRead: null as null | (() => Promise<void>),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => undefined },
  };
});
vi.mock("../../../utils/permission-check.js", async () => {
  const { resolveAgentGovernanceDecision } =
    await import("@synap/database/agent-governance");
  return {
    checkPermissionOrPropose: vi.fn(async (opts: Record<string, unknown>) => {
      h.gateCalls.push(opts);
      const agentUserId = opts.agentUserId as string | undefined;
      if (!agentUserId) return { granted: true };
      const gov = await resolveAgentGovernanceDecision({
        db: h.db as never,
        agentUserId,
        workspaceId: opts.workspaceId as string,
        subjectType: opts.subjectType as string,
        action: opts.action as string,
        preferAgentMetadataAutoApproveFor: true,
      } as never);
      if (gov.decision === "execute") return { granted: true };
      if (gov.decision === "deny") return { denied: true, reason: gov.reason };
      return {
        granted: false,
        proposalId: randomUUID(),
        proposalType: `${opts.subjectType}.${opts.action}`,
        summary: "",
        reasoning: "",
        reviewPath: "",
        reviewUrl: "",
        reasonCode: gov.decision === "propose" ? gov.reasonCode : undefined,
      };
    }),
    previewPermissionDecision: vi.fn(),
    proposedMessageFor: vi.fn(() => "proposed"),
  };
});
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../surfaces/frame-read.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../surfaces/frame-read.js")>();
  return {
    ...real,
    frameRead: async (...args: Parameters<typeof real.frameRead>) => {
      await h.onRead?.();
      return real.frameRead(...args);
    },
  };
});
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { sharesRouter } from "../../../routers/shares.js";
import { registerPublicSharesRoutes } from "../../../routers/hub-protocol/rest/public-shares.js";
import { registerSharesRoutes } from "../../../routers/hub-protocol/rest/shares.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { PUBLIC_NOT_FOUND_BODY } from "../public-read.js";

// ── Principals / fixtures ──
const A = randomUUID(); // owner of W; human
const AG = randomUUID(); // agent acting for A
const R = randomUUID(); // a person with no access to W
const W = randomUUID();
const EP = randomUUID(); // the record published by the owner
const DP = randomUUID(); // its document
const V1 = randomUUID(); // older checkpoint
const V2 = randomUUID(); // LATEST checkpoint → the pin
const U = randomUUID(); // an unshared entity referenced by EP's properties
const E_AG = randomUUID(); // the record the agent publishes
const E_REST = randomUUID(); // the record published over Hub REST
// A VIEW whose id ALSO names a live document (EP's): the discriminating input
// for "only records are publishable" — without the kind check the lookup would
// resolve it as that document's entity and reach the policy (a FORBIDDEN, not
// the BAD_REQUEST this refusal owes). A fresh id would 404 either way.
const VIEW = DP;

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      !c.primary && c.hasDefault
        ? type.startsWith("timestamp")
          ? " default now()"
          : type === "uuid"
            ? " default gen_random_uuid()"
            : ""
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const human = (userId: string) =>
  sharesRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);
const agent = sharesRouter.createCaller({
  authenticated: true,
  userId: A,
  agentUserId: AG,
  keyType: "agent",
  workspaceId: null,
} as never);

async function errOf(p: Promise<unknown>) {
  try {
    await p;
    return null;
  } catch (err) {
    const e = err as { code?: string; message?: string };
    return { code: e.code, message: e.message };
  }
}

// The REAL public read route.
const publicApp = new OpenAPIHono();
registerPublicSharesRoutes(publicApp as never);
async function readPublic(token: string) {
  const res = await publicApp.request(`/public/shares/${token}`);
  return { status: res.status, body: (await res.json()) as any };
}

// The REAL Hub REST share routes, behind a stand-in for the auth middleware.
function hubApp(ctx: Record<string, unknown>) {
  const app = new OpenAPIHono();
  app.use("/*", async (c, next) => {
    for (const [k, v] of Object.entries(ctx)) c.set(k as never, v as never);
    await next();
  });
  registerSharesRoutes(app as never);
  return app;
}

// `setPolicy` takes a COMPLETE document: the code default for every
// kind, with the entity public cell opened below.
const DEFAULT_KIND = {
  guest: { read: "direct" as const, create: "proposal" as const },
  link: { read: "direct" as const, create: "proposal" as const },
  public: { read: "denied" as const, create: "denied" as const, fields: [] },
};
const ALLOW_ENTITY_PUBLIC = {
  version: 1 as const,
  kinds: {
    document: DEFAULT_KIND,
    view: DEFAULT_KIND,
    project: DEFAULT_KIND,
    entity: {
      guest: DEFAULT_KIND.guest,
      link: DEFAULT_KIND.link,
      public: {
        read: "direct" as const,
        create: "denied" as const,
        // `secretNote` is deliberately NOT here; `ownerId` / `related` /
        // `nested` are, to prove the snapshot re-filters identity, ids and
        // non-scalars even when an owner allowlists them.
        fields: [
          "title",
          "tagline",
          "price",
          "live",
          "ownerId",
          "related",
          "nested",
        ],
      },
    },
  },
};

// Urls minted by earlier tests (a republish keeps the url and returns no token).
let agToken = "";
let restToken = "";

async function publicRow(entityId: string) {
  const { rows } = await q<Record<string, any>>(
    `select * from resource_shares where resource_id=$1 and audience='public' order by created_at`,
    [entityId]
  );
  return rows;
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  const here = path.dirname(fileURLToPath(import.meta.url));
  // 0336 replaces 0276's one-live-public-row index with a standalone-only one,
  // so a record can also be a site member (the T14 case below).
  for (const m of [
    "0276_exposure_substrate.sql",
    "0336_site_collections.sql",
  ]) {
    await h.client!.exec(
      readFileSync(
        path.resolve(here, `../../../../../database/migrations/${m}`),
        "utf8"
      )
    );
  }
  for (const u of [A, R]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      u,
      `${u}@example.test`,
    ]);
  }
  await q(
    `insert into users (id, email, user_type, agent_metadata) values ($1,$2,'agent','{}'::jsonb)`,
    [AG, `${AG}@agents.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [W, A]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$2,$5,'editor')`,
    [randomUUID(), W, A, randomUUID(), AG]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), A]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision) values ($1,$2,$3,'Doc','markdown',2,2)`,
    [DP, A, W]
  );
  await q(
    `insert into document_versions (id, document_id, version, content, author, author_id, created_at) values
       ($1,$3,1,'old body','human',$4, now() - interval '1 day'),
       ($2,$3,2,'# Body v2','human',$4, now())`,
    [V1, V2, DP, A]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, title, document_id, properties) values ($1,$2,$3,'Launch plan',$4,$5::jsonb)`,
    [
      EP,
      A,
      W,
      DP,
      JSON.stringify({
        tagline: "Hello",
        price: 42,
        live: true,
        secretNote: "do not publish",
        ownerId: "someone-internal",
        related: U,
        nested: { a: 1 },
      }),
    ]
  );
  for (const id of [U, E_AG, E_REST]) {
    await q(
      `insert into entities (id, user_id, workspace_id, title, properties) values ($1,$2,$3,'Other','{"tagline":"agent"}'::jsonb)`,
      [id, A, W]
    );
  }
  await q(
    `insert into views (id, workspace_id, user_id, name, type, category, metadata) values ($1,$2,$3,'v','table','structured','{}'::jsonb)`,
    [VIEW, W, A]
  );
}, 120_000);

describe("policy: the default denies public, and the owner's policy is enforced", () => {
  it("publish is REFUSED while the workspace policy denies public (the default)", async () => {
    const e = await errOf(
      human(A).publish({ resourceType: "entity", resourceId: EP })
    );
    expect(e?.code).toBe("FORBIDDEN");
    expect(await publicRow(EP)).toHaveLength(0);
  });

  it("allowing entities does not allow documents (per-kind policy)", async () => {
    await human(A).setPolicy({ workspaceId: W, policy: ALLOW_ENTITY_PUBLIC });
    const e = await errOf(
      human(A).publish({ resourceType: "document", resourceId: DP })
    );
    expect(e?.code).toBe("FORBIDDEN");
    expect(await publicRow(EP)).toHaveLength(0);
  });

  it("a view is not publishable; a stranger cannot publish; an unattributed key cannot", async () => {
    const viewErr = await errOf(
      human(A).publish({ resourceType: "view", resourceId: VIEW })
    );
    expect(viewErr?.code).toBe("BAD_REQUEST");
    expect(viewErr?.message).toMatch(/views and projects/);
    expect(
      (
        await errOf(
          human(R).publish({ resourceType: "entity", resourceId: EP })
        )
      )?.code
    ).toBe("FORBIDDEN");
    const bare = sharesRouter.createCaller({
      authenticated: true,
      userId: A,
      keyType: "user_pat",
      workspaceId: null,
    } as never);
    expect(
      (await errOf(bare.publish({ resourceType: "entity", resourceId: EP })))
        ?.code
    ).toBe("FORBIDDEN");
    expect(await publicRow(EP)).toHaveLength(0);
  });
});

describe("the owner publishes DIRECTLY and the W3 read serves the SNAPSHOT", () => {
  let token = "";

  it("publish → published, token returned ONCE, row = public/published/pinned/snapshot", async () => {
    const res = await human(A).publish({
      resourceType: "entity",
      resourceId: EP,
    });
    if (res.status === "proposed") throw new Error("unreachable");
    expect(res.status).toBe("published");
    expect(typeof res.token).toBe("string");
    token = res.token!;
    expect(res.publishedFields.sort()).toEqual([
      "live",
      "price",
      "tagline",
      "title",
    ]);
    expect(h.gateCalls.at(-1)).toMatchObject({
      subjectType: "share",
      action: "create",
      workspaceId: W,
    });
    const rows = await publicRow(EP);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({
      audience: "public",
      state: "published",
      anchor_project_id: null,
      published_document_version_id: V2,
      public_token: null,
      token_hash: createHash("sha256").update(token, "utf8").digest("hex"),
    });
    expect(row.published_at).toBeTruthy();
    // EXACTLY the allowlisted scalar keys: no secretNote (not allowlisted), no
    // ownerId (identity), no related (an id), no nested (not a scalar).
    expect(row.published_properties).toEqual({
      title: "Launch plan",
      tagline: "Hello",
      price: 42,
      live: true,
    });
  });

  it("GET /public/shares/:token serves the snapshot + the pinned body", async () => {
    const { status, body } = await readPublic(token);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      resourceType: "entity",
      title: "Launch plan",
      properties: { tagline: "Hello", price: 42, live: true },
      body: { format: "markdown", content: "# Body v2" },
    });
    expect(JSON.stringify(body)).not.toContain("do not publish");
    expect(JSON.stringify(body)).not.toContain(U);
  });

  it("a later edit of the live record does NOT publish itself", async () => {
    await q(
      `update entities set properties = jsonb_set(properties, '{tagline}', '"Changed"') where id=$1`,
      [EP]
    );
    expect((await readPublic(token)).body.properties.tagline).toBe("Hello");
  });

  it("re-publishing takes a NEW snapshot at the SAME url, without re-minting", async () => {
    const res = await human(A).publish({
      resourceType: "entity",
      resourceId: EP,
    });
    if (res.status === "proposed") throw new Error("unreachable");
    expect(res.status).toBe("republished");
    expect("token" in res).toBe(false);
    expect(res.hasToken).toBe(true);
    expect((await readPublic(token)).body.properties.tagline).toBe("Changed");
    expect(await publicRow(EP)).toHaveLength(1);
  });

  it("unpublish → back to draft, and the url answers the UNIFORM 404", async () => {
    const res = await human(A).unpublish({
      resourceType: "entity",
      resourceId: EP,
    });
    expect(res.status).toBe("unpublished");
    const rows = await publicRow(EP);
    expect(rows[0]!.state).toBe("draft");
    const miss = await readPublic(token);
    const unknown = await readPublic("tok-never-minted-" + "z".repeat(30));
    expect(miss.status).toBe(404);
    expect(miss).toEqual(unknown);
    expect(miss.body).toEqual(PUBLIC_NOT_FOUND_BODY);
    // idempotent
    expect(
      (await human(A).unpublish({ resourceType: "entity", resourceId: EP }))
        .status
    ).toBe("none");
  });

  it("publishing again restores the SAME url (the token was kept)", async () => {
    const res = await human(A).publish({
      resourceType: "entity",
      resourceId: EP,
    });
    if (res.status === "proposed") throw new Error("unreachable");
    expect(res.status).toBe("published");
    expect("token" in res).toBe(false);
    expect((await readPublic(token)).status).toBe(200);
  });

  it("listShares reports the publication from ANY session: live, keys only, never a hash", async () => {
    const list = await human(A).listShares({
      resourceType: "entity",
      resourceId: EP,
    });
    expect(list.publications).toHaveLength(1);
    const pub = list.publications[0]!;
    expect(pub).toMatchObject({
      resourceType: "entity",
      resourceId: EP,
      state: "published",
      revokedAt: null,
      hasToken: true,
      live: true,
      tokenPrefix: token.slice(0, 6),
    });
    expect(pub.publishedAt).toBeTruthy();
    expect(pub.publishedFields.sort()).toEqual([
      "live",
      "price",
      "tagline",
      "title",
    ]);
    // Never the token, its hash, or a snapshot VALUE.
    const wire = JSON.stringify(list);
    expect(wire).not.toContain(token);
    expect(wire).not.toContain(
      createHash("sha256").update(token, "utf8").digest("hex")
    );
    expect(wire).not.toContain("Changed");
    expect(Object.keys(pub)).not.toContain("tokenHash");
    expect(Object.keys(pub)).not.toContain("publishedProperties");
    // …and the document names the same publication (a document follows its entity).
    const viaDoc = await human(A).listShares({
      resourceType: "document",
      resourceId: DP,
    });
    expect(viaDoc.publications.map((p) => p.id)).toEqual([pub.id]);
    // A stranger cannot list it.
    expect(
      (
        await errOf(
          human(R).listShares({ resourceType: "entity", resourceId: EP })
        )
      )?.code
    ).toBe("FORBIDDEN");
  });

  it("`live` is false for a revoked row even when its state still reads 'published' (legacy raw revoke)", async () => {
    // The discriminating input for the revokedAt half of `live`: the door
    // drafts on revoke, but a row revoked at the table keeps state='published'.
    await q(
      `insert into resource_shares (resource_type, resource_id, workspace_id, audience, state, published_at, published_properties, token_hash, token_prefix, revoked_at, revoked_by, created_by, permissions)
       values ('entity',$1,$2,'public','published',now(),'{}'::jsonb,$3,'legacy',now(),$4,$4,'{"read":true}'::jsonb)`,
      [U, W, "f".repeat(64), A]
    );
    const [pub] = (
      await human(A).listShares({ resourceType: "entity", resourceId: U })
    ).publications;
    expect(pub).toMatchObject({
      state: "published",
      hasToken: true,
      live: false,
    });
    expect(pub!.revokedAt).toBeTruthy();
  });

  it("REVOKED stays 404: revokePublication is permanent; unpublish/publish never un-revoke; a new publication gets a NEW url", async () => {
    const [row] = await publicRow(EP);
    const res = await human(A).revokePublication({
      resourceType: "entity",
      resourceId: EP,
    });
    expect(res).toEqual({ status: "revoked", shareId: row!.id });
    const [frozen] = await publicRow(EP);
    expect(frozen!.revoked_at).toBeTruthy();
    expect(frozen!.revoked_by).toBe(A);
    expect(frozen!.state).toBe("draft");
    // The public read answers the UNIFORM 404 — identical to a never-minted token.
    const miss = await readPublic(token);
    expect(miss.status).toBe(404);
    expect(miss).toEqual(
      await readPublic("tok-never-minted-" + "q".repeat(30))
    );
    // Listed as revoked, not live.
    const listed = (
      await human(A).listShares({ resourceType: "entity", resourceId: EP })
    ).publications.find((p) => p.id === row!.id)!;
    expect(listed).toMatchObject({ live: false, state: "draft" });
    expect(listed.revokedAt).toBeTruthy();
    // Idempotent.
    expect(
      await human(A).revokePublication({
        resourceType: "entity",
        resourceId: EP,
      })
    ).toEqual({ status: "none" });
    // Un-revoke is impossible, even at the row (0276 trigger).
    const unrevoke = await q(
      `update resource_shares set revoked_at = null, state='published' where id=$1`,
      [row!.id]
    ).then(
      () => null,
      (e: Error) => e.message
    );
    expect(unrevoke).toMatch(/revocation is permanent/);
    expect((await readPublic(token)).status).toBe(404);
    expect(
      (await human(A).unpublish({ resourceType: "entity", resourceId: EP }))
        .status
    ).toBe("none");
    const again = await human(A).publish({
      resourceType: "entity",
      resourceId: EP,
    });
    if (again.status === "proposed") throw new Error("unreachable");
    expect(again.status).toBe("published");
    expect(again.shareId).not.toBe(row!.id);
    expect(typeof again.token).toBe("string");
    expect(again.token).not.toBe(token);
    // The old url stays dead; the old row is untouched (still revoked, still published-state frozen).
    expect((await readPublic(token)).status).toBe(404);
    const [old] = (await publicRow(EP)).filter((r) => r.id === row!.id);
    expect(old!.revoked_at).toBeTruthy();
    expect((await readPublic(again.token!)).status).toBe(200);
  });
});

describe("an AGENT's publish is ALWAYS a proposal — even under widening rules", () => {
  it("agent publish → proposal, no row, even with `*` / `share.create` rules seeded", async () => {
    for (const [pattern, principal] of [
      ["*", "any"],
      ["share.create", "agent"],
      ["entity.*", "agent"],
    ] as const) {
      await q(
        `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
         values ($1,$2,$3,'workspace',$4,'action',$5,'auto','test')`,
        [randomUUID(), principal, principal === "agent" ? AG : null, W, pattern]
      );
    }
    const res = await agent.publish({
      resourceType: "entity",
      resourceId: E_AG,
    });
    expect(res.status).toBe("proposed");
    expect(h.gateCalls.at(-1)).toMatchObject({
      subjectType: "share",
      action: "create",
      agentUserId: AG,
      data: expect.objectContaining({ audience: "public", op: "publish" }),
    });
    expect(await publicRow(E_AG)).toHaveLength(0);
  });

  it("approval publishes through the SAME core WITHOUT a token; the owner's publish then mints it", async () => {
    const res = await agent.publish({
      resourceType: "entity",
      resourceId: E_AG,
    });
    expect(res.status).toBe("proposed");
    const payload = h.gateCalls.at(-1)!.data as Record<string, unknown>;
    const proposalId = randomUUID();
    const exec = proposalExecRegistry.resolve("share/create", "create");
    expect(exec?.key).toBe("share/create");
    const out = await exec!.execute({
      proposal: {
        id: proposalId,
        targetType: "share",
        proposalType: "create",
        data: { data: payload },
        subjectUserId: A,
        agentUserId: AG,
        workspaceId: W,
      },
      userId: A,
      input: { proposalId },
      deps: { emitProposalReviewed: vi.fn(), reportProposalOutcome: vi.fn() },
    } as never);
    expect(out).toMatchObject({
      success: true,
      effect: { applied: "verified" },
    });
    const rows = await publicRow(E_AG);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "published", token_hash: null });
    expect(rows[0]!.published_properties).toEqual({
      title: "Other",
      tagline: "agent",
    });
    const minted = await human(A).publish({
      resourceType: "entity",
      resourceId: E_AG,
    });
    if (minted.status === "proposed") throw new Error("unreachable");
    // The approved row had no url, so it was not live: this is the first time
    // the record is served (`isPublicationLive`), hence "published".
    expect(minted.status).toBe("published");
    expect(typeof minted.token).toBe("string");
    agToken = minted.token!;
    expect((await readPublic(minted.token!)).status).toBe(200);
  });

  it("unpublish is direct for an agent (it only narrows)", async () => {
    const res = await agent.unpublish({
      resourceType: "entity",
      resourceId: E_AG,
    });
    expect(res.status).toBe("unpublished");
    expect((await publicRow(E_AG))[0]!.state).toBe("draft");
  });
});

describe("an AGENT revokes a publication DIRECTLY (it only narrows)", () => {
  it("agent revokePublication → revoked with no gate call; the url is dead for good", async () => {
    const minted = await human(A).publish({
      resourceType: "entity",
      resourceId: E_AG,
    });
    if (minted.status === "proposed") throw new Error("unreachable");
    // Same url as before the agent's unpublish (the token was kept).
    expect("token" in minted).toBe(false);
    expect((await readPublic(agToken)).status).toBe(200);
    const gateBefore = h.gateCalls.length;
    const res = await agent.revokePublication({
      resourceType: "entity",
      resourceId: E_AG,
    });
    expect(res).toEqual({ status: "revoked", shareId: minted.shareId });
    expect(h.gateCalls.length).toBe(gateBefore);
    const [row] = (await publicRow(E_AG)).filter(
      (r) => r.id === minted.shareId
    );
    expect(row!.revoked_at).toBeTruthy();
    expect(row!.revoked_by).toBe(A);
    expect((await readPublic(agToken)).status).toBe(404);
    // Publishing again is a NEW row / NEW url; the revoked one stays dead.
    const again = await human(A).publish({
      resourceType: "entity",
      resourceId: E_AG,
    });
    if (again.status === "proposed") throw new Error("unreachable");
    expect(again.shareId).not.toBe(minted.shareId);
    expect(typeof again.token).toBe("string");
    expect((await readPublic(again.token!)).status).toBe(200);
    expect((await readPublic(agToken)).status).toBe(404);
  });
});

describe("Hub REST doors", () => {
  it("POST /shares/publish: an agent key gets 202 proposed; the signed-in owner gets 200 + token", async () => {
    const asAgent = hubApp({
      userId: A,
      agentUserId: AG,
      keyType: "agent",
      scopes: ["hub-protocol.write"],
    });
    const r1 = await asAgent.request("/shares/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resourceType: "entity", resourceId: E_REST }),
    });
    expect(r1.status).toBe(202);
    expect(((await r1.json()) as any).status).toBe("proposed");
    expect(await publicRow(E_REST)).toHaveLength(0);

    const asOwner = hubApp({ userId: A, scopes: ["hub-protocol.write"] });
    const r2 = await asOwner.request("/shares/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resourceType: "entity", resourceId: E_REST }),
    });
    expect(r2.status).toBe(200);
    const b2 = (await r2.json()) as any;
    expect(b2.status).toBe("published");
    restToken = b2.token;
    expect((await readPublic(b2.token)).status).toBe(200);

    const r3 = await asOwner.request("/shares/unpublish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resourceType: "entity", resourceId: E_REST }),
    });
    expect(r3.status).toBe(200);
    expect((await readPublic(b2.token)).status).toBe(404);
  });

  it("POST /shares/publication/revoke: an agent key revokes directly (200), the row is frozen", async () => {
    const asOwner = hubApp({ userId: A, scopes: ["hub-protocol.write"] });
    const pub = await asOwner.request("/shares/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resourceType: "entity", resourceId: E_REST }),
    });
    const pb = (await pub.json()) as any;
    expect(pb.status).toBe("published");
    expect((await readPublic(restToken)).status).toBe(200);
    const asAgent = hubApp({
      userId: A,
      agentUserId: AG,
      keyType: "agent",
      scopes: ["hub-protocol.write"],
    });
    const r = await asAgent.request("/shares/publication/revoke", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resourceType: "entity", resourceId: E_REST }),
    });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: "revoked", shareId: pb.shareId });
    expect((await readPublic(restToken)).status).toBe(404);
    const [row] = (await publicRow(E_REST)).filter((x) => x.id === pb.shareId);
    expect(row!.revoked_at).toBeTruthy();
  });
});

describe("an approved publication is the one that was reviewed", () => {
  const W2 = randomUUID();
  const OTHER_DOC = randomUUID();
  /** The agent's key: without one, none of its page's reads would run. */
  const KEY = randomUUID();
  /** A policy whose public fields are these. */
  const showing = (fields: string[]) => ({
    ...ALLOW_ENTITY_PUBLIC,
    kinds: {
      ...ALLOW_ENTITY_PUBLIC.kinds,
      entity: {
        ...ALLOW_ENTITY_PUBLIC.kinds.entity,
        public: { ...ALLOW_ENTITY_PUBLIC.kinds.entity.public, fields },
      },
    },
  });
  const addVersion = async (doc: string, version: number, body: string) => {
    const id = randomUUID();
    await q(
      `insert into document_versions (id, document_id, version, content, author, author_id, created_at) values ($1,$2,$3,$4,'human',$5,now())`,
      [id, doc, version, body, A]
    );
    return id;
  };

  beforeAll(async () => {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'W2',$2,'{}'::jsonb)`,
      [W2, A]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), W2, A]
    );
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision) values ($1,$2,$3,'Other','markdown',1,1)`,
      [OTHER_DOC, A, W]
    );
    await addVersion(OTHER_DOC, 1, "another body");
    await q(
      `insert into api_keys (id, user_id, key_name, key_prefix, key_hash, key_type, is_active, usage_count) values ($1,$2,'agent','synap_','h1','hub_inbound',true,0)`,
      [KEY, AG]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, created_by) values (gen_random_uuid(),$1,$2,$3,ARRAY['entity.read'],$3)`,
      [KEY, AG, A]
    );
    for (const workspaceId of [W, W2]) {
      await human(A).setPolicy({ workspaceId, policy: ALLOW_ENTITY_PUBLIC });
    }
  });

  /** An agent asks to publish a record of its own, with a page as its body. */
  const asked = async () => {
    const doc = randomUUID();
    const entity = randomUUID();
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, mime_type, metadata, current_version, content_revision) values ($1,$2,$3,'Page','html','text/html','{"reads":[]}'::jsonb,1,1)`,
      [doc, A, W]
    );
    const version = await addVersion(doc, 1, "<p>seen</p>");
    await q(
      `insert into entities (id, user_id, workspace_id, title, document_id, properties) values ($1,$2,$3,'Offer',$4,'{"tagline":"Hi","secretNote":"mine"}'::jsonb)`,
      [entity, A, W, doc]
    );
    const res = await agent.publish({
      resourceType: "entity",
      resourceId: entity,
    });
    expect(res.status).toBe("proposed");
    const payload = h.gateCalls.at(-1)!.data as Record<string, unknown>;
    return { doc, entity, version, payload };
  };
  const approve = (payload: unknown) => {
    const proposalId = randomUUID();
    return proposalExecRegistry.resolve("share/create", "create")!.execute({
      proposal: {
        id: proposalId,
        targetType: "share",
        proposalType: "create",
        data: { data: payload },
        subjectUserId: A,
        agentUserId: AG,
        apiKeyId: KEY,
        workspaceId: W,
      },
      userId: A,
      input: { proposalId },
      deps: { emitProposalReviewed: vi.fn(), reportProposalOutcome: vi.fn() },
    } as never);
  };
  const refusedAsChanged = async (payload: unknown, entity: string) => {
    expect(await errOf(approve(payload))).toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/changed since.*ask to publish it again/),
    });
    expect(await publicRow(entity)).toHaveLength(0);
  };

  it("the request says which version, which name and which fields", async () => {
    const { version, payload } = await asked();
    expect(payload).toMatchObject({
      versionId: version,
      versionNumber: 1,
      versionReleased: false,
      publicTitle: "Offer",
      publicFields: ["tagline", "title"],
    });
    expect(JSON.stringify(payload)).not.toContain("mine");
  });

  it("text saved, or released, since is not published: the version that was asked is", async () => {
    const { doc, entity, version, payload } = await asked();
    const later = await addVersion(doc, 2, "<p>never seen</p>");
    await q(`update document_versions set kind='release' where id=$1`, [later]);
    await q(`update documents set released_version_id=$2 where id=$1`, [
      doc,
      later,
    ]);
    expect(await approve(payload)).toMatchObject({ success: true });
    const [row] = await publicRow(entity);
    expect(row).toMatchObject({
      state: "published",
      published_document_version_id: version,
    });
    // By hand, the owner publishes what is there now, as before.
    await human(A).publish({ resourceType: "entity", resourceId: entity });
    expect((await publicRow(entity))[0]).toMatchObject({
      published_document_version_id: later,
    });
  });

  it("a record that had no text when it was asked publishes none", async () => {
    const entity = randomUUID();
    const doc = randomUUID();
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision) values ($1,$2,$3,'Empty','markdown',1,1)`,
      [doc, A, W]
    );
    await q(
      `insert into entities (id, user_id, workspace_id, title, document_id, properties) values ($1,$2,$3,'Bare',$4,'{}'::jsonb)`,
      [entity, A, W, doc]
    );
    await agent.publish({ resourceType: "entity", resourceId: entity });
    const payload = h.gateCalls.at(-1)!.data;
    await addVersion(doc, 1, "never seen");
    await approve(payload);
    expect((await publicRow(entity))[0]).toMatchObject({
      published_document_version_id: null,
    });
    expect(payload).toMatchObject({ versionId: null });
  });

  it.each([
    ["its name", `update entities set title='Salaries' where id=$1`],
    [
      "a public field's value",
      `update entities set properties = properties || '{"tagline":"Other"}'::jsonb where id=$1`,
    ],
    [
      "one more public field",
      `update entities set properties = properties || '{"price":9}'::jsonb where id=$1`,
    ],
    [
      "one public field fewer",
      `update entities set properties = properties - 'tagline' where id=$1`,
    ],
    ["its space", `update entities set workspace_id='${W2}' where id=$1`],
    [
      "its document",
      `update entities set document_id='${OTHER_DOC}' where id=$1`,
    ],
    [
      "the space its page reads in",
      `update documents set workspace_id='${W2}' where id=(select document_id from entities where id=$1)`,
    ],
    [
      "what its page reads",
      `update documents set metadata='{"reads":[{"op":"entities.list","params":{"profileSlug":"deal"}}]}'::jsonb where id=(select document_id from entities where id=$1)`,
    ],
    [
      "its page's reads no longer declared",
      `update documents set metadata='{}'::jsonb where id=(select document_id from entities where id=$1)`,
    ],
  ])("refuses a record that changed since: %s", async (_what, change) => {
    const { entity, payload } = await asked();
    await q(change, [entity]);
    await refusedAsChanged(payload, entity);
  });

  it("refuses when the space shows another field to the public since", async () => {
    const { entity, payload } = await asked();
    await human(A).setPolicy({
      workspaceId: W,
      policy: showing(["title", "tagline", "secretNote"]),
    });
    try {
      await refusedAsChanged(payload, entity);
    } finally {
      await human(A).setPolicy({ workspaceId: W, policy: ALLOW_ENTITY_PUBLIC });
    }
  });

  it("reads changed for the approval and put back while they run: refused, and none runs", async () => {
    const { doc, entity, payload } = await asked();
    const declare = (reads: unknown[]) =>
      q(`update documents set metadata=$2::jsonb where id=$1`, [
        doc,
        JSON.stringify({ reads }),
      ]);
    await declare([{ op: "entities.list", params: { profileSlug: "deal" } }]);
    let ran = 0;
    h.onRead = async () => {
      ran += 1;
      await declare([]);
    };
    try {
      await refusedAsChanged(payload, entity);
      expect(ran).toBe(0);
      // Not for want of a read: by hand, the same page's read runs.
      await human(A).publish({ resourceType: "entity", resourceId: entity });
      expect(ran).toBe(1);
    } finally {
      h.onRead = null;
    }
  });

  it("refuses a page whose request does not hold what it reads", async () => {
    const { entity, payload } = await asked();
    const { pageFingerprint: _gone, ...rest } = payload;
    await refusedAsChanged(rest, entity);
  });

  it("refuses when its text became a page, or stopped being one, since", async () => {
    const { doc, entity, payload } = await asked();
    await q(
      `update documents set type='markdown', mime_type='text/markdown' where id=$1`,
      [doc]
    );
    await refusedAsChanged(payload, entity);
  });

  it("refuses when the version that was asked is gone", async () => {
    const { entity, version, payload } = await asked();
    await q(`delete from document_versions where id=$1`, [version]);
    await refusedAsChanged(payload, entity);
  });

  it("a field nobody outside sees may change", async () => {
    const { entity, payload } = await asked();
    await q(
      `update entities set properties = properties || '{"secretNote":"new"}'::jsonb where id=$1`,
      [entity]
    );
    expect(await approve(payload)).toMatchObject({ success: true });
    expect(await publicRow(entity)).toHaveLength(1);
  });

  it.each(["publicationFingerprint", "versionId"])(
    "a request without its %s is refused, and says to ask again",
    async (missing) => {
      const { entity, payload } = await asked();
      const { [missing]: _gone, ...rest } = payload;
      expect(await errOf(approve(rest))).toMatchObject({
        code: "PRECONDITION_FAILED",
        message: expect.stringMatching(/ask to publish it again/),
      });
      expect(await publicRow(entity)).toHaveLength(0);
    }
  );
});

describe("tightening the policy never retracts what is already published", () => {
  const E_D8 = randomUUID();
  const E_D8_NEXT = randomUUID();
  let liveToken = "";

  beforeAll(async () => {
    for (const id of [E_D8, E_D8_NEXT]) {
      await q(
        `insert into entities (id, user_id, workspace_id, title, type, properties) values ($1,$2,$3,'Offer','note','{"tagline":"Hi"}'::jsonb)`,
        [id, A, W]
      );
    }
    await human(A).setPolicy({ workspaceId: W, policy: ALLOW_ENTITY_PUBLIC });
    const pub = await human(A).publish({
      resourceType: "entity",
      resourceId: E_D8,
    });
    if (pub.status === "proposed") throw new Error("unreachable");
    liveToken = pub.token!;
  });

  it("deny future publishing of entities: the existing page keeps serving, a NEW publish is refused", async () => {
    expect((await readPublic(liveToken)).status).toBe(200);
    const denied = {
      ...ALLOW_ENTITY_PUBLIC,
      kinds: {
        ...ALLOW_ENTITY_PUBLIC.kinds,
        entity: {
          ...ALLOW_ENTITY_PUBLIC.kinds.entity,
          public: {
            read: "denied" as const,
            create: "denied" as const,
            fields: [],
          },
        },
      },
    };
    await human(A).setPolicy({ workspaceId: W, policy: denied });
    // The ceiling bites on the NEXT write only.
    expect(
      (
        await errOf(
          human(A).publish({ resourceType: "entity", resourceId: E_D8_NEXT })
        )
      )?.code
    ).toBe("FORBIDDEN");
    // The existing row is untouched and still served.
    const read = await readPublic(liveToken);
    expect(read.status).toBe(200);
    expect(read.body.properties.tagline).toBe("Hi");
    const [row] = await publicRow(E_D8);
    expect(row!.state).toBe("published");
    expect(row!.revoked_at).toBeNull();
    // …and the owner-facing door says so, for the surface to show on Save.
    expect(await human(A).policyChangeEffect()).toEqual({
      affectsExistingShares: false,
      note: expect.stringMatching(/stay as they are/),
    });
    await human(A).setPolicy({ workspaceId: W, policy: ALLOW_ENTITY_PUBLIC });
  });

  it("a pod whose visitors share one IP: a LIVE page answers the distinct 403 until the owner opts in; misses stay 404", async () => {
    const prior = process.env.SYNAP_SHARED_CLIENT_IP;
    process.env.SYNAP_SHARED_CLIENT_IP = "true";
    try {
      const closed = await readPublic(liveToken);
      expect(closed.status).toBe(403);
      expect(closed.body).toEqual({
        error:
          "The owner has not turned on public pages and forms for this workspace.",
        code: "public_doors_disabled",
      });
      // Never used for a miss.
      expect(
        (await readPublic("tok-never-minted-" + "d".repeat(30))).status
      ).toBe(404);
      expect(
        await human(A).setPublicDoors({ workspaceId: W, enabled: true })
      ).toMatchObject({ enabled: true, sharedClientIp: true });
      expect((await readPublic(liveToken)).status).toBe(200);
    } finally {
      if (prior === undefined) delete process.env.SYNAP_SHARED_CLIENT_IP;
      else process.env.SYNAP_SHARED_CLIENT_IP = prior;
      await human(A).setPublicDoors({ workspaceId: W, enabled: null });
    }
    // No signal: served as before.
    expect((await readPublic(liveToken)).status).toBe(200);
  });
});

describe("a SITE member is not the record's standalone publication (0336, T14)", () => {
  it("publishing a record that is a site member makes a NEW standalone row; the member row is untouched", async () => {
    await human(A).setPolicy({ workspaceId: W, policy: ALLOW_ENTITY_PUBLIC });
    const entity = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, title, properties) values ($1,$2,$3,'Member record','{}'::jsonb)`,
      [entity, A, W]
    );
    const { rows: siteRow } = await q<{ id: string }>(
      `insert into resource_shares (resource_type, resource_id, workspace_id, audience, state, created_by, published_at, published_properties, site_config, token_hash, token_prefix)
       values ('project', $1, $2, 'public', 'published', $3, now(), '{}'::jsonb, '{"version":1,"collections":{}}'::jsonb, 'site-token-hash', 'sitetk') returning id`,
      [randomUUID(), W, A]
    );
    const siteId = siteRow[0]!.id;
    const { rows: memberRow } = await q<{ id: string }>(
      `insert into resource_shares (resource_type, resource_id, workspace_id, audience, state, created_by, published_at, published_properties, site_share_id, published_collection, public_id)
       values ('entity', $1, $2, 'public', 'published', $3, now() - interval '1 day', '{"title":"old snapshot"}'::jsonb, $4, 'paper', 'p_0123456789abcdef') returning id`,
      [entity, W, A, siteId]
    );
    const memberId = memberRow[0]!.id;

    const res = await human(A).publish({
      resourceType: "entity",
      resourceId: entity,
    });
    if (res.status === "proposed") throw new Error("unreachable");
    expect(res.status).toBe("published");
    expect(typeof res.token).toBe("string");
    expect(res.shareId).not.toBe(memberId);

    const rows = await publicRow(entity);
    expect(rows).toHaveLength(2);
    const member = rows.find((r) => r.id === memberId)!;
    const standalone = rows.find((r) => r.id !== memberId)!;
    expect(member).toMatchObject({
      site_share_id: siteId,
      token_hash: null,
      public_id: "p_0123456789abcdef",
      published_properties: { title: "old snapshot" },
    });
    expect(standalone).toMatchObject({
      site_share_id: null,
      state: "published",
      token_hash: createHash("sha256").update(res.token!, "utf8").digest("hex"),
      published_properties: { title: "Member record" },
    });
  });
});

describe("the PAGE a person opens (SYNAP_SHARE_PAGE_URL)", () => {
  const E_PAGE = randomUUID();
  const E_NOPAGE = randomUUID();
  const E_REST_PAGE = randomUUID();

  beforeAll(async () => {
    for (const id of [E_PAGE, E_NOPAGE, E_REST_PAGE]) {
      await q(
        `insert into entities (id, user_id, workspace_id, title, type, properties) values ($1,$2,$3,'Estimate','note','{}'::jsonb)`,
        [id, A, W]
      );
    }
    await human(A).setPolicy({ workspaceId: W, policy: ALLOW_ENTITY_PUBLIC });
  });

  // With no `PUBLIC_URL` the pod's own console is no page either
  // (`sharePageBase`; the console fallback is `deep-links.share-page.test.ts`
  // and `public-copy.pglite.test.ts`): these rows are about the showcase.
  async function withPage<T>(value: string | undefined, run: () => Promise<T>) {
    const prior = process.env.SYNAP_SHARE_PAGE_URL;
    const priorPublic = process.env.PUBLIC_URL;
    delete process.env.PUBLIC_URL;
    if (value === undefined) delete process.env.SYNAP_SHARE_PAGE_URL;
    else process.env.SYNAP_SHARE_PAGE_URL = value;
    try {
      return await run();
    } finally {
      if (prior === undefined) delete process.env.SYNAP_SHARE_PAGE_URL;
      else process.env.SYNAP_SHARE_PAGE_URL = prior;
      if (priorPublic !== undefined) process.env.PUBLIC_URL = priorPublic;
    }
  }

  it("a minted token comes with `<page>/d/<token>`; the listing says the pod has a page; a republish has no token, so no page url", async () => {
    await withPage("https://share.example.com/", async () => {
      const pub = await human(A).publish({
        resourceType: "entity",
        resourceId: E_PAGE,
      });
      if (pub.status === "proposed") throw new Error("unreachable");
      expect(pub.token).toEqual(expect.any(String));
      expect(pub.pageUrl).toBe(
        `https://share.example.com/d/${encodeURIComponent(pub.token!)}`
      );
      // The page reads the same public door the token opens.
      expect((await readPublic(pub.token!)).status).toBe(200);
      const list = await human(A).listShares({
        resourceType: "entity",
        resourceId: E_PAGE,
      });
      expect(list.publicPage).toBe(true);
      const again = await human(A).publish({
        resourceType: "entity",
        resourceId: E_PAGE,
      });
      if (again.status === "proposed") throw new Error("unreachable");
      expect(again.token).toBeUndefined();
      expect(again.pageUrl).toBeUndefined();
    });
  });

  it("no page configured (unset, or not an http(s) url): a token, no page url, and the listing says so", async () => {
    for (const value of [undefined, "", "share.example.com", "ftp://x.y"]) {
      await withPage(value, async () => {
        expect(
          (
            await human(A).listShares({
              resourceType: "entity",
              resourceId: E_PAGE,
            })
          ).publicPage
        ).toBe(false);
      });
    }
    await withPage(undefined, async () => {
      const pub = await human(A).publish({
        resourceType: "entity",
        resourceId: E_NOPAGE,
      });
      if (pub.status === "proposed") throw new Error("unreachable");
      expect(pub.token).toEqual(expect.any(String));
      expect(pub).not.toHaveProperty("pageUrl");
    });
  });

  it("POST /shares/publish carries the page url too", async () => {
    await withPage("https://share.example.com/sub", async () => {
      const asOwner = hubApp({ userId: A, scopes: ["hub-protocol.write"] });
      const r = await asOwner.request("/shares/publish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          resourceType: "entity",
          resourceId: E_REST_PAGE,
        }),
      });
      expect(r.status).toBe(200);
      const b = (await r.json()) as any;
      expect(b.pageUrl).toBe(
        `https://share.example.com/sub/d/${encodeURIComponent(b.token)}`
      );
    });
  });
});

describe("a publish pins the RELEASE, not the latest draft (versions plan b24e4f1a, slice 5)", () => {
  async function seedRecord(title: string) {
    const doc = randomUUID();
    const entity = randomUUID();
    const draft1 = randomUUID();
    const rel1 = randomUUID();
    const draft3 = randomUUID();
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision) values ($1,$2,$3,$4,'markdown',3,3)`,
      [doc, A, W, title]
    );
    await q(
      `insert into document_versions (id, document_id, version, content, author, author_id, created_at, kind, release_number, released_by, released_at) values
         ($1,$4,1,'# draft one','human',$5, now() - interval '3 days', null, null, null, null),
         ($2,$4,2,'# the release','human',$5, now() - interval '2 days', 'release', 1, $5, now() - interval '2 days'),
         ($3,$4,3,'# newer draft','human',$5, now(), null, null, null, null)`,
      [draft1, rel1, draft3, doc, A]
    );
    await q(
      `insert into entities (id, user_id, workspace_id, title, document_id, properties) values ($1,$2,$3,$4,$5,'{}'::jsonb)`,
      [entity, A, W, title, doc]
    );
    return { doc, entity, draft1, rel1, draft3 };
  }
  const publish = async (entity: string) => {
    await human(A).setPolicy({ workspaceId: W, policy: ALLOW_ENTITY_PUBLIC });
    const res = await human(A).publish({
      resourceType: "entity",
      resourceId: entity,
    });
    if (res.status === "proposed") throw new Error("unreachable");
    return res;
  };

  it("a released document pins its release; the public copy serves the release body, not the newer draft", async () => {
    const s = await seedRecord("Released doc");
    await q(`update documents set released_version_id=$1 where id=$2`, [
      s.rel1,
      s.doc,
    ]);
    const res = await publish(s.entity);
    expect((await publicRow(s.entity))[0]).toMatchObject({
      published_document_version_id: s.rel1,
    });
    const { status, body } = await readPublic(res.token!);
    expect(status).toBe(200);
    expect(body.body).toMatchObject({
      format: "markdown",
      content: "# the release",
    });
  });

  it("drafts that continue after the publish do not move the pin; the next release + republish does (one pin column)", async () => {
    const s = await seedRecord("Drifting doc");
    await q(`update documents set released_version_id=$1 where id=$2`, [
      s.rel1,
      s.doc,
    ]);
    const first = await publish(s.entity);
    // A newer draft lands and a second release is promoted.
    const rel2 = randomUUID();
    await q(
      `insert into document_versions (id, document_id, version, content, author, author_id, created_at, kind, release_number, released_by, released_at) values
         ($1,$2,4,'# second release','human',$3, now(), 'release', 2, $3, now())`,
      [rel2, s.doc, A]
    );
    await q(`update documents set released_version_id=$1 where id=$2`, [
      rel2,
      s.doc,
    ]);
    // Superseded, not moved: the pin stays on release 1 until a publish.
    expect((await readPublic(first.token!)).body.body.content).toBe(
      "# the release"
    );
    const again = await publish(s.entity);
    expect(again.status).toBe("republished");
    expect((await publicRow(s.entity))[0]).toMatchObject({
      published_document_version_id: rel2,
    });
    expect((await readPublic(first.token!)).body.body.content).toBe(
      "# second release"
    );
  });

  it("a document never released keeps the latest checkpoint (unchanged behaviour)", async () => {
    const s = await seedRecord("Never released");
    await publish(s.entity);
    expect((await publicRow(s.entity))[0]).toMatchObject({
      published_document_version_id: s.draft3,
    });
  });

  it("a release pointer naming ANOTHER document's release (or a draft) is never pinned: falls back to the latest checkpoint", async () => {
    const mine = await seedRecord("Mine");
    const other = await seedRecord("Other");
    await q(`update documents set released_version_id=$1 where id=$2`, [
      other.rel1,
      mine.doc,
    ]);
    await publish(mine.entity);
    expect((await publicRow(mine.entity))[0]).toMatchObject({
      published_document_version_id: mine.draft3,
    });
    const draftPointer = await seedRecord("Draft pointer");
    await q(`update documents set released_version_id=$1 where id=$2`, [
      draftPointer.draft1,
      draftPointer.doc,
    ]);
    await publish(draftPointer.entity);
    expect((await publicRow(draftPointer.entity))[0]).toMatchObject({
      published_document_version_id: draftPointer.draft3,
    });
  });
});

// Run beside the rules taken out; not kept.
