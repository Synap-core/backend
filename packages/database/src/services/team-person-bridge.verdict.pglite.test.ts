/**
 * The team-person bridge under the match verdict, with the real resolver and
 * write rule on PGlite (an open read floor: the owner reads every record):
 *  - matched only by what the member signs in with, never by a name; an
 *    address a record holds only in its properties counts;
 *  - a record already linked to somebody else is no match: the owner gets
 *    their own;
 *  - a record the owner reads but may not change gets the pod's own fact,
 *    linkedUserId, and nothing else, told on its event line.
 *
 * NEGATIVE CONTROL: treat a record linked to somebody else as a match and
 * "already linked to somebody else" fails.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import { registerObjectRoomFloor } from "../utils/channel-visibility.js";
import { registerIdentitySignals } from "./identity-resolution-service.js";
import { ensureTeamPersonForMember } from "./team-person-bridge.js";

// The owner reads every record but one another person keeps private.
registerObjectRoomFloor(
  "entity",
  (userId, objectId) =>
    sql`NOT EXISTS (SELECT 1 FROM entities kept WHERE kept.id = ${objectId} AND kept.title = 'Private' AND kept.user_id <> ${userId})`
);

const OWNER = randomUUID();
const OTHER = randomUUID();
const MEMBER = randomUUID();
const SOMEONE = randomUUID();
const SPACE = randomUUID();

let pg: PGlite;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any;
const events: Array<{ subjectId: string; data: Record<string, unknown> }> = [];

const q = <T>(text: string, params?: unknown[]) =>
  pg.query<T>(text, params).then((r) => r.rows);

async function record(
  owner: string,
  properties: Record<string, unknown>,
  email?: string
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,null,'person','Sam',$3::jsonb)`,
    [id, owner, JSON.stringify(properties)]
  );
  if (email)
    await registerIdentitySignals(db, id, [{ type: "email", value: email }]);
  return id;
}

const ensure = () =>
  ensureTeamPersonForMember(db, {
    memberUserId: MEMBER,
    workspaceId: SPACE,
    ownerUserId: OWNER,
    eventRepo: {
      append: async (e: {
        subjectId: string;
        data: Record<string, unknown>;
      }) => {
        events.push(e);
        return e as never;
      },
    } as never,
  });

const signalsOf = (id: string) =>
  q<{ n: number }>(
    `select count(*)::int as n from entity_identity_signals where entity_id = $1`,
    [id]
  ).then((r) => r[0]!.n);
const propsOf = (id: string) =>
  q<{ properties: Record<string, unknown> }>(
    `select properties from entities where id = $1`,
    [id]
  ).then((r) => r[0]!.properties);

beforeAll(async () => {
  pg = new PGlite();
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await pg.exec(pgliteTableDdl(value));
  }
  await pg.exec(
    `CREATE UNIQUE INDEX "entity_identity_signals_type_value_entity_idx" ON "entity_identity_signals" ("signal_type", "signal_value", "entity_id")`
  );
  db = drizzle(pg, { schema });
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, is_active, scope, entity_scope)
     values ($1, 'person', 'Person', 'kind', true, 'system', 'pod')`,
    [randomUUID()]
  );
}, 120_000);

beforeEach(async () => {
  events.length = 0;
  await pg.exec(
    `delete from entity_identity_signals; delete from entity_facets; delete from entities; delete from users;`
  );
  await q(
    `insert into users (id, email, name, user_type) values
       ($1,'owner@x.test','Owner','human'), ($2,'other@x.test','Other','human'),
       ($3,'sam@x.test','Sam','human'), ($4,'someone@x.test','Someone','human')`,
    [OWNER, OTHER, MEMBER, SOMEONE]
  );
});

afterAll(async () => {
  await pg?.close();
});

describe("the team-person bridge under the match verdict", () => {
  it("a record the owner reads but may not change: the pod sets linkedUserId, nothing else, and says so", async () => {
    const theirs = await record(OTHER, { email: "sam@x.test" }, "sam@x.test");
    const before = await signalsOf(theirs);
    const out = await ensure();
    expect(out.entityId).toBe(theirs);
    expect((await propsOf(theirs)).linkedUserId).toBe(MEMBER);
    expect(await signalsOf(theirs)).toBe(before);
    expect(events).toEqual([
      expect.objectContaining({
        subjectId: theirs,
        data: expect.objectContaining({ changed: ["linkedUserId"] }),
      }),
    ]);
  });

  it("a record already linked to somebody else is no match: the owner gets their own", async () => {
    const theirs = await record(
      OTHER,
      { email: "sam@x.test", linkedUserId: SOMEONE },
      "sam@x.test"
    );
    const out = await ensure();
    expect(out.entityId).not.toBe(theirs);
    expect((await propsOf(theirs)).linkedUserId).toBe(SOMEONE);
    expect(events).toEqual([]);
  });

  it("a name alone never matches", async () => {
    const named = await record(OWNER, { email: "typed@x.test" });
    const out = await ensure();
    expect(out.entityId).not.toBe(named);
    expect((await propsOf(named)).linkedUserId).toBeUndefined();
  });

  it("an older record, the address only in its properties: linked, never a second one", async () => {
    const older = await record(OWNER, { email: " Sam@X.test" });
    const out = await ensure();
    expect(out.entityId).toBe(older);
    expect((await propsOf(older)).linkedUserId).toBe(MEMBER);
    expect(await q(`select 1 from entities`)).toHaveLength(1);
  });

  it("another's private record with that address is left alone, and nothing is told", async () => {
    const theirs = await record(OTHER, { email: "sam@x.test" });
    await q(`update entities set title = 'Private' where id = $1`, [theirs]);
    const out = await ensure();
    expect(out.entityId).not.toBe(theirs);
    expect((await propsOf(theirs)).linkedUserId).toBeUndefined();
    expect(events).toEqual([]);
  });

  it("a record the owner may change: linked as always", async () => {
    const own = await record(OWNER, { email: "sam@x.test" }, "sam@x.test");
    const out = await ensure();
    expect(out.entityId).toBe(own);
    expect((await propsOf(own)).linkedUserId).toBe(MEMBER);
  });
});

describe("a sync's held match", () => {
  it.todo("plans no update on a record its owner reads but may not change");
});
