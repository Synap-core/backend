/**
 * Where a PDF made on the pod lands, and who can read it (finding 3725e619),
 * plus `pdf.from_document`'s floor and what it sends the engine. Driven on
 * PGlite through the REAL runner (`runPdfFromDocument`, `runPdfVerb`), the
 * REAL document read floor (`loadReadableDocument`), THE one door for outside
 * media (`holdExternalMedia` → `acquireMediaBytes` → `storeDocumentFromBuffer`
 * and the bytes ledger `findHeldFileBySha256`, then
 * `createGovernedFileEntityForStoredDocument` → `entities.create`, with its
 * placement and home rules) and the REAL file read floor
 * (`readableFileEntity`). Stubbed: the engine (a `fetch` that answers like
 * Stirling and records what it was sent), object storage (an in-memory map),
 * the governance gate (`checkPermissionOrPropose`: allowed, or a proposal
 * when the test says so), audit and side effects. The `derived_from` edge
 * goes to a recording caller; where `relations.create` would place it is
 * read through ITS placement rule (`inheritRelationWorkspaceId`) on the real
 * rows.
 *
 * Pinned:
 *  - a PRIVATE document's PDF is un-homed: its owner reads it, a member of
 *    the space the caller was working in cannot, neither the file nor its
 *    stored bytes (`documents` row with no space), and its edge is
 *    owner-private (the caller's lens and the default space are never the
 *    home);
 *  - reuse never widens: an owner-only PDF never takes a space's held file
 *    with the same bytes, and is never handed back to a later call;
 *  - a document read in a space gives a PDF homed in that space, which a
 *    member of it reads;
 *  - an existing file verb (`pdf.compress`) gets the same placement: a
 *    private source gives an un-homed file;
 *  - an agent's run whose write the gate proposes returns `proposed`, link
 *    `pending`, and makes no edge;
 *  - a document the caller cannot read is refused before the engine's
 *    convert route is called, and nothing is written;
 *  - the engine off returns `PDF_ENGINE_OFF` and writes nothing;
 *  - the `.md` the engine receives has no `:::synap` directive: embeds are
 *    their prose, section fences are gone, a code fence keeps its text.
 *
 * NOT covered: a real Stirling (its Markdown rendering), production Postgres
 * (tables come from the Drizzle definitions without FKs/NOT NULL/enums), the
 * relations door, and the capability door's own agent ladder.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  objects: new Map<string, Buffer>(),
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
vi.mock("@synap/storage", () => {
  const notFound = (key: string) =>
    Object.assign(new Error(`no object ${key}`), {
      code: "STORAGE_OBJECT_NOT_FOUND",
    });
  return {
    storage: {
      async upload(path: string, bytes: Buffer) {
        h.objects.set(path, Buffer.from(bytes));
        return { path, url: `memory://${path}`, size: bytes.length };
      },
      buildPath: (...parts: string[]) => parts.join("/"),
      async downloadBuffer(key: string) {
        const b = h.objects.get(key);
        if (!b) throw notFound(key);
        return b;
      },
      async downloadStream(key: string) {
        const b = h.objects.get(key);
        if (!b) throw notFound(key);
        const { Readable } = await import("node:stream");
        const body = Readable.from([b]);
        return {
          body,
          size: b.length,
          contentType: "application/octet-stream",
          cancel: () => void body.destroy(),
        };
      },
      async delete(key: string) {
        h.objects.delete(key);
      },
    },
  };
});
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", () => ({ emitSideEffects: async () => {} }));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { checkPermissionOrPropose } from "../../../utils/permission-check.js";
import { readableFileEntity } from "../../../routers/file-upload.js";
import { loadReadableDocument } from "../../../utils/document-edit-access.js";
import { inheritRelationWorkspaceId } from "../../../lib/relation-workspace-inherit.js";
import { runPdfFromDocument, runPdfVerb } from "../run-pdf-verb.js";

const OWNER = randomUUID();
const MEMBER = randomUUID(); // an editor of TEAM, never the owner of the sources
const STRANGER = randomUUID(); // owns a private document OWNER cannot read
const AGENT = randomUUID();
const TEAM = randomUUID();
const ENGINE = "http://stirling.test:8080";
const PDF = Buffer.from("%PDF-1.7\nprinted\n%%EOF");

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

/** A text document with an entity holding it, placed as given. */
async function documentWithEntity(opts: {
  owner?: string;
  title: string;
  content: string;
  /** The document's own space. */
  workspaceId: string | null;
  /** The holding entity's placement (pod-wide when both null). */
  entityWorkspaceId?: string | null;
  entityHome?: string | null;
}): Promise<{ documentId: string; entityId: string }> {
  const owner = opts.owner ?? OWNER;
  const documentId = randomUUID();
  const entityId = randomUUID();
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, mime_type, size, content_revision)
     values ($1,$2,$3,$4,'markdown','text/markdown',$5,1)`,
    [documentId, owner, opts.workspaceId, opts.title, opts.content.length]
  );
  await q(
    `insert into document_versions (id, document_id, version, content, size, author, author_id)
     values ($1,$2,1,$3,$4,'user',$5)`,
    [randomUUID(), documentId, opts.content, opts.content.length, owner]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, home_workspace_id, type, title, document_id)
     values ($1,$2,$3,$4,'note',$5,$6)`,
    [
      entityId,
      owner,
      opts.entityWorkspaceId ?? null,
      opts.entityHome ?? null,
      opts.title,
      documentId,
    ]
  );
  return { documentId, entityId };
}

