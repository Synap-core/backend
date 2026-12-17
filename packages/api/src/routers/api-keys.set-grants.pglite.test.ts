/**
 * `apiKeys.setGrants` — a key's owner, signed in, replaces what the key may
 * touch — through the REAL procedure on PGlite (every @synap/database table).
 * Stubbed: the db handle, audit + side-effects.
 *
 * Pinned:
 *   - a narrowing refuses at once: the grant the next request resolves
 *     (`resolveForKey`, read per request) denies the write it used to allow;
 *   - the set is REPLACED, never added to;
 *   - a non-owner is refused, a key cannot reshape itself (no session), and an
 *     app's key is changed on the app's page.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    eventRepository: { append: async () => undefined },
    EventRepository: class {
      async append() {
        return undefined;
      }
    },
  };
});

vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { GrantRepository } from "@synap/database";
import { apiKeysRouter } from "./api-keys.js";
import { grantWriteDenial } from "../utils/grant-write-check.js";

const HUMAN = "human-setgrants";
const OTHER = "someone-else";
const WS = "33333333-3333-4333-8333-333333333333";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def = c.name === "created_at" ? " default now()" : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const session = { identity: { id: HUMAN } };
const asOwner = () =>
  apiKeysRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: HUMAN,
    session,
  } as never);
const asUser = (userId: string, extra: Record<string, unknown> = {}) =>
  apiKeysRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    session: { identity: { id: userId } },
    ...extra,
  } as never);

const repo = () =>
  new GrantRepository(h.db as ConstructorParameters<typeof GrantRepository>[0]);

async function addKey(): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into api_keys
       (id, user_id, key_name, key_prefix, key_hash, key_type, scope,
        is_active, usage_count, created_at)
     values ($1, $2, 'Notes sync', 'synap_user_', $3, 'user_pat',
        '{hub-protocol.read,hub-protocol.write}', true, 0, now())`,
    [id, HUMAN, `hash-${id}`]
  );
  return id;
}

const grantInput = (
  apiKeyId: string,
  permissions: string[],
  clientId?: string
) => ({
  apiKeyId,
  principalUserId: HUMAN,
  onBehalfOf: HUMAN,
  permissions,
  workspaceIds: [WS],
  expiresAt: null,
  createdBy: HUMAN,
  clientId: clientId ?? null,
});

const createNote = {
  subjectType: "entity",
  action: "create",
  workspaceId: WS,
  data: { profileSlug: "note" },
};

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
});

describe("apiKeys.setGrants", () => {
  it("a narrowing refuses at once — the next request's grant denies the write", async () => {
    const id = await addKey();
    await repo().attach(grantInput(id, ["entity.note.*"]));
    expect(
      await grantWriteDenial(createNote, (await repo().resolveForKey(id))!)
    ).toBeNull();

    const res = await asOwner().setGrants({
      keyId: id,
      grants: [{ permissions: ["entity.note.read"], workspaceIds: [WS] }],
    });

    expect(res.access).toBe("granted");
    expect(res.grants.map((g) => g.permissions)).toEqual([
      ["entity.note.read"],
    ]);
    expect(
      await grantWriteDenial(createNote, (await repo().resolveForKey(id))!)
    ).toMatch(/does not allow "entity.note.create"/);
  });

  // Ticket 945d8737: `workspaceIds: []` was stored as null = every space,
  // while `permits` reads [] as nowhere — narrowing to nothing widened.
  it("an EMPTY pinning is refused, never stored as every space", async () => {
    const id = await addKey();
    await repo().attach(grantInput(id, ["entity.note.read"]));
    for (const empty of [
      { workspaceIds: [] },
      { projectIds: [] },
      { entityIds: [] },
    ]) {
      await expect(
        asOwner().setGrants({
          keyId: id,
          grants: [{ permissions: ["entity.note.*"], ...empty }],
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    const { scopes } = (await repo().resolveForKey(id))!;
    expect(scopes).toEqual([
      {
        permissions: ["entity.note.read"],
        workspaceIds: [WS],
        projectIds: null,
        entityIds: null,
      },
    ]);
    // ...so the write the empty pinning would have opened stays denied.
    expect(
      await grantWriteDenial(
        { ...createNote, workspaceId: "44444444-4444-4444-8444-444444444444" },
        (await repo().resolveForKey(id))!
      )
    ).not.toBeNull();
  });

  it("replaces the set — the previous grants end", async () => {
    const id = await addKey();
    await repo().attachMany([
      grantInput(id, ["entity.note.read"]),
      grantInput(id, ["entity.person.read"]),
    ]);
    await asOwner().setGrants({
      keyId: id,
      grants: [{ permissions: ["document.read"] }],
    });
    expect((await repo().resolveForKey(id))?.scopes).toEqual([
      {
        permissions: ["document.read"],
        workspaceIds: null,
        projectIds: null,
        entityIds: null,
      },
    ]);
  });

  it("a non-owner is refused and nothing changes", async () => {
    const id = await addKey();
    await repo().attach(grantInput(id, ["entity.note.read"]));
    await expect(
      asUser(OTHER).setGrants({ keyId: id, grants: [{ permissions: ["*"] }] })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await repo().resolveForKey(id))?.scopes[0].permissions).toEqual([
      "entity.note.read",
    ]);
  });

  it("a key cannot reshape itself — no signed-in session, no change", async () => {
    const id = await addKey();
    await repo().attach(grantInput(id, ["entity.note.read"]));
    const noSession = apiKeysRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: HUMAN,
    } as never);
    await expect(
      noSession.setGrants({ keyId: id, grants: [{ permissions: ["*"] }] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      asUser(HUMAN, { keyType: "user_pat" }).setGrants({
        keyId: id,
        grants: [{ permissions: ["*"] }],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await repo().resolveForKey(id))?.scopes[0].permissions).toEqual([
      "entity.note.read",
    ]);
  });

  it("an app's key is changed on the app's page", async () => {
    const id = await addKey();
    await repo().attach(
      grantInput(id, ["entity.note.read"], "app_0123456789abcdef")
    );
    await expect(
      asOwner().setGrants({ keyId: id, grants: [{ permissions: ["*"] }] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("a revoked key has nothing to change", async () => {
    const id = await addKey();
    await h.client!.query(
      `update api_keys set is_active = false, revoked_at = now() where id = $1`,
      [id]
    );
    await expect(
      asOwner().setGrants({
        keyId: id,
        grants: [{ permissions: ["entity.note.read"] }],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Nothing attached: it still resolves to deny-all (P5).
    expect(await repo().resolveForKey(id)).toEqual({
      scopes: [{ permissions: [] }],
      clientId: null,
    });
  });

  // Founder decision 2 (29 Nov 2026): the owner AND every pod admin may widen
  // or narrow any holder's access. "Pod admin" is THE pod-admin check
  // (`isPodAdmin`: owner/admin of the `pod-admin` space), the one that gates
  // the Keys page these keys are changed from.
  describe("a pod admin", () => {
    const ADMIN = "pod-admin-person";
    const MEMBER = "plain-member";
    const COMPUTER = "computer-user";

    beforeAll(async () => {
      const ws = randomUUID();
      await h.client!.query(
        `insert into workspaces (id, owner_id, name, system_slug, workspace_type)
         values ($1, $2, 'Pod admin', 'pod-admin', 'team')`,
        [ws, ADMIN]
      );
      await h.client!.query(
        `insert into workspace_members (workspace_id, user_id, role)
         values ($1, $2, 'admin'), ($1, $3, 'editor')`,
        [ws, ADMIN, MEMBER]
      );
    });

    /** A member's computer key: held by the computer, acting for HUMAN. */
    async function addComputerKey(): Promise<string> {
      const id = randomUUID();
      await h.client!.query(
        `insert into api_keys
           (id, user_id, linked_user_id, key_name, key_prefix, key_hash,
            key_type, scope, is_active, usage_count, created_at)
         values ($1, $2, $3, 'Mac', 'synap_user_', $4, 'user_pat',
            '{hub-protocol.read}', true, 0, now())`,
        [id, COMPUTER, HUMAN, `hash-${id}`]
      );
      await repo().attach({
        ...grantInput(id, ["entity.note.read"]),
        principalUserId: COMPUTER,
      });
      return id;
    }

    it("changes a member's machine key: its worker can now read agents and tools", async () => {
      const id = await addComputerKey();
      const res = await asUser(ADMIN).setGrants({
        keyId: id,
        grants: [
          { permissions: ["entity.note.read", "agent.read", "tool.read"] },
        ],
      });
      expect(res.status).toBe("updated");
      const scopes = (await repo().resolveForKey(id))!.scopes;
      expect(scopes.map((s) => [...s.permissions].sort())).toEqual([
        ["agent.read", "entity.note.read", "tool.read"],
      ]);
    });

    it("a member who is not a pod admin cannot change another member's key", async () => {
      const id = await addComputerKey();
      await expect(
        asUser(MEMBER).setGrants({
          keyId: id,
          grants: [{ permissions: ["*"] }],
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect((await repo().resolveForKey(id))?.scopes[0].permissions).toEqual([
        "entity.note.read",
      ]);
    });

    it("a key caller is still refused, an admin's key or an agent's", async () => {
      const id = await addComputerKey();
      await expect(
        asUser(ADMIN, { keyType: "user_pat" }).setGrants({
          keyId: id,
          grants: [{ permissions: ["*"] }],
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        asUser(ADMIN, { agentUserId: "some-agent" }).setGrants({
          keyId: id,
          grants: [{ permissions: ["*"] }],
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect((await repo().resolveForKey(id))?.scopes[0].permissions).toEqual([
        "entity.note.read",
      ]);
    });

    it("an app's key is still changed on the app's page, even by an admin", async () => {
      const id = await addKey();
      await repo().attach(
        grantInput(id, ["entity.note.read"], "app_0123456789abcdef")
      );
      await expect(
        asUser(ADMIN).setGrants({ keyId: id, grants: [{ permissions: ["*"] }] })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });
  });

  it("the key list names who holds each key — the door to its holder page", async () => {
    const id = await addKey();
    const row = (await asOwner().list()).find((k) => k.id === id);
    expect(row?.holderUserId).toBe(HUMAN);
  });
});
