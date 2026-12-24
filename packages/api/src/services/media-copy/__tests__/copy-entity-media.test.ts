/**
 * The runner end to end against a scripted database: plan from the REAL row
 * shape (properties + systemData + the profile's uiHints), the REAL byte
 * layer (`acquireMediaBytes`, `as: copy`) over injected responses, its store
 * injected (the documents-row door, no entity), and the systemData
 * write-back. Also the reactor: the trigger fires only on an APPLIED entity
 * write, never on a proposal.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const state = vi.hoisted(() => ({
  row: undefined as Record<string, unknown> | undefined,
  locked: undefined as Record<string, unknown> | undefined,
  sets: [] as unknown[],
  deleteBody: vi.fn(async (_p: { documentId: string }) => undefined),
  /** Copy documents that no longer exist (the liveness read leaves them out). */
  dead: new Set<string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const original = await importOriginal<{ drizzleSql: object }>();
  return databaseMock(
    async () => original,
    await (() => {
      const chain = (result: () => unknown[]) => {
        const c: Record<string, unknown> = {};
        for (const m of ["from", "leftJoin", "where"]) c[m] = () => c;
        c.limit = async () => result();
        c.for = async () => result();
        return c;
      };
      const tx = {
        // The locked row: the test's systemData; properties default to the row's.
        select: () =>
          chain(() =>
            state.locked
              ? [
                  {
                    properties: state.row?.properties,
                    documentId: state.row?.documentId ?? null,
                    ...state.locked,
                  },
                ]
              : []
          ),
        update: () => ({
          set: (v: unknown) => {
            state.sets.push(v);
            return { where: async () => undefined };
          },
        }),
      };
      return {
        db: {
          select: () => chain(() => (state.row ? [state.row] : [])),
          transaction: async (fn: (t: typeof tx) => Promise<void>) => fn(tx),
        },
        eq: () => ({}),
        and: () => ({}),
        isNull: () => ({}),
        // The template the write-back is read through. A fake tag keeps the
        // real tag's helpers (`raw`, `join`…): modules of the byte layer
        // build SQL with them when they load (known-source-hashes.ts).
        drizzleSql: Object.assign(
          (strings: TemplateStringsArray, ...values: unknown[]) => ({
            sql: strings.join("?"),
            values,
          }),
          original.drizzleSql
        ),
        entities: { systemData: "entities.system_data" },
        profiles: {},
        eventRepository: {},
        EntityBodyService: class {
          deleteBody = state.deleteBody;
        },
      };
    })()
  );
});
// Copy-document liveness: every id is alive unless the test marks it dead.
vi.mock("../live-documents.js", () => ({
  liveDocumentIds: async (ids: string[]) =>
    new Set(ids.filter((id) => !state.dead.has(id))),
}));
// The store's type rule is real (the byte layer reads it); its store is
// injected per test (`seams`), never the real one.
vi.mock("../../../routers/file-upload.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storeDocumentFromBuffer: vi.fn(),
}));
// The three pipes a copy must NOT go through (they feed the reactor back), and
// the one it must: the realtime bridge for direct writes.
const pipes = vi.hoisted(() => ({
  realtime: vi.fn(),
  sideEffects: vi.fn(async (_payload: unknown) => undefined),
  auditLog: vi.fn(async () => null),
  bossSend: vi.fn(async () => "job"),
}));
vi.mock("../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: pipes.realtime,
}));
vi.mock("@synap/events", () => ({
  registerReactor: vi.fn(),
  emitSideEffects: pipes.sideEffects,
  getBoss: () => ({ send: pipes.bossSend }),
}));
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: pipes.auditLog }));
const log = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn() }));
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({ ...log, error: vi.fn(), debug: vi.fn() }),
}));

import {
  resetStorageUnavailableForTests,
  runEntityMediaCopy,
} from "../copy-entity-media.js";
import { entityMediaCopyReactor } from "../media-copy-reactor.js";
import type { AcquireDeps } from "../acquire-media-bytes.js";
import { jpeg, png } from "./fixtures.js";

const IMG = "https://cdn.test/a.png";
const PAGE = "https://cdn.test/page";
const BROKEN = "https://cdn.test/not-an-image";

