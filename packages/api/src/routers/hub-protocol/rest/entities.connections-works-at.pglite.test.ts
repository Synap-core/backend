/**
 * CRM G17: a company's people, read by a pod app through `GET /entities/:id/
 * connections?workspaceId=S` with a key granted space S. On the founder's pod
 * Jean-Luc (a pod-wide person with no role, filed for the CRM space) `works_at`
 * Attitude Sport (a pod-wide company wearing the `lead` role in CRM); the edge
 * between two pod-wide records carries no space, and the door returned nobody
 * ("Nobody at Attitude Sport yet").
 *
 * The door returns a pod-wide edge, with its neighbour, when the key's scope
 * reads BOTH ends in one granted space (a role worn there, a shared role
 * granted to it, or a record filed for it): grant-read.ts `podWideLinkWhere`.
 * Founder decision D4 (pod session 171ed5f8) generalized it from `works_at`
 * with a role-wearing end to ANY relation type between two records the scope
 * reads; the owner floor (a pod-wide edge is private to its author) is kept.
 * And a workspace lens no longer drops a pod-wide neighbour the caller reads
 * there (relations.ts `entityConnectionVisibilityWhere` → the entity read
 * floor).
 *
 * D4 THREAT TABLE (rows below):
 *  - both ends read, any type (works_at, related_to, knows; ends homed or
 *    roled) .................................................... returned
 *  - one end of a kind the scope does not read (person-only key) .. NOT
 *  - one end unread (no role, no home in S; home or role only in
 *    another space) ............................................ NOT
 *  - one end trashed ........................................... NOT
 *  - an edge another person wrote (owner floor) ................ NOT
 *  - one scope over two spaces: ends read in different spaces .. NOT
 *  - the full key (floor alone) reads every edge the app may not, but the
 *    other person's.
 *
 * Through the REAL hub auth door (its W1 fence + `runWithGrant`), the REAL
 * route → tRPC `relations.getConnections`, the grant read seam compiled and
 * run as SQL on PGlite. Only the key lookup and the guest check are stubbed;
 * the key's grant is a real `grants` row.
 *
 * Rows rule out: an end the app does not read (no role, no home; another
 * kind; another space; trashed) coming back, another person's edge coming
 * back, two ends read through two different spaces joined, and (D4) a second
 * edge type or two filed-for-CRM records' edge staying out. The full-access
 * control shows the floor alone returns the edges the CRM key must not.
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
  /** Principals the stubbed guest check answers "guest" for. */
  guests: new Set<string>(),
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
  isGuestPrincipal: vi.fn(async (userId: string) => h.guests.has(userId)),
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
import type { HubHono, HubVariables } from "./_shared.js";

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

const OWNER = randomUUID(); // the person who connected the app
const AGENT = randomUUID(); // the app's own agent (the key principal)
const CRM = randomUUID();
const OTHER = randomUUID();
// STRANGER's space OWNER is NOT in; an app grant still names it (N3).
const LOST = randomUUID();
const LOST_A = randomUUID(); // STRANGER's pod-wide person, home LOST
const LOST_B = randomUUID(); // STRANGER's pod-wide person, home LOST
const KNOWS_LOST = randomUUID(); // LOST_A knows LOST_B, written by OWNER
const PERSON_KIND = randomUUID();
const COMPANY_KIND = randomUUID();
const ROLE_LEAD = randomUUID(); // stamped per space
const ROLE_CLIENT = randomUUID(); // shared, granted to CRM (facet stored NULL)

