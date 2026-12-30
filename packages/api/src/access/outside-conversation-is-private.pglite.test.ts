/**
 * An OUTSIDE CONVERSATION IS PRIVATE to whoever has it (founder decision
 * eff3f76e, 2026-12-26, "Only what is shared"): the one channel floor
 * (`channelVisibilityWhere`, `canUserSeeChannel`, the realtime audience)
 * compiled and run as SQL on PGlite, with the REAL registered entity floor
 * (`utils/object-room-floors.ts`), so "a colleague reads the person" is a fact
 * of the fixture and not an assumption.
 *
 * Each conversation is asked as: its owner, a colleague in its space who reads
 * the person, that colleague's AI, a pod admin who is not in the space, a
 * member of another space. Rows hold:
 *   - its owner and its roster read it, bound to a person or not (an unknown
 *     sender, a group chat, a mail thread of several people), and nobody else:
 *     neither reading the person, nor the space it is stamped with, nor being
 *     pod admin opens it;
 *   - a Discord direct message, or a Discord channel whose server is not
 *     recorded, is one of these;
 *   - a Discord server room is its space's, or its record's readers';
 *   - a meeting's transcript is read as the meeting is; one filed on a client is
 *     a conversation;
 *   - the realtime audience is the read rule's.
 *
 * Cannot see: production Postgres.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  return { ...actual, db, getDb: async () => db };
});

import { and, eq, inArray } from "drizzle-orm";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { channels } from "@synap/database/schema";
import type { db as Db } from "@synap/database";
import {
  canUserSeeChannel,
  channelVisibilityWhere,
  listChannelAudienceUserIds,
} from "@synap/database/channel-visibility";
// Registers the entity floor the channel rule follows (as the API does at load).
import { entityReadableWhere } from "../utils/object-room-floors.js";

const OWNER = randomUUID(); // connected the accounts; owns every channel below
const MATE = randomUUID(); // a member of CRM: reads LEAD
const MATE_AI = randomUUID(); // MATE's own AI (an agent user)
const ADMIN = randomUUID(); // a pod admin, a member of the pod-admin space only
const PEER = randomUUID(); // a member of HOME only
const CRM = randomUUID();
const HOME = randomUUID();
const POD_ADMIN = randomUUID();
const PERSON_KIND = randomUUID();
const ROLE_LEAD = randomUUID();

const LEAD = randomUUID(); // pod-wide person, lead in CRM: MATE reads it

/** Private conversations: nobody but OWNER (and a roster) reads one. */
const PRIVATE = {
  "LinkedIn, with a person, no space": randomUUID(),
  "LinkedIn, with a person, in the space": randomUUID(),
  "LinkedIn, unknown sender, no space": randomUUID(),
  "LinkedIn, unknown sender, in the space": randomUUID(),
  "mail, with a person, in the space": randomUUID(),
  "mail thread of several people, no space": randomUUID(),
  "mail thread of several people, in the space": randomUUID(),
  "mail address of the pod, in the space": randomUUID(),
  "Telegram, no account id, in the space": randomUUID(),
  "Discord direct message, in the space": randomUUID(),
  "Discord, server not recorded, in the space": randomUUID(),
  "a transcript filed on a client, in the space": randomUUID(),
  "a transcript filed nowhere, no space": randomUUID(),
} as const;
type PrivateName = keyof typeof PRIVATE;
const PRIVATE_NAMES = Object.keys(PRIVATE) as PrivateName[];

