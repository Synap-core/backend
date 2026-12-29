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
import {
  applySetupOffers,
  type SetupOfferDoors,
} from "../services/capabilities/apply-setup-offers.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";

const q = (text: string, params?: unknown[]) => h.client!.query(text, params);
const MEMBER = randomUUID();
const OTHER = randomUUID();
const MY_AGENT = randomUUID();
const OTHERS_AGENT = randomUUID();
const TOOL = randomUUID();
const CAP = randomUUID();

const offers = (input: {
  toolId?: string;
  provider?: string;
  capabilityId?: string;
}) =>
  connectorsRouter
    .createCaller({ authenticated: true, userId: MEMBER } as unknown as Context)
    .setupOffers(input);

const flow = (verbId: string) =>
  JSON.stringify({
    nodes: [{ id: "n1", type: "capability", data: { verbId } }],
    edges: [],
  });
const automation = async (
  name: string,
  status: string,
  verbId: string,
  flowJson: string = flow(verbId),
  owner: string = MEMBER
): Promise<string> => {
  const id = randomUUID();
  await q(
    `insert into automations (id, name, status, flow_definition, created_by) values ($1,$2,$3,$4::jsonb,$5)`,
    [id, name, status, flowJson, owner]
  );
  return id;
};
/** The verb's backing skill: what the capability gate reads to call it a read. */
const skill = (
  name: string,
  over: { kind?: string; metadata?: unknown; providerSpec?: unknown } = {}
) =>
  q(
    `insert into skills (id, user_id, name, kind, scope, status, metadata, provider_spec)
     values (gen_random_uuid(), $1, $2, $3, 'pod', 'active', $4::jsonb, $5::jsonb)`,
    [
      MEMBER,
      name,
      over.kind ?? "declarative",
      JSON.stringify(over.metadata ?? {}),
      over.providerSpec === undefined
        ? null
        : JSON.stringify(over.providerSpec),
    ]
  );
/** A space the member owns (a playbook offer lives in one: pod-wide ones are system-managed). */
const space = async () => {
  const ws = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
     values ($1, 'Offers space', $2, '{}'::jsonb, now(), now())`,
    [ws, MEMBER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values ($1, $2, $3, 'owner')`,
    [randomUUID(), ws, MEMBER]
  );
  return ws;
};

const playbook = (
  name: string,
  cols: { tools?: unknown; stages?: unknown; requires?: unknown },
  status = "draft",
  workspaceId: string | null = null
) =>
  q(
    `insert into playbooks (id, name, status, tools, stages, requires, created_by, workspace_id)
     values ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8)`,
    [
      randomUUID(),
      name,
      status,
      JSON.stringify(cols.tools ?? []),
      JSON.stringify(cols.stages ?? []),
      JSON.stringify(cols.requires ?? []),
      MEMBER,
      workspaceId,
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
  await q(`insert into users (id, email) values ($1, $1 || '@x.test')`, [
    OTHER,
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, $1 || '@x.test', 'agent', $2)`,
    [MY_AGENT, MEMBER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, $1 || '@x.test', 'agent', $2)`,
    [OTHERS_AGENT, OTHER]
  );
}, 120_000);

