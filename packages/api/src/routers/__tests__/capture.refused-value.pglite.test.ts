/**
 * One refused value costs a captured record that value, never the others, and
 * the reply says which one, why, and what the field takes (finding f1fb71bc).
 *
 * Driven through the REAL `capture.thought` and `capture.execute`, the REAL
 * `entities.create` / `entities.update` and the REAL value check on PGlite,
 * with a kind whose `stage` is a closed set. Stubbed: the intelligence service
 * (it answers the structured record), governance, audit, side effects, object
 * storage.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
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
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...(await import("../../__tests__/owed-facts.js")).stubOwedFacts(),
  emitSideEffects: async () => {},
  getBoss: () => ({ send: async () => null }),
}));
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

const USER = randomUUID();
const LEAD = randomUUID();
const STRICT = randomUUID();
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** A pod-wide kind with these fields. */
async function kind(
  id: string,
  slug: string,
  fields: Array<{
    slug: string;
    type: string;
    constraints?: unknown;
    required?: boolean;
  }>
) {
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values ($1,$2,$2,'kind','system','pod',null,true,'{}'::jsonb)`,
    [id, slug]
  );
  for (const f of fields) {
    const def = randomUUID();
    await q(
      `insert into property_defs (id, slug, value_type, constraints, ui_hints) values ($1,$2,$3,$4::jsonb,'{}'::jsonb)`,
      [def, f.slug, f.type, JSON.stringify(f.constraints ?? {})]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, required) values ($1,$2,$3)`,
      [id, def, f.required ?? false]
    );
  }
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(externalLinksUniqueIndexDdl());
  await q(
    `insert into users (id, email, user_type) values ($1,'me@x','human')`,
    [USER]
  );
  const fields = [
    { slug: "stage", type: "string", constraints: { enum: ["new", "won"] } },
    { slug: "budget", type: "number", constraints: { min: 0 } },
    { slug: "email", type: "string" },
    { slug: "source", type: "string" },
  ];
  await kind(LEAD, "lead", fields);
  await kind(STRICT, "strict", [
    { slug: "stage", type: "string", constraints: { enum: ["new", "won"] } },
    { slug: "owner", type: "string", required: true },
  ]);
  await kind(randomUUID(), "staged", [
    {
      slug: "stage",
      type: "string",
      constraints: { enum: ["new", "won"] },
      required: true,
    },
  ]);
  await kind(randomUUID(), "note", []);
}, 120_000);

const caller = () =>
  captureRouter.createCaller({
    authenticated: true,
    userId: USER,
    workspaceId: null,
    sessionId: null,
    agentUserId: null,
  } as never);

type Reply = {
  entityId: string;
  profileSlug: string;
  deduplicated?: true;
  degradedFrom?: string;
  propertiesDropped?: true;
  refusedProperties?: Array<{ key: string; value: unknown; why: string }>;
};
const stored = async (id: string) =>
  (
    await q<{ type: string; properties: Record<string, unknown> }>(
      `select type, properties from entities where id = $1`,
      [id]
    )
  ).rows[0]!;

const STAGE_REFUSED = {
  key: "stage",
  value: "booked",
  why: expect.stringContaining("new, won"),
};

describe("capture.thought", () => {
  const say = async (title: string, properties: Record<string, unknown>) => {
    h.record = { title, properties };
    return (await caller().thought({
      content: `${title}: what was said`,
    })) as unknown as Reply;
  };

  it("keeps the other fields and says which value was refused, and why", async () => {
    const r = await say("Acme", {
      stage: "booked",
      budget: 1200,
      source: "fair",
    });
    expect(r.profileSlug).toBe("lead");
    expect(r.degradedFrom).toBeUndefined();
    const row = await stored(r.entityId);
    expect(row.type).toBe("lead");
    expect(row.properties).toMatchObject({ budget: 1200, source: "fair" });
    expect(row.properties).not.toHaveProperty("stage");
    expect(r.propertiesDropped).toBe(true);
    expect(r.refusedProperties).toEqual([STAGE_REFUSED]);
  });

  it("two refused values: both said, the third written", async () => {
    const r = await say("Bolt", { stage: "booked", budget: -5, source: "web" });
    expect((await stored(r.entityId)).properties).toMatchObject({
      source: "web",
    });
    expect(r.refusedProperties!.map((p) => [p.key, p.value])).toEqual([
      ["stage", "booked"],
      ["budget", -5],
    ]);
  });

  it("nothing refused: the reply says nothing of it", async () => {
    const r = await say("Cork", { stage: "won", budget: 3 });
    expect((await stored(r.entityId)).properties).toMatchObject({
      stage: "won",
      budget: 3,
    });
    expect(r).not.toHaveProperty("propertiesDropped");
    expect(r).not.toHaveProperty("refusedProperties");
  });

  it("onto a record that exists: the same", async () => {
    const first = await say("Dune", { email: "hi@dune.test" });
    const again = await say("Dune", {
      email: "hi@dune.test",
      stage: "booked",
      budget: 7,
    });
    expect(again.deduplicated).toBe(true);
    expect(again.entityId).toBe(first.entityId);
    expect((await stored(first.entityId)).properties).toMatchObject({
      budget: 7,
    });
    expect(again.refusedProperties).toEqual([STAGE_REFUSED]);
  });
});

describe("capture.execute", () => {
  const run = async (profileSlug: string, props: Record<string, unknown>) => {
    const out = (await caller().execute({
      entities: [
        {
          tempId: "one",
          profileSlug,
          title: `Rec ${randomUUID()}`,
          properties: props,
        },
      ],
      relations: [],
    } as never)) as unknown as { created: Reply[] };
    expect(out.created).toHaveLength(1);
    return out.created[0]!;
  };

  it("keeps the other fields and names the refused value on its record", async () => {
    const r = await run("lead", { stage: "booked", budget: 1200 });
    const row = await stored(r.entityId);
    expect(row.type).toBe("lead");
    expect(row.properties).toMatchObject({ budget: 1200 });
    expect(row.properties).not.toHaveProperty("stage");
    expect(r.refusedProperties).toEqual([STAGE_REFUSED]);
  });

  it("onto a record that exists: the rest is written, the refused value said", async () => {
    const email = "hi@fern.test";
    const first = await run("lead", { email, source: "fair" });
    const again = await run("lead", { email, stage: "booked", budget: 7 });
    expect(again.deduplicated).toBe(true);
    expect(again.entityId).toBe(first.entityId);
    expect((await stored(first.entityId)).properties).toMatchObject({
      source: "fair",
      budget: 7,
    });
    expect(again.refusedProperties).toEqual([STAGE_REFUSED]);
  });

  it("a required closed field with an unknown value: refused for the value, not as missing", async () => {
    const r = await run("staged", { stage: "booked" });
    expect(r.degradedFrom).toBe("staged");
    expect(r.refusedProperties).toEqual([STAGE_REFUSED]);
  });

  it("saved as a plain note because a required field is missing: every value is in the reply", async () => {
    const r = await run("strict", { stage: "won", note: "call back" });
    expect(r.profileSlug).toBe("note");
    expect(r.degradedFrom).toBe("strict");
    expect(r.refusedProperties).toEqual([
      {
        key: "stage",
        value: "won",
        why: expect.stringContaining("'owner' is required"),
      },
      {
        key: "note",
        value: "call back",
        why: expect.stringContaining("'owner' is required"),
      },
    ]);
  });
});
