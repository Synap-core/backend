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
  metadata: {
    sync: {
      kinds: {
        "email.thread": {
          connections: {
            [CONN]: {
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
          },
        },
      },
    },
  },
};

beforeAll(async () => {
  await h.client!.exec(
    pgliteSchemaDdl([
      schema.events,
      schema.proposals,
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

  // The approved first import: its events carry no data.sync, they name the
  // proposal.
  await q(
    `insert into proposals (id, proposal_type, status, data, created_at)
     values ($1, 'capture.graph', 'approved', $2::jsonb, $3),
            ($4, 'capture.graph', 'pending', $5::jsonb, $6),
            ($7, 'capture.graph', 'pending', $8::jsonb, $6)`,
    [
      P_APPROVED,
      JSON.stringify({
        connectionSync: { connectionId: CONN, kinds: ["contact"] },
        operations: [{ op: "create_entity" }],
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
    ]
  );
  await event({
    id: EV.firstImport,
    type: "entity.create.completed",
    at: ago(2 * DAY),
    subjectId: ENT.E,
    proposalId: P_APPROVED,
    data: { profileSlug: "person" },
  });
});

const ids = (rows: SourceFeedRow[]) => rows.map((r) => r.id);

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
      EV.firstImport,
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
      landed: { id: ENT.C, title: "Entity C" },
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
    expect(byId.get(EV.firstImport)).toMatchObject({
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

  it("filters by what the item became", async () => {
    expect((await feed({ outcome: "skipped" })).rows).toHaveLength(1);
    expect(ids((await feed({ outcome: "merged" })).rows)).toEqual([EV.merged]);
    expect(ids((await feed({ outcome: "created" })).rows)).toEqual([
      EV.orphan,
      EV.message,
      EV.head,
      EV.firstImport,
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