const PNG = png(4, 2);
/** A fresh response per request (a body reads once). */
const serve =
  (bytes: Uint8Array, type = "image/png") =>
  () =>
    new Response(new Uint8Array(bytes), { headers: { "content-type": type } });
const status = (code: number) => () =>
  new Response("refused", { status: code });
/** Bytes that CLAIM to be an image and are not. */
const notImage = serve(new Uint8Array([1, 2, 3]));
const storing = (documentId: string) =>
  vi.fn(async (_p: Record<string, unknown>) => ({ documentId }));

/**
 * The byte layer's seams: each URL answers `net(url)` (the pinned socket's
 * place), the store is `storeBuffer`, retries do not wait.
 */
function seams(
  net: (url: string) => () => Response,
  storeBuffer: unknown = storing("doc-1")
) {
  const fetch = vi.fn(async (url: string) => net(url)());
  const acquire = {
    fetch,
    store: { storeBuffer },
    sleep: async () => undefined,
  } as unknown as AcquireDeps;
  return { fetch, acquire, storeBuffer };
}

function entityRow(over: Record<string, unknown> = {}) {
  return {
    id: "e1",
    userId: "u1",
    workspaceId: "w1",
    title: "Post",
    properties: { url: PAGE, "media-urls": [IMG] },
    systemData: { other: "kept" },
    uiHints: {
      presentation: { family: "link", media: { source: { property: "url" } } },
    },
    ...over,
  };
}

beforeEach(() => {
  state.row = undefined;
  state.locked = undefined;
  state.sets = [];
  state.deleteBody.mockClear();
  state.dead = new Set();
  resetStorageUnavailableForTests();
  pipes.realtime.mockClear();
  pipes.sideEffects.mockClear();
  pipes.auditLog.mockClear();
});

