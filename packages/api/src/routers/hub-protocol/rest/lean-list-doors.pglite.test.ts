/**
 * The lean list doors an app reads its pod through (Content Studio audit
 * 4e6de473, lane be-lean-doors): a count with no rows, slim entity rows,
 * the links of many things in one call, lean sessions and lean playbooks.
 *
 * Driven through the REAL hub auth door (W1 fence + identity remap +
 * `runWithGrant`), the REAL routes, the REAL tRPC procedures and the REAL
 * floors, compiled and run as SQL on PGlite. Stubbed: the key lookup
 * (`apiKeyService`) and the guest check. Each key's grant is a real `grants`
 * row.
 *
 * Rows rule out:
 *  - a count that reads a wider population than the list (another person's
 *    space, a row outside the key's grant): the count must equal the list;
 *  - a count of an unknown kind reading 0 (it is a 404);
 *  - a lean flag that is accepted and ignored (same bytes as full);
 *  - `sourceIds` dropped on the way down (every edge of the space comes back)
 *    or widening past the floor;
 *  - `detail=lean` dropped on the sessions or playbooks doors.
 * Each lean door also holds a per-row byte ceiling (the reply budget).
 *
 * Cannot see: production Postgres, production row sizes (the live numbers
 * are in the PR).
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

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
// Registers the grant read provider the database floors call (as the API does
// at load) — otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerEntitiesRoutes } from "./entities.js";
import { registerRelationsRoutes } from "./relations.js";
import { registerFocusSessionsRoutes } from "./focus-sessions.js";
import { registerPlaybooksRoutes } from "./playbooks.js";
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

const OWNER = randomUUID(); // the person whose pod it is
const AGENT = randomUUID(); // the key principal, linked to OWNER
const OTHER = randomUUID(); // another person on the pod
const WS = randomUUID();
const WS_OTHER = randomUUID(); // OTHER's space: OWNER is not a member
const PROJECT = randomUUID();
const NOTE = randomUUID();
const SIGNAL = randomUUID();
const N1 = randomUUID(); // WS note, filed into PROJECT, a long body
const N2 = randomUUID(); // WS note
const N3 = randomUUID(); // OWNER's pod-wide note
const S1 = randomUUID(); // WS signal
const O1 = randomUUID(); // OTHER's notes in WS_OTHER
const O2 = randomUUID();
const SESSION = randomUUID();
const PLAYBOOK = randomUUID();
const LONG = "x".repeat(4000);

const KEYS = {
  full: { id: randomUUID(), permissions: ["*"], projectIds: null },
  project: {
    id: randomUUID(),
    permissions: ["entity.*.read"],
    projectIds: [PROJECT],
  },
} as const;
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

  for (const [id, email] of [
    [OWNER, "owner@example.test"],
    [OTHER, "other@example.test"],
  ]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      email,
    ]);
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [AGENT, "agent@example.test", OWNER]
  );
  for (const [ws, owner] of [
    [WS, OWNER],
    [WS_OTHER, OTHER],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
      [ws, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, owner]
    );
  }
  for (const [id, slug] of [
    [NOTE, "note"],
    [SIGNAL, "signal_item"],
  ]) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
       values ($1,$2,$2,'kind','system','workspace',true,'{}'::jsonb,null)`,
      [id, slug]
    );
  }
  const entity = async (
    id: string,
    owner: string,
    ws: string | null,
    profile: string,
    type: string,
    properties: Record<string, unknown> = {}
  ) =>
    q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,$5,'t',$6::jsonb,$7::jsonb)`,
      [
        id,
        owner,
        ws,
        profile,
        type,
        JSON.stringify(properties),
        JSON.stringify({ trace: LONG }),
      ]
    );
  await entity(N1, OWNER, WS, NOTE, "note", { body: LONG, pillar: "craft" });
  await entity(N2, OWNER, WS, NOTE, "note", { body: LONG });
  await entity(N3, OWNER, null, NOTE, "note");
  await entity(S1, OWNER, WS, SIGNAL, "signal_item");
  await entity(O1, OTHER, WS_OTHER, NOTE, "note");
  await entity(O2, OTHER, WS_OTHER, NOTE, "note");

  await q(
    `insert into projects (id, name, user_id, workspace_id) values ($1,'Launch',$2,$3)`,
    [PROJECT, OWNER, WS]
  );
  const edge = async (
    owner: string,
    ws: string,
    source: string,
    target: string,
    type: string,
    minutesAgo: number
  ) =>
    q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, source_kind, target_kind, type, created_at)
       values ($1,$2,$3,$4,$5,'entity','entity',$6, now() - ($7 || ' minutes')::interval)`,
      [randomUUID(), owner, ws, source, target, type, String(minutesAgo)]
    );
  await edge(OWNER, WS, N1, PROJECT, "belongs_to_project", 10);
  await edge(OWNER, WS, N1, N2, "derived_from", 9);
  await edge(OWNER, WS, N2, S1, "derived_from", 8);
  await edge(OWNER, WS, S1, N1, "derived_from", 7);
  await edge(OWNER, WS, N3, N2, "derived_from", 6);
  await edge(OTHER, WS_OTHER, O1, O2, "derived_from", 5);

  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, started_at, criteria, stages, metadata, expected_outputs, verification_report, stage_history)
     values ($1,$2,$3,'Ship it','active',now(),$4::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb)`,
    [
      SESSION,
      OWNER,
      WS,
      JSON.stringify([{ key: "c1", label: "Done", check: { body: LONG } }]),
      JSON.stringify([{ key: "s1", name: "Draft" }]),
      JSON.stringify({ prompt: LONG, runTurns: 3 }),
      JSON.stringify([
        { key: "o1", label: "Post", owner: "human", answer: LONG },
      ]),
      JSON.stringify({ notes: LONG }),
      JSON.stringify([{ stage: "s1", at: "2026-11-01", note: LONG }]),
    ]
  );

  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, scope, created_at, stages, metadata, criteria, expected_outputs, params)
     values ($1,$2,$3,'Produce',$4,'active','session',now(),$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb)`,
    [
      PLAYBOOK,
      WS,
      OWNER,
      LONG,
      JSON.stringify([
        {
          key: "draft",
          name: "Draft",
          subjectStatus: "In Draft",
          gate: { kind: "human" },
          goal: LONG,
          description: LONG,
          criteria: [{ key: "k", label: LONG }],
        },
      ]),
      JSON.stringify({ notes: LONG }),
      JSON.stringify([{ key: "c", label: LONG }]),
      JSON.stringify([{ key: "o", label: LONG }]),
      JSON.stringify([{ name: "post", label: "Post", required: true }]),
    ]
  );

  for (const k of Object.values(KEYS)) {
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, project_ids, created_by)
       values ($1,$2,$3,$4,$5::text[],$6::uuid[],$4)`,
      [
        randomUUID(),
        k.id,
        AGENT,
        OWNER,
        `{${k.permissions.join(",")}}`,
        k.projectIds ? `{${k.projectIds.join(",")}}` : null,
      ]
    );
  }
}, 120_000);

beforeEach(() => {
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const name = bearer.replace(/^synap_/, "") as KeyName;
    return {
      status: "valid",
      record: {
        id: KEYS[name].id,
        userId: AGENT,
        linkedUserId: OWNER,
        parentKeyId: null,
        scope: ["hub-protocol.read"],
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
  registerFocusSessionsRoutes(hub);
  registerPlaybooksRoutes(hub);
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

async function listedIds(path: string, key: KeyName = "full") {
  const rows = await ok<Array<{ id: string }>>(await get(path, key));
  return rows.map((r) => r.id).sort();
}

type Counts = {
  total: number;
  byProfile: Array<{ profileSlug: string; count: number }>;
};

describe("GET /entities/counts — a count answers without rows, and only what the list would return", () => {
  it("one total, equal to the list's length (the person's own floor)", async () => {
    const counts = await ok<Counts>(await get("/entities/counts"));
    const listed = await listedIds("/entities?limit=100");
    expect(listed).toEqual([N1, N2, N3, S1].sort());
    expect(counts).toEqual({ total: listed.length, byProfile: [] });
  });

  it("one count per slug asked, in the order asked", async () => {
    expect(
      await ok<Counts>(
        await get("/entities/counts?profileSlugs=signal_item,note")
      )
    ).toEqual({
      total: 4,
      byProfile: [
        { profileSlug: "signal_item", count: 1 },
        { profileSlug: "note", count: 3 },
      ],
    });
  });

  it("the lens narrows as on the list: one space without pod-wide things", async () => {
    const path = `workspaceId=${WS}&profileSlug=note&includePodWide=false`;
    const listed = await listedIds(`/entities?${path}&limit=100`);
    const counts = await ok<Counts>(
      await get(
        `/entities/counts?workspaceId=${WS}&profileSlugs=note&includePodWide=false`
      )
    );
    expect(listed).toEqual([N1, N2].sort());
    expect(counts.byProfile).toEqual([{ profileSlug: "note", count: 2 }]);
  });

  it("a person never counts another person's things (5 notes exist, 3 are theirs)", async () => {
    const [{ n }] = (
      await q<{ n: number }>(
        `select count(*)::int as n from entities where type = 'note'`
      )
    ).rows as [{ n: number }];
    expect(n).toBe(5);
    expect(
      (await ok<Counts>(await get("/entities/counts?profileSlugs=note")))
        .byProfile[0]
    ).toEqual({ profileSlug: "note", count: 3 });
  });

  it("naming a space the person cannot read is refused, never a calm 0", async () => {
    expect((await get(`/entities/counts?workspaceId=${WS_OTHER}`)).status).toBe(
      403
    );
  });

  it("a project-limited key counts only its grant, as its list does", async () => {
    const listed = await listedIds("/entities?limit=100", "project");
    expect(listed).toEqual([N1]);
    expect(
      await ok<Counts>(
        await get("/entities/counts?profileSlugs=note", "project")
      )
    ).toEqual({ total: 1, byProfile: [{ profileSlug: "note", count: 1 }] });
  });

  it("an unknown kind is a 404, too many kinds a 400", async () => {
    expect((await get("/entities/counts?profileSlugs=nope")).status).toBe(404);
    const many = Array.from({ length: 21 }, (_, i) => `k${i}`).join(",");
    expect((await get(`/entities/counts?profileSlugs=${many}`)).status).toBe(
      400
    );
  });
});

type LeanList = {
  projection: "lean";
  entities: Array<Record<string, unknown>>;
  note: string;
};

describe("GET /entities?projection=lean — the slim rows /users/{id}/entities already had", () => {
  it("the same rows, lean: no systemData, a long body cut, under a per-row budget", async () => {
    const fullRes = await get(`/entities?workspaceId=${WS}&profileSlug=note`);
    const fullBytes = (await fullRes.clone().text()).length;
    const full = await ok<Array<{ id: string }>>(fullRes);
    const leanRes = await get(
      `/entities?workspaceId=${WS}&profileSlug=note&projection=lean`
    );
    const leanBytes = (await leanRes.clone().text()).length;
    const lean = await ok<LeanList>(leanRes);
    expect(lean.projection).toBe("lean");
    expect(lean.entities.map((r) => r.id).sort()).toEqual(
      full.map((r) => r.id).sort()
    );
    const n1 = lean.entities.find((r) => r.id === N1)!;
    expect(n1.systemData).toBeUndefined();
    expect(n1.kind).toBe("note");
    expect(n1.truncated).toEqual({ body: LONG.length });
    // Reply budget: a lean row stays under 1 KB whatever its body.
    for (const row of lean.entities) {
      expect(JSON.stringify(row).length).toBeLessThan(1024);
    }
    expect(leanBytes).toBeLessThan(fullBytes / 4);
  });

  it("fields= returns the named property whole", async () => {
    const lean = await ok<LeanList>(
      await get(
        `/entities?workspaceId=${WS}&profileSlug=note&projection=lean&fields=body`
      )
    );
    const n1 = lean.entities.find((r) => r.id === N1)!;
    expect((n1.properties as Record<string, unknown>).body).toBe(LONG);
  });

  it("the default stays the array of whole rows", async () => {
    const rows = await ok<Array<Record<string, unknown>>>(
      await get(`/entities?workspaceId=${WS}&profileSlug=note`)
    );
    expect(Array.isArray(rows)).toBe(true);
    expect(
      (rows.find((r) => r.id === N1)!.properties as Record<string, unknown>)
        .body
    ).toBe(LONG);
  });

  it("with q or scope=all it is a 400, not a silent full list", async () => {
    expect((await get("/entities?projection=lean&q=t")).status).toBe(400);
    expect((await get("/entities?projection=lean&scope=all")).status).toBe(400);
  });
});

type Relations = {
  relations: Array<{ sourceEntityId: string; targetEntityId: string }>;
};

describe("GET /relations?sourceIds= — the links of many things in one call", () => {
  const pairs = (body: Relations) =>
    body.relations.map((r) => `${r.sourceEntityId}>${r.targetEntityId}`).sort();

  it("only the edges whose source is asked, of the type asked", async () => {
    const body = await ok<Relations>(
      await get(
        `/relations?workspaceId=${WS}&type=derived_from&sourceIds=${N1},${N2}`
      )
    );
    expect(pairs(body)).toEqual([`${N1}>${N2}`, `${N2}>${S1}`].sort());
  });

  it("pod-wide too, and never past the floor (another person's edge stays out)", async () => {
    const body = await ok<Relations>(
      await get(`/relations?type=derived_from&sourceIds=${N3},${O1}`)
    );
    expect(pairs(body)).toEqual([`${N3}>${N2}`]);
  });

  it("control: without sourceIds every edge of the type comes back", async () => {
    const body = await ok<Relations>(
      await get(`/relations?workspaceId=${WS}&type=derived_from`)
    );
    expect(body.relations.length).toBeGreaterThanOrEqual(4);
  });

  it("refuses a malformed or oversized set, and sourceIds with entityId", async () => {
    expect((await get(`/relations?sourceIds=not-an-id`)).status).toBe(400);
    const many = Array.from({ length: 201 }, () => randomUUID()).join(",");
    expect((await get(`/relations?sourceIds=${many}`)).status).toBe(400);
    expect(
      (await get(`/relations?entityId=${N1}&sourceIds=${N2}`)).status
    ).toBe(400);
  });
});

describe("GET /focus-sessions?detail=lean — the work graph's lean node per row", () => {
  it("leaves off slot answers, metadata but runTurns, the verification report and the stage history", async () => {
    const lean = await ok<Array<Record<string, unknown>>>(
      await get(`/focus-sessions?workspaceId=${WS}&detail=lean`)
    );
    const row = lean.find((r) => r.id === SESSION)!;
    expect(row.status).toBe("active");
    expect(row.metadata).toEqual({ runTurns: 3 });
    expect(row.verificationReport).toBeUndefined();
    expect(row.stageHistory).toBeUndefined();
    expect(row.expectedOutputs).toEqual([
      { key: "o1", label: "Post", owner: "human" },
    ]);
    expect(row.criteria).toEqual([{ key: "c1", label: "Done" }]);
    // Reply budget: the row's long bodies are gone.
    expect(JSON.stringify(row).length).toBeLessThan(1500);
  });

  it("the default stays the whole row; an unknown detail is a 400", async () => {
    const full = await ok<Array<Record<string, unknown>>>(
      await get(`/focus-sessions?workspaceId=${WS}`)
    );
    const row = full.find((r) => r.id === SESSION)!;
    expect((row.metadata as Record<string, unknown>).prompt).toBe(LONG);
    expect(
      (await get(`/focus-sessions?workspaceId=${WS}&detail=nope`)).status
    ).toBe(400);
  });
});

type Playbooks = { playbooks: Array<Record<string, unknown>> };

describe("GET /playbooks?detail=lean — the row with its stage outline", () => {
  it("leaves off the bodies and keeps each stage's key, name, status and gate", async () => {
    const lean = await ok<Playbooks>(
      await get(`/playbooks?workspaceId=${WS}&detail=lean`)
    );
    const row = lean.playbooks.find((p) => p.id === PLAYBOOK)!;
    expect(row.name).toBe("Produce");
    expect(row.goalTemplate).toBeUndefined();
    expect(row.metadata).toBeUndefined();
    expect(row.criteria).toBeUndefined();
    expect(row.expectedOutputs).toBeUndefined();
    expect(row.params).toEqual([
      { name: "post", label: "Post", required: true },
    ]);
    expect(row.stages).toEqual([
      {
        key: "draft",
        name: "Draft",
        subjectStatus: "In Draft",
        gate: { kind: "human" },
      },
    ]);
    // Reply budget.
    expect(JSON.stringify(row).length).toBeLessThan(2000);
  });

  it("the default stays the whole row", async () => {
    const full = await ok<Playbooks>(await get(`/playbooks?workspaceId=${WS}`));
    const row = full.playbooks.find((p) => p.id === PLAYBOOK)!;
    expect(row.goalTemplate).toBe(LONG);
  });
});
