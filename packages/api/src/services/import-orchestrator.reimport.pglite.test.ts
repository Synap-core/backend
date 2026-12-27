/**
 * A folder imported twice, then edited and imported again — analyze → apply
 * through the real governed door, on PGlite (intake plan wave 2).
 *
 * Before: the only identity across runs was the name. An edited note linked to
 * the existing one by title and only EMPTY properties were filled, so the edit
 * was silently not applied; an unchanged folder filed a fresh proposal.
 *
 * Now, with `sourceRootId`: each file has a stable key (external link
 * `import:<user>:<root>` + its path), `sourcePath`, `contentHash` and the
 * per-field hashes of what the import wrote:
 *   run 1 (through analyzeLarge, the corpus door's engine) → five keyed notes;
 *   run 2 (same files) → nothing filed;
 *   the person edits a's `stage` and b's body in the pod, deletes e;
 *   run 3 (a.md: stage and body edited; b.md: body edited; c.md moved to
 *     archive/; d.md new) → a's body updated, its `stage` a conflict (the
 *     person's value kept); b a conflict, not applied; c's link follows it;
 *     d created; e listed as deleted in the pod, not re-created;
 *   run 4 (same files) → nothing filed: the conflicts stay listed.
 *
 * Real: markdown adapter → proposal builder → `planReimport` +
 * `readImportSourceLinks` (PGlite) → the proposal row → `apply` →
 * `applyProposalApproval` → the composite materializer (stable-key
 * idempotency, external-link door) → `entities.create` / `entities.update`.
 * Stubbed: the governance gate (granted), review authority, audit, events, the
 * run session and intake staging (fake document ids).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { createHash, randomUUID } from "node:crypto";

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
  // The read around linked notes, spied (the real one runs).
  matchedReads: vi.fn(),
  // Body documents' storage, in memory (a file's note is always a document).
  blobs: new Map<string, string>(),
}));
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => {
      const text = Buffer.isBuffer(body) ? body.toString("utf-8") : body;
      h.blobs.set(key, text);
      const checksum = `sha256:${createHash("sha256").update(text).digest("hex")}`;
      return { url: key, path: key, size: text.length, checksum };
    },
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
  },
}));

vi.mock("./import/import-source-links.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./import/import-source-links.js")>();
  h.matchedReads.mockImplementation(actual.readMatchedRecordEdges);
  return { ...actual, readMatchedRecordEdges: h.matchedReads };
});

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

const ctx = () => ({
  workspaceId: null,
  userId: OWNER,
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
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds)
     values (gen_random_uuid(),'note','note','kind','system','pod',null,true,'{}'::jsonb,null),
            (gen_random_uuid(),'question','question','kind','system','pod',null,true,'{}'::jsonb,null)`
  );
  // The two link types an import files (without them every edge is refused).
  await q(
    `insert into relation_defs (id, slug, display_name, user_id)
     values (gen_random_uuid(),'references','References',$1),
            (gen_random_uuid(),'derived_from','Derived from',$1)`,
    [OWNER]
  );
}, 120_000);

type Reimport = {
  files: number;
  new: number;
  unchanged: number;
  changed: number;
  updated: number;
  conflicts: number;
  moved: number;
  deletedInPod: number;
  missing: number;
  rows: {
    changed: Array<{
      path: string;
      applied: boolean;
      fields: Array<{
        field: string;
        before: string | null;
        after: string | null;
        status: string;
      }>;
    }>;
    moved: Array<{ path: string; from: string; entityId: string }>;
    deletedInPod: Array<{ path: string }>;
    missing: Array<{ path: string }>;
  };
};
type Analyzed = Awaited<ReturnType<ImportOrchestrator["analyze"]>> & {
  reimport?: Reimport;
};

const analyze = async (items: Array<{ path: string; content: string }>) =>
  (await new ImportOrchestrator(ctx()).analyze({
    source: "markdown",
    items,
    sourceRootId: ROOT,
  })) as Analyzed;

const apply = (proposalId: string) =>
  new ImportOrchestrator(ctx()).apply({ source: "markdown", proposalId });

const notes = async () =>
  (
    await q<{
      id: string;
      title: string;
      properties: Record<string, unknown>;
      deleted_at: string | null;
    }>(
      `select id, title, properties, deleted_at from entities where type = 'note' order by title, created_at`
    )
  ).rows;
const live = async () => (await notes()).filter((n) => !n.deleted_at);
// A file's note keeps its text in its body document (never `properties.content`).
const storageKeyOf = async (entityId: string) =>
  (
    await q<{ storage_key: string | null }>(
      `select d.storage_key from entities e join documents d on d.id = e.document_id where e.id = $1`,
      [entityId]
    )
  ).rows[0]?.storage_key ?? undefined;
const bodyOf = async (entityId: string) => {
  const key = await storageKeyOf(entityId);
  return key === undefined ? undefined : h.blobs.get(key);
};
const documentCount = async () =>
  Number(
    (await q<{ n: string }>(`select count(*)::text as n from documents`))
      .rows[0]!.n
  );
const byTitle = async (title: string) =>
  (await live()).find((n) => n.title === title)!;
const proposalCount = async () =>
  Number(
    (await q<{ n: string }>(`select count(*)::text as n from proposals`))
      .rows[0]!.n
  );

const RUN1 = [
  { path: "notes/a.md", content: "---\nstage: draft\n---\nAlpha v1" },
  { path: "notes/b.md", content: "Beta v1" },
  { path: "notes/c.md", content: "Gamma v1" },
  { path: "notes/e.md", content: "Echo v1" },
];
const RUN3 = [
  { path: "notes/a.md", content: "---\nstage: final\n---\nAlpha v2" },
  { path: "notes/b.md", content: "Beta v2" },
  { path: "archive/c.md", content: "Gamma v1" },
  { path: "notes/d.md", content: "Delta v1" },
  { path: "notes/e.md", content: "Echo v1" },
];

describe("a folder imported again", () => {
  it("updates only what the file changed, keeps the person's edits, follows moves", async () => {
    // ── Run 1, through analyzeLarge (the corpus job's engine) ──
    const first = (await new ImportOrchestrator(ctx()).analyzeLarge({
      source: "markdown",
      items: RUN1,
      sourceRootId: ROOT,
    })) as Analyzed;
    expect(first.proposalId).toBeTruthy();
    expect(first.reimport).toMatchObject({ files: 4, new: 4, missing: 0 });
    await apply(first.proposalId!);
    expect((await live()).map((n) => n.title)).toEqual(["a", "b", "c", "e"]);
    const a = await byTitle("a");
    expect(a.properties).toMatchObject({
      stage: "draft",
      sourcePath: "notes/a.md",
      importSourceDocumentId: "doc:notes/a.md",
    });
    expect(a.properties.content).toBeUndefined();
    expect(await bodyOf(a.id)).toContain("Alpha v1");
    const c = await byTitle("c");
    const keys = async () =>
      (
        await q<{ external_id: string; entity_id: string }>(
          `select external_id, entity_id from entity_external_links where provider = $1 order by external_id`,
          [PROVIDER]
        )
      ).rows;
    expect((await keys()).map((l) => l.external_id)).toEqual([
      "notes/a.md",
      "notes/b.md",
      "notes/c.md",
      "notes/e.md",
    ]);

    // ── Run 2: the same files: nothing is filed, nothing returned ──
    const proposalsBefore = await proposalCount();
    const second = await analyze(RUN1);
    expect(second.proposalId).toBeNull();
    expect(second.operations).toEqual([]);
    expect(second.reimport).toMatchObject({ unchanged: 4, new: 0, changed: 0 });
    expect(await proposalCount()).toBe(proposalsBefore);

    // ── The person works in the pod ──
    await q(
      `update entities set properties = properties || '{"stage":"review"}'::jsonb where id = $1`,
      [a.id]
    );
    const b = await byTitle("b");
    h.blobs.set((await storageKeyOf(b.id))!, "Beta edited in pod");
    const e = await byTitle("e");
    await q(`update entities set deleted_at = now() where id = $1`, [e.id]);

    // ── Run 3 ──
    const third = await analyze(RUN3);
    expect(third.proposalId).toBeTruthy();
    expect(third.reimport).toMatchObject({
      files: 5,
      new: 1,
      unchanged: 0,
      changed: 2,
      updated: 1,
      conflicts: 2,
      moved: 1,
      deletedInPod: 1,
      missing: 0,
    });
    const rowA = third.reimport!.rows.changed.find(
      (r) => r.path === "notes/a.md"
    )!;
    expect(rowA.applied).toBe(true);
    expect(rowA.fields).toEqual(
      expect.arrayContaining([
        {
          field: "body",
          before: expect.stringContaining("Alpha v1"),
          after: expect.stringContaining("Alpha v2"),
          status: "update",
        },
        {
          field: "stage",
          before: "review",
          after: "final",
          status: "conflict",
        },
      ])
    );
    expect(
      third.reimport!.rows.changed.find((r) => r.path === "notes/b.md")
    ).toMatchObject({ applied: false });
    expect(third.reimport!.rows.moved).toEqual([
      expect.objectContaining({
        path: "archive/c.md",
        from: "notes/c.md",
        entityId: c.id,
      }),
    ]);
    expect(third.reimport!.rows.deletedInPod.map((r) => r.path)).toEqual([
      "notes/e.md",
    ]);
    await apply(third.proposalId!);

    // a: the file's body, the person's stage. b: the person's body.
    const a3 = await byTitle("a");
    expect(a3.id).toBe(a.id);
    expect(a3.properties).toMatchObject({ stage: "review" });
    expect(await bodyOf(a.id)).toContain("Alpha v2");
    expect(await bodyOf(b.id)).toBe("Beta edited in pod");
    // c moved: the same entity, its path and folder follow the file.
    const c3 = await byTitle("c");
    expect(c3.id).toBe(c.id);
    expect(c3.properties).toMatchObject({
      sourcePath: "archive/c.md",
      folder: "archive",
    });
    expect(
      (await keys()).find((l) => l.external_id === "archive/c.md")?.entity_id
    ).toBe(c.id);
    // d created once; e not re-created.
    expect((await live()).map((n) => n.title)).toEqual(["a", "b", "c", "d"]);

    // ── Run 4: run 3's files again: nothing to file, conflicts still listed ──
    const fourth = await analyze(RUN3);
    expect(fourth.proposalId).toBeNull();
    expect(fourth.operations).toEqual([]);
    expect(fourth.reimport).toMatchObject({
      unchanged: 2,
      changed: 2,
      updated: 0,
      conflicts: 2,
      moved: 0,
      deletedInPod: 1,
      missing: 0,
    });
  }, 120_000);

  it("a short file note gets a body document, and a re-import updates it: still one document", async () => {
    const BODY_ROOT = "vault-body";
    const run = (content: string) =>
      new ImportOrchestrator(ctx()).analyze({
        source: "markdown",
        items: [{ path: "solo/s.md", content }],
        sourceRootId: BODY_ROOT,
      }) as Promise<Analyzed>;
    const docsBefore = await documentCount();

    const first = await run("Short v1");
    await apply(first.proposalId!);
    const s1 = await byTitle("s");
    // The note is far under 600 characters, has no structure: it is a document
    // all the same, and its text is not left as a property.
    expect(s1.properties.content).toBeUndefined();
    expect(await bodyOf(s1.id)).toContain("Short v1");
    expect(await documentCount()).toBe(docsBefore + 1);

    const second = await run("Short v2");
    expect(second.reimport).toMatchObject({ changed: 1, updated: 1 });
    await apply(second.proposalId!);
    const s2 = await byTitle("s");
    expect(s2.id).toBe(s1.id);
    expect(await bodyOf(s2.id)).toContain("Short v2");
    // Updated in place: no second document.
    expect(await documentCount()).toBe(docsBefore + 1);
  }, 120_000);
});

describe("a note the pod already holds, matched by a vault import", () => {
  it("is given the vault's source, so the vault's lists show it", async () => {
    const id = "7a1f0c52-9d0e-4b8a-8c53-2f6f1a0d9e11";
    await q(
      `insert into entities (id, user_id, type, title, properties) values ($1, $2, 'note', 'matched', '{}'::jsonb)`,
      [id, OWNER]
    );
    const run = (await new ImportOrchestrator(ctx()).analyze({
      source: "markdown",
      items: [{ path: "m/matched.md", content: "Already here" }],
      sourceRootId: "vault-match",
    })) as Analyzed;
    await apply(run.proposalId!);
    expect((await byTitle("matched")).properties).toMatchObject({
      importSource: "vault-match",
    });
  }, 120_000);
});

describe("a folder imported again on the AI path (the vault default, founder 14 Dec 2026)", () => {
  const AI_ROOT = "vault-ai";
  const large = (items: Array<{ path: string; content: string }>) =>
    new ImportOrchestrator(ctx()).analyzeLarge({
      source: "markdown",
      items,
      sourceRootId: AI_ROOT,
      aiStructure: true,
    }) as Promise<Analyzed>;

  it("a changed file updates its note (it used to be listed, never applied)", async () => {
    const first = await large([
      { path: "ai/x.md", content: "Xray v1" },
      { path: "ai/y.md", content: "Yankee v1" },
    ]);
    expect(first.reimport).toMatchObject({ files: 2, new: 2 });
    await apply(first.proposalId!);
    const x = await byTitle("x");

    const second = await large([
      { path: "ai/x.md", content: "Xray v2" },
      { path: "ai/y.md", content: "Yankee v1" },
    ]);
    expect(second.reimport).toMatchObject({
      changed: 1,
      updated: 1,
      unchanged: 1,
      new: 0,
    });
    expect(
      second.reimport!.rows.changed.find((r) => r.path === "ai/x.md")
    ).toMatchObject({ applied: true });
    await apply(second.proposalId!);
    const x2 = await byTitle("x");
    expect(x2.id).toBe(x.id);
    expect(await bodyOf(x2.id)).toContain("Xray v2");

    // The same files again: nothing to file.
    const third = await large([
      { path: "ai/x.md", content: "Xray v2" },
      { path: "ai/y.md", content: "Yankee v1" },
    ]);
    expect(third.proposalId).toBeNull();
    expect(third.reimport).toMatchObject({ unchanged: 2, changed: 0 });
  }, 120_000);

  it("the same unread folder read twice by the AI files one proposal, not two", async () => {
    // The model answers differently on every read (a new title each call).
    let n = 0;
    h.structure.mockImplementation(async () => ({
      entities: [
        {
          tempId: "t1",
          profileSlug: "note",
          title: `Atom ${n++}`,
          confidence: 1,
        },
      ],
      relations: [],
    }));
    const files = [
      { path: "dd/p.md", content: "Papa v1" },
      { path: "dd/q.md", content: "Quebec v1" },
    ];
    const read = () =>
      new ImportOrchestrator(ctx()).analyzeLarge({
        source: "markdown",
        items: files,
        sourceRootId: "vault-ai-dedup",
        aiStructure: true,
      }) as Promise<Analyzed & { deduplicated?: boolean }>;
    const first = await read();
    const second = await read();
    expect(first.proposalId).toBeTruthy();
    expect(second.proposalId).toBe(first.proposalId);
    expect(second.deduplicated).toBe(true);
    h.structure.mockImplementation(async () => ({
      entities: [],
      relations: [],
    }));
  }, 120_000);

  it("with no AI to read with, the run is read without it and says so", async () => {
    h.resolveIS.mockRejectedValueOnce(new Error("no intelligence service"));
    const run = (await new ImportOrchestrator(ctx()).analyzeLarge({
      source: "markdown",
      items: [{ path: "fb/z.md", content: "Zulu v1" }],
      sourceRootId: "vault-fallback",
      aiStructure: true,
    })) as Analyzed & {
      quality?: { findings?: Array<{ id: string }> };
    };
    expect(run.proposalId).toBeTruthy();
    expect(run.quality?.findings?.map((f) => f.id)).toContain("ai-unavailable");
  }, 120_000);

  // The vault holds notes that share a name (two "IA.md" in two folders). The
  // AI path filed no identity plan, so the approval met the same-name gate:
  // live, proposal 59631338 stopped on its own second "IA" (finding 27dd4762)
  // and re-import 9f87d016 would have stopped on the note an earlier run made
  // from another file (finding a19f7e22).
  const readTwins = (
    root: string,
    items: Array<{ path: string; content: string }>
  ) =>
    new ImportOrchestrator(ctx()).analyzeLarge({
      source: "markdown",
      items,
      sourceRootId: root,
      aiStructure: true,
    }) as Promise<Analyzed & { proposalId: string | null }>;
  const bodiesOf = async (title: string) =>
    (
      await Promise.all(
        (await live())
          .filter((n) => n.title === title)
          .map(async (n) => (await bodyOf(n.id))?.trim())
      )
    ).sort();

  it("two files with the same name in one run make two notes", async () => {
    const run = await readTwins("vault-twins-1", [
      { path: "tw/one/IA.md", content: "First IA" },
      { path: "tw/two/IA.md", content: "Second IA" },
    ]);
    await apply(run.proposalId!);
    expect(await bodiesOf("IA")).toEqual(["First IA", "Second IA"]);
  }, 120_000);

  it("a new file named like another file's note of an earlier run is a note of its own", async () => {
    const first = await readTwins("vault-twins-2", [
      { path: "ib/one/IB.md", content: "Ib one" },
    ]);
    await apply(first.proposalId!);

    const second = await readTwins("vault-twins-2", [
      { path: "ib/one/IB.md", content: "Ib one" },
      { path: "ib/two/IB.md", content: "Ib two" },
    ]);
    const data = (
      await q<{ data: Record<string, unknown> }>(
        `select data from proposals where id = $1`,
        [second.proposalId]
      )
    ).rows[0]!.data;
    expect(
      Object.values(
        (data.proposedIdentityResolutionByRef ?? {}) as Record<string, unknown>
      )
    ).toEqual([{ verb: "separate" }]);
    await apply(second.proposalId!);
    expect(await bodiesOf("IB")).toEqual(["Ib one", "Ib two"]);
  }, 120_000);
});

describe("a vault copied or moved on disk, imported under its new source id", () => {
  const run = (
    door: "analyze" | "analyzeLarge",
    sourceRootId: string,
    path: string,
    content: string
  ) =>
    new ImportOrchestrator(ctx())[door]({
      source: "markdown",
      items: [{ path, content }],
      sourceRootId,
      ...(door === "analyzeLarge" ? { aiStructure: true } : {}),
    }) as Promise<Analyzed>;

  it.each([
    ["analyze", "Kilo"],
    ["analyzeLarge", "Lima"],
  ] as const)(
    "%s links the note to its record and moves the record's path",
    async (door, title) => {
      const root = (n: number) => `vault-${title}-${n}`;
      const text = `${title} body`;
      const first = await run(door, root(1), `old/${title}.md`, text);
      await apply(first.proposalId!);
      const made = await byTitle(title);

      const moved = `new/${title}.md`;
      const second = await run(door, root(2), moved, text);
      const data = (
        await q<{
          data: {
            identities?: {
              rows: { matchedByName: Array<{ reason?: string }> };
            };
            reimport?: unknown;
          };
        }>(`select data from proposals where id = $1`, [second.proposalId])
      ).rows[0]!.data;
      // A moved file matched on its identical text: said as moved, never as
      // "matched by name only".
      expect(data.identities?.rows.matchedByName).toEqual([]);
      // The count and its rows say it moved.
      expect(data.reimport).toMatchObject({
        new: 0,
        moved: 1,
        rows: { moved: [{ path: moved, from: `old/${title}.md` }] },
      });
      await apply(second.proposalId!);
      const after = (await live()).filter((n) => n.title === title);
      expect(after.map((n) => n.id)).toEqual([made.id]);
      expect(after[0]!.properties).toMatchObject({
        sourcePath: moved,
        folder: "new",
      });
      const links = await q<{ entity_id: string }>(
        `select entity_id from entity_external_links where provider = $1 and external_id = $2`,
        [`import:${OWNER}:${root(2)}`, moved]
      );
      expect(links.rows.map((l) => l.entity_id)).toEqual([made.id]);

      // The same files again: the new link holds, nothing to file.
      const third = await run(door, root(2), moved, text);
      expect(third.proposalId).toBeNull();
      expect(third.reimport).toMatchObject({ unchanged: 1 });
    },
    120_000
  );

  it.each([
    ["analyze", "Mike"],
    ["analyzeLarge", "November"],
  ] as const)(
    "%s links the record a note already gave and files no link again",
    async (door, name) => {
      const passage = `Gravity of ${name} is the only force that has no similar equation in the quantum world.`;
      // Over ATOMIC_NOTE_MAX_CHARS, so its record is not folded into it.
      const body = [
        `See [[${name}Hub]].`,
        passage,
        "A long walk through the notes of that afternoon, nothing else. ".repeat(
          12
        ),
      ].join("\n\n");
      const files = (folder: string) => [
        { path: `${folder}/${name}.md`, content: body },
        { path: `${folder}/${name}Hub.md`, content: `The ${name} hub` },
      ];
      const draws = (title: string) =>
        (h.structure as ReturnType<typeof vi.fn>).mockImplementation(
          async (input: unknown) => ({
            entities: JSON.stringify(input).includes(passage)
              ? [
                  {
                    tempId: "k",
                    profileSlug: "question",
                    title,
                    confidence: 1,
                    properties: { excerpt: passage },
                  },
                ]
              : [],
            relations: [],
          })
        );
      const read = (n: number, folder: string) =>
        new ImportOrchestrator(ctx())[door]({
          source: "markdown",
          items: files(folder),
          sourceRootId: `vault-${name}-${n}`,
          aiStructure: true,
        }) as Promise<Analyzed>;
      const records = async () =>
        (
          await q<{ id: string }>(
            `select id from entities where type = 'question' and title like $1 and deleted_at is null`,
            [`%${name}%`]
          )
        ).rows;

      h.matchedReads.mockClear();
      draws(`Gravity of ${name} has no similar quantum equation`);
      const first = await read(1, "old");
      expect(h.matchedReads).not.toHaveBeenCalled();
      await apply(first.proposalId!);
      expect(await records()).toHaveLength(1);

      draws(`No quantum equation for gravity of ${name}`);
      const second = await read(2, "new");
      const ops = (
        await q<{
          data: {
            operations: Array<{
              op: string;
              profileSlug?: string;
              existingEntityId?: string;
            }>;
          };
        }>(`select data from proposals where id = $1`, [second.proposalId])
      ).rows[0]!.data.operations;
      expect(
        ops.filter((o) => o.op === "create_entity" && !o.existingEntityId)
      ).toEqual([]);
      expect(ops.filter((o) => o.op === "create_relation")).toEqual([]);
      await apply(second.proposalId!);
      expect(await records()).toHaveLength(1);
      const note = await byTitle(name);
      const links = await q<{ type: string }>(
        `select type from relations where source_entity_id = $1`,
        [note.id]
      );
      expect(links.rows.map((r) => r.type)).toEqual(["references"]);
      // One read around the linked notes, on the second run only.
      expect(h.matchedReads).toHaveBeenCalledTimes(1);
    },
    120_000
  );
});

describe("a note read again that gives fewer records than before", () => {
  type Gone = {
    noLongerDrawn: number;
    rows: {
      noLongerDrawn: Array<{
        path: string;
        entityId: string;
        title: string | null;
      }>;
    };
  };

  it.each([
    ["analyze", "Oscar"],
    ["analyzeLarge", "Papa"],
  ] as const)(
    "%s lists the earlier records it neither links nor draws again",
    async (door, name) => {
      const records = [
        {
          title: `Gravity of ${name} has no quantum equation`,
          passage: `Gravity of ${name} is the only force that has no similar equation in the quantum world.`,
        },
        {
          title: `${name} paymaster settles telecom invoices`,
          passage: `A paymaster for ${name} could settle every telecom invoice on behalf of the merchants.`,
        },
      ] as const;
      const [kept, dropped] = records;
      // Two sections, over ATOMIC_NOTE_MAX_CHARS: each passage keeps a record.
      const body = records
        .map((r, i) =>
          [
            `## Part ${i}`,
            r.passage,
            "A long walk through the notes of that afternoon, nothing else. ".repeat(
              8
            ),
          ].join("\n\n")
        )
        .join("\n\n");

      /** What the model draws from the note; `null`: it gives no answer. */
      const draws = (drawn: ReadonlyArray<(typeof records)[number]> | null) =>
        (h.structure as ReturnType<typeof vi.fn>).mockImplementation(
          async () =>
            drawn && {
              entities: drawn.map((r, i) => ({
                tempId: `k${i}`,
                profileSlug: "question",
                title: r.title,
                confidence: 1,
                properties: { excerpt: r.passage },
              })),
              relations: [],
            }
        );
      const read = (n: number, content = body, folder = `run${n}`) =>
        new ImportOrchestrator(ctx())[door]({
          source: "markdown",
          items: [{ path: `${folder}/${name}.md`, content }],
          sourceRootId: `vault-${name}-${n}`,
          aiStructure: true,
        }) as Promise<Analyzed & { reimport?: Reimport & Gone }>;
      const idOf = async (title: string) =>
        (
          await q<{ id: string }>(
            `select id from entities where type = 'question' and title = $1 and deleted_at is null`,
            [title]
          )
        ).rows[0]!.id;
      const row = async (r: (typeof records)[number], path: string) => ({
        path,
        entityId: await idOf(r.title),
        title: r.title,
      });

      draws(records);
      const first = await read(1);
      expect(first.reimport).toMatchObject({ noLongerDrawn: 0 });
      await apply(first.proposalId!);

      // The vault copied: one record drawn again, one not.
      draws([kept]);
      const second = await read(2);
      const gone = [await row(dropped, `run2/${name}.md`)];
      expect(second.reimport).toMatchObject({
        noLongerDrawn: 1,
        rows: { noLongerDrawn: gone },
      });
      const stored = (
        await q<{ data: { reimport: Gone } }>(
          `select data from proposals where id = $1`,
          [second.proposalId]
        )
      ).rows[0]!.data.reimport;
      expect(stored.rows.noLongerDrawn).toEqual(gone);

      // Nothing drawn at all: no edge is left to settle, both are still said.
      draws([]);
      const third = await read(3);
      expect(third.reimport!.noLongerDrawn).toBe(2);
      expect(third.reimport!.rows.noLongerDrawn).toEqual(
        expect.arrayContaining([
          await row(kept, `run3/${name}.md`),
          await row(dropped, `run3/${name}.md`),
        ])
      );

      // No answer from the model is not "nothing drawn".
      draws(null);
      const unanswered = await read(4);
      expect(unanswered.reimport!.noLongerDrawn).toBe(0);

      // Under the same root a changed file is not read again by the model.
      draws([]);
      const changed = await read(1, `${body}\n\nOne more line.`, "run1");
      expect(changed.reimport).toMatchObject({
        changed: 1,
        noLongerDrawn: 0,
      });
      // Nothing was removed.
      expect(await idOf(dropped.title)).toBe(gone[0]!.entityId);
    },
    120_000
  );
});
