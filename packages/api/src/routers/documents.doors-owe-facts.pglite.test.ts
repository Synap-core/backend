/**
 * The document doors OWE their fact in the write's own transaction (durable
 * events E-gamma; the patch, approval and restore doors are driven in
 * `documents.history-on-timeline`), each through its REAL door on PGlite with every
 * @synap/database table and the REAL event outbox (0502):
 *   - `documents.update`, `documents.delete` and `documents.versions.promote`:
 *     one `event_outbox` row of the door's type, and its ONE `events` row is
 *     the audit row, written under the owed fact's id and time (the delivery
 *     adopts it, never a second row);
 *   - an owe that fails (`captureOwedFacts` `failType`) rolls the write
 *     back: the row reads as before the call, nothing is owed or logged, and
 *     an update's new body is never uploaded (the owe precedes the claim).
 *
 * The body door (`setBodyOwingFact`) and a rename-only patch are held to the
 * same two cases.
 *
 * The HUB create (content and url variants): the owed row names the space the
 * document is saved in and the caller's session (a fact with no space starts
 * no automation).
 *
 * NEGATIVE CONTROLS: owe after the commit (outside the door's transaction)
 * and the rollback cases go red (the write stays); owe after the content
 * claim and "never uploaded" goes red; drop `id: owed.id` from the audit row
 * and the one-row cases go red.
 *
 * Stubbed: storage (an in-memory blob map), the audit log (recorded), the
 * read-only guard, and the delivery after commit (the row stays owed, so it
 * can be read).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, relative, resolve } from "node:path";
import { randomUUID, createHash } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** The fact type whose owe fails now (`captureOwedFacts`'s `failType`). */
  failOwe: null as string | null,
  blobs: new Map<string, string>(),
  /** Every audit row the doors wrote. */
  audits: [] as Array<Record<string, unknown>>,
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
    delete: async (key: string) => {
      h.blobs.delete(key);
    },
  },
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined, {
      failType: () => h.failOwe,
    }),
    // Delivered after commit on a pod; here the row stays owed to be read.
    dispatchOwed: async () => 0,
  };
});
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async (opts: Record<string, unknown>) => {
    h.audits.push(opts);
    return null;
  },
}));
// The hub door: its key scope check, and an AI's write granted by the gate.
vi.mock("../middleware/api-key-auth.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { t } =
    await vi.importActual<typeof import("../trpc.js")>("../trpc.js");
  return { ...actual, scopedProcedure: () => t.procedure };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../utils/permission-check.js")>();
  return {
    ...actual,
    checkPermissionOrPropose: async (
      o: Parameters<typeof actual.checkPermissionOrPropose>[0]
    ) =>
      o.source === "intelligence"
        ? { granted: true as const }
        : actual.checkPermissionOrPropose(o),
  };
});
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { db } from "@synap/database";
import { documentsRouter } from "./documents.js";
import { restoreDocument } from "../services/document-delete/restore-document.js";
import { documentsRouter as hubDocumentsRouter } from "./hub-protocol/documents.js";
import { setBodyOwingFact } from "../services/entity-body/create-document-fact.js";
import { materializeApprovedDocument } from "../services/proposals/materialize-approved-document.js";
import {
  writePatch,
  type PatchDocumentRow,
} from "../services/document-patch/apply-document-patch.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = randomUUID();
const WS = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const caller = () =>
  documentsRouter.createCaller({
    authenticated: true,
    userId: USER,
    workspaceId: WS,
  } as never);

/** The owed rows of one document: `{ id, type }`. */
const owedOf = (documentId: string) =>
  q<{ id: string; type: string }>(
    `select id, type from event_outbox where subject_key = $1 order by created_at`,
    [`document:${documentId}`]
  );

/** The `.completed` audit rows of one document action. */
const completedAudits = (action: string) =>
  h.audits.filter(
    (a) =>
      a.subjectType === "document" &&
      a.action === action &&
      a.phase === "completed"
  );