describe("runEntityMediaCopy", () => {
  it("copies an image, records a refusal, and never fetches a link's page", async () => {
    state.row = entityRow({
      properties: { url: PAGE, "media-urls": [IMG, BROKEN] },
    });
    state.locked = { systemData: { other: "kept" } };
    const { fetch, acquire, storeBuffer } = seams((url) =>
      url === IMG ? serve(PNG) : notImage
    );

    const result = await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire, now: () => new Date("2026-10-13T10:00:00Z") }
    );

    expect(result).toEqual({ status: "copied", copied: 1, failed: 1 });
    // The link's declared `url` is the page it links to: never requested.
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([IMG, BROKEN]);
    expect(storeBuffer).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        workspaceId: "w1",
        mimeType: "image/png",
        filename: "a.png",
        title: "Post — image",
        // A background copy is the pod's, never a human upload — and it is
        // marked as this entity's picture, so document lists leave it out.
        storedBySystem: true,
        metadata: { uploadKind: "media-copy", mediaCopyOf: "e1" },
      })
    );
    const set = state.sets[0] as {
      systemData: { sql: string; values: unknown[] };
    };
    // Two keys jsonb_set onto the CURRENT value — never a whole-object replace.
    expect(set.systemData.sql).toContain("jsonb_set(jsonb_set(COALESCE(");
    expect(set.systemData.sql).toContain("'{media}'");
    expect(set.systemData.sql).toContain("'{mediaCopyFailures}'");
    const [, media, failures] = set.systemData.values as [
      unknown,
      string,
      string,
    ];
    expect(JSON.parse(media)).toEqual([
      {
        documentId: "doc-1",
        mime: "image/png",
        bytes: PNG.byteLength,
        sourceUrl: IMG,
        width: 4,
        height: 2,
        copiedAt: "2026-10-13T10:00:00.000Z",
      },
    ]);
    expect(JSON.parse(failures)).toEqual([
      {
        sourceUrl: BROKEN,
        reason: "not_image",
        attempts: 1,
        lastAttemptAt: "2026-10-13T10:00:00.000Z",
      },
    ]);
  });

  // Founder, 8 Dec 2026: a cover image may be 25 MB. Fails with the fix
  // reverted (no `bufferedMaxBytes` on the copy call): the 15 MB image is a
  // too_large again, and the 26 MB one proves the 25 MB cap is still enforced.
  it("a 15 MB image is copied; a 26 MB one is recorded too_large", async () => {
    const big = (mb: number) => {
      const out = new Uint8Array(mb * 1024 * 1024);
      out.set(png(4, 2));
      return out;
    };
    state.row = entityRow({
      properties: { url: PAGE, "media-urls": [IMG, BROKEN] },
    });
    state.locked = { systemData: {} };
    const { acquire, storeBuffer } = seams((url) =>
      url === IMG ? serve(big(15)) : serve(big(26))
    );

    const result = await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire, now: () => new Date("2026-10-13T10:00:00Z") }
    );

    expect(result).toEqual({ status: "copied", copied: 1, failed: 1 });
    expect(storeBuffer).toHaveBeenCalledTimes(1);
    const set = state.sets[0] as { systemData: { values: unknown[] } };
    const [, media, failures] = set.systemData.values as [
      unknown,
      string,
      string,
    ];
    expect(JSON.parse(media)).toMatchObject([
      { sourceUrl: IMG, bytes: 15 * 1024 * 1024 },
    ]);
    expect(JSON.parse(failures)).toMatchObject([
      { sourceUrl: BROKEN, reason: "too_large" },
    ]);
  });

  it("HAND-OFF: a URL the person's Library already copied is re-stored from that copy — never fetched", async () => {
    state.row = entityRow({
      properties: { "media-urls": [IMG, BROKEN] },
      uiHints: {},
    });
    state.locked = { systemData: {} };
    const JPEG = Buffer.from(jpeg(8, 6));
    const fromLibrary = vi.fn(async (userId: string, url: string) =>
      userId === "u1" && url === IMG
        ? {
            ok: true as const,
            bytes: JPEG,
            mime: "image/jpeg" as const,
            width: 8,
            height: 6,
          }
        : null
    );
    const { fetch, acquire, storeBuffer } = seams(
      () => status(400),
      storing("entity-own-doc")
    );

    const result = await runEntityMediaCopy(
      { entityId: "e1" },
      {
        fromLibrary,
        acquire,
        now: () => new Date("2026-10-13T10:00:00Z"),
      }
    );

    expect(result).toEqual({ status: "copied", copied: 1, failed: 1 });
    // The Library held IMG: no request for it. BROKEN was not held: fetched.
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([BROKEN]);
    expect(fromLibrary.mock.calls.map((c) => c[1])).toEqual([IMG, BROKEN]);
    // The entity's OWN document (independent lifecycle), marked as its copy.
    expect(storeBuffer).toHaveBeenCalledWith(
      expect.objectContaining({
        buffer: JPEG,
        mimeType: "image/jpeg",
        filename: "a.jpg",
        metadata: { uploadKind: "media-copy", mediaCopyOf: "e1" },
        storedBySystem: true,
      })
    );
    const set = state.sets[0] as { systemData: { values: unknown[] } };
    expect(JSON.parse(set.systemData.values[1] as string)).toEqual([
      expect.objectContaining({
        documentId: "entity-own-doc",
        sourceUrl: IMG,
        mime: "image/jpeg",
        bytes: JPEG.byteLength,
        width: 8,
        height: 6,
      }),
    ]);
    expect(JSON.parse(set.systemData.values[2] as string)).toEqual([
      expect.objectContaining({ sourceUrl: BROKEN, reason: "http_4xx" }),
    ]);
  });

  it("is idempotent: an already-copied sourceUrl is not fetched again", async () => {
    state.row = entityRow({
      properties: { "media-urls": [IMG] },
      uiHints: {},
      systemData: {
        media: [
          {
            documentId: "d",
            mime: "image/png",
            bytes: 1,
            sourceUrl: IMG,
            copiedAt: "t",
          },
        ],
      },
    });
    const { fetch, acquire } = seams(() => serve(PNG));
    expect(
      await runEntityMediaCopy({ entityId: "e1" }, { acquire })
    ).toMatchObject({ status: "skipped" });
    expect(fetch).not.toHaveBeenCalled();
    expect(state.sets).toHaveLength(0);
  });

  it("a kind with no presentation and no media-urls is untouched", async () => {
    state.row = entityRow({ properties: { url: PAGE }, uiHints: {} });
    const { fetch, acquire } = seams(() => serve(PNG));
    expect(
      await runEntityMediaCopy({ entityId: "e1" }, { acquire })
    ).toMatchObject({ status: "skipped" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("an entity that does not exist (deleted, or never applied) fetches nothing", async () => {
    const { fetch, acquire } = seams(() => serve(PNG));
    expect(
      await runEntityMediaCopy({ entityId: "gone" }, { acquire })
    ).toMatchObject({ status: "skipped" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("after a copy: clients refetch, the reactor never re-fires", () => {
  /** Every URL serves a real PNG; the store answers `documentId`. */
  const okImage = (documentId = "doc-1") =>
    seams(() => serve(PNG), storing(documentId)).acquire;

  it("announces ONE realtime entity:updated; the ENTITY write reaches neither the event log nor the fan-out", async () => {
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = { systemData: {} };
    await runEntityMediaCopy({ entityId: "e1" }, { acquire: okImage() });

    expect(pipes.realtime).toHaveBeenCalledTimes(1);
    expect(pipes.realtime).toHaveBeenCalledWith({
      eventType: "entity.update.completed",
      subjectId: "e1",
      userId: "u1",
      data: { entityId: "e1", reason: "media", workspaceId: "w1" },
    });
    // The loop: the media-copy reactor listens on the side-effect fan-out for
    // entity.update. Nothing the copy does may reach it — nor an entity event
    // (whose `.completed` rows feed automations and the timeline). The stored
    // copy's own `document.create.completed` is NOT covered here (the store is
    // injected): it is emitted on purpose, see media-copy-documents.ts.
    const reachedReactor = pipes.sideEffects.mock.calls.some(([payload]) =>
      entityMediaCopyReactor.match!(payload as never)
    );
    expect(reachedReactor).toBe(false);
    expect(pipes.sideEffects).not.toHaveBeenCalled();
    expect(pipes.auditLog).not.toHaveBeenCalled();
  });

  it("a pod-wide entity is announced to its owner's room (no workspaceId)", async () => {
    state.row = entityRow({
      workspaceId: null,
      properties: { "media-urls": [IMG] },
      uiHints: {},
    });
    state.locked = { systemData: {} };
    await runEntityMediaCopy({ entityId: "e1" }, { acquire: okImage("d") });
    expect(pipes.realtime).toHaveBeenCalledWith(
      expect.objectContaining({ data: { entityId: "e1", reason: "media" } })
    );
  });

  it("a run that copied nothing announces nothing", async () => {
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = { systemData: {} };
    await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire: seams(() => notImage).acquire }
    );
    expect(pipes.realtime).not.toHaveBeenCalled();
  });
});

describe("a stored copy the entity does not hold is discarded (no orphan blob)", () => {
  /** Every URL serves a real PNG; the store answers `documentId`. */
  const okImage = (documentId = "doc-1") =>
    seams(() => serve(PNG), storing(documentId)).acquire;

  it("a recorded copy is kept", async () => {
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = { systemData: {} };
    const discard = vi.fn(async () => undefined);
    const r = await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire: okImage("doc-new"), discard }
    );
    expect(r).toMatchObject({ copied: 1 });
    expect(discard).not.toHaveBeenCalled();
  });

  it("a concurrent run recorded the same sourceUrl first: this run's blob is discarded", async () => {
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = {
      systemData: {
        media: [
          {
            documentId: "doc-winner",
            mime: "image/png",
            bytes: 1,
            sourceUrl: IMG,
            copiedAt: "t",
          },
        ],
      },
    };
    const discard = vi.fn(async () => undefined);
    const r = await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire: okImage("doc-loser"), discard }
    );
    expect(discard).toHaveBeenCalledWith("doc-loser");
    expect(r).toMatchObject({ copied: 0 });
    expect(pipes.realtime).not.toHaveBeenCalled();
  });

  it("the entity vanished before the record: the blob is discarded", async () => {
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = undefined;
    const discard = vi.fn(async () => undefined);
    await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire: okImage("doc-x"), discard }
    );
    expect(discard).toHaveBeenCalledWith("doc-x");
  });

  it("a failed record discards the blob and still fails the run", async () => {
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = { systemData: {} };
    const discard = vi.fn(async () => undefined);
    const realSets = state.sets;
    state.sets = {
      push: () => {
        throw new Error("write failed");
      },
    } as never;
    await expect(
      runEntityMediaCopy(
        { entityId: "e1" },
        { acquire: okImage("doc-y"), discard }
      )
    ).rejects.toThrow("write failed");
    state.sets = realSets;
    expect(discard).toHaveBeenCalledWith("doc-y");
  });

  it("the default discard is the body door's deleteBody", async () => {
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = undefined;
    await runEntityMediaCopy({ entityId: "e1" }, { acquire: okImage("doc-z") });
    expect(state.deleteBody).toHaveBeenCalledWith({ documentId: "doc-z" });
  });
});