const ROOM = randomUUID(); // a Discord server room in CRM
const HIDDEN = randomUUID(); // a person nobody but OWNER reads
const ROOM_OF_LEAD = randomUUID(); // one in HOME, linked to LEAD
const ROOM_OF_HIDDEN = randomUUID(); // one in CRM, linked to HIDDEN
const ROOM_POD = randomUUID(); // one with no space
const ELSEWHERE = randomUUID(); // a space of its own, for the one below
const ONE_SEAT = randomUUID(); // invited to ELSEWHERE only: no pod_members row
const ONE_SEAT_AI = randomUUID(); // their agent
const NOWHERE = randomUUID(); // an account that joined nothing
const MEETING = randomUUID(); // a meeting kept in HOME: PEER reads it
const SAID_IN_MEETING = randomUUID(); // its transcript, stamped CRM
const SAID_UNFILED = randomUUID(); // a transcript in CRM, on no meeting yet
const ADDED = randomUUID(); // LEAD's conversation, PEER on its roster

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function visibleTo(userId: string): Promise<Set<string>> {
  const rows = await (
    h.db as {
      select: (s: unknown) => {
        from: (t: unknown) => {
          where: (w: unknown) => Promise<Array<{ id: string }>>;
        };
      };
    }
  )
    .select({ id: channels.id })
    .from(channels)
    .where(channelVisibilityWhere(userId));
  return new Set(rows.map((r) => r.id));
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());

  for (const [id, role] of [
    [OWNER, "owner"],
    [MATE, "member"],
    [ADMIN, "member"],
    [PEER, "member"],
  ] as const) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,$3)`,
      [randomUUID(), id, role]
    );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [MATE_AI, "mate-ai@example.test", MATE]
  );
  for (const id of [ONE_SEAT, NOWHERE])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [ONE_SEAT_AI, "one-seat-ai@example.test", ONE_SEAT]
  );
  for (const [id, name, systemSlug] of [
    [CRM, "CRM", null],
    [HOME, "Home", null],
    [ELSEWHERE, "Elsewhere", null],
    [POD_ADMIN, "Pod Admin", "pod-admin"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,$2,$3,$4,'{}'::jsonb)`,
      [id, name, OWNER, systemSlug]
    );
  }
  for (const [ws, user, role] of [
    [CRM, OWNER, "owner"],
    [CRM, MATE, "admin"],
    [ELSEWHERE, ONE_SEAT, "editor"],
    [HOME, OWNER, "owner"],
    [HOME, PEER, "editor"],
    [POD_ADMIN, OWNER, "owner"],
    [POD_ADMIN, ADMIN, "admin"],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), ws, user, role]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id) values
       ($1,'person','Person','kind','system','pod',true,'{}'::jsonb,null),
       ($2,'lead','Lead','role','workspace','workspace',true,'{}'::jsonb,null)`,
    [PERSON_KIND, ROLE_LEAD]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
     values ($1,$2,null,$3,'person','Lea Lead','{}'::jsonb,'{}'::jsonb)`,
    [LEAD, OWNER, PERSON_KIND]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties)
     values ($1,$2,$3,$4,$5,'{}'::jsonb)`,
    [randomUUID(), LEAD, ROLE_LEAD, OWNER, CRM]
  );

  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
     values ($1,$2,null,$3,'person','Hugo Hidden','{}'::jsonb,'{}'::jsonb)`,
    [HIDDEN, OWNER, PERSON_KIND]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
     values ($1,$2,$3,null,'event','Weekly','{}'::jsonb,'{}'::jsonb)`,
    [MEETING, OWNER, HOME]
  );

  const channel = (
    id: string,
    source: string,
    metadata: Record<string, unknown>,
    at: { person?: string; space?: string } = {}
  ) =>
    q(
      `insert into channels (id, user_id, workspace_id, title, channel_type, scope, status,
         context_object_type, context_object_id, external_source, external_id, metadata)
       values ($1,$2,$8,'c','external',$9,'active',$3,$4,$5,$6,$7::jsonb)`,
      [
        id,
        OWNER,
        at.person ? "entity" : null,
        at.person ?? null,
        source,
        `x-${id}`,
        JSON.stringify(metadata),
        at.space ?? null,
        at.space ? "workspace" : "pod",
      ]
    );
  const account = { accountId: "acc-1" };
  const server = { external: { guildId: "123456789012345678" } };
  const p = (name: PrivateName) => PRIVATE[name];
  await channel(p("LinkedIn, with a person, no space"), "linkedin", account, {
    person: LEAD,
  });
  await channel(
    p("LinkedIn, with a person, in the space"),
    "linkedin",
    account,
    { person: LEAD, space: CRM }
  );
  await channel(p("LinkedIn, unknown sender, no space"), "linkedin", account);
  await channel(
    p("LinkedIn, unknown sender, in the space"),
    "linkedin",
    account,
    { space: CRM }
  );
  // A mail thread carries no account id (`land-channel-records.ts`).
  await channel(
    p("mail, with a person, in the space"),
    "gmail",
    {},
    { person: LEAD, space: CRM }
  );
  await channel(p("mail thread of several people, no space"), "gmail", {
    groupChat: true,
  });
  await channel(
    p("mail thread of several people, in the space"),
    "gmail",
    { groupChat: true },
    { space: CRM }
  );
  await channel(
    p("mail address of the pod, in the space"),
    "mailgun",
    {},
    { space: CRM }
  );
  await channel(
    p("Telegram, no account id, in the space"),
    "telegram",
    {},
    { space: CRM }
  );
  await channel(
    p("Discord direct message, in the space"),
    "discord",
    { external: { ...server.external, kind: "dm" } },
    { space: CRM }
  );
  await channel(
    p("Discord, server not recorded, in the space"),
    "discord",
    {},
    { space: CRM }
  );
  await channel(
    p("a transcript filed on a client, in the space"),
    "fireflies",
    {},
    { person: LEAD, space: CRM }
  );
  await channel(p("a transcript filed nowhere, no space"), "fireflies", {});

  await channel(ROOM, "discord", server, { space: CRM });
  await channel(ROOM_OF_LEAD, "discord", server, { person: LEAD, space: HOME });
  await channel(ROOM_OF_HIDDEN, "discord", server, {
    person: HIDDEN,
    space: CRM,
  });
  await channel(ROOM_POD, "discord", server);
  await channel(
    SAID_IN_MEETING,
    "fireflies",
    {},
    { person: MEETING, space: CRM }
  );
  await channel(SAID_UNFILED, "fireflies", {}, { space: CRM });
  await channel(ADDED, "linkedin", account, { person: LEAD });
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1,$2,$3,'human','member')`,
    [randomUUID(), ADDED, PEER]
  );
});

