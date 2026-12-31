/**
 * What it COSTS to know a person's team roles when none of them limits
 * anything: one statement per request (a batch included), one per write, one
 * for all the listeners of a live message. The doors, the probe and the real
 * SQL on PGlite; statements are counted at the client.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (...args: unknown[]) => Promise<{ rows: unknown[] }>;
  },
  statements: 0,
  fail: false,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  const run = client.query.bind(client) as (
    ...args: unknown[]
  ) => Promise<{ rows: unknown[] }>;
  (client as unknown as { query: typeof run }).query = async (...args) => {
    h.statements += 1;
    if (h.fail) throw new Error("the read failed");
    return run(...args);
  };
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { db, getRequestPersonGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
// Registers the read clause a person's role adds to a room.
import "./grant-read.js";

const { personGrantsForMessage, runWithPersonGrantOf } =
  await import("./person-grant.js");
const { teamRoleWriteDenial } =
  await import("../utils/team-role-write-check.js");
const { renewPersonGrants } = await import("@synap/database");
const { listChannelAudienceUserIds } =
  await import("@synap/database/channel-visibility");

/** A seat on the default Editor row: what every new seat now holds. */
const EDITOR = randomUUID();
/** A seat on a role a person made. */
const NARROWED = randomUUID();
/** A viewer seat on the default Viewer row. */
const VIEWER = randomUUID();
const LISTENERS = Array.from({ length: 10 }, () => randomUUID());
const W = randomUUID();
const RECORD = randomUUID();
const CUSTOM = randomUUID();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

/** How many statements `act` sends. */
async function counted(act: () => Promise<unknown>): Promise<number> {
  h.statements = 0;
  await act();
  return h.statements;
}

