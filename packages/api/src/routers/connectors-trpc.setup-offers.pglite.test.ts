/**
 * `connectors.setupOffers` through the real procedure on real Postgres
 * (PGlite): what could be switched on for a person once they connect a tool.
 *
 * Stubbed: the catalog read (a switch makes it fail), the broker, the guards.
 * NOT COVERED: a third-party marketplace source.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.CONTROL_PLANE_URL = "https://cp.test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    },
    db: null as unknown,
    catalogFails: false,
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
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock(
  "../services/capabilities/catalog-cache-query.js",
  async (importOriginal) => {
    const actual = await importOriginal<{
      queryCatalogCache: (o?: unknown) => Promise<unknown>;
    }>();
    return {
      ...actual,
      queryCatalogCache: async (o?: unknown) => {
        if (h.catalogFails) throw new Error("catalog down");
        return actual.queryCatalogCache(o);
      },
    };
  }
);
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { connectorsRouter } from "./connectors-trpc.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";

const q = (text: string, params?: unknown[]) => h.client!.query(text, params);
const MEMBER = randomUUID();
const TOOL = randomUUID();
const CAP = randomUUID();

const offers = (input: { toolId?: string; provider?: string }) =>
  connectorsRouter
    .createCaller({ authenticated: true, userId: MEMBER } as unknown as Context)
    .setupOffers(input);

const flow = (verbId: string) =>
  JSON.stringify({
    nodes: [{ id: "n1", type: "capability", data: { verbId } }],
    edges: [],
  });
const automation = (name: string, status: string, verbId: string) =>
  q(
    `insert into automations (id, name, status, flow_definition) values ($1,$2,$3,$4::jsonb)`,
    [randomUUID(), name, status, flow(verbId)]
  );
const playbook = (
  name: string,
  cols: { tools?: unknown; stages?: unknown; requires?: unknown },
  status = "draft"
) =>
  q(
    `insert into playbooks (id, name, status, tools, stages, requires, created_by)
     values ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7)`,
    [
      randomUUID(),
      name,
      status,
      JSON.stringify(cols.tools ?? []),
      JSON.stringify(cols.stages ?? []),
      JSON.stringify(cols.requires ?? []),
      MEMBER,
    ]
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, $1 || '@x.test')`, [
    MEMBER,
  ]);
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [MEMBER]
  );
}, 120_000);

beforeEach(async () => {
  h.catalogFails = false;
  // Several statements: `exec` (a prepared `query` takes exactly one).
  await h.client!.exec(
    `delete from automations; delete from playbooks; delete from tools; delete from capabilities; delete from links; delete from cp_catalog_cache;`
  );
  // A tool with two verbs, member of the `gh` capability container.
  await q(
    `insert into capabilities (id, created_by, name, metadata) values ($1,$2,'GitHub',$3::jsonb)`,
    [CAP, MEMBER, JSON.stringify({ templateKey: "gh" })]
  );
  await q(
    `insert into tools (id, name, created_by, capabilities) values ($1,'github',$2,$3::jsonb)`,
    [
      TOOL,
      MEMBER,
      JSON.stringify([
        { id: "gh_get", kind: "read" },
        { id: "gh_merge", kind: "write" },
      ]),
    ]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type)
     values (gen_random_uuid(),'tool',$1,'capability',$2,'member_of')`,
    [TOOL, CAP]
  );
});

describe("connectors.setupOffers, in the pod", () => {
  it("offers an automation that uses one of the tool's verbs and is off", async () => {
    await automation("Weekly PR digest", "draft", "gh_merge");
    const out = await offers({ toolId: TOOL });
    expect(out.inPod.ok && out.inPod.offers).toEqual([
      expect.objectContaining({
        kind: "automation",
        name: "Weekly PR digest",
        level: "in_pod_off",
        state: "draft",
        why: { type: "verb", value: "gh_merge" },
      }),
    ]);
  });

  it("does not offer an automation that is already on, and names it", async () => {
    await automation("Live digest", "active", "gh_get");
    const out = await offers({ toolId: TOOL });
    expect(out.inPod.ok && out.inPod.offers).toEqual([]);
    expect(out.inPod.ok && out.inPod.alreadyOn).toEqual([
      expect.objectContaining({ kind: "automation", name: "Live digest" }),
    ]);
  });

  it("does not offer an unrelated or an archived automation", async () => {
    await automation("Other tool", "draft", "slack_post");
    await automation("Gone", "archived", "gh_get");
    const out = await offers({ toolId: TOOL });
    expect(out.inPod.ok && out.inPod.offers).toEqual([]);
  });

  it("offers a playbook that lists the verb in a stage's tools", async () => {
    await playbook("Review PRs", {
      stages: [{ name: "s", tools: ["gh_get"] }],
    });
    const out = await offers({ toolId: TOOL });
    expect(out.inPod.ok && out.inPod.offers).toEqual([
      expect.objectContaining({
        kind: "playbook",
        name: "Review PRs",
        why: { type: "verb", value: "gh_get" },
      }),
    ]);
  });

  it("offers a playbook that requires the tool's capability key", async () => {
    await playbook("Needs GitHub", { requires: ["gh"] }, "paused");
    const out = await offers({ toolId: TOOL });
    expect(out.inPod.ok && out.inPod.offers).toEqual([
      expect.objectContaining({
        name: "Needs GitHub",
        state: "paused",
        why: { type: "requires", value: "gh" },
      }),
    ]);
  });

  it("finds the tool by provider as well", async () => {
    await automation("By provider", "draft", "gh_get");
    const out = await offers({ provider: "github" });
    expect(out.inPod.ok && out.inPod.offers).toHaveLength(1);
  });

  it("is NOT_FOUND for a tool the caller cannot see", async () => {
    // The read's own refusal, not tRPC's "no such procedure" (also NOT_FOUND).
    await expect(offers({ toolId: randomUUID() })).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Tool not found",
    });
  });
});

describe("connectors.setupOffers, from the catalog", () => {
  const catalogRow = (slug: string, name: string, definition: unknown) =>
    q(
      `insert into cp_catalog_cache (source, kind, slug, name, definition)
       values ('https://cp.test','automation',$1,$2,$3::jsonb)`,
      [slug, name, definition === null ? null : JSON.stringify(definition)]
    );

  it("offers a package that requires the tool's capability, not one already on the pod", async () => {
    await catalogRow("pr-digest", "PR digest", {
      dependencies: [{ kind: "capability", slug: "gh", relation: "require" }],
    });
    await catalogRow("installed-one", "Weekly PR digest", {
      dependencies: [{ kind: "capability", slug: "gh", relation: "require" }],
    });
    await catalogRow("slack-one", "Slack thing", {
      dependencies: [
        { kind: "capability", slug: "slack", relation: "require" },
      ],
    });
    await catalogRow("bare", "Body not served", null);
    await automation("Weekly PR digest", "active", "gh_get");
    const out = await offers({ toolId: TOOL });
    expect(out.catalog.ok && out.catalog.offers).toEqual([
      expect.objectContaining({
        slug: "pr-digest",
        level: "installable",
        why: { type: "dependency", value: "gh" },
      }),
    ]);
    expect(out.catalog.ok && out.catalog.unmatchable).toBe(1);
  });

  it("names a failed catalog read and still returns the in-pod level", async () => {
    await automation("Weekly PR digest", "draft", "gh_get");
    h.catalogFails = true;
    const out = await offers({ toolId: TOOL });
    expect(out.catalog).toEqual({ ok: false, reason: expect.any(String) });
    expect(out.inPod.ok && out.inPod.offers).toHaveLength(1);
  });
});