beforeEach(async () => {
  h.catalogFails = false;
  // Several statements: `exec` (a prepared `query` takes exactly one).
  await h.client!.exec(
    `delete from automations; delete from playbooks; delete from skills; delete from tools; delete from capabilities; delete from links; delete from cp_catalog_cache; delete from user_preferences;`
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
        // Named like a read, declared `kind: read`, but no skill AUTHORS it
        // read-only: the catalog's guess, which the gate refuses.
        { id: "gh_list", kind: "read" },
        // Declared reads the gate still asks about (a POST body, propose-only).
        { id: "gh_search", kind: "read" },
        { id: "gh_peek", kind: "read" },
      ]),
    ]
  );
  // gh_get is the one verb provably a read: declared, a GET with no body.
  await skill("gh_get", {
    metadata: { readOnly: true },
    providerSpec: { method: "GET", transport: "rest" },
  });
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
    await playbook(
      "Review PRs",
      { stages: [{ name: "s", tools: ["gh_get"] }] },
      "draft",
      await space()
    );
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
    await playbook(
      "Needs GitHub",
      { requires: ["gh"] },
      "paused",
      await space()
    );
    const out = await offers({ toolId: TOOL });
    expect(out.inPod.ok && out.inPod.offers).toEqual([
      expect.objectContaining({
        name: "Needs GitHub",
        state: "paused",
        why: { type: "requires", value: "gh" },
      }),
    ]);
  });

  it("does not offer a pod-wide playbook: no one can switch it on from here", async () => {
    await playbook("System review", { tools: ["gh_get"] });
    const out = await offers({ toolId: TOOL });
    expect(out.inPod.ok && out.inPod.offers).toEqual([]);
  });

  it("finds the tool by provider as well", async () => {
    await automation("By provider", "draft", "gh_get");
    const out = await offers({ provider: "github" });
    expect(out.inPod.ok && out.inPod.offers).toHaveLength(1);
  });

  it("finds the tool by its capability id (what a key package is saved against)", async () => {
    await automation("By capability", "draft", "gh_merge");
    const out = await offers({ capabilityId: CAP });
    expect(out.inPod.ok && out.inPod.offers).toEqual([
      expect.objectContaining({
        name: "By capability",
        why: { type: "verb", value: "gh_merge" },
      }),
    ]);
  });

  it("is NOT_FOUND for a capability that is unknown or has no tool", async () => {
    await expect(offers({ capabilityId: randomUUID() })).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Tool not found",
    });
  });

  it("refuses two of toolId, provider and capabilityId", async () => {
    await expect(
      offers({ toolId: TOOL, capabilityId: CAP })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      offers({ provider: "github", capabilityId: CAP })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("is NOT_FOUND for a tool the caller cannot see", async () => {
    // The read's own refusal, not tRPC's "no such procedure" (also NOT_FOUND).
    await expect(offers({ toolId: randomUUID() })).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Tool not found",
    });
  });
});

describe("connectors.setupOffers, whose things", () => {
  it("offers only what the caller owns, not a teammate's automation or playbook", async () => {
    await automation("Mine", "draft", "gh_get");
    await automation(
      "Teammate's pod-wide",
      "draft",
      "gh_get",
      flow("gh_get"),
      OTHER
    );
    const ws = await space();
    await playbook("My playbook", { tools: ["gh_get"] }, "draft", ws);
    await q(
      `insert into playbooks (id, name, status, tools, created_by, workspace_id) values (gen_random_uuid(),'Teammate playbook','draft',$1::jsonb,$2,$3)`,
      [JSON.stringify(["gh_get"]), OTHER, ws]
    );
    const out = await offers({ toolId: TOOL });
    expect(
      (out.inPod.ok ? out.inPod.offers : []).map((o) => o.name).sort()
    ).toEqual(["Mine", "My playbook"]);
  });

  it("offers what the caller's own agent authored, not another person's agent's", async () => {
    await automation(
      "By my agent",
      "draft",
      "gh_get",
      flow("gh_get"),
      MY_AGENT
    );
    await automation(
      "By their agent",
      "draft",
      "gh_get",
      flow("gh_get"),
      OTHERS_AGENT
    );
    const out = await offers({ toolId: TOOL });
    expect((out.inPod.ok ? out.inPod.offers : []).map((o) => o.name)).toEqual([
      "By my agent",
    ]);
  });

  it("apply inherits it: a teammate's automation id is failed and stays off", async () => {
    const theirs = await automation(
      "Teammate's",
      "draft",
      "gh_get",
      flow("gh_get"),
      OTHER
    );
    const out = await connectorsRouter
      .createCaller({
        authenticated: true,
        userId: MEMBER,
      } as unknown as Context)
      .applySetupOffers({
        toolId: TOOL,
        offers: [{ kind: "automation", id: theirs }],
      });
    expect(out.results[0]).toMatchObject({ status: "failed" });
    const row = (await q(`select status from automations where id = $1`, [
      theirs,
    ])) as { rows: Array<{ status: string }> };
    expect(row.rows[0]?.status).toBe("draft");
  });
});

