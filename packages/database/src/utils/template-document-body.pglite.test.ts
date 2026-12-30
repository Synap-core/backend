/**
 * A page a template ships follows the template while nobody changed it (gap 5,
 * plan df4792f8): the REAL create door, the REAL re-sync an update runs
 * (`reconcileWorkspaceFromDefinition`, accepted "update") and the REAL content
 * door, on PGlite, with an in-memory store.
 *
 * Pinned:
 *  (1) birth records each body as the template gave it (`body:<slug>`);
 *  (2) an update writes the template's new body over a page nobody changed,
 *      the page's declared reads included, and the former body stays a
 *      version; a dry run names the page and writes nothing;
 *  (3) a page a person changed is kept and the template's is offered
 *      (`edited`); their yes takes it on the next update;
 *  (4) a page the person deleted is neither written nor made again;
 *  (5) a space recorded before bodies were: its baseline comes from the
 *      version it installed, so an unchanged page follows and a changed one
 *      is asked about; with no installed version, nothing is overwritten.
 *
 * Not seen here: the layer-two apply around the re-sync, and the pod admin
 * page (it draws the shared preview rows).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("../schema/index.js");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("../client-pg.js", async () => {
  const db = await h.init();
  // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
  const sql = {
    unsafe: async (text: string, params?: unknown[]) =>
      (await h.client!.query(text, params ?? [])).rows,
  };
  return { db, sql, getDb: async () => db };
});

const blobs = vi.hoisted(() => new Map<string, string>());
vi.mock("@synap/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/storage")>();
  const { fileChecksum } = await import("@synap/storage/checksum");
  return {
    ...actual,
    storage: {
      upload: vi.fn(async (key: string, content: string | Buffer) => {
        blobs.set(key, String(content));
        return {
          url: `mem://${key}`,
          path: key,
          size: String(content).length,
          checksum: fileChecksum(content),
        };
      }),
      downloadBuffer: vi.fn(async (key: string) => {
        const body = blobs.get(key);
        if (body === undefined) throw new Error(`no blob at ${key}`);
        return Buffer.from(body, "utf-8");
      }),
      buildPath: (u: string, k: string, id: string, ext: string) =>
        `${u}/${k}/${id}.${ext}`,
    },
  };
});

import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import { createWorkspaceFromDefinition } from "./create-workspace-from-definition.js";
import { reconcileWorkspaceFromDefinition } from "./reconcile-workspace-from-definition.js";
import { claimDocumentRevision } from "./claim-document-revision.js";
import { setHtmlPageReads } from "./html-page.js";
import { registerTemplateBodyWriter } from "./template-body-writer.js";
import {
  answerTemplateItems,
  recordTemplateGiven,
  TEMPLATE_RECORD_KINDS,
  type TemplateGiven,
} from "./template-given.js";

// The reconcile writes a body through the writer the API registers (it owes the
// edit's fact, which this package cannot: `api`'s
// `write-template-document-body.pglite.test.ts` pins that). Here the writer is
// the same content door and reads, without the fact.
registerTemplateBodyWriter(async (w) => {
  await w.dbConn.transaction(async (tx: any) => {
    if (w.body.type === "html")
      await setHtmlPageReads(tx, {
        documentId: w.documentId,
        content: w.body.content,
        reads: w.body.reads,
      });
    await claimDocumentRevision(
      tx,
      w.documentId,
      w.baseRevision,
      { authorKind: "system", authorId: w.userId },
      {
        content: w.body.content,
        structure: null,
        checkpoint: { message: "Updated by its template" },
      }
    );
  });
});

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const USER = "00000000-0000-4000-8000-0000000000ac";
/** A template is installed once per pod: each space gets its own slug. */
const slugOf = new Map<string, string>();
const slug = (workspaceId: string) => slugOf.get(workspaceId)!;

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(pgliteTableDdl(value));
      } catch {
        // A table PGlite cannot express is not one this path writes.
      }
    }
  }
  await q(`insert into users (id, email) values ($1, 'b@x.test')`, [USER]);
}, 120_000);

