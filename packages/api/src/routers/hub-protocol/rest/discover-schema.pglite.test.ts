/**
 * `GET /discover` as the ONE schema door a pod app reads (pod session
 * 171ed5f8, founder decisions D1-D3):
 *  - D1: each property's `role` (the date roles, `status` = the lifecycle,
 *    `amount`, `reference`, `title`, `identifier`), from its one store;
 *  - D2: each kind's `links` (its declared `profile_relations`, both
 *    directions: relation type, other kind, backing property, cardinality);
 *  - D3: a key bounded by a grant (a pod app pinned to spaces) is answered
 *    only what its grant reads in the space it names: kinds, links, relation
 *    vocabulary and counts.
 *
 * Driven through the REAL hub auth door (W1 fence + identity remap +
 * `runWithGrant`), the REAL route, the REAL tRPC procedures, the REAL floors
 * (the grant hook in `ownerPrivateVisibleWhere`) and the REAL profile
 * resolution, compiled and run as SQL on PGlite. Stubbed: the key lookup
 * (`apiKeyService`) and the guest check. Each key's grant is a real `grants`
 * row.
 *
 * Rows rule out:
 *  - D1: a semantic role not reaching the wire; a date role or the lifecycle
 *    not read as a role; a plain field carrying one;
 *  - D2: a link missing a direction; a link through another space's overlay
 *    relation def; the backing property or cardinality dropped;
 *  - D3: see the threat table in its describe block.
 *
 * Cannot see: production Postgres (no FKs/enums/defaults here).
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  getApiKeyStatus: vi.fn(),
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
    getApiKeyStatus: (...a: unknown[]) => h.getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
// Registers the grant read provider the database floors call (as the API does
// at load) — otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerEntitiesRoutes } from "./entities.js";
import { registerDiscoverRoutes } from "./discover.js";
import { invalidateProfileFillCache } from "../../../services/discover/usage-aggregate.js";
import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID(); // the person whose pod it is
const STRANGER = randomUUID();
const WS = randomUUID(); // the space the app is granted
const WS2 = randomUUID(); // OWNER's other space
const THEIRS = randomUUID(); // STRANGER's space
const LOST = randomUUID(); // STRANGER's space OWNER is not in (a grant can still name it)

// Kinds.
const NOTE = randomUUID(); // workspace kind: lifecycle + due date
const QUOTE = randomUUID(); // workspace kind: amount + reference
const PERSON = randomUUID(); // pod-wide kind
const CONTRACT = randomUUID(); // a kind no app key reads
const LEAD = randomUUID(); // a role (applies to person and contract)
const MEMO = randomUUID(); // a kind homed in WS2, seen at WS's lens (origin: WS2)
const DIARY = randomUUID(); // OWNER's own kind (scope user)
// Property defs.
const D_STATUS = randomUUID();
const D_DUE = randomUUID();
const D_BODY = randomUUID();
const D_TOTAL = randomUUID();
const D_REF = randomUUID();
const D_CLIENT = randomUUID(); // quote.client → person, backs billed_to
// Relation defs (test data: the product code names none).
const R_BILLED = randomUUID(); // base: quote → person (backed by quote.client)
const R_ABOUT = randomUUID(); // base: quote → note
const R_COVERS = randomUUID(); // base: quote → contract
const R_WS2 = randomUUID(); // WS2's overlay def: note → quote

const KEYS = {
  /** The person's own key, unbounded. */
  full: {
    id: randomUUID(),
    keyType: "hub_inbound",
    scopes: [{ permissions: ["*"], workspaceIds: null as string[] | null }],
  },
  /** A pod app pinned to WS: notes, quotes and relations there. */
  space: {
    id: randomUUID(),
    keyType: "app_person",
    scopes: [
      {
        permissions: ["entity.note.read", "entity.quote.read", "relation.read"],
        workspaceIds: [WS] as string[] | null,
      },
    ],
  },
  /** The same app reading people pod-wide, and roles in WS. */
  app: {
    id: randomUUID(),
    keyType: "app_person",
    scopes: [
      {
        permissions: [
          "entity.note.read",
          "entity.quote.read",
          "entity.memo.read",
          "relation.read",
          "facet.read",
        ],
        workspaceIds: [WS] as string[] | null,
      },
      { permissions: ["entity.person.read"], workspaceIds: null },
    ],
  },
  /** Notes in WS, no relation read. */
  noRel: {
    id: randomUUID(),
    keyType: "app_person",
    scopes: [
      { permissions: ["entity.note.read"], workspaceIds: [WS] as string[] },
    ],
  },
  /** Notes in WS, quotes only in WS2: a kind readable in one space only. */
  split: {
    id: randomUUID(),
    keyType: "app_person",
    scopes: [
      {
        permissions: ["entity.note.read", "relation.read"],
        workspaceIds: [WS] as string[],
      },
      {
        permissions: ["entity.quote.read", "relation.read"],
        workspaceIds: [WS2] as string[],
      },
    ],
  },
  /** Every kind, pinned to WS (N2: never the person's own kinds). */
  wide: {
    id: randomUUID(),
    keyType: "app_person",
    scopes: [
      {
        permissions: ["entity.read", "relation.read"],
        workspaceIds: [WS] as string[],
      },
    ],
  },
  /** Notes in LOST, a space OWNER is not in (S3: no oracle). */
  lost: {
    id: randomUUID(),
    keyType: "app_person",
    scopes: [
      { permissions: ["entity.note.read"], workspaceIds: [LOST] as string[] },
    ],
  },
  /** Sessions only: no kind at all. */
  sessions: {
    id: randomUUID(),
    keyType: "app_person",
    scopes: [{ permissions: ["session.read"], workspaceIds: [WS] as string[] }],
  },
};
type KeyName = keyof typeof KEYS;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());

  for (const [id, email] of [
    [OWNER, "owner@example.test"],
    [STRANGER, "stranger@example.test"],
  ] as const) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      email,
    ]);
  }
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  for (const [ws, name, owner] of [
    [WS, "Studio", OWNER],
    [WS2, "Other", OWNER],
    [THEIRS, "Theirs", STRANGER],
    [LOST, "Lost", STRANGER],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [ws, name, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, owner]
    );
  }
  await q(
    // origin 'core', as a pod's rows: the real column is NOT NULL DEFAULT
    // 'unknown' and the slug lookup refuses NULL (PGlite has no defaults here).
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, origin)
     values ($1,'note','Note','kind','system','workspace',true,'{}'::jsonb,'core'),
            ($2,'quote','Quote','kind','system','workspace',true,'{}'::jsonb,'core'),
            ($3,'person','Person','kind','system','pod',true,'{}'::jsonb,'core'),
            ($4,'contract','Contract','kind','system','workspace',true,'{}'::jsonb,'core'),
            ($5,'lead','Lead','role','system','workspace',true,'{}'::jsonb,'core')`,
    [NOTE, QUOTE, PERSON, CONTRACT, LEAD]
  );
  await q(
    `update profiles set applicable_kinds = '{person,contract}' where id = $1`,
    [LEAD]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, origin, workspace_id, user_id)
     values ($1,'memo','Memo','kind','workspace','pod',true,'{}'::jsonb,'template',$3,null),
            ($2,'diary','Diary','kind','user','workspace',true,'{}'::jsonb,'authored',null,$4)`,
    [MEMO, DIARY, WS2, OWNER]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints, ui_hints)
     values ($1,'status','string',$7::jsonb,'{}'::jsonb),
            ($2,'due','date','{}'::jsonb,'{}'::jsonb),
            ($3,'body','string','{}'::jsonb,'{}'::jsonb),
            ($4,'total','number','{}'::jsonb,'{}'::jsonb),
            ($5,'ref','string','{}'::jsonb,'{}'::jsonb),
            ($6,'client','entity_id',$8::jsonb,$9::jsonb)`,
    [
      D_STATUS,
      D_DUE,
      D_BODY,
      D_TOTAL,
      D_REF,
      D_CLIENT,
      JSON.stringify({ enum: ["draft", "done"] }),
      // S1: the client field names `person`, a kind the pinned app does not read.
      JSON.stringify({ targetProfileSlug: "person" }),
      JSON.stringify({ linkedProfileSlug: "person" }),
    ]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle, temporal_role, semantic_role)
     values ($1,$3,false,0,true,null,null),
            ($1,$4,false,1,false,'due',null),
            ($1,$5,false,2,false,null,null),
            ($2,$6,false,0,false,null,'amount'),
            ($2,$7,false,1,false,null,'reference'),
            ($2,$8,false,2,false,null,null)`,
    [NOTE, QUOTE, D_STATUS, D_DUE, D_BODY, D_TOTAL, D_REF, D_CLIENT]
  );
  for (const [id, slug, ws] of [
    [R_BILLED, "billed_to", null],
    [R_ABOUT, "about", null],
    [R_COVERS, "covers", null],
    [R_WS2, "ws2_only", WS2],
  ] as const) {
    await q(
      `insert into relation_defs (id, slug, display_name, workspace_id, user_id, ui_hints, is_directional)
       values ($1,$2,$2,$3,$4,'{}'::jsonb,true)`,
      [id, slug, ws, OWNER]
    );
  }
  for (const [source, target, def, prop, meta] of [
    [QUOTE, PERSON, R_BILLED, D_CLIENT, { cardinality: "many-to-one" }],
    [QUOTE, NOTE, R_ABOUT, null, {}],
    [QUOTE, CONTRACT, R_COVERS, null, {}],
    [NOTE, QUOTE, R_WS2, null, {}],
  ] as const) {
    await q(
      `insert into profile_relations (source_profile_id, target_profile_id, relation_def_id, display_order, property_def_id, metadata)
       values ($1,$2,$3,0,$4,$5::jsonb)`,
      [source, target, def, prop, JSON.stringify(meta)]
    );
  }

  const entity = async (
    owner: string,
    ws: string | null,
    profile: string,
    type: string,
    title: string
  ) =>
    q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,$5,$6,'{}'::jsonb,'{}'::jsonb)`,
      [randomUUID(), owner, ws, profile, type, title]
    );
  await entity(OWNER, WS, NOTE, "note", "Alpha");
  await entity(OWNER, WS, NOTE, "note", "Beta");
  await entity(OWNER, WS2, NOTE, "note", "Gamma");
  await entity(OWNER, WS2, NOTE, "note", "Delta");
  await entity(OWNER, WS2, NOTE, "note", "Epsilon");
  await entity(OWNER, WS, QUOTE, "quote", "Q-1");
  await entity(OWNER, WS2, QUOTE, "quote", "Q-2");
  await entity(OWNER, WS2, QUOTE, "quote", "Q-3");
  await entity(OWNER, WS, CONTRACT, "contract", "Secret contract");
  await entity(OWNER, null, PERSON, "person", "Ada");
  // OWNER's pod-scoped rows (no space): the person's own key counts them in a
  // fill, a key pinned to WS never (B1).
  await entity(OWNER, null, NOTE, "note", "Pocket note");
  await entity(OWNER, null, QUOTE, "quote", "Pocket quote");
  await entity(STRANGER, THEIRS, NOTE, "note", "Stranger's note");

  for (const k of Object.values(KEYS)) {
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1,$2,null,true)`,
      [k.id, OWNER]
    );
    for (const scope of k.scopes) {
      await q(
        `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by, client_id)
         values ($1,$2,$3,$3,$4::text[],$5::uuid[],$3,$6)`,
        [
          randomUUID(),
          k.id,
          OWNER,
          `{${scope.permissions.join(",")}}`,
          scope.workspaceIds ? `{${scope.workspaceIds.join(",")}}` : null,
          k.keyType === "app_person" ? "schema-app" : null,
        ]
      );
    }
  }
}, 120_000);