// Companies (all pod-wide).
const ATTITUDE = randomUUID(); // LEAD stamped in CRM          (the pod's case)
const PODCO = randomUUID(); // CLIENT, shared role granted to CRM
const HOMEDCO = randomUUID(); // no role, filed for CRM (home) → read, not roled
const OTHERCO = randomUUID(); // LEAD in OTHER only
// People (all pod-wide, no role).
const JEANLUC = randomUUID(); // home CRM, works_at ATTITUDE  → returned
const PAULINE = randomUUID(); // home CRM, works_at PODCO     → returned
const UNHOMED = randomUUID(); // no home, works_at ATTITUDE  → not (unread end)
const HOMED = randomUUID(); // home CRM, works_at HOMEDCO     → returned (D4: both read)
const OTTO = randomUUID(); // home CRM, works_at OTHERCO      → not (role elsewhere)
const REL_RELATED = randomUUID(); // JEANLUC related_to ATTITUDE → returned (D4: any type)
const GHOST = randomUUID(); // home CRM, trashed
const STRANGER = randomUUID(); // another person of the pod
const KNOWS = randomUUID(); // JEANLUC knows PAULINE (both home CRM) → returned
const KNOWS_THEIRS = randomUUID(); // the same, written by STRANGER   → not (floor)
const KNOWS_GHOST = randomUUID(); // JEANLUC knows GHOST (trashed)    → not
const KNOWS_MIXED = randomUUID(); // JEANLUC knows MIXED (home OTHER) → not
// Home OTHER, works_at ATTITUDE (lead in CRM): read only through OTHER, the
// role only in CRM. Per-space scopes never join the two (finding 3, W3d).
const MIXED = randomUUID();

