/**
 * `focusSessions.attachAgent` — a person staffing their own session (relay
 * "Give to agent", pod admin "Hand to another agent"), through the REAL
 * procedure on PGlite with every @synap/database table.
 *
 * Pinned (finding f6724a36):
 *   - THE route's refusal runs on this door too (`sessionHandOffRefusal` →
 *     `handOffRefusalOf` with the session): an agent whose computer does not
 *     take the session's work is refused `wrong_work` by name, and so is a
 *     paused one; nothing is written; the typed reason rides the error's
 *     `cause.reasonCode` (`data.reasonCode` on the wire).
 *   - `removeAgentId` hands OVER in one act: the new agent on, the replaced
 *     one off (`detachSessionAgent`, the MCP / Hub PATCH door's); without it
 *     the roster only grows.
 *   - Someone else's session is NOT_FOUND, before any refusal is read.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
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
  return {
    ...actual,
    db: drizzle(client, { schema }),
    getParentSessionId: async () => null,
    getParentSessionIds: async () => new Map(),
  };
});

import { db } from "@synap/database";
import { focusSessionsRouter } from "./focus-sessions.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "77777777-7777-4777-8777-777777777777";
/** USER's agent nobody runs, on no computer. */
const OLD = "22222222-2222-4222-8222-222222222222";
/** USER's agent on no computer: takes every protocol. */
const NEW = "33333333-3333-4333-8333-333333333333";
/** USER's computer that takes playbook runs over pod data only. */
const MAC = "88888888-8888-4888-8888-888888888888";
/** USER's agent on MAC. */
const ON_MAC = "99999999-9999-4999-8999-999999999999";
/** USER's agent, paused by a person. */
const PAUSED = "44444444-4444-4444-8444-444444444444";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** A person signed in (the default), or an agent's key acting for them. */
const caller = (userId: string, signedIn = true) =>
  focusSessionsRouter.createCaller({
    db,
    authenticated: true,
    userId,
    ...(signedIn
      ? { session: { id: "s" } }
      : { keyType: "hub_inbound", agentUserId: ON_MAC }),
  } as never);

const roster = async (id: string): Promise<string[]> =>
  (
    await q<{ agent_ids: string[] | null }>(
      `select agent_ids from focus_sessions where id = $1`,
      [id]
    )
  )[0]!.agent_ids ?? [];

/** The refusal's typed reason (the `cause` init-trpc forwards as `data.reasonCode`). */
async function reasonOf(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
    return "applied";
  } catch (err) {
    return (err as { cause?: { reasonCode?: unknown } }).cause?.reasonCode;
  }
}

/**
 * A code session of `owner`, handed to `agentIds`: no playbook, and it
 * declares the pull request it makes (with no code deliverable it would be
 * general work: `generalSession`).
 */
