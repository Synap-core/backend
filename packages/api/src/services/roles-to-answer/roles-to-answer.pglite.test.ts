/**
 * The people who joined before roles existed, and an owner's answer for them.
 * On PGlite: every table, the REAL migrations, the real reader and writer.
 * Mocked: the connection and the audit line.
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
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { GrantRoleRepository } from "@synap/database";
import { UNCHOSEN_VIEWERS } from "@synap-core/types/grants";
import { answerRoles, peopleToAnswer } from "./roles-to-answer.js";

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

const named = async (who: string) =>
  (await peopleToAnswer(who)).map((p) => p.name ?? p.email);
/** What each seat of a person points to, by the row's key. */
const held = async (who: string) =>
  (
    await q<{ key: string | null }>(
      `select r.system_key as key from
         (select team_role_id from workspace_members where user_id = $1
          union all select team_role_id from project_members where user_id = $1) s
       left join grant_roles r on r.id = s.team_role_id`,
      [who]
    )
  ).map((r) => r.key);

beforeAll(podAsItWas, 120_000);
beforeEach(nobodyChose);

describe("who is asked, and about whom", () => {
  it("the pod's owner reads everybody, each person once with every place", async () => {
    expect(await peopleToAnswer(OWNER)).toEqual([
      {
        key: ANA,
        name: "Ana",
        email: "Ana@x.test",
        places: [
          { kind: "space", name: null },
          { kind: "project", name: null },
        ],
        invited: false,
      },
      {
        key: BEN,
        name: "Ben",
        email: "Ben@x.test",
        places: [{ kind: "space", name: "Sales" }],
        invited: false,
      },
    ]);
  });

  it("a space's owner reads their space's people only", async () => {
    expect(await named(SPACE_OWNER)).toEqual(["Ana"]);
  });

  it("a place is named only to an owner who may open it; several others are one", async () => {
    // Research and its project are somebody else's: the pod's owner is in
    // neither, and reads no name of theirs. One more space like it.
    const third = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Diary',$2,'{}'::jsonb)`,
      [third, SPACE_OWNER]
    );
    await seat(third, SPACE_OWNER, "owner");
    await seat(third, ANA, "viewer");
    const ana = async (who: string) =>
      (await peopleToAnswer(who)).find((p) => p.key === ANA)?.places;
    expect(await ana(OWNER)).toEqual([
      { kind: "space", name: null },
      { kind: "project", name: null },
    ]);
    expect(JSON.stringify(await peopleToAnswer(OWNER))).not.toMatch(
      /Research|Diary|Launch/
    );
    expect(await ana(SPACE_OWNER)).toEqual(
      expect.arrayContaining([
        { kind: "space", name: "Research" },
        { kind: "space", name: "Diary" },
        { kind: "project", name: "Launch" },
      ])
    );
    // The answer covers all of it all the same.
    await answerRoles({ personId: OWNER, role: "viewer", keys: [ANA] });
    expect(await held(ANA)).toEqual(["viewer", "viewer", "viewer"]);
    await q(`delete from workspace_members where workspace_id = $1`, [third]);
    await q(`delete from workspaces where id = $1`, [third]);
  });

  it("an admin of the pod and of the space, and the person themself, read nobody", async () => {
    expect(await named(ADMIN)).toEqual([]);
    expect(await named(ANA)).toEqual([]);
  });

  it("an open invite is one entry; one that ended is none", async () => {
    for (const [email, days] of [
      ["new@x.test", 1],
      ["late@x.test", -1],
    ] as const)
      await q(
        `insert into invites (id, type, email, role, token, invited_by, expires_at)
         values ($1,'pod',$2,'viewer',$3,$4, now() + $5::int * interval '1 day')`,
        [randomUUID(), email, randomUUID(), OWNER, days]
      );
    expect(await named(OWNER)).toEqual(["Ana", "Ben", "new@x.test"]);
    await answerRoles({ personId: OWNER, role: "member" });
    expect(
      await q(
        `select i.email, r.system_key as key from invites i
         left join grant_roles r on r.id = i.team_role_id order by i.email`
      )
    ).toEqual([
      { email: "late@x.test", key: null },
      { email: "new@x.test", key: "member" },
    ]);
  });
});