const READS_1 = [{ op: "entities.list", params: { profileSlug: "invoice" } }];
const READS_2 = [
  ...READS_1,
  { op: "entities.count", params: { profileSlug: "invoice" } },
];
const page = (v: number) =>
  `<!doctype html><html><body><h1>Money v${v}</h1></body></html>`;

/** Version `v` of the template: its Home page and a markdown guide. */
const version = (v: number) => ({
  workspaceName: `Money ${Math.random()}`,
  documents: [
    {
      slug: "money-home",
      title: "Money",
      type: "html" as const,
      content: page(v),
      reads: v === 1 ? READS_1 : READS_2,
      scope: "space" as const,
    },
    { slug: "guide", title: "Guide", content: `How money works, v${v}.` },
  ],
});

/** A space born from version 1, recorded as layer one records a birth. */
async function bornOn(definition = version(1)): Promise<string> {
  const packageSlug = `money-tpl-${slugOf.size + 1}`;
  const { workspaceId } = await createWorkspaceFromDefinition({
    definition,
    userId: USER,
    packageSlug,
    createdBy: "provisioning",
  });
  const { items } = await reconcileWorkspaceFromDefinition({
    workspaceId,
    userId: USER,
    definition,
    installedByPackage: packageSlug,
    accepted: "install",
    dryRun: true,
  });
  slugOf.set(workspaceId, packageSlug);
  await recordTemplateGiven(h.db, {
    workspaceId,
    packageSlug,
    seen: { ...items, added: {}, left: {} },
    install: true,
  });
  return workspaceId;
}

const update = (
  workspaceId: string,
  definition: ReturnType<typeof version>,
  opts: Partial<Parameters<typeof reconcileWorkspaceFromDefinition>[0]> = {}
) =>
  reconcileWorkspaceFromDefinition({
    workspaceId,
    userId: USER,
    definition,
    installedByPackage: slug(workspaceId),
    accepted: "update",
    ...opts,
  });

type DocRow = {
  id: string;
  storage_key: string;
  metadata: { reads?: unknown } | null;
};
async function docOf(workspaceId: string, slug: string): Promise<DocRow> {
  const [row] = await q<DocRow>(
    `select id, storage_key, metadata from documents
      where workspace_id = $1 and metadata -> 'templateDocument' ->> 'slug' = $2`,
    [workspaceId, slug]
  );
  return row!;
}
const bodyOf = async (workspaceId: string, slug: string) =>
  blobs.get((await docOf(workspaceId, slug)).storage_key);

async function recordOf(workspaceId: string): Promise<TemplateGiven> {
  const [row] = await q<{ r: TemplateGiven }>(
    `select settings->'templateGiven'->$2::text as r from workspaces where id = $1`,
    [workspaceId, slug(workspaceId)]
  );
  return row!.r;
}

/** A person saves their own words over the page. */
async function personEdits(workspaceId: string, slug: string, body: string) {
  const { id } = await docOf(workspaceId, slug);
  await (
    h.db as { transaction: (f: (tx: never) => unknown) => unknown }
  ).transaction((tx) =>
    claimDocumentRevision(
      tx,
      id,
      undefined,
      { authorKind: "user", authorId: USER },
      { content: body, structure: null }
    )
  );
}