const READ_ONLY = ["hub-protocol.read"];
const KEYS = {
  /** The CRM app as it asks today (site-crm site.config.ts). */
  crm: {
    id: randomUUID(),
    permissions: [
      "entity.person.read",
      "entity.company.read",
      "facet.read",
      "relation.read",
    ],
    workspaceIds: [CRM] as string[] | null,
  },
  /**
   * The same reads over CRM AND OTHER in ONE scope (an AppAccess v2 mints one
   * scope per tier over its spaces, W2): the works_at join must still read the
   * role and both ends in the SAME space (W3d, finding 3 of #1196).
   */
  /** People and links in LOST, a space the person is not in (N3). */
  lost: {
    id: randomUUID(),
    permissions: ["entity.person.read", "relation.read"],
    workspaceIds: [LOST] as string[] | null,
  },
  merged: {
    id: randomUUID(),
    permissions: [
      "entity.person.read",
      "entity.company.read",
      "facet.read",
      "relation.read",
    ],
    workspaceIds: [CRM, OTHER] as string[] | null,
  },
  /** People and links in CRM, no company (D4: an unread kind at one end). */
  people: {
    id: randomUUID(),
    permissions: ["entity.person.read", "relation.read"],
    workspaceIds: [CRM] as string[] | null,
  },
  /** The owner, unbounded: the floor alone. */
  full: {
    id: randomUUID(),
    permissions: ["*"],
    workspaceIds: null as string[] | null,
  },
};
type KeyName = keyof typeof KEYS;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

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
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [AGENT, "app-agent@example.test", OWNER]
  );
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    STRANGER,
    "stranger@example.test",
  ]);
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Lost',$2,'{}'::jsonb)`,
    [LOST, STRANGER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), LOST, STRANGER]
  );
  for (const [ws, name] of [
    [CRM, "CRM"],
    [OTHER, "Other"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [ws, name, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, OWNER]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id) values
       ($1,'person','Person','kind','system','pod',true,'{}'::jsonb,null),
       ($2,'company','Company','kind','system','pod',true,'{}'::jsonb,null),
       ($3,'lead','Lead','role','workspace','workspace',true,'{}'::jsonb,null),
       ($4,'client','Client','role','shared','pod',true,'{}'::jsonb,null)`,
    [PERSON_KIND, COMPANY_KIND, ROLE_LEAD, ROLE_CLIENT]
  );
  await q(
    `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
    [ROLE_CLIENT, CRM]
  );
  for (const [id, kind, kindId, title, home] of [
    [ATTITUDE, "company", COMPANY_KIND, "Attitude Sport", null],
    [PODCO, "company", COMPANY_KIND, "Podco", null],
    [HOMEDCO, "company", COMPANY_KIND, "Homedco", CRM],
    [OTHERCO, "company", COMPANY_KIND, "Otherco", null],
    [JEANLUC, "person", PERSON_KIND, "Jean-Luc", CRM],
    [PAULINE, "person", PERSON_KIND, "Pauline", CRM],
    [UNHOMED, "person", PERSON_KIND, "Una Unhomed", null],
    [HOMED, "person", PERSON_KIND, "Hugo Homed", CRM],
    [OTTO, "person", PERSON_KIND, "Otto", CRM],
    [MIXED, "person", PERSON_KIND, "Mia Mixed", OTHER],
    [GHOST, "person", PERSON_KIND, "Gus Ghost", CRM],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, home_workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,null,$3,$4,$5,$6,'{}'::jsonb,'{}'::jsonb)`,
      [id, OWNER, home, kindId, kind, title]
    );
  }
  await q(`update entities set deleted_at = now() where id = $1`, [GHOST]);
  for (const [entityId, role, ws] of [
    [ATTITUDE, ROLE_LEAD, CRM],
    [PODCO, ROLE_CLIENT, null],
    [OTHERCO, ROLE_LEAD, OTHER],
  ] as const) {
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties)
       values ($1,$2,$3,$4,$5,'{}'::jsonb)`,
      [randomUUID(), entityId, role, OWNER, ws]
    );
  }
  // Every edge pod-wide (workspace_id null): both ends are pod-wide records.
  for (const [id, source, target, type] of [
    [randomUUID(), JEANLUC, ATTITUDE, "works_at"],
    [randomUUID(), PAULINE, PODCO, "works_at"],
    [randomUUID(), UNHOMED, ATTITUDE, "works_at"],
    [randomUUID(), HOMED, HOMEDCO, "works_at"],
    [randomUUID(), OTTO, OTHERCO, "works_at"],
    [REL_RELATED, JEANLUC, ATTITUDE, "related_to"],
    [randomUUID(), MIXED, ATTITUDE, "works_at"],
    [KNOWS, JEANLUC, PAULINE, "knows"],
    [KNOWS_GHOST, JEANLUC, GHOST, "knows"],
    [KNOWS_MIXED, JEANLUC, MIXED, "knows"],
  ] as const) {
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
       values ($1,$2,null,$3,$4,$5)`,
      [id, OWNER, source, target, type]
    );
  }
  // N3: two of STRANGER's records filed for LOST, linked by OWNER (pod-wide).
  for (const [id, title] of [
    [LOST_A, "Lia Lost"],
    [LOST_B, "Leo Lost"],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, home_workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,null,$3,$4,'person',$5,'{}'::jsonb,'{}'::jsonb)`,
      [id, STRANGER, LOST, PERSON_KIND, title]
    );
  }
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
     values ($1,$2,null,$3,$4,'knows')`,
    [KNOWS_LOST, OWNER, LOST_A, LOST_B]
  );
  // The same link, written by another person: pod-wide, so private to them.
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
     values ($1,$2,null,$3,$4,'knows')`,
    [KNOWS_THEIRS, STRANGER, PAULINE, JEANLUC]
  );
  for (const k of Object.values(KEYS)) {
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1,$2,$3,true)`,
      [k.id, AGENT, OWNER]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
       values ($1,$2,$3,$4,$5::text[],$6::uuid[],$4)`,
      [
        randomUUID(),
        k.id,
        AGENT,
        OWNER,
        `{${k.permissions.join(",")}}`,
        k.workspaceIds ? `{${k.workspaceIds.join(",")}}` : null,
      ]
    );
  }
}, 120_000);

