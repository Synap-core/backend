/**
 * Which playbooks work on these records now, on PGlite. REAL: the playbooks
 * floor, the records and their roles, the state rule. STUBBED: the lifecycle
 * read (`getEffectiveLifecycles`), which has its own tests.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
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
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  apiKeys,
  entities,
  entityFacets,
  playbooks,
  podMembers,
  ProfileResolutionService,
  profiles,
  projectMembers,
  projects,
  relations,
  spaceAccess,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database";
import { playbookFitsState, workOnThings } from "./work-on-things.js";

const ME = "user-me";
const OTHER = "user-other";
const WS = { mine: randomUUID(), theirs: randomUUID() };
const PROFILE = { company: randomUUID(), lead: randomUUID() };
const REC = {
  fresh: randomUUID(),
  contacted: randomUUID(),
  won: randomUUID(),
  plain: randomUUID(),
  touch: randomUUID(),
  loose: randomUUID(),
};
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const LEAD_STATES = {
  propertySlug: "leadStage",
  options: [
    { key: "new", category: "planned" },
    { key: "researching", category: "started" },
    { key: "outreach", category: "started" },
    { key: "converted", category: "done" },
  ],
};

async function playbook(
  name: string,
  subject: unknown,
  stages: unknown[] = [],
  ws = WS.mine,
  params: unknown[] = []
) {
  await q(
    `insert into playbooks (id, created_by, workspace_id, name, status, stages, subject_profile, metadata, params, version, created_at, updated_at)
     values ($1, $2, $3, $4, 'active', $5::jsonb, $6::jsonb, '{}'::jsonb, $7::jsonb, 1, now(), now())`,
    [
      randomUUID(),
      ws === WS.mine ? ME : OTHER,
      ws,
      name,
      JSON.stringify(stages),
      JSON.stringify(subject),
      JSON.stringify(params),
    ]
  );
}

beforeAll(async () => {
  for (const t of [
    playbooks,
    workspaces,
    workspaceMembers,
    projects,
    projectMembers,
    podMembers,
    apiKeys,
    spaceAccess,
    users,
    entities,
    entityFacets,
    profiles,
    relations,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  for (const [id, owner] of [
    [WS.mine, ME],
    [WS.theirs, OTHER],
  ]) {
    await q(
      `insert into workspaces (id, owner_id, name) values ($1, $2, 'w')`,
      [id, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), id, owner]
    );
  }
  await q(
    `insert into profiles (id, slug, profile_kind) values ($1, 'company', 'kind'), ($2, 'lead', 'role')`,
    [PROFILE.company, PROFILE.lead]
  );
  for (const [id, stage] of [
    [REC.fresh, "new"],
    [REC.contacted, "outreach"],
    [REC.won, "converted"],
    [REC.plain, null],
  ]) {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'company', 'c', '{}'::jsonb)`,
      [id, ME, WS.mine]
    );
    if (stage)
      await q(
        `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties) values ($1, $2, $3, $4, $5, $6::jsonb)`,
        [
          randomUUID(),
          id,
          PROFILE.lead,
          ME,
          WS.mine,
          JSON.stringify({ leadStage: stage }),
        ]
      );
  }
  // Two messages: one sent to the lead in outreach, one to nobody.
  for (const id of [REC.touch, REC.loose])
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'message', 'm', '{}'::jsonb)`,
      [id, ME, WS.mine]
    );
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, created_at) values ($1, $2, $3, $4, $5, 'sent_to', now())`,
    [randomUUID(), ME, WS.mine, REC.touch, REC.contacted]
  );
  // Runs by itself on every message: never offered.
  await playbook("Read the reply", {
    profileSlug: "message",
    activators: [{ on: "created", mode: "run" }],
  });
  const lead = { profileSlug: "lead" };
  await playbook("Qualify a lead", lead, [
    { key: "a", name: "Research", subjectStatus: "researching" },
  ]);
  await playbook("Enrich a lead", lead, [], WS.mine, [
    { name: "lead", type: "entity", required: true },
    { name: "depth", type: "text", label: "How deep?", required: true },
  ]);
  await playbook("Follow up", {
    ...lead,
    activators: [
      {
        on: "schedule",
        cron: "0 7 * * 1",
        mode: "propose",
        status: "outreach",
      },
      { on: "manual", mode: "propose" },
    ],
  });
  await playbook("Someone else's", lead, [], WS.theirs);
  vi.spyOn(
    ProfileResolutionService.prototype,
    "getEffectiveLifecycles"
  ).mockResolvedValue(new Map([[PROFILE.lead, LEAD_STATES as never]]));
});

const work = async (ids: string[], extra = {}) => {
  const found = await workOnThings({ userId: ME, ids, ...extra });
  if (found && "status" in found) throw new Error("not read");
  return found;
};

describe("workOnThings", () => {
  it("a new lead: the playbook that carries it on, then the one with no state; not the follow-up, not another person's", async () => {
    const found = await work([REC.fresh]);
    expect(found?.playbooks.map((p) => p.name)).toEqual([
      "Qualify a lead",
      "Enrich a lead",
    ]);
    expect(found?.playbooks[0]).toMatchObject({
      worksOn: "lead",
      status: "new",
      subjects: [REC.fresh],
      start: {
        tool: "synap_start_session",
        args: { subjectEntityId: REC.fresh },
      },
    });
    // The record answers the entity question; the other one is named.
    expect(found?.playbooks[1]!.needs).toEqual({ depth: "How deep?" });
  });

  it("a set: each playbook names only the records it fits, its own moment first", async () => {
    const found = await work([REC.fresh, REC.contacted, REC.won]);
    expect(found?.playbooks[0]).toMatchObject({
      name: "Follow up",
      status: "outreach",
      subjects: [REC.contacted],
    });
    const named = found!.playbooks.flatMap((p) => p.subjects);
    expect(named).not.toContain(REC.won);
  });

  it("nothing for a finished lead, or a company that is no lead", async () => {
    expect(await work([REC.won])).toBeUndefined();
    expect(await work([REC.plain])).toBeUndefined();
  });

  it("a record with nothing to start: the playbook of the record one relation away, with ITS id", async () => {
    const found = await work([REC.touch, REC.loose]);
    expect(found?.playbooks[0]).toMatchObject({
      name: "Follow up",
      subjects: [REC.contacted],
      start: { args: { subjectEntityId: REC.contacted } },
    });
    expect(found?.linked).toBeTruthy();
    expect(found?.playbooks.map((p) => p.name)).not.toContain("Read the reply");
    // No relation, no step. And a record with its own playbook takes none.
    expect(await work([REC.loose])).toBeUndefined();
    expect((await work([REC.contacted]))?.linked).toBeUndefined();
  });

  it("another person's relation or record is never stepped to", async () => {
    await q(`update relations set user_id = $1, workspace_id = $2`, [
      OTHER,
      WS.theirs,
    ]);
    try {
      expect(await work([REC.touch])).toBeUndefined();
    } finally {
      await q(`update relations set user_id = $1, workspace_id = $2`, [
        ME,
        WS.mine,
      ]);
    }
  });

  it("the reply after a write says so", async () => {
    const read = await work([REC.fresh]);
    const written = await work([REC.fresh], { written: true });
    expect(written?.playbooks).toEqual(read?.playbooks);
    expect(written?.note).not.toBe(read?.note);
  });
});

describe("a failed read", () => {
  it("says so, and is never 'none fits'", async () => {
    await h.client!.exec(`alter table entity_facets rename to gone`);
    try {
      expect(
        await workOnThings({ userId: ME, ids: [REC.fresh] })
      ).toMatchObject({ status: "unavailable" });
    } finally {
      await h.client!.exec(`alter table gone rename to entity_facets`);
    }
  });
});

describe("playbookFitsState", () => {
  const staged = {
    subjectProfile: { profileSlug: "lead" },
    stages: [{ key: "a", name: "A", subjectStatus: "researching" }],
  } as never;
  const at = (status: string | null) =>
    playbookFitsState(staged, status, LEAD_STATES);
  it("before or in its stages fits; past them or finished does not", () => {
    expect([null, "new", "researching"].map(at)).toEqual([2, 2, 2]);
    expect(["outreach", "converted"].map(at)).toEqual([0, 0]);
  });

  it("a finished status fits only the playbook that names it", () => {
    const names = {
      subjectProfile: {
        profileSlug: "lead",
        activators: [
          { on: "enters_status", mode: "propose", status: "converted" },
        ],
      },
      stages: [],
    } as never;
    expect(playbookFitsState(names, "converted", LEAD_STATES)).toBe(3);
    expect(playbookFitsState(names, "new", LEAD_STATES)).toBe(0);
  });
});
