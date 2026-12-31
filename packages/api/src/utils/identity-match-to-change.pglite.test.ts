/**
 * A record is used only by someone who may change it: the REAL identity match
 * (`resolveIdentity` with `toChange`) and the REAL entity write floor the API
 * registers, on PGlite.
 *
 *  - a record another person keeps to themselves is no match: the caller
 *    makes its own;
 *  - the caller's own record matches;
 *  - a record of a space the caller edits matches.
 *
 * NEGATIVE CONTROL: in `resolveIdentity`, drop the `continue` on an owner the
 * caller may not change, and the first test fails.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import {
  registerIdentitySignals,
  resolveIdentity,
  db as pgDb,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
// The API's entity floors, as a running pod registers them.
import "./object-room-floors.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const ANA = randomUUID();
const BEN = randomUUID();
const SPACE = randomUUID();

async function person(
  owner: string,
  workspaceId: string | null,
  email: string
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, system_data, version)
     values ($1,$2,$3,'person','Lea Martin',$4::jsonb,'{}'::jsonb,1)`,
    [id, owner, workspaceId, JSON.stringify({ email })]
  );
  await registerIdentitySignals(pgDb as never, id, [
    { type: "email", value: email },
  ]);
  return id;
}

const matchFor = (userId: string, email: string) =>
  resolveIdentity(pgDb as never, {
    userId,
    signals: [{ type: "email", value: email }],
    toChange: true,
  });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [ANA, BEN]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@example.test`]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Sales', $2)`,
    [SPACE, BEN]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner'), ($1, $3, 'editor')`,
    [SPACE, BEN, ANA]
  );
}, 120_000);

describe("a record is used only by someone who may change it", () => {
  it("a record another person keeps to themselves is no match", async () => {
    await person(BEN, null, "lea@example.test");
    const r = await matchFor(ANA, "lea@example.test");
    expect(r.match).toBeNull();
    expect(r.entity).toBeUndefined();
  });

  it("the person's own record matches", async () => {
    const own = await person(ANA, null, "omar@example.test");
    const r = await matchFor(ANA, "omar@example.test");
    expect(r.match).toBe("strong");
    expect(r.entity?.id).toBe(own);
  });

  it("a record of a space the person edits matches", async () => {
    const shared = await person(BEN, SPACE, "nora@example.test");
    const r = await matchFor(ANA, "nora@example.test");
    expect(r.match).toBe("strong");
    expect(r.entity?.id).toBe(shared);
  });
});
