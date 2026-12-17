/**
 * A source root re-run while its proposal still waits (finding d7f3d867,
 * round 16 on the founder's vault, S1, nothing applied):
 *   run 1 (AI read)            → proposal P1, pending;
 *   run 2 (same files)         → P1 handed back BEFORE the model reads
 *                                anything (it used to read all 12 notes, 48 s);
 *   run 3 (one note edited)    → a new proposal P2 for the folder, and P1
 *                                withdrawn as superseded by P2: ONE live
 *                                proposal for the same files (it used to file
 *                                P2 beside P1; approving both doubled every
 *                                record).
 *
 * Real: analyzeLarge (the corpus job's engine) → the input-key lookup and the
 * source-root lookup (PGlite) → the proposal row → the ONE withdraw door
 * (`withdrawOwnProposal`). Stubbed as in the re-import suite: the governance
 * gate, events, the run session, intake staging; the model answers nothing
 * drawn out, so each note is its own record.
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
vi.mock("@synap/events", () => ({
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

const ctx = () => ({
  workspaceId: null,
  userId: OWNER,
  trpcCtx: { authenticated: true, userId: OWNER, workspaceId: null },
});
const ROOT = "vault-1";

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
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds)
     values (gen_random_uuid(),'note','note','kind','system','pod',null,true,'{}'::jsonb,null)`
  );
}, 120_000);

const analyzeAi = (items: Array<{ path: string; content: string }>) =>
  new ImportOrchestrator(ctx()).analyzeLarge({
    source: "markdown",
    items,
    sourceRootId: ROOT,
    aiStructure: true,
  }) as Promise<{
    proposalId: string | null;
    deduplicated: boolean;
    superseded?: string[];
    supersedeRefused?: unknown[];
  }>;

const proposalRow = async (id: string) =>
  (
    await q<{ status: string; data: Record<string, unknown> }>(
      `select status, data from proposals where id = $1`,
      [id]
    )
  ).rows[0]!;
const pendingOfRoot = async () =>
  (
    await q<{ id: string }>(
      `select id from proposals where status = 'pending' and data ->> 'sourceRootId' = $1`,
      [ROOT]
    )
  ).rows.map((r) => r.id);

const FILES = [
  { path: "notes/higgs.md", content: "Le boson de Higgs, v1." },
  { path: "notes/atlas.md", content: "Atlas au CERN." },
  { path: "notes/cms.md", content: "CMS au CERN." },
];

describe("a source root re-run while its proposal waits", () => {
  it("an unchanged re-run spends no AI; a changed one replaces the waiting proposal", async () => {
    // ── Run 1: the folder read by the AI, its proposal waits ──
    const first = await analyzeAi(FILES);
    expect(first.proposalId).toBeTruthy();
    expect(first.deduplicated).toBe(false);
    expect((await proposalRow(first.proposalId!)).data.sourceRootId).toBe(
      ROOT
    );
    const readsAfterFirst = h.structure.mock.calls.length;
    expect(readsAfterFirst).toBeGreaterThan(0);

    // ── Run 2: same files → P1 back, the model never called ──
    const second = await analyzeAi(FILES);
    expect(second).toMatchObject({
      proposalId: first.proposalId,
      deduplicated: true,
    });
    expect(h.structure.mock.calls.length).toBe(readsAfterFirst);
    expect(await pendingOfRoot()).toEqual([first.proposalId]);

    // ── Run 3: one note edited → P2, and P1 withdrawn as superseded ──
    const edited = FILES.map((f) =>
      f.path === "notes/higgs.md"
        ? { ...f, content: "Le boson de Higgs, v2 : la masse mesurée." }
        : f
    );
    const third = await analyzeAi(edited);
    expect(third.deduplicated).toBe(false);
    expect(third.proposalId).toBeTruthy();
    expect(third.proposalId).not.toBe(first.proposalId);
    expect(third.superseded).toEqual([first.proposalId]);
    expect(third.supersedeRefused).toBeUndefined();
    expect((await proposalRow(first.proposalId!)).status).toBe("withdrawn");
    expect(await pendingOfRoot()).toEqual([third.proposalId]);
  });

  it("another source root's waiting proposal is left alone", async () => {
    const other = (await new ImportOrchestrator(ctx()).analyzeLarge({
      source: "markdown",
      items: [{ path: "x.md", content: "Une autre racine." }],
      sourceRootId: "vault-2",
      aiStructure: true,
    })) as { proposalId: string | null };
    const before = await pendingOfRoot();
    const again = await analyzeAi([
      ...FILES,
      { path: "notes/lhc.md", content: "Le LHC." },
    ]);
    expect(again.superseded).toEqual(before);
    expect((await proposalRow(other.proposalId!)).status).toBe("pending");
  });
});
