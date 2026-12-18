/**
 * The graph reads a pod app draws a board from, in one call each:
 *  - `GET /relations?targetIds=` (incoming links) and `includeEnds=true` (each
 *    edge's two ends named);
 *  - `GET /entities?includeRelations=true` (each row's own links, both ways);
 *  - `GET /discover`: each property's `isLifecycle` and `temporalRole`.
 *
 * Driven through the REAL hub auth door (W1 fence + identity remap +
 * `runWithGrant`), the REAL routes, the REAL tRPC procedures, the REAL floors
 * and the REAL profile resolution, compiled and run as SQL on PGlite. Stubbed:
 * the key lookup (`apiKeyService`) and the guest check. Each key's grant is a
 * real `grants` row.
 *
 * Rows rule out:
 *  - `targetIds` dropped on the way down (every edge comes back) or read as
 *    `sourceIds`; an incoming dependency edge missing from it;
 *  - an END named to a caller that may not read it: a note in a space the key
 *    is not granted, a person of a kind the key does not read, a thing in a
 *    space the person is not in. The parity row asks `GET /entities/{id}` the
 *    same question, so "named" and "readable" cannot drift;
 *  - an edge the caller may not read showing up as a row's link;
 *  - a default response that starts carrying `ends` / `relations`;
 *  - a per-row cap that is not applied, or a cut row not said to be cut;
 *  - a per-row load (one batched read per page);
 *  - a discover property that loses its lifecycle or temporal declaration.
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
  loadRowLinks: vi.fn(),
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
vi.mock("../../../services/links/relation-ends.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  h.loadRowLinks.mockImplementation(
    actual.loadRowLinks as (...a: unknown[]) => unknown
  );
  return { ...actual, loadRowLinks: h.loadRowLinks };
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

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
// Registers the grant read provider the database floors call (as the API does
// at load) — otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerEntitiesRoutes } from "./entities.js";
import { registerRelationsRoutes } from "./relations.js";
import { registerDiscoverRoutes } from "./discover.js";
import type { HubHono, HubVariables } from "./_shared.js";
import { MAX_RELATIONS_PER_ROW } from "../../../services/links/relation-ends.js";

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
          : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const OWNER = randomUUID(); // the person whose pod it is
const STRANGER = randomUUID(); // another person: OWNER is not in their space
const WS = randomUUID(); // the space the app is granted
const WS2 = randomUUID(); // OWNER's other space: not granted to the app
const THEIRS = randomUUID(); // STRANGER's space
const NOTE = randomUUID(); // kind profiles
const PERSON = randomUUID();
const STATUS_DEF = randomUUID(); // property defs of `note`
const DUE_DEF = randomUUID();
const BODY_DEF = randomUUID();

const A = randomUUID(); // WS note "Alpha"
const B = randomUUID(); // WS note "Beta"
const C = randomUUID(); // WS2 note "Gamma": the owner reads it, the app not
const P = randomUUID(); // pod-wide person "Ada"
const X = randomUUID(); // STRANGER's note: nobody here reads it
const HUB = randomUUID(); // WS note with more links than the cap
const DEP = randomUUID(); // a dependency link id (B blocked_by A)

const E_AB = randomUUID(); // A → B, derived_from, in WS
const E_CA = randomUUID(); // C → A, relates_to, stamped WS: app reads the edge, not C
const E_AP = randomUUID(); // A → P, mentions, in WS: P is a person
const E_XA = randomUUID(); // X → A, in THEIRS: nobody here reads the edge

type Key = {
  id: string;
  keyType: string;
  clientId: string | null;
  scopes: Array<{ permissions: string[]; workspaceIds: string[] | null }>;
};
const KEYS = {
  /** The person's own key, unbounded: the pod-wide token. */
  full: {
    id: randomUUID(),
    keyType: "hub_inbound",
    clientId: null,
    scopes: [{ permissions: ["*"], workspaceIds: null }],
  },
  /** A scoped app: notes and their links in WS, nothing else. */
  space: {
    id: randomUUID(),
    keyType: "app_person",
    clientId: "graph-app",
    scopes: [
      {
        permissions: ["entity.note.read", "relation.read"],
        workspaceIds: [WS],
      },
    ],
  },
  /** The same app that also reads people across the pod. */
  app: {
    id: randomUUID(),
    keyType: "app_person",
    clientId: "graph-app",
    scopes: [
      {
        permissions: ["entity.note.read", "relation.read"],
        workspaceIds: [WS],
      },
      { permissions: ["entity.person.read"], workspaceIds: null },
    ],
  },
} satisfies Record<string, Key>;
type KeyName = keyof typeof KEYS;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

let clock = Date.parse("2026-12-01T00:00:00Z");
const tick = () => new Date((clock += 1000)).toISOString();

