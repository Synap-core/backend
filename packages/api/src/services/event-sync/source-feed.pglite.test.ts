/**
 * The feed of one source connection (Sources design be766def §3, slice S4),
 * on PGlite with the real `events`, `proposals`, `entities`, `channels` and
 * `entity_external_links` tables:
 *
 *   - one row per incoming item, newest first: what a sync run wrote (its
 *     owed fact's `data.sync`), what the approved first import created (its
 *     events name the proposal), the import waiting for review, the skipped
 *     items kept per rule; never what was extracted from an item whose own
 *     record is in the pod (that is the item's trail);
 *   - only this connection's, only its owner's, only from `since`;
 *   - one keyset cursor across all of them: every row once, in order;
 *   - a row's trail: the item's record, what was extracted, the links drawn.
 *
 * The access layer's predicates are the caller's (`feedVisibility`); here the
 * reads run with none, so what is proven is the feed's own floor.
 */
import { createHash, randomUUID } from "node:crypto";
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
  return { ...actual, db, getDb: async () => db };
});

import * as schema from "@synap/database/schema";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";
import {
  readSourceFeed,
  readSourceFeedTrail,
  type FeedConnection,
  type SourceFeedRow,
} from "./source-feed.js";
import type { KindSyncState } from "./sync-state-store.js";

const NOW = new Date("2026-12-18T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const OWNER = "user-owner";
const OTHER = "user-other";
const CONN = randomUUID();
const OTHER_CONN = randomUUID();

const id = () => randomUUID();
const ENT = { A: id(), B: id(), C: id(), D: id(), E: id(), F: id() };
const CH1 = id();
const PROFILE_TRACK = id();
const EV = {
  head: id(),
  extracted: id(),
  edge: id(),
  merged: id(),
  message: id(),
  orphan: id(),
  otherConnection: id(),
  otherUser: id(),
  tooOld: id(),
  updated: id(),
  firstImport: id(),
};
const P_APPROVED = id();
const P_WAITING = id();
const P_OTHER = id();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function event(e: {
  id: string;
  type: string;
  at: Date;
  subjectId: string;
  subjectType?: string;
  userId?: string;
  data: Record<string, unknown>;
  proposalId?: string;
}) {
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, proposal_id)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
    [
      e.id,
      e.at.toISOString(),
      e.type,
      e.subjectId,
      e.subjectType ?? "entity",
      JSON.stringify(e.data),
      e.userId ?? OWNER,
      e.proposalId ?? null,
    ]
  );
}

const sync = (over: Record<string, unknown>) => ({
  connectionId: CONN,
  runId: "run-1",
  ...over,
});

const CONNECTION: FeedConnection = {
  connectionId: CONN,
  userId: OWNER,
  provider: "google",
  kinds: ["event", "contact", "email.thread"],
  // The connection's private run state per kind (`connection_sync_state`).
  states: new Map<string, KindSyncState>([
    [
      "email.thread",
      {
        phase: "synced",
        lastRunAt: ago(15 * MIN).toISOString(),
        counts: {
          fetched: 9,
          created: 1,
          merged: 0,
          skipped: 3,
          skippedBy: { "intake_rule:promotions": 3 },
        },
        skipSamples: {
          "intake_rule:promotions": [
            { externalId: "t-promo", at: ago(15 * MIN).toISOString() },
            // Older than the window: not a row.
            { externalId: "t-old", at: ago(20 * DAY).toISOString() },
          ],
        },
      },
    ],
  ]),
};

