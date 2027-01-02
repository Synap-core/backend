/**
 * `connectors.setupOffers` for a SOURCE (a followed feed, an incoming webhook)
 * through the real procedure on real Postgres (PGlite): what its arrivals
 * could trigger, once the person has added it.
 *
 * Stubbed: the catalog read (a switch makes it fail), the guards.
 * NOT COVERED: a third-party marketplace source; the trigger matcher itself
 * (its `matchPattern` / `matchFilters` are imported, not re-implemented).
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
const CFG = randomUUID();
const OTHERS_CFG = randomUUID();
const SUB = randomUUID();
const OTHER_SUB = randomUUID();
const HOOK = randomUUID();
const OTHERS_HOOK = randomUUID();
let SPACE = "";

const ctxOf = (userId: string) =>
  ({ authenticated: true, userId }) as unknown as Context;
const offers = (input: { sourceConfigId?: string; webhookSourceId?: string }) =>
  connectorsRouter.createCaller(ctxOf(MEMBER)).setupOffers(input);

const noop = JSON.stringify({ nodes: [], edges: [] });
const eventAutomation = async (
  name: string,
  status: string,
  triggerConfig: unknown,
  owner: string = MEMBER
): Promise<string> => {
  const id = randomUUID();
  await q(
    `insert into automations (id, name, status, trigger_type, trigger_config, flow_definition, created_by)
     values ($1,$2,$3,'event',$4::jsonb,$5::jsonb,$6)`,
    [id, name, status, JSON.stringify(triggerConfig), noop, owner]
  );
  return id;
};
const webhookAutomation = async (
  name: string,
  status: string,
  webhookSubscriptionId: string | null,
  owner: string = MEMBER
): Promise<string> => {
  const id = randomUUID();
  await q(
    `insert into automations (id, name, status, trigger_type, trigger_config, flow_definition, created_by)
     values ($1,$2,$3,'webhook',$4::jsonb,$5::jsonb,$6)`,
    [
      id,
      name,
      status,
      JSON.stringify(
        webhookSubscriptionId
          ? { webhookSubscriptionId }
          : { webhookSource: { name: "Acme hook" } }
      ),
      noop,
      owner,
    ]
  );
  return id;
};
const catalogRow = (
  slug: string,
  name: string,
  tags: string[],
  kind = "automation"
) =>
  q(
    `insert into cp_catalog_cache (source, kind, slug, name, tags, definition)
     values ('https://cp.test',$1,$2,$3,$4::text[],null)`,
    [kind, slug, name, tags]
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [MEMBER, OTHER])
    await q(`insert into users (id, email) values ($1, $1 || '@x.test')`, [id]);
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [MEMBER]
  );
  SPACE = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
     values ($1, 'Hooks space', $2, '{}'::jsonb, now(), now())`,
    [SPACE, MEMBER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values ($1, $2, $3, 'owner')`,
    [randomUUID(), SPACE, MEMBER]
  );
  await q(
    `insert into source_configs (id, user_id, workspace_id, provider_type, name, config, enabled, metadata) values
       ($1, $2, null, 'rss-direct', 'My feed', '{}'::jsonb, true, '{}'::jsonb),
       ($3, $4, null, 'rss-direct', 'Their feed', '{}'::jsonb, true, '{}'::jsonb)`,
    [CFG, MEMBER, OTHERS_CFG, OTHER]
  );
  await q(
    `insert into webhook_subscriptions (id, user_id, workspace_id, name, direction, event_types, secret, active) values
       ($1, $2, $3, 'Acme hook', 'inbound', '{}', 'sek', true),
       ($4, $5, $3, 'Their hook', 'inbound', '{}', 'sek', true)`,
    [HOOK, MEMBER, SPACE, OTHERS_HOOK, OTHER]
  );
  await q(
    `insert into source_subscriptions (id, user_id, feed_id, source_config_id, status) values
       ($1, $2, $3, $4, 'active'), ($5, $2, $6, $7, 'active')`,
    [SUB, MEMBER, randomUUID(), CFG, OTHER_SUB, randomUUID(), randomUUID()]
  );
}, 120_000);

beforeEach(async () => {
  h.catalogFails = false;
  await h.client!.exec(
    `delete from automations; delete from cp_catalog_cache; delete from user_preferences;`
  );
});

const inPod = (out: Awaited<ReturnType<typeof offers>>) =>
  out.inPod.ok ? out.inPod.offers : [];
const names = (out: Awaited<ReturnType<typeof offers>>) =>
  inPod(out)
    .map((o) => o.name)
    .sort();

describe("setupOffers for a followed feed", () => {
  it("offers what is triggered by an arrival from THIS feed and from any feed, off", async () => {
    await eventAutomation("Mine, this feed", "draft", {
      eventPattern: "feed.new_item.completed",
      filters: { subscriptionId: SUB },
    });
    await eventAutomation("Any feed", "paused", { eventPattern: "feed.*" });
    await eventAutomation("Any feed, only good items", "draft", {
      eventPattern: "feed.new_item.completed",
      filters: { relevanceScore: { $gte: 0.7 } },
    });
    const out = await offers({ sourceConfigId: CFG });
    expect(names(out)).toEqual([
      "Any feed",
      "Any feed, only good items",
      "Mine, this feed",
    ]);
    expect(inPod(out)[0]).toEqual(
      expect.objectContaining({
        kind: "automation",
        level: "in_pod_off",
        why: { type: "arrival", value: "feed" },
        readOnly: false,
      })
    );
    expect(out.source).toEqual({
      kind: "feed",
      name: "My feed",
      workspaceId: null,
    });
    expect(out.tool).toEqual({ verbs: [], capabilityKeys: [] });
  });

  it("leaves out another feed's rule, other events, a bare wildcard, archived, a teammate's, and names what is on", async () => {
    await eventAutomation("Another feed", "draft", {
      eventPattern: "feed.new_item.completed",
      filters: { subscriptionId: OTHER_SUB },
    });
    await eventAutomation("Another feed by feedId", "draft", {
      eventPattern: "feed.new_item.completed",
      filters: { feedId: randomUUID() },
    });
    await eventAutomation("Entities", "draft", { eventPattern: "entities.*" });
    await eventAutomation("Everything", "draft", { eventPattern: "*" });
    await eventAutomation("Gone", "archived", { eventPattern: "feed.*" });
    await eventAutomation("Theirs", "draft", { eventPattern: "feed.*" }, OTHER);
    await eventAutomation("Live one", "active", { eventPattern: "feed.*" });
    const out = await offers({ sourceConfigId: CFG });
    expect(inPod(out)).toEqual([]);
    expect(out.inPod.ok && out.inPod.alreadyOn).toEqual([
      expect.objectContaining({ kind: "automation", name: "Live one" }),
    ]);
  });

  it("offers a catalog automation tagged arrives:feed, not one untagged, one already on the pod, or a webhook one", async () => {
    await catalogRow("summarise", "Summarise new items each morning", [
      "arrives:feed",
    ]);
    await catalogRow("installed", "Already here", ["arrives:feed"]);
    await catalogRow("plain", "Plain automation", ["digest"]);
    await catalogRow("hooky", "Hook one", [
      "arrives:webhook",
      "source:my feed",
    ]);
    await catalogRow("a-cap", "A capability", ["arrives:feed"], "capability");
    await eventAutomation("Already here", "active", { eventPattern: "feed.*" });
    const out = await offers({ sourceConfigId: CFG });
    expect(out.catalog.ok && out.catalog.offers).toEqual([
      expect.objectContaining({
        kind: "automation",
        slug: "summarise",
        level: "installable",
        why: { type: "tag", value: "arrives:feed" },
      }),
    ]);
  });

  it("is NOT_FOUND for a feed the caller cannot see", async () => {
    await expect(offers({ sourceConfigId: OTHERS_CFG })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("names a teammate's feed in a shared space by its site", async () => {
    const shared = randomUUID();
    await q(
      `insert into source_configs (id, user_id, workspace_id, provider_type, name, config, enabled, metadata)
       values ($1, $2, $3, 'rss-direct', 'cal.example.com/private-4f1c9a/basic.ics', '{}'::jsonb, true, '{}'::jsonb)`,
      [shared, OTHER, SPACE]
    );
    try {
      const out = await offers({ sourceConfigId: shared });
      expect(out.source!.name).toBe("cal.example.com");
    } finally {
      await q(`delete from source_configs where id = $1`, [shared]);
    }
  });

  it("keeps a declined offer quiet, and names a failed catalog read apart from an empty one", async () => {
    const id = await eventAutomation("Any feed", "draft", {
      eventPattern: "feed.*",
    });
    await connectorsRouter
      .createCaller(ctxOf(MEMBER))
      .declineSetupOffers({ offers: [{ kind: "automation", id }] });
    h.catalogFails = true;
    const out = await offers({ sourceConfigId: CFG });
    expect(inPod(out)).toEqual([]);
    expect(out.catalog).toEqual({ ok: false, reason: expect.any(String) });
  });
});

describe("setupOffers for an incoming webhook", () => {
  it("offers an automation bound to THIS webhook, off; not another's, not an unbound one", async () => {
    await webhookAutomation("Turn each event into a task", "draft", HOOK);
    await webhookAutomation("Their hook's", "draft", OTHERS_HOOK);
    await webhookAutomation("Declared, not bound", "draft", null);
    await webhookAutomation("Live", "active", HOOK);
    const out = await offers({ webhookSourceId: HOOK });
    expect(inPod(out)).toEqual([
      expect.objectContaining({
        name: "Turn each event into a task",
        why: { type: "arrival", value: "webhook" },
      }),
    ]);
    expect(out.inPod.ok && out.inPod.alreadyOn).toEqual([
      expect.objectContaining({ name: "Live" }),
    ]);
    expect(out.source).toEqual({
      kind: "webhook",
      name: "Acme hook",
      workspaceId: SPACE,
    });
  });

  it("a feed rule is not offered for a webhook, nor a webhook rule for a feed", async () => {
    await eventAutomation("Any feed", "draft", { eventPattern: "feed.*" });
    await webhookAutomation("Hook rule", "draft", HOOK);
    expect(names(await offers({ webhookSourceId: HOOK }))).toEqual([
      "Hook rule",
    ]);
    expect(names(await offers({ sourceConfigId: CFG }))).toEqual(["Any feed"]);
  });

  it("offers a catalog automation only when it names THIS source", async () => {
    await catalogRow("hook-task", "Event to task", [
      "arrives:webhook",
      "source:Acme Hook",
    ]);
    await catalogRow("other-hook", "Other", [
      "arrives:webhook",
      "source:github",
    ]);
    await catalogRow("no-source", "Names no source", ["arrives:webhook"]);
    const out = await offers({ webhookSourceId: HOOK });
    expect(out.catalog.ok && out.catalog.offers).toEqual([
      expect.objectContaining({
        slug: "hook-task",
        why: { type: "tag", value: "source:acme hook" },
      }),
    ]);
  });

  it("is NOT_FOUND for a webhook the caller does not own", async () => {
    await expect(
      offers({ webhookSourceId: OTHERS_HOOK })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("refuses a request naming two subjects, or none", async () => {
    await expect(
      offers({ webhookSourceId: HOOK, sourceConfigId: CFG })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(offers({})).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("applySetupOffers for a source", () => {
  const doors = () => {
    const d = {
      activateAutomation: vi.fn(async () => ({ status: "applied" })),
      activatePlaybook: vi.fn(async () => ({ status: "applied" })),
      installPackage: vi.fn(async () => ({ status: "installed" })),
    } satisfies SetupOfferDoors;
    return d;
  };

  it("switches on an automation offered for the webhook", async () => {
    const id = await webhookAutomation(
      "Turn each event into a task",
      "draft",
      HOOK
    );
    const d = doors();
    const out = await applySetupOffers(
      ctxOf(MEMBER),
      { webhookSourceId: HOOK, offers: [{ kind: "automation", id }] },
      d
    );
    expect(out).toEqual({
      results: [expect.objectContaining({ status: "applied", id })],
    });
    expect(d.activateAutomation).toHaveBeenCalledWith(id, "ask_first");
  });

  it("installs a catalog automation into the webhook's own space (it binds by name there)", async () => {
    await catalogRow("hook-task", "Event to task", [
      "arrives:webhook",
      "source:acme hook",
    ]);
    const d = doors();
    await applySetupOffers(
      ctxOf(MEMBER),
      {
        webhookSourceId: HOOK,
        offers: [{ kind: "package", slug: "hook-task" }],
      },
      d
    );
    expect(d.installPackage).toHaveBeenCalledWith({
      kind: "automation",
      slug: "hook-task",
      workspaceId: SPACE,
    });
  });

  it("refuses an automation that is not offered for this feed (never switched on blind)", async () => {
    const id = await eventAutomation("Entities", "draft", {
      eventPattern: "entities.*",
    });
    const d = doors();
    const out = await applySetupOffers(
      ctxOf(MEMBER),
      { sourceConfigId: CFG, offers: [{ kind: "automation", id }] },
      d
    );
    expect(out).toEqual({
      results: [expect.objectContaining({ status: "failed" })],
    });
    expect(d.activateAutomation).not.toHaveBeenCalled();
  });
});
