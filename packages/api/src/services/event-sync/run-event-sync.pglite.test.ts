/**
 * An event is published where its readers are, on PGlite with every real table:
 * which events a Discord tool publishes, and what of each, read off the outbox
 * (`channel_egress`) and the announcements the run writes. The space's events
 * are held to the entity read floor itself, for each of its people.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  db: null as unknown,
  exec: null as unknown as (statement: string) => Promise<unknown>,
  announced: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  const db = drizzle(client, { schema });
  h.db = db;
  h.exec = (statement) => client.exec(statement);
  return {
    ...actual,
    db,
    getDb: async () => db,
    // The real helper holds its own client: the same insert, on this database.
    enqueueChannelEgress: async (
      input: typeof schema.channelEgress.$inferInsert
    ) => {
      const [row] = await db
        .insert(schema.channelEgress)
        .values(input)
        .returning({ id: schema.channelEgress.id });
      return { id: row!.id };
    },
    ensureExternalChannel: async () => ({ channelId: "ch", created: false }),
    insertChannelMessage: async (message: { content: string }) => {
      h.announced.push(message.content);
      return {};
    },
  };
});

import { eq } from "drizzle-orm";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { runEventSync } from "./run-event-sync.js";

const db = () => h.db as PgliteDatabase<typeof schema>;

const ANNA = "user-anna";
const BEN = "user-ben";
const TEAM = randomUUID();
const OTHER = randomUUID();
const OPEN = randomUUID();
const TOOL = randomUUID();

const START = new Date(Date.now() + 5 * 86_400_000).toISOString();
const DETAILS = {
  startDate: START,
  location: "12 Harbour Street",
  description: "Bring the printed plan",
  calendarLink: "https://meet.example.com/abc",
};

type Row = Partial<typeof schema.entities.$inferInsert>;

/** Anna's event, made by hand, in no space unless `over` says so. */
async function event(title: string, over: Row = {}): Promise<string> {
  const id = randomUUID();
  await db()
    .insert(schema.entities)
    .values({
      id,
      userId: ANNA,
      type: "event",
      title,
      createdByKind: "human",
      ...over,
      properties: { ...DETAILS, ...((over.properties as object) ?? {}) },
    });
  return id;
}

/** Anna's Discord tool. */
async function tool(
  workspaceId: string | null,
  eventSync: Record<string, unknown> = {}
) {
  await db()
    .insert(schema.tools)
    .values({
      id: TOOL,
      name: "discord",
      createdBy: ANNA,
      workspaceId,
      metadata: { discord: { eventSync: { enabled: true, ...eventSync } } },
    } as typeof schema.tools.$inferInsert);
}

const sent = async () =>
  (await db().select().from(schema.channelEgress)).map((r) => r.payload);
const names = async () => (await sent()).map((p) => p.name).sort();

async function syncedMap() {
  const [row] = await db()
    .select({ metadata: schema.tools.metadata })
    .from(schema.tools)
    .where(eq(schema.tools.id, TOOL));
  const metadata = row!.metadata as {
    discord: { eventSync: { synced?: Record<string, string> } };
  };
  return metadata.discord.eventSync.synced;
}

beforeAll(async () => {
  await h.exec(pgliteAllTablesDdl());
  for (const id of [ANNA, BEN]) {
    await h.exec(
      `insert into users (id, email, user_type) values ('${id}', '${id}@example.com', 'human')`
    );
  }
  for (const [id, owner, settings] of [
    [TEAM, ANNA, "{}"],
    [OTHER, ANNA, "{}"],
    [OPEN, BEN, '{"workspaceVisibility":"pod_visible"}'],
  ]) {
    await h.exec(
      `insert into workspaces (id, owner_id, name, settings) values ('${id}', '${owner}', 'Space', '${settings}')`
    );
  }
  for (const [space, user, role] of [
    [TEAM, ANNA, "owner"],
    [TEAM, BEN, "editor"],
    [OTHER, ANNA, "owner"],
    [OPEN, BEN, "owner"],
  ]) {
    await h.exec(
      `insert into workspace_members (workspace_id, user_id, role) values ('${space}', '${user}', '${role}')`
    );
  }
}, 120_000);

beforeEach(async () => {
  h.announced.length = 0;
  await h.exec(
    "truncate entities, entity_external_links, tools, channel_egress"
  );
});