async function session(
  owner = USER,
  agentIds: string[] = [OLD],
  outputs: unknown[] = [{ kind: "pull_request", label: "PR" }]
) {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, progress, started_at, updated_at)
     values ($1, $2, 'Hand-off', 'Ship the hand-off', 'active', 'user',
             $4::jsonb, '[]'::jsonb, '{}'::jsonb, $3, 0, now(), now())`,
    [id, owner, agentIds, JSON.stringify(outputs)]
  );
  return id;
}

/** A session with no playbook and no code deliverable: general work. */
const generalSession = () =>
  session(USER, [OLD], [{ kind: "document", label: "Plan" }]);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values
      ($1, 'a@x.test', 'Antoine', 'human'),
      ($2, 'o@x.test', 'Other', 'human')`,
    [USER, OTHER]
  );
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id, agent_metadata) values
      ($1, 'mac@x.test', 'Mac', 'agent', 'machine', $2, '{"takes":["work-folder"]}'::jsonb)`,
    [MAC, USER]
  );
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id, host_user_id, agent_paused_at) values
      ($1, 'old@x.test', 'Old agent', 'agent', $5, null, null),
      ($2, 'new@x.test', 'New agent', 'agent', $5, null, null),
      ($3, 'mw@x.test', 'Claude Code on Mac', 'agent', $5, $6, null),
      ($4, 'p@x.test', 'Paused worker', 'agent', $5, null, now())`,
    [OLD, NEW, ON_MAC, PAUSED, USER, MAC]
  );
  // A pulling agent acts for the person its key is linked to (THE route's
  // floor for reach 'pull').
  for (const agentId of [OLD, NEW, ON_MAC, PAUSED]) {
    await q(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active) values ($1, $2, 'hub_inbound', $3, true)`,
      [randomUUID(), agentId, USER]
    );
  }
}, 120_000);

describe("focusSessions.attachAgent — THE route's refusal on a person's door", () => {
  it("code work to an agent whose computer takes playbook runs only is refused by name; nothing written", async () => {
    const id = await session();
    await expect(
      caller(USER).attachAgent({ id, agentId: ON_MAC, removeAgentId: OLD })
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringMatching(
        /^Claude Code on Mac does not take code work: it takes playbook runs over pod data only\./
      ),
    });
    expect(await roster(id)).toEqual([OLD]);
    // The typed reason a person's surface words (`data.reasonCode`).
    expect(
      await reasonOf(caller(USER).attachAgent({ id, agentId: ON_MAC }))
    ).toBe("wrong_work");
  });

  it("general work (no playbook, no code deliverable) fits a computer that takes no code work (founder, 17 Dec 2026)", async () => {
    const id = await generalSession();
    await expect(
      caller(USER).attachAgent({ id, agentId: ON_MAC })
    ).resolves.toMatchObject({ added: true, removed: false });
    expect(await roster(id)).toEqual([OLD, ON_MAC]);
  });

  it("a paused agent is refused, typed `paused`; nothing written", async () => {
    const id = await session();
    await expect(
      caller(USER).attachAgent({ id, agentId: PAUSED })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(
      await reasonOf(caller(USER).attachAgent({ id, agentId: PAUSED }))
    ).toBe("paused");
    expect(await roster(id)).toEqual([OLD]);
  });

  it("CONTROL — a playbook run over pod data fits the same computer", async () => {
    const id = await session();
    await onPlaybook(id, "work-folder");
    await expect(
      caller(USER).attachAgent({ id, agentId: ON_MAC })
    ).resolves.toMatchObject({ added: true, removed: false });
    expect(await roster(id)).toEqual([OLD, ON_MAC]);
  });

  // A playbook run's work type is what its PLAYBOOK declares (decision
  // 6b4012f0), read through the join: never inferred from the session.
  async function onPlaybook(id: string, work: "code" | "work-folder") {
    const playbookId = randomUUID();
    await q(
      `insert into playbooks (id, created_by, name, goal_template, work) values ($1, $2, $3, 'Do it', $4)`,
      [playbookId, USER, `Playbook ${playbookId}`, work]
    );
    await q(`update focus_sessions set playbook_id = $2 where id = $1`, [
      id,
      playbookId,
    ]);
  }

  it("a playbook run whose playbook declares code is refused on the same computer", async () => {
    const id = await session();
    await onPlaybook(id, "code");
    expect(
      await reasonOf(caller(USER).attachAgent({ id, agentId: ON_MAC }))
    ).toBe("wrong_work");
    expect(await roster(id)).toEqual([OLD]);
  });

  it("a playbook run declared work-folder fits, whatever the session itself declares or names", async () => {
    const id = await session();
    await onPlaybook(id, "work-folder");
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb, metadata = $3::jsonb where id = $1`,
      [
        id,
        JSON.stringify([{ kind: "pull_request", label: "PR" }]),
        JSON.stringify({ params: { repo: "Synap-core/backend" } }),
      ]
    );
    await expect(
      caller(USER).attachAgent({ id, agentId: ON_MAC })
    ).resolves.toMatchObject({ added: true, removed: false });
  });

  it("someone else's session is not found, and nothing is written", async () => {
    const id = await session(OTHER);
    await expect(
      caller(USER).attachAgent({ id, agentId: NEW })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await roster(id)).toEqual([OLD]);
  });
});

describe("focusSessions.attachAgent — a person's act, signed in", () => {
  it("an agent's key is refused, nothing written: it asks through its own door", async () => {
    const id = await session();
    await expect(
      caller(USER, false).attachAgent({ id, agentId: NEW, removeAgentId: OLD })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(USER, false).attachAgent({ id, agentId: NEW })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await roster(id)).toEqual([OLD]);
  });
});

