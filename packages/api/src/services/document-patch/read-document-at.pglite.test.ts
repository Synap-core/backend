/**
 * The `at` READ (versions plan b24e4f1a, Track 2 slice 2), through the REAL
 * tRPC door (`documents.getAt`) and the REAL agent door (hub
 * `documents.getDocument`, behind MCP `synap_get_document` and Hub REST), the
 * REAL resolver SQL on PGlite and the REAL version-storage reader; only the
 * blob store is in memory and the read floor is a plain row read (the floor
 * has its own suites: documents.owner.pglite.test.ts).
 *
 * Rows rule out:
 *  - a bare integer read as a version NUMBER (DOC's draft holds `version` 1,
 *    release 1 holds `version` 3);
 *  - a release pointer served without the (id, document_id, kind) join: OTHER
 *    points at DOC's release (foreign), LOST at no row (dangling), and both
 *    answer "no release yet", never DOC's text;
 *  - a version id of another document served;
 *  - an edit `revision` on a read of anything but `latest` (THE guard,
 *    `servedRevision`: negative control below);
 *  - a whiteboard's version read through a markdown path.
 *
 * Negative control (run on a negctl branch): make `servedRevision` return
 * `{ revision: contentRevision }` always; the "no revision" cases go red.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  blobs: new Map<string, string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});

vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    downloadBuffer: async (key: string) => {
      const text = h.blobs.get(key);
      if (text === undefined) throw new Error(`no blob ${key}`);
      return Buffer.from(text, "utf-8");
    },
  },
}));

// The read floor has its own suites; here it is the row, or NOT_FOUND.
vi.mock("../../utils/document-edit-access.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    loadReadableDocument: vi.fn(async (_userId: string, id: string) => {
      const { documents, documentReadColumns, eq } =
        await import("@synap/database");
      const { TRPCError } = await import("@trpc/server");
      const db = h.db as {
        select: (c: unknown) => {
          from: (t: unknown) => { where: (w: unknown) => Promise<unknown[]> };
        };
      };
      const [row] = await db
        .select(documentReadColumns)
        .from(documents)
        .where(eq(documents.id, id));
      if (!row) throw new TRPCError({ code: "NOT_FOUND" });
      return row;
    }),
  };
});
vi.mock("../../middleware/api-key-auth.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../middleware/api-key-auth.js")>();
  const { t } =
    await vi.importActual<typeof import("../../trpc.js")>("../../trpc.js");
  return { ...actual, scopedProcedure: () => t.procedure };
});
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { documentsRouter } from "../../routers/documents.js";
import { documentsRouter as hubDocumentsRouter } from "../../routers/hub-protocol/documents.js";

const PERSON = randomUUID();

const DOC = randomUUID(); // markdown: a draft, two releases, the pointer on release 2
const OTHER = randomUUID(); // its pointer names DOC's release (foreign)
const LOST = randomUUID(); // its pointer names no row (dangling)
const NEVER = randomUUID(); // never released
const BOARD = randomUUID(); // a whiteboard: its versions hold board snapshots
const PDF = randomUUID(); // stored bytes: versions read as base64

const V_DRAFT = randomUUID(); // DOC draft, version 1
const V_R1 = randomUUID(); // DOC release 1 "approved", version 3
const V_R2 = randomUUID(); // DOC release 2 "approved", version 5
const V_YJS = randomUUID(); // DOC: a row the realtime server wrote inline
const V_OTHER = randomUUID(); // OTHER's own draft
const V_BOARD = randomUUID(); // BOARD's snapshot
const V_PDF = randomUUID(); // PDF's stored version

const LATEST_BODY = "# Plan\n\nThe text as it is now.\n";
const BOARD_SNAPSHOT = JSON.stringify({ store: { "shape:a": { x: 1 } } });

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const type = BASIC.test(c.getSQLType())
      ? c.getSQLType().replace(/\(.*\)/, "")
      : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function doc(
  id: string,
  type: string,
  opts: { storageKey?: string; mimeType?: string; pointer?: string } = {}
) {
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_key, mime_type,
       current_version, last_saved_version, content_revision, metadata, released_version_id,
       size, created_at, updated_at)
     values ($1,$2,null,'Doc',$3,$4,$5,6,5,9,'{}'::jsonb,$6,0,now(),now())`,
    [
      id,
      PERSON,
      type,
      opts.storageKey ?? null,
      opts.mimeType ?? null,
      opts.pointer ?? null,
    ]
  );
}

async function version(
  id: string,
  documentId: string,
  v: number,
  body: { stored?: string; inline?: string; mimeType?: string },
  release?: { number: number; label?: string }
) {
  const storageKey = body.stored !== undefined ? `versions/${id}` : null;
  if (body.stored !== undefined) h.blobs.set(storageKey!, body.stored);
  await q(
    `insert into document_versions (id, document_id, version, content, storage_key, mime_type,
       size, author, author_id, kind, release_number, label, released_by, released_at, created_at)
     values ($1,$2,$3,$4,$5,$6,0,'user',$7,$8,$9,$10,$11,$12,now())`,
    [
      id,
      documentId,
      v,
      body.inline ?? (body.stored ?? "").slice(0, 10),
      storageKey,
      body.mimeType ?? "text/markdown",
      PERSON,
      release ? "release" : "draft",
      release?.number ?? null,
      release?.label ?? null,
      release ? PERSON : null,
      release ? new Date("2026-12-01T00:00:00Z") : null,
    ]
  );
}

const ctx = {
  userId: PERSON,
  authenticated: true,
  workspaceId: null,
} as never;
const trpc = () => documentsRouter.createCaller(ctx);
const hub = () =>
  hubDocumentsRouter.createCaller({
    ...(ctx as object),
    scopes: ["hub-protocol.read"],
  } as never);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const name of ["documents", "document_versions", "entities"]) {
    await h.client!.exec(ddlFor(byName.get(name)!));
  }

  h.blobs.set(`docs/${DOC}`, LATEST_BODY);
  await doc(DOC, "markdown", {
    storageKey: `docs/${DOC}`,
    mimeType: "text/markdown",
    pointer: V_R2,
  });
  await version(V_DRAFT, DOC, 1, { stored: "# Plan\n\nA first draft.\n" });
  await version(
    V_R1,
    DOC,
    3,
    { stored: "# Plan\n\nRelease one.\n" },
    { number: 1, label: "approved" }
  );
  await version(
    V_R2,
    DOC,
    5,
    { stored: "# Plan\n\nRelease two.\n" },
    { number: 2, label: "approved" }
  );
  await version(V_YJS, DOC, 2, { inline: "yjs:AAECAw==" });

  await doc(OTHER, "markdown", { pointer: V_R1 });
  await version(V_OTHER, OTHER, 1, { inline: "Other's own draft." });
  await doc(LOST, "markdown", { pointer: randomUUID() });
  await doc(NEVER, "markdown");

  await doc(BOARD, "whiteboard", { mimeType: "application/json" });
  await version(V_BOARD, BOARD, 1, {
    stored: BOARD_SNAPSHOT,
    mimeType: "application/json",
  });

  await doc(PDF, "pdf", { mimeType: "application/pdf" });
  await version(V_PDF, PDF, 1, {
    stored: "%PDF-1.4 bytes",
    mimeType: "application/pdf",
  });
});

describe("documents.getAt — which state is served", () => {
  it("latest (default) is the document as it is now, with its edit revision", async () => {
    const out = await trpc().getAt({ documentId: DOC });
    expect(out.content).toBe(LATEST_BODY);
    expect(out).toMatchObject({ revision: 9 });
    expect(out.at).toMatchObject({
      contract: 1,
      asked: "latest",
      ref: "latest",
      isLatest: true,
      versionId: null,
      release: null,
    });
  });

  it("released is the release the pointer names, from that version's storage", async () => {
    const out = await trpc().getAt({ documentId: DOC, at: "released" });
    expect(out.content).toBe("# Plan\n\nRelease two.\n");
    expect(out.at).toMatchObject({
      ref: "released",
      isLatest: false,
      versionId: V_R2,
      version: 5,
      release: { number: 2, label: "approved", releasedBy: PERSON },
    });
  });

  it("a bare integer is a RELEASE number, never the version number", async () => {
    const out = await trpc().getAt({ documentId: DOC, at: "1" });
    // Version 1 is the draft; release 1 is the row holding version 3.
    expect(out.content).toBe("# Plan\n\nRelease one.\n");
    expect(out.at).toMatchObject({
      ref: "release",
      versionId: V_R1,
      version: 3,
    });
  });

  it("a label reads the newest release carrying it", async () => {
    const out = await trpc().getAt({ documentId: DOC, at: "approved" });
    expect(out.at).toMatchObject({ ref: "label", versionId: V_R2 });
  });

  it("a version id reads that row, a draft included", async () => {
    const out = await trpc().getAt({ documentId: DOC, at: V_DRAFT });
    expect(out.content).toBe("# Plan\n\nA first draft.\n");
    expect(out.at).toMatchObject({
      ref: "version",
      versionId: V_DRAFT,
      version: 1,
      release: null,
    });
  });

  it("no read but latest carries an edit revision", async () => {
    for (const at of ["released", "1", "approved", V_DRAFT]) {
      const out = await trpc().getAt({ documentId: DOC, at });
      expect(out, at).not.toHaveProperty("revision");
      expect(out.document, at).not.toHaveProperty("contentRevision");
      expect(out.at.isLatest, at).toBe(false);
    }
  });
});

describe("documents.getAt — a miss is typed, never another row", () => {
  const missing = (documentId: string, at: string, reasonCode: string) =>
    expect(trpc().getAt({ documentId, at })).rejects.toMatchObject({
      code: "NOT_FOUND",
      cause: { reasonCode },
    });

  it("a document never released: released answers 'no release yet'", async () => {
    await missing(NEVER, "released", "NO_RELEASE");
    await missing(NEVER, "1", "RELEASE_NOT_FOUND");
    await missing(NEVER, "approved", "RELEASE_NOT_FOUND");
  });

  it("a pointer naming ANOTHER document's release reads as no release", async () => {
    await missing(OTHER, "released", "NO_RELEASE");
  });

  it("a dangling pointer reads as no release", async () => {
    await missing(LOST, "released", "NO_RELEASE");
  });

  it("another document's version id is not found here", async () => {
    await missing(DOC, V_OTHER, "VERSION_NOT_FOUND");
    await missing(OTHER, V_R1, "VERSION_NOT_FOUND");
  });

  it("a release number past int4 is no release (never a database error)", async () => {
    await missing(DOC, "99999999999999", "RELEASE_NOT_FOUND");
    await missing(DOC, "0", "RELEASE_NOT_FOUND");
  });

  it("a row holding realtime editor state is refused, not served", async () => {
    await expect(
      trpc().getAt({ documentId: DOC, at: V_YJS })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      cause: { reasonCode: "VERSION_NOT_READABLE" },
    });
  });
});

describe("documents.getAt — every document type resolves through the same path", () => {
  it("a whiteboard version is its stored board snapshot, as stored", async () => {
    const out = await trpc().getAt({ documentId: BOARD, at: V_BOARD });
    expect(out.content).toBe(BOARD_SNAPSHOT);
    expect(out).not.toHaveProperty("revision");
    expect(out.document.type).toBe("whiteboard");
  });

  // Reverting lines: read-document-at `return served(…)` (latest, version);
  // documents.ts `isBoardDocument(…)` in `getVersionPreview`.
  it("an older board's copies of records are served by no read: latest, a version, a preview", async () => {
    const board = randomUUID();
    const row = randomUUID();
    const body = (properties: object) =>
      JSON.stringify({
        store: {
          "shape:card": {
            type: "entityCard",
            props: { entityId: "e-1", title: "Ana", properties },
          },
        },
      });
    h.blobs.set(`docs/${board}`, body({ note: "secret" }));
    await doc(board, "whiteboard", {
      storageKey: `docs/${board}`,
      mimeType: "application/json",
    });
    await version(row, board, 1, {
      stored: body({ note: "secret" }),
      mimeType: "application/json",
    });
    const latest = await trpc().getAt({ documentId: board });
    const saved = await trpc().getAt({ documentId: board, at: row });
    const preview = await trpc().getVersionPreview({ versionId: row });
    for (const { content } of [latest, saved, preview])
      expect(content).toBe(body({}));
  });

  it("a whiteboard has no readable markdown form", async () => {
    await expect(
      trpc().getAt({ documentId: BOARD, at: V_BOARD, format: "readable" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("a pdf version is its stored bytes in base64, like the latest read", async () => {
    const out = await trpc().getAt({ documentId: PDF, at: V_PDF });
    expect(Buffer.from(out.content, "base64").toString("utf-8")).toBe(
      "%PDF-1.4 bytes"
    );
  });
});

describe("hub getDocument (MCP synap_get_document, Hub REST) — at", () => {
  const read = (documentId: string, at?: string) =>
    hub().getDocument({
      documentId,
      userId: PERSON,
      ...(at !== undefined ? { at } : {}),
    });

  it("at latest: the plain projection, its revision, and which ref resolved", async () => {
    const out = (await read(DOC, "latest")).document;
    expect(out).toMatchObject({
      id: DOC,
      content: LATEST_BODY,
      revision: 9,
      version: 6,
      versionId: null,
      isLatest: true,
      at: { ref: "latest", isLatest: true },
    });
  });

  it("a release: its text, its version row, NO revision", async () => {
    const out = (await read(DOC, "released")).document;
    expect(out).toMatchObject({
      content: "# Plan\n\nRelease two.\n",
      version: 5,
      versionId: V_R2,
      isLatest: false,
      at: { ref: "released", release: { number: 2 } },
      diagnostics: null,
    });
    expect(out).not.toHaveProperty("revision");
  });

  it("no non-latest agent read carries a revision", async () => {
    for (const at of ["released", "2", "approved", V_DRAFT]) {
      const out = (await read(DOC, at)).document;
      expect(out, at).not.toHaveProperty("revision");
      expect(out, at).toMatchObject({ isLatest: false });
    }
  });

  it("a whiteboard version: its snapshot as stored, no sections, no revision", async () => {
    const out = (await read(BOARD, V_BOARD)).document;
    expect(out).toMatchObject({
      type: "whiteboard",
      content: BOARD_SNAPSHOT,
      sections: [],
      versionId: V_BOARD,
    });
    expect(out).not.toHaveProperty("revision");
  });

  it("a miss is the typed NOT_FOUND, not a 500", async () => {
    await expect(read(NEVER, "released")).rejects.toMatchObject({
      code: "NOT_FOUND",
      cause: { reasonCode: "NO_RELEASE" },
    });
    await expect(read(OTHER, "released")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