beforeAll(async () => {
  await h.client!.exec(
    pgliteSchemaDdl([
      schema.events,
      schema.proposals,
      schema.profiles,
      schema.entities,
      schema.channels,
      schema.entityExternalLinks,
    ] as never)
  );
  for (const [key, entityId] of Object.entries(ENT)) {
    await q(
      `insert into entities (id, user_id, title, workspace_id) values ($1, $2, $3, null)`,
      [entityId, OWNER, `Entity ${key}`]
    );
  }
  // A record of a declared kind whose slug the vocabulary also uses as a noun
  // (`track` is "Goal" there): the feed names the kind by its OWN name.
  await q(
    `insert into profiles (id, slug, display_name, scope, is_active) values ($1, 'track', 'Track', 'system', true)`,
    [PROFILE_TRACK]
  );
  await q(`update entities set profile_id = $1 where id = $2`, [
    PROFILE_TRACK,
    ENT.C,
  ]);
  await q(
    `insert into channels (id, user_id, title, channel_type) values ($1, $2, 'Q1 invoice', 'external')`,
    [CH1, OWNER]
  );
  await q(
    `insert into entity_external_links (entity_id, provider, external_id, nango_connection_id, url)
     values ($1, 'google', 'g-1', $2, 'https://calendar.example/g-1'),
            ($1, 'google', 'g-1', $3, 'https://calendar.example/other'),
            ($4, 'google', 'p-1', $2, 'https://contacts.example/p-1')`,
    [ENT.A, CONN, OTHER_CONN, ENT.E]
  );

  // A calendar event: its own record heads the chain, an attendee and the
  // edge join it.
  await event({
    id: EV.head,
    type: "entity.create.completed",
    at: ago(HOUR),
    subjectId: ENT.A,
    data: {
      profileSlug: "event",
      sync: sync({
        kind: "event",
        externalId: "g-1",
        externalProvider: "google",
      }),
    },
  });
  await event({
    id: EV.extracted,
    type: "entity.create.completed",
    at: ago(HOUR - MIN),
    subjectId: ENT.B,
    data: {
      profileSlug: "person",
      sync: sync({
        kind: "event",
        externalId: "ana@acme.io",
        externalProvider: "email",
        extractedFrom: { externalProvider: "google", externalId: "g-1" },
        chainId: EV.head,
      }),
    },
  });
  await event({
    id: EV.edge,
    type: "relation.create.completed",
    at: ago(HOUR - MIN),
    subjectId: id(),
    subjectType: "relation",
    data: {
      relationType: "attended_by",
      fromEntityId: ENT.A,
      toEntityId: ENT.B,
      sync: sync({ kind: "event", chainId: EV.head }),
    },
  });
  // A contact merged into a person already in the pod.
  await event({
    id: EV.merged,
    type: "entity.match.completed",
    at: ago(30 * MIN),
    subjectId: ENT.C,
    data: {
      profileSlug: "person",
      sync: sync({
        kind: "contact",
        externalId: "p-9",
        externalProvider: "google",
        match: "identity",
      }),
    },
  });
  // A mail message: its own record is a message in a channel.
  await event({
    id: EV.message,
    type: "message.received",
    at: ago(20 * MIN),
    subjectId: CH1,
    subjectType: "channel",
    data: {
      sync: sync({
        kind: "email.thread",
        externalId: "m-1",
        externalProvider: "gmail",
      }),
    },
  });
  // A correspondent whose message has no record in the pod: a row of its own.
  await event({
    id: EV.orphan,
    type: "entity.create.completed",
    at: ago(10 * MIN),
    subjectId: ENT.D,
    data: {
      profileSlug: "person",
      sync: sync({
        kind: "email.thread",
        externalId: "bo@bo.example",
        externalProvider: "email",
        extractedFrom: { externalProvider: "gmail", externalId: "m-2" },
        chainId: null,
      }),
    },
  });
  // The calendar event refreshed later.
  await event({
    id: EV.updated,
    type: "entity.update.completed",
    at: ago(5 * MIN),
    subjectId: ENT.A,
    data: {
      profileSlug: "event",
      sync: sync({
        kind: "event",
        externalId: "g-1",
        externalProvider: "google",
        match: "link",
      }),
    },
  });
  // Not this feed's: another connection, another user, before the window.
  await event({
    id: EV.otherConnection,
    type: "entity.create.completed",
    at: ago(2 * MIN),
    subjectId: ENT.F,
    data: {
      profileSlug: "person",
      sync: {
        ...sync({ kind: "contact", externalId: "x" }),
        connectionId: OTHER_CONN,
      },
    },
  });
  await event({
    id: EV.otherUser,
    type: "entity.create.completed",
    at: ago(3 * MIN),
    subjectId: ENT.F,
    userId: OTHER,
    data: {
      profileSlug: "person",
      sync: sync({
        kind: "contact",
        externalId: "y",
        externalProvider: "google",
      }),
    },
  });
  await event({
    id: EV.tooOld,
    type: "entity.create.completed",
    at: ago(10 * DAY),
    subjectId: ENT.F,
    data: {
      profileSlug: "person",
      sync: sync({
        kind: "contact",
        externalId: "z",
        externalProvider: "google",
      }),
    },
  });

  // The approved first import: what each item became is on the proposal
  // itself (`materialized.byOp`), read in SQL; its row's time is the decision.
  await q(
    `insert into proposals (id, proposal_type, status, data, created_at, reviewed_at)
     values ($1, 'capture.graph', 'approved', $2::jsonb, $3, $9),
            ($4, 'capture.graph', 'pending', $5::jsonb, $6, null),
            ($7, 'capture.graph', 'pending', $8::jsonb, $6, null)`,
    [
      P_APPROVED,
      JSON.stringify({
        connectionSync: { connectionId: CONN, kinds: ["contact"] },
        operations: [
          {
            op: "create_entity",
            ref: "person:eve@acme.io",
            profileSlug: "person",
            externalLinks: [{ provider: "google", externalId: "p-1" }],
          },
        ],
        materialized: {
          byOp: {
            "person:eve@acme.io": { op: "create_entity", entityId: ENT.E },
          },
        },
      }),
      ago(3 * DAY).toISOString(),
      P_WAITING,
      JSON.stringify({
        connectionSync: { connectionId: CONN, kinds: ["email.thread"] },
        operations: [
          { op: "create_entity" },
          { op: "create_entity" },
          { op: "create_relation" },
        ],
      }),
      ago(DAY).toISOString(),
      P_OTHER,
      JSON.stringify({
        connectionSync: { connectionId: OTHER_CONN, kinds: ["email.thread"] },
        operations: [{ op: "create_entity" }],
      }),
      ago(2 * DAY).toISOString(),
    ]
  );
});

