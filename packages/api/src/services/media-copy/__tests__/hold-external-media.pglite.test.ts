/**
 * The one door for outside media (`holdExternalMedia`, design a16285af) on
 * PGlite (tables from the Drizzle schema), through the REAL SQL of the bytes
 * ledger (`findHeldFileBySha256`), the REAL guarded fetchers
 * (`fetchGuardedBytes` / `fetchExternalVideoToSink`, over injected responses) and
 * the REAL ask-time file floor a publishing verb uses (`checkPodFilesAtAsk` →
 * `readableFileEntity`).
 *
 * Stubbed through the door's `deps`: the socket, the store (a `documents` row
 * with the metadata it was handed), the governed file create (a `file`
 * entity row, or a `proposed` answer for a strict policy: its own governance
 * is `create-governed-file-entity`'s tests), and the governed relation door
 * (a `relations` row under the 0239 unique key, `exists` on a re-link: the
 * real door's idempotency is `relations.create`'s). The logger is captured.
 *
 * Rows rule out:
 *  - a file of a conversation with somebody outside kept anywhere but with its
 *    owner and its message, or kept twice; a server room's file kept anywhere
 *    but in its space;
 *  - a URL held as a bookmark instead of a pod file a publishing verb accepts;
 *  - the same bytes from two URLs minting two files (the ledger);
 *  - an expired URL leaving an entity or a document behind, or no item;
 *  - a proposed file whose links are faked as made, or whose bytes are lost;
 *  - a re-run linking the file to its subject twice;
 *  - an http or off-list URL reaching the network at all;
 *  - a signed URL's query reaching a log line or a property;
 *  - a held file read as a run's capture (`liveCapturesWhere`), and a
 *    refused attach (store_file `attachToEntityId`) leaving its staged
 *    document behind: the door's ledger is its own key, never
 *    `intakeSource`;
 *  - the ledger query no longer naming migration 0483's index expression;
 *  - a call that waits past its one deadline (an item fetched or retried
 *    after it), and a video fetched or uploaded before its type is judged;
 *  - a file held in one space handed back (`reused`) to a call in another,
 *    or to a key confined elsewhere. `file` is created in its production
 *    shape (a pod-scope kind: no `workspace_id`, a `home_workspace_id`).
 *
 * UNRUN on the authoring machine (the Mac runs no tests). Revert reasoning,
 * per row: hold a bookmark (skip `acquireMediaBytes`) and the first row goes
 * red on `checkPodFilesAtAsk` (`no_stored_bytes`); drop ledger reuse and the
 * two-URL row counts two entities; drop the per-item failure and the 403 row
 * has no item; give a proposed file `linked` states and the strict row goes
 * red; skip links on a reuse and the re-run row finds no `exists`; move the
 * scheme/host check after the fetch and the blocked row sees a request; log
 * the URL instead of the host and the signed-URL row finds the secret.
 * Stamp `intakeSource` again (on the stored file or on the staged
 * provenance) and the capture row matches the file, and the refused-attach
 * row finds the staged document kept (`discardSourceBlob` keeps any row with
 * `intakeSource`); render the ledger path as a bound parameter, or change
 * the key on one side only, and the index row goes red. The refused-attach
 * row drives the REAL staging (`stageSourceBlob`) and the REAL gate-and-
 * attach (`gateAndAttachStagedSourceBlob` → `discardSourceBlob`): only the
 * permission verdict and object storage are stubbed.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  logs: [] as unknown[],
  /** Object keys `storage.delete` was asked to remove. */
  deleted: [] as string[],
  /** The governed attach's verdict (only the source-of rows reach it). */
  perm: { denied: true, reason: "test policy refuses" } as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => undefined },
  };
});
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (userId: string, kind: string, id: string, ext: string) =>
      `${userId}/${kind}/${id}.${ext}`,
    upload: async (key: string, body: Buffer | string) => ({
      url: `mem://${key}`,
      path: key,
      size: Buffer.byteLength(body),
      checksum: "x",
    }),
    delete: async (key: string) => void h.deleted.push(key),
  },
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => h.perm,
}));
vi.mock("@synap-core/core", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const capture =
    (level: string) =>
    (...args: unknown[]) =>
      void h.logs.push({ level, args });
  const logger = {
    info: capture("info"),
    warn: capture("warn"),
    error: capture("error"),
    debug: capture("debug"),
    child: () => logger,
  };
  return { ...actual, createLogger: () => logger };
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getTableConfig, PgDialect, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { and, db, documents, eq } from "@synap/database";
import { liveCapturesWhere } from "../../captures/capture-scope.js";
import {
  fileSha256Of,
  HELD_MEDIA_SHA256_PATH,
  heldFileHashExpr,
} from "../../intake/known-source-hashes.js";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import "../../../access/grant-read.js";
import { accessScopeWhere } from "../../../utils/project-scope.js";
import { checkPodFilesAtAsk } from "../../capabilities/file-parameters.js";
import {
  CONNECTOR_ATTACHMENT_POLICY,
  holdExternalMedia,
  type HoldExternalMediaDeps,
  type HoldExternalMediaInput,
} from "../hold-external-media.js";
import { mp4Head, png } from "./fixtures.js";
import {
  BlockedOutboundError,
  type SafePublicFetchDeps,
} from "@synap/shared-utils";

const OWNER = randomUUID();
const WS = randomUUID();
const WS_B = randomUUID(); // a second space of the same person
const FOREIGN = randomUUID(); // a space the owner is NOT a member of
const POST = randomUUID(); // the object the media is for
const FILE_PROFILE = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  // The 0239 edge key, so a re-link is a conflict, as in production.
  await h.client!.exec(
    `create unique index relations_edge_test on relations (source_entity_id, target_entity_id, type, workspace_id)`
  );
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    OWNER,
    "owner@example.test",
  ]);
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Studio',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  for (const [ws, name] of [
    [WS, "Studio"],
    [WS_B, "Team"],
  ] as const) {
    if (ws !== WS) {
      await q(
        `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
        [ws, name, OWNER]
      );
    }
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, OWNER]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Not mine',$2,'{}'::jsonb)`,
    [FOREIGN, randomUUID()]
  );
  // The production shape: `file` is a POD-scope kind (ensure-system-profiles
  // POD_WIDE_SLUGS), so a held file has no `workspace_id` and names the
  // space it came from as its HOME (0355).
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'file','File','kind','system','pod',true,'{}'::jsonb,null)`,
    [FILE_PROFILE]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
     values ($1,$2,$3,'post','A post','{}'::jsonb,'{}'::jsonb)`,
    [POST, OWNER, WS]
  );
}, 120_000);