/** The engine: answers UP, records each convert call, returns a PDF. */
const engine = {
  converts: [] as Array<{ url: string; body: string }>,
  fetch: vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/v1/info/status")) {
      return new Response(JSON.stringify({ status: "UP" }), { status: 200 });
    }
    const body = init?.body ? await new Response(init.body).text() : "";
    engine.converts.push({ url, body });
    return new Response(PDF, {
      status: 200,
      headers: { "content-type": "application/pdf" },
    });
  }),
};

/** The `derived_from` edges asked of the relations door. */
const edges: Array<Record<string, unknown>> = [];
const caller = {
  create: async (input: Record<string, unknown>) => {
    edges.push(input);
    return { id: randomUUID() };
  },
};

const ctx = (over: Record<string, unknown> = {}) => ({
  userId: OWNER,
  // The space the caller was working in: never where the PDF lands.
  workspaceId: TEAM,
  agentUserId: null,
  sessionId: null,
  ...over,
});

async function placement(entityId: string) {
  const { rows } = await q<{
    workspace_id: string | null;
    home_workspace_id: string | null;
  }>(`select workspace_id, home_workspace_id from entities where id = $1`, [
    entityId,
  ]);
  return { workspace: rows[0]!.workspace_id, home: rows[0]!.home_workspace_id };
}

/** The space of a file's stored bytes (its `documents` row). */
async function bytesSpace(fileEntityId: string): Promise<string | null> {
  const { rows } = await q<{ workspace_id: string | null }>(
    `select d.workspace_id from documents d join entities e on e.document_id = d.id where e.id = $1`,
    [fileEntityId]
  );
  return rows[0]!.workspace_id;
}

/** Where `relations.create` lands an edge asked of it (its one rule). */
async function edgeSpace(
  edge: Record<string, unknown>
): Promise<string | null> {
  const { rows } = await q<{ id: string; workspace_id: string | null }>(
    `select id, workspace_id from entities where id = any($1::uuid[])`,
    [[edge.sourceEntityId, edge.targetEntityId]]
  );
  const ws = new Map(rows.map((r) => [r.id, r.workspace_id]));
  return inheritRelationWorkspaceId(
    [
      ws.get(edge.sourceEntityId as string) ?? null,
      ws.get(edge.targetEntityId as string) ?? null,
    ],
    (edge.workspaceId as string | undefined) ?? null
  );
}

async function counts() {
  const e = await q<{ n: number }>(`select count(*)::int as n from entities`);
  const d = await q<{ n: number }>(`select count(*)::int as n from documents`);
  return { entities: e.rows[0]!.n, documents: d.rows[0]!.n };
}

async function refusalOf(p: Promise<unknown>) {
  const err = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(err, "expected a refusal").toBeTruthy();
  return err as { name: string; code: string; errorClass: string };
}

