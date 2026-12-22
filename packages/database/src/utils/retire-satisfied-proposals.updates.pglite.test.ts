/**
 * An entity write (`retireProposalsSatisfiedBy`, fact `entity_updated`) EXPIRES
 * the agent's undecided `entity/update` proposals whose every proposed field
 * the entity already holds (live 2026-12-21: 57 "name the session" backlinks
 * sat in review though their PRs already carried the value).
 *
 * Each row rules a wrong rule out:
 *  - same value held, agent, pending or approval_failed ⇒ EXPIRED, stamped
 *    `lifecycle_move`;
 *  - one of two properties differs ⇒ stays (rules out "any key matches");
 *  - a key it cannot judge (a kind change) ⇒ stays;
 *  - an empty patch ⇒ stays (rules out "vacuously satisfied");
 *  - the proposal whose approval made the write ⇒ stays;
 *  - filed by a person ⇒ stays; already rejected ⇒ untouched;
 *  - another entity's proposal ⇒ stays;
 *  - deleteProperties ⇒ satisfied only when the key is gone.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeLifecyclePglite } from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import { retireProposalsSatisfiedBy } from "./retire-satisfied-proposals.js";

let h: Awaited<ReturnType<typeof makeLifecyclePglite>>;
let db: any;

beforeAll(async () => {
  h = await makeLifecyclePglite();
  db = h.db;
}, 120_000);
afterAll(async () => h?.pg.close());

const ENT = "00000000-0000-4000-8000-0000000000e1";
const OTHER = "00000000-0000-4000-8000-0000000000e2";

async function entity(
  id: string,
  title: string,
  properties: Record<string, unknown>
) {
  await h.pg.query(
    `INSERT INTO entities (id, user_id, type, title, properties) VALUES ($1, 'u1', 'change', $2, $3)
     ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, properties = EXCLUDED.properties`,
    [id, title, JSON.stringify(properties)]
  );
}

async function file(
  patch: Record<string, unknown>,
  opts: {
    target?: string;
    agent?: string | null;
    status?: string;
    /** `entities.update` files `id`; the automation path `entityId`. */
    idKey?: "id" | "entityId";
  } = {}
): Promise<string> {
  const target = opts.target ?? ENT;
  const { rows } = await h.pg.query<{ id: string }>(
    `INSERT INTO proposals (workspace_id, target_type, target_id, proposal_type, data, status, agent_user_id, subject_user_id, created_by)
     VALUES ('w1', 'entity', $1, 'update', $2, $3, $4, 'u1', 'u1') RETURNING id`,
    [
      target,
      JSON.stringify({
        source: "automation",
        targetType: "entity",
        targetId: target,
        changeType: "update",
        data: { [opts.idKey ?? "entityId"]: target, ...patch },
      }),
      opts.status ?? "pending",
      opts.agent === undefined ? "agent-1" : opts.agent,
    ]
  );
  return rows[0]!.id;
}
const statusOf = async (id: string) =>
  (
    await h.pg.query<{ status: string; data: any }>(
      `SELECT status, data FROM proposals WHERE id = $1`,
      [id]
    )
  ).rows[0]!;

describe("retireProposalsSatisfiedBy: entity_updated", () => {
  it("expires only the agent's undecided updates the entity already holds", async () => {
    await entity(ENT, "PR 2063", { session: "s-1", size: 3 });
    await entity(OTHER, "PR 2051", { session: "s-0" });
    const same = await file({ properties: { session: "s-1" } });
    const failed = await file(
      { title: "PR 2063", properties: { size: 3 } },
      { status: "approval_failed" }
    );
    const partly = await file({ properties: { session: "s-1", size: 4 } });
    const unjudged = await file({
      properties: { session: "s-1" },
      profileSlug: "task",
    });
    const empty = await file({});
    const landing = await file({ properties: { session: "s-1" } });
    const byPerson = await file(
      { properties: { session: "s-1" } },
      { agent: null }
    );
    const rejected = await file(
      { properties: { session: "s-1" } },
      { status: "rejected" }
    );
    const elsewhere = await file(
      { properties: { session: "s-1" } },
      { target: OTHER }
    );
    // The real `entities.update` shape (mutate.ts files `id`, not `entityId`).
    const viaUpdateDoor = await file(
      { properties: { session: "s-1" } },
      { idKey: "id" }
    );
    const viaUpdateDoorDiffers = await file(
      { properties: { session: "s-2" } },
      { idKey: "id" }
    );
    const del = await file({ deleteProperties: ["gone"] });
    const delHeld = await file({ deleteProperties: ["size"] });

    const expired = await retireProposalsSatisfiedBy(
      { kind: "entity_updated", entityId: ENT, landedByProposalId: landing },
      db
    );

    expect(new Set(expired)).toEqual(
      new Set([same, failed, del, viaUpdateDoor])
    );
    for (const id of [same, failed, del, viaUpdateDoor]) {
      const r = await statusOf(id);
      expect(r.status).toBe("expired");
      expect(r.data.ended).toMatchObject({ reason: "lifecycle_move" });
    }
    for (const id of [
      partly,
      unjudged,
      empty,
      landing,
      byPerson,
      delHeld,
      viaUpdateDoorDiffers,
    ]) {
      expect((await statusOf(id)).status).toBe("pending");
    }
    expect((await statusOf(rejected)).status).toBe("rejected");
    expect((await statusOf(elsewhere)).status).toBe("pending");
  });

  it("leaves a request a person reopened after the reconciler closed it", async () => {
    // Its own record: the case above leaves requests open on ENT.
    const target = "00000000-0000-4000-8000-0000000000e3";
    await entity(target, "PR 2070", { session: "s-kept" });
    const kept = await file({ properties: { session: "s-kept" } }, { target });
    const plain = await file({ properties: { session: "s-kept" } }, { target });
    await h.pg.query(
      `UPDATE proposals SET data = data || '{"keptByPerson":{"by":"u1","at":"2026-12-22T00:00:00Z","waitId":"w-1"}}'::jsonb WHERE id = $1`,
      [kept]
    );
    expect(
      await retireProposalsSatisfiedBy(
        { kind: "entity_updated", entityId: target },
        db
      )
    ).toEqual([plain]);
    expect((await statusOf(kept)).status).toBe("pending");
  });
});