/** A document of the space with one checkpoint; returns its ids. */
async function seedDocument(): Promise<{
  id: string;
  key: string;
  versionId: string;
}> {
  const id = randomUUID();
  const key = `${USER}/document/${id}.md`;
  h.blobs.set(key, "# Seeded\n\nBody.\n");
  await q(
    `insert into documents (id, title, type, mime_type, workspace_id, user_id, storage_key, current_version, content_revision, size, metadata, created_at, updated_at)
     values ($1,'Seeded','markdown','text/markdown',$2,$3,$4,1,1,0,'{}'::jsonb,now(),now())`,
    [id, WS, USER, key]
  );
  const versionId = randomUUID();
  await q(
    `insert into document_versions (id, document_id, version, content, size, author, author_id, created_at)
     values ($1,$2,1,'# Seeded',0,'user',$3,now())`,
    [versionId, id, USER]
  );
  return { id, key, versionId };
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    USER,
    "owner@x.test",
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [WS, USER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, USER]
  );
}, 120_000);

beforeEach(() => {
  h.failOwe = null;
  h.audits = [];
});

describe("documents.update owes its fact in the update's transaction", () => {
  it("one owed row, and its ONE events row is the audit row under the owed id", async () => {
    const doc = await seedDocument();
    await caller().update({
      documentId: doc.id,
      title: "Renamed",
    } as never);
    const owed = await owedOf(doc.id);
    expect(owed.map((o) => o.type)).toEqual(["document.update.completed"]);
    const audits = completedAudits("update");
    expect(audits).toHaveLength(1);
    expect(audits[0]!.id).toBe(owed[0]!.id);
    // The audit row's payload is as before.
    expect(audits[0]!.data).toMatchObject({ id: doc.id, title: "Renamed" });
  });

  it("a failed owe rolls the update back: the title stays, the body is never uploaded", async () => {
    const doc = await seedDocument();
    const body = h.blobs.get(doc.key);
    h.failOwe = "document.update.completed";
    await expect(
      caller().update({
        documentId: doc.id,
        title: "Never",
        baseRevision: 1,
        delta: [{ content: "# Never\n\nNew body.\n" }],
      } as never)
    ).rejects.toThrow();
    const [row] = await q<{ title: string; content_revision: number }>(
      `select title, content_revision from documents where id = $1`,
      [doc.id]
    );
    expect(row).toEqual({ title: "Seeded", content_revision: 1 });
    expect(h.blobs.get(doc.key)).toBe(body);
    expect(await owedOf(doc.id)).toEqual([]);
    expect(completedAudits("update")).toEqual([]);
  });
});

describe("a new body document owes its create in the create's transaction", () => {
  const write = (title: string) =>
    setBodyOwingFact(
      db,
      {
        entityId: randomUUID(),
        userId: USER,
        workspaceId: WS,
        title,
        provenance: { createdByKind: "human", createdByUserId: USER },
        text: "A long enough body.",
        forceDocument: true,
      },
      null
    );
  const titled = async (title: string) =>
    q<{ id: string }>(`select id from documents where title = $1`, [title]);

  it("one owed row", async () => {
    const made = await write("Body kept");
    expect((await titled("Body kept")).map((r) => r.id)).toEqual([
      made.documentId,
    ]);
    expect((await owedOf(made.documentId!)).map((o) => o.type)).toEqual([
      "document.create.completed",
    ]);
  });

  it("a failed owe leaves no document", async () => {
    h.failOwe = "document.create.completed";
    await expect(write("Body refused")).rejects.toThrow("owe failed");
    expect(await titled("Body refused")).toEqual([]);
  });
});

describe("the hub create names the saved document's space and the session", () => {
  const session = randomUUID();

  it.each([
    ["content", { content: "# Hub\n\nBody." }],
    ["url", { url: "https://example.test/a.pdf" }],
  ])("%s", async (_kind, body) => {
    const made = (await hubDocumentsRouter
      .createCaller({ userId: USER, scopes: [], sessionId: session } as never)
      .createDocument({
        userId: USER,
        workspaceId: WS,
        title: `Hub ${_kind}`,
        ...body,
      })) as { documentId: string };
    const [saved] = await q<{ workspace_id: string }>(
      `select workspace_id from documents where id = $1`,
      [made.documentId]
    );
    expect(saved!.workspace_id).toBe(WS);
    const owed = await q<{
      workspace_id: string | null;
      session_id: string | null;
    }>(
      `select workspace_id, payload->>'sessionId' as session_id
         from event_outbox where subject_key = $1`,
      [`document:${made.documentId}`]
    );
    expect(owed).toEqual([{ workspace_id: WS, session_id: session }]);
  });
});