const ORIGINAL_URL = process.env.STIRLING_URL;

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(
    `insert into users (id, email) values ($1,'owner@x.test'),($2,'member@x.test'),($3,'stranger@x.test')`,
    [OWNER, MEMBER, STRANGER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, workspace_type, settings) values ($1,'Team',$2,'team','{}'::jsonb)`,
    [TEAM, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$2,$5,'editor')`,
    [randomUUID(), TEAM, OWNER, randomUUID(), MEMBER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(),'file','File','kind','system','pod',null,true,'{}'::jsonb),
            (gen_random_uuid(),'note','Note','kind','system','pod',null,true,'{}'::jsonb)`
  );
}, 120_000);

beforeEach(() => {
  process.env.STIRLING_URL = ENGINE;
  engine.converts.length = 0;
  engine.fetch.mockClear();
  edges.length = 0;
});
afterEach(() => {
  if (ORIGINAL_URL === undefined) delete process.env.STIRLING_URL;
  else process.env.STIRLING_URL = ORIGINAL_URL;
});

describe("placement: the PDF is readable by exactly its source's readers", () => {
  it("a PRIVATE document gives an un-homed PDF its owner reads and a team member cannot", async () => {
    const src = await documentWithEntity({
      title: "Private brief",
      content: "# Private brief\n\nOnly mine.",
      workspaceId: null,
    });
    const out = await runPdfFromDocument(
      { documentId: src.documentId },
      ctx(),
      { caller },
      { fetch: engine.fetch }
    );
    expect(out.status).toBe("created");
    const fileId = out.fileEntityId!;
    expect(await placement(fileId)).toEqual({ workspace: null, home: null });
    expect((await readableFileEntity(OWNER, fileId)).ok).toBe(true);
    expect(await readableFileEntity(MEMBER, fileId)).toMatchObject({
      ok: false,
      status: 403,
    });
    // Its stored bytes are not the space's either: no space on the row, and
    // the member's document floor does not find it.
    expect(await bytesSpace(fileId)).toBeNull();
    const fileDoc = out.documentId;
    await expect(loadReadableDocument(OWNER, fileDoc)).resolves.toBeTruthy();
    await expect(loadReadableDocument(MEMBER, fileDoc)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // Linked derived_from the document's entity through the door's link
    // step; the edge lands owner-private (both ends pod-wide).
    expect(edges).toEqual([
      {
        sourceEntityId: fileId,
        targetEntityId: src.entityId,
        type: "derived_from",
        workspaceId: TEAM,
        metadata: { origin: "capability", verb: "pdf.from_document" },
      },
    ]);
    expect(await edgeSpace(edges[0]!)).toBeNull();
    expect(out).toMatchObject({
      sourceDocumentId: src.documentId,
      sourceFileIds: [src.entityId],
      link: "linked",
      title: "Private brief (PDF)",
    });
  });

  it("a document read in a space gives a PDF homed there, which a member reads", async () => {
    const src = await documentWithEntity({
      title: "Team brief",
      content: "# Team brief\n\nFor the team.",
      workspaceId: TEAM,
      entityHome: TEAM,
    });
    const out = await runPdfFromDocument(
      { documentId: src.documentId },
      ctx({ workspaceId: null }),
      { caller },
      { fetch: engine.fetch }
    );
    const fileId = out.fileEntityId!;
    expect(await placement(fileId)).toEqual({ workspace: null, home: TEAM });
    expect((await readableFileEntity(MEMBER, fileId)).ok).toBe(true);
    expect(edges[0]).toMatchObject({ workspaceId: TEAM });
  });

  it("an existing file verb gets the same placement: a private PDF compressed stays private", async () => {
    const docId = randomUUID();
    const srcId = randomUUID();
    const key = `files/pod/${randomUUID()}/scan.pdf`;
    h.objects.set(key, PDF);
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, mime_type, size, storage_key)
       values ($1,$2,null,'Scan.pdf','pdf','application/pdf',$3,$4)`,
      [docId, OWNER, PDF.length, key]
    );
    await q(
      `insert into entities (id, user_id, workspace_id, home_workspace_id, type, title, document_id)
       values ($1,$2,null,null,'file','Scan.pdf',$3)`,
      [srcId, OWNER, docId]
    );
    const out = await runPdfVerb(
      "pdf.compress",
      { fileId: srcId },
      ctx(),
      { caller },
      { fetch: engine.fetch }
    );
    const fileId = out.fileEntityId!;
    expect(await placement(fileId)).toEqual({ workspace: null, home: null });
    expect(await readableFileEntity(MEMBER, fileId)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(await bytesSpace(fileId)).toBeNull();
  });

  // The engine answers the same bytes every time, so the bytes ledger
  // (`findHeldFileBySha256`) is in play on every call here.
  it("reuse never widens: an owner-only PDF never takes the space's held file, and is never handed back", async () => {
    const teamDoc = await documentWithEntity({
      title: "Shared brief",
      content: "# Shared",
      workspaceId: TEAM,
      entityHome: TEAM,
    });
    const privateDoc = await documentWithEntity({
      title: "Own brief",
      content: "# Own",
      workspaceId: null,
    });
    const make = (documentId: string, over: Record<string, unknown> = {}) =>
      runPdfFromDocument(
        { documentId },
        ctx(over),
        { caller },
        { fetch: engine.fetch }
      );

    // A file of TEAM holds these bytes.
    const team = await make(teamDoc.documentId, { workspaceId: null });
    const teamFile = team.fileEntityId!;
    expect(await placement(teamFile)).toEqual({ workspace: null, home: TEAM });

    // The private document's PDF, run from TEAM: a NEW owner-only file, never
    // the team's (which TEAM's members read).
    const own = await make(privateDoc.documentId);
    expect(own.fileEntityId).not.toBe(teamFile);
    expect(own.reused).toBeUndefined();
    expect(await placement(own.fileEntityId!)).toEqual({
      workspace: null,
      home: null,
    });

    // Again: an owner-only file is never handed back either.
    const ownAgain = await make(privateDoc.documentId);
    expect(ownAgain.reused).toBeUndefined();
    expect(ownAgain.fileEntityId).not.toBe(own.fileEntityId);

    // TEAM's next call takes TEAM's file, never the owner-only one.
    const teamAgain = await make(teamDoc.documentId, { workspaceId: null });
    expect(teamAgain).toMatchObject({ reused: true, fileEntityId: teamFile });
  });
});

