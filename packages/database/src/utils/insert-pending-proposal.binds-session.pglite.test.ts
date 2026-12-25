/**
 * EVERY PENDING PROPOSAL BELONGS TO A SESSION (PGlite): a row filed with none
 * is bound to its floor human's standing Pod care session, at the insert when
 * they have one open, after the commit when they have none yet (the insert
 * opens nothing). The binder here stands for the api's `sessionForAsk`: it
 * opens that session and records what it was asked.
 *
 * Negative controls, per case: with the insert calling the binder again, the
 * in-transaction cases hang (one PGlite connection) and `asked` is not empty
 * at insert; with no marker written, step 2 binds nothing; with the binder's
 * `binding.run` guard dropped, the row filed while binding is marked; with the
 * marker's `delete` dropped, a caller's own marker is stored; with the lookup's
 * savepoint dropped, the failed-lookup case rejects (transaction aborted).
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { PgTable } from "drizzle-orm/pg-core";
import { ddlFor } from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import { proposals } from "../schema/proposals.js";
import { notifications } from "../schema/notifications.js";
import { messages } from "../schema/messages.js";
import { focusSessions } from "../schema/focus-sessions.js";
import { lifecycleTransitionOutbox } from "../schema/lifecycle-transition-outbox.js";
import { channels } from "../schema/channels.js";
import { relations } from "../schema/relations.js";
import { users } from "../schema/users.js";
import {
  insertPendingProposal,
  storedSessionSource,
  type InsertPendingProposalInput,
} from "./insert-pending-proposal.js";
import {
  bindPendingProposalSession,
  registerProposalSessionBinder,
  type ProposalSessionBinder,
} from "./proposal-session-binder.js";

let client: PGlite;
let db: ReturnType<typeof drizzle>;
const q = <T>(sql: string, params?: unknown[]) =>
  client.query<T>(sql, params).then((r) => r.rows);

const asked: Array<Parameters<ProposalSessionBinder>[0]> = [];
const opening: ProposalSessionBinder = async (input) => {
  asked.push(input);
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, status, metadata, started_at) values ($1, $2, 'active', '{"standing":"pod-care"}'::jsonb, now())`,
    [id, input.userId]
  );
  return id;
};

const human = async () => {
  const id = randomUUID();
  await q(`insert into users (id, user_type) values ($1, 'human')`, [id]);
  return id;
};

const file = (
  over: Partial<InsertPendingProposalInput>,
  executor: unknown = db
) =>
  insertPendingProposal(
    {
      workspaceId: null,
      targetType: "entity",
      targetId: randomUUID(),
      proposalType: "update",
      data: { title: "v" },
      createdBy: null,
      ...over,
    },
    executor as never
  ).then((r) => r.proposal);

/** A filing as `createPendingProposal` makes it: inside its own transaction. */
const fileInTx = (over: Partial<InsertPendingProposalInput>) =>
  db.transaction((tx) => file(over, tx));

const bind = (id: string) => bindPendingProposalSession(db as never, id);

const rowOf = async (id: string) =>
  (
    await q<{ session_id: string | null; data: Record<string, unknown> }>(
      `select session_id, data from proposals where id = $1`,
      [id]
    )
  )[0]!;