const IMAGE = Buffer.from(png(40, 30));
const OTHER_IMAGE = Buffer.from(png(41, 30));

let requests: string[] = [];
let web: Record<string, () => Response> = {};
/** url -> the host its (simulated) redirect goes to. */
let redirects: Record<string, string> = {};
let socketDeps: SafePublicFetchDeps[] = [];
let mode: "created" | "proposed" = "created";
/** The door's clock (ms); a fetch may advance it to spend the deadline. */
let clock = 0;
/** ms each request spends on the clock. */
let requestCost = 0;
/** Object keys a streamed video was uploaded under. */
let uploaded: string[] = [];

beforeEach(() => {
  requests = [];
  web = {};
  redirects = {};
  socketDeps = [];
  mode = "created";
  clock = 0;
  requestCost = 0;
  uploaded = [];
  h.logs.length = 0;
  h.deleted.length = 0;
});

function serve(bytes: Buffer, type = "image/png") {
  return () =>
    new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { "content-type": type },
    });
}

const count = async (table: "entities" | "documents" | "relations") =>
  Number(
    (
      await q<{ n: number }>(
        `select count(*)::int as n from ${table}${table === "entities" ? " where type = 'file'" : ""}`
      )
    ).rows[0]!.n
  );

function deps(): HoldExternalMediaDeps {
  return {
    database: h.db as never,
    sleep: async () => undefined,
    // The `files` bucket is shared by every row of this file (one owner):
    // off here, its own rows below hand a limiter of their own.
    rateLimit: () => undefined,
    now: () => clock,
    // The pinned socket: it receives the door's own deps, so a row can play
    // the real door's redirect check (`isAllowedHost` on every hop).
    fetch: async (url, _init, _maxRedirects, socket) => {
      requests.push(url);
      socketDeps.push(socket ?? {});
      clock += requestCost;
      const redirect = redirects[url];
      if (
        redirect &&
        socket?.isAllowedHost &&
        !socket.isAllowedHost(redirect)
      ) {
        throw new BlockedOutboundError(
          `a redirect went to '${redirect}', which is not an allowed host`
        );
      }
      const make = web[url];
      if (!make) throw new Error(`unexpected fetch ${url}`);
      return make();
    },
    store: {
      // A streamed video's object upload: drains the body, a real sha.
      uploadStream: async (key, body) => {
        uploaded.push(key);
        const chunks: Uint8Array[] = [];
        for await (const c of body) chunks.push(c);
        const all = Buffer.concat(chunks);
        return { size: all.length, checksum: `sha256:${fileSha256Of(all)}` };
      },
      // The store-only door: a stored document row with the ledger key.
      storeBuffer: async (p) => {
        const id = randomUUID();
        await q(
          `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
           values ($1,$2,$3,$4,'file','',$5,$6,$7,$8::jsonb)`,
          [
            id,
            p.userId,
            p.workspaceId,
            p.filename,
            `files/${id}`,
            p.buffer.length,
            p.mimeType,
            JSON.stringify(p.metadata ?? {}),
          ]
        );
        return {
          documentId: id,
          storageKey: `files/${id}`,
          storageUrl: "",
          size: p.buffer.length,
          document: { id, storageKey: `files/${id}` },
        };
      },
    },
    // The governed create's two answers: a `file` entity, or a proposal.
    // The entity row is the production one of a pod-scope kind created by a
    // member who may write in the space: no `workspace_id`, the space as its
    // `home_workspace_id` (create-governed-file-entity.ts).
    createFile: async (stored, params) => {
      if (mode === "proposed") {
        return {
          status: "proposed",
          proposalId: randomUUID(),
          documentId: stored.documentId,
        };
      }
      const id = randomUUID();
      await q(
        `insert into entities (id, user_id, workspace_id, home_workspace_id, profile_id, type, title, properties, system_data, document_id)
         values ($1,$2,null,$3,$4,'file',$5,$6::jsonb,'{}'::jsonb,$7)`,
        [
          id,
          params.userId,
          params.workspaceId,
          FILE_PROFILE,
          params.title ?? params.filename,
          JSON.stringify(params.properties ?? {}),
          stored.documentId,
        ]
      );
      return {
        status: "created",
        fileEntityId: id,
        documentId: stored.documentId,
      };
    },
    createRelation: async (input) => {
      const { rows } = await q<{ id: string }>(
        `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
         values ($1,$2,$3,$4,$5,$6) on conflict do nothing returning id`,
        [
          randomUUID(),
          OWNER,
          input.workspaceId ?? null,
          input.sourceEntityId,
          input.targetEntityId,
          input.type,
        ]
      );
      return rows[0] ? { id: rows[0].id } : { status: "exists" };
    },
  };
}

