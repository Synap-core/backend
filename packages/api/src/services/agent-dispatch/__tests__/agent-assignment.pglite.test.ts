/**
 * ASSIGN and PAUSE (W1b), read back out of PGlite:
 *   - one agent per target: assigning a target replaces whoever held it;
 *   - removing ends only THIS agent's edge;
 *   - an ended assignment is RELEASED, never deleted (links plan L7a): its
 *     row stays with who, when and why, and the pair can be assigned again
 *     as a new row (a door that deletes again leaves no row);
 *   - only the agent's owner (or a pod admin) may assign or pause it;
 *   - pausing stamps who and when; resuming clears both.
 *
 * Real: every schema table, the service, THE link door and the facts and
 * transitions it owes, the partial unique indexes of 0535. Stubbed: the
 * endpoint-visibility floor (its own suite), the pod-admin check, the audit
 * log, the log writer and the after-commit deliveries.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  admin: false,
  visible: true,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The after-commit deliveries: not run (their suites: owed-events,
  // lifecycle-transition).
  dispatchOwed: async () => 0,
  dispatchLifecycleTransition: async () => undefined,
}));
vi.mock("../../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: async () => null,
}));
vi.mock("../../../utils/workspace-role.js", () => ({
  isPodAdmin: async () => h.admin,
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: async () => undefined,
}));
vi.mock(
  "../../../routers/hub-protocol/rest/link-endpoint-visibility.js",
  () => ({
    checkLinkEndpointVisible: async () =>
      h.visible ? null : { status: 404, error: "Playbook not found" },
  })
);
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { setAgentAssignment, setAgentPaused } from "../agent-assignment.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const STRANGER = randomUUID();
const A = randomUUID();
const B = randomUUID();
const PLAYBOOK = randomUUID();
/** The stranger's own agent. */
const THEIRS = randomUUID();

beforeAll(async () => {
  for (const t of allSchemaTables()) await h.client!.exec(pgliteTableDdl(t));
  // The two partial unique indexes of 0535: one ACTIVE edge per pair, one
  // ACTIVE agent per target per owner. The DDL helper emits no index.
  await h.client!.exec(
    `create unique index idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
  );
  await h.client!.exec(
    `create unique index idx_links_assigned_to_one_per_owner_target on links (to_type, to_id, (coalesce(metadata->>'ownerId', ''))) where link_type = 'assigned_to' and state = 'active'`
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'o@x', 'human'), ($2, 's@x', 'human')`,
    [OWNER, STRANGER]
  );
  for (const id of [A, B]) {
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
      [id, `${id}@x`, OWNER]
    );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
    [THEIRS, `${THEIRS}@x`, STRANGER]
  );
}, 120_000);

afterAll(async () => {
  await h.client?.close();
});

const holders = async () =>
  (
    await q<{ from_id: string }>(
      `select from_id from links where link_type = 'assigned_to' and to_type = 'playbook' and to_id = $1 and state = 'active'`,
      [PLAYBOOK]
    )
  ).rows.map((r) => r.from_id);

/** Every row of one agent's assignment on the playbook, oldest first. */
const historyOf = async (agentUserId: string) =>
  (
    await q<{
      state: string;
      released_by: string | null;
      release_reason: string | null;
    }>(
      `select state, released_by, release_reason from links
         where link_type = 'assigned_to' and to_type = 'playbook' and to_id = $1 and from_id = $2
         order by created_at, state`,
      [PLAYBOOK, agentUserId]
    )
  ).rows;