const podCare = async (owner: string, project: string | null = null) => {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, status, metadata, project_id, started_at) values ($1, $2, 'active', '{"standing":"pod-care"}'::jsonb, $3, now())`,
    [id, owner, project]
  );
  return id;
};

beforeAll(async () => {
  client = new PGlite();
  for (const t of [
    lifecycleTransitionOutbox,
    proposals,
    notifications,
    messages,
    focusSessions,
    channels,
    relations,
    users,
  ]) {
    // Rows here name only the columns a case is about.
    await client.exec(
      ddlFor(t as unknown as PgTable).replace(/ not null/g, "")
    );
  }
  db = drizzle(client, { schema: { focusSessions, channels, relations } });
}, 120_000);

afterEach(() => {
  registerProposalSessionBinder(null);
  asked.length = 0;
});

describe("a proposal filed with no session", () => {
  it("in a transaction, with no Pod care yet: filed marked, then bound after the commit", async () => {
    const owner = await human();
    registerProposalSessionBinder(opening);
    const row = await fileInTx({ subjectUserId: owner });
    expect(asked).toEqual([]);
    expect(row.sessionId).toBeNull();
    expect(row.data).toEqual({
      title: "v",
      sessionBindPending: "system-scan",
    });

    const bound = await bind(row.id);
    expect(asked).toEqual([{ userId: owner, cause: "system-scan" }]);
    const after = await rowOf(row.id);
    expect(after.session_id).toBe(bound!.sessionId);
    expect(after.data).toEqual({
      title: "v",
      sessionSource: "derived",
      sessionBoundBy: "system-scan",
    });
    // A redelivery does nothing.
    expect(await bind(row.id)).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it("with an open Pod care session: bound at the insert, nothing opened", async () => {
    const owner = await human();
    const care = await podCare(owner);
    registerProposalSessionBinder(opening);
    const row = await fileInTx({ subjectUserId: owner });
    expect(row.sessionId).toBe(care);
    expect(asked).toEqual([]);
    expect(storedSessionSource(row.data)).toBe("derived");
    expect(row.data).toMatchObject({ sessionBoundBy: "system-scan" });
    expect(row.data).not.toHaveProperty("sessionBindPending");
  });

  it("an agent row is bound for the person who created the agent", async () => {
    const owner = await human();
    const agent = randomUUID();
    await q(
      `insert into users (id, user_type, created_by_user_id) values ($1, 'agent', $2)`,
      [agent, owner]
    );
    registerProposalSessionBinder(opening);
    const row = await fileInTx({ subjectUserId: agent, agentUserId: agent });
    expect(row.data).toMatchObject({
      sessionBindPending: "agent-unsessioned",
    });
    await bind(row.id);
    expect(asked).toEqual([
      { agentUserId: agent, userId: owner, cause: "agent-unsessioned" },
    ]);
    expect((await rowOf(row.id)).session_id).toBeTruthy();
  });

  it("control: no binder, no session and no marker, a caller's own included", async () => {
    const row = await fileInTx({
      subjectUserId: await human(),
      data: { title: "v", sessionBindPending: "system-scan" },
    });
    expect(row.sessionId).toBeNull();
    expect(row.data).toEqual({ title: "v" });
  });

  it("a bind that fails leaves the row marked, and a retry binds it", async () => {
    registerProposalSessionBinder(async () => {
      throw new Error("down");
    });
    const row = await fileInTx({ subjectUserId: await human() });
    await expect(bind(row.id)).rejects.toThrow("down");
    expect((await rowOf(row.id)).data).toHaveProperty("sessionBindPending");
    registerProposalSessionBinder(opening);
    await bind(row.id);
    expect((await rowOf(row.id)).session_id).toBeTruthy();
  });

  it("a failed lookup inside the caller's transaction: still filed, marked", async () => {
    const owner = await human();
    registerProposalSessionBinder(opening);
    // A real SQL error: it aborts a Postgres transaction with no savepoint.
    await q(`alter table focus_sessions rename column metadata to gone`);
    let row: Awaited<ReturnType<typeof file>>;
    try {
      row = await fileInTx({ subjectUserId: owner });
    } finally {
      await q(`alter table focus_sessions rename column gone to metadata`);
    }
    expect((await rowOf(row.id)).session_id).toBeNull();
    expect((await rowOf(row.id)).data).toEqual({
      title: "v",
      sessionBindPending: "system-scan",
    });
    await bind(row.id);
    expect((await rowOf(row.id)).session_id).toBeTruthy();
  });

  it("a row filed WHILE binding is not marked (no recursion)", async () => {
    const owner = await human();
    let nested: Awaited<ReturnType<typeof file>> | undefined;
    registerProposalSessionBinder(async (input) => {
      nested = await file({ subjectUserId: owner });
      return opening(input);
    });
    const row = await fileInTx({ subjectUserId: owner });
    await bind(row.id);
    expect(nested!.data).toEqual({ title: "v" });
    expect((await rowOf(row.id)).session_id).toBeTruthy();
  });

  it("project placement is the same with and without the bind", async () => {
    const owner = await human();
    const project = randomUUID();
    // The Pod care session carries a project: the bind must not place into it.
    await podCare(owner, project);
    const unbound = await file({ subjectUserId: owner });
    registerProposalSessionBinder(opening);
    const bound = await file({ subjectUserId: owner });
    expect(unbound.sessionId).toBeNull();
    expect(bound.sessionId).toBeTruthy();
    expect(bound.projectId).toBe(unbound.projectId);
    expect(bound.projectId).toBeNull();
    // Control: the SAME session, named by the caller, does place.
    const named = await file({
      subjectUserId: owner,
      sessionId: bound.sessionId,
    });
    expect(named.projectId).toBe(project);
  });
});
