/**
 * TEAM ROLES, step 5 — HIDDEN FIELDS: a team role's `cannot_see` hides those
 * fields from its holders everywhere (design: pod document 0c7c93e2).
 *
 * A "Field worker" role reads everything (`*`: the read rules narrow nothing,
 * so what differs below is the mask alone) and never sees an engagement's
 * value (`engagement.value`). Its holder, an editor seat in space W pointing
 * to the role, must see the engagement without its value through every exit,
 * and be refused a filter, a sort, a group, a sum or a write on it.
 *
 * THE CONTROL, per door: a colleague with the SAME editor seat and no role of
 * their own (a system row) sees the value through that door. So each
 * difference below is the mask at work. A person holding only system rows
 * gets NO mask (no behaviour change).
 *
 * WHAT IS REAL: the routers and their middlewares (`protectedProcedure` →
 * `personGrantMiddleware` → `trpcMaskedExit` for a request marked served, as
 * `createContext` marks it), the Hub REST person-grant middleware, MCP's
 * read handler and its exit mask, `viewerMaskOf` on PGlite, the realtime door,
 * the filter compiler, the aggregate, the write gate's role check. STUBBED:
 * the search index, the IS, event appends, the audit log, the job queue.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { HIDDEN_FIELDS } from "@synap-core/types/grants";
import { randomUUID } from "node:crypto";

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
  // The event reads run raw SQL through the repository (`readVisibleEvents`).
  const Repo = actual.EventRepository as new (sql: unknown) => unknown;
  const repo = new Repo({
    unsafe: async (sql: string, params: unknown[]) =>
      (await client.query(sql, params)).rows,
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: repo,
    getEventRepository: () => repo,
  };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/search", () => ({
  searchService: { search: async () => ({ results: [] }) },
}));
// The IS of ask's synthesis: its request is read (what the model is shown).
vi.mock("../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDefaultActiveService: async () => ({
    endpoint: "http://is.test",
    apiKey: "test-key",
  }),
}));

import { Hono } from "hono";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { db, entities, eq, getRequestViewerMask } from "@synap/database";
import { viewerMaskOf } from "@synap/database";
import { markServedRequest } from "./guest-containment.js";
import {
  personGrantHubMiddleware,
  runWithPersonGrantOf,
} from "./person-grant.js";
import { maskAnswer, maskToolResult } from "./hidden-fields.js";
import { synthesizeAnswer } from "../services/knowledge/synthesize.js";
import { canJoinRoom, userPrincipal } from "./door.js";
import { entitiesRouter } from "../routers/entities.js";
import { viewsRouter } from "../routers/views.js";
import { eventsRouter } from "../routers/events.js";
import { readHandlers } from "../routers/mcp/handlers/read.js";
import { teamRoleWriteDenial } from "../utils/team-role-write-check.js";

const OWNER = "hf-owner";
const FW = "hf-field-worker";
const ED = "hf-editor"; // the control: the same seat, a system row
const W = randomUUID();
const ENGAGEMENT = randomUUID();
const FIELD_ROLE = randomUUID();
const ENG = randomUUID();
const VENG = randomUUID();
const VGROUP = randomUUID();
const VALUE = 987654; // the hidden value, unique in every answer
const SITE = "North yard"; // a visible field of the same record

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

type Caller = Record<string, (input?: unknown) => Promise<unknown>>;
/** A request as `createContext` builds it: marked served, so the doors enter. */
function served(userId: string) {
  const req = new Request("http://pod.test/trpc/x");
  markServedRequest(req);
  return { authenticated: true, userId, workspaceId: W, req } as never;
}
const caller = (
  router: { createCaller: (ctx: never) => unknown },
  userId: string
) => router.createCaller(served(userId)) as unknown as Caller;

const text = (v: unknown) => JSON.stringify(v ?? null);
const carriesValue = (v: unknown) => text(v).includes(String(VALUE));