describe("stale copies: a changed source is pruned, a deleted copy is re-made", () => {
  const OLD = "https://cdn.test/old.png";
  /** Every URL serves a real PNG; the store answers `documentId`. */
  const okImage = (documentId = "doc-1") =>
    seams(() => serve(PNG), storing(documentId)).acquire;
  const record = {
    presentation: {
      family: "record",
      media: { source: { property: "image" } },
    },
  };
  const held = (sourceUrl: string, documentId: string) => ({
    documentId,
    mime: "image/png",
    bytes: 1,
    sourceUrl,
    copiedAt: "t",
  });

  it("the avatar URL changed: the new one is copied, the old copy pruned and its blob discarded", async () => {
    const systemData = { media: [held(OLD, "doc-old")] };
    state.row = entityRow({
      properties: { image: IMG },
      uiHints: record,
      systemData,
    });
    state.locked = { systemData };
    const discard = vi.fn(async () => undefined);
    await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire: okImage("doc-new"), discard }
    );
    const set = state.sets[0] as { systemData: { values: unknown[] } };
    const media = JSON.parse(set.systemData.values[1] as string) as Array<{
      documentId: string;
    }>;
    expect(media.map((m) => m.documentId)).toEqual(["doc-new"]);
    expect(discard).toHaveBeenCalledWith("doc-old");
    expect(discard).not.toHaveBeenCalledWith("doc-new");
  });

  it("a copy whose document was deleted is fetched again", async () => {
    const systemData = { media: [held(IMG, "doc-deleted")] };
    state.row = entityRow({
      properties: { image: IMG },
      uiHints: record,
      systemData,
    });
    state.locked = { systemData };
    state.dead = new Set(["doc-deleted"]);
    const { fetch, acquire } = seams(() => serve(PNG), storing("doc-again"));
    const discard = vi.fn(async () => undefined);
    await runEntityMediaCopy({ entityId: "e1" }, { acquire, discard });
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([IMG]);
    const set = state.sets[0] as { systemData: { values: unknown[] } };
    expect(
      (
        JSON.parse(set.systemData.values[1] as string) as Array<{
          documentId: string;
        }>
      ).map((m) => m.documentId)
    ).toEqual(["doc-again"]);
    // Nothing to discard: the deleted copy has no blob left.
    expect(discard).not.toHaveBeenCalled();
  });
});