async function edge(
  id: string,
  ws: string,
  from: string,
  to: string,
  type: string,
  owner = OWNER
) {
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, source_kind, target_kind, type, metadata, created_at)
     values ($1,$2,$3,$4,$5,'entity','entity',$6,'{}'::jsonb,$7)`,
    [id, owner, ws, from, to, type, tick()]
  );
}

const HUB_TARGETS = Array.from({ length: MAX_RELATIONS_PER_ROW + 2 }, () =>
  randomUUID()
);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    OWNER,
    "owner@example.test",
  ]);
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    STRANGER,
    "stranger@example.test",
  ]);
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  for (const [ws, name, owner] of [
    [WS, "Studio", OWNER],
    [WS2, "Other", OWNER],
    [THEIRS, "Theirs", STRANGER],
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
  // `origin` set as on a pod (NOT NULL, default 'unknown'; this DDL carries
  // no defaults): the slug resolver skips probe kinds with
  // `origin <> 'probe'`, which a NULL origin never passes.
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, origin)
     values ($1,'note','Note','kind','system','workspace',true,'{}'::jsonb,'core'),
            ($2,'person','Person','kind','system','pod',true,'{}'::jsonb,'core')`,
    [NOTE, PERSON]
  );
  // `note`'s schema: a lifecycle select, a due date, a plain text.
  await q(
    `insert into property_defs (id, slug, value_type, constraints, ui_hints)
     values ($1,'status','string',$4::jsonb,'{}'::jsonb),
            ($2,'due','date','{}'::jsonb,'{}'::jsonb),
            ($3,'body','string','{}'::jsonb,'{}'::jsonb)`,
    [STATUS_DEF, DUE_DEF, BODY_DEF, JSON.stringify({ enum: ["draft", "done"] })]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle, temporal_role)
     values ($1,$2,false,0,true,null),($1,$3,false,1,false,'due'),($1,$4,false,2,false,null)`,
    [NOTE, STATUS_DEF, DUE_DEF, BODY_DEF]
  );

  const entity = async (
    id: string,
    owner: string,
    ws: string | null,
    profile: string,
    type: string,
    title: string
  ) =>
    q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,$5,$6,'{}'::jsonb,'{}'::jsonb)`,
      [id, owner, ws, profile, type, title]
    );
  await entity(A, OWNER, WS, NOTE, "note", "Alpha");
  await entity(B, OWNER, WS, NOTE, "note", "Beta");
  await entity(C, OWNER, WS2, NOTE, "note", "Gamma");
  await entity(P, OWNER, null, PERSON, "person", "Ada");
  await entity(X, STRANGER, THEIRS, NOTE, "note", "Secret");
  await entity(HUB, OWNER, WS, NOTE, "note", "Hub");
  for (const [i, id] of HUB_TARGETS.entries())
    await entity(id, OWNER, WS, NOTE, "note", `t${i}`);

  await edge(E_AB, WS, A, B, "derived_from");
  await edge(E_CA, WS, C, A, "relates_to");
  await edge(E_AP, WS, A, P, "mentions");
  await edge(E_XA, THEIRS, X, A, "relates_to", STRANGER);
  for (const target of HUB_TARGETS)
    await edge(randomUUID(), WS, HUB, target, "relates_to");
  // B --blocked_by--> A: "B depends_on A" on the relation reading.
  await q(
    `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, created_at, state)
     values ($1,$2,'entity',$3,'entity',$4,'blocked_by','{}'::jsonb,$5,$6,'active')`,
    [DEP, WS, B, A, OWNER, tick()]
  );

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
          k.clientId,
        ]
      );
    }
  }
}, 120_000);

