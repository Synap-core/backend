/**
 * An owner is told once that people wait for their answer. On PGlite: the real
 * reader, the real message writer. Mocked: the connection, the delivery.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle.
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => undefined },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  oweEvent: async () => ({
    id: globalThis.crypto.randomUUID(),
    at: new Date(),
    type: "notification.created.completed",
    duplicate: false,
  }),
  dispatchOwed: async () => 0,
}));
vi.mock("../../notifications/expo-push.js", () => ({
  sendExpoPush: async () => ({ sent: 0, revoked: 0, failed: 0 }),
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { UNCHOSEN_VIEWERS } from "@synap-core/types/grants";
import { answerRoles } from "./roles-to-answer.js";
import { syncRolesToAnswerNotices } from "./roles-to-answer-notice.js";

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../database/migrations"
);
const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;
const OWNER = randomUUID();
const ADMIN = randomUUID();
const SPACE_OWNER = randomUUID();
const ANA = randomUUID();
const BEN = randomUUID();
const POD_ADMIN_SPACE = randomUUID();
const SPACE = randomUUID();
const OTHER = randomUUID();
const PROJECT = randomUUID();

const seat = (space: string, userId: string, role: string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
    [randomUUID(), space, userId, role]
  );

/** The pod before the update, then the update. */
async function podAsItWas() {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, name, locale] of [
    [OWNER, "Olive", "en"],
    [ADMIN, "Adam", "en"],
    [SPACE_OWNER, "Sam", "fr"],
    [ANA, "Ana", "en"],
    [BEN, "Ben", "en"],
  ])
    await q(
      `insert into users (id, email, name, user_type, locale) values ($1,$2,$3,'human',$4)`,
      [id, `${name}@x.test`, name, locale]
    );
  for (const [id, name, owner, slug] of [
    [POD_ADMIN_SPACE, "Pod Admin", OWNER, "pod-admin"],
    [SPACE, "Research", SPACE_OWNER, null],
    [OTHER, "Sales", OWNER, null],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,$2,$3,$4,'{}'::jsonb)`,
      [id, name, owner, slug]
    );
  await seat(POD_ADMIN_SPACE, OWNER, "owner");
  await seat(POD_ADMIN_SPACE, ADMIN, "admin");
  await seat(SPACE, SPACE_OWNER, "owner");
  await seat(SPACE, ADMIN, "admin");
  await seat(OTHER, OWNER, "owner");
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Launch')`,
    [PROJECT, SPACE_OWNER, SPACE]
  );
  for (const file of [
    "0505_grant_roles_pod_wide.sql",
    "0597_team_roles.sql",
    "0607_default_role_edits.sql",
  ])
    await h.client!.exec(readFileSync(resolve(MIGRATIONS, file), "utf8"));
}

/** Ana reads Research and its project, Ben reads Sales: nobody chose that. */
async function nobodyChose() {
  await q(`delete from invites`);
  await q(`delete from project_members`);
  await q(`delete from workspace_members where user_id in ($1, $2)`, [
    ANA,
    BEN,
  ]);
  await seat(SPACE, ANA, "viewer");
  await seat(OTHER, BEN, "viewer");
  await q(
    `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'viewer')`,
    [randomUUID(), PROJECT, ANA]
  );
}

const messages = () =>
  q<{ who: string; title: string; body: string; status: string }>(
    `select u.name as who, n.title, n.body, n.status from notifications n
     join users u on u.id = n.user_id where n.type = 'roles.to_answer' order by u.name`
  );

beforeAll(podAsItWas, 120_000);
beforeEach(async () => {
  await q(`delete from notifications`);
  await q(`delete from pod_settings`);
  await nobodyChose();
});

describe("the message to an owner", () => {
  it("one each, in their language, about their own people; an admin gets none", async () => {
    await syncRolesToAnswerNotices();
    await syncRolesToAnswerNotices();
    expect(await messages()).toEqual([
      {
        who: "Olive",
        title: "2 people joined before roles existed",
        body: "Should they take part, or only read?",
        status: "unread",
      },
      {
        who: "Sam",
        title: "1 personne est arrivée avant les rôles",
        body: "Participer, ou seulement lire ?",
        status: "unread",
      },
    ]);
  });

  it("deleted by the person, it is not sent again", async () => {
    await syncRolesToAnswerNotices();
    expect(await messages()).toHaveLength(2);
    await q(`delete from notifications`);
    await syncRolesToAnswerNotices();
    expect(await messages()).toEqual([]);
  });

  it("says how many are left, and closes once nobody is", async () => {
    await syncRolesToAnswerNotices();
    await answerRoles({ personId: OWNER, role: "member", keys: [ANA] });
    await syncRolesToAnswerNotices();
    expect((await messages()).map((m) => [m.who, m.title, m.status])).toEqual([
      ["Olive", "1 person joined before roles existed", "unread"],
      ["Sam", "1 personne est arrivée avant les rôles", "actioned"],
    ]);
    await answerRoles({ personId: OWNER, role: "viewer" });
    await syncRolesToAnswerNotices();
    expect((await messages()).map((m) => m.status)).toEqual([
      "actioned",
      "actioned",
    ]);
  });

  it("nobody to answer for: nothing is said", async () => {
    await answerRoles({ personId: OWNER, role: "member" });
    await syncRolesToAnswerNotices();
    expect(await messages()).toEqual([]);
  });

  it("while everybody becomes a Member: the role is written on seats and invites, nothing is said, an open message closes", async () => {
    await syncRolesToAnswerNotices();
    const invite = randomUUID();
    await q(
      `insert into invites (id, type, email, role, token, invited_by, expires_at)
       values ($1,'pod','new@x.test','viewer',$3,$2, now() + interval '1 day')`,
      [invite, OWNER, invite]
    );
    const was = UNCHOSEN_VIEWERS.until;
    try {
      UNCHOSEN_VIEWERS.until = "members";
      await syncRolesToAnswerNotices();
      expect((await messages()).map((m) => m.status)).toEqual([
        "actioned",
        "actioned",
      ]);
      await q(`delete from notifications`);
      await q(`delete from pod_settings`);
      await syncRolesToAnswerNotices();
      expect(await messages()).toEqual([]);
    } finally {
      UNCHOSEN_VIEWERS.until = was;
    }
    expect(
      await q(
        `select r.system_key as key, count(*)::int as n from
           (select team_role_id from workspace_members where user_id in ($1, $2)
            union all select team_role_id from project_members where user_id in ($1, $2)
            union all select team_role_id from invites where id = $3) s
         left join grant_roles r on r.id = s.team_role_id group by 1`,
        [ANA, BEN, invite]
      )
    ).toEqual([{ key: "member", n: 4 }]);
  });
});