describe("pod storage not configured: stop downloading, never give the URL up", () => {
  /** Every URL serves a real PNG; the store answers `documentId`. */
  const unconfigured = vi.fn(async () => {
    throw Object.assign(new Error("R2 storage requires R2_ACCOUNT_ID"), {
      name: "ValidationError",
      context: { provider: "r2" },
    });
  }) as never;
  const TWO = "https://cdn.test/b.png";

  it("the first refusal stops the run; no follow-up; the next run fetches nothing", async () => {
    const { fetch, acquire } = seams(() => serve(PNG), unconfigured);
    state.row = entityRow({
      properties: { "media-urls": [IMG, TWO] },
      uiHints: {},
    });
    state.locked = { systemData: {} };
    const scheduleRetry = vi.fn(async () => "job");
    const t0 = new Date("2026-10-14T10:00:00Z");
    await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire, scheduleRetry, now: () => t0 }
    );
    // One download, not one per URL; the second URL stays owed, unrecorded.
    expect(fetch).toHaveBeenCalledTimes(1);
    const set = state.sets[0] as { systemData: { values: unknown[] } };
    expect(JSON.parse(set.systemData.values[2] as string)).toEqual([
      expect.objectContaining({ sourceUrl: IMG, reason: "store_unavailable" }),
    ]);
    expect(scheduleRetry).not.toHaveBeenCalled();

    fetch.mockClear();
    const r = await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire, now: () => t0 }
    );
    expect(r.status).toBe("skipped");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a URL refused for storage is owed again however often it happened", async () => {
    const { fetch, acquire } = seams(() => serve(PNG), storing("d"));
    state.row = entityRow({
      properties: { "media-urls": [IMG] },
      uiHints: {},
      systemData: {
        mediaCopyFailures: [
          {
            sourceUrl: IMG,
            reason: "store_unavailable",
            attempts: 9,
            lastAttemptAt: "t",
          },
        ],
      },
    });
    state.locked = { systemData: {} };
    await runEntityMediaCopy({ entityId: "e1" }, { acquire });
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([IMG]);
  });
});

