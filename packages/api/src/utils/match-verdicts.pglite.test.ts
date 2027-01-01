/**
 * One verdict for a matched record, with the API's real read floor and the one
 * write rule (`rowWriteRefusal`), on PGlite:
 *  - none: a record the person may not read; they get their own;
 *  - held: one they read but may not change (a Viewer, a Member who asks
 *    first): it is the match, nothing is written on it, nothing is made;
 *  - own: one they may change (their own, an Editor's space).
 * Driven through `matchVerdicts` and through the REAL upsert (the import door).
 *
 * NEGATIVE CONTROLS: answer `own` for every readable record (no role) and the
 * Viewer and Member cases fail; drop `ownLinked` and the hidden-but-linked
 * case fails; skip `none` holders in no way (take every holder) and the
 * private-record cases fail.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  class EventRepository {
    append = async () => undefined;
  }
  return {
    ...actual,
    db,
    getDb: async () => db,
    EventRepository,
    eventRepository: new EventRepository(),
  };
});

import {
  EntityUpsertService,
  eventRepository,
  matchVerdicts,
  registerIdentitySignals,
  runWithGrant,
  db as pgDb,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
// The API's entity floors, as a running pod registers them.
import "./object-room-floors.js";
import { findMatch } from "../services/event-sync/connection-sync.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const ANA = randomUUID();
const BEN = randomUUID();
const VIEWED = randomUUID();
const ASKED = randomUUID();
const EDITED = randomUUID();

async function person(
  owner: string,
  workspaceId: string | null,
  email: string
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, system_data, version)
     values ($1,$2,$3,'person','Lea Martin',$4::jsonb,'{}'::jsonb,1)`,
    [id, owner, workspaceId, JSON.stringify({ email })]
  );
  await registerIdentitySignals(pgDb as never, id, [
    { type: "email", value: email },
  ]);
  return id;
}

const upsertAs = (userId: string, email: string, connectionId?: string) =>
  new EntityUpsertService(pgDb as never, eventRepository as never).upsert({
    profileSlug: "person",
    title: "Lea Martin",
    properties: { email },
    source: "linkedin",
    externalId: email,
    signals: [{ type: "email", value: email }],
    workspaceId: null,
    userId,
    provenance: { createdByKind: "system", createdByUserId: userId },
    ...(connectionId ? { connectionId } : {}),
  });

const recordsOf = (owner: string) =>
  q<{ id: string }>(`select id from entities where user_id = $1`, [owner]);
const linksOn = (id: string) =>
  q(`select 1 from entity_external_links where entity_id = $1`, [id]);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The signal index as the baseline declares it (one row per record, 0611).
  await h.client!.exec(
    `CREATE UNIQUE INDEX "entity_identity_signals_type_value_entity_idx" ON "entity_identity_signals" ("signal_type", "signal_value", "entity_id")`
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, is_active, scope, entity_scope)
     values ($1, 'person', 'Person', 'kind', true, 'system', 'pod')`,
    [randomUUID()]
  );
  for (const id of [ANA, BEN]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@example.test`]
    );
  }
  for (const [space, role] of [
    [VIEWED, "viewer"],
    [ASKED, "member"],
    [EDITED, "editor"],
  ] as const) {
    await q(`insert into workspaces (id, name, owner_id) values ($1, $2, $3)`, [
      space,
      role,
      BEN,
    ]);
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner'), ($1, $3, $4)`,
      [space, BEN, ANA, role]
    );
  }
}, 120_000);

describe("matchVerdicts", () => {
  it("answers none, held or own by what the person may read and change", async () => {
    const hidden = await person(BEN, null, "v-hidden@example.test");
    const viewed = await person(BEN, VIEWED, "v-viewed@example.test");
    const asked = await person(BEN, ASKED, "v-asked@example.test");
    const edited = await person(BEN, EDITED, "v-edited@example.test");
    const mine = await person(ANA, null, "v-mine@example.test");
    const v = await matchVerdicts(pgDb as never, ANA, [
      hidden,
      viewed,
      asked,
      edited,
      mine,
    ]);
    expect(Object.fromEntries(v)).toEqual({
      [hidden]: "none",
      [viewed]: "held",
      [asked]: "held",
      [edited]: "own",
      [mine]: "own",
    });
  });

  it("a record they may not read that carries their own link is held", async () => {
    const hidden = await person(BEN, null, "v-linked@example.test");
    const v = await matchVerdicts(pgDb as never, ANA, [hidden], {
      ownLinked: new Set([hidden]),
    });
    expect(v.get(hidden)).toBe("held");
  });
});

/** A key held to these permissions, wherever its person goes. */
const keyWith = (...permissions: string[]) => ({
  scopes: [{ permissions }],
  clientId: null,
});

