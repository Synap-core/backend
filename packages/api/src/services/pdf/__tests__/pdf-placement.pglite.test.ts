/**
 * Where a PDF made on the pod lands, and who can read it (finding 3725e619),
 * plus `pdf.from_document`'s floor and what it sends the engine. Driven on
 * PGlite through the REAL runner (`runPdfFromDocument`, `runPdfVerb`), the
 * REAL document read floor (`loadReadableDocument`), THE one door for outside
 * media (`holdExternalMedia`, its `home`: owner-only or the sources' space)
 * down to the REAL governed file create (`entities.create`, with its
 * placement and home rules) and the REAL file read floor
 * (`readableFileEntity`). Stubbed: the engine (a `fetch` that answers like
 * Stirling and records what it was sent), object storage (an in-memory map),
 * the governance gate (`checkPermissionOrPropose`: allowed, or a proposal
 * when the test says so), audit and side effects. The `derived_from` edge
 * goes to a recording caller: the relations door has its own suites.
 *
 * Pinned:
 *  - a PRIVATE document's PDF is un-homed: its owner reads it, a member of
 *    the space the caller was working in cannot (the caller's lens and the
 *    default space are never the home);
 *  - a document read in a space gives a PDF homed in that space, which a
 *    member of it reads;
 *  - an existing file verb (`pdf.compress`) gets the same placement: a
 *    private source gives an un-homed file;
 *  - an agent's run whose write the gate proposes returns `proposed`, link
 *    `pending`, and makes no edge;
 *  - a document the caller cannot read is refused before the engine's
 *    convert route is called, and nothing is written;
 *  - a person who only READS the document's space is refused
 *    (`PDF_RESULT_NOT_KEPT`) before the engine converts anything, and the
 *    Export menu's read (`pdfOfDocumentKeep`) says so before any run;
 *  - a person who reads released versions only: a document never released is
 *    refused before anything is sent (and by the Export menu's read), and a
 *    released one prints its release;
 *  - the engine off returns `PDF_ENGINE_OFF` and writes nothing;
 *  - the `.md` the engine receives has no `:::synap` directive: embeds are
 *    their prose, section fences are gone, a code fence keeps its text;
 *  - an HTML page (no owning entity, as "Make a page" writes it) goes as
 *    stored to the HTML route and its PDF is kept in the page's space; an
 *    engine that stops answering is `PDF_ENGINE_DOWN` with nothing written; a
 *    whiteboard is still refused.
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
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Not about events: the fact an entity door owes in its write's
  // transaction is stubbed (durable events E-gamma).
  ...(await import("../../../__tests__/owed-facts.js")).stubOwedFacts(),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { checkPermissionOrPropose } from "../../../utils/permission-check.js";
import { readableFileEntity } from "../../../routers/file-upload.js";
import {
  pdfOfDocumentKeep,
  runPdfFromDocument,
  runPdfVerb,
} from "../run-pdf-verb.js";

const OWNER = randomUUID();
const MEMBER = randomUUID(); // an editor of TEAM, never the owner of the sources
const STRANGER = randomUUID(); // owns a private document OWNER cannot read
const VIEWER = randomUUID(); // reads TEAM, may not add to it
// Reads PROJECT's shared documents, as released; has a seat in ELSEWHERE, so a
// PDF they make is theirs to keep.
const GUEST = randomUUID();
const ELSEWHERE = randomUUID();
const AGENT = randomUUID();
const PROJECT = randomUUID();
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

/** The pod's own browser, which prints web pages. */
const BROWSER = "http://page-render:3000";
/** What the browser was asked to print. */
const printed = (i = 0) =>
  JSON.parse(engine.converts[i]!.body) as {
    html: string;
    setJavaScriptEnabled: boolean;
    options: { headerTemplate?: string };
  };

/** The engine: answers UP, records each convert call, returns a PDF. */
const engine = {
  converts: [] as Array<{ url: string; body: string }>,
  fetch: vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/v1/info/status")) {
      return new Response(JSON.stringify({ status: "UP" }), { status: 200 });
    }
    if (url === `${BROWSER}/pressure`) return new Response("{}");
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