describe("a page a template ships follows the template", () => {
  it("(1) birth records each body as the template gave it", async () => {
    const ws = await bornOn();
    const { given } = await recordOf(ws);
    expect(given["body:money-home"]).toMatch(/^[0-9a-f]{16}$/);
    expect(given["body:guide"]).toMatch(/^[0-9a-f]{16}$/);
  });

  it("(2) an update brings the new page and its reads over one nobody changed; the old one stays a version", async () => {
    const ws = await bornOn();
    const dry = await update(ws, version(2), { dryRun: true });
    expect(dry.documents.updated).toEqual(["Money", "Guide"]);
    expect(await bodyOf(ws, "money-home")).toBe(page(1));

    const report = await update(ws, version(2));
    expect(report.documents.updated).toEqual(["Money", "Guide"]);
    const home = await docOf(ws, "money-home");
    expect(blobs.get(home.storage_key)).toBe(page(2));
    expect(home.metadata?.reads).toEqual(READS_2);
    expect(await bodyOf(ws, "guide")).toBe("How money works, v2.");

    const versions = await q<{
      storage_key: string;
      author: string;
      message: string | null;
    }>(
      `select storage_key, author, message from document_versions
        where document_id = $1 order by version`,
      [home.id]
    );
    expect(versions.map((v) => blobs.get(v.storage_key))).toEqual([
      page(1),
      page(2),
    ]);
    expect(versions.at(-1)).toMatchObject({
      author: "system",
      message: "Updated by its template",
    });
    // The record now holds the new page as given: the next update follows too.
    expect((await update(ws, version(3))).documents.updated).toEqual([
      "Money",
      "Guide",
    ]);
    expect(await bodyOf(ws, "money-home")).toBe(page(3));
  });

  it("(3) a page a person changed is kept and the template's offered; their yes takes it", async () => {
    const ws = await bornOn();
    await personEdits(ws, "money-home", "<html><body>Mine</body></html>");

    const report = await update(ws, version(2));
    expect(report.documents.updated).toEqual(["Guide"]);
    expect(await bodyOf(ws, "money-home")).toBe(
      "<html><body>Mine</body></html>"
    );
    expect(report.items.left["body:money-home"]).toMatchObject({
      why: "edited",
      label: 'Page "Money" updated',
    });
    const offered = await update(ws, version(3), { dryRun: true });
    expect(offered.items.left["body:money-home"]?.why).toBe("edited");
    await answerTemplateItems(h.db, {
      workspaceId: ws,
      packageSlug: slug(ws),
      left: offered.items.left,
      ticked: (key) => key === "body:money-home",
    });
    expect((await update(ws, version(3))).documents.updated).toContain("Money");
    expect(await bodyOf(ws, "money-home")).toBe(page(3));
  });

  it("(4) a page the person deleted is neither written nor made again", async () => {
    const ws = await bornOn();
    const guide = await docOf(ws, "guide");
    await q(`update documents set deleted_at = now() where id = $1`, [
      guide.id,
    ]);
    const report = await update(ws, version(2));
    expect(report.documents.updated).toEqual(["Money"]);
    expect(report.documents.added).toEqual([]);
    expect(blobs.get(guide.storage_key)).toBe("How money works, v1.");
  });

  describe("(5) a space recorded before bodies were", () => {
    /** The record as the software before this one wrote it. */
    async function asBefore(ws: string): Promise<void> {
      const record = await recordOf(ws);
      const older: TemplateGiven = {
        ...record,
        given: Object.fromEntries(
          Object.entries(record.given).filter(([k]) => !k.startsWith("body:"))
        ),
        knows: TEMPLATE_RECORD_KINDS.filter((k) => k !== "body"),
      };
      await q(
        `update workspaces set settings = jsonb_set(settings, '{templateGiven,${slug(ws)}}', $2::jsonb)
          where id = $1`,
        [ws, JSON.stringify(older)]
      );
    }
    const installed = {
      definition: version(1) as never,
      automations: { here: [], missing: [] },
      current: false,
    };

    it("follows where the body is the installed version's, asks where a person changed it", async () => {
      const ws = await bornOn();
      await personEdits(ws, "guide", "My own guide.");
      await asBefore(ws);

      const report = await update(ws, version(2), { installed });
      expect(report.documents.updated).toEqual(["Money"]);
      expect(await bodyOf(ws, "money-home")).toBe(page(2));
      expect(await bodyOf(ws, "guide")).toBe("My own guide.");
      expect(report.items.left["body:guide"]?.why).toBe("edited");
    });

    it("with no installed version to read, nothing is overwritten", async () => {
      const ws = await bornOn();
      await asBefore(ws);
      const report = await update(ws, version(2));
      expect(report.documents.updated).toEqual([]);
      expect(await bodyOf(ws, "money-home")).toBe(page(1));
      expect(report.items.left["body:money-home"]?.why).toBe("maybe-edited");
    });
  });
});
