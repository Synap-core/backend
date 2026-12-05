/**
 * `membershipHolderIds` names a PERSON as a literal once it has read that the
 * id is a person, and keeps the subquery for everyone else. The literal must
 * admit exactly the rows the subquery admits, and an agent must keep the
 * subquery, since its holders follow its live keys. Proved on PGlite through
 * the same `inArray(<member column>, membershipHolderIds(…))` shape every
 * floor uses.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { inArray } from "drizzle-orm";
import * as schema from "../schema/index.js";
import {
  membershipHolderIds,
  registerPersonLookup,
  resetKnownPersons,
} from "./owner-person.js";

const client = new PGlite();
const db = drizzle(client, { schema });
const q = (sql: string, params?: unknown[]) => client.query(sql, params);

const PERSON = randomUUID();
const AGENT = randomUUID();
const UNKNOWN = randomUUID();
const SPACE = randomUUID();
const AGENT_SPACE = randomUUID();
const KEY = randomUUID();

/** The spaces `userId` holds a seat in, through the holder set. */
function spacesOf(userId: string) {
  return db
    .select({ workspaceId: schema.workspaceMembers.workspaceId })
    .from(schema.workspaceMembers)
    .where(
      inArray(schema.workspaceMembers.userId, membershipHolderIds(userId))
    );
}

const sqlOf = (userId: string) => spacesOf(userId).toSQL().sql;
const SUBQUERY = "FROM users u LEFT JOIN api_keys k";

async function rows(userId: string): Promise<string[]> {
  return (await spacesOf(userId)).map((r) => r.workspaceId).sort();
}

beforeAll(async () => {
  await q(
    `create table users (id text primary key, user_type text not null default 'human', created_by_user_id text)`
  );
  await q(
    `create table api_keys (id text primary key, user_id text, linked_user_id text, is_active boolean, revoked_at timestamp)`
  );
  await q(
    `create table workspace_members (id text primary key, workspace_id text, user_id text, role text)`
  );
  await q(`insert into users (id, user_type) values ($1, 'human')`, [PERSON]);
  await q(
    `insert into users (id, user_type, created_by_user_id) values ($1, 'agent', $2)`,
    [AGENT, PERSON]
  );
  await q(
    `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1, $2, $3, true)`,
    [KEY, AGENT, PERSON]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor'), ($4, $5, $6, 'editor')`,
    [randomUUID(), SPACE, PERSON, randomUUID(), AGENT_SPACE, AGENT]
  );
});

afterEach(() => resetKnownPersons());

describe("membershipHolderIds", () => {
  it("names a person as a literal once learned, admitting the same rows", async () => {
    registerPersonLookup(db);
    const before = await rows(PERSON);
    expect(before).toEqual([SPACE]);

    await vi.waitFor(() => expect(sqlOf(PERSON)).not.toContain(SUBQUERY));
    expect(await rows(PERSON)).toEqual(before);
  });

  it("keeps the subquery for an agent, which follows its live keys", async () => {
    registerPersonLookup(db);
    expect(await rows(AGENT)).toEqual([SPACE]);
    // Let the background read finish: it must not learn the agent.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sqlOf(AGENT)).toContain(SUBQUERY);

    await q(`update api_keys set revoked_at = now() where id = $1`, [KEY]);
    // No live linked key: it acts for the person who created it.
    expect(await rows(AGENT)).toEqual([SPACE]);
    await q(`update users set created_by_user_id = null where id = $1`, [
      AGENT,
    ]);
    expect(await rows(AGENT)).toEqual([]);
  });

  it("keeps the subquery for an id with no users row", async () => {
    registerPersonLookup(db);
    sqlOf(UNKNOWN);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sqlOf(UNKNOWN)).toContain(SUBQUERY);
  });

  it("keeps the subquery when no lookup is registered", async () => {
    sqlOf(PERSON);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sqlOf(PERSON)).toContain(SUBQUERY);
  });
});
