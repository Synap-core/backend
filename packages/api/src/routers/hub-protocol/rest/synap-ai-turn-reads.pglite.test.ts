/**
 * A Synap AI turn reads the pod WITHIN its grant (finding 88167026, founder
 * 1 Dec 2026: "list_entities returned zero ... search refused").
 *
 * Through the REAL hub door the AI service calls on an app chat turn: a real
 * pod-signed delegation (`mintIsDelegationToken`) naming the person's Synap AI
 * (`act.sub`) and carrying an app's grant claim (ignored on a Synap AI turn
 * since 2 Dec 2026: the turn reads under the ceiling only), the REAL ceiling read
 * (`resolveSynapAiCeiling`: the grant rows on the agent's pod-held key), the
 * REAL fence and `runWithGrant`, the REAL list and search routes, the REAL
 * entity floor with the grant ANDed, compiled and run as SQL on PGlite. Only
 * the guest check, the api-key store, the AI-service origin list and Typesense
 * (at its boundary: it ranks what the PERSON may see) are stubbed.
 *
 * Pins:
 *   - the founder's grant shape (Synap AI: read, create, edit every kind, no
 *     space limit; the chat app: reads pod-wide) lists and searches every
 *     record of both spaces;
 *   - a ceiling limited to space A lists and searches A's records, never B's;
 *   - a list the grant cannot read (another space, a kind it does not read) is
 *     REFUSED (403 naming what is missing), never answered as an empty list.
 *
 * Cannot see: production Postgres, real Typesense ranking.
 */