describe("setAgentAssignment", () => {
  it("one agent per target: assigning B replaces A", async () => {
    const target = { type: "playbook" as const, id: PLAYBOOK };
    await setAgentAssignment({
      callerId: OWNER,
      agentUserId: A,
      target,
      assigned: true,
    });
    expect(await holders()).toEqual([A]);
    const r = await setAgentAssignment({
      callerId: OWNER,
      agentUserId: B,
      target,
      assigned: true,
    });
    expect(r.replaced).toEqual([A]);
    expect(await holders()).toEqual([B]);
  });

  it("removing drops only this agent's edge", async () => {
    const target = { type: "playbook" as const, id: PLAYBOOK };
    await setAgentAssignment({
      callerId: OWNER,
      agentUserId: A,
      target,
      assigned: false,
    });
    expect(await holders()).toEqual([B]);
    await setAgentAssignment({
      callerId: OWNER,
      agentUserId: B,
      target,
      assigned: false,
    });
    expect(await holders()).toEqual([]);
  });

  it("someone else's agent is refused unless they are a pod admin", async () => {
    const target = { type: "playbook" as const, id: PLAYBOOK };
    await expect(
      setAgentAssignment({
        callerId: STRANGER,
        agentUserId: A,
        target,
        assigned: true,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await holders()).toEqual([]);
    h.admin = true;
    try {
      await setAgentAssignment({
        callerId: STRANGER,
        agentUserId: A,
        target,
        assigned: true,
      });
      expect(await holders()).toEqual([A]);
    } finally {
      h.admin = false;
      await q(`delete from links`);
    }
  });

  it("a target the person cannot see is refused, nothing written", async () => {
    h.visible = false;
    try {
      await expect(
        setAgentAssignment({
          callerId: OWNER,
          agentUserId: A,
          target: { type: "playbook", id: PLAYBOOK },
          assigned: true,
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await holders()).toEqual([]);
    } finally {
      h.visible = true;
    }
  });
});

describe("setAgentAssignment — per owner", () => {
  it("a teammate's assignment on a shared target stays", async () => {
    const target = { type: "playbook" as const, id: PLAYBOOK };
    await setAgentAssignment({
      callerId: STRANGER,
      agentUserId: THEIRS,
      target,
      assigned: true,
    });
    await setAgentAssignment({
      callerId: OWNER,
      agentUserId: A,
      target,
      assigned: true,
    });
    expect((await holders()).sort()).toEqual([A, THEIRS].sort());
    // Re-assigning replaces only the owner's own agent.
    await setAgentAssignment({
      callerId: OWNER,
      agentUserId: B,
      target,
      assigned: true,
    });
    expect((await holders()).sort()).toEqual([B, THEIRS].sort());
    await q(`delete from links`);
  });
});

describe("setAgentAssignment — an ended assignment is released, not deleted (L7a)", () => {
  it("replacing and removing keep the rows with who and why; the pair is assigned again as a new row", async () => {
    await q(`delete from links`);
    const target = { type: "playbook" as const, id: PLAYBOOK };
    await setAgentAssignment({
      callerId: OWNER,
      agentUserId: A,
      target,
      assigned: true,
    });
    await setAgentAssignment({
      callerId: OWNER,
      agentUserId: B,
      target,
      assigned: true,
    });
    expect(await historyOf(A)).toEqual([
      {
        state: "released",
        released_by: OWNER,
        release_reason: "Replaced by another agent on this target",
      },
    ]);
    await setAgentAssignment({
      callerId: OWNER,
      agentUserId: B,
      target,
      assigned: false,
    });
    expect(await historyOf(B)).toEqual([
      { state: "released", released_by: OWNER, release_reason: "Unassigned" },
    ]);
    expect(await holders()).toEqual([]);
    // The partial indexes (0535) leave the pair free: A again is a NEW row.
    await setAgentAssignment({
      callerId: OWNER,
      agentUserId: A,
      target,
      assigned: true,
    });
    expect(await holders()).toEqual([A]);
    expect((await historyOf(A)).map((r) => r.state).sort()).toEqual([
      "active",
      "released",
    ]);
    // Re-assigning the agent already assigned keeps its live row as it is.
    await setAgentAssignment({
      callerId: OWNER,
      agentUserId: A,
      target,
      assigned: true,
    });
    expect((await historyOf(A)).map((r) => r.state).sort()).toEqual([
      "active",
      "released",
    ]);
    await q(`delete from links`);
  });
});

describe("setAgentPaused", () => {
  it("pauses with who, resumes clearing both", async () => {
    const paused = await setAgentPaused({
      callerId: OWNER,
      agentUserId: A,
      paused: true,
    });
    expect(paused.pausedAt).not.toBeNull();
    const [row] = (
      await q<{ agent_paused_at: unknown; agent_paused_by: string | null }>(
        `select agent_paused_at, agent_paused_by from users where id = $1`,
        [A]
      )
    ).rows;
    expect(row!.agent_paused_at).not.toBeNull();
    expect(row!.agent_paused_by).toBe(OWNER);
    await setAgentPaused({ callerId: OWNER, agentUserId: A, paused: false });
    const [after] = (
      await q<{ agent_paused_at: unknown; agent_paused_by: string | null }>(
        `select agent_paused_at, agent_paused_by from users where id = $1`,
        [A]
      )
    ).rows;
    expect(after).toEqual({ agent_paused_at: null, agent_paused_by: null });
  });

  it("a stranger cannot pause someone's agent", async () => {
    await expect(
      setAgentPaused({ callerId: STRANGER, agentUserId: A, paused: true })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
