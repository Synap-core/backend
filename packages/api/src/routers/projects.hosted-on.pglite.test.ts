/**
 * `hostedOn` — the link from a project in this pod to the project that lives
 * in another pod, through the REAL `projects.update` procedure on PGlite (real
 * visibility floor, real ProjectRepository write). Only governance, the audit
 * log, the event bus and side effects are stubbed; the governance stub PROPOSES
 * for an agent call and allows a human one, exactly like the gate's two
 * outcomes.
 *
 * What this CANNOT see: production Postgres, the MCP door's argument plumbing
 * (it forwards `hostedOn` to this procedure), and the approval replay itself
 * (the executor passes the proposal's `hostedOn` back through this procedure;
 * the "merged at approval" case below drives that second call by hand).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  permCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const noop = new Proxy(
    {},
    { get: (_t, k) => (k === "then" ? undefined : async () => undefined) }
  );
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: noop,
    EventRepository: class {
      constructor() {
        return noop;
      }
    },
  };
});
vi.mock("../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async (args: Record<string, unknown>) => {
    h.permCalls.push(args);
    return args.agentUserId ? { proposalId: "proposal-1" } : { allowed: true };
  }),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
// PARTIAL: a door owes its fact for real (`event_outbox`); the after-commit
// delivery is not run.
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => {},
  dispatchOwed: async () => 0,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { projectsRouter } from "./projects.js";

const U = randomUUID();
const AGENT = randomUUID();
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
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const caller = (agent = false) =>
  projectsRouter.createCaller({
    authenticated: true,
    userId: U,
    workspaceId: null,
    ...(agent ? { agentUserId: AGENT } : {}),
  } as never);

const LINK = {
  podId: "pod_team-1",
  projectId: randomUUID(),
  name: "Sillage",
  status: "active" as const,
  checkedAt: "2026-12-21T17:00:00.000Z",
};

async function newProject(metadata: Record<string, unknown> = {}) {
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, settings, metadata) values ($1,$2,null,'Sillage','active','{}'::jsonb,$3::jsonb)`,
    [id, U, JSON.stringify(metadata)]
  );
  return id;
}
async function metadataOf(id: string): Promise<Record<string, unknown>> {
  const r = await q<{ metadata: Record<string, unknown> }>(
    `select metadata from projects where id = $1`,
    [id]
  );
  return r.rows[0]!.metadata;
}
async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (err) {
    return (err as { code?: string }).code ?? String(err);
  }
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await h.client!.exec(
    `create unique index on links (from_type, from_id, to_type, to_id, link_type)`
  );
  await q(`insert into users (id, email) values ($1, $2)`, [
    U,
    `${U}@example.test`,
  ]);
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), U]
  );
}, 60_000);

beforeEach(() => {
  h.permCalls.length = 0;
});

describe("projects.update hostedOn", () => {
  it("a human sets the link: it lands in metadata.hostedOn and the neighbours stay", async () => {
    const p = await newProject({ keep: "me" });
    const res = await caller().update({ id: p, hostedOn: LINK });
    expect(res).toMatchObject({ status: "updated" });
    expect(await metadataOf(p)).toEqual({ keep: "me", hostedOn: LINK });
  });

  it("a link to the WHOLE pod needs no project id and lands as given", async () => {
    const p = await newProject({ keep: "me" });
    const podLink = {
      podId: "pod_team-1",
      name: "Sillage",
      checkedAt: "2026-12-21T17:00:00.000Z",
    };
    await caller().update({ id: p, hostedOn: podLink });
    const md = await metadataOf(p);
    expect(md).toEqual({ keep: "me", hostedOn: podLink });
    expect(md.hostedOn).not.toHaveProperty("projectId");
  });

  it("null removes the link and only the link", async () => {
    const p = await newProject({ keep: "me", hostedOn: LINK });
    await caller().update({ id: p, hostedOn: null });
    expect(await metadataOf(p)).toEqual({ keep: "me" });
  });

  it("omitted leaves it untouched", async () => {
    const p = await newProject({ hostedOn: LINK });
    await caller().update({ id: p, name: "Renamed" });
    expect(await metadataOf(p)).toEqual({ hostedOn: LINK });
  });

  it("a link passed with an explicit metadata: the metadata is the base, the link wins", async () => {
    const p = await newProject({ old: 1 });
    await caller().update({
      id: p,
      metadata: { fresh: 2, hostedOn: { stale: true } },
      hostedOn: LINK,
    });
    expect(await metadataOf(p)).toEqual({ fresh: 2, hostedOn: LINK });
  });

  it("an agent's link is PROPOSED, writes nothing, and the proposal carries it as its own key", async () => {
    const p = await newProject({ keep: "me" });
    const res = await caller(true).update({ id: p, hostedOn: LINK });
    expect(res).toMatchObject({ status: "proposed" });
    expect(await metadataOf(p)).toEqual({ keep: "me" });
    const data = h.permCalls[0]?.data as Record<string, unknown>;
    expect(data.hostedOn).toEqual(LINK);
    // Not pre-merged: a metadata edit made before approval must survive it.
    expect(data).not.toHaveProperty("metadata");
  });

  it("the replay merges against the metadata AT APPROVAL, not at proposal time", async () => {
    const p = await newProject({ keep: "me" });
    await caller(true).update({ id: p, hostedOn: LINK });
    const proposed = (h.permCalls[0]?.data as Record<string, unknown>)
      .hostedOn as typeof LINK;
    // Someone edits the project's metadata while the proposal waits.
    await q(`update projects set metadata = $2::jsonb where id = $1`, [
      p,
      JSON.stringify({ keep: "me", later: "edit" }),
    ]);
    // The approval replays through the same procedure, as the executor does.
    await caller().update({ id: p, hostedOn: proposed });
    expect(await metadataOf(p)).toEqual({
      keep: "me",
      later: "edit",
      hostedOn: LINK,
    });
  });

  it("a URL is refused as the pod id, and a link with no project id is refused", async () => {
    const p = await newProject();
    expect(
      await code(
        caller().update({
          id: p,
          hostedOn: { ...LINK, podId: "https://team.example.com" },
        })
      )
    ).toBe("BAD_REQUEST");
    expect(
      await code(
        caller().update({
          id: p,
          hostedOn: { ...LINK, projectId: "not-a-uuid" },
        })
      )
    ).toBe("BAD_REQUEST");
    expect(await metadataOf(p)).toEqual({});
  });
});