beforeEach(() => {
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const key = KEYS[bearer.replace(/^synap_/, "") as KeyName];
    return {
      status: "valid",
      record: {
        id: key.id,
        userId: AGENT,
        linkedUserId: OWNER,
        parentKeyId: null,
        scope: READ_ONLY,
        keyType: "hub_inbound",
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
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

interface Conn {
  entityId: string;
  entity: { id: string } | null;
  source: string;
  relationId?: string;
  relationType?: string;
  direction: string;
}

/** The graph connections of `id`, as the CRM reads them (lens = CRM). */
async function graphOf(key: KeyName, id: string): Promise<Conn[]> {
  const res = await app().request(
    `/api/hub/entities/${id}/connections?workspaceId=${CRM}&limit=100`,
    { headers: { authorization: `Bearer synap_${key}` } }
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { connections: Conn[] };
  return body.connections.filter((c) => c.source === "graph");
}
const neighbours = (conns: Conn[]) => conns.map((c) => c.entityId).sort();

describe("GET /entities/:id/connections?workspaceId=CRM — a pod-wide works_at edge reaches the app (CRM G17)", () => {
  it("the company wearing a role stamped in CRM: its person comes back, edge and record (the Attitude Sport case)", async () => {
    const conns = await graphOf("crm", ATTITUDE);
    // D4: Jean-Luc also comes back through `related_to`; this row is the
    // works_at one.
    const jeanLuc = conns.find(
      (c) => c.entityId === JEANLUC && c.relationType === "works_at"
    );
    expect(jeanLuc).toMatchObject({
      relationType: "works_at",
      direction: "incoming",
      entity: { id: JEANLUC },
    });
  });

  it("the other way round: the person's page shows the company", async () => {
    const conns = await graphOf("crm", JEANLUC);
    expect(
      conns.find(
        (c) => c.entityId === ATTITUDE && c.relationType === "works_at"
      )
    ).toMatchObject({ direction: "outgoing", entity: { id: ATTITUDE } });
  });

  it("a company wearing a SHARED role granted to CRM (facet stored pod-wide): its person comes back", async () => {
    expect(neighbours(await graphOf("crm", PODCO))).toEqual([PAULINE]);
    // D4: Pauline also knows Jean-Luc (both filed for CRM); the works_at
    // edge to Podco is the one this row is about.
    const pauline = await graphOf("crm", PAULINE);
    expect(
      pauline
        .filter((c) => c.relationType === "works_at")
        .map((c) => c.entityId)
    ).toEqual([PODCO]);
    expect(neighbours(pauline)).toEqual([PODCO, JEANLUC].sort());
  });
});

describe("D4: any pod-wide edge whose two ends the scope reads reaches the app", () => {
  it("another relation type between the same two records comes back (related_to beside works_at)", async () => {
    const conns = await graphOf("crm", ATTITUDE);
    expect(neighbours(conns)).toEqual([JEANLUC, JEANLUC]);
    expect(conns.map((c) => c.relationId)).toContain(REL_RELATED);
  });

  it("two records both filed for CRM (no role on either): their edge comes back", async () => {
    expect(neighbours(await graphOf("crm", HOMEDCO))).toEqual([HOMED]);
    expect(neighbours(await graphOf("crm", HOMED))).toEqual([HOMEDCO]);
  });

  it("two people the app reads: their `knows` edge comes back, from both sides", async () => {
    const conns = await graphOf("crm", JEANLUC);
    expect(conns.map((c) => c.relationId)).toContain(KNOWS);
    expect((await graphOf("crm", PAULINE)).map((c) => c.relationId)).toContain(
      KNOWS
    );
  });
});

describe("SECURITY: nothing else reaches the app", () => {
  it("never the person the app does not read", async () => {
    const conns = await graphOf("crm", ATTITUDE);
    expect(neighbours(conns)).not.toContain(UNHOMED);
    expect(neighbours(conns)).not.toContain(MIXED);
    expect(JSON.stringify(conns)).not.toContain("Una Unhomed");
  });

  it("an end of a kind the scope does not read keeps the edge out (a people-only key: no company)", async () => {
    const conns = await graphOf("people", JEANLUC);
    expect(neighbours(conns)).toEqual([PAULINE]);
    expect(conns.map((c) => c.relationId)).toEqual([KNOWS]);
    expect(await graphOf("people", ATTITUDE)).toEqual([]);
  });

  it("a trashed end, an end read only in another space, another person's edge: NOT returned", async () => {
    const ids = (await graphOf("crm", JEANLUC)).map((c) => c.relationId);
    expect(ids).not.toContain(KNOWS_GHOST);
    expect(ids).not.toContain(KNOWS_MIXED);
    expect(ids).not.toContain(KNOWS_THEIRS);
    expect(
      (await graphOf("crm", PAULINE)).map((c) => c.relationId)
    ).not.toContain(KNOWS_THEIRS);
  });

  it("asked about the person the app does not read (by id): the edge to the lead company is NOT returned", async () => {
    // The neighbour (ATTITUDE) is one the app reads, so only the edge rule's
    // "both ends read" keeps this out: it would say who works where.
    expect(await graphOf("crm", UNHOMED)).toEqual([]);
  });

  it("the person of a company whose role is in another space: no edge", async () => {
    expect(await graphOf("crm", OTTO)).toEqual([]);
  });

  it("control: the owner's full key reads every one of those edges (the grant is what keeps them out)", async () => {
    expect(neighbours(await graphOf("full", ATTITUDE))).toEqual(
      [JEANLUC, JEANLUC, UNHOMED, MIXED].sort()
    );
    expect(neighbours(await graphOf("full", HOMEDCO))).toEqual([HOMED]);
    expect(neighbours(await graphOf("full", OTTO))).toEqual([OTHERCO]);
    const ids = (await graphOf("full", JEANLUC)).map((c) => c.relationId);
    expect(ids).toContain(KNOWS_MIXED);
    // The floor keeps another person's pod-wide edge from the owner too: D4
    // never widened it.
    expect(ids).not.toContain(KNOWS_THEIRS);
  });
});

describe("SECURITY: one scope over two spaces reads both ends per space (W3d, finding 3)", () => {
  it("an edge whose ends are read in two different spaces is NOT returned", async () => {
    // Per-space scopes (CRM; OTHER) never read both ends in one space: CRM
    // does not read Mia (home OTHER), OTHER does not read Attitude (role in
    // CRM) nor Jean-Luc (home CRM). Read once over [CRM, OTHER] the join saw
    // both ends.
    expect(neighbours(await graphOf("merged", ATTITUDE))).toEqual([
      JEANLUC,
      JEANLUC,
    ]);
    expect(await graphOf("merged", MIXED)).toEqual([]);
    expect(
      (await graphOf("merged", JEANLUC)).map((c) => c.relationId)
    ).not.toContain(KNOWS_MIXED);
  });

  it("what one space joins on its own still comes back (Jean-Luc, Pauline)", async () => {
    expect(neighbours(await graphOf("merged", JEANLUC))).toEqual(
      [ATTITUDE, ATTITUDE, PAULINE].sort()
    );
    expect(neighbours(await graphOf("merged", PODCO))).toEqual([PAULINE]);
  });

  // Control: the owner's full key reads Mia's edge (the ATTITUDE row of the
  // full-access control above): the grant is what keeps it out.
});

/**
 * D4 through the two other graph doors a pod app reads (security review):
 * GET /relations (with includeEnds) and GET /entities?includeRelations=true
 * read the same grant clause as /connections, so the same edges, and no
 * others, reach the app.
 */
describe("D4 through GET /relations and GET /entities?includeRelations=true", () => {
  type RelRow = {
    id: string;
    ends?: {
      source: { id: string; kind?: string };
      target: { id: string; kind?: string };
    };
  };
  const relations = async (key: KeyName, query: string) => {
    const res = await app().request(`/api/hub/relations?${query}`, {
      headers: { authorization: `Bearer synap_${key}` },
    });
    const text = await res.text();
    expect(res.status, text).toBe(200);
    return (JSON.parse(text) as { relations: RelRow[] }).relations;
  };

  it("GET /relations: the readable pod-wide edges, ends named; nothing else", async () => {
    const rows = await relations(
      "crm",
      `workspaceId=${CRM}&sourceIds=${JEANLUC}&targetIds=${JEANLUC}&includeEnds=true`
    );
    const ids = rows.map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining([KNOWS, REL_RELATED]));
    for (const hidden of [KNOWS_GHOST, KNOWS_MIXED, KNOWS_THEIRS])
      expect(ids).not.toContain(hidden);
    const knows = rows.find((r) => r.id === KNOWS)!;
    expect(knows.ends!.target).toMatchObject({ id: PAULINE, kind: "person" });
  });

  it("GET /entities?includeRelations=true: each row carries the same edges", async () => {
    const res = await app().request(
      `/api/hub/entities?workspaceId=${CRM}&profileSlug=person&includeRelations=true&limit=100`,
      { headers: { authorization: "Bearer synap_crm" } }
    );
    const text = await res.text();
    expect(res.status, text).toBe(200);
    const rows = JSON.parse(text) as Array<{
      id: string;
      relations?: Array<{ id: string }>;
    }>;
    const jeanLuc = rows.find((r) => r.id === JEANLUC)!;
    const ids = (jeanLuc.relations ?? []).map((l) => l.id);
    expect(ids).toContain(KNOWS);
    for (const hidden of [KNOWS_GHOST, KNOWS_MIXED, KNOWS_THEIRS])
      expect(ids).not.toContain(hidden);
  });

  it("N3: an edge between two records of a space the person is not in never reaches the app that names it", async () => {
    const res = await app().request(
      `/api/hub/relations?sourceIds=${LOST_A}&targetIds=${LOST_A}`,
      { headers: { authorization: "Bearer synap_lost" } }
    );
    const text = await res.text();
    // A refusal is no leak either; an answer must not carry the edge.
    if (res.status === 200) expect(text).not.toContain(KNOWS_LOST);
    else expect(res.status).toBe(403);
    // Control: the person's own key reads the edge they wrote (owner floor).
    const own = await relations(
      "full",
      `sourceIds=${LOST_A}&targetIds=${LOST_A}`
    );
    expect(own.map((r) => r.id)).toContain(KNOWS_LOST);
  });
});

/**
 * A GUEST (invité: a guest project role, no pod participation) and the graph
 * doors. The hub refuses a guest principal on EVERY route at its auth door
 * (`refuseGuestPrincipal`, _middleware/auth.ts, GUEST_REFUSED_BODY): a guest
 * reads only what was shared with them, through the app. So `includeEnds`
 * never names an end to a guest through the hub, and an end-naming parity row
 * for a guest cannot be made non-vacuous here (it would assert parity over an
 * empty answer). What IS guarded: the refusal itself, on the doors that name
 * ends.
 */
describe("a guest and the graph doors", () => {
  it("is refused at the hub door before any end is named (GET /relations?includeEnds, /entities?includeRelations)", async () => {
    // Whichever principal the door judges (the key's person after the
    // identity remap, or the key's own user), it is the guest here.
    h.guests.add(OWNER);
    h.guests.add(AGENT);
    try {
      for (const path of [
        `/api/hub/relations?workspaceId=${CRM}&sourceIds=${JEANLUC}&targetIds=${JEANLUC}&includeEnds=true`,
        `/api/hub/entities?workspaceId=${CRM}&profileSlug=person&includeRelations=true`,
      ]) {
        const res = await app().request(path, {
          headers: { authorization: "Bearer synap_crm" },
        });
        const text = await res.text();
        expect(res.status, `${path} → ${text}`).toBe(403);
        expect(JSON.parse(text)).toMatchObject({ code: "FORBIDDEN" });
        expect(text).not.toContain(JEANLUC);
      }
    } finally {
      h.guests.clear();
    }
  });

  it.todo(
    "includeEnds end-naming parity for a guest with shared items: unreachable through the hub (guests are refused at its auth door); belongs to the app's own guest door if one ever serves graph ends"
  );
});
