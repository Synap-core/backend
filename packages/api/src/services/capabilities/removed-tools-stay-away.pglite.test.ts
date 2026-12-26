/**
 * What a person switched off or removed of the built-in tools stays so through
 * every start and update.
 *
 * Every start with a tool missing or changed made the removed ones again and
 * switched every one on.
 *
 * Real: the seeder and the creation door it uses, the skills router's delete,
 * the pod role reader, the schema on PGlite. Recorded: the notice.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const told = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init() {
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
  const held = new Map<string, Promise<unknown>>();
  return {
    ...actual,
    db,
    getDb: async () => db,
    withAdvisoryLock: (k1: string, k2: string, fn: () => Promise<unknown>) => {
      const key = `${k1}/${k2}`;
      const run = (held.get(key) ?? Promise.resolve()).then(fn);
      held.set(
        key,
        run.catch(() => undefined)
      );
      return run;
    },
  };
});
vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock(
  "../../notifications/NotificationService.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    NotificationService: {
      create: async (input: Record<string, unknown>) => {
        told.push(input);
        return "n";
      },
    },
  })
);

/** The presence gate has its own suite: here, whether it is asked, and heard. */
const presence = vi.hoisted(() => ({ asked: [] as string[], refuse: false }));
vi.mock("../presence/gate.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  passPresenceForAction: async (input: { path: string }) => {
    presence.asked.push(input.path);
    if (presence.refuse) {
      const { TRPCError } = await import("@trpc/server");
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "presence" });
    }
    return { verdict: { method: "passkey" }, pass: null };
  },
}));

import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../__tests__/pglite-ddl.js";
import { seedForOwner } from "../seed-for-owner.js";
import { SYNAP_CORE_DEFINITION } from "./ensure-synap-core.js";
import { capabilitiesRouter } from "../../routers/capabilities.js";
import { router } from "../../trpc.js";
import { skillsRouter } from "../../routers/skills.js";
import { readSeededTools } from "./built-in-tools-seeded.js";

const PERSON = randomUUID();
const WS = randomUUID();
const SLUG = "clients";
const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const verbs = async () =>
  (
    await q<{ name: string }>(
      `select name from skills where workspace_id is null and kind = 'builtin' order by name`
    )
  ).map((r) => r.name);
/** What the owner's seed writes: the Pod Admin space and its owner. */
async function anOwnerExists() {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Pod Admin',$2,'pod-admin','{"systemSlug":"pod-admin"}'::jsonb)`,
    [id, PERSON]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), id, PERSON]
  );
}