/** Refused: its words, so a refusal is asserted as one (never a value). */
async function refusal(read: () => Promise<unknown>): Promise<string | null> {
  try {
    await read();
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, FW, ED])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@example.test`]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Field',$2,'{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires, cannot_see)
     values ($1,'pod','Field worker','',ARRAY['*']::text[],true,'editor','{}'::jsonb,'person',false,ARRAY['engagement.value']::text[])`,
    [FIELD_ROLE]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values
       ($1,$4,$5,'owner',null), ($2,$4,$6,'editor',$8), ($3,$4,$7,'editor',null)`,
    [randomUUID(), randomUUID(), randomUUID(), W, OWNER, FW, ED, FIELD_ROLE]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$4,'owner'), ($2,$5,'member'), ($3,$6,'member')`,
    [randomUUID(), randomUUID(), randomUUID(), OWNER, FW, ED]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id, origin) values
       ($1,'engagement','Engagement','kind','system','workspace',true,'{}'::jsonb,null,'user')`,
    [ENGAGEMENT]
  );
  for (const [slug, type] of [
    ["value", "number"],
    ["site", "string"],
  ] as const) {
    const def = randomUUID();
    await q(
      `insert into property_defs (id, slug, value_type) values ($1,$2,$3)`,
      [def, slug, type]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id) values ($1,$2)`,
      [ENGAGEMENT, def]
    );
  }
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
     values ($1,$2,$3,$4,'engagement','Site visit',$5::jsonb,'{}'::jsonb)`,
    [ENG, OWNER, W, ENGAGEMENT, JSON.stringify({ value: VALUE, site: SITE })]
  );
  // Its history: a change of the value (before, after, and a field-change row).
  await q(
    `insert into events (id, type, subject_id, subject_type, user_id, workspace_id, data, source)
     values ($1,'entities.update.completed',$2,'entity',$3,$4,$5::jsonb,'api')`,
    [
      randomUUID(),
      ENG,
      OWNER,
      W,
      JSON.stringify({
        properties: { value: VALUE, site: SITE },
        previousProperties: { value: VALUE - 1 },
        diff: [{ field: "value", before: VALUE - 1, after: VALUE }],
      }),
    ]
  );
  await q(
    `insert into views (id, user_id, workspace_id, type, name, scope_profile_ids, query, config) values
       ($1,$3,$4,'table','Engagements',ARRAY[$5]::uuid[],'{}'::jsonb,'{}'::jsonb),
       ($2,$3,$4,'kanban','By value',ARRAY[$5]::uuid[],'{"groupBy":"properties.value"}'::jsonb,'{}'::jsonb)`,
    [VENG, VGROUP, OWNER, W, ENGAGEMENT]
  );
}, 120_000);

/** Each exit, as the person reads it. */
const EXITS: Record<string, (userId: string) => Promise<unknown>> = {
  "tRPC entities.get": (u) => caller(entitiesRouter, u).get!({ id: ENG }),
  "tRPC entities.list": (u) =>
    caller(entitiesRouter, u).list!({ limit: 50, workspaceId: W }),
  "tRPC views.execute (table rows)": (u) =>
    caller(viewsRouter, u).execute!({ id: VENG }),
  "tRPC events.search (history: payload, before, field change)": (u) =>
    caller(eventsRouter, u).search!({ subjectIds: [ENG] }),
  // Hub REST, as the app mounts it: auth sets the person, then the person
  // grant middleware (which masks the JSON answer).
  "Hub REST (person-grant middleware)": async (u) => {
    const app = new Hono<{ Variables: { userId: string } }>();
    app.use("/*", async (c, next) => {
      c.set("userId", u);
      await next();
    });
    app.use("/*", personGrantHubMiddleware as never);
    app.get("/entities/:id", async (c) => {
      const [row] = await db
        .select()
        .from(entities)
        .where(eq(entities.id, c.req.param("id")));
      return c.json({ entity: row });
    });
    const res = await app.request(`/entities/${ENG}`);
    return res.json();
  },
  // MCP: the read handler as `tools/call` runs it, then the call's exit.
  "MCP synap_get_entity (tools/call exit)": (u) =>
    runWithPersonGrantOf(u, async () =>
      maskToolResult(
        (await readHandlers.synap_get_entity!({
          toolName: "synap_get_entity",
          args: { entityId: ENG, detail: "full" },
          userId: u,
          apiKeyScopes: ["mcp.read"],
        } as never)) as never
      )
    ),
};

// Hidden fields are switched off in the product (`HIDDEN_FIELDS`): this suite is
// about what they do once on.
HIDDEN_FIELDS.enabled = true;

describe("a team role's hidden fields, at every exit", () => {
  it("only system rows: no mask (no behaviour change)", async () => {
    expect(await viewerMaskOf(db, ED)).toBeNull();
    expect(await viewerMaskOf(db, OWNER)).toBeNull();
    expect(
      await runWithPersonGrantOf(ED, async () => getRequestViewerMask())
    ).toBeUndefined();
  });

  it("the Field worker's mask: the engagement's value in W", async () => {
    const mask = await viewerMaskOf(db, FW);
    expect([...(mask?.spaces.get(W) ?? [])]).toEqual(["engagement.value"]);
  });

  for (const [exit, read] of Object.entries(EXITS)) {
    it(`${exit}: the control sees the value, the Field worker sees the record without it`, async () => {
      const control = await read(ED);
      expect(carriesValue(control), `control: ${text(control)}`).toBe(true);
      const worker = await read(FW);
      expect(
        carriesValue(worker),
        `${exit} carried the value: ${text(worker)}`
      ).toBe(false);
      // Masked, not blinded: the record and its visible field are there.
      expect(text(worker)).toContain(SITE);
    });
  }

  it("a door called from inside another answers whole (read-merge-write keeps the value)", async () => {
    // The MCP handler runs the Hub caller inside: no exit there, so the
    // handler's own read is whole; only the tool's answer is masked.
    const inner = await runWithPersonGrantOf(FW, () =>
      readHandlers.synap_get_entity!({
        toolName: "synap_get_entity",
        args: { entityId: ENG, detail: "full" },
        userId: FW,
        apiKeyScopes: ["mcp.read"],
      } as never)
    );
    expect(carriesValue(inner)).toBe(true);
  });

  it("an answer whose record is not known loses every hidden field (fails closed)", async () => {
    const draft = await runWithPersonGrantOf(FW, () =>
      maskAnswer({ proposal: { input: { properties: { value: VALUE } } } })
    );
    expect(carriesValue(draft)).toBe(false);
  });

  it("realtime: the space's room is refused to the Field worker; the control joins", async () => {
    const room = `workspace:${W}`;
    expect(await canJoinRoom(userPrincipal(ED), room)).toBe(true);
    expect(await canJoinRoom(userPrincipal(FW), room)).toBe(false);
  });
});

describe("acts on a hidden field are refused, named", () => {
  it("filtering by it (entities.list)", async () => {
    const input = {
      limit: 50,
      workspaceId: W,
      profileSlug: "engagement",
      filters: [{ field: "properties.value", operator: "gt", value: 1 }],
    };
    expect(text(await caller(entitiesRouter, ED).list!(input))).toContain(ENG);
    expect(
      await refusal(() => caller(entitiesRouter, FW).list!(input))
    ).toMatch(/hidden from your role/);
  });

  it("grouping a view by it (views.execute)", async () => {
    expect(
      await refusal(() => caller(viewsRouter, ED).execute!({ id: VGROUP }))
    ).toBeNull();
    expect(
      await refusal(() => caller(viewsRouter, FW).execute!({ id: VGROUP }))
    ).toMatch(/hidden from your role/);
  });

  it("adding it up (entities.aggregate, what a goal's check reads)", async () => {
    const input = {
      profileSlug: "engagement",
      field: "value",
      fn: "sum",
      workspaceId: W,
    };
    const sum = (await caller(entitiesRouter, ED).aggregate!(input)) as {
      value: number | null;
    };
    expect(sum.value).toBe(VALUE);
    expect(
      await refusal(() => caller(entitiesRouter, FW).aggregate!(input))
    ).toMatch(/hidden from your role/);
  });

  it("writing it (the gate's role check), the visible field still writes", async () => {
    const write = (properties: Record<string, unknown>) => ({
      subjectType: "entity",
      action: "update",
      workspaceId: W,
      data: { id: ENG, properties },
    });
    expect(await teamRoleWriteDenial(ED, write({ value: 1 }))).toBeNull();
    expect(await teamRoleWriteDenial(FW, write({ value: 1 }))).toMatch(
      /hidden from your role/
    );
    expect(await teamRoleWriteDenial(FW, write({ site: "South" }))).toBeNull();
  });

  it("nothing hidden by any role: no mask for anyone", async () => {
    await q(`update grant_roles set cannot_see = null where id = $1`, [
      FIELD_ROLE,
    ]);
    try {
      expect(await viewerMaskOf(db, FW)).toBeNull();
    } finally {
      await q(
        `update grant_roles set cannot_see = ARRAY['engagement.value']::text[] where id = $1`,
        [FIELD_ROLE]
      );
    }
  });
});

describe("the three conditions", () => {
  it("(1) fails closed: a bag tied to no record id loses every field any role hides", async () => {
    const answer = {
      draft: { properties: { value: VALUE, site: SITE } },
      orphan: { id: randomUUID(), properties: { value: VALUE, site: SITE } },
    };
    const worker = await runWithPersonGrantOf(FW, () => maskAnswer(answer));
    expect(carriesValue(worker), text(worker)).toBe(false);
    expect(text(worker)).toContain(SITE);
    // The control, unmasked, gets the very same object back.
    expect(await runWithPersonGrantOf(ED, () => maskAnswer(answer))).toBe(
      answer
    );
  });

  it("(2) one read per answer, and no walk at all without a mask (500 rows)", async () => {
    const ids = Array.from({ length: 500 }, () => randomUUID());
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       select id, $2, $3, $4, 'engagement', 'Visit', jsonb_build_object('value', ${VALUE}, 'site', $5::text), '{}'::jsonb
       from unnest($1::uuid[]) as id`,
      [ids, OWNER, W, ENGAGEMENT, SITE]
    );
    const rows = ids.map((id) => ({
      id,
      type: "engagement",
      workspaceId: W,
      properties: { value: VALUE, site: SITE },
    }));
    // The mask's own round trips to the database (drizzle's PGlite session
    // calls `query`): its lookup is the one read over entities and facets.
    // Writes an earlier test left in flight share the connection, so only
    // the mask's reads are counted.
    let reads = 0;
    const client = h.client as unknown as {
      query: (...a: unknown[]) => Promise<unknown>;
    };
    const realQuery = client.query.bind(client);
    client.query = (...a: unknown[]) => {
      const text = String(a[0] ?? "");
      if (/from "entities"/.test(text) || /from "entity_facets"/.test(text))
        reads++;
      return realQuery(...a);
    };
    const mask = (await viewerMaskOf(db, FW))!;
    const t0 = performance.now();
    const masked = await maskAnswer({ items: rows }, mask);
    const maskedMs = performance.now() - t0;
    expect(reads).toBe(1);
    expect(carriesValue(masked)).toBe(false);
    reads = 0;
    const t1 = performance.now();
    const plain = { items: rows };
    expect(await maskAnswer(plain, undefined)).toBe(plain);
    const plainMs = performance.now() - t1;
    expect(reads).toBe(0);
    client.query = realQuery;
    console.log(
      `[hidden-fields] 500-row list: masked ${maskedMs.toFixed(1)} ms (one read), no mask ${plainMs.toFixed(3)} ms (no walk)`
    );
  });

  it("(3) search highlights and snippets lose a hidden field's mention", async () => {
    const hit = {
      results: [
        {
          id: ENG,
          collection: "entities",
          document: { id: ENG, propsText: `value: ${VALUE} · site: ${SITE}` },
          highlights: [
            { field: "propsText", snippet: `value: <mark>${VALUE}</mark>` },
          ],
        },
      ],
    };
    const control = await runWithPersonGrantOf(ED, () => maskAnswer(hit));
    expect(carriesValue(control)).toBe(true);
    const worker = await runWithPersonGrantOf(FW, () => maskAnswer(hit));
    expect(carriesValue(worker), text(worker)).toBe(false);
    expect(text(worker)).toContain(SITE);
  });

  it("(3) ask: the model never reads a hidden field, so its answer and citations cannot", async () => {
    const shown: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
      shown.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ answer: "ok" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const answers = [
        {
          substrate: "structured" as const,
          status: "ok" as const,
          items: [
            {
              id: ENG,
              title: "Site visit",
              type: "engagement",
              workspaceId: W,
              // Strings: the context carries a record's text fields.
              properties: { value: String(VALUE), site: SITE },
              snippet: `value: ${VALUE}`,
            },
          ],
        },
      ];
      for (const [who, sees] of [
        [ED, true],
        [FW, false],
      ] as const) {
        shown.length = 0;
        const result = await runWithPersonGrantOf(who, () =>
          synthesizeAnswer(answers as never, "what is the value?", [], W)
        );
        expect(shown, "the model was asked").toHaveLength(1);
        expect(shown[0]!.includes(String(VALUE)), `${who}: ${shown[0]}`).toBe(
          sees
        );
        if (!sees) expect(carriesValue(result)).toBe(false);
      }
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
