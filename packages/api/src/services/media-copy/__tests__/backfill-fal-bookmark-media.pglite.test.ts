/**
 * The fal bookmark backfill (`backfillFalBookmarkMedia`, design a16285af
 * phase 6) on PGlite: real `entities` / `relations` / `documents` rows, the
 * real scope and post-link queries, and the REAL one door
 * (`holdExternalMedia` → `acquireMediaBytes`, its sha256 ledger SQL) with
 * only the socket, the blob store, the governed file create and the governed
 * relation door stubbed (as the door's own PGlite test does: their
 * governance is their own tests'). The dry run's probe goes through the real
 * `openGuardedMedia` over the same stubbed socket.
 *
 * Rows that rule out a wrong rule:
 *   - a dry run that writes anything (an entity, a document, a relation, a
 *     mark on a bookmark) or that fetches a URL off fal's CDN;
 *   - a scope wider than "live fal image bookmarks of THIS space": a Media
 *     Lab video, another provider's bookmark, a deleted one and one of
 *     another space are never looked at (the other space's is counted as
 *     `elsewhere`); the oldest manifests' `source: fal.ai` and a legacy
 *     `workspace_id` row are in;
 *   - a file linked to a post the bookmark does not link to (a guessed
 *     link), or a post link dropped; a link read in one direction only;
 *   - an expired URL silently skipped, failing the run, or leaving an
 *     entity / a document behind;
 *   - a second run fetching again or minting a second file; a bookmark
 *     whose mark was lost reusing its file (the ledger), never a duplicate;
 *   - a passing failure (5xx) marked as done: it is retried next run;
 *   - the bookmark deleted, archived or edited (only `systemData` moves);
 *   - a URL's query reaching the mark, the report or a file property;
 *   - a run that ignores its limit.
 *
 * UNRUN on the authoring machine (the Mac runs no tests). Revert reasoning:
 * drop the `apply` branch guard and the dry-run row finds files and marks;
 * drop `mediaType` or the space from the scope and the scope row counts the
 * video / the other space; pass every post (or none) as links and the link
 * rows go red; mark nothing and the second run fetches again; mark a 5xx and
 * the retry row finds it skipped.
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
    delete: async () => undefined,
  },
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

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { fileSha256Of } from "../../intake/known-source-hashes.js";
import type { HoldExternalMediaDeps } from "../hold-external-media.js";
import {
  backfillFalBookmarkMedia,
  FAL_BOOKMARK_BACKFILL_MARK,
  type FalBookmarkBackfillReport,
} from "../backfill-fal-bookmark-media.js";
import { png } from "./fixtures.js";

const OWNER = randomUUID();
const WS = randomUUID(); // Content OS
const WS_B = randomUUID(); // another space of the same person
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
  for (const [ws, name] of [
    [WS, "Content OS"],
    [WS_B, "Team"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [ws, name, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, OWNER]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'file','File','kind','system','pod',true,'{}'::jsonb,null)`,
    [FILE_PROFILE]
  );
}, 120_000);

let requests: string[] = [];
let web: Record<string, () => Response> = {};

beforeEach(async () => {
  requests = [];
  web = {};
  h.logs.length = 0;
  await h.client!.exec(
    `delete from relations; delete from entities; delete from documents;`
  );
});

const serve = (bytes: Uint8Array) => () =>
  new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { "content-type": "image/png" },
  });

/** The door's seams, as in its own PGlite test. */
function door(): HoldExternalMediaDeps {
  return {
    database: h.db as never,
    sleep: async () => undefined,
    fetch: async (url) => {
      requests.push(url);
      const make = web[url];
      if (!make) throw new Error(`unexpected fetch ${url}`);
      return make();
    },
    store: {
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
      uploadStream: async (_key, body) => {
        const chunks: Uint8Array[] = [];
        for await (const c of body) chunks.push(c);
        const all = Buffer.concat(chunks);
        return { size: all.length, checksum: `sha256:${fileSha256Of(all)}` };
      },
    },
    // A `file` of a pod-scope kind, homed in the space (production shape).
    createFile: async (stored, params) => {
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
          input.workspaceId,
          input.sourceEntityId,
          input.targetEntityId,
          input.type,
        ]
      );
      return rows[0] ? { id: rows[0].id } : { status: "exists" };
    },
  };
}

