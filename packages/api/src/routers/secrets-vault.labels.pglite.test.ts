/**
 * Who the vault says may use a secret, and who used it, through the REAL
 * `secretsVault.listAllGrants` / `getDetailBundle` on PGlite. The secret's
 * owner reads about OTHER people here: a person who set no name reads
 * "Member", never their address; a named one keeps their name.
 *
 * Cannot see: the vault's screens (they draw the label they are given).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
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
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { secretsVaultRouter } from "./secrets-vault.js";

const OWNER = randomUUID();
const NAMELESS = randomUUID();
const NAMED = randomUUID();
const SECRET = randomUUID();

const caller = () =>
  secretsVaultRouter.createCaller({
    authenticated: true,
    userId: OWNER,
    user: { id: OWNER },
    session: { id: "kratos-session" },
    req: undefined,
    workspaceId: null,
  } as never);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, email, name] of [
    [OWNER, "owner@x.test", "Olive"],
    [NAMELESS, "nameless@x.test", null],
    [NAMED, "named@x.test", "Nora"],
  ])
    await h.client!.query(
      `insert into users (id, email, name, user_type) values ($1, $2, $3, 'human')`,
      [id, email, name]
    );
  await h.client!.query(
    `insert into secrets (id, user_id, name) values ($1, $2, 'Bank')`,
    [SECRET, OWNER]
  );
  for (const person of [NAMELESS, NAMED]) {
    await h.client!.query(
      `insert into vault_grants (grantable_type, grantable_id, granted_to, scope) values ('secret', $1, $2, 'permanent')`,
      [SECRET, person]
    );
    await h.client!.query(
      `insert into secret_audit_log (secret_id, user_id, action) values ($1, $2, 'read')`,
      [SECRET, person]
    );
  }
});

describe("the vault names people, never by their address", () => {
  it("who may use my secrets", async () => {
    const grants = await caller().listAllGrants();
    expect(grants.map((g) => g.granteeLabel).sort()).toEqual([
      "Member",
      "Nora",
    ]);
  });

  it("who used this secret", async () => {
    const { recentActivity } = await caller().getDetailBundle({ id: SECRET });
    expect(recentActivity.map((a) => a.actorLabel).sort()).toEqual([
      "Member",
      "Nora",
    ]);
  });
});
