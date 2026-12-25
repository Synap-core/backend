/**
 * What a person can start, on PGlite: real `readStartables`, `scopedDb` with
 * the playbooks VisibilityRule and the key-grant check.
 *
 *   - goal templates and playbooks the caller may use, never another
 *     person's, an archived one, one made for a single record, or a staged
 *     project method;
 *   - nothing for a key that does not read playbooks;
 *   - a line is the first sentence, cut at a word.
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
  playbooks,
  podMembers,
  projectMembers,
  projects,
  runWithGrant,
  spaceAccess,
  users,
  workspaceMembers,
  workspaces,
  type KeyGrant,
} from "@synap/database";
import {
  matchStartables,
  readStartables,
  startableLine,
  startableRow,
} from "./startable.js";

const ME = "user-me";
const OTHER = "user-other";
const WS = { mine: randomUUID(), theirs: randomUUID() };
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

async function playbook(
  name: string,
  p: {
    ws?: string;
    owner?: string;
    scope?: string | null;
    status?: string;
    stages?: unknown[];
    subject?: unknown;
    description?: string;
  } = {}
) {
  await q(
    `insert into playbooks (id, created_by, workspace_id, name, description, scope, status, stages, subject_profile, metadata, version, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, '{}'::jsonb, 1, now(), now())`,
    [
      randomUUID(),
      p.owner ?? ME,
      p.ws ?? WS.mine,
      name,
      p.description ?? null,
      p.scope ?? null,
      p.status ?? "active",
      JSON.stringify(p.stages ?? []),
      p.subject ? JSON.stringify(p.subject) : null,
    ]
  );
}

const names = (rows: Array<{ name: string }>) => rows.map((r) => r.name);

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
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  for (const [id, owner] of [
    [WS.mine, ME],
    [WS.theirs, OTHER],
  ]) {
    await q(`insert into workspaces (id, owner_id, name) values ($1, $2, $3)`, [
      id,
      owner,
      `space of ${owner}`,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), id, owner]
    );
  }
  await playbook("Sign the first clients", {
    scope: "project",
    description:
      "Win your first clients for one offer, and learn why they bought. Use it inside a project you already have.",
  });
  await playbook("Get paid on time", { scope: "project" });
  await playbook("Old method", {
    scope: "project",
    stages: [{ key: "a", name: "A" }],
  });
  await playbook("Retired goal", { scope: "project", status: "archived" });
  await playbook("Their goal", {
    scope: "project",
    ws: WS.theirs,
    owner: OTHER,
  });
  await playbook("Qualify a lead", {
    stages: [{ key: "a", name: "Research" }],
    subject: { profileSlug: "lead" },
  });
  await playbook("Care for one record", {
    subject: { profileSlug: "lead", entityId: randomUUID() },
  });
  await playbook("Their playbook", { ws: WS.theirs, owner: OTHER });
});

describe("readStartables", () => {
  it("offers the goal templates and playbooks the caller may use, and no other", async () => {
    const found = await readStartables({ userId: ME });
    expect(names(found!.goals)).toEqual([
      "Get paid on time",
      "Sign the first clients",
    ]);
    expect(names(found!.work)).toEqual(["Qualify a lead"]);
  });

  it("the other person sees theirs: the rows exist, the floor hides them", async () => {
    const found = await readStartables({ userId: OTHER });
    expect(names(found!.goals)).toEqual(["Their goal"]);
    expect(names(found!.work)).toEqual(["Their playbook"]);
  });

  it("a key that does not read playbooks is offered nothing; one that does is", async () => {
    const key = (...permissions: string[]): KeyGrant =>
      ({
        scopes: [{ permissions, workspaceIds: null, projectIds: null }],
      }) as unknown as KeyGrant;
    expect(
      await runWithGrant(key("entity.read"), () =>
        readStartables({ userId: ME })
      )
    ).toBeNull();
    const reads = await runWithGrant(key("entity.read", "playbook.read"), () =>
      readStartables({ userId: ME })
    );
    expect(names(reads!.goals)).toContain("Sign the first clients");
  });
});

describe("matchStartables", () => {
  it("words that name a template find it; words that name none find nothing", async () => {
    const { goals } = (await readStartables({ userId: ME }))!;
    expect(
      names(matchStartables(goals, "I need my first three clients"))[0]
    ).toBe("Sign the first clients");
    expect(matchStartables(goals, "Ajoute ce vert à nos couleurs")).toEqual([]);
  });
});

describe("startableLine", () => {
  it("is the first sentence, whole when it fits", async () => {
    const { goals } = (await readStartables({ userId: ME }))!;
    const row = startableRow(goals[1]!);
    expect(row.for).toBe(
      "Win your first clients for one offer, and learn why they bought"
    );
    expect(startableRow(goals[0]!)).not.toHaveProperty("for");
  });

  it("a long one is cut at a word, within the cap", () => {
    const line = startableLine(`${"word ".repeat(60)}end.`, 60)!;
    expect(line.length).toBeLessThanOrEqual(60);
    expect(line).toMatch(/word…$/);
  });
});
