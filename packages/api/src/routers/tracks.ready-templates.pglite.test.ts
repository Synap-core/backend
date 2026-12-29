/**
 * `tracks.readyTemplates` — the goal templates a PERSON may start in a
 * project — through the REAL procedure and the REAL `readStartables` on
 * PGlite (every @synap/database table). It is the same read the agent doors
 * name (`start_track`'s `readyTemplates`), not a second derivation:
 *
 *   - the templates are exactly `readStartables(...).goals`, in some order;
 *   - a row carries what the start form reads: what its checks count, its
 *     params with their defaults, whether it opens a sub-project;
 *   - the ones whose words fit the project's name come first;
 *   - a project the caller cannot see is NOT_FOUND, never "no templates";
 *   - a key that does not read playbooks is refused, never read as "none".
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

import { runWithGrant, type KeyGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { readStartables } from "../services/playbooks/startable.js";
import { tracksRouter } from "./tracks.js";

const ME = "user-me";
const OTHER = "user-other";
const WS = randomUUID();
const WS_OTHER = randomUUID();
const PROJECT = randomUUID();
const THEIR_PROJECT = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function template(
  name: string,
  p: {
    description?: string;
    stages?: unknown[];
    criteria?: unknown[];
    params?: unknown[];
    metadata?: unknown;
  } = {}
) {
  await q(
    `insert into playbooks (id, created_by, workspace_id, name, description, scope, status, stages, criteria, params, metadata, goal_template, version, created_at, updated_at)
     values ($1, $2, $3, $4, $5, 'project', 'active', $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10, 1, now(), now())`,
    [
      randomUUID(),
      ME,
      WS,
      name,
      p.description ?? null,
      JSON.stringify(p.stages ?? []),
      JSON.stringify(p.criteria ?? []),
      JSON.stringify(p.params ?? []),
      JSON.stringify(p.metadata ?? {}),
      `${name}.`,
    ]
  );
}

const as = (userId: string) =>
  tracksRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    session: { identity: { id: userId } },
  } as never);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [ws, owner] of [
    [WS, ME],
    [WS_OTHER, OTHER],
  ] as const) {
    await q(`insert into workspaces (id, owner_id, name) values ($1, $2, $3)`, [
      ws,
      owner,
      `space of ${owner}`,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), ws, owner]
    );
  }
  await q(
    `insert into projects (id, workspace_id, user_id, name) values ($1,$2,$3,'Newsletter growth'), ($4,$5,$6,'Theirs')`,
    [PROJECT, WS, ME, THEIR_PROJECT, WS_OTHER, OTHER]
  );
  await template("Get paid on time");
  await template("Grow the newsletter", {
    description: "Reach a number of subscribers in a window. Uses your list.",
    criteria: [
      {
        key: "subs",
        statement: "{n} new subscribers in {days} days",
        check: { capability: "manual" },
      },
    ],
    params: [
      { name: "n", label: "Subscribers", type: "number", required: true },
      { name: "days", type: "number", defaultValue: 30 },
    ],
    metadata: { goal: { subProject: { name: "Newsletter {n}" } } },
  });
  await template("Old staged method", { stages: [{ key: "a", name: "A" }] });
});

describe("tracks.readyTemplates", () => {
  it("is the templates readStartables names, and no other", async () => {
    const door = await as(ME).readyTemplates({ projectId: PROJECT });
    const read = await readStartables({ userId: ME });
    expect(door.templates.map((t) => t.id).sort()).toEqual(
      read!.goals.map((g) => g.id).sort()
    );
    expect(door.templates.map((t) => t.name)).not.toContain(
      "Old staged method"
    );
  });

  it("carries what the form reads: checks, params with defaults, a home", async () => {
    const { templates } = await as(ME).readyTemplates({ projectId: PROJECT });
    const grow = templates.find((t) => t.name === "Grow the newsletter")!;
    expect(grow.for).toBe("Reach a number of subscribers in a window");
    expect(grow.counts).toEqual(["{n} new subscribers in {days} days"]);
    expect(grow.params).toEqual([
      { name: "n", label: "Subscribers", type: "number", required: true },
      { name: "days", type: "number", default: 30 },
    ]);
    expect(grow.opensHome).toBe(true);
    const paid = templates.find((t) => t.name === "Get paid on time")!;
    expect(paid.opensHome).toBe(false);
    expect(paid.counts).toEqual([]);
  });

  it("puts the templates whose words fit the project first", async () => {
    const { templates } = await as(ME).readyTemplates({ projectId: PROJECT });
    expect(templates[0]!.name).toBe("Grow the newsletter");
  });

  it("a project the caller cannot see is not found, never an empty list", async () => {
    await expect(
      as(ME).readyTemplates({ projectId: THEIR_PROJECT })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a key that does not read playbooks is refused, not told none", async () => {
    const key = {
      scopes: [
        { permissions: ["entity.read"], workspaceIds: null, projectIds: null },
      ],
    } as unknown as KeyGrant;
    await expect(
      runWithGrant(key, () => as(ME).readyTemplates({ projectId: PROJECT }))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