const run = (over: { apply?: boolean; limit?: number } = {}) =>
  backfillFalBookmarkMedia(
    { workspaceId: WS, ...over },
    { door: door(), sleep: async () => undefined }
  );

async function entity(over: {
  type?: string;
  properties?: Record<string, unknown>;
  home?: string | null;
  workspace?: string | null;
  deleted?: boolean;
  systemData?: Record<string, unknown>;
  title?: string;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, home_workspace_id, type, title, properties, system_data, deleted_at)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9)`,
    [
      id,
      OWNER,
      over.workspace ?? null,
      over.home === undefined ? WS : over.home,
      over.type ?? "bookmark",
      over.title ?? "AI image: a red fox #abc",
      JSON.stringify(over.properties ?? {}),
      JSON.stringify(over.systemData ?? {}),
      over.deleted ? new Date().toISOString() : null,
    ]
  );
  return id;
}

/** A fal image bookmark as `fal_generate_image` proposed it. */
const falBookmark = (url: string, over: Parameters<typeof entity>[0] = {}) =>
  entity({
    ...over,
    properties: {
      url,
      prompt: "a red fox",
      model: "fal-ai/flux/schnell",
      provenance: "connector",
      provider: "fal.ai",
      ...over.properties,
    },
  });

async function link(source: string, target: string, type = "relates_to") {
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1,$2,$3,$4,$5,$6)`,
    [randomUUID(), OWNER, WS, source, target, type]
  );
}

async function row(id: string) {
  const { rows } = await q<{
    properties: Record<string, unknown>;
    system_data: Record<string, any>;
    deleted_at: string | null;
    title: string;
  }>(
    `select properties, system_data, deleted_at, title from entities where id = $1`,
    [id]
  );
  return rows[0]!;
}

const count = async (sql: string) =>
  Number((await q<{ n: number }>(sql)).rows[0]!.n);
const files = () =>
  count(`select count(*)::int as n from entities where type = 'file'`);
const docs = () => count(`select count(*)::int as n from documents`);
const edges = () =>
  count(`select count(*)::int as n from relations where type = 'media_for'`);

const ids = (r: FalBookmarkBackfillReport, o: string) =>
  (r.outcomes[o as keyof typeof r.outcomes]?.sample ?? [])
    .map((s) => s.bookmarkId)
    .sort();

const FAL = (name: string) => `https://v3b.fal.media/files/b/${name}.png`;

