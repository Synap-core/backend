/**
 * A message waiting to go out (`messaging.external.send`) is seen by the person
 * whose conversation it is and by nobody else, though it is filed in a space
 * (founder decision eff3f76e, 2026-12-26). Through the REAL procedures and
 * gates on PGlite. Asked as: that person, an admin of the space, a pod admin.
 *
 * Rows hold:
 *   - the person finds, opens and decides their draft, in every list, in the
 *     activity feed, in the graph and on the page of the key it was filed with;
 *   - nobody else does, a pod admin neither;
 *   - an ordinary request of the same person stays the space's to review.
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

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
vi.mock("@synap/storage", () => ({ storage: {} }));
// How much the key was used is for pod admins, a rule with its own suite.
vi.mock("../../services/usage/read-usage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readUsageForCaller: async () => ({ groups: [], rows: [] }),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { db, proposals } from "@synap/database";
import { AccessContext } from "../../access/index.js";
import { listActivity } from "../../services/activity/list-activity.js";
import { readKeyDetail } from "../../services/key-detail.js";
import { hydrationScopeWhere } from "../../services/object-graph/graph-service.js";
import { visibleProposalIds } from "../../utils/proposal-visibility.js";
import { proposalsRouter } from "../proposals.js";

const OWNER = "owner-wm";
const MATE = "mate-wm"; // an admin of the space
const ADMIN = "admin-wm"; // a pod admin
const AGENT = "agent-wm"; // OWNER's agent: it wrote the draft
const WS = randomUUID();
const POD_ADMIN_WS = randomUUID();
const DRAFT = randomUUID();
const REQUEST = randomUUID(); // an ordinary request, filed in the same space
const BODY = "Dear client, between us";
const LINE = "Send a LinkedIn message to Dana";
const KEY = randomUUID(); // the agent's key: it filed both

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const as = (userId: string) =>
  proposalsRouter.createCaller({
    db,
    authenticated: true,
    userId,
  } as never) as unknown as Record<
    string,
    (input: unknown) => Promise<unknown>
  >;
async function listed(userId: string, input: Record<string, unknown> = {}) {
  const r = (await as(userId).list!({
    status: "pending",
    limit: 50,
    ...input,
  })) as { items: Array<{ id: string }> };
  return r.items.map((i) => i.id).sort();
}
const both = [DRAFT, REQUEST].sort();

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());

  for (const u of [OWNER, MATE, ADMIN]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [u, `${u}@x`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), u]
    );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, 'a@x', 'agent', $2)`,
    [AGENT, OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values
       ($1, 'CRM', $3, null, '{}'::jsonb), ($2, 'Pod admin', $3, 'pod-admin', '{}'::jsonb)`,
    [WS, POD_ADMIN_WS, OWNER]
  );
  for (const [ws, user, role] of [
    [WS, OWNER, "owner"],
    [WS, MATE, "admin"],
    [POD_ADMIN_WS, ADMIN, "admin"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), ws, user, role]
    );
  await q(`insert into api_keys (id, key_name) values ($1, 'agent')`, [KEY]);
  for (const [id, targetType, proposalType, data] of [
    [
      DRAFT,
      "messaging",
      "messaging.external.send",
      { sourceId: OWNER, channelId: randomUUID(), body: BODY, summary: LINE },
    ],
    [REQUEST, "entity", "create", { sourceId: OWNER, data: { title: "Acme" } }],
  ] as const)
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data,
         agent_user_id, created_by, subject_user_id, api_key_id, created_at, updated_at)
       values ($1, $2, $3, $4, $5, 'pending', $6::jsonb, $7, $8, $8, $9, now(), now())`,
      [
        id,
        WS,
        targetType,
        randomUUID(),
        proposalType,
        JSON.stringify(data),
        AGENT,
        OWNER,
        KEY,
      ]
    );
}, 120_000);

describe("the lists", () => {
  it("the person sees their waiting message; an admin of the space does not", async () => {
    for (const lens of [{}, { workspaceId: WS }]) {
      expect(await listed(OWNER, lens)).toEqual(both);
      expect(await listed(MATE, lens)).toEqual([REQUEST]);
    }
  });

  it("nor in the activity feed", async () => {
    const seen = async (userId: string) =>
      (
        await listActivity({
          access: AccessContext.operator({ userId }),
          workspaceLens: undefined,
          roster: true,
          actor: { kind: "all" },
          source: "proposal",
          limit: 50,
        })
      ).items
        .map((i) => i.proposalId)
        .sort();
    expect(await seen(OWNER)).toEqual(both);
    expect(await seen(MATE)).toEqual([REQUEST]);
  });
});

describe("its line", () => {
  it("the graph names it to its person only", async () => {
    const named = async (who: string) =>
      (
        await db
          .select({ id: proposals.id })
          .from(proposals)
          .where(hydrationScopeWhere("proposal", proposals, who))
      )
        .map((r) => r.id)
        .sort();
    expect(await named(OWNER)).toEqual(both);
    expect(await named(MATE)).toEqual([REQUEST]);
  });

  it("and so does the page of the key that filed it, to a pod admin too", async () => {
    const shown = async (who: string) =>
      JSON.stringify((await readKeyDetail(KEY, who))!.proposals);
    expect(await shown(OWNER)).toContain(LINE);
    for (const who of [MATE, ADMIN]) {
      expect(await shown(who)).toContain(REQUEST);
      expect(await shown(who)).not.toContain(LINE);
    }
  });
});

describe("by its id", () => {
  it.each([MATE, ADMIN])("%s is told it is not there", async (who) => {
    for (const door of ["get", "source", "approve", "reject", "withdraw"])
      await expect(
        as(who)[door]!({ proposalId: DRAFT }),
        door
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect([...(await visibleProposalIds([DRAFT, REQUEST], who))]).toEqual([
      REQUEST,
    ]);
    const { rows } = await q(`select status from proposals where id = $1`, [
      DRAFT,
    ]);
    expect(rows).toEqual([{ status: "pending" }]);
  });

  it("the person opens it", async () => {
    await expect(as(OWNER).get!({ proposalId: DRAFT })).resolves.toBeTruthy();
    expect(
      [...(await visibleProposalIds([DRAFT, REQUEST], OWNER))].sort()
    ).toEqual(both);
  });
});
