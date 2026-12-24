/**
 * EVERY PENDING PROPOSAL BELONGS TO A SESSION (PGlite): a row filed with none
 * is bound to its floor human's standing Pod care session. The binder here
 * stands for the api's `sessionForAsk`: it opens that session and records what
 * it was asked. Each claim has its control, the same filing with no binder.
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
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
  registerProposalSessionBinder,
  type ProposalSessionBinder,
} from "./proposal-session-binder.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}${["created_at", "updated_at", "timestamp"].includes(c.name) ? " default now()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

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

const file = (over: Partial<InsertPendingProposalInput>) =>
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
    db as never
  ).then((r) => r.proposal);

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
    await client.exec(ddlFor(t as unknown as PgTable));
  }
  db = drizzle(client, { schema: { focusSessions, channels, relations } });
}, 120_000);

afterEach(() => {
  registerProposalSessionBinder(null);
  asked.length = 0;
});

describe("a proposal filed with no session", () => {
  it("a scanner row gets its person's Pod care, opened once", async () => {
    const owner = await human();
    registerProposalSessionBinder(opening);
    const first = await file({ subjectUserId: owner });
    const second = await file({ subjectUserId: owner });
    expect(first.sessionId).toBeTruthy();
    expect(second.sessionId).toBe(first.sessionId);
    expect(asked).toEqual([{ userId: owner, cause: "system-scan" }]);
    expect(storedSessionSource(first.data)).toBe("derived");
    expect(first.data).toMatchObject({ sessionBoundBy: "system-scan" });
  });

  it("an agent row with none gets the proposing person's Pod care", async () => {
    const owner = await human();
    const agent = randomUUID();
    await q(
      `insert into users (id, user_type, created_by_user_id) values ($1, 'agent', $2)`,
      [agent, owner]
    );
    registerProposalSessionBinder(opening);
    const row = await file({ subjectUserId: agent, agentUserId: agent });
    expect(asked).toEqual([
      { agentUserId: agent, userId: owner, cause: "agent-unsessioned" },
    ]);
    expect(row.sessionId).toBeTruthy();
  });

  it("control: no binder, no session", async () => {
    const row = await file({ subjectUserId: await human() });
    expect(row.sessionId).toBeNull();
    expect(row.data).toEqual({ title: "v" });
  });

  it("a binder that fails files the row anyway", async () => {
    registerProposalSessionBinder(async () => {
      throw new Error("held");
    });
    const row = await file({ subjectUserId: await human() });
    expect(row.sessionId).toBeNull();
    expect(row.status).toBe("pending");
  });

  it("project placement is the same with and without the bind", async () => {
    const owner = await human();
    const project = randomUUID();
    // The Pod care session carries a project: the bind must not place into it.
    await q(
      `insert into focus_sessions (id, user_id, status, metadata, project_id, started_at) values ($1, $2, 'active', '{"standing":"pod-care"}'::jsonb, $3, now())`,
      [randomUUID(), owner, project]
    );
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
