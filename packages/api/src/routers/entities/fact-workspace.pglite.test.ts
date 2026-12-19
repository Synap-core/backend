/**
 * THE SPACE AN ENTITY'S FACT NAMES (finding #2126): one rule
 * (`entityFactWorkspaceId`: the row's space, else its home, else the lens),
 * applied by every entity door. Live: a pod-wide record homed in Builder had
 * its create stamped Builder and its next update stamped NULL (the caller's
 * lens), so Builder's timeline missed the update.
 *
 * Through the REAL doors on PGlite, with the REAL event rows: the repository
 * echo (create, update) and the audit row (delete, restore) are appended to
 * the PGlite `events` table by the real `EventRepository`, and read back
 * through THE event read rule with a SPACE lens (`eventVisibleWhere`), as a
 * space-scoped events read does, by a member who is not the writer.
 *
 * NEGATIVE CONTROL: stamp each door's fact with its old choice (the caller's
 * lens on create and update, the row's own space on delete and restore) and
 * the homed rows go red: every fact names no space, the space read shows
 * none of them.
 *
 * Stubbed: the gate (granted), and the delivery after commit (the row stays
 * owed, so its payload can be read).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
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
  // The postgres.js surface the event writers use, over PGlite: `unsafe`
  // (`EventRepository`) and the tagged form.
  const rowsOf = async (text: string, params: unknown[]) =>
    (await client.query(text, params)).rows;
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) =>
      rowsOf(
        strings.reduce(
          (a, s, i) => a + s + (i < values.length ? `$${i + 1}` : ""),
          ""
        ),
        values
      ),
    { unsafe: (text: string, params: unknown[] = []) => rowsOf(text, params) }
  );
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    sql,
    getDb: async () => db,
    eventRepository: new EventRepository(sql),
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    emitSideEffects: async () => undefined,
    getBoss: () => ({ send: async () => null }),
    // Delivered after commit on a pod; here the row stays owed to be read.
    dispatchOwed: async () => 0,
  };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../../utils/property-relation-sync.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  syncPropertyToRelations: async () => undefined,
}));

import { and, eq, like } from "drizzle-orm";
import { db } from "@synap/database";
import { events } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { eventVisibleWhere } from "../../access/event-visibility.js";
import { entitiesRouter } from "../entities.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "11111111-1111-4111-8111-111111111111";
/** A member of the home space who never wrote: reads it through the space. */
const MEMBER = "66666666-6666-4666-8666-666666666666";
const HOME = "44444444-4444-4444-8444-444444444444";
const LENS = "33333333-3333-4333-8333-333333333333";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const caller = (workspaceId: string | null) =>
  entitiesRouter.createCaller({
    db: undefined,
    authenticated: true,
    userId: USER,
    workspaceId,
  } as never);

/** Each `.completed` fact of the entity, oldest first: type → its space. */
async function factSpaces(id: string) {
  return q<{ type: string; workspace_id: string | null }>(
    `select type, workspace_id from events
      where subject_id = $1 and type like 'entity.%.completed'
      order by timestamp`,
    [id]
  );
}

/** The owed facts' spaces (what the fan-out and the trigger hop route on). */
async function owedSpaces(id: string) {
  return q<{ type: string; ws: string | null }>(
    `select type, workspace_id as ws from event_outbox
      where subject_key = $1 order by created_at`,
    [`entity:${id}`]
  );
}

/** THE event read rule with a SPACE lens, as a space-scoped read asks it. */
async function spaceTimeline(id: string, space?: string) {
  const rows = await (db as any)
    .select({ type: events.type })
    .from(events)
    .where(
      and(
        eq(events.subjectId, id),
        like(events.type, "entity.%.completed"),
        eventVisibleWhere({
          userId: MEMBER,
          roster: false,
          ...(space ? { lens: space } : {}),
        })
      )
    )
    .orderBy(events.timestamp);
  return (rows as Array<{ type: string }>).map((r) => r.type);
}

const FOUR = [
  "entity.create.completed",
  "entity.update.completed",
  "entity.delete.completed",
  "entity.restore.completed",
];

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await q(`insert into users (id, email) values ($1, 'owner@x.test')`, [USER]);
  await q(`insert into users (id, email) values ($1, 'member@x.test')`, [
    MEMBER,
  ]);
  for (const ws of [HOME, LENS]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [ws, ws.slice(0, 8), USER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, USER]
    );
  }
  for (const ws of [HOME, LENS]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'viewer')`,
      [randomUUID(), ws, MEMBER]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(),'note','Note','kind','system','pod',null,true,'{}'::jsonb)`
  );
}, 120_000);