beforeEach(() => {
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const key = KEYS[bearer.replace(/^synap_/, "") as KeyName];
    return {
      status: "valid",
      record: {
        id: key.id,
        userId: OWNER,
        linkedUserId: null,
        parentKeyId: null,
        scope: ["hub-protocol.read"],
        keyType: key.keyType,
        workspaceId: null,
        expiresAt: null,
      },
    };
  });
});

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerEntitiesRoutes(hub);
  registerDiscoverRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

const get = (path: string, key: KeyName = "full") =>
  app().request(`/api/hub${path}`, {
    headers: { authorization: `Bearer synap_${key}` },
  });

async function ok<T>(res: Response): Promise<T> {
  const body = await res.text();
  expect(res.status, body).toBe(200);
  return JSON.parse(body) as T;
}

type Prop = {
  slug: string;
  role?: string;
  temporalRole?: string;
  isLifecycle?: boolean;
};
type Link = {
  relationType: string;
  direction: "outgoing" | "incoming";
  kind: string;
  property?: string;
  cardinality?: string;
};
type FullProfile = {
  slug: string;
  properties: Prop[];
  links?: Link[];
};
type Full = {
  profiles: FullProfile[];
  relationTypes?: Array<{ slug: string }>;
  relationTypesWithheld?: string;
  linksError?: string;
};
type Summary = {
  profiles: Array<{ slug: string; entityCount?: number }>;
  relationTypes?: Array<{ slug: string }>;
  relationTypesWithheld?: string;
  usageError?: string;
};