describe("connectors.setupOffers, tool status", () => {
  it.each(["inactive", "error"])(
    "offers nothing for a %s tool",
    async (status) => {
      await automation("Digest", "draft", "gh_get");
      await q(`update tools set status = $1 where id = $2`, [status, TOOL]);
      const out = await offers({ toolId: TOOL });
      expect(out.inPod.ok && out.inPod.offers).toEqual([]);
      expect(out.tool.verbs).toEqual([]);
    }
  );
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

describe("connectors.setupOffers, readOnly", () => {
  const read = async () => {
    const out = await offers({ toolId: TOOL });
    const byName = new Map(
      (out.inPod.ok ? out.inPod.offers : []).map((o) => [o.name, o.readOnly])
    );
    return byName;
  };

  it("is true when every verb it calls is a provable read (the gate's rule)", async () => {
    await automation("Reads only", "draft", "gh_get");
    const r = await read();
    expect(r.get("Reads only")).toBe(true);
  });

  it("is false for a verb only the catalog GUESSES is a read", async () => {
    // `tools.capabilities[].kind: "read"` is a name heuristic; no skill declares it.
    await automation("Guessed read", "draft", "gh_list");
    // Declared read, but it POSTs a body it wrote: outward, the gate asks.
    await skill("gh_search", {
      metadata: { readOnly: true },
      providerSpec: { method: "POST", transport: "rest" },
    });
    await automation("Declared body read", "draft", "gh_search");
    // Declared read AND propose-only: the tighter declaration wins.
    await skill("gh_peek", {
      metadata: { readOnly: true, proposeOnly: true },
      providerSpec: { method: "GET", transport: "rest" },
    });
    await automation("Propose-only read", "draft", "gh_peek");
    const r = await read();
    expect(r.get("Guessed read")).toBe(false);
    expect(r.get("Declared body read")).toBe(false);
    expect(r.get("Propose-only read")).toBe(false);
  });

  it("is never true for a playbook, even one listing only read verbs", async () => {
    await playbook("Reads too", { tools: ["gh_get"] }, "draft", await space());
    const r = await read();
    expect(r.get("Reads too")).toBe(false);
  });

  it("is false when it calls a write verb of the tool", async () => {
    await automation("Merges", "draft", "gh_merge");
    await playbook(
      "Merges too",
      { tools: ["gh_get", "gh_merge"] },
      "draft",
      await space()
    );
    const r = await read();
    expect(r.get("Merges")).toBe(false);
    expect(r.get("Merges too")).toBe(false);
  });

  it("is false when it also calls a verb of another tool", async () => {
    await automation(
      "Reads then posts",
      "draft",
      "gh_get",
      JSON.stringify({
        nodes: [
          { id: "n1", type: "capability", data: { verbId: "gh_get" } },
          { id: "n2", type: "capability", data: { verbId: "slack_post" } },
        ],
        edges: [],
      })
    );
    await playbook(
      "Reads then posts too",
      {
        tools: ["gh_get"],
        stages: [{ name: "s", tools: ["slack_post"] }],
      },
      "draft",
      await space()
    );
    const r = await read();
    expect(r.get("Reads then posts")).toBe(false);
    expect(r.get("Reads then posts too")).toBe(false);
  });

  it("is false for a step it cannot classify, and for no known verb", async () => {
    await automation(
      "Has an output step",
      "draft",
      "gh_get",
      JSON.stringify({
        nodes: [
          { id: "n1", type: "capability", data: { verbId: "gh_get" } },
          { id: "n2", type: "output", data: {} },
        ],
        edges: [],
      })
    );
    await playbook(
      "Requires only",
      { requires: ["gh"] },
      "draft",
      await space()
    );
    const r = await read();
    expect(r.get("Has an output step")).toBe(false);
    expect(r.get("Requires only")).toBe(false);
  });

  it("is false for a catalog package", async () => {
    await q(
      `insert into cp_catalog_cache (source, kind, slug, name, definition)
       values ('https://cp.test','automation','pr-digest','PR digest',$1::jsonb)`,
      [
        JSON.stringify({
          dependencies: [
            { kind: "capability", slug: "gh", relation: "require" },
          ],
        }),
      ]
    );
    const out = await offers({ toolId: TOOL });
    expect(out.catalog.ok && out.catalog.offers).toEqual([
      expect.objectContaining({
        slug: "pr-digest",
        readOnly: false,
        catalogKind: "automation",
      }),
    ]);
  });
});

describe("connectors.applySetupOffers", () => {
  const apply = (
    offersIn: Array<{ kind: string; id?: string; slug?: string }>
  ) =>
    connectorsRouter
      .createCaller({
        authenticated: true,
        userId: MEMBER,
      } as unknown as Context)
      .applySetupOffers({ toolId: TOOL, offers: offersIn as never });
  const statusOf = async (id: string) =>
    (
      (await q(`select status from automations where id = $1`, [id])) as {
        rows: Array<{ status: string }>;
      }
    ).rows[0]?.status;

  it("switches an automation on through the automations door", async () => {
    const id = await automation("Reads only", "draft", "gh_get");
    const out = await apply([{ kind: "automation", id }]);
    expect(out.results).toEqual([
      expect.objectContaining({
        kind: "automation",
        id,
        name: "Reads only",
        readOnly: true,
        status: "applied",
      }),
    ]);
    expect(await statusOf(id)).toBe("active");
  });

  it("fails an id that is not offered, and touches nothing", async () => {
    const out = await apply([{ kind: "automation", id: randomUUID() }]);
    expect(out.results.map((r) => r.status)).toEqual(["failed"]);
  });

  it("applying the same offer twice is applied both times, not a false failure", async () => {
    const id = await automation("Reads only", "draft", "gh_get");
    const first = await apply([{ kind: "automation", id }]);
    const second = await apply([{ kind: "automation", id }]);
    expect(first.results[0]).toMatchObject({ status: "applied" });
    expect(second.results).toEqual([
      expect.objectContaining({
        kind: "automation",
        id,
        name: "Reads only",
        status: "applied",
      }),
    ]);
    expect(second.results[0]).not.toHaveProperty("reason");
    expect(await statusOf(id)).toBe("active");
  });

  it("a name the read no longer offers is not switched on blind", async () => {
    const other = await automation("Other tool", "draft", "slack_post");
    const out = await apply([{ kind: "automation", id: other }]);
    expect(out.results[0]).toMatchObject({ status: "failed" });
    expect(await statusOf(other)).toBe("draft");
  });

  it("is NOT_FOUND for a tool the caller cannot see", async () => {
    await expect(
      connectorsRouter
        .createCaller({
          authenticated: true,
          userId: MEMBER,
        } as unknown as Context)
        .applySetupOffers({
          toolId: randomUUID(),
          offers: [{ kind: "automation", id: randomUUID() }],
        })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("applySetupOffers, results per door", () => {
  const ctx = { authenticated: true, userId: MEMBER } as unknown as Context;
  const doors = (over: Partial<SetupOfferDoors>): SetupOfferDoors => ({
    activateAutomation: async () => ({ status: "activated" }),
    activatePlaybook: async () => ({ status: "applied" }),
    installPackage: async () => ({ status: "installed" }),
    ...over,
  });

  it("returns proposed for a door that files a proposal, failed for one that throws, and goes on", async () => {
    const a = await automation("Needs review", "draft", "gh_get");
    const b = await automation("Breaks", "draft", "gh_merge");
    const pb = randomUUID();
    await q(
      `insert into playbooks (id, name, status, tools, created_by, workspace_id) values ($1,'Digest','draft',$2::jsonb,$3,$4)`,
      [pb, JSON.stringify(["gh_get"]), MEMBER, await space()]
    );
    const out = await applySetupOffers(
      ctx,
      {
        toolId: TOOL,
        offers: [
          { kind: "automation", id: a },
          { kind: "automation", id: b },
          { kind: "playbook", id: pb },
        ],
      },
      doors({
        activateAutomation: async (id) => {
          if (id === b) throw new Error("boom");
          return { status: "proposed", proposalId: "p1" };
        },
      })
    );
    expect(out).not.toBe("not_found");
    expect((out as { results: unknown[] }).results).toEqual([
      expect.objectContaining({
        id: a,
        status: "proposed",
        proposalId: "p1",
        readOnly: true,
      }),
      expect.objectContaining({
        id: b,
        status: "failed",
        reason: "boom",
        readOnly: false,
      }),
      expect.objectContaining({ id: pb, status: "applied", readOnly: false }),
    ]);
  });

  it("installs a catalog package with its catalog kind", async () => {
    await q(
      `insert into cp_catalog_cache (source, kind, slug, name, definition)
       values ('https://cp.test','automation','pr-digest','PR digest',$1::jsonb)`,
      [
        JSON.stringify({
          dependencies: [
            { kind: "capability", slug: "gh", relation: "require" },
          ],
        }),
      ]
    );
    const calls: unknown[] = [];
    const out = await applySetupOffers(
      ctx,
      {
        toolId: TOOL,
        workspaceId: "11111111-1111-4111-8111-111111111111",
        offers: [{ kind: "package", slug: "pr-digest" }],
      },
      doors({
        installPackage: async (i) => {
          calls.push(i);
          return { status: "proposed", proposalId: "p2" };
        },
      })
    );
    expect(calls).toEqual([
      {
        kind: "automation",
        slug: "pr-digest",
        workspaceId: "11111111-1111-4111-8111-111111111111",
      },
    ]);
    expect((out as { results: unknown[] }).results[0]).toMatchObject({
      status: "proposed",
      proposalId: "p2",
      readOnly: false,
    });
  });
});

describe("applySetupOffers, what its writes do (founder, 27 Dec 2026)", () => {
  const ctx = { authenticated: true, userId: MEMBER } as unknown as Context;
  const seen: Array<{ id: string; mode: string | null }> = [];
  const doors = (): SetupOfferDoors => ({
    activateAutomation: async (id, mode) => {
      seen.push({ id, mode });
      return { status: "activated" };
    },
    activatePlaybook: async (id, mode) => {
      seen.push({ id, mode });
      return { status: "applied" };
    },
    installPackage: async () => ({ status: "installed" }),
  });
  beforeEach(() => {
    seen.length = 0;
  });

  it("a write offer asks first by default, and `auto` is the person's choice", async () => {
    const asks = await automation("Merges", "draft", "gh_merge");
    const free = await automation("Merges 2", "draft", "gh_merge");
    const out = (await applySetupOffers(
      ctx,
      {
        toolId: TOOL,
        offers: [
          { kind: "automation", id: asks },
          { kind: "automation", id: free, writes: "auto" },
        ],
      },
      doors()
    )) as { results: unknown[] };
    expect(seen).toEqual([
      { id: asks, mode: "ask_first" },
      { id: free, mode: "auto" },
    ]);
    expect(out.results).toEqual([
      expect.objectContaining({
        id: asks,
        writes: "ask_first",
        writesApplied: true,
      }),
      expect.objectContaining({
        id: free,
        writes: "auto",
        writesApplied: true,
      }),
    ]);
  });

  it("a read-only offer ignores the mode: nothing is stamped", async () => {
    const id = await automation("Reads only", "draft", "gh_get");
    const out = await applySetupOffers(
      ctx,
      {
        toolId: TOOL,
        offers: [{ kind: "automation", id, writes: "ask_first" }],
      },
      doors()
    );
    if (out === "not_found") throw new Error("the tool should be found");
    expect(seen).toEqual([{ id, mode: null }]);
    expect(out.results[0]).toMatchObject({
      readOnly: true,
      writesApplied: true,
    });
    expect(out.results[0]).not.toHaveProperty("writes");
  });

  it("a package never claims a mode it could not apply", async () => {
    await q(
      `insert into cp_catalog_cache (source, kind, slug, name, definition)
       values ('https://cp.test','automation','pr-digest','PR digest',$1::jsonb)`,
      [
        JSON.stringify({
          dependencies: [
            { kind: "capability", slug: "gh", relation: "require" },
          ],
        }),
      ]
    );
    const out = (await applySetupOffers(
      ctx,
      { toolId: TOOL, offers: [{ kind: "package", slug: "pr-digest" }] },
      doors()
    )) as { results: unknown[] };
    expect(out.results[0]).toMatchObject({
      writes: "ask_first",
      writesApplied: false,
      status: "applied",
    });
  });
});

describe("connectors.applySetupOffers, the stamp the doors write", () => {
  const apply = (offersIn: unknown[]) =>
    connectorsRouter
      .createCaller({
        authenticated: true,
        userId: MEMBER,
      } as unknown as Context)
      .applySetupOffers({ toolId: TOOL, offers: offersIn as never });
  const metaOf = async (table: string, id: string) =>
    (
      (await q(`select metadata from ${table} where id = $1`, [id])) as {
        rows: Array<{ metadata: Record<string, unknown> | null }>;
      }
    ).rows[0]?.metadata ?? {};

  it("stamps an automation that writes, before it is on; `auto` clears it", async () => {
    const asks = await automation("Merges", "draft", "gh_merge");
    const free = await automation("Merges 2", "draft", "gh_merge");
    await apply([
      { kind: "automation", id: asks },
      { kind: "automation", id: free, writes: "auto" },
    ]);
    expect(await metaOf("automations", asks)).toMatchObject({
      governance: { forceProposeWrites: true },
    });
    expect(await metaOf("automations", free)).toMatchObject({
      governance: { forceProposeWrites: false },
    });
  });

  it("does not stamp an automation that only reads", async () => {
    const id = await automation("Reads only", "draft", "gh_get");
    await apply([{ kind: "automation", id }]);
    expect(await metaOf("automations", id)).not.toHaveProperty("governance");
  });

  it("stamps a playbook through the playbook's own field, keeping its other governance keys", async () => {
    // A playbook is edited by a member of its space: `playbooks.update` refuses
    // a pod-wide row (no owner given to `assertWorkspaceWrite`), so it lives in one.
    const ws = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
       values ($1, 'Offers space', $2, '{}'::jsonb, now(), now())`,
      [ws, MEMBER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values ($1, $2, $3, 'owner')`,
      [randomUUID(), ws, MEMBER]
    );
    const id = randomUUID();
    await q(
      `insert into playbooks (id, name, status, tools, created_by, workspace_id, metadata)
       values ($1,'Merge helper','draft',$2::jsonb,$3,$4,$5::jsonb)`,
      [
        id,
        JSON.stringify(["gh_merge"]),
        MEMBER,
        ws,
        JSON.stringify({ governance: { other: 1 } }),
      ]
    );
    const out = await apply([{ kind: "playbook", id }]);
    expect(out.results[0]).toMatchObject({
      status: "applied",
      writesApplied: true,
    });
    expect(await metaOf("playbooks", id)).toMatchObject({
      governance: { other: 1, forceProposeWrites: true },
    });
  });
});

describe("connectors.declineSetupOffers (Not now, decision 6fa8eb11)", () => {
  const as = (userId: string) =>
    connectorsRouter.createCaller({
      authenticated: true,
      userId,
    } as unknown as Context);
  const catalogRow = (slug: string, name: string) =>
    q(
      `insert into cp_catalog_cache (source, kind, slug, name, definition)
       values ('https://cp.test','automation',$1,$2,$3::jsonb)`,
      [
        slug,
        name,
        JSON.stringify({
          dependencies: [
            { kind: "capability", slug: "gh", relation: "require" },
          ],
        }),
      ]
    );
  const uiOf = async (userId: string) =>
    (
      (await q(
        `select ui_preferences from user_preferences where user_id = $1`,
        [userId]
      )) as { rows: Array<{ ui_preferences: Record<string, unknown> }> }
    ).rows[0]?.ui_preferences;

  it("a declined automation and a declined package are no longer offered; the rest are", async () => {
    const declined = await automation("Declined digest", "draft", "gh_get");
    const kept = await automation("Kept digest", "paused", "gh_merge");
    await catalogRow("declined-pkg", "Declined package");
    await catalogRow("kept-pkg", "Kept package");
    const before = await offers({ toolId: TOOL });
    expect(before.inPod.ok && before.inPod.offers).toHaveLength(2);
    expect(before.catalog.ok && before.catalog.offers).toHaveLength(2);

    await expect(
      as(MEMBER).declineSetupOffers({
        offers: [
          { kind: "automation", id: declined },
          { kind: "automation", slug: "declined-pkg" },
        ],
      })
    ).resolves.toEqual({ declined: 2 });

    const after = await offers({ toolId: TOOL });
    expect(after.inPod.ok && after.inPod.offers.map((o) => o.id)).toEqual([
      kept,
    ]);
    expect(after.catalog.ok && after.catalog.offers.map((o) => o.slug)).toEqual(
      ["kept-pkg"]
    );
  });

  it("stays declined when the same tool is read again by provider (a second account)", async () => {
    const id = await automation("Declined digest", "draft", "gh_get");
    await as(MEMBER).declineSetupOffers({
      offers: [{ kind: "automation", id }],
    });
    const out = await offers({ provider: "github" });
    expect(out.inPod.ok && out.inPod.offers).toEqual([]);
  });

  it("keeps the person's other preferences, and is the caller's own row only", async () => {
    await q(
      `insert into user_preferences (user_id, ui_preferences) values ($1, $2::jsonb)`,
      [MEMBER, JSON.stringify({ review: { grouping: "kind" } })]
    );
    const id = await automation("Declined digest", "draft", "gh_get");
    await as(MEMBER).declineSetupOffers({
      offers: [{ kind: "automation", id }],
    });
    // Declined twice is one key, not two.
    await as(MEMBER).declineSetupOffers({
      offers: [{ kind: "automation", id }],
    });
    expect(await uiOf(MEMBER)).toEqual({
      review: { grouping: "kind" },
      declinedSetupOffers: [`automation:${id}`],
    });
    expect(await uiOf(OTHER)).toBeUndefined();
  });

  it("refuses an offer named by both an id and a slug, or by neither", async () => {
    await expect(
      as(MEMBER).declineSetupOffers({
        offers: [{ kind: "automation", id: randomUUID(), slug: "x" }],
      })
    ).rejects.toThrow();
    await expect(
      as(MEMBER).declineSetupOffers({ offers: [{ kind: "automation" }] })
    ).rejects.toThrow();
  });
});
