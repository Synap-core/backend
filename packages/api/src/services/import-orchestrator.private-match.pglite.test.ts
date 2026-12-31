/**
 * A pull from a person's own connection files and approves only what the
 * connection may write: analyze, then approve through the real governed door,
 * on PGlite. A record others read is left out at filing; a record a colleague
 * comes to read between filing and approval is left as it is by the approval;
 * the item nobody holds is made.
 *
 * Real: CSV parse, plan refine, adapter, identity planning against the pod's
 * records (PGlite), the proposal row (stamped `connectionSync`),
 * `ImportOrchestrator.apply`, `applyProposalApproval`, the composite
 * materializer, `entities.create`. Stubbed: the IS table planner, the
 * governance gate, review authority, audit, events, the run session and intake
 * staging (as in `import-orchestrator.person-resolution.pglite.test.ts`).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  bulk: vi.fn(),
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
vi.mock("../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
    previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
    // The pending row, written as the SSOT insert writes it.
    createPendingProposal: vi.fn(
      async (input: {
        userId: string;
        workspaceId: string | null;
        targetType: string;
        targetId: string;
        proposalType: string;
        data: Record<string, unknown>;
      }) => {
        const id = randomUUID();
        await h.client!.query(
          `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, created_by, subject_user_id, comments, revision_history, created_at, updated_at)
           values ($1,$2,$3,$4,$5,$6::jsonb,'pending',$7,$7,'[]'::jsonb,'[]'::jsonb,now(),now())`,
          [
            id,
            input.workspaceId,
            input.targetType,
            input.targetId,
            input.proposalType,
            JSON.stringify(input.data),
            input.userId,
          ]
        );
        return { id };
      }
    ),
  };
});
// Review authority has its own suites; the owner approving is not under test.
vi.mock("../routers/proposals/review-authority.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  computeCanReviewApproval: vi.fn(async () => ({
    allowed: true,
    reason: "owner",
  })),
}));
vi.mock("../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => ({ id: randomUUID() })),
}));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Not about events: the fact an entity door owes in its write's
  // transaction is stubbed (durable events E-gamma).
  ...(await import("../__tests__/owed-facts.js")).stubOwedFacts(),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../utils/intelligence-routing.js", () => ({
  resolveIntelligenceService: vi.fn(async () => ({
    client: { analyzeBulkMapping: h.bulk },
  })),
}));
vi.mock("./import/session.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveImportSession: vi.fn(async () => ({
    sessionId: null,
    sessionSource: "none",
    requestedSessionIgnored: false,
  })),
}));
vi.mock("./intake/record-import-intake.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordImportIntake: vi.fn(async () => null),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db, normalizeIdentitySignal } from "@synap/database";
import { ImportOrchestrator } from "./import-orchestrator.js";
import { syncConnectionToImport } from "./connector-import-bridge.js";
import { connectionMatchRule } from "./event-sync/private-landing.js";

const OWNER = randomUUID();
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    let def = "";
    if (c.name === "created_at" || c.name === "updated_at")
      def = " default now()";
    else if (
      c.hasDefault &&
      c.default !== undefined &&
      typeof c.default !== "object"
    ) {
      const d = c.default as unknown;
      def =
        typeof d === "string"
          ? ` default '${d.replace(/'/g, "''")}'`
          : ` default ${String(d)}`;
    } else if (c.hasDefault && type === "jsonb") def = ` default '{}'::jsonb`;
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const li = (slug: string) => `https://www.linkedin.com/in/${slug}`;
const ctx = () => ({
  workspaceId: null,
  userId: OWNER,
  trpcCtx: { authenticated: true, userId: OWNER, workspaceId: null },
});

const CSV = [
  "First Name,Last Name,URL,Email Address,Company,Position",
  `Ada,Quill,${li("ada-quill")},,,CTO`,
  `Fay,New,${li("fay-new")},,,Coach`,
].join("\n");

const PLAN = {
  rowEntityType: "contact",
  titleColumn: "First Name",
  columnMappings: [
    "First Name",
    "Last Name",
    "URL",
    "Email Address",
    "Company",
    "Position",
  ].map((header) => ({
    header,
    slug: header.toLowerCase().replace(/\s+/g, "-"),
    valueType: "string",
    scope: "primary",
    label: header,
    isNew: true,
    confidence: 0.9,
    reasoning: "",
  })),
  warnings: [],
  overallConfidence: 0.9,
};

const CSV_WITH_EMPLOYER = [
  "First Name,Last Name,URL,Email Address,Company,Position",
  `Ada,Quill,${li("ada-quill")},,Acme,CTO`,
  `Fay,New,${li("fay-new")},,Acme,Coach`,
].join("\n");

const CONN = randomUUID();
const MEMBER = randomUUID();
const SHARED = randomUUID();
const ADA = randomUUID();
let PERSON = "";

const stamp = { connectionId: CONN, provider: "acme", kinds: ["Contact"] };
const person = async (id: string) =>
  (
    await q<{ j: string }>(
      `select to_jsonb(e)::text as j from entities e where id = $1`,
      [id]
    )
  ).rows[0]!.j;
const people = async () =>
  (
    await q<{ id: string; title: string }>(
      `select id, title from entities where type = 'person' and deleted_at is null`
    )
  ).rows;

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  // ON CONFLICT targets need their unique indexes (plain-column ones).
  for (const t of byName.values()) {
    const cfg = getTableConfig(t);
    const uniques = [
      ...cfg.indexes
        .filter((i) => i.config.unique && !i.config.where)
        .map((i) => i.config.columns),
      ...cfg.uniqueConstraints.map((u) => u.columns),
    ];
    for (const cols of uniques) {
      const names = (cols as Array<{ name?: string }>).map((c) => c.name);
      if (names.some((n) => !n)) continue;
      await h.client!.exec(
        `create unique index if not exists "u_${cfg.name}_${names.join("_")}" on "${cfg.name}" (${names.map((n) => `"${n}"`).join(", ")});`
      );
    }
  }
  await q(`insert into users (id, email) values ($1, 'owner@x.test')`, [OWNER]);
  const profile = async (
    slug: string,
    kind: "kind" | "role",
    applicable: string[] | null
  ) =>
    (
      await q<{ id: string }>(
        `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds)
         values (gen_random_uuid(),$1,$1,$2,'system','pod',null,true,'{}'::jsonb,$3) returning id`,
        [slug, kind, applicable]
      )
    ).rows[0]!.id;
  PERSON = await profile("person", "kind", null);
  await profile("company", "kind", null);
  await profile("contact", "role", ["person"]);
  for (const slug of ["linkedinUrl", "email", "role", "jobTitle"]) {
    const def = (
      await q<{ id: string }>(
        `insert into property_defs (id, slug, profile_id, workspace_id, value_type, constraints, ui_hints, created_at, updated_at)
         values (gen_random_uuid(),$1,$2,null,'string','{}'::jsonb,'{}'::jsonb,now(),now()) returning id`,
        [slug, PERSON]
      )
    ).rows[0]!.id;
    await q(
      `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle)
       values ($1,$2,false,0,false)`,
      [PERSON, def]
    );
  }
  await q(`insert into users (id, email) values ($1, 'member@x.test')`, [
    MEMBER,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Shared', $2)`,
    [SHARED, OWNER]
  );
  for (const user of [OWNER, MEMBER]) {
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
      [SHARED, user]
    );
  }
  await q(
    `insert into secrets (id, user_id, name, encrypted_data, iv, auth_tag, is_pod_wide)
     values ($1, $2, 'acme', 'x', 'x', 'x', false)`,
    [CONN, OWNER]
  );
  h.bulk.mockResolvedValue(PLAN);
}, 120_000);

/** Ada, as the pod holds her: read by her owner alone, or by a space's members. */
const seedAda = async (workspace: string | null) => {
  await q(`delete from entity_identity_signals`);
  await q(`delete from entities where type = 'person'`);
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, version, created_at, updated_at)
     values ($1,$2,$3,$4,'person','Ada Quill',$5::jsonb,1,now(),now())`,
    [
      ADA,
      OWNER,
      workspace,
      PERSON,
      JSON.stringify({ linkedinUrl: li("ada-quill") }),
    ]
  );
  await q(
    `insert into entity_identity_signals (id, entity_id, signal_type, signal_value, source, created_at)
     values (gen_random_uuid(),$1,'linkedin_url',$2,'test',now())`,
    [ADA, normalizeIdentitySignal("linkedin_url", li("ada-quill"))]
  );
};
const analyze = (withStamp: boolean, csv: string = CSV) =>
  new ImportOrchestrator(ctx()).analyze({
    source: "csv",
    items: [{ path: "Connections.csv", content: csv }],
    ...(withStamp ? { connectionSync: stamp } : {}),
  });

describe("a pull from a person's own connection", () => {
  it("leaves out, at filing, an item matched to a record others read; the item nobody holds is filed", async () => {
    await seedAda(SHARED);
    const analyzed = await analyze(true);
    const { rows } = await q<{
      data: { operations: Array<{ op: string; title?: string }> };
    }>(`select data from proposals where id = $1`, [analyzed.proposalId]);
    const titles = rows[0]!.data.operations.flatMap((o) =>
      o.op === "create_entity" ? [o.title] : []
    );
    expect(titles).toContain("Fay");
    expect(titles).not.toContain("Ada");
    // The summary says how many were left alone: a number, no names.
    const summary = (analyzed as { summary?: string }).summary ?? "";
    expect(summary).toContain(
      "1 item left alone (its record isn't yours to change)"
    );
    expect(summary).not.toContain("Ada");
    // The link's fill-in update on that record is left out with it.
    expect(
      rows[0]!.data.operations.some(
        (o) =>
          o.op === "update_entity" &&
          (o as { entityId?: string }).entityId === ADA
      )
    ).toBe(false);
  }, 120_000);

  it("carries the connection on its proposal and never keeps the connection syncing", async () => {
    await seedAda(null);
    const analyzed = await analyze(true);
    const { rows } = await q<{ cs: Record<string, unknown> }>(
      `select data -> 'connectionSync' as cs from proposals where id = $1`,
      [analyzed.proposalId]
    );
    expect(rows[0]!.cs).toMatchObject({
      connectionId: CONN,
      kinds: ["Contact"],
      keepSyncing: false,
    });
  }, 120_000);

  it("approval leaves as it is a record a colleague came to read after filing", async () => {
    await seedAda(null);
    const analyzed = await analyze(true);
    // Only its owner read Ada when this was filed; a colleague reads her now.
    await q(`update entities set workspace_id = $2 where id = $1`, [
      ADA,
      SHARED,
    ]);
    const before = await person(ADA);
    await new ImportOrchestrator(ctx()).apply({
      source: "csv",
      proposalId: analyzed.proposalId!,
    });
    expect(await person(ADA)).toEqual(before);
    const all = await people();
    expect(all.filter((p) => p.title.startsWith("Ada"))).toHaveLength(1);
    expect(all.some((p) => p.title.startsWith("Fay"))).toBe(true);
  }, 120_000);

  it("an edge to an item left out at approval is skipped, never failed; the other edge lands", async () => {
    await seedAda(null);
    await q(`delete from relations`);
    const analyzed = await analyze(true, CSV_WITH_EMPLOYER);
    const { rows: filed } = await q<{ ops: Array<{ op: string }> }>(
      `select data -> 'operations' as ops from proposals where id = $1`,
      [analyzed.proposalId]
    );
    // The employer column made edges (else this proves nothing).
    expect(
      filed[0]!.ops.filter((o) => o.op === "create_relation").length
    ).toBeGreaterThan(0);
    await q(`update entities set workspace_id = $2 where id = $1`, [
      ADA,
      SHARED,
    ]);
    const before = await person(ADA);
    const applied = (await new ImportOrchestrator(ctx()).apply({
      source: "csv",
      proposalId: analyzed.proposalId!,
    })) as { relationsFailed?: unknown[] };
    expect(applied.relationsFailed ?? []).toEqual([]);
    expect(await person(ADA)).toEqual(before);
    const { rows: edges } = await q<{ source_entity_id: string }>(
      `select source_entity_id, target_entity_id from relations`
    );
    expect(edges.length).toBeGreaterThan(0);
    for (const e of edges as Array<{
      source_entity_id: string;
      target_entity_id: string;
    }>) {
      expect([e.source_entity_id, e.target_entity_id]).not.toContain(ADA);
    }
  }, 120_000);

  it("a pull through the bridge reaches the approval with its connection: filed, then approved", async () => {
    await seedAda(null);
    await q(`update secrets set account_hint = $2 where id = $1`, [
      CONN,
      "u:pod:acme",
    ]);
    const connector = {
      type: "nango",
      kind: "sync",
      read: async () => ({
        kind: "sync" as const,
        records: [
          { model: "Contact", data: { name: "Zed Quill", note: "a record" } },
        ],
      }),
    };
    const pulled = await syncConnectionToImport({
      ctx: ctx() as never,
      connectionId: "u:pod:acme",
      model: "Contact",
      connector: connector as never,
    });
    expect(pulled.proposalId).toBeTruthy();
    const { rows } = await q<{ cs: Record<string, unknown> }>(
      `select data -> 'connectionSync' as cs from proposals where id = $1`,
      [pulled.proposalId]
    );
    expect(rows[0]!.cs).toMatchObject({
      connectionId: CONN,
      kinds: ["Contact"],
      keepSyncing: false,
    });
    const applied = (await new ImportOrchestrator(ctx()).apply({
      source: "connector_sync",
      proposalId: pulled.proposalId!,
    })) as { success?: boolean };
    expect(applied.success ?? true).toBe(true);
  }, 120_000);

  it("a connection the registry has no row for is judged as personal: a record others read is held", async () => {
    await seedAda(SHARED);
    const rule = await connectionMatchRule(
      { connectionId: "u:pod:unregistered", kinds: ["Contact"] },
      OWNER
    );
    expect(rule).not.toBeNull();
    expect(await rule!.classify(db, ADA, undefined)).toBe("held");
    expect(await rule!.classify(db, ADA, "Contact")).toBe("held");
  });

  it("a pull through the bridge that matches a record others read writes nothing on it and files only the other item", async () => {
    await seedAda(null);
    await q(`update secrets set account_hint = $2 where id = $1`, [
      CONN,
      "u:pod:acme",
    ]);
    await q(`delete from entities where type = 'note'`);
    const note = await q<{ id: string }>(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds)
       values (gen_random_uuid(),'note','note','kind','system','pod',null,true,'{}'::jsonb,null)
       on conflict do nothing returning id`
    );
    const noteProfile =
      note.rows[0]?.id ??
      (await q<{ id: string }>(`select id from profiles where slug = 'note'`))
        .rows[0]!.id;
    const [{ id: NOTE }] = (
      await q<{ id: string }>(
        `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, version, created_at, updated_at)
         values (gen_random_uuid(),$1,$2,$3,'note','Zed Quill','{}'::jsonb,1,now(),now()) returning id`,
        [OWNER, SHARED, noteProfile]
      )
    ).rows;
    const before = await person(NOTE!);
    const connector = {
      type: "nango",
      kind: "sync",
      read: async () => ({
        kind: "sync" as const,
        records: [
          {
            model: "Contact",
            data: { name: "Zed Quill", detail: "from the source" },
          },
          { model: "Contact", data: { name: "Yan Other", detail: "new" } },
        ],
      }),
    };
    const pulled = await syncConnectionToImport({
      ctx: ctx() as never,
      connectionId: "u:pod:acme",
      model: "Contact",
      connector: connector as never,
    });
    const { rows } = await q<{
      data: {
        operations: Array<{ op: string; title?: string; entityId?: string }>;
      };
    }>(`select data from proposals where id = $1`, [pulled.proposalId]);
    const ops = rows[0]!.data.operations;
    // Filed: the item nobody holds. Not filed: the held item, nor a change on its record.
    expect(
      ops.some((o) => o.op === "create_entity" && o.title === "Yan Other")
    ).toBe(true);
    expect(ops.some((o) => o.title === "Zed Quill")).toBe(false);
    expect(
      ops.some((o) => o.op === "update_entity" && o.entityId === NOTE)
    ).toBe(false);
    await new ImportOrchestrator(ctx()).apply({
      source: "connector_sync",
      proposalId: pulled.proposalId!,
    });
    expect(await person(NOTE!)).toEqual(before);
  }, 120_000);

  it("an import without the connection's stamp writes on that record as before", async () => {
    await seedAda(null);
    const analyzed = await analyze(false);
    await q(`update entities set workspace_id = $2 where id = $1`, [
      ADA,
      SHARED,
    ]);
    const before = await person(ADA);
    await new ImportOrchestrator(ctx()).apply({
      source: "csv",
      proposalId: analyzed.proposalId!,
    });
    expect(await person(ADA)).not.toEqual(before);
  }, 120_000);
});