beforeEach(() => {
  h.loadRowLinks.mockClear();
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const key: Key = KEYS[bearer.replace(/^synap_/, "") as KeyName];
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
  registerRelationsRoutes(hub);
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

type End = { id: string; title?: string | null; kind?: string } | null;
type RelationRow = {
  id: string;
  type: string;
  sourceEntityId: string;
  targetEntityId: string;
  ends?: { source: End; target: End };
};
type Relations = { relations: RelationRow[] };
type Link = {
  id: string;
  type: string;
  direction: "outgoing" | "incoming";
  other: { id: string; title?: string | null; kind?: string };
  createdAt: string;
};
type Row = { id: string; relations?: Link[]; relationsTruncated?: true };

const byId = <T extends { id: string }>(rows: T[]) =>
  new Map(rows.map((r) => [r.id, r]));

describe("GET /relations?targetIds= — a thing's incoming links in one call", () => {
  it("only the edges whose target is asked, a dependency included", async () => {
    const body = await ok<Relations>(await get(`/relations?targetIds=${A}`));
    expect(body.relations.map((r) => r.id).sort()).toEqual([E_CA, DEP].sort());
    for (const r of body.relations) expect(r.targetEntityId).toBe(A);
  });

  it("with sourceIds, either side: every edge touching the ids", async () => {
    const body = await ok<Relations>(
      await get(`/relations?workspaceId=${WS}&sourceIds=${A}&targetIds=${A}`)
    );
    expect(body.relations.map((r) => r.id).sort()).toEqual(
      [E_AB, E_CA, E_AP, DEP].sort()
    );
  });

  it("never past the floor: another person's edge into A stays out", async () => {
    const body = await ok<Relations>(await get(`/relations?targetIds=${A}`));
    expect(body.relations.map((r) => r.id)).not.toContain(E_XA);
  });

  it("refuses a malformed or oversized set, and targetIds with entityId", async () => {
    expect((await get(`/relations?targetIds=nope`)).status).toBe(400);
    const many = Array.from({ length: 201 }, () => randomUUID()).join(",");
    expect((await get(`/relations?targetIds=${many}`)).status).toBe(400);
    expect((await get(`/relations?entityId=${A}&targetIds=${B}`)).status).toBe(
      400
    );
  });
});

describe("GET /relations?includeEnds=true — each edge's two ends, named only when readable", () => {
  it("the default rows carry no ends", async () => {
    const body = await ok<Relations>(await get(`/relations?sourceIds=${A}`));
    expect(body.relations.length).toBeGreaterThan(0);
    for (const r of body.relations) expect(r).not.toHaveProperty("ends");
  });

  it("the person's own key: both ends named with title and kind", async () => {
    const body = await ok<Relations>(
      await get(`/relations?sourceIds=${A}&targetIds=${A}&includeEnds=true`)
    );
    const rows = byId(body.relations);
    expect(rows.get(E_AB)!.ends).toEqual({
      source: { id: A, title: "Alpha", kind: "note" },
      target: { id: B, title: "Beta", kind: "note" },
    });
    expect(rows.get(E_CA)!.ends!.source).toEqual({
      id: C,
      title: "Gamma",
      kind: "note",
    });
    expect(rows.get(E_AP)!.ends!.target).toEqual({
      id: P,
      title: "Ada",
      kind: "person",
    });
  });

  it("a scoped app: an end in an ungranted space or of an unread kind keeps only its id", async () => {
    const body = await ok<Relations>(
      await get(
        `/relations?workspaceId=${WS}&sourceIds=${A}&targetIds=${A}&includeEnds=true`,
        "space"
      )
    );
    const rows = byId(body.relations);
    // The app reads these edges (they live in WS) …
    expect(rows.has(E_CA)).toBe(true);
    expect(rows.has(E_AP)).toBe(true);
    // … but not C (in WS2) nor P (a person): their id only, nothing else.
    expect(rows.get(E_CA)!.ends!.source).toEqual({ id: C });
    expect(rows.get(E_AP)!.ends!.target).toEqual({ id: P });
    expect(rows.get(E_AB)!.ends!.target).toEqual({
      id: B,
      title: "Beta",
      kind: "note",
    });
  });

  it("parity: an end is named exactly when GET /entities/{id} reads it, for every key", async () => {
    for (const key of Object.keys(KEYS) as KeyName[]) {
      const body = await ok<Relations>(
        await get(
          `/relations?workspaceId=${WS}&sourceIds=${A}&targetIds=${A}&includeEnds=true`,
          key
        )
      );
      const ends = body.relations.flatMap((r) => [
        r.ends!.source!,
        r.ends!.target!,
      ]);
      expect(ends.length).toBeGreaterThan(0);
      for (const end of ends) {
        const readable = (await get(`/entities/${end.id}`, key)).status === 200;
        expect(
          "kind" in end,
          `${key}: end ${end.id} named=${"kind" in end} readable=${readable}`
        ).toBe(readable);
      }
    }
  });

  it("with entityId: a 400, never an unannotated neighbour list", async () => {
    expect(
      (await get(`/relations?entityId=${A}&includeEnds=true`)).status
    ).toBe(400);
  });
});

describe("GET /entities?includeRelations=true — each row carries its own links", () => {
  const list = async (key: KeyName, query: string) =>
    ok<Row[]>(await get(`/entities?limit=100&${query}`, key));

  it("the default rows carry no relations, and nothing is loaded", async () => {
    const rows = await list("full", `workspaceId=${WS}&profileSlug=note`);
    expect(rows.map((r) => r.id)).toContain(A);
    for (const r of rows) expect(r).not.toHaveProperty("relations");
    expect(h.loadRowLinks).not.toHaveBeenCalled();
  });

  it("both directions, newest first, the other end named, dependencies included", async () => {
    const rows = byId(
      await list(
        "full",
        `workspaceId=${WS}&profileSlug=note&includeRelations=true`
      )
    );
    const a = rows.get(A)!;
    expect(a.relationsTruncated).toBeUndefined();
    expect(
      a.relations!.map((l) => [l.id, l.direction, l.other.id, l.type])
    ).toEqual([
      [DEP, "incoming", B, "depends_on"],
      [E_AP, "outgoing", P, "mentions"],
      [E_CA, "incoming", C, "relates_to"],
      [E_AB, "outgoing", B, "derived_from"],
    ]);
    expect(a.relations![1]!.other).toEqual({
      id: P,
      title: "Ada",
      kind: "person",
    });
    // B sees the same dependency from its side.
    expect(rows.get(B)!.relations!.find((l) => l.id === DEP)!.direction).toBe(
      "outgoing"
    );
    // A row with one link carries just that one.
    expect(rows.get(HUB_TARGETS[0]!)!.relations).toEqual([
      expect.objectContaining({ direction: "incoming", type: "relates_to" }),
    ]);
  });

  it("a scoped app: the edges it reads, an unreadable other end kept to its id", async () => {
    const rows = byId(
      await list("space", `profileSlug=note&includeRelations=true`)
    );
    const a = rows.get(A)!;
    const links = byId(a.relations!);
    expect(links.get(E_CA)!.other).toEqual({ id: C });
    expect(links.get(E_AP)!.other).toEqual({ id: P });
    expect(links.get(E_AB)!.other).toEqual({
      id: B,
      title: "Beta",
      kind: "note",
    });
    // The edge from a stranger's space is never a link.
    expect(links.has(E_XA)).toBe(false);
  });

  it("the app that reads people pod-wide gets the person named", async () => {
    const rows = byId(
      await list("app", `profileSlug=note&includeRelations=true`)
    );
    const links = byId(rows.get(A)!.relations!);
    const readable = (await get(`/entities/${P}`, "app")).status === 200;
    expect("kind" in links.get(E_AP)!.other).toBe(readable);
    expect(links.get(E_CA)!.other).toEqual({ id: C });
  });

  it(`at most ${MAX_RELATIONS_PER_ROW} per row, newest first, and a cut row says so`, async () => {
    const rows = byId(
      await list(
        "full",
        `workspaceId=${WS}&profileSlug=note&includeRelations=true`
      )
    );
    const hub = rows.get(HUB)!;
    expect(hub.relations).toHaveLength(MAX_RELATIONS_PER_ROW);
    expect(hub.relationsTruncated).toBe(true);
    expect(hub.relations!.map((l) => l.other.id)).toEqual(
      [...HUB_TARGETS].reverse().slice(0, MAX_RELATIONS_PER_ROW)
    );
  });

  it("relationTypes narrows the links", async () => {
    const rows = byId(
      await list(
        "full",
        `workspaceId=${WS}&profileSlug=note&includeRelations=true&relationTypes=mentions,depends_on`
      )
    );
    expect(rows.get(A)!.relations!.map((l) => l.id)).toEqual([DEP, E_AP]);
  });

  it("one batched load for the page, never one per row", async () => {
    const rows = await list(
      "full",
      `workspaceId=${WS}&profileSlug=note&includeRelations=true`
    );
    expect(h.loadRowLinks).toHaveBeenCalledTimes(1);
    expect(h.loadRowLinks.mock.calls[0]![1]).toEqual(rows.map((r) => r.id));
  });

  it("with q, or relationTypes alone: a 400", async () => {
    expect((await get(`/entities?q=a&includeRelations=true`)).status).toBe(400);
    expect((await get(`/entities?relationTypes=mentions`)).status).toBe(400);
  });
});

describe("GET /discover — a property says when it is the lifecycle or a date role", () => {
  type Prop = { slug: string; isLifecycle?: boolean; temporalRole?: string };
  it("the lifecycle and the due date are declared, the plain field neither", async () => {
    const body = await ok<{
      profiles: Array<{ slug: string; properties: Prop[] }>;
    }>(await get(`/discover?userId=${OWNER}&profileSlugs=note`));
    const note = body.profiles.find((p) => p.slug === "note")!;
    const props = byIdSlug(note.properties);
    expect(props.get("status")).toMatchObject({ isLifecycle: true });
    expect(props.get("status")).not.toHaveProperty("temporalRole");
    expect(props.get("due")).toMatchObject({
      isLifecycle: false,
      temporalRole: "due",
    });
    expect(props.get("body")).toMatchObject({ isLifecycle: false });
    expect(props.get("body")).not.toHaveProperty("temporalRole");
  });
});

function byIdSlug<T extends { slug: string }>(rows: T[]) {
  return new Map(rows.map((r) => [r.slug, r]));
}
