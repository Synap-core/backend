/**
 * A TEAM ROLE narrows who approves (`proposal.approve`, PR #3080): under the
 * default policy every space admin approves, except one whose custom role (on
 * the admin base) answers "never". Real: PGlite (every table, then the real
 * 0505 and 0597 migrations), the tRPC proposals router, the review ladder
 * (single and batched facts), the team role read. Stubbed: the executor
 * dispatch after the gate (`applyProposalApproval`).
 *
 *   PLAIN  admin, no team role: approves
 *   NEVER  admin holding a role that says {"proposal.approve":"never"}
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  applied: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  (db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => Promise<unknown>
  ) => fn(db);
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isPodReadOnly: async () => false };
});

vi.mock("../apply-approval.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    applyProposalApproval: async (args: { proposal: { id: string } }) => {
      h.applied.push(args.proposal.id);
      return { success: true };
    },
  };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { proposalsRouter } from "../../proposals.js";

const migration = (file: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../../../database/migrations/${file}`
    ),
    "utf8"
  );

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const PLAIN = randomUUID();
const NEVER = randomUUID();
const WS = randomUUID();
const ROLE = randomUUID();

const caller = (userId: string) =>
  proposalsRouter.createCaller({ authenticated: true, userId } as never);

async function fileProposal(): Promise<string> {
  const id = randomUUID();
  const entityId = randomUUID();
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, data, revision_history, created_at, updated_at)
     values ($1, 'pending', 'create', 'entity', $2, $3, $4::jsonb, '[]'::jsonb, now(), now())`,
    [
      id,
      entityId,
      WS,
      JSON.stringify({
        targetType: "entity",
        targetId: entityId,
        changeType: "create",
        sourceId: randomUUID(),
        source: "agent",
        data: { id: entityId, title: "Acme follow-up" },
      }),
    ]
  );
  return id;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(migration("0505_grant_roles_pod_wide.sql"));
  await h.client!.exec(migration("0597_team_roles.sql"));
  await q(
    `insert into grant_roles (id, name, permissions, for_people, base, acts, came_from)
     values ($1, 'Crew', '{}', true, 'admin', $2::jsonb, 'person')`,
    [ROLE, JSON.stringify({ "proposal.approve": "never" })]
  );
  const seats: Array<[string, string | null]> = [
    [PLAIN, null],
    [NEVER, ROLE],
  ];
  for (const [u, teamRoleId] of seats) {
    await q(`insert into users (id, user_type) values ($1, 'human')`, [u]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1, $2, $3, 'admin', $4)`,
      [randomUUID(), WS, u, teamRoleId]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'W', $2, '{}'::jsonb)`,
    [WS, randomUUID()]
  );
});

beforeEach(() => {
  h.applied = [];
});

describe("a team role narrows who approves", () => {
  it("a plain space admin approves", async () => {
    const id = await fileProposal();
    await caller(PLAIN).approve({ proposalId: id });
    expect(h.applied).toEqual([id]);
  });

  it("an admin whose role says proposal.approve never cannot approve", async () => {
    const id = await fileProposal();
    await expect(
      caller(NEVER).approve({ proposalId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.applied).toEqual([]);
  });

  it("the list says so too (the batched facts read the same answer)", async () => {
    const id = await fileProposal();
    const verdict = async (userId: string) => {
      const listed = (await caller(userId).list({
        workspaceId: WS,
        limit: 50,
        offset: 0,
      } as never)) as {
        items: Array<{ id: string; viewerCanReview: boolean }>;
      };
      return listed.items.find((r) => r.id === id)?.viewerCanReview;
    };
    expect(await verdict(PLAIN)).toBe(true);
    expect(await verdict(NEVER)).toBe(false);
  });
});
