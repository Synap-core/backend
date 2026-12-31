/**
 * Signing up with an invite is all or nothing. On PGlite with every @synap/database table and the real 0505,
 * 0597 and 0607 migrations.
 *
 *  - An invite that gives nothing any more leaves no user row, and the same
 *    email joins with its next invite under a new identity.
 *
 * Signing up without an invite is another door (the first owner's claim, or no
 * account): it never reaches this one.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});
vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => undefined },
    ensureTeamPersonForMember: async () => undefined,
  };
});
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("./synap-ai-ceiling.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  grantSynapAiDefaultReach: vi.fn(async () => undefined),
}));

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { inviteTokenColumns } from "../routers/workspaces/invite-token.js";
import { acceptInviteAtSignUp } from "./accept-invite-at-sign-up.js";

const OWNER = randomUUID();
const MEMBER = randomUUID();
const POD_ADMIN = randomUUID();
const OPEN = randomUUID();
/** In every name, title and email of the pod's: found anywhere, it was read. */
const MARK = "marked-by-the-pod";

const migration = (file: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../database/migrations/${file}`
    ),
    "utf8"
  );
const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;
const user = (id: string, email: string) =>
  q(
    `insert into users (id, email, name, user_type) values ($1, $2, $3, 'human')`,
    [id, email, `${MARK} ${id}`]
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const file of [
    "0505_grant_roles_pod_wide.sql",
    "0597_team_roles.sql",
    "0607_default_role_edits.sql",
  ])
    await h.client!.exec(migration(file));
  await user(OWNER, `owner-${MARK}@x.test`);
  await user(MEMBER, `member-${MARK}@x.test`);
  for (const [id, slug, visibility] of [
    [POD_ADMIN, "pod-admin", "members"],
    [OPEN, null, "pod_visible"],
  ])
    await q(
      `insert into workspaces (id, name, system_slug, owner_id, settings) values ($1, $2, $3, $4, jsonb_build_object('workspaceVisibility', $5::text))`,
      [id, `${MARK} ${slug ?? "open"}`, slug, OWNER, visibility]
    );
  for (const [space, who, role] of [
    [POD_ADMIN, OWNER, "owner"],
    [OPEN, OWNER, "owner"],
    [OPEN, MEMBER, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
      [space, who, role]
    );
  for (const [who, role] of [
    [OWNER, "owner"],
    [MEMBER, "member"],
  ])
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, $2)`,
      [who, role]
    );
  await q(
    `insert into entities (id, user_id, title, type, workspace_id, properties, system_data) values (gen_random_uuid(), $1, $2, 'note', $3, '{}'::jsonb, '{}'::jsonb)`,
    [OWNER, MARK, OPEN]
  );
  await q(
    `insert into documents (id, user_id, title, type, workspace_id, current_version, content_revision) values (gen_random_uuid(), $1, $2, 'markdown', $3, 1, 1)`,
    [OWNER, MARK, OPEN]
  );
  for (const table of ["views", "projects"])
    await q(
      `insert into ${table} (id, user_id, name, workspace_id) values (gen_random_uuid(), $1, $2, $3)`,
      [OWNER, MARK, OPEN]
    );
  await q(
    `insert into automations (id, created_by, name, trigger_type, workspace_id) values (gen_random_uuid(), $1, $2, 'manual', $3)`,
    [OWNER, MARK, OPEN]
  );
  await q(
    `insert into focus_sessions (id, user_id, title, workspace_id, status) values (gen_random_uuid(), $1, $2, $3, 'active')`,
    [OWNER, MARK, OPEN]
  );
  await q(
    `insert into channels (id, user_id, title, channel_type, status, workspace_id, metadata) values (gen_random_uuid(), $1, $2, 'group', 'active', $3, '{}'::jsonb)`,
    [OWNER, MARK, OPEN]
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 }))
  );
});

async function invite(email: string, invitedBy: string, role = "editor") {
  const token = randomUUID() + randomUUID();
  const columns = inviteTokenColumns(token) as {
    token: string;
    tokenDigest: string;
  };
  await q(
    `insert into invites (id, type, workspace_id, email, role, token, token_digest, invited_by, expires_at, created_at)
     values (gen_random_uuid(), 'workspace', $1, $2, $3, $4, $5, $6, now() + interval '7 days', now())`,
    [OPEN, email, role, columns.token, columns.tokenDigest, invitedBy]
  );
  return token;
}
const userOf = (email: string) =>
  q<{ id: string }>(`select id from users where email = $1`, [email]);

describe("an invite accepted by signing up", () => {
  it("one that gives nothing any more leaves no user row, and the next one works", async () => {
    // A member who no longer manages the space: they cannot give Admin.
    const email = `${randomUUID()}@x.test`;
    const spent = await invite(email, MEMBER, "admin");
    const first = randomUUID();
    await expect(
      acceptInviteAtSignUp({ token: spent, kratosIdentityId: first, email })
    ).resolves.toBe("gone");
    expect(await userOf(email)).toEqual([]);

    const next = randomUUID();
    await expect(
      acceptInviteAtSignUp({
        token: await invite(email, OWNER),
        kratosIdentityId: next,
        email,
      })
    ).resolves.toBe("accepted");
    expect(await userOf(email)).toEqual([{ id: next }]);
    expect(
      await q(
        `select role from workspace_members where user_id = $1 and workspace_id = $2`,
        [next, OPEN]
      )
    ).toEqual([{ role: "editor" }]);
  });

  it("a pod invite that fails after its first seat leaves none, and works again later", async () => {
    // A second open space, where the seat cannot be written.
    const closed = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{"workspaceVisibility":"pod_visible"}'::jsonb)`,
      [closed, `${MARK} second`, OWNER]
    );
    const failing = async (on: boolean) => {
      await h.client!.exec(
        `drop trigger if exists seat_fails on workspace_members;
         create or replace function seat_fails() returns trigger language plpgsql as
         $f$ begin raise exception 'the seat was not written'; end $f$;`
      );
      if (on)
        await h.client!.exec(
          `create trigger seat_fails before insert on workspace_members
           for each row when (new.workspace_id = '${closed}') execute function seat_fails();`
        );
    };
    const email = `${randomUUID()}@x.test`;
    const token = randomUUID() + randomUUID();
    const columns = inviteTokenColumns(token) as {
      token: string;
      tokenDigest: string;
    };
    await q(
      `insert into invites (id, type, email, role, token, token_digest, invited_by, expires_at, created_at)
       values (gen_random_uuid(), 'pod', $1, 'editor', $2, $3, $4, now() + interval '7 days', now())`,
      [email, columns.token, columns.tokenDigest, OWNER]
    );
    const id = randomUUID();
    const left = async () => ({
      user: (await userOf(email)).length,
      pod: (await q(`select 1 from pod_members where user_id = $1`, [id]))
        .length,
      spaces: (
        await q(`select 1 from workspace_members where user_id = $1`, [id])
      ).length,
    });
    const join = () =>
      acceptInviteAtSignUp({ token, kratosIdentityId: id, email });

    await failing(true);
    await expect(join()).rejects.toThrow();
    expect(await left()).toEqual({ user: 0, pod: 0, spaces: 0 });

    await failing(false);
    await expect(join()).resolves.toBe("accepted");
    expect(await left()).toEqual({ user: 1, pod: 1, spaces: 2 });
  });
});