const full = async (query: string, key: KeyName = "full") =>
  ok<Full>(await get(`/discover?userId=${OWNER}&${query}`, key));
const bySlug = <T extends { slug: string }>(rows: T[]) =>
  new Map(rows.map((r) => [r.slug, r]));
const linkKeys = (links: Link[] | undefined) =>
  (links ?? []).map((l) => `${l.direction}:${l.relationType}:${l.kind}`).sort();

describe("D1 — each property says its role", () => {
  it("the semantic roles, a date role and the lifecycle arrive as `role`; a plain field has none", async () => {
    const body = await full(`workspaceId=${WS}&profileSlugs=note,quote`);
    const profiles = bySlug(body.profiles);
    const note = bySlug(profiles.get("note")!.properties);
    const quote = bySlug(profiles.get("quote")!.properties);
    expect(quote.get("total")).toMatchObject({ role: "amount" });
    expect(quote.get("ref")).toMatchObject({ role: "reference" });
    expect(quote.get("client")).not.toHaveProperty("role");
    expect(note.get("due")).toMatchObject({ role: "due", temporalRole: "due" });
    expect(note.get("status")).toMatchObject({
      role: "status",
      isLifecycle: true,
    });
    expect(note.get("body")).not.toHaveProperty("role");
  });
});