beforeEach(async () => {
  await h.client!.exec(`drop schema public cascade; create schema public;`);
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    PERSON,
    `${PERSON}@x.test`,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,'Clients',$2,$3,$4::jsonb)`,
    [
      WS,
      PERSON,
      SLUG,
      JSON.stringify({
        template: { slug: SLUG, version: null, state: "building", at: "t0" },
      }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, PERSON]
  );
  // The intents the migrations declare: a verb names one, and `send_message`
  // carries the input `messaging.send` is mapped from (0369).
  for (const intent of new Set(
    SYNAP_CORE_DEFINITION.skills.flatMap((v) => (v.intent ? [v.intent] : []))
  ))
    await q(
      `insert into capability_intents (slug, effect, statement, input_schema) values ($1,'read',$1,$2::jsonb)`,
      [
        intent,
        intent === "send_message"
          ? JSON.stringify({
              type: "object",
              properties: { to: {}, text: {}, subject: {} },
            })
          : null,
      ]
    );
});

/** What a start runs, under its lock. */
const start = seedForOwner;
const ALL = SYNAP_CORE_DEFINITION.skills.map((s) => s.name).sort();
const without = (...gone: string[]) => ALL.filter((n) => !gone.includes(n));
const approved = async (name: string) =>
  (
    await q<{ approved: boolean }>(
      `select approved from skills where name = $1`,
      [name]
    )
  )[0]?.approved;
/** Makes the next seed run: one tool's stored text is not the software's. */
const changed = (name: string) =>
  q(`update skills set description = 'old text' where name = $1`, [name]);
/** Through the door a person uses. */
async function remove(name: string) {
  const [row] = await q<{ id: string }>(
    `select id from skills where name = $1`,
    [name]
  );
  await skillsRouter
    .createCaller({
      db: h.db,
      authenticated: true,
      userId: PERSON,
    } as never)
    .delete({ id: row!.id });
}
/** As a pod had them before the list existed. */
const beforeTheList = () =>
  q(`update capabilities set metadata = metadata - 'seededTools'`);

describe("the built-in tools a person switched off or removed", () => {
  beforeEach(async () => {
    told.length = 0;
    await anOwnerExists();
    await start();
    expect(await verbs()).toEqual(ALL);
  });

  it("a new pod's first seed tells nobody, and keeps the list", async () => {
    expect(told).toEqual([]);
    expect(await readSeededTools()).toEqual({
      ever: ALL,
      removed: [],
      own: [],
    });
  });

  it("switched off: a new text arrives, the switch stays; one that is on stays on", async () => {
    await q(`update skills set approved = false where name = 'entity.query'`);
    await changed("entity.query");
    await changed("channel.create");
    await start();
    const [row] = await q<{ description: string }>(
      `select description from skills where name = 'entity.query'`
    );
    expect(row!.description).not.toBe("old text");
    expect(await approved("entity.query")).toBe(false);
    expect(await approved("channel.create")).toBe(true);
  });

  it("removed: it stays away through every start, and a new tool still comes", async () => {
    await remove("entity.query");
    // Ready without it: the start does not go on looking.
    expect(await start()).toBe(true);
    await changed("channel.create");
    await Promise.all([start(), start()]);
    expect(await verbs()).toEqual(without("entity.query"));

    // As if this version were the first to bring `channel.create`.
    await q(`delete from skills where name = 'channel.create'`);
    await q(
      `update capabilities set metadata = jsonb_set(metadata, '{seededTools,ever}', (metadata #> '{seededTools,ever}') - 'channel.create')`
    );
    await start();
    expect(await verbs()).toEqual(without("entity.query"));
    expect(await approved("channel.create")).toBe(true);
    expect(told).toEqual([]);
  });

  describe("removed, then an older version of the software made it again", () => {
    /** The row as the older version makes it, on. */
    async function madeAgain() {
      const [kept] = await q<{ row: unknown }>(
        `select to_jsonb(s) as row from skills s where name = 'entity.query'`
      );
      await remove("entity.query");
      await q(
        `insert into skills select * from jsonb_populate_record(null::skills, $1::jsonb || jsonb_build_object('approved', true, 'created_at', now(), 'updated_at', now()))`,
        [JSON.stringify(kept!.row)]
      );
    }

    it("untouched: switched off, never deleted, and said once", async () => {
      await madeAgain();
      expect(await start()).toBe(true);
      expect(await verbs()).toEqual(ALL);
      expect(await approved("entity.query")).toBe(false);
      expect(told).toHaveLength(1);
      expect(told[0]!.data).toEqual({
        summary: expect.stringContaining("now switched off: entity.query"),
      });
      // It is there now: the person's own switch holds from here on.
      await q(`update skills set approved = true where name = 'entity.query'`);
      await start();
      expect(await approved("entity.query")).toBe(true);
      expect(told).toHaveLength(1);
    });

    it("changed by a person since: their text and their switch stay, through later starts too", async () => {
      await madeAgain();
      await q(
        `update skills set description = 'my own words', updated_at = now() + interval '1 hour' where name = 'entity.query'`
      );
      await start();
      await changed("channel.create");
      await start();
      const [row] = await q(
        `select description, approved from skills where name = 'entity.query'`
      );
      expect(row).toEqual({ description: "my own words", approved: true });
      expect(told).toHaveLength(1);
      expect(told[0]!.data).toEqual({
        summary: expect.stringContaining("left as it is: entity.query"),
      });
    });
  });

  describe("put back by a pod admin", () => {
    /** Every such write of a skill fails, until the trigger is dropped. */
    const failing = async (event: string, when: string) => {
      await q(
        `create or replace function stop_it() returns trigger language plpgsql as $$ begin raise exception 'stopped'; end $$`
      );
      await q(
        `create trigger stops ${event} for each row when (${when}) execute function stop_it()`
      );
    };
    const as = (userId: string) =>
      router({ capabilities: capabilitiesRouter }).createCaller({
        db: h.db,
        authenticated: true,
        userId,
      } as never);

    it("one removed tool, on; the others stay away; and it stays", async () => {
      await remove("entity.query");
      await remove("channel.create");
      await start();
      expect(await as(PERSON).capabilities.removedBuiltIns()).toEqual({
        tools: ["channel.create", "entity.query"],
      });
      await as(PERSON).capabilities.putBackBuiltIn({ name: "entity.query" });
      await start();
      expect(await verbs()).toEqual(without("channel.create"));
      expect(await approved("entity.query")).toBe(true);
      expect(await as(PERSON).capabilities.removedBuiltIns()).toEqual({
        tools: ["channel.create"],
      });
      expect(told).toEqual([]);
    });

    it("asks for the person's presence, like turning a tool on", async () => {
      await remove("entity.query");
      presence.asked.length = 0;
      presence.refuse = true;
      try {
        await expect(
          as(PERSON).capabilities.putBackBuiltIn({ name: "entity.query" })
        ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      } finally {
        presence.refuse = false;
      }
      expect(presence.asked).toEqual(["capabilities.putBackBuiltIn"]);
      expect(await verbs()).toEqual(without("entity.query"));
    });

    it("a seed that stops: it says so, and the tool stays removed, through a start too", async () => {
      await remove("entity.query");
      await failing("before insert on skills", "true");
      try {
        await expect(
          as(PERSON).capabilities.putBackBuiltIn({ name: "entity.query" })
        ).rejects.toMatchObject({
          code: "CONFLICT",
          message: expect.stringContaining("could not be put back"),
        });
      } finally {
        await q(`drop trigger stops on skills`);
      }
      expect((await readSeededTools())?.removed).toEqual(["entity.query"]);
      await start();
      expect(await verbs()).toEqual(without("entity.query"));
    });

    it("a seed that made it and could not switch it on is never answered as done", async () => {
      await remove("entity.query");
      // Its own switch alone: the seed also writes the tools that are on.
      await failing(
        "before update on skills",
        "new.name = 'entity.query' and new.approved"
      );
      try {
        await expect(
          as(PERSON).capabilities.putBackBuiltIn({ name: "entity.query" })
        ).rejects.toMatchObject({
          code: "CONFLICT",
          message: expect.stringContaining("is back, but not switched on"),
        });
      } finally {
        await q(`drop trigger stops on skills`);
      }
      expect(await approved("entity.query")).toBe(false);
      await start();
      expect(await approved("entity.query")).toBe(false);
    });

    it("not a removed one, or not a pod admin: refused, nothing changed", async () => {
      await remove("entity.query");
      await expect(
        as(PERSON).capabilities.putBackBuiltIn({ name: "channel.create" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const other = randomUUID();
      await q(
        `insert into users (id, email, user_type) values ($1,'other@x.test','human')`,
        [other]
      );
      await expect(
        as(other).capabilities.putBackBuiltIn({ name: "entity.query" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        as(other).capabilities.removedBuiltIns()
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await verbs()).toEqual(without("entity.query"));
    });
  });

  it("a pod from before the list: a missing tool comes back once, its admins are told by name, and it stays away after the next removal", async () => {
    const other = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1,'second@x.test','human')`,
      [other]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) select $1, id, $2, 'admin' from workspaces where system_slug = 'pod-admin'`,
      [randomUUID(), other]
    );
    await beforeTheList();
    await q(`delete from skills where name = 'entity.query'`);
    await start();
    expect(await verbs()).toEqual(ALL);
    // Every admin, each once: the starts after it say nothing.
    await start();
    await changed("channel.create");
    await start();
    expect(told.map((n) => n.userId).sort()).toEqual([PERSON, other].sort());
    for (const notice of told)
      expect(notice).toMatchObject({
        type: "system.built_in_tools",
        sourceType: "system",
        data: {
          summary:
            "Added with this update: entity.query. Switch off or remove what you do not want.",
        },
      });
    await remove("entity.query");
    await start();
    expect(await verbs()).toEqual(without("entity.query"));
    expect(told).toHaveLength(2);
  });

  it("a pod from before the list with nothing missing: the list is written, nobody is told", async () => {
    await beforeTheList();
    await start();
    expect(await readSeededTools()).toEqual({
      ever: ALL,
      removed: [],
      own: [],
    });
    expect(told).toEqual([]);
  });
});