describe("one rule: a pod-wide record homed in a space names its home on every fact", () => {
  it("create, update, delete and restore, from NO lens: all four name the home, and the space's timeline shows all four", async () => {
    const created = (await caller(null).create({
      profileSlug: "note",
      title: `Homed ${randomUUID()}`,
      homeWorkspaceId: HOME,
    } as never)) as { id: string };
    const id = created.id;
    const [row] = await q<{
      workspace_id: string | null;
      home_workspace_id: string | null;
    }>(`select workspace_id, home_workspace_id from entities where id = $1`, [
      id,
    ]);
    // The case: pod-wide, filed for HOME.
    expect(row).toEqual({ workspace_id: null, home_workspace_id: HOME });

    await caller(null).update({ id, title: "Renamed" } as never);
    await caller(null).delete({ id } as never);
    await caller(null).restore({ id } as never);

    expect(await factSpaces(id)).toEqual(
      FOUR.map((type) => ({ type, workspace_id: HOME }))
    );
    expect(await owedSpaces(id)).toEqual(
      FOUR.map((type) => ({ type, ws: HOME }))
    );
    expect(await spaceTimeline(id, HOME)).toEqual(FOUR);
  });

  it("from ANOTHER space's lens: still the home, never the lens", async () => {
    const created = (await caller(LENS).create({
      profileSlug: "note",
      title: `Homed elsewhere ${randomUUID()}`,
      homeWorkspaceId: HOME,
    } as never)) as { id: string };
    const id = created.id;
    await caller(LENS).update({ id, title: "Renamed" } as never);
    await caller(LENS).delete({ id } as never);
    await caller(LENS).restore({ id } as never);

    expect((await factSpaces(id)).map((r) => r.workspace_id)).toEqual([
      HOME,
      HOME,
      HOME,
      HOME,
    ]);
    expect(await spaceTimeline(id, HOME)).toEqual(FOUR);
    expect(await spaceTimeline(id, LENS)).toEqual([]);
  });

  it("an OWNER-ONLY record (pod-wide, no home: `global: true`) written from a space's lens: its four facts name NO space, and that space's members read none of them; the trigger hop still routes on the lens", async () => {
    const created = (await caller(LENS).create({
      profileSlug: "note",
      title: `Owner only ${randomUUID()}`,
      global: true,
    } as never)) as { id: string };
    const id = created.id;
    const [row] = await q<{
      workspace_id: string | null;
      home_workspace_id: string | null;
    }>(`select workspace_id, home_workspace_id from entities where id = $1`, [
      id,
    ]);
    expect(row).toEqual({ workspace_id: null, home_workspace_id: null });
    await caller(LENS).update({ id, title: "Renamed" } as never);
    await caller(LENS).delete({ id } as never);
    await caller(LENS).restore({ id } as never);

    expect(await factSpaces(id)).toEqual(
      FOUR.map((type) => ({ type, workspace_id: null }))
    );
    expect(await owedSpaces(id)).toEqual(
      FOUR.map((type) => ({ type, ws: null }))
    );
    // A member of the lens space, with or without the lens: nothing.
    expect(await spaceTimeline(id, LENS)).toEqual([]);
    expect(await spaceTimeline(id)).toEqual([]);
    // The route rides apart from the read floor: create and update route on
    // the lens (as before), delete and restore on nothing (as before).
    const routes = await q<{ type: string; route: string | null }>(
      `select type, payload->>'routeWorkspaceId' as route from event_outbox
        where subject_key = $1 order by created_at`,
      [`entity:${id}`]
    );
    expect(routes).toEqual([
      { type: FOUR[0], route: LENS },
      { type: FOUR[1], route: LENS },
      { type: FOUR[2], route: null },
      { type: FOUR[3], route: null },
    ]);
  });

  it("an update that files the record for a space names that new home", async () => {
    const created = (await caller(null).create({
      profileSlug: "note",
      title: `Unhomed ${randomUUID()}`,
    } as never)) as { id: string };
    const id = created.id;
    await caller(null).update({ id, homeWorkspaceId: HOME } as never);
    const facts = await factSpaces(id);
    expect(facts.at(-1)).toEqual({
      type: "entity.update.completed",
      workspace_id: HOME,
    });
  });
});
