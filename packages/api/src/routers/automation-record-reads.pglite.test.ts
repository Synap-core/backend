/**
 * WHAT AN AUTOMATION RUN READS IN A SPACE: a record everybody in that space
 * may read (`runReadWhere`, the record twin of decision eff3f76e). Its steps'
 * output, its history and what it writes are read there, by its owner and by
 * whoever started it. A record kept for one person, in no space, stays theirs.
 *
 * Real: the jobs steps (`query`, `entity_read`, `related_entities`) and the
 * entity read floor as the API process registers it, compiled and run as SQL
 * on PGlite. Two pod members, Ana and Ben; Ana owns the automation.
 *
 *   - in Team (both): Team's record and Ana's no-space record that wears a
 *     Team role, never Ana's private one, nor a link to it;
 *   - in Solo (Ana alone): her private record too, nothing to narrow;
 *   - in no space: as its owner, unchanged;
 *   - `readScope: "pod"`: what everyone on the pod reads, in any space,
 *     still never Ana's private record.
 *
 * Lives in @synap/api because @synap/jobs cannot register the floor.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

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
  return { ...actual, db, getDb: async () => db };
});

import { executeQueryStep } from "@synap/jobs/workers/steps/query.js";
import {
  executeEntityReadStep,
  executeRelatedEntitiesStep,
} from "@synap/jobs/workers/steps/entity-lookup.js";
// Registers the entity read floor the steps ask, as the API process does.
import "../utils/object-room-floors.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const ANA = randomUUID(); // owns the automation
const BEN = randomUUID();
const TEAM = randomUUID(); // Ana and Ben
const SOLO = randomUUID(); // Ana alone
const BENS = randomUUID(); // Ben's, Ana a member too
const KIND = randomUUID();
const ROLE = randomUUID();

const TEAM_DEAL = randomUUID(); // kept in Team
const ANA_PRIVATE = randomUUID(); // Ana's, in no space
const ANA_SHARED = randomUUID(); // Ana's, in no space, wears a Team role
const BENS_DEAL = randomUUID(); // kept in Ben's space

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const ctx = () =>
  ({
    trigger: { payload: {}, subject: null },
    steps: {},
    automation: { id: "auto-1", state: {} },
  }) as never;
const ids = (out: unknown) =>
  ((out as { entities: Array<{ id: string }> }).entities ?? [])
    .map((e) => e.id)
    .sort();
const listed = (space: string | null, readScope?: "space" | "pod") =>
  executeQueryStep(
    { profileSlug: "person", limit: 50 },
    ctx(),
    space,
    ANA,
    null,
    readScope
  ).then(ids);
const read = (entityId: string, space: string | null) =>
  executeEntityReadStep({ entityId }, ctx(), space, ANA);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, role] of [
    [ANA, "owner"],
    [BEN, "member"],
  ] as const) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,$3)`,
      [randomUUID(), id, role]
    );
  }
  for (const [id, owner, members] of [
    [TEAM, ANA, [ANA, BEN]],
    [SOLO, ANA, [ANA]],
    [BENS, BEN, [BEN, ANA]],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'w',$2,'{}'::jsonb)`,
      [id, owner]
    );
    for (const user of members) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
        [randomUUID(), id, user]
      );
    }
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id) values
       ($1,'person','Person','kind','system','pod',true,'{}'::jsonb,null),
       ($2,'lead','Lead','role','workspace','workspace',true,'{}'::jsonb,null)`,
    [KIND, ROLE]
  );
  for (const [id, user, space] of [
    [TEAM_DEAL, ANA, TEAM],
    [ANA_PRIVATE, ANA, null],
    [ANA_SHARED, ANA, null],
    [BENS_DEAL, BEN, BENS],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,'person','e','{}'::jsonb,'{}'::jsonb)`,
      [id, user, space, KIND]
    );
  }
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties)
     values ($1,$2,$3,$4,$5,'{}'::jsonb)`,
    [randomUUID(), ANA_SHARED, ROLE, ANA, TEAM]
  );
  for (const other of [ANA_PRIVATE, ANA_SHARED]) {
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
       values ($1,$2,$3,$4,$5,'related_to')`,
      [randomUUID(), ANA, TEAM, TEAM_DEAL, other]
    );
  }
});

describe("a run in a space reads what everybody there reads", () => {
  it("lists the space's records and the shared ones, never its owner's private one", async () => {
    expect(await listed(TEAM)).toEqual([ANA_SHARED, TEAM_DEAL].sort());
  });

  it("reads one record only when everybody there may", async () => {
    await expect(read(ANA_SHARED, TEAM)).resolves.toBeDefined();
    await expect(read(ANA_PRIVATE, TEAM)).rejects.toThrow(/not visible/);
  });

  it("follows a link only to a record everybody there reads", async () => {
    const out = (await executeRelatedEntitiesStep(
      { entityId: TEAM_DEAL },
      ctx(),
      TEAM,
      ANA
    )) as {
      entities: Array<{ id: string }>;
      relations: Array<{ targetEntityId: string }>;
    };
    expect(out.entities.map((e) => e.id)).toEqual([ANA_SHARED]);
    expect(out.relations.map((r) => r.targetEntityId)).toEqual([ANA_SHARED]);
  });

  it("CONTROL: alone in a space, or in no space, its owner reads their own", async () => {
    expect(await listed(SOLO)).toContain(ANA_PRIVATE);
    expect(await listed(null)).toContain(ANA_PRIVATE);
    await expect(read(ANA_PRIVATE, SOLO)).resolves.toBeDefined();
    await expect(read(ANA_PRIVATE, null)).resolves.toBeDefined();
  });
});

describe("readScope pod: what everyone on the pod reads", () => {
  it("reaches other spaces everyone reads, never a private record", async () => {
    expect(await listed(TEAM, "pod")).toEqual(
      [ANA_SHARED, BENS_DEAL, TEAM_DEAL].sort()
    );
  });
});