describe("an agent changes what its person and its key's grant both allow", () => {
  it("a key that may not write contacts: the record is held, nothing is written", async () => {
    const theirs = await person(ANA, null, "g-read@example.test");
    const before = (await recordsOf(ANA)).length;
    const out = await runWithGrant(keyWith("entity.person.read"), () =>
      upsertAs(ANA, "g-read@example.test")
    );
    expect(out).toMatchObject({ action: "held", changed: false });
    expect(out.entity.id).toBe(theirs);
    expect(await recordsOf(ANA)).toHaveLength(before);
    expect(await linksOn(theirs)).toEqual([]);
  });

  it("the same key allowed to update contacts: its own", async () => {
    const mine = await person(ANA, null, "g-write@example.test");
    const v = await runWithGrant(
      keyWith("entity.person.read", "entity.person.update"),
      () => matchVerdicts(pgDb as never, ANA, [mine])
    );
    expect(v.get(mine)).toBe("own");
  });

  it("never turns an unread record into a held one", async () => {
    const hidden = await person(BEN, null, "g-hidden@example.test");
    const v = await runWithGrant(keyWith("entity.person.read"), () =>
      matchVerdicts(pgDb as never, ANA, [hidden])
    );
    expect(v.get(hidden)).toBe("none");
  });
});

describe("the import door acts on the verdict", () => {
  it("a record kept privately by another: her own record", async () => {
    const theirs = await person(BEN, null, "u-hidden@example.test");
    const before = (await recordsOf(ANA)).length;
    const out = await upsertAs(ANA, "u-hidden@example.test");
    expect(out.action).toBe("created");
    expect(out.entity.id).not.toBe(theirs);
    expect(await recordsOf(ANA)).toHaveLength(before + 1);
    expect(await linksOn(theirs)).toEqual([]);
  });

  it.each([
    ["a Viewer", VIEWED, "u-viewed@example.test"],
    ["a Member who asks first", ASKED, "u-asked@example.test"],
  ])(
    "%s: the record is the match, nothing is written, nothing is made",
    async (_who, space, email) => {
      const theirs = await person(BEN, space, email);
      const before = (await recordsOf(ANA)).length;
      const out = await upsertAs(ANA, email);
      expect(out).toMatchObject({ action: "held", changed: false });
      expect(out.entity.id).toBe(theirs);
      expect(await recordsOf(ANA)).toHaveLength(before);
      expect(await linksOn(theirs)).toEqual([]);
    }
  );

  it("an Editor's space: matched and written as always", async () => {
    const theirs = await person(BEN, EDITED, "u-edited@example.test");
    const out = await upsertAs(ANA, "u-edited@example.test");
    expect(out.action).toBe("matched");
    expect(out.entity.id).toBe(theirs);
    expect(await linksOn(theirs)).not.toEqual([]);
  });
});

describe("a signal a record could not hold is filled at its next save", () => {
  const holders = (value: string) =>
    q<{ entity_id: string }>(
      `select entity_id from entity_identity_signals where signal_value = $1 order by entity_id`,
      [value]
    ).then((rows) => rows.map((r) => r.entity_id));

  it("a live record gets its signal beside another holder's", async () => {
    const theirs = await person(BEN, null, "fill@example.test");
    const mine = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data, version)
       values ($1,$2,null,'person','Lea Martin',$3::jsonb,'{}'::jsonb,1)`,
      [mine, ANA, JSON.stringify({ email: "fill@example.test" })]
    );
    expect(await holders("fill@example.test")).toEqual([theirs]);
    await registerIdentitySignals(pgDb as never, mine, [
      { type: "email", value: "fill@example.test" },
    ]);
    expect(await holders("fill@example.test")).toEqual([theirs, mine].sort());
  });

  it("a record in the bin gets no signal back", async () => {
    const binned = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data, version, deleted_at)
       values ($1,$2,null,'person','Lea Martin',$3::jsonb,'{}'::jsonb,1,now())`,
      [binned, ANA, JSON.stringify({ email: "bin@example.test" })]
    );
    expect(
      await registerIdentitySignals(pgDb as never, binned, [
        { type: "email", value: "bin@example.test" },
      ])
    ).toBe(0);
    expect(await holders("bin@example.test")).toEqual([]);
  });
});

describe("a sync's match follows the person's verdict", () => {
  /** An item of a shared connection, matched by its email. */
  const match = (email: string) =>
    findMatch(
      {
        ref: "a",
        profileSlug: "person",
        title: "Lea Martin",
        properties: { email },
        identity: { source: "linkedin", externalId: `sync-${email}` },
      } as never,
      [],
      { owner: ANA, connectionId: "c-1" } as never,
      null
    );

  it("plans no update on a record its owner reads but may not change", async () => {
    const theirs = await person(BEN, VIEWED, "s-viewed@example.test");
    expect(await match("s-viewed@example.test")).toMatchObject({
      held: theirs,
      knownId: null,
      strongId: null,
    });
  });

  it("a record its owner may change is the match", async () => {
    const theirs = await person(BEN, EDITED, "s-edited@example.test");
    expect(await match("s-edited@example.test")).toMatchObject({
      held: null,
      strongId: theirs,
    });
  });
});