const capabilityCall = (
  urls: string[],
  over: Partial<HoldExternalMediaInput> = {}
): HoldExternalMediaInput => ({
  sources: urls.map((url) => ({ url, kind: "image" as const })),
  actor: { userId: OWNER, workspaceId: WS },
  origin: { kind: "capability", verb: "fal_generate_image" },
  policy: { kinds: ["image"], role: "generated" },
  links: { entities: [{ entityId: POST, relation: "media_for" }] },
  ...over,
});

describe("holdExternalMedia on PGlite", () => {
  it("a URL becomes a pod file a publishing verb accepts", async () => {
    const url = "https://v3.fal.media/files/a/out.png";
    web[url] = serve(IMAGE);
    const report = await holdExternalMedia(capabilityCall([url]), deps());
    expect(report.items).toHaveLength(1);
    const item = report.items[0]!;
    expect(item).toMatchObject({
      status: "held",
      kind: "image",
      mime: "image/png",
    });
    // The file a publish verb is handed: stored bytes, readable by its owner.
    const asked = await checkPodFilesAtAsk(
      { parameters: { media: "file[]:url" } },
      { media: [item.fileEntityId] },
      OWNER
    );
    expect(asked).toMatchObject({ ok: true });
    // Linked to the post through the governed door.
    expect(item.links).toEqual([
      expect.objectContaining({
        target: POST,
        relation: "media_for",
        state: "linked",
      }),
    ]);
  });

  it("the same bytes from two URLs are ONE file (the ledger), still linked", async () => {
    const a = "https://v3.fal.media/files/b/one.png";
    const b = "https://v3.fal.media/files/c/two.png";
    web[a] = serve(OTHER_IMAGE);
    web[b] = serve(OTHER_IMAGE);
    const before = await count("entities");
    const report = await holdExternalMedia(capabilityCall([a, b]), deps());
    expect(report.items.map((i) => i.status)).toEqual(["held", "reused"]);
    expect(report.items[1]!.fileEntityId).toBe(report.items[0]!.fileEntityId);
    expect((await count("entities")) - before).toBe(1);
    // The reused file's link is applied idempotently: the edge exists once.
    expect(report.items[1]!.links[0]!.state).toBe("exists");
  });

  it("a 403 is exactly one failed item: no entity, no document, no retry", async () => {
    const url = "https://v3.fal.media/files/gone.png";
    web[url] = () => new Response("denied", { status: 403 });
    const [entities, documents] = [
      await count("entities"),
      await count("documents"),
    ];
    const report = await holdExternalMedia(capabilityCall([url]), deps());
    expect(report).toMatchObject({ held: 0, failed: 1 });
    expect(report.items).toEqual([
      expect.objectContaining({
        index: 0,
        status: "failed",
        reason: "expired",
      }),
    ]);
    expect(requests).toEqual([url]);
    expect(await count("entities")).toBe(entities);
    expect(await count("documents")).toBe(documents);
  });

  it("a strict policy: proposed, the bytes held, the links pending (never faked)", async () => {
    mode = "proposed";
    const url = "https://v3.fal.media/files/strict.png";
    web[url] = serve(Buffer.from(png(42, 30)));
    const [entities, documents] = [
      await count("entities"),
      await count("documents"),
    ];
    const report = await holdExternalMedia(capabilityCall([url]), deps());
    const item = report.items[0]!;
    expect(item.status).toBe("proposed");
    expect(item.proposalId).toBeTruthy();
    expect(item.links).toEqual([
      { target: POST, relation: "media_for", state: "pending" },
    ]);
    expect(await count("entities")).toBe(entities);
    expect(await count("documents")).toBe(documents + 1);
  });

  it("the link to the subject exists ONCE after two runs", async () => {
    const url = "https://v3.fal.media/files/twice.png";
    web[url] = serve(Buffer.from(png(43, 30)));
    const first = await holdExternalMedia(capabilityCall([url]), deps());
    const second = await holdExternalMedia(capabilityCall([url]), deps());
    const file = first.items[0]!.fileEntityId!;
    expect(second.items[0]).toMatchObject({
      status: "reused",
      fileEntityId: file,
    });
    const { rows } = await q<{ n: number }>(
      `select count(*)::int as n from relations where source_entity_id = $1 and target_entity_id = $2 and type = 'media_for'`,
      [file, POST]
    );
    expect(rows[0]!.n).toBe(1);
  });

  it("an http URL and an off-list host are refused before any request", async () => {
    const report = await holdExternalMedia(
      capabilityCall(
        ["http://v3.fal.media/files/x.png", "https://evil.example.com/x.png"],
        { policy: { kinds: ["image"], hosts: ["*.fal.media"] } }
      ),
      deps()
    );
    expect(report.items.map((i) => i.reason)).toEqual([
      "blocked",
      "blocked_host",
    ]);
    expect(requests).toEqual([]);
  });

  it("a signed URL's query reaches no log line and no property", async () => {
    const url =
      "https://v3.fal.media/files/signed/pic.png?X-Amz-Signature=TOPSECRET&X-Amz-Credential=KEY";
    web[url] = serve(Buffer.from(png(44, 30)));
    const report = await holdExternalMedia(capabilityCall([url]), deps());
    const item = report.items[0]!;
    expect(item.status).toBe("held");
    const {
      rows: [row],
    } = await q<{ properties: Record<string, unknown> }>(
      `select properties from entities where id = $1`,
      [item.fileEntityId]
    );
    expect(row!.properties["sourceUrl"]).toBe(
      "https://v3.fal.media/files/signed/pic.png"
    );
    expect(row!.properties["sourceVerb"]).toBe("fal_generate_image");
    expect(row!.properties["mediaRole"]).toBe("generated");
    expect(h.logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(h.logs)).not.toContain("TOPSECRET");
    expect(JSON.stringify(row)).not.toContain("TOPSECRET");
    expect(JSON.stringify(report)).not.toContain("TOPSECRET");
  });

  // S2. Fails with the fix reverted (hosts checked on the first URL only):
  // the socket gets no `isAllowedHost`, follows the redirect, and the bytes
  // from the other host are held.
  it("a redirect off the declared hosts is blocked_host, and nothing is stored", async () => {
    const url = "https://v3.fal.media/files/hop.png";
    redirects[url] = "elsewhere.example.com";
    web[url] = serve(Buffer.from(png(45, 30)));
    const documents = await count("documents");
    const report = await holdExternalMedia(
      capabilityCall([url], {
        policy: { kinds: ["image"], hosts: ["*.fal.media"] },
      }),
      deps()
    );
    expect(report.items[0]).toMatchObject({
      status: "failed",
      reason: "blocked_host",
    });
    expect(typeof socketDeps[0]!.isAllowedHost).toBe("function");
    expect(socketDeps[0]!.httpsOnly).toBe(true);
    expect(await count("documents")).toBe(documents);
  });

  // M2. Fails with the fix reverted (exact `includes`): `image/*` matches
  // nothing and the png is refused.
  it("a type pattern `image/*` admits a png; `video/*` refuses it", async () => {
    const a = "https://v3.fal.media/files/family-a.png";
    const b = "https://v3.fal.media/files/family-b.png";
    web[a] = serve(Buffer.from(png(46, 30)));
    web[b] = serve(Buffer.from(png(47, 30)));
    const admitted = await holdExternalMedia(
      capabilityCall([a], { policy: { kinds: ["image"], mimes: ["image/*"] } }),
      deps()
    );
    expect(admitted.items[0]!.status).toBe("held");
    const refused = await holdExternalMedia(
      capabilityCall([b], { policy: { kinds: ["image"], mimes: ["video/*"] } }),
      deps()
    );
    expect(refused.items[0]).toMatchObject({
      status: "failed",
      reason: "type_not_allowed",
    });
  });
  // Fails with the fix reverted (the ledger under `intakeSource`): the held
  // file's document is a live capture, so captures.get, give-to-agent and the
  // camera-roll check would read it as one.
  it("a held file is not a run's capture: its ledger is the door's own key", async () => {
    const bytes = Buffer.from(png(48, 30));
    const url = "https://v3.fal.media/files/not-a-capture.png";
    web[url] = serve(bytes);
    const report = await holdExternalMedia(capabilityCall([url]), deps());
    const item = report.items[0]!;
    expect(item.status).toBe("held");
    const {
      rows: [row],
    } = await q<{ metadata: Record<string, unknown> }>(
      `select metadata from documents where id = $1`,
      [item.documentId]
    );
    expect(row!.metadata).toEqual({
      heldMedia: { sha256: fileSha256Of(bytes) },
    });
    // `db` is the PGlite database (the `@synap/database` mock above).
    const captures = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.id, item.documentId!), liveCapturesWhere()));
    expect(captures).toEqual([]);
  });

  // Fails with the fix reverted (the ledger stamped on staged provenance
  // under `intakeSource`): `discardSourceBlob` keeps the row, so a refused
  // store_file attach leaves its document (and object) forever.
  // A connector's attachment can arrive as BYTES (an email's file part). Fails
  // with the fix reverted: bytes in hand met only the store's allow-list,
  // which admits text/html, so the runnable type was held.
  it("bytes in hand under the connector policy: a runnable type is refused, a pdf is held", async () => {
    const report = await holdExternalMedia(
      {
        sources: [
          {
            bytes: Buffer.from("<script>1</script>"),
            mime: "text/html",
            name: "page.html",
          },
          {
            bytes: Buffer.from("%PDF-1.4\n"),
            mime: "application/pdf",
            name: "report.pdf",
          },
        ],
        actor: { userId: OWNER, workspaceId: WS },
        origin: { kind: "connector", provider: "mailgun" },
        policy: CONNECTOR_ATTACHMENT_POLICY,
      },
      deps()
    );
    expect(report.items[0]).toMatchObject({
      status: "failed",
      reason: "type_not_allowed",
    });
    expect(report.items[1]).toMatchObject({ status: "held" });
  });

  it("a refused attach (store_file attachToEntityId) leaves no document and no object", async () => {
    const documentsBefore = await count("documents");
    const report = await holdExternalMedia(
      {
        sources: [
          {
            bytes: Buffer.from("a,b\n1,2\n"),
            mime: "text/csv",
            name: "rows.csv",
          },
        ],
        actor: { userId: OWNER, workspaceId: WS, agentUserId: randomUUID() },
        origin: { kind: "agent-store" },
        as: { kind: "source-of", entityId: POST },
      },
      { ...deps(), rateLimit: () => undefined }
    );
    expect(report.items[0]).toMatchObject({
      status: "failed",
      reason: "denied",
    });
    expect(await count("documents")).toBe(documentsBefore);
    expect(h.deleted).toHaveLength(1);
  });

  // Fails when the key changes on one side only, or when the path is sent as
  // a bound parameter (Postgres then cannot match the expression index).
  it("the ledger query names migration 0483's index expression exactly", () => {
    const rendered = new PgDialect().sqlToQuery(heldFileHashExpr);
    expect(rendered.params).toEqual([]);
    expect(rendered.sql).toContain(`#>> '${HELD_MEDIA_SHA256_PATH}'`);
    expect(HELD_MEDIA_SHA256_PATH).toBe("{heldMedia,sha256}");
    const migrations = join(__dirname, "../../../../../database/migrations");
    const indexed = `("user_id", (("metadata" #>> '${HELD_MEDIA_SHA256_PATH}')))`;
    for (const file of [
      "0483_documents_held_media_sha256_index.sql",
      "0000_baseline_schema.sql",
    ]) {
      expect(readFileSync(join(migrations, file), "utf8")).toContain(indexed);
    }
  });
  // Fails with the fix reverted (the ledger floored on the person only): the
  // call in space B answers `reused` with the file homed in space A.
  it("the same bytes into another space are a new file there; into the same space, reused", async () => {
    const bytes = Buffer.from(png(49, 30));
    const url = "https://v3.fal.media/files/two-spaces.png";
    web[url] = serve(bytes);
    const inA = await holdExternalMedia(capabilityCall([url]), deps());
    const inB = await holdExternalMedia(
      capabilityCall([url], {
        actor: { userId: OWNER, workspaceId: WS_B },
        links: {},
      }),
      deps()
    );
    const againA = await holdExternalMedia(capabilityCall([url]), deps());
    expect(inA.items[0]!.status).toBe("held");
    expect(inB.items[0]!.status).toBe("held");
    expect(inB.items[0]!.fileEntityId).not.toBe(inA.items[0]!.fileEntityId);
    expect(againA.items[0]).toMatchObject({
      status: "reused",
      fileEntityId: inA.items[0]!.fileEntityId,
    });
    const { rows } = await q<{ id: string; home: string }>(
      `select id, home_workspace_id as home from entities where id = any($1::uuid[])`,
      [[inA.items[0]!.fileEntityId, inB.items[0]!.fileEntityId]]
    );
    expect(Object.fromEntries(rows.map((r) => [r.id, r.home]))).toEqual({
      [inA.items[0]!.fileEntityId!]: WS,
      [inB.items[0]!.fileEntityId!]: WS_B,
    });
  });

  // Fails with the confinement gate removed: the space floor alone answers
  // `reused` (the call names space A, the file is homed in A), handing a key
  // confined to B a file id outside its confinement. (The real governed
  // create refuses that key; this stub does not model confinement, so the
  // gate's answer here is a new `held` file.)
  it("a key confined to another space reuses nothing", async () => {
    const bytes = Buffer.from(png(50, 30));
    const url = "https://v3.fal.media/files/confined.png";
    web[url] = serve(bytes);
    await holdExternalMedia(capabilityCall([url]), deps());
    const confined = await holdExternalMedia(
      capabilityCall([url], {
        actor: { userId: OWNER, workspaceId: WS, keyWorkspaceId: WS_B },
      }),
      deps()
    );
    expect(confined.items[0]!.status).toBe("held");
  });
  // Fails with the fix reverted (no overall deadline): the third item is
  // fetched anyway, 3 requests, and the call waits for it.
  it("one deadline for the whole call: an item reached past it is failed (timeout), never dropped", async () => {
    const urls = [51, 52, 53].map(
      (w) => `https://v3.fal.media/files/deadline-${w}.png`
    );
    urls.forEach((u, i) => (web[u] = serve(Buffer.from(png(51 + i, 30)))));
    requestCost = 600;
    const report = await holdExternalMedia(
      capabilityCall(urls, { deadlineMs: 1000, links: {} }),
      deps()
    );
    expect(report.items.map((i) => [i.status, i.reason])).toEqual([
      ["held", undefined],
      ["held", undefined],
      ["failed", "timeout"],
    ]);
    expect(requests).toEqual(urls.slice(0, 2));
  });

  // Fails with the fix reverted (retries ignore the deadline): the 5xx is
  // tried three times past the deadline.
  it("no retry starts past the deadline", async () => {
    const url = "https://v3.fal.media/files/flaky.png";
    web[url] = () => new Response("down", { status: 503 });
    requestCost = 1000;
    const report = await holdExternalMedia(
      capabilityCall([url], { deadlineMs: 1000, links: {} }),
      deps()
    );
    expect(report.items[0]).toMatchObject({
      status: "failed",
      reason: "http_5xx",
    });
    expect(requests).toEqual([url]);
  });

  // Fails with the fix reverted (the kind checked after the stream): the
  // declared video is requested and streamed before it is refused.
  it("a call that takes no video refuses a declared video before any request", async () => {
    const report = await holdExternalMedia(
      {
        ...capabilityCall([], { links: {} }),
        sources: [
          { url: "https://v3.fal.media/files/clip.mp4", mime: "video/mp4" },
        ],
      },
      deps()
    );
    expect(report.items[0]).toMatchObject({
      status: "failed",
      reason: "type_not_allowed",
    });
    expect(requests).toEqual([]);
  });

  // Fails with the fix reverted (the type policy judged after the upload):
  // the MP4 is uploaded to storage, then removed.
  it("a streamed video outside the call's types is refused from its head, nothing uploaded", async () => {
    const url = "https://v3.fal.media/files/clip-head.mp4";
    web[url] = serve(Buffer.from(mp4Head("isom")), "video/mp4");
    const report = await holdExternalMedia(
      {
        ...capabilityCall([], { links: {} }),
        sources: [{ url, kind: "video" }],
        policy: { kinds: ["video"], mimes: ["video/webm"] },
      },
      deps()
    );
    expect(report.items[0]).toMatchObject({
      status: "failed",
      reason: "type_not_allowed",
    });
    expect(requests).toEqual([url]);
    expect(uploaded).toEqual([]);
  });

  // The explicit home (`input.home`): owner-only is a file with NO space, never
  // the default space (finding 3725e619). Each test fails with its fix
  // reverted (the PR's negative control).
  describe("the home option", () => {
    const homes = async (fileId: string, docId: string) => ({
      entity: (
        await q<{ ws: string | null; home: string | null }>(
          `select workspace_id as ws, home_workspace_id as home from entities where id = $1`,
          [fileId]
        )
      ).rows[0],
      doc: (
        await q<{ ws: string | null }>(
          `select workspace_id as ws from documents where id = $1`,
          [docId]
        )
      ).rows[0],
    });

    it("owner-only: no space on the file or its document, the edge exists, the default space is never asked, no reuse", async () => {
      const url = "https://v3.fal.media/files/owner-only.png";
      web[url] = serve(Buffer.from(png(61, 30)));
      let defaultAsked = 0;
      const d = {
        ...deps(),
        defaultWorkspace: async () => {
          defaultAsked++;
          return WS;
        },
      };
      const call = () =>
        holdExternalMedia(
          capabilityCall([url], {
            actor: { userId: OWNER },
            home: { kind: "owner-only" },
          }),
          d
        );
      const first = await call();
      const again = await call();
      const item = first.items[0]!;
      expect(item.status).toBe("held");
      expect(item.links).toEqual([
        expect.objectContaining({ relation: "media_for", state: "linked" }),
      ]);
      const where = await homes(item.fileEntityId!, item.documentId!);
      expect(where.entity).toEqual({ ws: null, home: null });
      expect(where.doc).toEqual({ ws: null });
      const rel = await q<{ ws: string | null }>(
        `select workspace_id as ws from relations where source_entity_id = $1`,
        [item.fileEntityId]
      );
      expect(rel.rows).toEqual([{ ws: null }]);
      expect(defaultAsked).toBe(0);
      // An owner-only file is never reused: the second call is a second file.
      expect(again.items[0]!.status).toBe("held");
      expect(again.items[0]!.fileEntityId).not.toBe(item.fileEntityId);
    });

    it("absent home: the actor's space, else the person's default space (today's behaviour)", async () => {
      const url = "https://v3.fal.media/files/default-home.png";
      web[url] = serve(Buffer.from(png(62, 30)));
      const report = await holdExternalMedia(
        capabilityCall([url], { actor: { userId: OWNER, workspaceId: null } }),
        { ...deps(), defaultWorkspace: async () => WS_B }
      );
      const item = report.items[0]!;
      expect(item.status).toBe("held");
      const where = await homes(item.fileEntityId!, item.documentId!);
      expect(where.entity!.home).toBe(WS_B);
      expect(where.doc!.ws).toBe(WS_B);
    });

    it("a given space is used, whatever the actor's own space is", async () => {
      const url = "https://v3.fal.media/files/given-home.png";
      web[url] = serve(Buffer.from(png(63, 30)));
      const report = await holdExternalMedia(
        capabilityCall([url], { home: { kind: "space", workspaceId: WS_B } }),
        deps()
      );
      const item = report.items[0]!;
      expect(item.status).toBe("held");
      const where = await homes(item.fileEntityId!, item.documentId!);
      expect(where.entity!.home).toBe(WS_B);
      expect(where.doc!.ws).toBe(WS_B);
    });

    it("owner-only is refused for provenance of an entity (a source blob lives in a space), nothing fetched", async () => {
      const url = "https://v3.fal.media/files/owner-only-source.png";
      web[url] = serve(Buffer.from(png(64, 30)));
      const report = await holdExternalMedia(
        capabilityCall([url], {
          home: { kind: "owner-only" },
          as: { kind: "source-of", entityId: POST },
          links: {},
        }),
        deps()
      );
      expect(report.items[0]).toMatchObject({
        status: "failed",
        reason: "no_workspace",
      });
      expect(requests).toEqual([]);
    });

    it("a space the actor cannot write to is refused as a home: denied, nothing fetched or stored", async () => {
      const url = "https://v3.fal.media/files/foreign-home.png";
      web[url] = serve(Buffer.from(png(65, 30)));
      const before = await count("documents");
      const report = await holdExternalMedia(
        capabilityCall([url], {
          home: { kind: "space", workspaceId: FOREIGN },
        }),
        deps()
      );
      expect(report.items[0]).toMatchObject({
        status: "failed",
        reason: "denied",
      });
      expect(requests).toEqual([]);
      expect(await count("documents")).toBe(before);
    });

    it("owner-only + a channel: the file is held, the channel link is refused (never a row), nothing is linked", async () => {
      const url = "https://v3.fal.media/files/owner-only-channel.png";
      web[url] = serve(Buffer.from(png(66, 30)));
      const linked: unknown[] = [];
      const report = await holdExternalMedia(
        capabilityCall([url], {
          home: { kind: "owner-only" },
          links: { channel: { channelId: randomUUID(), messageId: "m-1" } },
        }),
        { ...deps(), linkChannel: async (row) => void linked.push(row) }
      );
      const item = report.items[0]!;
      expect(item.status).toBe("held");
      expect(item.links).toEqual([
        expect.objectContaining({ relation: "channel", state: "failed" }),
      ]);
      expect(linked).toEqual([]);
    });

    it("a space home still links the channel (the refusal is owner-only's alone)", async () => {
      const url = "https://v3.fal.media/files/space-channel.png";
      web[url] = serve(Buffer.from(png(67, 30)));
      const linked: Array<{ workspaceId: string | null }> = [];
      const report = await holdExternalMedia(
        capabilityCall([url], {
          home: { kind: "space", workspaceId: WS_B },
          links: { channel: { channelId: randomUUID(), messageId: "m-2" } },
        }),
        { ...deps(), linkChannel: async (row) => void linked.push(row) }
      );
      expect(report.items[0]!.links).toEqual([
        expect.objectContaining({ relation: "channel", state: "linked" }),
      ]);
      expect(linked).toEqual([expect.objectContaining({ workspaceId: WS_B })]);
    });

    // Founder decision eff3f76e: a file belongs to the conversation it came in.
    const channelOf = async (source: string, metadata = {}) => {
      const id = randomUUID();
      await q(
        `insert into channels (id, user_id, workspace_id, channel_type, status, external_source, external_id, metadata)
         values ($1,$2,$3,'external','active',$4,$5,$6::jsonb)`,
        [id, OWNER, WS, source, id, JSON.stringify(metadata)]
      );
      return id;
    };
    /** One attachment, as a connector hands it to the door. */
    const arrives = (channelId: string, url: string, over = {}) =>
      holdExternalMedia(
        {
          sources: [{ url, name: "contract.png" }],
          actor: { userId: OWNER, workspaceId: WS },
          origin: { kind: "connector", provider: "telegram" },
          policy: CONNECTOR_ATTACHMENT_POLICY,
          links: { channel: { channelId, messageId: randomUUID() } },
        },
        { ...deps(), ...over }
      );
    const readBy = async (userId: string, fileId: string) =>
      (
        await db
          .select({ id: schema.entities.id })
          .from(schema.entities)
          .where(
            and(
              eq(schema.entities.id, fileId),
              accessScopeWhere({
                workspaceIdColumn: schema.entities.workspaceId,
                entityIdColumn: schema.entities.id,
                ownerColumn: schema.entities.userId,
                userId,
                facetLens: true,
              })
            )
          )
      ).length === 1;

    it("a private conversation's file: no space on it or its document, linked to its message, one file however often it comes, its person's alone", async () => {
      const mate = randomUUID();
      await q(
        `insert into users (id, email, user_type) values ($1,$2,'human')`,
        [mate, `${mate}@example.test`]
      );
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'admin')`,
        [randomUUID(), WS, mate]
      );
      const chat = await channelOf("telegram");
      const url = "https://cdn.example.test/private.png";
      web[url] = serve(Buffer.from(png(91, 30)));
      const item = (await arrives(chat, url)).items[0]!;
      expect(item).toMatchObject({
        status: "held",
        links: [{ target: chat, relation: "channel", state: "linked" }],
      });
      const where = await homes(item.fileEntityId!, item.documentId!);
      expect(where.entity).toEqual({ ws: null, home: null });
      expect(where.doc).toEqual({ ws: null });
      const link = await q(
        `select channel_id from channel_context_items where object_id = $1`,
        [item.fileEntityId]
      );
      expect(link.rows).toEqual([{ channel_id: chat }]);
      const again = (await arrives(chat, url)).items[0]!;
      expect(again).toMatchObject({
        status: "reused",
        fileEntityId: item.fileEntityId,
      });
      expect(await readBy(OWNER, item.fileEntityId!)).toBe(true);
      expect(await readBy(mate, item.fileEntityId!)).toBe(false);

      // A server room is its space's, and so is what is posted there: the same
      // bytes are a second file, never the private one handed over.
      const room = await channelOf("discord", { external: { guildId: "g" } });
      const posted = (await arrives(room, url)).items[0]!;
      expect(posted.status).toBe("held");
      expect(posted.fileEntityId).not.toBe(item.fileEntityId);
      const open = await homes(posted.fileEntityId!, posted.documentId!);
      expect([open.entity!.home, open.doc!.ws]).toEqual([WS, WS]);
      expect(await readBy(mate, posted.fileEntityId!)).toBe(true);
    });

    it("a conversation whose treatment cannot be read: nothing is stored, and it is said", async () => {
      const before = await count("documents");
      const report = await arrives(
        randomUUID(),
        "https://cdn.example.test/unread.png",
        {
          keepsToWhoHasIt: async () => {
            throw new Error("the read failed");
          },
        }
      );
      expect(report.items[0]).toMatchObject({
        status: "failed",
        reason: "store_failed",
      });
      expect(await count("documents")).toBe(before);
    });

    it("owner-only under a strict policy: proposed, the default space never asked, the channel link not pending", async () => {
      mode = "proposed";
      const url = "https://v3.fal.media/files/owner-only-proposed.png";
      web[url] = serve(Buffer.from(png(68, 30)));
      let defaultAsked = 0;
      const report = await holdExternalMedia(
        capabilityCall([url], {
          actor: { userId: OWNER },
          home: { kind: "owner-only" },
          links: {
            entities: [{ entityId: POST, relation: "media_for" }],
            channel: { channelId: randomUUID(), messageId: "m-3" },
          },
        }),
        {
          ...deps(),
          defaultWorkspace: async () => {
            defaultAsked++;
            return WS;
          },
        }
      );
      const item = report.items[0]!;
      expect(item.status).toBe("proposed");
      expect(item.links).toEqual([
        expect.objectContaining({ relation: "media_for", state: "pending" }),
        expect.objectContaining({ relation: "channel", state: "failed" }),
      ]);
      expect(defaultAsked).toBe(0);
    });

    it("owner-only: a streamed video is stored with no space (pod key, no reuse lookup)", async () => {
      const url = "https://v3.fal.media/files/owner-only-clip.mp4";
      web[url] = serve(Buffer.from(mp4Head("isom")), "video/mp4");
      const adopted: Array<{ workspaceId: string | null }> = [];
      let held = 0;
      const base = deps();
      const report = await holdExternalMedia(
        {
          ...capabilityCall([], { links: {} }),
          actor: { userId: OWNER },
          home: { kind: "owner-only" },
          sources: [{ url, kind: "video" }],
          policy: { kinds: ["video"], role: "generated" },
        },
        {
          ...base,
          store: {
            ...base.store,
            findHeldFile: async () => {
              held++;
              return null;
            },
            adoptStoredObject: async (a) => {
              adopted.push(a);
              const id = randomUUID();
              await q(
                `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
                 values ($1,$2,$3,$4,'file','',$5,$6,$7,$8::jsonb)`,
                [
                  id,
                  a.userId,
                  a.workspaceId,
                  a.filename,
                  a.storageKey,
                  a.size,
                  a.mimeType,
                  JSON.stringify(a.metadata ?? {}),
                ]
              );
              return {
                documentId: id,
                storageKey: a.storageKey,
                storageUrl: "",
                size: a.size,
                document: { id, storageKey: a.storageKey },
              } as never;
            },
          },
        }
      );
      expect(report.items[0]!.status).toBe("held");
      expect(adopted).toEqual([expect.objectContaining({ workspaceId: null })]);
      expect(uploaded[0]).toMatch(/^files\/pod\//);
      expect(held).toBe(0);
    });
  });

  // A refused create used to leave the bytes it stored forever (no sweeper).
  // Fails with the fix reverted (no `discardStored` call): the documents row
  // stays and no object is deleted.
  describe("a refused file create leaves nothing behind", () => {
    const refuse = async () => {
      const { TRPCError } = await import("@trpc/server");
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "test policy refuses",
      });
    };

    it("refused: no documents row and no object left", async () => {
      const url = "https://v3.fal.media/files/refused-create.png";
      web[url] = serve(Buffer.from(png(70, 30)));
      const before = await count("documents");
      const report = await holdExternalMedia(capabilityCall([url]), {
        ...deps(),
        createFile: refuse,
      });
      expect(report.items[0]).toMatchObject({
        status: "failed",
        reason: "denied",
      });
      expect(report.items[0]!.documentId).toBeUndefined();
      expect(await count("documents")).toBe(before);
      expect(h.deleted).toEqual([expect.stringMatching(/^files\//)]);
    });

    it("a document an entity holds is kept (a create that landed, then failed)", async () => {
      const url = "https://v3.fal.media/files/landed-then-failed.png";
      web[url] = serve(Buffer.from(png(71, 30)));
      const before = await count("documents");
      const report = await holdExternalMedia(capabilityCall([url]), {
        ...deps(),
        createFile: async (stored) => {
          await q(
            `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, document_id)
             values ($1,$2,null,$3,'file','landed','{}'::jsonb,'{}'::jsonb,$4)`,
            [randomUUID(), OWNER, FILE_PROFILE, stored.documentId]
          );
          return refuse();
        },
      });
      const item = report.items[0]!;
      expect(item).toMatchObject({ status: "failed", reason: "denied" });
      expect(item.documentId).toBeTruthy();
      expect(await count("documents")).toBe(before + 1);
      expect(h.deleted).toEqual([]);
    });

    it("a REUSED file is left alone: the create is never asked, nothing removed", async () => {
      const bytes = Buffer.from(png(72, 30));
      const url = "https://v3.fal.media/files/reused-then-refused.png";
      web[url] = serve(bytes);
      const first = await holdExternalMedia(capabilityCall([url]), deps());
      expect(first.items[0]!.status).toBe("held");
      const before = await count("documents");
      let asked = 0;
      const again = await holdExternalMedia(capabilityCall([url]), {
        ...deps(),
        createFile: async () => {
          asked++;
          return refuse();
        },
      });
      expect(again.items[0]).toMatchObject({
        status: "reused",
        documentId: first.items[0]!.documentId,
      });
      expect(asked).toBe(0);
      expect(await count("documents")).toBe(before);
      expect(h.deleted).toEqual([]);
    });
  });

  // A capability run holds what it hands back after every delivered run (up
  // to 32 items): it spends THE `files` bucket per item, like an agent's
  // store. Fails with the fix reverted (only `agent-store` limited): the
  // second item is fetched and held.
  describe("a capability's holds are rate limited", () => {
    it("past the bucket: a typed rate_limited item, never fetched", async () => {
      const a = "https://v3.fal.media/files/rate-a.png";
      const b = "https://v3.fal.media/files/rate-b.png";
      web[a] = serve(Buffer.from(png(73, 30)));
      web[b] = serve(Buffer.from(png(74, 30)));
      const keys: string[] = [];
      let left = 1;
      const AGENT = randomUUID();
      const report = await holdExternalMedia(
        capabilityCall([a, b], {
          actor: { userId: OWNER, workspaceId: WS, agentUserId: AGENT },
        }),
        {
          ...deps(),
          rateLimit: (key) => {
            keys.push(key);
            if (left-- <= 0) throw new Error("limit");
          },
        }
      );
      expect(report.items.map((i) => i.status)).toEqual(["held", "failed"]);
      expect(report.items[1]).toMatchObject({ reason: "rate_limited" });
      // THE bucket of the acting caller: the agent, once per item.
      expect(keys).toEqual([AGENT, AGENT]);
      expect(requests).toEqual([a]);
    });
  });
});