describe("a rename-only patch owes its fact in the rename's transaction", () => {
  const rename = (id: string, key: string) =>
    writePatch({
      doc: {
        id,
        title: "Seeded",
        type: "markdown",
        mimeType: "text/markdown",
        workspaceId: WS,
        userId: USER,
        storageKey: key,
        metadata: {},
      } as unknown as PatchDocumentRow,
      base: { revision: 1 },
      baseContent: "# Seeded",
      newContent: "# Seeded",
      author: { kind: "user", id: USER },
      message: "Rename",
      diagnostics: { items: [] },
      rename: { before: "Seeded", after: "Renamed" },
    });

  it("one owed row", async () => {
    const doc = await seedDocument();
    await rename(doc.id, doc.key);
    expect((await owedOf(doc.id)).map((o) => o.type)).toEqual([
      "document.update.completed",
    ]);
  });

  it("a failed owe rolls the rename back, nothing owed", async () => {
    const doc = await seedDocument();
    h.failOwe = "document.update.completed";
    await expect(rename(doc.id, doc.key)).rejects.toThrow();
    const [row] = await q<{ title: string }>(
      `select title from documents where id = $1`,
      [doc.id]
    );
    expect(row!.title).toBe("Seeded");
    expect(await owedOf(doc.id)).toEqual([]);
  });
});

describe("documents.delete owes its fact in the delete's transaction", () => {
  it("one owed row, and its ONE events row is the audit row under the owed id", async () => {
    const doc = await seedDocument();
    await caller().delete({ documentId: doc.id });
    const owed = await owedOf(doc.id);
    expect(owed.map((o) => o.type)).toEqual(["document.delete.completed"]);
    const audits = completedAudits("delete");
    expect(audits).toHaveLength(1);
    expect(audits[0]!.id).toBe(owed[0]!.id);
    // A soft delete: the row and its body stay, so it can come back.
    const [row] = await q<{ deleted: boolean }>(
      `select deleted_at is not null as deleted from documents where id = $1`,
      [doc.id]
    );
    expect(row).toEqual({ deleted: true });
    expect(h.blobs.has(doc.key)).toBe(true);
  });

  it("documents.restore owes its own, and the document is live again", async () => {
    const doc = await seedDocument();
    await caller().delete({ documentId: doc.id });
    await caller().restore({ documentId: doc.id });
    expect((await owedOf(doc.id)).map((o) => o.type).sort()).toEqual([
      "document.delete.completed",
      "document.restore.completed",
    ]);
    expect(completedAudits("restore")).toHaveLength(1);
    const [row] = await q<{ live: boolean }>(
      `select deleted_at is null as live from documents where id = $1`,
      [doc.id]
    );
    expect(row).toEqual({ live: true });
  });

  it("a failed owe leaves the document and its body, nothing owed or logged", async () => {
    const doc = await seedDocument();
    h.failOwe = "document.delete.completed";
    await expect(caller().delete({ documentId: doc.id })).rejects.toThrow();
    const [n] = await q<{ n: number }>(
      `select count(*)::int as n from documents where id = $1 and deleted_at is null`,
      [doc.id]
    );
    expect(n!.n).toBe(1);
    expect(h.blobs.has(doc.key)).toBe(true);
    expect(await owedOf(doc.id)).toEqual([]);
    expect(completedAudits("delete")).toEqual([]);
  });
});

describe("documents.versions.promote owes its fact in the release's transaction", () => {
  it("one owed row, and its ONE events row is the audit row under the owed id", async () => {
    const doc = await seedDocument();
    await caller().versions.promote({
      documentId: doc.id,
      versionId: doc.versionId,
    });
    const owed = await owedOf(doc.id);
    expect(owed.map((o) => o.type)).toEqual(["document.release.completed"]);
    const audits = completedAudits("release");
    expect(audits).toHaveLength(1);
    expect(audits[0]!.id).toBe(owed[0]!.id);
  });

  it("a failed owe rolls the release back: no release, no pointer, nothing owed or logged", async () => {
    const doc = await seedDocument();
    h.failOwe = "document.release.completed";
    await expect(
      caller().versions.promote({
        documentId: doc.id,
        versionId: doc.versionId,
      })
    ).rejects.toThrow();
    const [row] = await q<{ released_version_id: string | null }>(
      `select released_version_id from documents where id = $1`,
      [doc.id]
    );
    expect(row!.released_version_id).toBeNull();
    const [version] = await q<{ kind: string | null }>(
      `select kind from document_versions where id = $1`,
      [doc.versionId]
    );
    expect(version!.kind).not.toBe("release");
    expect(await owedOf(doc.id)).toEqual([]);
    expect(completedAudits("release")).toEqual([]);
  });
});