const sees = (channelId: string, userId: string) =>
  canUserSeeChannel(h.db as never, channelId, userId);
const audience = async (channelId: string) =>
  new Set(await listChannelAudienceUserIds(h.db as never, channelId));

describe("an outside conversation is private to whoever has it", () => {
  it("control: the colleague reads the person", async () => {
    const rows = await (
      h.db as {
        select: (s: unknown) => {
          from: (t: unknown) => {
            where: (w: unknown) => Promise<unknown[]>;
          };
        };
      }
    )
      .select({ id: channels.id })
      .from(channels)
      .where(
        and(
          eq(channels.id, PRIVATE["LinkedIn, with a person, no space"]),
          entityReadableWhere(MATE, channels.contextObjectId)
        )
      );
    expect(rows).toHaveLength(1);
  });

  it.each(PRIVATE_NAMES)("%s: its owner reads it", async (name) => {
    expect(await sees(PRIVATE[name], OWNER)).toBe(true);
  });

  it.each(PRIVATE_NAMES)(
    "%s: nobody else reads it, nor hears of it",
    async (name) => {
      for (const [who, id] of [
        ["a colleague, admin of the space", MATE],
        ["the colleague's AI", MATE_AI],
        ["a pod admin", ADMIN],
        ["a member of another space", PEER],
      ] as const)
        expect([who, await sees(PRIVATE[name], id)]).toEqual([who, false]);
      expect(await audience(PRIVATE[name])).toEqual(new Set([OWNER]));
    }
  );

  it("the list door answers as the single one", async () => {
    const private_ = Object.values(PRIVATE);
    const mine = await visibleTo(OWNER);
    expect(private_.every((id) => mine.has(id))).toBe(true);
    for (const id of [MATE, MATE_AI, ADMIN, PEER]) {
      const theirs = await visibleTo(id);
      expect(private_.filter((c) => theirs.has(c))).toEqual([]);
    }
  });

  it("somebody on its roster reads it, and nobody else does", async () => {
    expect(await sees(ADDED, PEER)).toBe(true);
    expect(await audience(ADDED)).toEqual(new Set([OWNER, PEER]));
  });
});

describe("a Discord server room", () => {
  it("on its own: the members of its space read it", async () => {
    expect(await sees(ROOM, MATE)).toBe(true);
    expect(await sees(ROOM, MATE_AI)).toBe(true);
    expect(await sees(ROOM, PEER)).toBe(false);
    expect(await sees(ROOM, ADMIN)).toBe(false);
    expect(await audience(ROOM)).toEqual(new Set([OWNER, MATE, MATE_AI]));
  });

  it("linked to a record: whoever reads the record, whatever the room's space", async () => {
    expect(await sees(ROOM_OF_LEAD, MATE)).toBe(true);
    expect(await sees(ROOM_OF_LEAD, PEER)).toBe(false);
    expect(await sees(ROOM_OF_LEAD, ADMIN)).toBe(false);
    expect(await sees(ROOM_OF_HIDDEN, MATE)).toBe(false);
    expect(await audience(ROOM_OF_HIDDEN)).toEqual(new Set([OWNER]));
  });

  it("with no space and no person: every member of the pod, and nobody else", async () => {
    for (const id of [OWNER, MATE, MATE_AI, ADMIN, PEER])
      expect(await sees(ROOM_POD, id)).toBe(true);
    // A seat in one space, an account that joined nothing.
    for (const id of [ONE_SEAT, ONE_SEAT_AI, NOWHERE])
      expect(await sees(ROOM_POD, id)).toBe(false);
    expect(await audience(ROOM_POD)).toEqual(
      new Set([OWNER, MATE, MATE_AI, ADMIN, PEER])
    );
  });
});

describe("a meeting's transcript is read as the meeting is", () => {
  it("the same through a relational read, which renames the columns", async () => {
    const asked = [
      SAID_IN_MEETING,
      PRIVATE["a transcript filed on a client, in the space"],
    ];
    const read = async (userId: string) =>
      (
        await (h.db as typeof Db).query.channels.findMany({
          where: and(
            inArray(channels.id, asked),
            channelVisibilityWhere(userId)
          ),
          columns: { id: true },
        })
      ).map((c) => c.id);
    expect(await read(PEER)).toEqual([SAID_IN_MEETING]);
    expect(await read(MATE)).toEqual([]);
  });

  it("filed on a meeting: whoever reads the meeting, and not its space", async () => {
    expect(await sees(SAID_IN_MEETING, PEER)).toBe(true);
    expect(await sees(SAID_IN_MEETING, MATE)).toBe(false);
    expect(await sees(SAID_IN_MEETING, ADMIN)).toBe(false);
    expect(await audience(SAID_IN_MEETING)).toEqual(new Set([OWNER, PEER]));
  });

  it("not filed yet: the members of its space", async () => {
    expect(await sees(SAID_UNFILED, MATE)).toBe(true);
    expect(await sees(SAID_UNFILED, PEER)).toBe(false);
    expect(await sees(SAID_UNFILED, ADMIN)).toBe(false);
  });
});
