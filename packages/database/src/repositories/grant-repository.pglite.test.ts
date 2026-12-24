/**
 * REAL-POSTGRES (PGlite) test for `grants`: the 0305 migration SQL runs as
 * written, so the migration and the repository are proven against each other.
 * (0307 is applied too — it adds `grants.role_id`, which `attach` writes; the
 * harness predated 0307 and was red on every insert until this was added.)
 *
 * Pinned: a malformed pattern is never stored; one ACTIVE grant per key; a key
 * that never had a grant resolves to deny-all (P5, deny by default — never the
 * legacy `null` = "everything its scopes allow"), and so does a key whose grant
 * was replaced, expired or revoked (falling back would turn a revocation into a
 * widening).
 *
 * And (review of #2225): a grant a PERSON holds never stores the acts that
 * always ask (`AI_PRESET_ALWAYS_ASKS`): picking Normal for a person's own key
 * gives Normal without them, while an agent's grant and an app's grant keep
 * them, and a wildcard keeps what it covers. Rules out the Normal preset
 * handing sharing, members and connecting to a key governance never floors.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../schema/index.js";
import { pgliteTableDdl } from "../../../api/src/__tests__/pglite-ddl.js";
import { GrantRepository } from "./grant-repository.js";
import {
  AI_PRESET_ALWAYS_ASKS,
  aiDefaultCapabilities,
} from "@synap-core/types/grants";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION = readFileSync(
  resolve(HERE, "../../migrations/0305_grants.sql"),
  "utf8"
);
const ROLES = readFileSync(
  resolve(HERE, "../../migrations/0307_grant_roles.sql"),
  "utf8"
);
const PRESET_LINEAGE = readFileSync(
  resolve(HERE, "../../migrations/0561_grants_preset_id.sql"),
  "utf8"
);
const KEY = "11111111-1111-4111-8111-111111111111";
const OTHER_KEY = "22222222-2222-4222-8222-222222222222";

let pg: PGlite;
let repo: GrantRepository;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`CREATE TABLE api_keys (id uuid PRIMARY KEY);
    INSERT INTO api_keys (id) VALUES ('${KEY}'), ('${OTHER_KEY}');`);
  // Who holds a grant: the write door reads whether the holder is an agent.
  // Derived from the schema by the shared helper, never a hand copy.
  await pg.exec(pgliteTableDdl(schema.users));
  await pg.exec(
    `INSERT INTO users (id, user_type) VALUES ('agent-1', 'agent'), ('human-1', 'human');`
  );
  await pg.exec(MIGRATION);
  await pg.exec(ROLES); // grants.role_id — the column `attach` writes (0307)
  await pg.exec(PRESET_LINEAGE); // grants.preset_id — `attach` writes it too (0561)
  await pg.exec(PRESET_LINEAGE); // idempotent
  await pg.exec(MIGRATION); // idempotent
  repo = new GrantRepository(
    drizzle(pg, { schema }) as unknown as ConstructorParameters<
      typeof GrantRepository
    >[0]
  );
});

afterAll(async () => {
  await pg.close();
});

beforeEach(async () => {
  await pg.exec("DELETE FROM grants");
});

const attach = (over: Partial<Parameters<GrantRepository["attach"]>[0]> = {}) =>
  repo.attach({
    apiKeyId: KEY,
    principalUserId: "agent-1",
    onBehalfOf: "human-1",
    permissions: ["entity.knowledge.read"],
    expiresAt: null,
    createdBy: "human-1",
    ...over,
  });

describe("GrantRepository (0305, PGlite)", () => {
  it("refuses a malformed pattern and stores nothing", async () => {
    await expect(attach({ permissions: ["Entity..read"] })).rejects.toThrow();
    await expect(attach({ permissions: [] })).rejects.toThrow();
    const { rows } = await pg.query("SELECT count(*)::int AS n FROM grants");
    expect(rows).toEqual([{ n: 0 }]);
  });

  // [] stored as null would read "every space" (ticket 945d8737): narrowing
  // to nothing must never widen, and must not end the key's current grant.
  it("refuses an EMPTY pinning on any axis and keeps the current grant", async () => {
    await attach({ workspaceIds: ["33333333-3333-4333-8333-333333333333"] });
    for (const empty of [
      { workspaceIds: [] },
      { projectIds: [] },
      { entityIds: [] },
    ]) {
      await expect(attach(empty)).rejects.toThrow(/cannot be empty/);
    }
    expect((await repo.resolveForKey(KEY))?.scopes).toEqual([
      {
        permissions: ["entity.knowledge.read"],
        workspaceIds: ["33333333-3333-4333-8333-333333333333"],
        projectIds: null,
        entityIds: null,
      },
    ]);
  });

  // Rules out the legacy reading: no row = full access.
  it("a key that never had a grant resolves to deny-all, never null (P5)", async () => {
    expect(await repo.resolveForKey(OTHER_KEY)).toEqual({
      scopes: [{ permissions: [] }],
      clientId: null,
    });
  });

  it("resolves the active grant with its sets", async () => {
    await attach({ workspaceIds: ["33333333-3333-4333-8333-333333333333"] });
    expect((await repo.resolveForKey(KEY))?.scopes).toEqual([
      {
        permissions: ["entity.knowledge.read"],
        workspaceIds: ["33333333-3333-4333-8333-333333333333"],
        projectIds: null,
        entityIds: null,
      },
    ]);
  });

  it("keeps ONE active grant per key: attach replaces", async () => {
    await attach();
    await attach({ permissions: ["document.read"] });
    expect(
      (await repo.resolveForKey(KEY))?.scopes.map((s) => s.permissions)
    ).toEqual([["document.read"]]);
    const { rows } = await pg.query(
      "SELECT count(*)::int AS n FROM grants WHERE revoked_at IS NULL"
    );
    expect(rows).toEqual([{ n: 1 }]);
  });

  it("attachMany holds several scopes on ONE key and replaces the previous set", async () => {
    await attach({ permissions: ["document.read"] });
    await repo.attachMany([
      {
        apiKeyId: KEY,
        principalUserId: "human-1",
        onBehalfOf: "human-1",
        permissions: ["entity.person.create"],
        workspaceIds: ["33333333-3333-4333-8333-333333333333"],
        expiresAt: null,
        createdBy: "human-1",
      },
      {
        apiKeyId: KEY,
        principalUserId: "human-1",
        onBehalfOf: "human-1",
        permissions: ["entity.note.read"],
        workspaceIds: ["44444444-4444-4444-8444-444444444444"],
        expiresAt: null,
        createdBy: "human-1",
      },
    ]);
    const grant = await repo.resolveForKey(KEY);
    expect(
      grant?.scopes
        .map((s) => `${s.permissions.join()}@${s.workspaceIds?.join()}`)
        .sort()
    ).toEqual([
      "entity.note.read@44444444-4444-4444-8444-444444444444",
      "entity.person.create@33333333-3333-4333-8333-333333333333",
    ]);
    const { rows } = await pg.query(
      "SELECT count(*)::int AS n FROM grants WHERE revoked_at IS NULL"
    );
    expect(rows).toEqual([{ n: 2 }]);
  });

  it("an expired grant resolves to deny-all, never to 'no grant'", async () => {
    await attach({ expiresAt: new Date(Date.now() - 1000) });
    expect((await repo.resolveForKey(KEY))?.scopes).toEqual([
      { permissions: [] },
    ]);
  });

  it("a revoked grant resolves to deny-all", async () => {
    await attach();
    await pg.exec(`UPDATE grants SET revoked_at = now()`);
    expect((await repo.resolveForKey(KEY))?.scopes).toEqual([
      { permissions: [] },
    ]);
  });

  it("revokeForKeys revokes the given keys' grants and leaves others active", async () => {
    await attach(); // KEY
    await attach({ apiKeyId: OTHER_KEY }); // OTHER_KEY

    const n = await repo.revokeForKeys([KEY], "human-9");

    expect(n).toBe(1);
    // KEY's grant is now deny-all; OTHER_KEY's grant is untouched.
    expect((await repo.resolveForKey(KEY))?.scopes).toEqual([
      { permissions: [] },
    ]);
    expect(
      (await repo.resolveForKey(OTHER_KEY))?.scopes.map((s) => s.permissions)
    ).toEqual([["entity.knowledge.read"]]);
    // The revocation is attributed.
    const { rows } = await pg.query<{ revoked_by: string | null }>(
      "SELECT revoked_by FROM grants WHERE api_key_id = $1",
      [KEY]
    );
    expect(rows).toEqual([{ revoked_by: "human-9" }]);
  });

  it("reachForKeys keeps each live grant's role lineage", async () => {
    const ROLE = "55555555-5555-4555-8555-555555555555";
    await pg.exec(
      `INSERT INTO grant_roles (id, user_id, name) VALUES ('${ROLE}', 'human-1', 'Reader') ON CONFLICT DO NOTHING`
    );
    await attach({ roleId: ROLE });
    await repo.attach({
      apiKeyId: OTHER_KEY,
      principalUserId: "agent-1",
      onBehalfOf: "human-1",
      permissions: ["document.read"],
      expiresAt: null,
      createdBy: "human-1",
    });
    const reach = await repo.reachForKeys([KEY, OTHER_KEY]);
    expect(reach.get(KEY)?.grants.map((g) => g.roleId)).toEqual([ROLE]);
    expect(reach.get(OTHER_KEY)?.grants.map((g) => g.roleId)).toEqual([null]);
  });

  // 0561 (founder decision D1, 22 Dec 2026): a built-in role leaves a trace.
  // Rules out: `preset_id` written but not read back (reachForKeys is what
  // the access writers rebuild a grant from), dropped by a rotation, or a
  // grant claiming two origins at once.
  it("keeps a built-in role's lineage: stored, read back, carried by a rotation; never two lineages", async () => {
    await attach({ presetId: "agent-read-propose" });
    expect(
      (await repo.reachForKeys([KEY])).get(KEY)?.grants.map((g) => g.presetId)
    ).toEqual(["agent-read-propose"]);

    await repo.carryOver({ fromKeyId: KEY, toKeyId: OTHER_KEY, by: "human-1" });
    expect(
      (await repo.reachForKeys([OTHER_KEY]))
        .get(OTHER_KEY)
        ?.grants.map((g) => [g.presetId, g.roleId])
    ).toEqual([["agent-read-propose", null]]);

    const ROLE = "55555555-5555-4555-8555-555555555555";
    await pg.exec(
      `INSERT INTO grant_roles (id, user_id, name) VALUES ('${ROLE}', 'human-1', 'Reader') ON CONFLICT DO NOTHING`
    );
    await expect(
      attach({ roleId: ROLE, presetId: "agent-read-propose" })
    ).rejects.toThrow();
  });

  it("revokeForKeys touches only ACTIVE grants and reports zero when none", async () => {
    await attach();
    expect(await repo.revokeForKeys([KEY], "a")).toBe(1);
    // Already revoked → nothing to revoke; the original attribution survives.
    expect(await repo.revokeForKeys([KEY], "b")).toBe(0);
    const { rows } = await pg.query<{ revoked_by: string | null }>(
      "SELECT revoked_by FROM grants WHERE api_key_id = $1",
      [KEY]
    );
    expect(rows).toEqual([{ revoked_by: "a" }]);
  });
});

describe("a grant a person holds never stores the acts that always ask", () => {
  const NORMAL = aiDefaultCapabilities();
  const ASKS = Object.keys(AI_PRESET_ALWAYS_ASKS);
  const stored = async () => {
    const { rows } = await pg.query<{ permissions: string[] }>(
      "SELECT permissions FROM grants WHERE api_key_id = $1 AND revoked_at IS NULL",
      [KEY]
    );
    return rows[0]!.permissions;
  };

  it("the fixture: Normal names every act that always asks", () => {
    expect(ASKS.length).toBeGreaterThan(5);
    for (const act of ASKS) expect(NORMAL).toContain(act);
  });

  it("Normal on a person's own key is stored without them, the rest kept", async () => {
    await attach({ principalUserId: "human-1", permissions: NORMAL });
    const perms = await stored();
    for (const act of ASKS) expect(perms).not.toContain(act);
    expect(perms).toHaveLength(NORMAL.length - ASKS.length);
    expect(perms).toContain("market.install");
  });

  it("a holder with no user row is read as a person (fail closed)", async () => {
    await attach({ principalUserId: "nobody", permissions: NORMAL });
    expect(await stored()).not.toContain("share.create");
  });

  it("an agent's grant keeps them (governance makes each one ask)", async () => {
    await attach({ principalUserId: "agent-1", permissions: NORMAL });
    const perms = await stored();
    for (const act of ASKS) expect(perms).toContain(act);
  });

  it("an app's grant keeps what its app declared", async () => {
    await attach({
      principalUserId: "human-1",
      permissions: ["share.create", "entity.*.read"],
      clientId: "app_x",
    });
    expect(await stored()).toContain("share.create");
  });

  it("a wildcard a person chose keeps what it covers", async () => {
    await attach({
      principalUserId: "human-1",
      permissions: ["*"],
      workspaceIds: ["33333333-3333-4333-8333-333333333333"],
    });
    expect(await stored()).toEqual(["*"]);
  });
});