/**
 * A PERSON'S (or an approved agent's) new document owes its create in the
 * create's transaction, whichever door wrote it: the router's `create`
 * (markdown and html page) and `upload`, `makePage`, and the approval writer
 * (`materializeApprovedDocument`: a body, an html page, an external link).
 * Each: exactly one owed `document.create.completed` row, and a failed owe
 * leaves no document. Red without the fix: the row is written, nothing owed.
 */
describe("a new document owes its create in the create's transaction", () => {
  const html = "<!doctype html><html><body><h1>Hi</h1></body></html>";
  const titled = (title: string) =>
    q<{ id: string }>(`select id from documents where title = $1`, [title]);

  const doors: Array<{
    name: string;
    title: string;
    write: (title: string) => Promise<void>;
  }> = [
    {
      name: "documents.create (markdown)",
      title: "Created md",
      write: async (title) => {
        await caller().create({ title, content: "# Body" } as never);
      },
    },
    {
      name: "documents.create (html page)",
      title: "Created page",
      write: async (title) => {
        await caller().create({ title, type: "html", content: html } as never);
      },
    },
    {
      name: "documents.upload",
      title: "Uploaded",
      write: async (title) => {
        await caller().upload({
          title,
          content: "plain words",
          type: "markdown",
        } as never);
      },
    },
    {
      name: "approved body (materializeApprovedDocument)",
      title: "Approved body",
      write: async (title) => {
        await materializeApprovedDocument({
          documentId: randomUUID(),
          title,
          content: "# Approved",
          userId: USER,
          workspaceId: WS,
          sessionId: null,
          sourceProposalId: null,
          draftedByAgentUserId: null,
        });
      },
    },
    {
      name: "approved html page (materializeApprovedDocument)",
      title: "Approved page",
      write: async (title) => {
        await materializeApprovedDocument({
          documentId: randomUUID(),
          title,
          type: "html",
          content: html,
          userId: USER,
          workspaceId: WS,
          sessionId: null,
          sourceProposalId: null,
          draftedByAgentUserId: null,
        });
      },
    },
    {
      name: "approved external link (materializeApprovedDocument)",
      title: "Approved link",
      write: async (title) => {
        await materializeApprovedDocument({
          documentId: randomUUID(),
          title,
          url: "https://example.test/page",
          userId: USER,
          workspaceId: WS,
          sessionId: null,
          sourceProposalId: null,
          draftedByAgentUserId: null,
        });
      },
    },
    {
      name: "documents.makePage (a new page)",
      title: "Seeded",
      write: async () => {
        const source = await seedDocument();
        await caller().makePage({
          documentId: source.id,
          type: "page",
          template: "blank",
        });
      },
    },
  ];

  it.each(doors)("$name owes exactly one create fact", async (door) => {
    const before = await q<{ n: number }>(
      `select count(*)::int as n from event_outbox where type = 'document.create.completed'`
    );
    await door.write(door.title);
    const after = await q<{ n: number }>(
      `select count(*)::int as n from event_outbox where type = 'document.create.completed'`
    );
    expect(after[0]!.n - before[0]!.n).toBe(1);
  });

  it.each(doors)("$name: a failed owe leaves no document", async (door) => {
    const rows = () =>
      q<{ n: number }>(`select count(*)::int as n from documents`);
    const before = (await rows())[0]!.n;
    h.failOwe = "document.create.completed";
    await expect(door.write(door.title + " refused")).rejects.toThrow();
    h.failOwe = null;
    // makePage's source is seeded first (one row), the others write nothing.
    const seeded = door.name.startsWith("documents.makePage") ? 1 : 0;
    expect((await rows())[0]!.n).toBe(before + seeded);
    expect(await titled(door.title + " refused")).toEqual([]);
  });
});

/**
 * EVERY caller of the content-write door owes, or is named here with why it
 * writes no new content. A new door that writes a version without a fact was
 * how a page's edits never reached its timeline.
 */