describe("pdf.from_document: who runs it and what it sends", () => {
  it("an agent's run that the gate proposes returns proposed, link pending, no edge", async () => {
    const src = await documentWithEntity({
      title: "Agent's draft",
      content: "Draft.",
      workspaceId: null,
    });
    vi.mocked(checkPermissionOrPropose).mockResolvedValueOnce({
      proposalId: randomUUID(),
      proposalType: "entity.create",
    } as never);
    const out = await runPdfFromDocument(
      { documentId: src.documentId },
      ctx({ agentUserId: AGENT }),
      { caller },
      { fetch: engine.fetch }
    );
    expect(out).toMatchObject({
      status: "proposed",
      link: "pending",
      links: [],
    });
    expect(out.fileEntityId).toBeUndefined();
    expect(edges).toEqual([]);
    // The write was judged as the agent's.
    expect(
      vi.mocked(checkPermissionOrPropose).mock.calls.at(-1)![0]
    ).toMatchObject({ agentUserId: AGENT });
  });

  it("a document the caller cannot read is refused before the engine converts anything; nothing is written", async () => {
    const theirs = await documentWithEntity({
      owner: STRANGER,
      title: "Not yours",
      content: "Secret.",
      workspaceId: null,
    });
    const before = await counts();
    const err = await refusalOf(
      runPdfFromDocument(
        { documentId: theirs.documentId },
        ctx(),
        { caller },
        { fetch: engine.fetch }
      )
    );
    expect(err.code).toBe("DOCUMENT_NOT_READABLE");
    expect(err.errorClass).toBe("permission");
    expect(engine.converts).toEqual([]);
    expect(await counts()).toEqual(before);
  });

  it("the engine OFF: PDF_ENGINE_OFF, the engine is never called, nothing is written", async () => {
    delete process.env.STIRLING_URL;
    const src = await documentWithEntity({
      title: "Waiting",
      content: "Text.",
      workspaceId: null,
    });
    const before = await counts();
    const err = await refusalOf(
      runPdfFromDocument(
        { documentId: src.documentId },
        ctx(),
        { caller },
        { fetch: engine.fetch }
      )
    );
    expect(err.code).toBe("PDF_ENGINE_OFF");
    expect(engine.fetch).not.toHaveBeenCalled();
    expect(await counts()).toEqual(before);
  });

  it("the .md the engine gets has no :::synap directive: embeds are prose, sections unwrapped, fences kept", async () => {
    const content = [
      '::::synap-section{id="intro" owner="ai"}',
      "## Intro",
      "",
      "Opening words.",
      "",
      ':::synap-cell{cellKey="chart-bar"}',
      "```json",
      '{"profileSlug":"task"}',
      "```",
      "",
      "Tasks pile up in Review.",
      ":::",
      "::::",
      "",
      "```md",
      ':::synap-cell{cellKey="kept-as-code"}',
      ":::",
      "```",
    ].join("\n");
    const src = await documentWithEntity({
      title: "Quote",
      content,
      workspaceId: null,
    });
    await runPdfFromDocument(
      { documentId: src.documentId },
      ctx(),
      { caller },
      { fetch: engine.fetch }
    );
    expect(engine.converts).toHaveLength(1);
    const [call] = engine.converts;
    expect(call!.url).toBe(`${ENGINE}/api/v1/convert/markdown/pdf`);
    expect(call!.body).toContain('filename="Quote.md"');
    expect(call!.body).toContain("Opening words.");
    expect(call!.body).toContain("Tasks pile up in Review.");
    // The only `:::synap` left is the one inside a code fence (content).
    const outsideFences = call!.body.replace(/```md[\s\S]*?```/g, "");
    expect(outsideFences).not.toMatch(/:{3,}synap-/);
    expect(call!.body).toContain(':::synap-cell{cellKey="kept-as-code"}');
  });
});
