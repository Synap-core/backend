/**
 * `/import/apply` files only into the projects its ops name (finding 53961544).
 *
 * THE DEFECT: the apply door built its `entities.create` caller with the run
 * session (`ctx.sessionId`) and no explicit-only rule, so every record whose
 * op named no project was filed into the project the run session inherited
 * from its parent (a vault import leaked 31 records into the founder's real
 * project). Same leak as the approval door; the same server-only ctx flag
 * (`projectPlacementExplicitOnly`) closes both.
 *
 * Real: markdown adapter -> proposal builder -> `apply` -> the composite
 * materializer -> `entities.create` (PGlite). Stubbed as in the reimport
 * suite: gate granted, review authority, audit, events, intake staging.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  bulk: vi.fn(),
  // The AI path's model call: one note, nothing drawn out of it.
  structure: vi.fn(
    async (): Promise<{
      entities: Array<{
        tempId: string;
        profileSlug: string;
        title: string;
        confidence: number;
      }>;
      relations: Array<{
        sourceTempId: string;
        targetTempId: string;
        relationType: string;
      }>;
    }> => ({ entities: [], relations: [] })
  ),
  // The AI path's client resolution: a test makes it fail once.
  resolveIS: vi.fn(),
}));

// The vault import's pod reads (projects, held view keys): none here.
vi.mock("./import/vault-structure-context.js", () => ({
  readProjectsForModel: async () => [],
  readVaultStructureContext: async () => ({
    existingProjects: [],
    heldViewKeys: new Set<string>(),
    withheld: { projects: null, views: null },
  }),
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
  emitSideEffects: async () => {},
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../utils/intelligence-routing.js", () => ({
  resolveIntelligenceService: (...args: unknown[]) => h.resolveIS(...args),
}));
h.resolveIS.mockImplementation(async () => ({
  client: { analyzeBulkMapping: h.bulk, structure: h.structure },
}));
vi.mock("./import/session.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveImportSession: vi.fn(async () => ({
    sessionId: null,
    sessionSource: "none",
    requestedSessionIgnored: false,
  })),
}));
// Staging is its own suite: here each item "staged" gets a fake document id,
// so the entity's pointer to its source document can be read back.
vi.mock("./intake/record-import-intake.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordImportIntake: vi.fn(
    async (input: { items: ReadonlyArray<{ path: string }> }) => ({
      sourceDocumentIds: input.items.map((it) => `doc:${it.path}`),
      sourceDocumentIdByPath: Object.fromEntries(
        input.items.map((it) => [it.path, `doc:${it.path}`])
      ),
      sourcesFailed: 0,
      sourcesEmpty: 0,
      manifest: "no_session",
    })
  ),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { ImportOrchestrator } from "./import-orchestrator.js";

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

const RUN_SESSION = randomUUID();
const SESSION_PROJECT = randomUUID();
const ctx = () => ({
  workspaceId: null,
  userId: OWNER,
  sessionId: RUN_SESSION,
  trpcCtx: { authenticated: true, userId: OWNER, workspaceId: null },
});
const ROOT = "vault-1";
const PROVIDER = `import:${OWNER}:${ROOT}`;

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
  await q(`insert into projects (id, user_id, name) values ($1,$2,'Synap')`, [
    SESSION_PROJECT,
    OWNER,
  ]);
  await q(
    `insert into focus_sessions (id, user_id, title, goal, project_id) values ($1,$2,'Import run','Import',$3)`,
    [RUN_SESSION, OWNER, SESSION_PROJECT]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds)
     values (gen_random_uuid(),'note','note','kind','system','pod',null,true,'{}'::jsonb,null)`
  );
}, 120_000);

const filedInto = async (title: string) =>
  (
    await q<{ target_entity_id: string }>(
      `select r.target_entity_id from relations r join entities e on e.id = r.source_entity_id
        where e.title = $1 and r.type = 'belongs_to_project'`,
      [title]
    )
  ).rows.map((r) => r.target_entity_id);

const NAMED_PROJECT = randomUUID();

describe("a proposal-less import apply under a run session that has a project", () => {
  it("files no record into the session's project; an op that names a project still files there", async () => {
    await q(
      `insert into projects (id, user_id, name) values ($1,$2,'Hashguard')`,
      [NAMED_PROJECT, OWNER]
    );
    // No proposalId: this is the DIRECT path (`apply` with a proposalId goes
    // through the approval door instead, covered by its own suite).
    await new ImportOrchestrator(ctx()).apply({
      source: "markdown",
      operations: [
        {
          op: "create_entity",
          ref: "n0",
          profileSlug: "note",
          title: "Loose apply note",
          properties: {},
        },
        {
          op: "create_entity",
          ref: "n1",
          profileSlug: "note",
          title: "Named apply note",
          projectId: NAMED_PROJECT,
          properties: {},
        },
      ] as never,
      idempotencyKey: "placement-direct-apply",
    });
    for (const t of ["Loose apply note", "Named apply note"]) {
      const { rows } = await q(
        `select id from entities where title = $1 and deleted_at is null`,
        [t]
      );
      expect(rows).toHaveLength(1);
    }
    expect(await filedInto("Loose apply note")).toEqual([]);
    expect([...new Set(await filedInto("Named apply note"))]).toEqual([
      NAMED_PROJECT,
    ]);
  });
});