/** The space of the stored document under a new file (null = pod-personal). */
async function documentSpace(documentId: string) {
  const { rows } = await q<{ workspace_id: string | null }>(
    `select workspace_id from documents where id = $1`,
    [documentId]
  );
  expect(rows, `document ${documentId}`).toHaveLength(1);
  return rows[0]!.workspace_id;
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
const ORIGINAL_BROWSER = process.env.PAGE_RENDER_URL;

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(
    `insert into users (id, email) values ($1,'owner@x.test'),($2,'member@x.test'),($3,'stranger@x.test'),($4,'viewer@x.test')`,
    [OWNER, MEMBER, STRANGER, VIEWER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, workspace_type, settings) values ($1,'Team',$2,'team','{}'::jsonb)`,
    [TEAM, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$2,$5,'editor'),($6,$2,$7,'viewer')`,
    [randomUUID(), TEAM, OWNER, randomUUID(), MEMBER, randomUUID(), VIEWER]
  );
  await q(`insert into users (id, email) values ($1,'guest@x.test')`, [GUEST]);
  await q(
    `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'guest')`,
    [randomUUID(), PROJECT, GUEST]
  );
  await q(
    `insert into workspaces (id, name, owner_id, workspace_type, settings) values ($1,'Elsewhere',$2,'personal','{}'::jsonb)`,
    [ELSEWHERE, GUEST]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), ELSEWHERE, GUEST]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(),'file','File','kind','system','pod',null,true,'{}'::jsonb),
            (gen_random_uuid(),'note','Note','kind','system','pod',null,true,'{}'::jsonb)`
  );
}, 120_000);

beforeEach(() => {
  process.env.STIRLING_URL = ENGINE;
  process.env.PAGE_RENDER_URL = BROWSER;
  engine.converts.length = 0;
  engine.fetch.mockClear();
  edges.length = 0;
});
afterEach(() => {
  if (ORIGINAL_URL === undefined) delete process.env.STIRLING_URL;
  else process.env.STIRLING_URL = ORIGINAL_URL;
  if (ORIGINAL_BROWSER === undefined) delete process.env.PAGE_RENDER_URL;
  else process.env.PAGE_RENDER_URL = ORIGINAL_BROWSER;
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
    // Linked derived_from the document's entity, with no space on the edge.
    expect(edges).toEqual([
      {
        sourceEntityId: fileId,
        targetEntityId: src.entityId,
        type: "derived_from",
        metadata: { origin: "capability", verb: "pdf.from_document" },
      },
    ]);
    // Through the media door, owner-only: the stored document has no space
    // either (pod-personal bytes), never the caller's lens (TEAM).
    expect(await documentSpace(out.documentId)).toBeNull();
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
    expect(await documentSpace(out.documentId)).toBe(TEAM);
    expect(edges).toEqual([
      {
        sourceEntityId: fileId,
        targetEntityId: src.entityId,
        type: "derived_from",
        workspaceId: TEAM,
        metadata: { origin: "capability", verb: "pdf.from_document" },
      },
    ]);
  });

  it("a session's document gives a PDF that is its maker's own", async () => {
    const src = await documentWithEntity({
      owner: MEMBER,
      title: "Session notes",
      content: "# Session notes",
      workspaceId: TEAM,
      entityHome: TEAM,
    });
    const session = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status) values ($1,$2,$3,'g','active')`,
      [session, MEMBER, TEAM]
    );
    await q(
      `insert into artifacts (id, session_id, workspace_id, user_id, kind, title, ref_id, props)
       values ($1,$2,$3,$4,'document','Notes',$5,'{"expectedLabel":"session-document"}'::jsonb)`,
      [randomUUID(), session, TEAM, MEMBER, src.documentId]
    );
    const out = await runPdfFromDocument(
      { documentId: src.documentId },
      ctx({ userId: MEMBER }),
      { caller },
      { fetch: engine.fetch }
    );
    const fileId = out.fileEntityId!;
    expect(await placement(fileId)).toEqual({ workspace: null, home: null });
    expect(await documentSpace(out.documentId)).toBeNull();
    expect((await readableFileEntity(MEMBER, fileId)).ok).toBe(true);
    // OWNER owns the space, and is not in the session.
    expect((await readableFileEntity(OWNER, fileId)).ok).toBe(false);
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
    expect(await documentSpace(out.documentId)).toBeNull();
    expect(await readableFileEntity(MEMBER, fileId)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(edges).toEqual([
      {
        sourceEntityId: fileId,
        targetEntityId: srcId,
        type: "derived_from",
        metadata: { origin: "capability", verb: "pdf.compress" },
      },
    ]);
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

  it("a person who only READS the document's space: PDF_RESULT_NOT_KEPT before the engine converts anything; nothing is written", async () => {
    const src = await documentWithEntity({
      title: "Team notes",
      content: "# Team notes\n\nRead by all.",
      workspaceId: TEAM,
      entityHome: TEAM,
    });
    const before = await counts();
    const err = await refusalOf(
      runPdfFromDocument(
        { documentId: src.documentId },
        ctx({ userId: VIEWER, workspaceId: TEAM }),
        { caller },
        { fetch: engine.fetch }
      )
    );
    expect(err.code).toBe("PDF_RESULT_NOT_KEPT");
    expect(err.errorClass).toBe("permission");
    expect(engine.converts).toEqual([]);
    expect(edges).toEqual([]);
    expect(await counts()).toEqual(before);
  });

  it("the Export menu's read says the same before any run: read_only for a viewer, ok for an editor and for a private document's owner", async () => {
    const team = await documentWithEntity({
      title: "Team plan",
      content: "Plan.",
      workspaceId: TEAM,
      entityHome: TEAM,
    });
    const mine = await documentWithEntity({
      title: "Mine",
      content: "Mine.",
      workspaceId: null,
    });
    expect(await pdfOfDocumentKeep(VIEWER, team.documentId)).toBe("read_only");
    expect(await pdfOfDocumentKeep(MEMBER, team.documentId)).toBe("ok");
    expect(await pdfOfDocumentKeep(OWNER, mine.documentId)).toBe("ok");
    expect(engine.fetch).not.toHaveBeenCalled();
  });

  describe("a person who reads released versions only", () => {
    const shared = async (title: string, content: string) => {
      const src = await documentWithEntity({
        title,
        content,
        workspaceId: null,
      });
      await q(
        `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values ($1,$2,$3,$4,'visible_to')`,
        [randomUUID(), OWNER, src.entityId, PROJECT]
      );
      return src;
    };
    const print = (documentId: string, userId: string) =>
      runPdfFromDocument(
        { documentId },
        ctx({ userId, workspaceId: null }),
        { caller },
        { fetch: engine.fetch }
      );

    it("never released: refused, nothing is sent and nothing is written; the Export menu's read says so too", async () => {
      const src = await shared("Unreleased", "WORKING DRAFT");
      const before = await counts();
      const err = await refusalOf(print(src.documentId, GUEST));
      expect(engine.converts).toEqual([]);
      expect(err.code).toBe("DOCUMENT_NOT_READABLE");
      expect(err.errorClass).toBe("permission");
      expect(await counts()).toEqual(before);
      expect(
        (await refusalOf(pdfOfDocumentKeep(GUEST, src.documentId))).code
      ).toBe("DOCUMENT_NOT_READABLE");
      // The owner of the same document still prints it.
      await print(src.documentId, OWNER);
      expect(engine.converts[0]!.body).toContain("WORKING DRAFT");
    });

    it("released: the release is printed, never the newer draft", async () => {
      const src = await shared("Released", "NEWER DRAFT");
      const release = randomUUID();
      await q(
        `insert into document_versions (id, document_id, version, content, size, author, author_id, kind, release_number, released_by, released_at)
         values ($1,$2,2,'AGREED TEXT',11,'user',$3,'release',1,$3,now())`,
        [release, src.documentId, OWNER]
      );
      await q(`update documents set released_version_id = $2 where id = $1`, [
        src.documentId,
        release,
      ]);
      await print(src.documentId, GUEST);
      expect(engine.converts[0]!.body).toContain("AGREED TEXT");
      expect(engine.converts[0]!.body).not.toContain("NEWER DRAFT");
    });
  });

  it("the Export menu's read never says ok for a trashed document (the run would refuse it)", async () => {
    const gone = await documentWithEntity({
      title: "Trashed",
      content: "Gone.",
      workspaceId: null,
    });
    await q(`update documents set deleted_at = now() where id = $1`, [
      gone.documentId,
    ]);
    const err = await refusalOf(pdfOfDocumentKeep(OWNER, gone.documentId));
    expect(err.code).toBe("DOCUMENT_NOT_READABLE");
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

describe("pdf.from_document prints an HTML page", () => {
  const PAGE =
    "<!doctype html><html><head><style>h1{color:var(--synap-primary)}</style></head><body><h1>Offer</h1></body></html>";

  /** A document with no owning entity, stored as given. */
  async function bareDocument(type: string, mime: string, content: string) {
    const id = randomUUID();
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, mime_type, size, content_revision)
       values ($1,$2,$3,'Offer',$4,$5,$6,1)`,
      [id, OWNER, TEAM, type, mime, content.length]
    );
    await q(
      `insert into document_versions (id, document_id, version, content, size, author, author_id)
       values ($1,$2,1,$3,$4,'user',$5)`,
      [randomUUID(), id, content, content.length, OWNER]
    );
    return id;
  }

  it("goes on the paper asked for, its own words kept; paper that is none is refused unsent", async () => {
    const documentId = await bareDocument("html", "text/html", PAGE);
    const run = (paper: Record<string, string>) =>
      runPdfFromDocument(
        { documentId, paper },
        ctx({ workspaceId: null }),
        { caller },
        { fetch: engine.fetch }
      );
    await run({ paper: "letter", header: "title" });
    expect(printed().html).toContain("<h1>Offer</h1>");
    expect(printed().html).toContain("@page{size:letter portrait;margin:20mm;");
    expect(printed().options.headerTemplate).toContain(">Offer<");
    await expect(run({ paper: "a9" })).rejects.toThrow();
    expect(engine.converts).toHaveLength(1);
  });

  it("slides go as stored, whatever paper is asked", async () => {
    const documentId = await bareDocument("html", "text/html", PAGE);
    await q(`update documents set metadata = $2::jsonb where id = $1`, [
      documentId,
      JSON.stringify({ madeFrom: { recipe: { type: "slides" } } }),
    ]);
    await runPdfFromDocument(
      { documentId, paper: { paper: "letter" } },
      ctx({ workspaceId: null }),
      { caller },
      { fetch: engine.fetch }
    );
    expect(printed().html).toContain("<h1>Offer</h1>");
    expect(printed().html).not.toContain("@page");
  });

  it("needs the pod's browser, never Stirling", async () => {
    const documentId = await bareDocument("html", "text/html", PAGE);
    const run = () =>
      runPdfFromDocument(
        { documentId },
        ctx({ workspaceId: null }),
        { caller },
        { fetch: engine.fetch }
      );
    delete process.env.STIRLING_URL;
    expect((await run()).status).toBe("created");
    process.env.STIRLING_URL = ENGINE;
    delete process.env.PAGE_RENDER_URL;
    expect((await refusalOf(run())).code).toBe("PDF_ENGINE_OFF");
  });

  it("goes with its own design to the pod's browser, its scripts off; the PDF is kept in the page's space with nothing to link to", async () => {
    const documentId = await bareDocument("html", "text/html", PAGE);
    const out = await runPdfFromDocument(
      { documentId },
      ctx({ workspaceId: null }),
      { caller },
      { fetch: engine.fetch }
    );
    expect(engine.converts).toHaveLength(1);
    expect(engine.converts[0]!.url).toBe(`${BROWSER}/pdf`);
    expect(printed().html).toContain("h1{color:var(--synap-primary)}");
    expect(printed().html).toContain("@page{size:A4 portrait");
    expect(printed().setJavaScriptEnabled).toBe(false);
    expect(out).toMatchObject({
      status: "created",
      title: "Offer (PDF)",
      mimeType: "application/pdf",
      sourceDocumentId: documentId,
      link: "none",
    });
    expect(await placement(out.fileEntityId!)).toEqual({
      workspace: null,
      home: TEAM,
    });
  });

  it("an engine that stops answering is PDF_ENGINE_DOWN, never an empty PDF", async () => {
    const documentId = await bareDocument("html", "text/html", PAGE);
    const before = await counts();
    const err = await refusalOf(
      runPdfFromDocument(
        { documentId },
        ctx(),
        { caller },
        {
          fetch: async (url: string, init?: RequestInit) => {
            if (url.endsWith("/pressure")) {
              return engine.fetch(url, init);
            }
            throw new TypeError("fetch failed");
          },
        }
      )
    );
    expect(err.code).toBe("PDF_ENGINE_DOWN");
    expect(await counts()).toEqual(before);
  });

  it("a whiteboard is still refused before the engine converts anything", async () => {
    const documentId = await bareDocument(
      "whiteboard",
      "application/json",
      "{}"
    );
    const err = await refusalOf(
      runPdfFromDocument(
        { documentId },
        ctx(),
        { caller },
        { fetch: engine.fetch }
      )
    );
    expect(err.code).toBe("NOT_A_TEXT_DOCUMENT");
    expect(engine.converts).toEqual([]);
  });
});

describe("pdf.from_document prints the RELEASE when there is one (versions plan b24e4f1a, slice 5)", () => {
  /**
   * A document with three checkpoints: v1 a draft, v2 release 1, v3 a newer
   * draft (the live body). Returns the ids; the release pointer is NOT set.
   */
  async function released() {
    const src = await documentWithEntity({
      title: "Charter",
      content: "# Charter\n\nDRAFT ONE TEXT.",
      workspaceId: null,
    });
    const rel = randomUUID();
    const draft3 = randomUUID();
    await q(
      `insert into document_versions (id, document_id, version, content, size, author, author_id, kind, release_number, released_by, released_at)
       values ($1,$2,2,'# Charter\n\nRELEASE ONE TEXT.',10,'user',$3,'release',1,$3,now())`,
      [rel, src.documentId, OWNER]
    );
    await q(
      `insert into document_versions (id, document_id, version, content, size, author, author_id)
       values ($1,$2,3,'# Charter\n\nNEWER DRAFT TEXT.',10,'user',$3)`,
      [draft3, src.documentId, OWNER]
    );
    return { ...src, rel, draft3 };
  }
  const point = (documentId: string, versionId: string | null) =>
    q(`update documents set released_version_id=$1 where id=$2`, [
      versionId,
      documentId,
    ]);
  const print = (documentId: string) =>
    runPdfFromDocument(
      { documentId },
      ctx(),
      { caller },
      { fetch: engine.fetch }
    );

  it("a released document prints its release, not the newer draft, and records which version", async () => {
    const s = await released();
    await point(s.documentId, s.rel);
    const out = await print(s.documentId);
    expect(engine.converts[0]!.body).toContain("RELEASE ONE TEXT.");
    expect(engine.converts[0]!.body).not.toContain("NEWER DRAFT TEXT.");
    expect(out).toMatchObject({
      status: "created",
      sourceDocumentId: s.documentId,
      sourceVersionId: s.rel,
      releaseNumber: 1,
    });
    // The provenance rides the ONE derived_from edge, over origin + verb.
    expect(edges).toEqual([
      {
        sourceEntityId: out.fileEntityId,
        targetEntityId: s.entityId,
        type: "derived_from",
        metadata: {
          origin: "capability",
          verb: "pdf.from_document",
          sourceVersionId: s.rel,
          releaseNumber: "1",
        },
      },
    ]);
  });

  it("a document never released prints the live body and records no version (unchanged)", async () => {
    const s = await released();
    const out = await print(s.documentId);
    expect(engine.converts[0]!.body).toContain("NEWER DRAFT TEXT.");
    expect(out.sourceVersionId).toBeUndefined();
    expect(out.releaseNumber).toBeUndefined();
    expect(edges[0]!.metadata).toEqual({
      origin: "capability",
      verb: "pdf.from_document",
    });
  });

  it("a pointer to a draft, another document's release, or nothing prints the live body", async () => {
    const mine = await released();
    const other = await released();
    for (const pointer of [mine.draft3, other.rel, randomUUID()]) {
      await point(mine.documentId, pointer);
      engine.converts.length = 0;
      edges.length = 0;
      const out = await print(mine.documentId);
      expect(engine.converts[0]!.body).toContain("NEWER DRAFT TEXT.");
      expect(engine.converts[0]!.body).not.toContain("RELEASE ONE TEXT.");
      expect(out.sourceVersionId).toBeUndefined();
      expect(edges[0]!.metadata).toEqual({
        origin: "capability",
        verb: "pdf.from_document",
      });
    }
  });
});