describe("a transient failure schedules ONE bounded follow-up run", () => {
  /** Every URL answers this status (503 → http_5xx, 400 → http_4xx). */
  const fails = (code: number) => seams(() => status(code)).acquire;

  it("a transient refusal: a follow-up in 15 min, outside any singleton slot (default door)", async () => {
    pipes.bossSend.mockClear();
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = { systemData: {} };
    await runEntityMediaCopy({ entityId: "e1" }, { acquire: fails(503) });
    // A slot is computed from the send time: a retry sent inside a run would
    // collide with the running job's slot and be dropped by pg-boss.
    expect(pipes.bossSend).toHaveBeenCalledWith(
      "entity-media-copy",
      { entityId: "e1" },
      { startAfter: 900, retryLimit: 0 }
    );
  });

  it("a follow-up pg-boss did not create (send → null) is logged, never silent", async () => {
    log.warn.mockClear();
    pipes.bossSend.mockResolvedValueOnce(null as never);
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = { systemData: {} };
    await runEntityMediaCopy({ entityId: "e1" }, { acquire: fails(503) });
    expect(log.warn).toHaveBeenCalledWith(
      { entityId: "e1", delaySeconds: 900 },
      "entity-media-copy: the follow-up run was not enqueued"
    );
  });

  it("the delay doubles with the attempts already recorded", async () => {
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = {
      systemData: {
        mediaCopyFailures: [
          {
            sourceUrl: IMG,
            reason: "http_5xx",
            attempts: 1,
            lastAttemptAt: "t",
          },
        ],
      },
    };
    const scheduleRetry = vi.fn(async () => "job");
    await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire: fails(503), scheduleRetry }
    );
    expect(scheduleRetry).toHaveBeenCalledWith("e1", 1800);
  });

  it("at the attempt cap the chain ends", async () => {
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = {
      systemData: {
        mediaCopyFailures: [
          {
            sourceUrl: IMG,
            reason: "timeout",
            attempts: 2,
            lastAttemptAt: "t",
          },
        ],
      },
    };
    const scheduleRetry = vi.fn(async () => "job");
    await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire: fails(503), scheduleRetry }
    );
    expect(scheduleRetry).not.toHaveBeenCalled();
  });

  it("a permanent refusal is never retried", async () => {
    state.row = entityRow({ properties: { "media-urls": [IMG] }, uiHints: {} });
    state.locked = { systemData: {} };
    const scheduleRetry = vi.fn(async () => "job");
    await runEntityMediaCopy(
      { entityId: "e1" },
      { acquire: fails(400), scheduleRetry }
    );
    expect(scheduleRetry).not.toHaveBeenCalled();
  });
});

describe("entityMediaCopyReactor (the trigger)", () => {
  const base = { subjectId: "e1", userId: "u1", workspaceId: "w1" };
  it.each([
    ["entity", "create", true],
    ["entity", "update", true],
    ["entity", "delete", false],
    ["proposal", "created", false],
    ["proposal", "approved", false],
    ["document", "create", false],
  ])("%s.%s → %s", (subjectType, action, fires) => {
    expect(
      entityMediaCopyReactor.match!({ ...base, subjectType, action })
    ).toBe(fires);
  });

  it("enqueues one debounced job per entity", async () => {
    const send = vi.fn(async () => "job");
    await entityMediaCopyReactor.handler(
      { ...base, subjectType: "entity", action: "create" },
      { boss: { send } as never }
    );
    expect(send).toHaveBeenCalledWith(
      "entity-media-copy",
      { entityId: "e1" },
      expect.objectContaining({
        singletonKey: "entity-media-copy:e1",
        singletonNextSlot: true,
      })
    );
  });
});