describe("D2 — each kind's links, both directions", () => {
  it("the person's key: outgoing and incoming, with the backing property and cardinality", async () => {
    const body = await full(`workspaceId=${WS}&profileSlugs=quote,note`);
    const profiles = bySlug(body.profiles);
    const quote = profiles.get("quote")!;
    expect(linkKeys(quote.links)).toEqual([
      "outgoing:about:note",
      "outgoing:billed_to:person",
      "outgoing:covers:contract",
    ]);
    expect(
      quote.links!.find((l) => l.relationType === "billed_to")
    ).toMatchObject({ property: "client", cardinality: "many-to-one" });
    // The same link read from the other end. WS2's overlay def is not WS's
    // vocabulary: its link stays out at this lens.
    expect(linkKeys(profiles.get("note")!.links)).toEqual([
      "incoming:about:quote",
    ]);
    expect(body.linksError).toBeUndefined();
  });

  it("at WS2's lens its overlay def resolves, and its link appears", async () => {
    const body = await full(`workspaceId=${WS2}&profileSlugs=note`);
    expect(linkKeys(body.profiles[0]!.links)).toEqual([
      "incoming:about:quote",
      "outgoing:ws2_only:quote",
    ]);
  });

  it("a kind with no declared link gets [] (none), never absent", async () => {
    const body = await full(`workspaceId=${WS}&profileSlugs=lead`);
    expect(body.profiles[0]).toMatchObject({ slug: "lead", links: [] });
  });

  it("the summary tier stays light: no links", async () => {
    const body = await ok<{ profiles: Array<Record<string, unknown>> }>(
      await get(`/discover?userId=${OWNER}&workspaceId=${WS}&summary=true`)
    );
    expect(body.profiles.length).toBeGreaterThan(0);
    for (const p of body.profiles) expect(p).not.toHaveProperty("links");
  });
});