import crypto, { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  search: vi.fn(),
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
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: vi.fn(async () => ({ status: "invalid" })),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("@synap/search", () => ({
  searchService: { search: (...a: unknown[]) => h.search(...a) },
}));
vi.mock("@synap/intelligence-client", () => ({
  isIntelligenceServiceOrigin: async (origin: string) => origin === IS_ORIGIN,
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  _resetPodIdentityForTest,
  mintIsDelegationToken,
} from "@synap/database";
// Registers the grant read provider the database floors call (as the API does
// at load); without it a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerEntitiesRoutes } from "./entities.js";
import { registerSearchRoutes } from "./search.js";
import type { HubHono, HubVariables } from "./_shared.js";

const IS_ORIGIN = "https://intelligence.synap.test";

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
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.name === "is_active"
          ? " default true"
          : c.name === "is_personal_agent"
            ? " default false"
            : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const OPERATOR = randomUUID(); // the person
const AI = randomUUID(); // their Synap AI (personal agent)
const AI_KEY = randomUUID(); // its pod-held key: carries the ceiling grant
const CEILING = randomUUID(); // the grant row on that key
const WS_A = randomUUID();
const WS_B = randomUUID();
const TASK = randomUUID();
const PERSON = randomUUID();
const TASK_A = randomUUID();
const TASK_B = randomUUID();
const PERSON_POD = randomUUID(); // pod-wide, filed in no space

/** The Synap Chat app's grant, as it sits on the founder's pod (1 Dec 2026). */
const APP_GRANT = {
  scopes: [
    {
      permissions: ["playbook.run", "session.update", "chat.stream"],
      workspaceIds: [WS_A, WS_B],
      projectIds: null,
      entityIds: null,
    },
    {
      permissions: [
        "entity.read",
        "document.read",
        "relation.read",
        "project.read",
        "session.read",
      ],
      workspaceIds: null,
      projectIds: null,
      entityIds: null,
    },
  ],
  clientId: "app_synap_chat",
};

/**
 * The Synap Chat app's grant VERBATIM as the founder's pod holds it (api key
 * de4acfa3 and its two predecessors since 30 Nov 20:12 UTC, read 1 Dec 2026):
 * 43 reads pod-wide, and the chat verbs pinned to their spaces (11 there; the
 * two spaces here).
 */
const FOUNDER_APP_GRANT = {
  scopes: [
    {
      permissions: [
        "playbook.read",
        "session.read",
        "proposal.read",
        "automation.read",
        "view.read",
        "artifact.read",
        "widget.read",
        "channel.read",
        "agent.read",
        "entity.audience.read",
        "entity.brand-asset.read",
        "entity.brand-voice-guide.read",
        "entity.campaign.read",
        "entity.company.read",
        "entity.competitor.read",
        "entity.content-asset.read",
        "entity.content-composition.read",
        "entity.content-guideline.read",
        "entity.contract.read",
        "entity.deal.read",
        "entity.deliverable.read",
        "entity.devplane_app.read",
        "entity.devplane_feature.read",
        "entity.engagement.read",
        "entity.expense.read",
        "entity.finding.read",
        "entity.invoice.read",
        "entity.issue.read",
        "entity.lead.read",
        "entity.newsletter.read",
        "entity.outreach-touch.read",
        "entity.person.read",
        "entity.post.read",
        "entity.question.read",
        "entity.research-finding.read",
        "entity.revenue-stream.read",
        "entity.task.read",
        "entity.ui-design.read",
        "track.read",
        "entity.read",
        "document.read",
        "relation.read",
        "project.read",
      ],
      workspaceIds: null,
      projectIds: null,
      entityIds: null,
    },
    {
      permissions: ["playbook.run", "session.update", "chat.stream"],
      workspaceIds: [WS_A, WS_B],
      projectIds: null,
      entityIds: null,
    },
  ],
  clientId: "app_synap_chat",
};

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** Set what the person allowed their Synap AI (the one grant row). */
async function setCeiling(
  permissions: string[],
  workspaceIds: string[] | null
) {
  await q(
    `update grants set permissions = $1::text[], workspace_ids = $2::uuid[] where id = $3`,
    [
      `{${permissions.join(",")}}`,
      workspaceIds ? `{${workspaceIds.join(",")}}` : null,
      CEILING,
    ]
  );
}

const savedEnv = {
  file: process.env.SYNAP_POD_IDENTITY_KEY_FILE,
  url: process.env.PUBLIC_URL,
};

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "synap-ai-turn-reads-"));
  const { privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const keyFile = path.join(dir, "pod.pem");
  writeFileSync(
    keyFile,
    privateKey.export({ format: "pem", type: "pkcs8" }) as string,
    { mode: 0o600 }
  );
  process.env.SYNAP_POD_IDENTITY_KEY_FILE = keyFile;
  process.env.PUBLIC_URL = "https://pod.turn-reads.synap.test";
  _resetPodIdentityForTest();

  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    OPERATOR,
    "person@example.test",
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id, is_personal_agent)
     values ($1,$2,'agent',$3,true)`,
    [AI, "synap-ai@example.test", OPERATOR]
  );
  for (const [ws, name] of [
    [WS_A, "Sales"],
    [WS_B, "Builder"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [ws, name, OPERATOR]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, OPERATOR]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'task','Task','kind','system','workspace',true,'{}'::jsonb,null),
            ($2,'person','Person','kind','system','pod',true,'{}'::jsonb,null)`,
    [TASK, PERSON]
  );
  for (const [id, ws, profile, type] of [
    [TASK_A, WS_A, TASK, "task"],
    [TASK_B, WS_B, TASK, "task"],
    [PERSON_POD, null, PERSON, "person"],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,$5,'t','{}'::jsonb,'{}'::jsonb)`,
      [id, OPERATOR, ws, profile, type]
    );
  }
  await q(
    `insert into api_keys (id, user_id, key_name, key_prefix, key_hash, key_type, scope, is_active, linked_user_id, instance_id)
     values ($1,$2,'Synap AI','synap_user_','x','service','{}'::text[],true,$3,'synap-ai')`,
    [AI_KEY, AI, OPERATOR]
  );
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, created_by)
     values ($1,$2,$3,$4,'{entity.*.read}'::text[],$4)`,
    [CEILING, AI_KEY, AI, OPERATOR]
  );
}, 120_000);

afterAll(() => {
  if (savedEnv.file === undefined)
    delete process.env.SYNAP_POD_IDENTITY_KEY_FILE;
  else process.env.SYNAP_POD_IDENTITY_KEY_FILE = savedEnv.file;
  if (savedEnv.url === undefined) delete process.env.PUBLIC_URL;
  else process.env.PUBLIC_URL = savedEnv.url;
  _resetPodIdentityForTest();
});

