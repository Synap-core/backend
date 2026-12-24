/**
 * An approved `surface/create` says what it made (ticket 887ed5). The agent's
 * call goes through the REAL door (`surfaces.create`, governance stubbed to
 * propose), the payload it filed is stored on a proposal row, the REAL
 * `surface/create` executor approves it, and the REAL landed stamp writes
 * `data.landed`: a document body lands as the document made under the
 * surface id; a placed cell is no object a host opens and lands nothing.
 *
 * Not seen: a view, bento or whiteboard body (made by the views door, not
 * booted here; it maps to `view` through the same table), a markdown body's
 * upload (a reference document is made instead: same row, same kind).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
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
  return { ...actual, db, getDb: async () => db, eventRepository: noop };
});
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async (args: Record<string, unknown>) => {
    h.permCalls.push(args);
    return { proposalId: `proposal-${h.permCalls.length}` };
  }),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { surfacesRouter } from "../../surfaces.js";
import { proposalExecRegistry } from "../execution-registry.js";
import { registerSurfaceExecutors } from "./surface.js";
import { stampLanded } from "../../../services/proposals/stamp-landed.js";
import { proposalLanded } from "@synap-core/types/proposals/landed";

const ALICE = randomUUID();
const AGENT = randomUUID();
const W = randomUUID();
const E = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index on links (from_type, from_id, to_type, to_id, link_type)`
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [W, ALICE]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
    [W, ALICE]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title) values ($1,$2,$3,'deal','Seed round')`,
    [E, ALICE, W]
  );
  registerSurfaceExecutors();
}, 120_000);

/** The agent files a surface for the deal; the person approves it. */
async function fileAndApprove(
  body: "document" | "cell",
  spec: Record<string, unknown>
) {
  h.permCalls.length = 0;
  const res = await surfacesRouter
    .createCaller({
      authenticated: true,
      userId: ALICE,
      workspaceId: null,
      agentUserId: AGENT,
    } as never)
    .create({ anchor: { kind: "entity", id: E }, body, title: "Brief", spec });
  expect(res).toMatchObject({ status: "proposed" });
  const data = h.permCalls[0]!.data as Record<string, unknown>;
  const surfaceId = data.surfaceId as string;
  const proposalId = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, created_by, subject_user_id, agent_user_id, data)
     values ($1, $2, 'surface', $3, 'create', 'pending', $4, $4, $5, $6::jsonb)`,
    [proposalId, W, surfaceId, ALICE, AGENT, JSON.stringify(data)]
  );
  const result = await proposalExecRegistry
    .resolveExact("surface/create")!
    .execute({
      proposal: {
        id: proposalId,
        targetType: "surface",
        targetId: surfaceId,
        proposalType: "create",
        workspaceId: W,
        sessionId: null,
        projectId: null,
        agentUserId: AGENT,
        createdBy: ALICE,
        subjectUserId: ALICE,
        sourceMessageId: null,
        data,
      },
      payload: null,
      userId: ALICE,
      input: { proposalId },
      ctx: {} as never,
      deps: {
        reportProposalOutcome: () => undefined,
        emitProposalReviewed: () => undefined,
      },
    } as never);
  await stampLanded(proposalId, result);
  const { rows } = await q<{
    status: string;
    proposal_type: string;
    target_type: string;
    target_id: string;
    data: Record<string, unknown>;
  }>(
    `select status, proposal_type, target_type, target_id, data from proposals where id = $1`,
    [proposalId]
  );
  const r = rows[0]!;
  return {
    surfaceId,
    stamp: r.data.landed,
    landed: proposalLanded({
      status: r.status,
      proposalType: r.proposal_type,
      targetType: r.target_type,
      targetId: r.target_id,
      data: r.data,
    }),
  };
}

describe("an approved surface/create names what it made", () => {
  it("a document body lands as the document made under the surface id", async () => {
    const made = await fileAndApprove("document", {
      url: "https://example.com/brief",
    });
    const doc = await q(`select id from documents where id = $1`, [
      made.surfaceId,
    ]);
    expect(doc.rows).toHaveLength(1);
    const landed = [{ kind: "document", id: made.surfaceId, role: "created" }];
    expect({ stamp: made.stamp, landed: made.landed }).toEqual({
      stamp: landed,
      landed,
    });
  });

  it("a placed cell is no object a host opens: nothing lands", async () => {
    const made = await fileAndApprove("cell", { cellKey: "entity-header" });
    const cell = await q(`select id from cell_instances where id = $1`, [
      made.surfaceId,
    ]);
    expect(cell.rows).toHaveLength(1);
    expect({ stamp: made.stamp, landed: made.landed }).toEqual({
      stamp: [],
      landed: [],
    });
  });
});