describe("every file that claims a document revision owes its fact", () => {
  const PACKAGES = resolve(HERE, "../../..");
  const NO_FACT: Record<string, string> = {
    // Checkpoint-only: the content does not change.
    "api/src/services/document-patch/draft-merge.ts": "checkpoint",
    // One-time maintenance, not a person's or an agent's edit.
    "api/src/services/document-title/backfill-title-heading.ts": "backfill",
    "database/src/scripts/backfill-yjs-version-rows.ts": "checkpoint",
    // The door itself.
    "database/src/utils/claim-document-revision.ts": "door",
  };

  const callers = ["api/src", "database/src", "jobs/src"].flatMap((root) =>
    (readdirSync(resolve(PACKAGES, root), { recursive: true }) as string[])
      .map((f) => resolve(PACKAGES, root, f))
      .filter((f) => f.endsWith(".ts") && !/\.test\.ts$|__tests__/.test(f))
      .map((f) => ({
        file: relative(PACKAGES, f),
        source: readFileSync(f, "utf8"),
      }))
      .filter((f) => /\bclaimDocumentRevision\(/.test(f.source))
  );

  it("finds the known doors", () => {
    expect(callers.map((c) => c.file)).toEqual(
      expect.arrayContaining([
        "api/src/routers/documents.ts",
        "api/src/routers/proposals/apply-approval.ts",
        "api/src/services/document-patch/apply-document-patch.ts",
        "jobs/src/workers/snapshot-worker.ts",
      ])
    );
  });

  it("each one owes, unless it is named as writing no new content", () => {
    const silent = callers
      .filter((c) => !NO_FACT[c.file] && !/\boweEvent\(/.test(c.source))
      .map((c) => c.file);
    expect(silent).toEqual([]);
  });
});

/**
 * NEGATIVE CONTROL: answer `doc.title` in `restoreDocument` and the admin's
 * null goes red; drop its read of a live document and the two absent ones do.
 */
describe("documents.restore names the document only to who can read it", () => {
  const POD_ADMIN = randomUUID();
  const restoreAs = (userId: string, documentId: string) =>
    documentsRouter
      .createCaller({ authenticated: true, userId } as never)
      .restore({ documentId });
  /** A person's own document, in no space. */
  const seedPrivate = async (deleted: boolean, metadata = {}) => {
    const id = randomUUID();
    await q(
      `insert into documents (id, title, type, workspace_id, user_id, metadata, deleted_at)
       values ($1, 'A private matter', 'markdown', null, $2, $3::jsonb, $4)`,
      [id, USER, JSON.stringify(metadata), deleted ? new Date() : null]
    );
    return id;
  };

  beforeAll(async () => {
    const space = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1, 'admin@x.test', 'human')`,
      [POD_ADMIN]
    );
    await q(
      `insert into workspaces (id, name, owner_id, settings, system_slug) values ($1, 'Pod Admin', $2, '{}'::jsonb, 'pod-admin')`,
      [space, POD_ADMIN]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), space, POD_ADMIN]
    );
  });

  it("a pod admin brings a member's private document back without its title; its owner reads it", async () => {
    const id = await seedPrivate(true);
    await expect(restoreAs(POD_ADMIN, id)).resolves.toEqual({
      documentId: id,
      title: null,
      restored: true,
    });
    await expect(restoreAs(USER, id)).resolves.toEqual({
      documentId: id,
      title: "A private matter",
      restored: false,
    });
    const again = await seedPrivate(true);
    await expect(restoreAs(USER, again)).resolves.toMatchObject({
      title: "A private matter",
      restored: true,
    });
  });

  it("a live document a pod admin cannot read answers as one that does not exist", async () => {
    const missing = await restoreAs(POD_ADMIN, randomUUID()).catch(
      (e: unknown) => e
    );
    expect(missing).toMatchObject({ code: "NOT_FOUND" });
    for (const metadata of [{}, { importItem: { kind: "url" } }]) {
      const id = await seedPrivate(false, metadata);
      await expect(restoreAs(POD_ADMIN, id)).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: (missing as Error).message,
      });
    }
  });

  it("the undo of an approved delete finds it back already, unnamed", async () => {
    const id = await seedPrivate(false);
    await expect(
      restoreDocument({
        documentId: id,
        userId: POD_ADMIN,
        deleteApproved: true,
      })
    ).resolves.toEqual({ documentId: id, title: null, restored: false });
  });
});