const readAs = (personId: string, request?: object) =>
  runWithPersonGrantOf(personId, async () => getRequestPersonGrant(), request);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../database/migrations/0597_team_roles.sql"
      ),
      "utf8"
    )
  );
  const [editor] = (
    await q(`select id from grant_roles where system_key = 'editor'`)
  ).rows as Array<{ id: string }>;
  await q(`insert into workspaces (id, name, owner_id) values ($1,'W',$2)`, [
    W,
    randomUUID(),
  ]);
  await q(
    `insert into grant_roles (id, name, base, for_people, permissions, created_at) values ($1,'Narrow','editor',true,'{}',now())`,
    [CUSTOM]
  );
  for (const [id, role] of [
    [EDITOR, editor!.id],
    [NARROWED, CUSTOM],
    ...LISTENERS.map((id) => [id, editor!.id]),
  ] as Array<[string, string]>) {
    await q(`insert into users (id, email) values ($1,$2)`, [
      id,
      `${id}@example.test`,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4)`,
      [randomUUID(), W, id, role]
    );
  }
  await q(`insert into users (id, email) values ($1,$2)`, [
    VIEWER,
    `${VIEWER}@example.test`,
  ]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id)
     select $1,$2,$3,'viewer',id from grant_roles where system_key = 'viewer'`,
    [randomUUID(), W, VIEWER]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, title, type) values ($1,$2,$3,'r','note')`,
    [RECORD, EDITOR, W]
  );
});

beforeEach(() => {
  h.fail = false;
});

describe("a person no role limits", () => {
  it("costs one statement to enter, and is given no grant", async () => {
    let grant: unknown;
    expect(
      await counted(async () => {
        grant = await readAs(EDITOR);
      })
    ).toBe(1);
    expect(grant).toBeUndefined();
  });

  it("costs one statement for a batch of twenty", async () => {
    const request = {};
    expect(
      await counted(() =>
        Promise.all(Array.from({ length: 20 }, () => readAs(EDITOR, request)))
      )
    ).toBe(1);
  });

  it("costs one statement for a write", async () => {
    expect(
      await counted(async () => {
        expect(
          await teamRoleWriteDenial(EDITOR, {
            subjectType: "entity",
            action: "update",
            data: { id: RECORD },
          })
        ).toBeNull();
      })
    ).toBe(1);
  });

  it("costs one statement for a live message with ten listeners, and asks again for the next", async () => {
    const message = async () => {
      const asPerson = await personGrantsForMessage(LISTENERS);
      for (const id of LISTENERS) await asPerson(id, async () => undefined);
    };
    expect(await counted(message)).toBe(1);
    expect(await counted(message)).toBe(1);
  });
});

describe("a person a role limits", () => {
  it("is still given their grant, by every way in", async () => {
    expect(await readAs(NARROWED)).toBeDefined();
    const asPerson = await personGrantsForMessage([NARROWED, EDITOR]);
    expect(
      await asPerson(NARROWED, async () => getRequestPersonGrant())
    ).toBeDefined();
    expect(
      await asPerson(EDITOR, async () => getRequestPersonGrant())
    ).toBeUndefined();
  });

  it("an edited Viewer row goes the long way", async () => {
    expect(await counted(() => readAs(VIEWER))).toBe(1);
    await q(
      `update grant_roles set edited_at = created_at + interval '1 second' where system_key = 'viewer'`
    );
    expect(await counted(async () => readAs(VIEWER))).toBeGreaterThan(1);
    expect(await readAs(VIEWER)).toBeDefined();
    await q(
      `update grant_roles set edited_at = null where system_key = 'viewer'`
    );
  });

  it("a role changed in a batch counts for what comes after it", async () => {
    const request = {};
    expect(await readAs(EDITOR, request)).toBeUndefined();
    await q(
      `update workspace_members set team_role_id = $2 where user_id = $1`,
      [EDITOR, CUSTOM]
    );
    await renewPersonGrants(db);
    expect(await readAs(EDITOR, request)).toBeDefined();
  });
});

describe("a failed probe", () => {
  it("throws for a read, and is asked again", async () => {
    const request = {};
    h.fail = true;
    await expect(readAs(EDITOR, request)).rejects.toThrow();
    h.fail = false;
    expect(await counted(() => readAs(EDITOR, request))).toBeGreaterThan(0);
  });

  it("throws for a write", async () => {
    h.fail = true;
    try {
      await expect(
        teamRoleWriteDenial(EDITOR, {
          subjectType: "entity",
          action: "update",
          data: { id: RECORD },
        })
      ).rejects.toThrow();
    } finally {
      h.fail = false;
    }
  });
});

describe("a live message to a room held by people with a role", () => {
  const ROOM = randomUUID();
  const SPACE = randomUUID();
  const READS = randomUUID();
  // Names rooms without reading them: a role narrows along what it NAMES, so
  // one that names no room follows its base (reads them), and this one cannot.
  const NO_ROOMS = randomUUID();
  const PEOPLE = Array.from({ length: 30 }, () => randomUUID());
  const give = (personId: string, role: string) =>
    q(`update workspace_members set team_role_id = $2 where user_id = $1`, [
      personId,
      role,
    ]);

  beforeAll(async () => {
    const [editor] = (
      await q(`select id from grant_roles where system_key = 'editor'`)
    ).rows as Array<{ id: string }>;
    await q(`insert into workspaces (id, name, owner_id) values ($1,'S',$2)`, [
      SPACE,
      randomUUID(),
    ]);
    await q(
      `insert into grant_roles (id, name, base, for_people, permissions, created_at) values ($1,'All','editor',true,'{*}',now())`,
      [READS]
    );
    await q(
      `insert into grant_roles (id, name, base, for_people, permissions, created_at) values ($1,'No rooms','editor',true,'{channel.create}',now())`,
      [NO_ROOMS]
    );
    for (const id of PEOPLE) {
      await q(`insert into users (id, email) values ($1,$2)`, [
        id,
        `${id}@example.test`,
      ]);
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4)`,
        [randomUUID(), SPACE, id, editor!.id]
      );
    }
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type) values ($1,$2,$3,'group')`,
      [ROOM, PEOPLE[0], SPACE]
    );
  });

  const audience = async () => {
    let ids: string[] = [];
    const statements = await counted(async () => {
      ids = await listChannelAudienceUserIds(db, ROOM);
    });
    return { ids: ids.sort(), statements };
  };
  const all = () => [...PEOPLE].sort();
  const without = (...out: string[]) => all().filter((id) => !out.includes(id));

  it("reads thirty people, five holders, at the price of one holder, each judged by their own role", async () => {
    // Nobody holds a role: the room, what it follows, and the probe.
    expect(await audience()).toEqual({ ids: all(), statements: 3 });

    await give(PEOPLE[1]!, NO_ROOMS);
    const one = await audience();
    expect(one.ids).toEqual(without(PEOPLE[1]!));

    for (const id of PEOPLE.slice(2, 5)) await give(id, READS);
    await give(PEOPLE[5]!, NO_ROOMS);
    const five = await audience();
    expect(five.ids).toEqual(without(PEOPLE[1]!, PEOPLE[5]!));
    expect(five.statements).toBe(one.statements);

    // Asked anew: a role taken away counts from the next message.
    await give(PEOPLE[2]!, NO_ROOMS);
    expect((await audience()).ids).toEqual(
      without(PEOPLE[1]!, PEOPLE[2]!, PEOPLE[5]!)
    );
  });
});