describe("backfillFalBookmarkMedia — dry run", () => {
  it("counts and probes the space's fal image bookmarks and writes nothing", async () => {
    const live = await falBookmark(FAL("live"));
    const expired = await falBookmark(FAL("gone"));
    // The oldest manifests wrote `source`, a legacy row its workspace_id.
    const oldSource = await entity({
      home: null,
      workspace: WS,
      properties: { url: FAL("old"), source: "fal.ai" },
    });
    const mediaLab = await falBookmark(FAL("lab"), {
      properties: { mediaType: "image", providerHosted: true },
    });
    const offHost = await falBookmark("https://evil.example.com/x.png");
    const plainHttp = await falBookmark("http://v3b.fal.media/files/b/h.png");
    // Out of scope: a video, another provider, a deleted one, another space.
    await falBookmark(FAL("video"), { properties: { mediaType: "video" } });
    await entity({ properties: { url: FAL("other"), provider: "replicate" } });
    await falBookmark(FAL("deleted"), { deleted: true });
    await falBookmark(FAL("elsewhere"), { home: WS_B });
    // Processed by an earlier run: counted by its state, never probed.
    await falBookmark(FAL("done"), {
      systemData: {
        [FAL_BOOKMARK_BACKFILL_MARK]: { v: 1, state: "held", at: "x" },
      },
    });
    const post = await entity({ type: "post", title: "A post" });
    await link(live, post);

    web[FAL("live")] = serve(png(20, 20));
    web[FAL("old")] = serve(png(21, 20));
    web[FAL("lab")] = serve(png(22, 20));
    web[FAL("gone")] = () => new Response("gone", { status: 404 });

    const before = await q(
      `select id, properties, system_data, deleted_at from entities order by id`
    );
    const report = await run();

    expect(report.mode).toBe("dry-run");
    expect(report.inSpace).toEqual({
      total: 7,
      byState: { unprocessed: 6, held: 1 },
    });
    expect(report.elsewhere).toBe(1);
    expect(report.scanned).toBe(6);
    expect(report.notReached).toBe(0);
    expect(report.withPost).toBe(1);
    expect(ids(report, "live")).toEqual([live, oldSource, mediaLab].sort());
    expect(report.outcomes.expired).toEqual({
      count: 1,
      sample: [{ bookmarkId: expired, reason: "expired" }],
    });
    expect(report.outcomes.blocked?.sample).toEqual(
      expect.arrayContaining([
        { bookmarkId: offHost, reason: "blocked_host" },
        { bookmarkId: plainHttp, reason: "blocked" },
      ])
    );
    // Only fal's https CDN was asked, once per probed bookmark.
    expect(requests.sort()).toEqual(
      [FAL("live"), FAL("gone"), FAL("old"), FAL("lab")].sort()
    );
    // Nothing written.
    expect(await files()).toBe(0);
    expect(await docs()).toBe(0);
    expect(await edges()).toBe(0);
    expect(
      (
        await q(
          `select id, properties, system_data, deleted_at from entities order by id`
        )
      ).rows
    ).toEqual(before.rows);
  });

  it("stops at its limit and says how many it did not reach", async () => {
    for (const n of ["a", "b", "c"]) {
      await falBookmark(FAL(n));
      web[FAL(n)] = serve(png(30, 30));
    }
    const report = await run({ limit: 2 });
    expect(report.scanned).toBe(2);
    expect(report.notReached).toBe(1);
    expect(requests).toHaveLength(2);
  });
});