/** Typesense: every record the PERSON may see, B's first. */
const hit = (id: string) => ({
  id,
  collection: "entities",
  document: { id, title: "t", entityType: "task" },
  highlights: [],
  textMatch: 1,
});
beforeEach(() => {
  h.search.mockReset();
  h.search.mockImplementation(async () => ({
    results: [TASK_B, TASK_A, PERSON_POD].map(hit),
    found: 3,
    searchTimeMs: 1,
  }));
});

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerEntitiesRoutes(hub);
  registerSearchRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

/** One hub call of an app chat turn: the pod's delegation, its app claim. */
function turn(
  pathAndQuery: string,
  appGrant: Record<string, unknown> = APP_GRANT
) {
  const token = mintIsDelegationToken({
    isUrl: IS_ORIGIN,
    operatorUserId: OPERATOR,
    agentUserId: AI,
    channelId: randomUUID(),
    appGrant,
  });
  return app().request(pathAndQuery, {
    headers: { authorization: `Bearer ${token}` },
  });
}

async function listed(res: Response): Promise<string[]> {
  const body = await res.text();
  expect(res.status, body).toBe(200);
  return (JSON.parse(body) as Array<{ id: string }>).map((r) => r.id).sort();
}
async function searched(res: Response): Promise<string[]> {
  const body = await res.text();
  expect(res.status, body).toBe(200);
  return (JSON.parse(body) as { results: Array<{ id: string }> }).results
    .map((r) => r.id)
    .sort();
}
const sorted = (...ids: string[]) => [...ids].sort();