describe("the answer", () => {
  it("for one person: all they hold follows, nobody else moves", async () => {
    expect(
      await answerRoles({ personId: OWNER, role: "viewer", keys: [ANA] })
    ).toEqual({ answered: 1 });
    expect(await held(ANA)).toEqual(["viewer", "viewer"]);
    expect(await held(BEN)).toEqual([null]);
    expect(await named(OWNER)).toEqual(["Ben"]);
  });

  it("for all: everybody the owner reads, and then nobody is left", async () => {
    expect(await answerRoles({ personId: OWNER, role: "member" })).toEqual({
      answered: 2,
    });
    expect(await held(ANA)).toEqual(["member", "member"]);
    expect(await held(BEN)).toEqual(["member"]);
    expect(await peopleToAnswer(OWNER)).toEqual([]);
  });

  it("a space's owner answers for their space, never for another", async () => {
    expect(
      await answerRoles({ personId: SPACE_OWNER, role: "member", keys: [BEN] })
    ).toEqual({ answered: 0 });
    expect(
      await answerRoles({ personId: SPACE_OWNER, role: "member" })
    ).toEqual({ answered: 1 });
    expect(await held(ANA)).toEqual(["member", "member"]);
    expect(await held(BEN)).toEqual([null]);
  });

  it("an admin's answer changes nothing", async () => {
    expect(await answerRoles({ personId: ADMIN, role: "member" })).toEqual({
      answered: 0,
    });
    expect(await held(ANA)).toEqual([null, null]);
  });

  /** What the seat at the pod points to, by the row's key. */
  const atPod = async (who: string) =>
    (
      await q<{ key: string | null }>(
        `select r.system_key as key from pod_members p
         left join grant_roles r on r.id = p.team_role_id where p.user_id = $1`,
        [who]
      )
    ).map((r) => r.key);

  it("only read, for somebody who only views everywhere, is written at the pod too; not for one who does more elsewhere, nor by a space's owner", async () => {
    const podSeats = async () => {
      await q(`delete from pod_members where user_id in ($1, $2)`, [ANA, BEN]);
      for (const id of [ANA, BEN])
        await q(
          `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
          [randomUUID(), id]
        );
    };
    await podSeats();
    // Ben edits Research; he was a viewer in Sales alone.
    await seat(SPACE, BEN, "editor");
    await answerRoles({ personId: OWNER, role: "viewer" });
    expect(await atPod(ANA)).toEqual(["viewer"]);
    expect(await atPod(BEN)).toEqual([null]);

    await nobodyChose();
    await podSeats();
    await answerRoles({ personId: SPACE_OWNER, role: "viewer" });
    expect(await held(ANA)).toEqual(["viewer", "viewer"]);
    expect(await atPod(ANA)).toEqual([null]);

    await nobodyChose();
    await answerRoles({ personId: OWNER, role: "member" });
    expect(await atPod(ANA)).toEqual([null]);
    await q(`delete from pod_members where user_id in ($1, $2)`, [ANA, BEN]);
  });

  it("a role somebody gives at that same moment stays", async () => {
    const give = GrantRoleRepository.prototype.assignToSeat;
    const spy = vi
      .spyOn(GrantRoleRepository.prototype, "assignToSeat")
      .mockImplementationOnce(async function (
        this: GrantRoleRepository,
        ...args: Parameters<typeof give>
      ) {
        await q(
          `update workspace_members set role = 'editor', team_role_id = (select id from grant_roles where system_key = 'editor')
           where user_id = $1 and workspace_id = $2`,
          [BEN, OTHER]
        );
        return give.apply(this, args);
      });
    try {
      expect(
        await answerRoles({ personId: OWNER, role: "viewer", keys: [BEN] })
      ).toEqual({ answered: 0 });
    } finally {
      spy.mockRestore();
    }
    expect(await held(BEN)).toEqual(["editor"]);
  });

  it("while everybody becomes a Member, nobody is asked about", async () => {
    const was = UNCHOSEN_VIEWERS.until;
    try {
      UNCHOSEN_VIEWERS.until = "members";
      expect(await peopleToAnswer(OWNER)).toEqual([]);
    } finally {
      UNCHOSEN_VIEWERS.until = was;
    }
  });
});