describe("backfillFalBookmarkMedia — apply", () => {
  it("holds a live URL as a file, links it ONLY to the posts the bookmark links to, reports the expired one", async () => {
    const withPost = await falBookmark(FAL("p1"));
    const noPost = await falBookmark(FAL("p2"));
    const expired = await falBookmark(FAL("gone"));
    const post = await entity({ type: "post", title: "Launch post" });
    const reversePost = await entity({ type: "post", title: "Second post" });
    const unrelatedPost = await entity({ type: "post", title: "Not linked" });
    const note = await entity({ type: "note", title: "A note" });
    await link(withPost, post);
    await link(reversePost, withPost, "references"); // the other direction
    await link(noPost, note); // a link, but not to a post
    void unrelatedPost;
    web[FAL("p1")] = serve(png(40, 30));
    web[FAL("p2")] = serve(png(41, 30));
    web[FAL("gone")] = () => new Response("gone", { status: 403 });

    const report = await run({ apply: true });

    expect(report.mode).toBe("apply");
    expect(report.scanned).toBe(3);
    expect(report.withPost).toBe(1);
    expect(ids(report, "held")).toEqual([withPost, noPost].sort());
    expect(report.outcomes.expired).toEqual({
      count: 1,
      sample: [{ bookmarkId: expired, reason: "expired" }],
    });
    expect(await files()).toBe(2);
    expect(await docs()).toBe(2); // the expired URL left no document

    const held = await row(withPost);
    const mark = held.system_data[FAL_BOOKMARK_BACKFILL_MARK];
    expect(mark).toMatchObject({
      v: 1,
      state: "held",
      posts: [post, reversePost].sort(),
    });
    // The file links to exactly the bookmark's posts.
    const { rows: edgeRows } = await q<{ s: string; t: string }>(
      `select source_entity_id as s, target_entity_id as t from relations where type = 'media_for' order by t`
    );
    expect(edgeRows).toEqual(
      [post, reversePost].sort().map((t) => ({ s: mark.fileEntityId, t }))
    );
    // The other file: held, linked to nothing.
    const plain = (await row(noPost)).system_data[FAL_BOOKMARK_BACKFILL_MARK];
    expect(plain).toMatchObject({ state: "held" });
    expect(plain.posts).toBeUndefined();
    expect(
      await count(
        `select count(*)::int as n from relations where source_entity_id = '${plain.fileEntityId}'`
      )
    ).toBe(0);
    // The file says where it came from: the provider, the URL's origin.
    const { rows: fileRows } = await q<{ properties: Record<string, unknown> }>(
      `select properties from entities where id = $1`,
      [mark.fileEntityId]
    );
    expect(fileRows[0]!.properties).toMatchObject({
      sourceProvider: "fal.ai",
      sourceUrl: FAL("p1"),
    });
    // The expired bookmark is marked so the next run does not ask again.
    expect(
      (await row(expired)).system_data[FAL_BOOKMARK_BACKFILL_MARK]
    ).toMatchObject({ state: "failed", reason: "expired" });
    // Every bookmark is kept as it was: not deleted, properties untouched.
    for (const id of [withPost, noPost, expired]) {
      const r = await row(id);
      expect(r.deleted_at).toBeNull();
      expect(r.properties).toMatchObject({ provider: "fal.ai" });
    }
  });

  it("a second run skips every processed bookmark without a request; a lost mark reuses the file", async () => {
    const a = await falBookmark(FAL("again"));
    const post = await entity({ type: "post" });
    await link(a, post);
    web[FAL("again")] = serve(png(50, 50));

    const first = await run({ apply: true });
    expect(first.outcomes.held?.count).toBe(1);
    const fileId = (await row(a)).system_data[FAL_BOOKMARK_BACKFILL_MARK]
      .fileEntityId as string;

    requests = [];
    const second = await run({ apply: true });
    expect(second.scanned).toBe(0);
    expect(second.inSpace.byState).toEqual({ held: 1 });
    expect(requests).toEqual([]);
    expect(await files()).toBe(1);

    // The mark is lost: the door's ledger hands back the SAME file.
    await q(
      `update entities set system_data = system_data - '${FAL_BOOKMARK_BACKFILL_MARK}' where id = $1`,
      [a]
    );
    const third = await run({ apply: true });
    expect(third.outcomes.reused?.sample).toEqual([
      {
        bookmarkId: a,
        fileEntityId: fileId,
        links: [{ target: post, state: "exists" }],
      },
    ]);
    expect(await files()).toBe(1);
    expect(await edges()).toBe(1);
  });

  it("a passing failure is reported for retry, never marked; the next run tries it again", async () => {
    const flaky = await falBookmark(FAL("flaky"));
    web[FAL("flaky")] = () => new Response("busy", { status: 503 });

    const first = await run({ apply: true });
    expect(first.outcomes.retry).toEqual({
      count: 1,
      sample: [{ bookmarkId: flaky, reason: "http_5xx" }],
    });
    expect(
      (await row(flaky)).system_data[FAL_BOOKMARK_BACKFILL_MARK]
    ).toBeUndefined();

    web[FAL("flaky")] = serve(png(60, 60));
    const second = await run({ apply: true });
    expect(ids(second, "held")).toEqual([flaky]);
  });

  it("never keeps a URL's query: not in the mark, the report, the file or a log line", async () => {
    const secret = "sig=s3cr3t-token";
    const url = `${FAL("signed")}?${secret}`;
    const gone = `${FAL("signed-gone")}?${secret}`;
    const a = await falBookmark(url);
    const b = await falBookmark(gone);
    web[url] = serve(png(70, 70));
    web[gone] = () => new Response("gone", { status: 410 });

    const report = await run({ apply: true });
    expect(ids(report, "held")).toEqual([a]);
    expect(ids(report, "expired")).toEqual([b]);
    const marks = [
      (await row(a)).system_data,
      (await row(b)).system_data,
    ];
    const fileProps = (
      await q<{ p: unknown }>(
        `select properties as p from entities where type = 'file'`
      )
    ).rows;
    for (const blob of [report, marks, fileProps, h.logs]) {
      expect(JSON.stringify(blob)).not.toContain("s3cr3t");
    }
  });
});
