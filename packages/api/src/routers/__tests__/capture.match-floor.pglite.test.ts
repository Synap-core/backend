/**
 * Two people, one phone number. A record matched on it that the person may not
 * read is not a match; one they may read but not change is linked and left as
 * it is. Driven through the REAL `capture.thought`, `capture.execute`,
 * `materializeEntity` and `EntityUpsertService`, with the real resolver and
 * floors on PGlite. The two capture doors write through the governed update
 * and facet doors, which already hold the write floor: their cases pin that.
 * Stubbed: the intelligence service, governance, audit,
 * side effects, object storage.
 *
 * Does NOT cover: the exact external-link match of the upsert; other doors.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  /** What the intelligence service answers next. */
  record: {} as { title?: string; properties?: Record<string, unknown> },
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
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("../../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => ({
    client: {
      structure: async () => ({
        entities: [{ profileSlug: "lead", confidence: 1, ...h.record }],
      }),
    },
  }),
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true, allowed: true }),
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("@synap/events", async (importOriginal) => {
  const { stubOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    ...stubOwedFacts(),
    getBoss: () => ({ send: async () => null }),
  };
});
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => ({
      url: key,
      path: key,
      size: String(body).length,
      checksum: "sha256:x",
    }),
    delete: async () => undefined,
  },
}));

import {
  externalLinksUniqueIndexDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";

const { captureRouter } = await import("../capture.js");
const { materializeEntity, EntityUpsertService, eventRepository } =
  await import("@synap/database");

const ME = randomUUID();
const OTHER = randomUUID();
const WS = randomUUID();
const PROJECT = randomUUID();
const LEAD = randomUUID();
const ROLE = randomUUID();
/** Held by a record of OTHER's that ME may not read. */
const HIDDEN_PHONE = "+33600000001";
/** Held by a record of OTHER's that ME may read, not change. */
const SHOWN_PHONE = "+33600000002";
let hidden: string;
let shown: string;

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function theirRecord(title: string, phone: string) {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, profile_id, type, title, properties, created_at) values ($1,$2,$3,'lead',$4,$5::jsonb,now())`,
    [id, OTHER, LEAD, title, JSON.stringify({ phone })]
  );
  await q(
    `insert into entity_identity_signals (id, entity_id, signal_type, signal_value) values (gen_random_uuid(),$1,'phone',$2)`,
    [id, phone]
  );
  return id;
}

/** Everything that hangs on a record: what a write on it would change. */
async function stateOf(id: string) {
  const rows = async (sql: string) => (await q(sql, [id])).rows;
  return {
    record: await rows(
      `select title, properties, document_id from entities where id = $1`
    ),
    facets: await rows(
      `select profile_id from entity_facets where entity_id = $1`
    ),
    links: await rows(
      `select external_id from entity_external_links where entity_id = $1`
    ),
    signals: await rows(
      `select signal_type, signal_value from entity_identity_signals where entity_id = $1 order by 1, 2`
    ),
    projects: await rows(
      `select target_entity_id from relations where source_entity_id = $1`
    ),
  };
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(externalLinksUniqueIndexDdl());
  // One row per signal: a second record cannot take a held phone number.
  await h.client!.exec(
    `create unique index entity_identity_signals_type_value_idx on entity_identity_signals (signal_type, signal_value)`
  );
  for (const id of [ME, OTHER]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x`,
    ]);
  }
  await q(`insert into workspaces (id, owner_id, name) values ($1,$2,'Team')`, [
    WS,
    OTHER,
  ]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'editor')`,
    [WS, ME]
  );
  await q(`insert into projects (id, user_id, name) values ($1,$2,'Mine')`, [
    PROJECT,
    ME,
  ]);
  for (const [id, slug, kind] of [
    [LEAD, "lead", "kind"],
    [ROLE, "client", "role"],
    [randomUUID(), "note", "kind"],
  ]) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints)
       values ($1,$2,$2,$3,'system','pod',true,'{}'::jsonb)`,
      [id, slug, kind]
    );
  }
  const phone = randomUUID();
  await q(
    `insert into property_defs (id, slug, value_type, constraints, ui_hints) values ($1,'phone','string','{}'::jsonb,'{}'::jsonb)`,
    [phone]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, required) values ($1,$2,false)`,
    [LEAD, phone]
  );
  hidden = await theirRecord("Held Elsewhere", HIDDEN_PHONE);
  shown = await theirRecord("Shared Contact", SHOWN_PHONE);
  // A role in a space ME belongs to makes the record readable, not writable.
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id) values (gen_random_uuid(),$1,$2,$3,$4)`,
    [shown, ROLE, OTHER, WS]
  );
}, 120_000);

const caller = () =>
  captureRouter.createCaller({
    authenticated: true,
    userId: ME,
    workspaceId: null,
    sessionId: null,
    agentUserId: null,
  } as never);

/** Each door: what it answers for a phone number, as one record id. */
const DOORS: Array<
  [string, (phone: string, title: string) => Promise<unknown>]
> = [
  [
    "capture.thought",
    async (phone, title) => {
      h.record = { title, properties: { phone } };
      return caller().thought({ content: `${title}: what was said` });
    },
  ],
  [
    "capture.execute",
    async (phone, title) =>
      caller().execute({
        entities: [
          {
            tempId: "a",
            profileSlug: "lead",
            title,
            properties: { phone },
            facets: [{ profileSlug: "client", properties: {} }],
          },
        ],
        relations: [],
      }),
  ],
  [
    "materializeEntity",
    async (phone, title) =>
      materializeEntity(
        {
          profileSlug: "lead",
          title,
          properties: { phone },
          userId: ME,
          workspaceId: null,
          skipValidation: true,
        },
        {
          db: h.db as never,
          eventRepo: eventRepository,
          provenance: { createdByKind: "human", createdByUserId: ME },
          dedup: "identity-signal",
          projectId: PROJECT,
        }
      ),
  ],
  [
    "EntityUpsertService",
    async (phone, title) =>
      new EntityUpsertService(h.db as never, eventRepository).upsert({
        profileSlug: "lead",
        title,
        properties: { phone },
        source: "import",
        externalId: `${title}-${phone}`,
        signals: [{ type: "phone", value: phone }],
        workspaceId: null,
        userId: ME,
        provenance: { createdByKind: "human", createdByUserId: ME },
      }),
  ],
];

const recordsNamed = async (title: string) =>
  (
    await q<{ id: string }>(
      `select id from entities where user_id = $1 and title = $2`,
      [ME, title]
    )
  ).rows;

describe.each(DOORS)("%s", (door, open) => {
  it("a record I may not read: nothing of it, and a record of my own", async () => {
    const before = await stateOf(hidden);
    const title = `Mine via ${door}`;
    const reply = JSON.stringify(await open(HIDDEN_PHONE, title));
    expect(reply).not.toContain(hidden);
    expect(reply).not.toContain("Held Elsewhere");
    expect(await recordsNamed(title)).toHaveLength(1);
    expect(await stateOf(hidden)).toEqual(before);
  });

  it("a record I may only read: nothing is written on it", async () => {
    const before = await stateOf(shown);
    await open(SHOWN_PHONE, `Seen via ${door}`);
    expect(await stateOf(shown)).toEqual(before);
  });
});
