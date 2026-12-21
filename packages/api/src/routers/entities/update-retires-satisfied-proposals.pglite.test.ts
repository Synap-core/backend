/**
 * A WRITE through the real `entities.update` door retires the agent's pending
 * updates that write made moot (`retireProposalsSatisfiedBy`, fact
 * `entity_updated`, called from mutate.ts after the commit). Driven end to end
 * on a real Postgres (PGlite), with the proposal in the shape
 * `entities.update` itself files (`data.data = { id, properties, ... }`).
 *
 * Reachability, not shape: deleting the call in mutate.ts leaves the proposal
 * pending, and this test goes red (negative control).
 */

import { describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  facts: [] as Array<{
    subjectType: string;
    action: string;
    data: Record<string, unknown>;
  }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    registerIdentitySignals: async () => undefined,
    getDb: async () => holder.db,
    // Hookless: the realtime fan-out is not under test.
    eventRepository: { append: async () => undefined },
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, (f) => holder.facts.push(f)),
    emitSideEffects: vi.fn(async () => undefined),
    getBoss: () => ({ send: async () => null }),
    dispatchOwed: async () => 0,
  };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
}));
vi.mock("../proposals/review-authority.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  computeCanReviewApproval: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logEvent: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 1,
    lastPeerGeneration: 0,
    lastPeerContact: null,
  })),
}));
vi.mock("../../utils/property-relation-sync.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  syncRelationToPropertyOnDelete: vi.fn(async () => undefined),
  syncPropertyToRelations: vi.fn(async () => undefined),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  entities,
  relations,
  entityFacets,
  links,
  proposals,
  workspaces,
  workspaceMembers,
  apiKeys,
  projectMembers,
  podMembers,
  users,
  eventOutbox,
  lifecycleTransitionOutbox,
  type db as DatabaseHandle,
} from "@synap/database";

const USER = "user-1";
type Database = typeof DatabaseHandle;

/** CREATE TABLE from the drizzle definition — columns, types and literal defaults. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

async function freshDb() {
  const client = new PGlite();
  for (const table of [
    entities,
    relations,
    entityFacets,
    links,
    proposals,
    workspaces,
    workspaceMembers,
    apiKeys,
    projectMembers,
    podMembers,
    users,
    eventOutbox,
    lifecycleTransitionOutbox,
  ]) {
    await client.exec(ddlFor(table as unknown as PgTable));
  }
  // A KNOWN principal (Sites W2 S2): an id with no `users` row is an unknown
  // principal and reads no pod-level row — `podReaderWhere`.
  await client.exec(
    `insert into users (id, email) values ('${USER}', '${USER}@example.test')`
  );
  const database = drizzle(client, {
    schema: { entities, proposals, workspaces, workspaceMembers },
  }) as unknown as Database;
  holder.db = database;
  return { client, database };
}

async function insertEntity(client: PGlite): Promise<string> {
  const id = randomUUID();
  await client.query(
    `insert into entities (id, user_id, type, title, preview, properties)
     values ($1, $2, 'note', 'Old title', 'Old description', $3::jsonb)`,
    [id, USER, JSON.stringify({ session: "s-0" })]
  );
  return id;
}

async function pendingUpdate(
  client: PGlite,
  entityId: string,
  properties: Record<string, unknown>,
  agent: string | null = "agent-1"
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into proposals (workspace_id, target_type, target_id, proposal_type, data, status, agent_user_id, subject_user_id, created_by)
     values (null, 'entity', $1, 'update', $2::jsonb, 'pending', $3, $4, $4) returning id`,
    [
      entityId,
      JSON.stringify({
        source: "agent",
        targetType: "entity",
        targetId: entityId,
        changeType: "update",
        data: { id: entityId, properties },
      }),
      agent,
      USER,
    ]
  );
  return rows[0]!.id;
}
const statusOf = async (client: PGlite, id: string) =>
  (
    await client.query<{ status: string }>(
      `select status from proposals where id = $1`,
      [id]
    )
  ).rows[0]!.status;

describe("entities.update retires the pending updates its write satisfied", () => {
  it("expires the agent's update the entity now holds, keeps the rest", async () => {
    const { client, database } = await freshDb();
    const id = await insertEntity(client);
    const holds = await pendingUpdate(client, id, { session: "s-1" });
    const differs = await pendingUpdate(client, id, { session: "s-2" });
    const byPerson = await pendingUpdate(client, id, { session: "s-1" }, null);
    const { entitiesRouter } = await import("../entities.js");
    const caller = entitiesRouter.createCaller({
      db: database,
      authenticated: true,
      userId: USER,
      workspaceId: null,
    } as never);
    // Another path writes the value the proposal asked for.
    await caller.update({ id, properties: { session: "s-1" } });
    expect(await statusOf(client, holds)).toBe("expired");
    expect(await statusOf(client, differs)).toBe("pending");
    expect(await statusOf(client, byPerson)).toBe("pending");
  });
});