const ids = (rows: SourceFeedRow[]) => rows.map((r) => r.id);

/** The id of an approved import's item row: derived from (proposal, ref), as the SQL derives it. */
function importRowId(proposalId: string, ref: string): string {
  const h = createHash("md5").update(`${proposalId}:${ref}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
const FIRST_IMPORT_ROW = importRowId(P_APPROVED, "person:eve@acme.io");

async function feed(
  over: Parameters<typeof readSourceFeed>[0] extends infer T
    ? Partial<T>
    : never = {}
) {
  const out = await readSourceFeed({ conn: CONNECTION, now: NOW, ...over });
  if (!out.ok) throw new Error(out.error);
  return out;
}

describe("the feed: one row per incoming item, newest first", () => {
  it("what each item became and where it landed", async () => {
    const page = await feed();
    const skippedRow = page.rows.find((r) => r.outcome === "skipped")!;
    expect(ids(page.rows)).toEqual([
      EV.updated,
      EV.orphan,
      skippedRow.id,
      EV.message,
      EV.merged,
      EV.head,
      P_WAITING,
      FIRST_IMPORT_ROW,
    ]);
    expect(page.nextCursor).toBeNull();
    const byId = new Map(page.rows.map((r) => [r.id, r]));

    expect(byId.get(EV.head)).toEqual({
      id: EV.head,
      at: ago(HOUR).toISOString(),
      kind: "event",
      outcome: "created",
      via: "sync",
      item: {
        provider: "google",
        externalId: "g-1",
        // This connection's link, never another connection's.
        url: "https://calendar.example/g-1",
      },
      landed: {
        type: "entity",
        id: ENT.A,
        title: "Entity A",
        profileSlug: "event",
        workspaceId: null,
      },
    });
    expect(byId.get(EV.updated)).toMatchObject({
      outcome: "updated",
      kind: "event",
    });
    expect(byId.get(EV.merged)).toMatchObject({
      outcome: "merged",
      kind: "contact",
      item: { provider: "google", externalId: "p-9", url: null },
      landed: { id: ENT.C, title: "Entity C", kindName: "Track" },
    });
    expect(byId.get(EV.message)).toMatchObject({
      outcome: "created",
      kind: "email.thread",
      item: { provider: "gmail", externalId: "m-1" },
      landed: { type: "channel", id: CH1, title: "Q1 invoice" },
    });
    // Named by the item it came from: the message has no record here.
    expect(byId.get(EV.orphan)).toMatchObject({
      outcome: "created",
      extractedFrom: true,
      item: { provider: "gmail", externalId: "m-2" },
      landed: { id: ENT.D },
    });
    expect(skippedRow).toMatchObject({
      outcome: "skipped",
      kind: "email.thread",
      via: "intake",
      reason: "intake_rule:promotions",
      item: { provider: "google", externalId: "t-promo", url: null },
      landed: null,
    });
    expect(byId.get(P_WAITING)).toMatchObject({
      outcome: "waiting",
      via: "review",
      kind: "email.thread",
      proposalId: P_WAITING,
      waitingItems: 2,
    });
    expect(byId.get(FIRST_IMPORT_ROW)).toMatchObject({
      at: ago(2 * DAY).toISOString(),
      outcome: "created",
      via: "first_import",
      kind: "contact",
      proposalId: P_APPROVED,
      item: {
        provider: "google",
        externalId: "p-1",
        url: "https://contacts.example/p-1",
      },
      landed: { id: ENT.E, title: "Entity E" },
    });
  });

  it("never another connection's, another user's, or what came before the window", async () => {
    const all = ids((await feed({ since: ago(30 * DAY) })).rows);
    expect(all).not.toContain(EV.otherConnection);
    expect(all).not.toContain(EV.otherUser);
    expect(all).not.toContain(P_OTHER);
    // An extraction whose item has a record is its trail, not a row.
    expect(all).not.toContain(EV.extracted);
    expect(all).not.toContain(EV.edge);
    // A wider window reaches the older event and sample.
    expect(all).toContain(EV.tooOld);
    expect(ids((await feed()).rows)).not.toContain(EV.tooOld);
  });

  it("each kind says its last run and its skips per rule, without rows", async () => {
    const page = await feed({ kind: "email.thread" });
    expect(page.kinds).toEqual([
      {
        kind: "email.thread",
        phase: "synced",
        lastRunAt: ago(15 * MIN).toISOString(),
        error: null,
        failure: null,
        members: null,
        proposalId: null,
        skippedBy: { "intake_rule:promotions": 3 },
      },
    ]);
    expect(page.rows.every((r) => r.kind === "email.thread")).toBe(true);
    expect(page.rows.map((r) => r.outcome)).toEqual([
      "created",
      "skipped",
      "created",
      "waiting",
    ]);
  });

  it("a kind whose records hold others says how far those are, and why they stopped", async () => {
    const state: KindSyncState = {
      ...CONNECTION.states.get("email.thread"),
      members: {
        parents: { a: { gen: 1, done: "t", count: 4 }, b: { gen: 0 } },
        error: "The rule holds them",
        failure: { errorClass: "validation" },
      },
    };
    const page = await feed({
      kind: "email.thread",
      conn: { ...CONNECTION, states: new Map([["email.thread", state]]) },
    });
    expect(page.kinds[0]).toMatchObject({
      phase: "synced",
      error: null,
      members: {
        parents: { done: 1, known: 2 },
        read: 4,
        filling: true,
        error: "The rule holds them",
        failure: { remedy: "our_bug" },
      },
    });
  });

  it("filters by what the item became", async () => {
    expect((await feed({ outcome: "skipped" })).rows).toHaveLength(1);
    expect(ids((await feed({ outcome: "merged" })).rows)).toEqual([EV.merged]);
    expect(ids((await feed({ outcome: "created" })).rows)).toEqual([
      EV.orphan,
      EV.message,
      EV.head,
      FIRST_IMPORT_ROW,
    ]);
  });

  it("pages by one cursor across every kind of row: each row once, in order", async () => {
    const all = ids((await feed()).rows);
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i += 1) {
      const page = await feed({ limit: 3, ...(cursor ? { cursor } : {}) });
      seen.push(...ids(page.rows));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(all);
  });

  it("refuses a kind the connection does not bring and a cursor it did not write", async () => {
    expect(
      await readSourceFeed({ conn: CONNECTION, now: NOW, kind: "invoice" })
    ).toMatchObject({ ok: false, reason: "unknown_kind" });
    expect(
      await readSourceFeed({ conn: CONNECTION, now: NOW, cursor: "bm9wZQ" })
    ).toMatchObject({ ok: false, reason: "bad_cursor" });
  });
});

describe("a row's trail: the item's record, then what was extracted from it", () => {
  it("the record, the attendee extracted from it and the edge between them", async () => {
    const trail = await readSourceFeedTrail({
      conn: CONNECTION,
      eventId: EV.head,
      at: ago(HOUR),
    });
    expect(trail).toMatchObject({
      ok: true,
      record: { eventId: EV.head, outcome: "created", landed: { id: ENT.A } },
      extracted: [
        {
          eventId: EV.extracted,
          outcome: "created",
          landed: { id: ENT.B, title: "Entity B", profileSlug: "person" },
        },
      ],
      edges: [
        {
          eventId: EV.edge,
          relationType: "attended_by",
          fromEntityId: ENT.A,
          toEntityId: ENT.B,
        },
      ],
      truncated: false,
    });
  });

  it("another user's connection, or an event not in this feed, has no trail", async () => {
    expect(
      await readSourceFeedTrail({
        conn: { ...CONNECTION, userId: OTHER },
        eventId: EV.head,
        at: ago(HOUR),
      })
    ).toMatchObject({ ok: false, reason: "not_found" });
    expect(
      await readSourceFeedTrail({
        conn: CONNECTION,
        eventId: EV.otherConnection,
        at: ago(2 * MIN),
      })
    ).toMatchObject({ ok: false, reason: "not_found" });
  });
});

/**
 * Sources wave 9783abbc, defects 1-3: a connection whose first import covered
 * two kinds. Each approved item is a row once, under the kind the sync door
 * recorded for it, as created or merged; a waiting import counts only a
 * kind's own items; a kind's phase is read from the decision it points at.
 */
describe("an approved multi-kind import: each item once, under its own kind", () => {
  const CONN2 = randomUUID();
  const P_MULTI = randomUUID();
  const P_OLD = randomUUID();
  const P_PENDING2 = randomUUID();
  const P_REJECTED = randomUUID();
  const NEW_EVENT = randomUUID();
  const KNOWN_PERSON = randomUUID();
  const NEW_PERSON = randomUUID();
  const OLD_EVENT = randomUUID();
  const OLD_PERSON = randomUUID();
  const CONNECTION2: FeedConnection = {
    connectionId: CONN2,
    userId: OWNER,
    provider: "google",
    kinds: ["event", "contact"],
    // `person` is written by both kinds: it names none.
    kindOfProfile: { event: "event" },
    states: new Map<string, KindSyncState>([
      ["event", { phase: "review_ready", proposalId: P_MULTI }],
      [
        "contact",
        {
          phase: "failed",
          error: "This code skill may not run here.",
          // A refusal with no door to fix it.
          failure: { errorClass: "permission" },
        },
      ],
    ]),
  };
  const link = (externalId: string) => [{ provider: "google", externalId }];

  beforeAll(async () => {
    for (const [entityId, title] of [
      [NEW_EVENT, "Kickoff"],
      [KNOWN_PERSON, "Ana (already in the pod)"],
      [NEW_PERSON, "Bo"],
      [OLD_EVENT, "Old event"],
      [OLD_PERSON, "Old person"],
    ] as const) {
      await q(
        `insert into entities (id, user_id, title, workspace_id) values ($1, $2, $3, null)`,
        [entityId, OWNER, title]
      );
    }
    await q(
      `insert into proposals (id, proposal_type, status, data, created_at, reviewed_at)
       values ($1, 'capture.graph', 'approved', $2::jsonb, $3, $4),
              ($5, 'capture.graph', 'approved', $6::jsonb, $3, $7),
              ($8, 'capture.graph', 'pending', $9::jsonb, $10, null),
              ($11, 'capture.graph', 'rejected', $12::jsonb, $3, $4)`,
      [
        P_MULTI,
        JSON.stringify({
          connectionSync: {
            connectionId: CONN2,
            kinds: ["event", "contact"],
            kindByRef: {
              "event:g-9": "event",
              "person:ana@acme.io": "contact",
              "person:bo@acme.io": "event",
            },
          },
          operations: [
            {
              op: "create_entity",
              ref: "event:g-9",
              profileSlug: "event",
              externalLinks: link("g-9"),
            },
            // Matched to a record already in the pod: approval linked it.
            {
              op: "create_entity",
              ref: "person:ana@acme.io",
              profileSlug: "person",
              externalLinks: link("people/c7"),
              existingEntityId: KNOWN_PERSON,
            },
            {
              op: "create_entity",
              ref: "person:bo@acme.io",
              profileSlug: "person",
              externalLinks: [{ provider: "email", externalId: "bo@acme.io" }],
            },
            {
              op: "create_relation",
              sourceRef: "event:g-9",
              targetRef: "person:bo@acme.io",
              type: "attended_by",
            },
          ],
          materialized: {
            byOp: {
              "event:g-9": { op: "create_entity", entityId: NEW_EVENT },
              "person:ana@acme.io": {
                op: "create_entity",
                entityId: KNOWN_PERSON,
                linked: true,
              },
              "person:bo@acme.io": {
                op: "create_entity",
                entityId: NEW_PERSON,
              },
            },
          },
        }),
        ago(4 * DAY).toISOString(),
        ago(3 * DAY).toISOString(),
        // Filed before items' kinds were recorded: two kinds, no kindByRef.
        P_OLD,
        JSON.stringify({
          connectionSync: { connectionId: CONN2, kinds: ["event", "contact"] },
          operations: [
            {
              op: "create_entity",
              ref: "event:g-1",
              profileSlug: "event",
              externalLinks: link("g-1"),
            },
            {
              op: "create_entity",
              ref: "person:old@acme.io",
              profileSlug: "person",
              externalLinks: link("people/c1"),
            },
          ],
          materialized: {
            byOp: {
              "event:g-1": { op: "create_entity", entityId: OLD_EVENT },
              "person:old@acme.io": {
                op: "create_entity",
                entityId: OLD_PERSON,
              },
            },
          },
        }),
        ago(3 * DAY + HOUR).toISOString(),
        P_PENDING2,
        JSON.stringify({
          connectionSync: {
            connectionId: CONN2,
            kinds: ["event", "contact"],
            kindByRef: {
              "event:a": "event",
              "event:b": "event",
              "person:c": "contact",
            },
          },
          operations: [
            { op: "create_entity", ref: "event:a" },
            { op: "create_entity", ref: "event:b" },
            { op: "create_entity", ref: "person:c" },
          ],
        }),
        ago(HOUR).toISOString(),
        // A declined import of this connection: never a row.
        P_REJECTED,
        JSON.stringify({
          connectionSync: { connectionId: CONN2, kinds: ["event"] },
          operations: [
            { op: "create_entity", ref: "event:x", profileSlug: "event" },
          ],
          materialized: { byOp: { "event:x": { entityId: NEW_EVENT } } },
        }),
      ]
    );
  });

  async function feed2(
    over: { kind?: string; outcome?: "created" | "merged" } = {}
  ) {
    const out = await readSourceFeed({ conn: CONNECTION2, now: NOW, ...over });
    if (!out.ok) throw new Error(out.error);
    return out;
  }
  const approvedRows = (rows: SourceFeedRow[]) =>
    rows.filter((r) => r.via === "first_import");

  it("kind=contact reads only the contact's items; kind=event only the event's", async () => {
    const contact = approvedRows((await feed2({ kind: "contact" })).rows);
    expect(contact.map((r) => r.landed?.id)).toEqual([KNOWN_PERSON]);
    expect(contact.every((r) => r.kind === "contact")).toBe(true);
    const event = approvedRows((await feed2({ kind: "event" })).rows);
    // The new event and its attendee (event's), and the old proposal's event
    // (its profile names one kind); never the contact.
    expect(new Set(event.map((r) => r.landed?.id))).toEqual(
      new Set([NEW_EVENT, NEW_PERSON, OLD_EVENT])
    );
    expect(event.every((r) => r.kind === "event")).toBe(true);
  });

  it("a matched item is a row too: merged onto the record already in the pod", async () => {
    const rows = approvedRows((await feed2()).rows);
    const ana = rows.find((r) => r.landed?.id === KNOWN_PERSON)!;
    expect(ana).toMatchObject({
      id: importRowId(P_MULTI, "person:ana@acme.io"),
      outcome: "merged",
      via: "first_import",
      kind: "contact",
      proposalId: P_MULTI,
      at: ago(3 * DAY).toISOString(),
      item: { provider: "google", externalId: "people/c7" },
      landed: { id: KNOWN_PERSON, title: "Ana (already in the pod)" },
    });
    const kickoff = rows.find((r) => r.landed?.id === NEW_EVENT)!;
    expect(kickoff).toMatchObject({ outcome: "created", kind: "event" });
    expect(
      ids(approvedRows((await feed2({ outcome: "merged" })).rows))
    ).toEqual([importRowId(P_MULTI, "person:ana@acme.io")]);
    // Every approved item once; a declined import's item never.
    expect(rows).toHaveLength(5);
  });

  it("an older multi-kind import whose item's profile two kinds write names no kind, and stays out of a kind's feed", async () => {
    const all = approvedRows((await feed2()).rows);
    expect(all.find((r) => r.landed?.id === OLD_PERSON)).toMatchObject({
      kind: null,
    });
    for (const kind of ["event", "contact"]) {
      const rows = approvedRows((await feed2({ kind })).rows);
      expect(rows.map((r) => r.landed?.id)).not.toContain(OLD_PERSON);
    }
  });

  it("a waiting import counts only the kind's own items", async () => {
    const waiting = (rows: SourceFeedRow[]) =>
      rows.find((r) => r.outcome === "waiting");
    expect(waiting((await feed2({ kind: "event" })).rows)).toMatchObject({
      proposalId: P_PENDING2,
      waitingItems: 2,
    });
    expect(waiting((await feed2({ kind: "contact" })).rows)).toMatchObject({
      waitingItems: 1,
    });
    expect(waiting((await feed2()).rows)).toMatchObject({ waitingItems: 3 });
  });

  it("a kind's phase is read from its decision; its error has one remedy", async () => {
    const page = await feed2();
    const byKind = new Map(page.kinds.map((k) => [k.kind, k]));
    expect(byKind.get("event")).toMatchObject({
      phase: "synced",
      lastImport: { proposalId: P_MULTI, decision: "approved" },
      failure: null,
    });
    expect(byKind.get("contact")).toMatchObject({
      phase: "failed",
      error: "This code skill may not run here.",
      failure: { remedy: "our_bug" },
    });
  });
});