describe("the founder's grant: Synap AI reads, creates and edits every kind, no space limit", () => {
  beforeAll(() =>
    setCeiling(["entity.*.read", "entity.*.create", "entity.*.update"], null)
  );

  it("lists the tasks of both spaces (pod-wide list)", async () => {
    expect(
      await listed(
        await turn(`/api/hub/users/${OPERATOR}/entities?profileSlug=task`)
      )
    ).toEqual(sorted(TASK_A, TASK_B));
  });

  it("lists a space's tasks when the turn names that space", async () => {
    expect(
      await listed(
        await turn(
          `/api/hub/users/${OPERATOR}/entities?profileSlug=task&workspaceId=${WS_B}`
        )
      )
    ).toEqual([TASK_B]);
  });

  it("an app grant narrower than the ceiling does not narrow the turn (founder, 2 Dec 2026: the AI reads under its ceiling only)", async () => {
    const peopleOnly = {
      scopes: [
        {
          permissions: ["entity.person.read"],
          workspaceIds: [WS_A],
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: "app_narrow",
    };
    expect(
      await listed(
        await turn(
          `/api/hub/users/${OPERATOR}/entities?profileSlug=task`,
          peopleOnly
        )
      )
    ).toEqual(sorted(TASK_A, TASK_B));
  });

  it("lists pod-wide people", async () => {
    expect(
      await listed(await turn(`/api/hub/users/me/entities?profileSlug=person`))
    ).toEqual([PERSON_POD]);
  });

  it("searches: every record of both spaces comes back", async () => {
    expect(
      await searched(
        await turn(`/api/hub/search?userId=${OPERATOR}&query=t&limit=20`)
      )
    ).toEqual(sorted(TASK_A, TASK_B, PERSON_POD));
  });
});

describe("the founder's REAL grants (Synap Chat's 43 reads + the founder's Synap AI ceiling), as the AI service calls", () => {
  beforeAll(() =>
    setCeiling(["entity.*.read", "entity.*.create", "entity.*.update"], null)
  );
  const lean = (r: Response) =>
    r.text().then((body) => {
      expect(r.status, body).toBe(200);
      return (JSON.parse(body) as { entities: Array<{ id: string }> }).entities
        .map((e) => e.id)
        .sort();
    });

  it("list_entities (lean, the turn's space): the space's tasks", async () => {
    expect(
      await lean(
        await turn(
          `/api/hub/users/${OPERATOR}/entities?projection=lean&profileSlug=task&workspaceId=${WS_A}&limit=50`,
          FOUNDER_APP_GRANT
        )
      )
    ).toEqual([TASK_A]);
  });

  it("list_entities (lean, pod-wide): every task, and the people", async () => {
    expect(
      await lean(
        await turn(
          `/api/hub/users/${OPERATOR}/entities?projection=lean&profileSlug=task&limit=50`,
          FOUNDER_APP_GRANT
        )
      )
    ).toEqual(sorted(TASK_A, TASK_B));
    expect(
      await lean(
        await turn(
          `/api/hub/users/${OPERATOR}/entities?projection=lean&profileSlug=person&limit=50`,
          FOUNDER_APP_GRANT
        )
      )
    ).toEqual([PERSON_POD]);
  });

  it("search_unified (workspace scope, then pod): never refused", async () => {
    expect(
      await searched(
        await turn(
          `/api/hub/search?userId=${OPERATOR}&query=t&workspaceId=${WS_A}&limit=20`,
          FOUNDER_APP_GRANT
        )
      )
    ).toContain(TASK_A);
    expect(
      await searched(
        await turn(
          `/api/hub/search?userId=${OPERATOR}&query=t&limit=20`,
          FOUNDER_APP_GRANT
        )
      )
    ).toEqual(sorted(TASK_A, TASK_B, PERSON_POD));
  });
});

describe("a ceiling limited to space A: reads A, never B", () => {
  beforeAll(() => setCeiling(["entity.*.read"], [WS_A]));

  it("lists A's tasks and not B's", async () => {
    expect(
      await listed(await turn(`/api/hub/users/me/entities?profileSlug=task`))
    ).toEqual([TASK_A]);
  });

  it("searches A's records and not B's", async () => {
    expect(
      await searched(
        await turn(`/api/hub/search?userId=${OPERATOR}&query=t&limit=20`)
      )
    ).toEqual([TASK_A]);
  });

  it("a list of space B is REFUSED, never an empty list", async () => {
    const res = await turn(
      `/api/hub/users/me/entities?profileSlug=task&workspaceId=${WS_B}`
    );
    const body = await res.text();
    expect(res.status, body).toBe(403);
    expect(body).toMatch(/GRANT_LIST_OUTSIDE/);
    expect(body).toContain("entity.task.read");
  });
});

describe("a ceiling that reads only people: a list of tasks is refused", () => {
  beforeAll(() => setCeiling(["entity.person.read"], null));

  it("refuses a kind the grant does not read (403), never an empty list", async () => {
    const res = await turn(`/api/hub/users/me/entities?profileSlug=task`);
    const body = await res.text();
    expect(res.status, body).toBe(403);
    expect(body).toContain("entity.task.read");
  });

  it("control: the kind it reads is listed", async () => {
    expect(
      await listed(await turn(`/api/hub/users/me/entities?profileSlug=person`))
    ).toEqual([PERSON_POD]);
  });
});

/**
 * Every OTHER door the AI service read on the founder's turn (1 Dec 2026,
 * thread 001ce451), under the founder's verbatim grants. The routes are stubs
 * that answer 200: the subject is the door fence in `hubAuthMiddleware` (a
 * refused door never reaches its route). What each pins:
 *   - the turn's OWN conversation is read (the pod signed the token for that
 *     channel; the route reads the rest through the grant), another thread
 *     is refused;
 *   - the person-data aggregates the grant does not cover (orient: projects,
 *     sessions, proposals, goals; the spaces list; remembered facts) are
 *     REFUSED and say which permission would open them, never answered;
 *   - the kinds the grant reads are listed;
 *   - the AI service's runtime reads ride the delegation: provider
 *     credentials (BYOI), tool briefs, the kinds catalog (/discover, since
 *     the grant reads every kind) and the skill catalog;
 *   - doors nobody opened for a turn (tools, installed) stay refused.
 */
describe("the turn's other doors, under the founder's REAL grants", () => {
  beforeAll(() =>
    setCeiling(["entity.*.read", "entity.*.create", "entity.*.update"], null)
  );
  const THREAD = randomUUID();

  function doorsApp() {
    const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    hub.use("/*", hubAuthMiddleware as never);
    const ok = (c: { json: (b: unknown) => Response }) => c.json({ ok: true });
    for (const p of [
      "/threads/:id/context",
      "/orient",
      "/profiles",
      "/workspaces",
      "/memory",
      "/discover",
      "/tools",
      "/installed",
      "/ai-providers/credentials",
      "/briefs",
      "/agent-skills",
    ])
      hub.get(p, ok as never);
    hub.post("/memory/search", ok as never);
    const root = new Hono();
    root.route("/api/hub", hub);
    return root;
  }

  function call(method: "GET" | "POST", path: string) {
    const token = mintIsDelegationToken({
      isUrl: IS_ORIGIN,
      operatorUserId: OPERATOR,
      agentUserId: AI,
      channelId: THREAD,
      appGrant: FOUNDER_APP_GRANT,
    });
    return doorsApp().request(`/api/hub${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify({ query: "x" }) } : {}),
    });
  }

  async function refused(res: Response): Promise<{
    error: string;
    code: string;
    missing?: string[];
  }> {
    const body = await res.text();
    expect(res.status, body).toBe(403);
    return JSON.parse(body);
  }

  it("reads the turn's own conversation", async () => {
    const res = await call("GET", `/threads/${THREAD}/context`);
    expect(res.status, await res.text()).toBe(200);
  });

  it("refuses another thread's context", async () => {
    const body = await refused(
      await call("GET", `/threads/${randomUUID()}/context`)
    );
    expect(body.code).toBe("GRANT_PERMISSION_MISSING");
    expect(body.missing).toEqual(
      expect.arrayContaining(["channel.read", "document.read"])
    );
  });

  it("lists the kinds (the grant reads every kind)", async () => {
    const res = await call("GET", "/profiles");
    expect(res.status, await res.text()).toBe(200);
  });

  it.each([
    ["GET", "/orient", ["project.read", "session.read", "proposal.read"]],
    ["GET", "/workspaces", ["project.read", "proposal.read"]],
    ["GET", "/memory", ["preference.read"]],
    ["POST", "/memory/search", ["preference.read"]],
  ] as const)(
    "%s %s is refused and names what would open it",
    async (method, path, needs) => {
      const body = await refused(await call(method, path));
      expect(body.code).toBe("GRANT_PERMISSION_MISSING");
      expect(body.missing).toEqual(expect.arrayContaining([...needs]));
      expect(body.error).toContain("refusal, not an empty answer");
    }
  );

  it.each([
    "/ai-providers/credentials",
    "/briefs?tools=synap_create_entity",
    "/discover?summary=true",
    "/agent-skills?system=true&limit=200",
  ])("the AI service's runtime read %s rides the turn", async (path) => {
    const res = await call("GET", path);
    expect(res.status, await res.text()).toBe(200);
  });

  it.each(["/tools", "/installed"])(
    "%s stays refused to the bounded turn",
    async (path) => {
      const body = await refused(await call("GET", path));
      // The code follows `missing`: a dead end only when nothing is named.
      expect(body.code).toBe(
        body.missing?.length
          ? "GRANT_PERMISSION_MISSING"
          : "GRANT_DOOR_UNSUPPORTED"
      );
    }
  );

  describe("a ceiling limited to space A", () => {
    beforeAll(() => setCeiling(["entity.*.read"], [WS_A]));
    afterAll(() =>
      setCeiling(["entity.*.read", "entity.*.create", "entity.*.update"], null)
    );

    // Founder decision D3 (pod session 171ed5f8): the schema door is admitted
    // to a fenced grant and the ROUTE narrows what it answers to the space the
    // grant reaches (`discoverGrantReach`: its kinds, counted over its floor,
    // never space B's). This probe stubs the route, so it can only show the
    // door admits; the narrowing is `discover-schema.pglite.test.ts`'s.
    it("the kinds catalog is admitted; the route narrows it to space A", async () => {
      const res = await call("GET", "/discover?summary=true");
      expect(res.status, await res.text()).toBe(200);
    });

    it("the provider credentials still ride the turn", async () => {
      const res = await call("GET", "/ai-providers/credentials");
      expect(res.status, await res.text()).toBe(200);
    });

    it("tool briefs for space A (reached) ride the turn", async () => {
      const res = await call(
        "GET",
        `/briefs?tools=synap_create_entity&workspaceId=${WS_A}`
      );
      expect(res.status, await res.text()).toBe(200);
    });

    it("tool briefs for space B (outside) are refused, naming it", async () => {
      const body = await refused(
        await call(
          "GET",
          `/briefs?tools=synap_create_entity&workspaceId=${WS_B}`
        )
      );
      expect(body.code).toBe("GRANT_DOOR_UNSUPPORTED");
      expect(body.error).toContain(WS_B);
    });
  });
});