/**
 * D3 THREAT TABLE — a key bounded by a grant reads the schema door.
 *
 *  T1 pinned scope, its own space ......... its kinds only, counts in that space
 *  T2 pod-wide scope (an app's people) .... that kind appears, and links to it
 *  T3 kind with no read grant ............. never listed, never named by a link
 *  T4 kind readable in ONE space only ..... listed in that space, not the other
 *  T5 counts .............................. = what the list door gives the key
 *  T6 a space the grant does not reach .... 403, nothing read; no space = 403
 *  T7 no relation read .................... vocabulary and links withheld
 *  T8 no kind at all ...................... 403 at the fence
 *  T9 the person's own key ................ unchanged: every kind, no space needed
 *  T10 fill under a grant ................. counted in the granted space only
 */
describe("D3 — a key bounded by a grant reads only what its grant reads", () => {
  const summary = async (key: KeyName, ws: string) =>
    ok<Summary>(
      await get(
        `/discover?userId=${OWNER}&workspaceId=${ws}&summary=true&sort=name`,
        key
      )
    );
  const slugs = (rows: Array<{ slug: string }>) =>
    rows.map((r) => r.slug).sort();

  it("T1 pinned scope: only its kinds, in its space", async () => {
    const body = await summary("space", WS);
    expect(slugs(body.profiles)).toEqual(["note", "quote"]);
  });

  it("T2 pod-wide scope: the app reading people sees person, its role and the link to it", async () => {
    const s = await summary("app", WS);
    expect(slugs(s.profiles)).toEqual([
      "lead",
      "memo",
      "note",
      "person",
      "quote",
    ]);
    const body = await full(`workspaceId=${WS}&profileSlugs=quote`, "app");
    expect(linkKeys(body.profiles[0]!.links)).toEqual([
      "outgoing:about:note",
      "outgoing:billed_to:person",
    ]);
  });

  it("T3 a kind it does not read: not listed, not by slug, not named by a link", async () => {
    const s = await summary("space", WS);
    expect(slugs(s.profiles)).not.toContain("contract");
    expect(slugs(s.profiles)).not.toContain("person");
    expect(slugs(s.profiles)).not.toContain("lead");
    const asked = await full(
      `workspaceId=${WS}&profileSlugs=contract`,
      "space"
    );
    expect(asked.profiles).toEqual([]);
    const quote = await full(`workspaceId=${WS}&profileSlugs=quote`, "space");
    expect(linkKeys(quote.profiles[0]!.links)).toEqual(["outgoing:about:note"]);
    expect(JSON.stringify(quote)).not.toContain("contract");
    expect(JSON.stringify(quote.profiles[0]!.links)).not.toContain("person");
  });

  it("T4 a kind readable in one space only: there and not elsewhere, links included", async () => {
    expect(slugs((await summary("split", WS)).profiles)).toEqual(["note"]);
    expect(slugs((await summary("split", WS2)).profiles)).toEqual(["quote"]);
    // At WS the quote end of note's link is not read: the link is not named.
    const note = await full(`workspaceId=${WS}&profileSlugs=note`, "split");
    expect(note.profiles[0]!.links).toEqual([]);
  });

  it("T5 counts are the key's own: equal to what the list door gives it, never the pod's", async () => {
    for (const [key, ws, kind] of [
      ["space", WS, "note"],
      ["space", WS, "quote"],
      ["split", WS2, "quote"],
    ] as const) {
      const s = await summary(key, ws);
      const counted = s.profiles.find((p) => p.slug === kind)!.entityCount;
      const listed = await ok<unknown[]>(
        await get(
          `/entities?limit=100&workspaceId=${ws}&profileSlug=${kind}`,
          key
        )
      );
      expect(counted, `${key}@${ws}:${kind}`).toBe(listed.length);
    }
    expect((await summary("space", WS)).profiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slug: "note", entityCount: 2 }),
        expect.objectContaining({ slug: "quote", entityCount: 1 }),
      ])
    );
    expect(
      (await summary("split", WS2)).profiles.find((p) => p.slug === "quote")!
        .entityCount
    ).toBe(2);
  });

  it("T5b relevance: both tiers say it over the kinds the grant left; a key with withheld facts is never told `other`", async () => {
    type Labelled = { profiles: Array<{ slug: string; relevance?: string }> };
    const read = async (query: string, key: KeyName) => {
      const body = await ok<Labelled>(
        await get(`/discover?userId=${OWNER}&workspaceId=${WS}${query}`, key)
      );
      return Object.fromEntries(
        body.profiles.map((p) => [p.slug, p.relevance])
      );
    };
    for (const query of ["", "&summary=true"]) {
      const person = await read(query, "full");
      expect(person).toMatchObject({
        note: "used", // two notes in WS
        contract: "used",
        person: "other", // the one person is in no space
        diary: "other",
      });
      expect(person.lead).toBeUndefined(); // a role
      // It reads no playbook and no view: what it sees is said, the rest is not.
      expect(await read(query, "app")).toEqual({
        note: "used",
        quote: "used",
        person: undefined,
        memo: undefined,
        lead: undefined,
      });
    }
    // The summary keeps the order its `sort` names.
    const s = await summary("full", WS);
    const names = s.profiles.map((p) => p.slug);
    expect(names).toEqual([...names].sort());
    // No space named: nothing to matter to.
    const pod = await ok<Labelled>(
      await get(`/discover?userId=${OWNER}&summary=true`)
    );
    for (const p of pod.profiles) expect(p).not.toHaveProperty("relevance");
  });

  it("T6 a space the grant does not reach, or none named: 403, nothing read", async () => {
    for (const path of [
      `/discover?userId=${OWNER}&workspaceId=${WS2}&summary=true`,
      `/discover?userId=${OWNER}&workspaceId=${THEIRS}&summary=true`,
      `/discover?userId=${OWNER}&summary=true`,
      `/discover?userId=${OWNER}&profileSlugs=note`,
    ]) {
      const res = await get(path, "space");
      const text = await res.text();
      expect(res.status, `${path} → ${text}`).toBe(403);
      expect(text).not.toContain("note");
      expect(text).not.toContain("contract");
    }
  });

  it("T7 no relation read: the vocabulary and the links are withheld, said so", async () => {
    const s = await summary("noRel", WS);
    expect(slugs(s.profiles)).toEqual(["note"]);
    expect(s.relationTypes).toBeUndefined();
    expect(s.relationTypesWithheld).toEqual(expect.any(String));
    const body = await full(`workspaceId=${WS}&profileSlugs=note`, "noRel");
    expect(body.profiles[0]).not.toHaveProperty("links");
    expect(body.relationTypes).toBeUndefined();
    expect(body.relationTypesWithheld).toEqual(expect.any(String));
    // With relation.read: the lens's vocabulary (base + WS), not WS2's overlay.
    const withRel = await summary("space", WS);
    const types = (withRel.relationTypes ?? []).map((t) => t.slug).sort();
    expect(types).toEqual(["about", "billed_to", "covers"]);
  });

  it("T8 a key reading no kind is refused at the fence", async () => {
    const res = await get(
      `/discover?userId=${OWNER}&workspaceId=${WS}&summary=true`,
      "sessions"
    );
    expect(res.status).toBe(403);
  });

  it("T9 the person's own key: every kind, no space needed, counts across its spaces", async () => {
    const body = await ok<Summary>(
      await get(`/discover?userId=${OWNER}&summary=true&sort=name`)
    );
    expect(slugs(body.profiles)).toEqual(
      expect.arrayContaining(["contract", "lead", "note", "person", "quote"])
    );
    expect(body.relationTypesWithheld).toBeUndefined();
    // The pod-wide count the pinned app must never see: notes in WS and WS2
    // and the person's pod-scoped one.
    expect(body.profiles.find((p) => p.slug === "note")!.entityCount).toBe(6);
  });

  it("T10 fill under a grant: measured over the granted space only", async () => {
    const body = await ok<{
      profiles: Array<{
        slug: string;
        properties: Array<{
          slug: string;
          fill?: { filled: number; sampleSize: number };
        }>;
      }>;
    }>(
      await get(
        `/discover?userId=${OWNER}&workspaceId=${WS}&profileSlugs=note&fill=true`,
        "space"
      )
    );
    const status = body.profiles[0]!.properties.find(
      (p) => p.slug === "status"
    );
    expect(status?.fill?.sampleSize).toBe(2);
  });
});