describe("a tool in a space", () => {
  it("publishes the space's events, in full", async () => {
    await tool(TEAM);
    await event("Stamped", { workspaceId: TEAM });
    await event("Filed", { homeWorkspaceId: TEAM, userId: BEN });
    await runEventSync(TEAM);
    expect(await names()).toEqual(["Filed", "Stamped"]);
    for (const p of await sent()) {
      expect(p.location).toBe(DETAILS.calendarLink);
      expect(p.description).toBe(
        `${DETAILS.description}\n\nLocation: ${DETAILS.location}`
      );
      expect(p.startTime).toBe(START);
    }
  });

  it("publishes exactly what every member reads, never what its owner alone reads", async () => {
    await tool(TEAM);
    await event("Stamped", { workspaceId: TEAM });
    await event("Filed", { homeWorkspaceId: TEAM });
    await event("Anna's alone");
    await event("Ben's alone", { userId: BEN });
    const readBy = async (person: string) =>
      (
        await db()
          .select({ title: schema.entities.title })
          .from(schema.entities)
          .where(entityReadVisibleWhere(person))
      ).map((r) => r.title);
    const anna = await readBy(ANNA);
    const ben = await readBy(BEN);
    // Each owner reads their own: the floor is not merely empty for them.
    expect(anna).toContain("Anna's alone");
    expect(ben).toContain("Ben's alone");
    const byEverybody = anna.filter((title) => ben.includes(title)).sort();
    expect(byEverybody).toEqual(["Filed", "Stamped"]);
    await runEventSync(TEAM);
    expect(await names()).toEqual(byEverybody);
  });

  it("does not publish the tool owner's event kept in no space", async () => {
    await tool(TEAM);
    await event("Own");
    await runEventSync(TEAM);
    expect(await names()).toEqual([]);
  });

  it("does not publish a colleague's event kept in no space", async () => {
    await tool(TEAM);
    await event("Colleague's", { userId: BEN });
    await runEventSync(TEAM);
    expect(await names()).toEqual([]);
  });

  it("does not publish a deleted event", async () => {
    await tool(TEAM);
    await event("Deleted", { workspaceId: TEAM, deletedAt: new Date() });
    await runEventSync(TEAM);
    expect(await names()).toEqual([]);
  });

  it("does not publish the events of another space", async () => {
    await tool(TEAM);
    await event("Elsewhere", { workspaceId: OTHER });
    await event("Filed elsewhere", { homeWorkspaceId: OTHER });
    await event("Open space", { workspaceId: OPEN });
    await runEventSync(TEAM);
    expect(await names()).toEqual([]);
  });
});

describe("what of an event is published", () => {
  const cases: Array<{ name: string; over: Row; linked?: boolean }> = [
    { name: "a named source", over: { properties: { source: "google" } } },
    { name: "an external link", over: {}, linked: true },
    { name: "a system author", over: { createdByKind: "system" } },
    { name: "an agent author", over: { agentUserId: "agent-1" } },
    { name: "a request", over: { sourceProposalId: randomUUID() } },
    { name: "no known author", over: { createdByKind: null } },
  ];
  it.each(cases)(
    "title, time and place only: $name",
    async ({ over, linked }) => {
      await tool(TEAM, { announceChannelId: "123" });
      const entityId = await event("Appointment", {
        workspaceId: TEAM,
        ...over,
      });
      if (linked) {
        await db().insert(schema.entityExternalLinks).values({
          entityId,
          provider: "google",
          externalId: "g-1",
          nangoConnectionId: "c-1",
        });
      }
      await runEventSync(TEAM);
      expect(await sent()).toEqual([
        {
          name: "Appointment",
          startTime: START,
          endTime: new Date(Date.parse(START) + 3_600_000).toISOString(),
          location: DETAILS.location,
        },
      ]);
      expect(h.announced).toHaveLength(1);
      expect(h.announced[0]).toContain(DETAILS.location);
      expect(h.announced[0]).not.toContain(DETAILS.calendarLink);
    }
  );

  it("a place that holds a link is not a place", async () => {
    await tool(TEAM);
    await event("Appointment", {
      workspaceId: TEAM,
      properties: { source: "google", location: "Room 5 https://x.example/1" },
    });
    await runEventSync(TEAM);
    expect((await sent()).map((p) => p.location)).toEqual(["Appointment"]);
  });
});

describe("a tool in no space", () => {
  it("publishes the events of a space open to the pod, no others", async () => {
    await tool(null);
    await event("Open", { workspaceId: OPEN, userId: BEN });
    await event("Closed", { workspaceId: TEAM });
    await event("Filed for the open space", { homeWorkspaceId: OPEN });
    await event("Own");
    await event("Colleague's", { userId: BEN });
    await event("Deleted", { workspaceId: OPEN, deletedAt: new Date() });
    await runEventSync();
    expect(await names()).toEqual(["Open"]);
  });
});

describe("the map of published events", () => {
  it("keeps the entry of every upcoming event, sends nothing for it, and drops a past one", async () => {
    const own = await event("Own");
    const deleted = await event("Deleted", {
      workspaceId: TEAM,
      deletedAt: new Date(),
    });
    const past = await event("Past", {
      workspaceId: TEAM,
      properties: {
        startDate: new Date(Date.now() - 86_400_000).toISOString(),
      },
    });
    await tool(TEAM, {
      synced: {
        [`synap_event:${own}`]: "e1",
        [`deadline:${deleted}`]: "e2",
        [`synap_event:${past}`]: "e3",
        "google_calendar:legacy": "e4",
      },
    });
    await runEventSync(TEAM);
    expect(await sent()).toEqual([]);
    expect(await syncedMap()).toEqual({
      [`synap_event:${own}`]: "e1",
      [`deadline:${deleted}`]: "e2",
    });
  });
});
