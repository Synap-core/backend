/**
 * What a pod admin's pages get of a space and of a peer, through the REAL
 * routers on PGlite: a fixed list, and nothing else that is stored. Stubbed:
 * the read-only guard, the audit log.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { syncManagementRouter } from "./sync-management.js";
import { workspacesRouter } from "./workspaces.js";

// ADMIN runs the pod and has no seat in CLOSED, which is COLLEAGUE's.
const [ADMIN, COLLEAGUE, POD_ADMIN, CLOSED] = Array.from({ length: 4 }, () =>
  randomUUID()
) as [string, string, string, string];

const q = <T = Record<string, unknown>>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);
const as = (userId: string) => ({ authenticated: true, userId }) as never;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [ADMIN, COLLEAGUE])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  for (const [id, owner, slug] of [
    [POD_ADMIN, ADMIN, "pod-admin"],
    [CLOSED, COLLEAGUE, null],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings, system_slug) values ($1,'Space',$2,'{}'::jsonb,$3)`,
      [id, owner, slug]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), id, owner]
    );
  }
}, 120_000);

describe("a pod admin's pages of spaces and peers", () => {
  it("a space answers the settings its pages draw, and no other", async () => {
    const drawn = { identity: { icon: "leaf" }, aiGovernance: { mode: "ask" } };
    await q(`update workspaces set settings = $2::jsonb where id = $1`, [
      CLOSED,
      JSON.stringify({ ...drawn, connectorKey: "kept-here", later: { a: 1 } }),
    ]);
    const spaces = workspacesRouter.createCaller(as(ADMIN));
    const one = await spaces.adminGet({ id: CLOSED });
    const listed = (await spaces.adminListAll()).find((s) => s.id === CLOSED)!;
    for (const space of [one, listed]) {
      expect(space.settings).toEqual(drawn);
      expect(space).toMatchObject({ name: "Space", memberCount: 1 });
      expect(space).not.toHaveProperty("stripeCustomerId");
      expect(JSON.stringify(space)).not.toContain("kept-here");
    }
  });

  it("a peer answers with whom and its state, never its token", async () => {
    const id = randomUUID();
    await q(
      `insert into sync_peers (id, peer_pod_url, direction, enabled, label, auth_token) values ($1,'https://peer.test','push',true,'Copy','kept-here')`,
      [id]
    );
    await q(
      `insert into sync_state (id, sync_peer_id, status, error_count, events_processed) values ($1,$2,'idle',0,3)`,
      [randomUUID(), id]
    );
    const peers = syncManagementRouter.createCaller(as(ADMIN));
    const [state] = await peers.getStatus();
    expect(state).toMatchObject({
      id,
      label: "Copy",
      enabled: true,
      syncState: { status: "idle", eventsProcessed: 3 },
    });
    for (const answer of [state, (await peers.listPeers())[0]]) {
      expect(answer).not.toHaveProperty("authToken");
      expect(JSON.stringify(answer)).not.toContain("kept-here");
    }
  });
});