describe("focusSessions.attachAgent — removeAgentId hands over in one act", () => {
  it("the new agent on, the one nobody runs off", async () => {
    const id = await session();
    await expect(
      caller(USER).attachAgent({ id, agentId: NEW, removeAgentId: OLD })
    ).resolves.toEqual({ agentIds: [NEW], added: true, removed: true });
    expect(await roster(id)).toEqual([NEW]);
  });

  it("CONTROL — without it the roster only grows", async () => {
    const id = await session();
    await expect(
      caller(USER).attachAgent({ id, agentId: NEW })
    ).resolves.toEqual({ agentIds: [OLD, NEW], added: true, removed: false });
  });

  it("removing the agent being added removes nothing", async () => {
    const id = await session();
    await expect(
      caller(USER).attachAgent({ id, agentId: NEW, removeAgentId: NEW })
    ).resolves.toEqual({ agentIds: [OLD, NEW], added: true, removed: false });
  });
});

/**
 * THE ROLE travels with the hand (founder, 15 Dec 2026): a person's hand may
 * name the role the agent wears for this work (a personality they can wear).
 * Stored with its hand time in the same write (`metadata.handedRole`,
 * `markHandedAtSql`), cleared when the agent comes off the roster.
 */
describe("focusSessions.attachAgent — the role the agent wears (role)", () => {
  beforeAll(async () => {
    await q(
      `insert into personalities (id, slug, name, instructions, skills, scope, owner_user_id, origin)
       values ($1, 'reviewer', 'Reviewer', 'Review it', ARRAY['code-review'], 'pod', null, 'system'),
              ($2, 'scout', 'Scout', 'Look around', ARRAY[]::text[], 'person', $3, 'person')`,
      [randomUUID(), randomUUID(), USER]
    );
  });
  const meta = async (id: string) =>
    (
      await q<{ metadata: Record<string, Record<string, string>> }>(
        `select metadata from focus_sessions where id = $1`,
        [id]
      )
    )[0]!.metadata;

  it("stores the role with the hand time, in one write", async () => {
    const id = await session();
    await expect(
      caller(USER).attachAgent({ id, agentId: NEW, role: "reviewer" })
    ).resolves.toMatchObject({ added: true });
    const m = await meta(id);
    expect(m.handedRole).toEqual({ [NEW]: "reviewer" });
    expect(Object.keys(m.handedAt ?? {})).toEqual([NEW]);
  });

  it("a role nobody can wear is refused, typed UNKNOWN_ROLE; nothing written", async () => {
    const id = await session();
    expect(
      await reasonOf(
        caller(USER).attachAgent({ id, agentId: NEW, role: "ghost-role" })
      )
    ).toBe("UNKNOWN_ROLE");
    expect(await roster(id)).toEqual([OLD]);
    expect(await meta(id)).toEqual({});
  });

  it("the person's own role is wearable too", async () => {
    const id = await session();
    await caller(USER).attachAgent({ id, agentId: NEW, role: "scout" });
    expect((await meta(id)).handedRole).toEqual({ [NEW]: "scout" });
  });

  it("handed again in another role: the role and its hand time move; the same role writes nothing", async () => {
    const id = await session();
    await caller(USER).attachAgent({ id, agentId: NEW, role: "reviewer" });
    await q(
      `update focus_sessions set metadata = jsonb_set(metadata, '{handedAt}', $2::jsonb) where id = $1`,
      [id, JSON.stringify({ [NEW]: "2026-01-01T00:00:00.000Z" })]
    );
    await caller(USER).attachAgent({ id, agentId: NEW, role: "reviewer" });
    expect((await meta(id)).handedAt).toEqual({
      [NEW]: "2026-01-01T00:00:00.000Z",
    });
    await caller(USER).attachAgent({ id, agentId: NEW, role: "scout" });
    const m = await meta(id);
    expect(m.handedRole).toEqual({ [NEW]: "scout" });
    expect(m.handedAt![NEW]).not.toBe("2026-01-01T00:00:00.000Z");
    expect(await roster(id)).toEqual([OLD, NEW]);
  });

  it("the agent a hand-over takes off loses its role; the new one wears its own", async () => {
    const id = await session(USER, []);
    await caller(USER).attachAgent({ id, agentId: OLD, role: "reviewer" });
    await caller(USER).attachAgent({
      id,
      agentId: NEW,
      removeAgentId: OLD,
      role: "scout",
    });
    expect(await roster(id)).toEqual([NEW]);
    expect((await meta(id)).handedRole).toEqual({ [NEW]: "scout" });
  });

  it("the last role going leaves no key behind", async () => {
    const id = await session(USER, []);
    await caller(USER).attachAgent({ id, agentId: OLD, role: "reviewer" });
    await caller(USER).attachAgent({ id, agentId: NEW, removeAgentId: OLD });
    expect(await meta(id)).not.toHaveProperty("handedRole");
  });
});