/**
 * SECURITY REVIEW of feat/app-schema-roles (independent read-only pass): each
 * finding's row, written to go red without its fix.
 */
describe("security review — findings B1, B2, S1, S3, N1, N2", () => {
  type FillBody = {
    profiles: Array<{
      slug: string;
      properties: Array<{
        slug: string;
        fill?: { filled: number; sampleSize: number };
      }>;
    }>;
  };
  const sampleOf = async (key: KeyName, kind: string, user = OWNER) => {
    const body = await ok<FillBody>(
      await get(
        `/discover?userId=${user}&workspaceId=${WS}&profileSlugs=${kind}&fill=true`,
        key
      )
    );
    return body.profiles[0]!.properties[0]!.fill?.sampleSize;
  };

  it("B1 the fill cache never serves one grant's numbers to another, in either order", async () => {
    invalidateProfileFillCache();
    // The person first (2 notes in WS + their pod-scoped one), then the app.
    expect(await sampleOf("full", "note")).toBe(3);
    expect(await sampleOf("space", "note")).toBe(2);
    invalidateProfileFillCache();
    // The app first (1 quote in WS), then the person (+ their pod-scoped one).
    expect(await sampleOf("space", "quote")).toBe(1);
    expect(await sampleOf("full", "quote")).toBe(2);
  });

  it("B2 the fill reads the authenticated person, never the query's userId", async () => {
    invalidateProfileFillCache();
    expect(await sampleOf("full", "note", STRANGER)).toBe(3);
    expect(await sampleOf("full", "note", OWNER)).toBe(3);
  });

  it("S1 a property never names a kind the grant does not read; a role's kinds are filtered", async () => {
    type P = {
      slug: string;
      targetProfileSlug?: string;
      uiHints?: Record<string, unknown>;
      constraints?: Record<string, unknown>;
    };
    const clientOf = async (key: KeyName) =>
      (
        await full(`workspaceId=${WS}&profileSlugs=quote`, key)
      ).profiles[0]!.properties.find((p) => p.slug === "client") as P;
    const hidden = await clientOf("space");
    expect(hidden.targetProfileSlug).toBeUndefined();
    expect(hidden.uiHints?.linkedProfileSlug).toBeUndefined();
    expect(hidden.constraints?.targetProfileSlug).toBeUndefined();
    expect(JSON.stringify(hidden)).not.toContain("person");
    // The app that reads people sees the same field whole.
    expect((await clientOf("app")).constraints?.targetProfileSlug).toBe(
      "person"
    );
    // A role's applicable kinds: only the ones read.
    const lead = async (key: KeyName) =>
      (
        await ok<{ profiles: Array<{ applicableKinds?: string[] | null }> }>(
          await get(
            `/discover?userId=${OWNER}&workspaceId=${WS}&profileSlugs=lead`,
            key
          )
        )
      ).profiles[0]!.applicableKinds;
    expect(await lead("app")).toEqual(["person"]);
    expect([...((await lead("full")) ?? [])].sort()).toEqual([
      "contract",
      "person",
    ]);
  });

  it("S3 a pod-wide read reaches no space by itself; with no space it reads the base lens", async () => {
    expect(
      (
        await get(
          `/discover?userId=${OWNER}&workspaceId=${WS2}&summary=true`,
          "app"
        )
      ).status
    ).toBe(403);
    const base = await ok<Summary>(
      await get(`/discover?userId=${OWNER}&summary=true&sort=name`, "app")
    );
    expect(base.profiles.map((p) => p.slug)).toEqual(["person"]);
  });

  it("S3 every refusal is the same answer: unreached space, a space the person is not in, no space", async () => {
    const bodies = await Promise.all(
      [
        [`workspaceId=${THEIRS}`, "space"],
        [`workspaceId=${LOST}`, "space"],
        [`workspaceId=${LOST}`, "lost"],
        [``, "space"],
        [`workspaceId=${LOST}&profileSlugs=note`, "lost"],
      ].map(async ([query, key]) => {
        const res = await get(
          `/discover?userId=${OWNER}&summary=true&${query}`,
          key as KeyName
        );
        return `${res.status} ${await res.text()}`;
      })
    );
    expect(bodies[0]).toMatch(/^403 /);
    for (const b of bodies) expect(b).toBe(bodies[0]);
    expect(bodies[0]).not.toContain(LOST);
    expect(bodies[0]).not.toContain(THEIRS);
  });

  it("N1 origin groups and rows never name a space the grant does not reach", async () => {
    const groupsOf = async (key: KeyName) =>
      ok<{
        profiles: Array<{ slug: string; origin?: { workspaceId?: string } }>;
        groups?: Array<{ key: string; label: string }>;
      }>(
        await get(
          `/discover?userId=${OWNER}&workspaceId=${WS}&summary=true&groups=origin`,
          key
        )
      );
    // Control: the person's own key names WS2 (memo is homed there).
    const own = await groupsOf("full");
    expect(own.groups!.map((g) => g.key)).toContain(`workspace:${WS2}`);
    const app = await groupsOf("app");
    expect(app.profiles.map((p) => p.slug)).toContain("memo");
    expect(app.groups!.map((g) => g.key)).not.toContain(`workspace:${WS2}`);
    expect(JSON.stringify(app)).not.toContain(WS2);
  });

  it("N2 a pinned entity.read never lists the person's own kinds", async () => {
    const wide = await ok<Summary>(
      await get(
        `/discover?userId=${OWNER}&workspaceId=${WS}&summary=true`,
        "wide"
      )
    );
    expect(wide.profiles.map((p) => p.slug)).toContain("note");
    expect(wide.profiles.map((p) => p.slug)).not.toContain("diary");
    const own = await ok<Summary>(
      await get(`/discover?userId=${OWNER}&workspaceId=${WS}&summary=true`)
    );
    expect(own.profiles.map((p) => p.slug)).toContain("diary");
  });
});
