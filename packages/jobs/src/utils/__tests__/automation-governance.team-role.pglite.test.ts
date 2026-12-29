/**
 * An automation runs as its owner, so it writes no more than the owner's TEAM
 * ROLE lets them write (0597, design 0c7c93e2 step 4), by the gate's own check
 * (`teamRoleWriteRefusal`).
 *
 * Real, on PGlite: `decideAutomationWrite`, RBAC (`verifyPermission`), the
 * team role reads and the real 0597 migration. Stubbed: the agent ladder (the
 * owner is a person, so their RBAC decides alone) and side effects.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a Field worker's automation changes an engagement: rules out "a custom
 *    role refuses every automation";
 *  - it creates no deal, changes no invoice, moves no invoice's status, files
 *    no document (the role names documents, to read): refused in the role's words (NEGATIVE CONTROL: drop the
 *    check from `judgeAutomationWrite` and these go red);
 *  - a plain editor's (a system row) creates a deal and a document as before.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});
vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveAgentGovernanceDecision: async () => ({ decision: "not-agent" }),
}));
vi.mock("../realtime-broadcast.js", () => ({
  broadcastNotification: async () => undefined,
}));

import { is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { teamRoleRefusalSentence } from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { decideAutomationWrite } from "../automation-governance.js";

const OWNER = randomUUID();
const FIELD = randomUUID();
const EDITOR = randomUUID();
const SPACE = randomUUID();
const KIND_IDS: Record<string, string> = {};

const MIGRATION_0597 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../database/migrations/0597_team_roles.sql"
  ),
  "utf8"
);

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function seed(kind: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
     values ($1, $2, $3, $4, $5, $6, '{}'::jsonb)`,
    [id, OWNER, SPACE, KIND_IDS[kind], kind, `A ${kind}`]
  );
  return id;
}

async function automationWrites(
  ownerId: string,
  subjectType: string,
  action: string,
  kind?: string
) {
  const data =
    subjectType !== "entity"
      ? { title: "Notes" }
      : action === "create"
        ? { profileSlug: kind, title: `New ${kind}` }
        : { entityId: await seed(kind!), properties: { stage: "done" } };
  return decideAutomationWrite({
    ownerId,
    workspaceId: SPACE,
    subjectType,
    action,
    data,
    ...(subjectType === "entity" && action !== "create"
      ? { subjectProfileSlug: kind }
      : {}),
  });
}

const refused = (key: string) => ({
  verdict: "denied",
  reason: teamRoleRefusalSentence({ role: "Field worker", key }),
});

beforeAll(async () => {
  for (const value of Object.values(schema))
    if (is(value, PgTable)) await h.client!.exec(pgliteTableDdl(value));
  await h.client!.exec(MIGRATION_0597);
  const { rows } = await q<{ id: string }>(
    `insert into grant_roles (name, permissions, for_people, base, came_from)
     values ('Field worker', array['entity.engagement.read','entity.engagement.update','entity.invoice.read','document.read'], true, 'editor', 'person')
     returning id`
  );
  const fieldWorker = rows[0]!.id;
  for (const id of [OWNER, FIELD, EDITOR])
    await q(
      `insert into users (id, email, name, user_type) values ($1, $1 || '@x.test', 'x', 'human')`,
      [id]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Jobs', $2, '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [userId, seat, teamRole] of [
    [OWNER, "owner", null],
    [FIELD, "editor", fieldWorker],
    [EDITOR, "editor", null],
  ] as const)
    await q(
      `insert into workspace_members (workspace_id, user_id, role, team_role_id) values ($1, $2, $3, $4)`,
      [SPACE, userId, seat, teamRole]
    );
  for (const slug of ["engagement", "deal", "invoice"]) {
    const { rows: kind } = await q<{ id: string }>(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
       values (gen_random_uuid(), $1, $1, 'kind', 'system', 'workspace', null, true, '{}'::jsonb) returning id`,
      [slug]
    );
    KIND_IDS[slug] = kind[0]!.id;
  }
}, 120_000);

describe("an automation writes no more than its owner's team role", () => {
  it("a Field worker's automation changes an engagement", async () => {
    expect(
      await automationWrites(FIELD, "entity", "update", "engagement")
    ).not.toMatchObject({ verdict: "denied" });
  });

  it("creates no deal, changes or moves no invoice, files no document", async () => {
    expect(await automationWrites(FIELD, "entity", "create", "deal")).toEqual(
      refused("entity.deal.create")
    );
    expect(
      await automationWrites(FIELD, "entity", "update", "invoice")
    ).toEqual(refused("entity.invoice.update"));
    expect(
      await automationWrites(FIELD, "entity", "transition", "invoice")
    ).toEqual(refused("entity.invoice.update"));
    expect(await automationWrites(FIELD, "document", "create")).toEqual(
      refused("document.create")
    );
  });

  it("a plain editor's automation writes as before", async () => {
    expect(
      await automationWrites(EDITOR, "entity", "create", "deal")
    ).not.toMatchObject({ verdict: "denied" });
    expect(
      await automationWrites(EDITOR, "document", "create")
    ).not.toMatchObject({ verdict: "denied" });
  });
});
