/**
 * Declared record kinds (decision D7 of the sources design): a connected
 * service brings in ANY kind a tool row declares, by data alone.
 *
 * SEAM: a made-up provider (`acme-music`) with a paged list verb, the REAL
 * handler built from the row, the REAL declared-mapping read and the REAL
 * shape writer. Only the capability door and the space's kind lookup are
 * faked. The runner's own behaviour (leases, proposal, upsert) has its suite in
 * `declared-record-run.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ executeCapability: vi.fn() }));

vi.mock("../capabilities/execute-capability.js", () => ({
  executeCapability: h.executeCapability,
}));

import "./google-sync-kinds.js";
import {
  declaredRecordHandlers,
  declaredRecordRefreshPatch,
  digestOf,
  parseDigests,
  recordKindLookup,
  declaredRecordKeys,
  serializeDigests,
  syncKindsFor,
} from "./declared-record-kinds.js";
import {
  SyncReadError,
  getSyncKinds,
  type SyncFetchRequest,
  type SyncKindContext,
  type SyncKindHandler,
} from "./sync-kind-registry.js";
import {
  readKindMapping,
  readPath,
  readText,
  syncKindMappingSchema,
} from "./sync-mapping.js";
import { emptySyncGraph, mergeSyncGraph } from "./sync-graph.js";

const PROVIDER = "acme-music";
const KEY = "record.playlist";

const MAPPING = {
  version: 1,
  shape: "record",
  form: "declared",
  read: {
    verb: "acme_list_playlists",
    collection: "items",
    pageMax: 50,
    params: { limit: "{pageSize}", page: "{pageToken}" },
  },
  record: {
    kind: "playlist",
    id: "id",
    title: "name",
    url: "links.web",
    properties: { description: "about", owner: "owner.name" },
    skipWhen: [{ path: "hidden" }],
  },
};

function metadata(mapping: unknown = MAPPING, key = KEY) {
  return { sync: { enabled: true, kinds: { [key]: { mapping } } } };
}

function handlerFor(meta: Record<string, unknown> = metadata()) {
  const [handler] = declaredRecordHandlers(PROVIDER, meta);
  if (!handler) throw new Error("no declared handler");
  return handler as SyncKindHandler;
}

let runCounter = 0;

/** A context as the runner leaves it once the landing is resolved (text properties). */
function landed(ctx: SyncKindContext): SyncKindContext {
  return {
    ...ctx,
    landing: {
      workspaceId: ctx.workspaceId,
      valueTypes: new Map(
        PROPS.map((p) => [p.slug, p.valueType as "string"] as const)
      ),
    },
  };
}

function ctxFor(
  meta: Record<string, unknown> = metadata(),
  key = KEY,
  over: Partial<SyncKindContext> = {}
): SyncKindContext {
  runCounter += 1;
  return {
    provider: PROVIDER,
    kind: key,
    owner: "owner-1",
    workspaceId: "ws-1",
    connectionId: "conn-1",
    // A new run id each time: a run's landing is resolved once, never shared.
    runId: `run-${runCounter}`,
    kindConfig: { enabled: true, windowDays: 90, itemLimit: 200, sources: [] },
    toolId: "tool-1",
    toolMetadata: meta,
    ...over,
  };
}

const INITIAL: SyncFetchRequest = {
  mode: "initial",
  since: null,
  windowStart: "2026-09-17T00:00:00.000Z",
  windowEnd: "2027-03-15T00:00:00.000Z",
  pageToken: null,
  pageSize: 200,
};

const PAGE_1 = {
  nextPageToken: "p2",
  items: [
    {
      id: "p1",
      name: "Morning",
      about: "Soft start",
      owner: { name: "Ana" },
      links: { web: "https://music.example/p1" },
    },
    { id: "p2", name: "Focus", about: "Deep work" },
  ],
};
const PAGE_2 = {
  nextPageToken: null,
  items: [{ id: "p3", name: "Night" }],
};

function run(result: Record<string, unknown>) {
  return { kind: "run", skillId: "s", result, ackState: "applied" };
}

/** The space a handler's landing resolves to. */
const placed = async (landing: Promise<{ workspaceId: string | null }>) =>
  (await landing).workspaceId;

const lookup = vi.fn();
const canWrite = vi.fn();
const writableSpaces = vi.fn();
const homeSpaces = vi.fn();

const PROPS = [
  { slug: "description", valueType: "string" },
  { slug: "owner", valueType: "string" },
];

beforeEach(() => {
  h.executeCapability.mockReset();
  h.executeCapability.mockImplementation(
    async ({ parameters }: { parameters: Record<string, unknown> }) =>
      run(parameters.page === "p2" ? PAGE_2 : PAGE_1)
  );
  lookup.mockReset();
  lookup.mockResolvedValue(PROPS);
  canWrite.mockReset();
  canWrite.mockResolvedValue(true);
  writableSpaces.mockReset();
  writableSpaces.mockResolvedValue([]);
  homeSpaces.mockReset();
  homeSpaces.mockResolvedValue([]);
  recordKindLookup.properties = lookup;
  recordKindLookup.canWrite = canWrite;
  recordKindLookup.writableSpaces = writableSpaces;
  recordKindLookup.homeSpaces = homeSpaces;
});

describe("a declared record kind lands records with their mapped properties", () => {
  it("reads every page through the declared verb and writes the declared kind", async () => {
    const handler = handlerFor();
    const ctx = ctxFor();
    const first = await handler.fetchPage(ctx, INITIAL);
    expect(first.nextPageToken).toBe("p2");
    const second = await handler.fetchPage(ctx, {
      ...INITIAL,
      pageToken: first.nextPageToken,
    });
    expect(second.nextPageToken).toBeNull();
    expect(h.executeCapability.mock.calls[0]![0]).toMatchObject({
      verbId: "acme_list_playlists",
      parameters: { limit: 50 },
    });

    const mapped = handler.mapItems(
      [...first.items, ...second.items],
      landed(ctx)
    );
    expect(mapped.skipped).toBe(0);
    const byTitle = Object.fromEntries(
      mapped.graph.entities.map((e) => [e.title, e])
    );
    expect(mapped.graph.entities).toHaveLength(3);
    expect(byTitle.Morning).toMatchObject({
      profileSlug: "playlist",
      properties: { description: "Soft start", owner: "Ana" },
      identity: {
        source: PROVIDER,
        externalId: "playlist:p1",
        url: "https://music.example/p1",
      },
    });
    // A property with no value is left out, never written empty.
    expect(byTitle.Night!.properties).toEqual({});
    expect(byTitle.Night!.identity.url).toBeNull();
  });

  it("a second run names the same records the same way: one identity, never two", () => {
    const handler = handlerFor();
    const ctx = ctxFor();
    const graph = emptySyncGraph();
    for (let n = 0; n < 2; n += 1) {
      mergeSyncGraph(graph, handler.mapItems(PAGE_1.items, landed(ctx)).graph);
    }
    expect(graph.entities).toHaveLength(2);
    const again = handler.mapItems(PAGE_1.items, landed(ctx)).graph.entities;
    expect(again.map((e) => e.identity.externalId)).toEqual([
      "playlist:p1",
      "playlist:p2",
    ]);
  });

  it("one provider id may name two kinds without meeting", () => {
    const meta = {
      sync: {
        enabled: true,
        kinds: {
          "record.playlist": { mapping: MAPPING },
          "record.track": {
            mapping: {
              ...MAPPING,
              record: { ...MAPPING.record, kind: "track", properties: {} },
            },
          },
        },
      },
    };
    const [playlist, track] = declaredRecordHandlers(PROVIDER, meta);
    const item = [{ id: "7", name: "Same id" }];
    const a = playlist!.mapItems(item, landed(ctxFor(meta, "record.playlist")));
    const b = track!.mapItems(item, landed(ctxFor(meta, "record.track")));
    expect(a.graph.entities[0]!.identity.externalId).toBe("playlist:7");
    expect(b.graph.entities[0]!.identity.externalId).toBe("track:7");
  });
});

describe("a record that is not whole is skipped, named and counted", () => {
  it("no id or no title is never written half", () => {
    const mapped = handlerFor().mapItems(
      [
        { id: "ok", name: "Fine" },
        { name: "No id" },
        { id: "no-title" },
        { id: "blank", name: "   " },
      ],
      landed(ctxFor())
    );
    expect(mapped.graph.entities.map((e) => e.title)).toEqual(["Fine"]);
    expect(mapped.skipped).toBe(3);
    expect(mapped.skippedBy).toEqual({ incomplete: 3 });
  });

  it("the author's skipWhen is counted under its own reason", () => {
    const mapped = handlerFor().mapItems(
      [{ id: "h", name: "Hidden", hidden: true }],
      landed(ctxFor())
    );
    expect(mapped.graph.entities).toHaveLength(0);
    expect(mapped.skippedBy).toEqual({ "skip_when:hidden": 1 });
  });

  it("text is bounded", () => {
    const mapped = handlerFor().mapItems(
      [{ id: "big", name: "T".repeat(5_000), about: "x".repeat(50_000) }],
      landed(ctxFor())
    );
    const e = mapped.graph.entities[0]!;
    expect(e.title.length).toBe(300);
    expect((e.properties.description as string).length).toBe(10_000);
  });

  it("only text goes into a property", () => {
    const mapped = handlerFor().mapItems(
      [{ id: "n", name: "Numbers", about: 42, owner: { name: { a: 1 } } }],
      landed(ctxFor())
    );
    expect(mapped.graph.entities[0]!.properties).toEqual({});
  });
});

describe("a refresh updates what the source wrote and never a person's edit", () => {
  const FIRST = {
    properties: { description: "Old", owner: "Ana" },
    title: "T",
  };
  // What the source wrote last time, as the link keeps it.
  const wrote = parseDigests(
    serializeDigests({
      t: digestOf("T"),
      p: { description: digestOf("Old"), owner: digestOf("Ana") },
    })
  );
  const stamped = { digests: wrote, untouched: false };

  it("an untouched value follows the source", () => {
    const patch = declaredRecordRefreshPatch(
      FIRST,
      { properties: { description: "New", owner: "Ana" }, title: "T" },
      stamped
    );
    expect(patch.properties).toEqual({ description: "New" });
    expect(patch.title).toBeUndefined();
  });

  it("an untouched title follows the source", () => {
    const patch = declaredRecordRefreshPatch(
      FIRST,
      { properties: FIRST.properties, title: "Renamed upstream" },
      stamped
    );
    expect(patch.title).toBe("Renamed upstream");
  });

  it("a property a person edited survives; another, untouched, still updates", () => {
    const patch = declaredRecordRefreshPatch(
      { properties: { description: "My words", owner: "Ana" }, title: "T" },
      { properties: { description: "New", owner: "Bo" }, title: "T" },
      stamped
    );
    expect(patch.properties).toEqual({ owner: "Bo" });
  });

  it("a title a person edited survives", () => {
    const patch = declaredRecordRefreshPatch(
      { ...FIRST, title: "My title" },
      { properties: FIRST.properties, title: "Source title" },
      stamped
    );
    expect(patch.title).toBeUndefined();
  });

  it("a field the person emptied is filled again only when it is empty; a field never written is filled when empty", () => {
    const patch = declaredRecordRefreshPatch(
      { properties: { description: "" }, title: "T" },
      { properties: { description: "New", owner: "Bo" }, title: "T" },
      stamped
    );
    expect(patch.properties).toEqual({ description: "New", owner: "Bo" });
  });

  it("a value this source never wrote is not replaced", () => {
    const patch = declaredRecordRefreshPatch(
      { properties: { description: "Typed by hand" }, title: "T" },
      { properties: { description: "New" }, title: "T" },
      { digests: { t: digestOf("T"), p: {} }, untouched: true }
    );
    expect(patch.properties).toEqual({});
  });

  it("a record never stamped follows the source only while nothing touched it since the last sync", () => {
    const incoming = { properties: { description: "New" }, title: "T2" };
    const unstamped = (untouched: boolean) => ({ digests: null, untouched });
    expect(
      declaredRecordRefreshPatch(FIRST, incoming, unstamped(true))
    ).toMatchObject({ properties: { description: "New" }, title: "T2" });
    const edited = declaredRecordRefreshPatch(
      FIRST,
      incoming,
      unstamped(false)
    );
    expect(edited.properties).toEqual({});
    expect(edited.title).toBeUndefined();
  });

  it("a record read again unchanged writes nothing", () => {
    const patch = declaredRecordRefreshPatch(
      FIRST,
      { properties: FIRST.properties, title: "T" },
      stamped
    );
    expect(patch.properties).toEqual({});
    expect(patch.title).toBeUndefined();
  });

  it("a property the record dropped is left as it is; typed values compare as typed", () => {
    expect(
      declaredRecordRefreshPatch(
        { properties: { count: 3 }, title: "T" },
        { properties: {}, title: "T" },
        { digests: null, untouched: true }
      ).properties
    ).toEqual({});
    expect(
      declaredRecordRefreshPatch(
        { properties: { count: 3 }, title: "T" },
        { properties: { count: 3 }, title: "T" },
        { digests: null, untouched: true }
      ).properties
    ).toEqual({});
    expect(
      declaredRecordRefreshPatch(
        { properties: { count: 3 }, title: "T" },
        { properties: { count: 4 }, title: "T" },
        { digests: null, untouched: true }
      ).properties
    ).toEqual({ count: 4 });
  });

  it("stamps what the source now believes, keeping what it knew", () => {
    const patch = declaredRecordRefreshPatch(
      FIRST,
      { properties: { description: "New" }, title: "T" },
      stamped
    );
    expect(patch.digests.p).toEqual({
      description: digestOf("New"),
      owner: digestOf("Ana"),
    });
    expect(patch.digests.t).toBe(digestOf("T"));
  });

  it("a stamp that is not ours reads as none", () => {
    expect(parseDigests(null)).toBeNull();
    expect(parseDigests("not json")).toBeNull();
    expect(parseDigests('{"v":2}')).toBeNull();
  });
});

describe("the space decides: nothing is created, nothing is written elsewhere", () => {
  it("a property the kind does not declare is refused before anything is read", async () => {
    lookup.mockResolvedValue([PROPS[0]]);
    const err = await handlerFor()
      .fetchPage(ctxFor(), INITIAL)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncReadError);
    expect((err as SyncReadError).failure.errorClass).toBe("validation");
    expect((err as SyncReadError).message).toContain("owner");
    expect(h.executeCapability).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledWith("playlist", "ws-1", "owner-1");
  });

  it("a property of a type a source cannot fill is refused", async () => {
    lookup.mockResolvedValue([
      PROPS[0],
      { slug: "owner", valueType: "entity_id" },
    ]);
    const err = await handlerFor()
      .fetchPage(ctxFor(), INITIAL)
      .catch((e: unknown) => e);
    expect((err as SyncReadError).failure.errorClass).toBe("validation");
    expect((err as SyncReadError).message).toContain("entity_id");
    expect(h.executeCapability).not.toHaveBeenCalled();
  });

  it("a mapping that fills the kind's status fails the kind: a status moves through its own door", async () => {
    lookup.mockResolvedValue([
      PROPS[0],
      { slug: "owner", valueType: "string", isLifecycle: true },
    ]);
    const handler = handlerFor();
    const err = await placed(handler.landing!(ctxFor())).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(SyncReadError);
    expect((err as SyncReadError).failure.errorClass).toBe("validation");
    expect((err as SyncReadError).message).toContain("status");
    // Nothing is read, so nothing can be created or refreshed with it.
    const read = await handler
      .fetchPage(ctxFor(), INITIAL)
      .catch((e: unknown) => e);
    expect(read).toBeInstanceOf(SyncReadError);
    expect(h.executeCapability).not.toHaveBeenCalled();
  });

  it("records are never mapped before their landing is resolved", () => {
    expect(() =>
      handlerFor().mapItems([{ id: "1", name: "T" }], ctxFor())
    ).toThrow(/landing/);
  });

  it("a kind the space does not have fails the sync kind with a clear reason", async () => {
    lookup.mockResolvedValue(null);
    const err = await handlerFor()
      .fetchPage(ctxFor(), INITIAL)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncReadError);
    expect((err as SyncReadError).failure.errorClass).toBe("kind_missing");
    expect((err as SyncReadError).message).toContain('"playlist"');
    expect(h.executeCapability).not.toHaveBeenCalled();
  });

  it("a failed lookup is a failure, never an empty read", async () => {
    lookup.mockRejectedValue(new Error("database down"));
    await expect(handlerFor().fetchPage(ctxFor(), INITIAL)).rejects.toThrow(
      "database down"
    );
    expect(h.executeCapability).not.toHaveBeenCalled();
  });
});

describe("where the records land, per connection and kind", () => {
  const podWide = (over: Partial<SyncKindContext> = {}) =>
    ctxFor(metadata(), KEY, { workspaceId: null, ...over });
  const SPACE_A = "11111111-1111-4111-8111-111111111111";
  const SPACE_B = "22222222-2222-4222-8222-222222222222";
  /** The kind exists in these spaces only (a pod-level lookup, `null` lens, finds none). */
  const kindIn = (...spaces: string[]) =>
    lookup.mockImplementation(async (_kind: string, space: string | null) =>
      space !== null && spaces.includes(space) ? PROPS : null
    );

  it("a pod-wide tool row and a kind in ONE space the owner can write: it lands there", async () => {
    kindIn(SPACE_B);
    writableSpaces.mockResolvedValue([SPACE_A, SPACE_B]);
    const handler = handlerFor();
    expect(await placed(handler.landing!(podWide()))).toBe(SPACE_B);
  });

  it("the page read and the write both use that space", async () => {
    kindIn(SPACE_B);
    writableSpaces.mockResolvedValue([SPACE_A, SPACE_B]);
    const handler = handlerFor();
    const ctx = podWide();
    const landing = await handler.landing!(ctx);
    ctx.workspaceId = landing.workspaceId;
    ctx.landing = landing;
    await handler.fetchPage(ctx, INITIAL);
    // The run's landing is resolved once: the page read asked nothing more.
    expect(writableSpaces).toHaveBeenCalledTimes(1);
    expect(h.executeCapability).toHaveBeenCalledTimes(1);
  });

  it("a pod-level kind lands pod-wide, with no space to choose", async () => {
    lookup.mockImplementation(async (_k: string, space: string | null) =>
      space === null ? PROPS : null
    );
    expect(await placed(handlerFor().landing!(podWide()))).toBeNull();
    expect(writableSpaces).not.toHaveBeenCalled();
  });

  describe("a pod-level kind is filed for the one space that homes it", () => {
    const podLevel = () =>
      lookup.mockImplementation(async (_k: string, space: string | null) =>
        space === null ? PROPS : null
      );

    it("one home space: filed for it, records stay pod-wide", async () => {
      podLevel();
      homeSpaces.mockResolvedValue([SPACE_B]);
      const landing = await handlerFor().landing!(podWide());
      expect(landing.workspaceId).toBeNull();
      expect(landing.homeWorkspaceId).toBe(SPACE_B);
    });

    it("two home spaces, or none: no home, nothing fails", async () => {
      podLevel();
      homeSpaces.mockResolvedValue([SPACE_A, SPACE_B]);
      const home = async () =>
        (await handlerFor().landing!(podWide())).homeWorkspaceId;
      expect(await home()).toBeNull();
      homeSpaces.mockResolvedValue([]);
      expect(await home()).toBeNull();
    });

    it("a named space (chosen) is untouched: no separate home", async () => {
      kindIn(SPACE_A);
      writableSpaces.mockResolvedValue([SPACE_A]);
      homeSpaces.mockResolvedValue([SPACE_B]);
      const landing = await handlerFor().landing!(
        podWide({
          connectionSync: {
            state: {},
            intake: { exclude: [], space: SPACE_A },
          },
        })
      );
      expect(landing.workspaceId).toBe(SPACE_A);
      expect(landing.homeWorkspaceId).toBeUndefined();
    });
  });

  it("two spaces have the kind and none was chosen: fails clearly, reads and writes nothing", async () => {
    kindIn(SPACE_A, SPACE_B);
    writableSpaces.mockResolvedValue([SPACE_A, SPACE_B]);
    const handler = handlerFor();
    const err = await placed(handler.landing!(podWide())).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(SyncReadError);
    expect((err as SyncReadError).failure.errorClass).toBe("space_choice");
    expect((err as SyncReadError).message).toContain("choose the space");
    await expect(handler.fetchPage(podWide(), INITIAL)).rejects.toThrow(
      "choose the space"
    );
    expect(h.executeCapability).not.toHaveBeenCalled();
  });

  it("the space the person chose settles it", async () => {
    kindIn(SPACE_A, SPACE_B);
    writableSpaces.mockResolvedValue([SPACE_A, SPACE_B]);
    const ctx = podWide({
      connectionSync: { state: {}, intake: { exclude: [], space: SPACE_A } },
    });
    expect(await placed(handlerFor().landing!(ctx))).toBe(SPACE_A);
  });

  it("no space the owner can write has the kind: kind_missing", async () => {
    kindIn();
    writableSpaces.mockResolvedValue([SPACE_A]);
    const err = await placed(handlerFor().landing!(podWide())).catch(
      (e: unknown) => e
    );
    expect((err as SyncReadError).failure.errorClass).toBe("kind_missing");
  });

  it("an owner who cannot write in the chosen space is refused, and nothing is read", async () => {
    kindIn(SPACE_A);
    canWrite.mockResolvedValue(false);
    const ctx = podWide({
      connectionSync: { state: {}, intake: { exclude: [], space: SPACE_A } },
    });
    const err = await handlerFor()
      .fetchPage(ctx, INITIAL)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncReadError);
    expect((err as SyncReadError).failure.errorClass).toBe("permission");
    expect(canWrite).toHaveBeenCalledWith("owner-1", SPACE_A);
    expect(h.executeCapability).not.toHaveBeenCalled();
  });

  it("write access is checked on EVERY run, not when the space was chosen", async () => {
    kindIn(SPACE_A);
    const handler = handlerFor();
    const chosen = { state: {}, intake: { exclude: [], space: SPACE_A } };
    expect(
      await placed(handler.landing!(podWide({ connectionSync: chosen })))
    ).toBe(SPACE_A);
    canWrite.mockResolvedValue(false);
    await expect(
      placed(handler.landing!(podWide({ connectionSync: chosen })))
    ).rejects.toThrow("cannot write");
  });

  it("the tool row's own space is checked the same way", async () => {
    canWrite.mockResolvedValue(false);
    await expect(placed(handlerFor().landing!(ctxFor()))).rejects.toThrow(
      "cannot write"
    );
  });

  it("an invalid stored choice is an invalid intake, never ignored", async () => {
    const ctx = podWide({
      connectionSync: {
        state: {},
        intake: { exclude: [], space: "not-a-uuid" },
      },
    });
    await expect(placed(handlerFor().landing!(ctx))).rejects.toThrow(
      "not valid"
    );
  });

  it("one connection may feed different spaces for different kinds", async () => {
    kindIn(SPACE_A, SPACE_B);
    const meta = {
      sync: {
        enabled: true,
        kinds: {
          "record.playlist": { mapping: MAPPING },
          "record.track": {
            mapping: {
              ...MAPPING,
              record: { ...MAPPING.record, kind: "track", properties: {} },
            },
          },
        },
      },
    };
    const [playlist, track] = declaredRecordHandlers(PROVIDER, meta);
    const chose = (space: string) => ({
      state: {},
      intake: { exclude: [], space },
    });
    expect(
      await placed(
        playlist!.landing!(
          ctxFor(meta, "record.playlist", {
            workspaceId: null,
            connectionSync: chose(SPACE_A),
          })
        )
      )
    ).toBe(SPACE_A);
    expect(
      await placed(
        track!.landing!(
          ctxFor(meta, "record.track", {
            workspaceId: null,
            connectionSync: chose(SPACE_B),
          })
        )
      )
    ).toBe(SPACE_B);
  });
});

describe("typed values", () => {
  const TYPED = {
    ...MAPPING,
    record: {
      ...MAPPING.record,
      properties: {
        durationSeconds: "secs",
        trackCount: "count",
        explicit: "explicit",
        releasedOn: "released",
        description: "about",
      },
    },
  };
  const TYPED_PROPS = [
    { slug: "durationSeconds", valueType: "number" },
    { slug: "trackCount", valueType: "number" },
    { slug: "explicit", valueType: "boolean" },
    { slug: "releasedOn", valueType: "date" },
    { slug: "description", valueType: "string" },
  ];

  async function land(item: Record<string, unknown>) {
    lookup.mockResolvedValue(TYPED_PROPS);
    const meta = metadata(TYPED);
    const handler = handlerFor(meta);
    const ctx = ctxFor(meta);
    await handler.fetchPage(ctx, INITIAL);
    // As the runner does: the landing is resolved once and carried on the context.
    ctx.landing = await handler.landing!(ctx);
    return handler.mapItems([{ id: "1", name: "T", ...item }], ctx).graph
      .entities[0]!.properties;
  }

  it("a number lands as a number, a boolean as a boolean, a date as a date", async () => {
    expect(
      await land({
        secs: 215,
        count: "12",
        explicit: "true",
        released: "2026-03-04",
        about: "text",
      })
    ).toEqual({
      durationSeconds: 215,
      trackCount: 12,
      explicit: true,
      releasedOn: "2026-03-04",
      description: "text",
    });
  });

  it("a date-time is normalised to an ISO instant", async () => {
    expect(
      (await land({ released: "2026-03-04T10:00:00+02:00" })).releasedOn
    ).toBe("2026-03-04T08:00:00.000Z");
  });

  it("a value that does not convert is left out, never guessed and never text in a number", async () => {
    expect(
      await land({
        secs: "three minutes",
        count: "1e3",
        explicit: "yes",
        released: "last week",
        about: 42,
      })
    ).toEqual({});
    expect(await land({ secs: Number.NaN, count: { n: 1 } })).toEqual({});
  });

  it("a number is never written for a text property, nor text for a number", async () => {
    expect((await land({ about: 7 })).description).toBeUndefined();
    expect((await land({ secs: "7x" })).durationSeconds).toBeUndefined();
  });
});

describe("an invalid declaration fails the kind and never falls back", () => {
  const bad: Array<[string, unknown]> = [
    [
      "a prototype key in a path",
      { ...MAPPING, record: { ...MAPPING.record, title: "constructor.name" } },
    ],
    [
      "a prototype key behind an alternative",
      { ...MAPPING, record: { ...MAPPING.record, title: "name|__proto__" } },
    ],
    [
      "a property slug that is an identity signal",
      {
        ...MAPPING,
        record: { ...MAPPING.record, properties: { email: "mail" } },
      },
    ],
    [
      "too many properties",
      {
        ...MAPPING,
        record: {
          ...MAPPING.record,
          properties: Object.fromEntries(
            Array.from({ length: 41 }, (_, i) => [`p${i}`, "a"])
          ),
        },
      },
    ],
    [
      "no title path",
      { ...MAPPING, record: { ...MAPPING.record, title: undefined } },
    ],
    [
      "an unknown field",
      { ...MAPPING, record: { ...MAPPING.record, extra: "x" } },
    ],
    [
      "another kind than its key",
      { ...MAPPING, record: { ...MAPPING.record, kind: "track" } },
    ],
    [
      "another shape under a record key",
      {
        version: 1,
        shape: "person",
        form: "contact",
        read: MAPPING.read,
        record: { id: "id" },
      },
    ],
  ];
  for (const [name, mapping] of bad) {
    it(`${name}`, async () => {
      const err = await handlerFor(metadata(mapping))
        .fetchPage(ctxFor(metadata(mapping)), INITIAL)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SyncReadError);
      expect((err as SyncReadError).failure.errorClass).toBe("validation");
      expect(h.executeCapability).not.toHaveBeenCalled();
    });
  }

  it("a key with no mapping fails; nothing runs in its place", async () => {
    const meta = { sync: { enabled: true, kinds: { [KEY]: {} } } };
    const err = await handlerFor(meta)
      .fetchPage(ctxFor(meta), INITIAL)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncReadError);
    expect((err as SyncReadError).failure.errorClass).toBe("validation");
  });

  it("a property key named __proto__ never becomes a property", () => {
    const mapping = {
      ...MAPPING,
      record: {
        ...MAPPING.record,
        properties: JSON.parse('{"__proto__":"about"}'),
      },
    };
    const parsed = syncKindMappingSchema.safeParse(mapping);
    const keys = parsed.success
      ? Object.keys(
          (parsed.data as { record: { properties: object } }).record.properties
        )
      : [];
    expect(keys).not.toContain("__proto__");
    expect(({} as Record<string, unknown>).about).toBeUndefined();
    const item = JSON.parse('{"id":"1","name":"N","about":"x"}');
    const [handler] = declaredRecordHandlers(PROVIDER, metadata(mapping));
    const ctx = ctxFor(metadata(mapping));
    if (parsed.success) {
      const out = handler!.mapItems([item], landed(ctx)).graph.entities[0]!
        .properties;
      expect(Object.keys(out)).not.toContain("__proto__");
    }
  });

  it("the schema names the reason", () => {
    const parsed = syncKindMappingSchema.safeParse({
      ...MAPPING,
      record: { ...MAPPING.record, title: "constructor.name" },
    });
    expect(parsed.success).toBe(false);
  });
});

describe("provider data never reaches the prototype", () => {
  it("a path reads own keys only", () => {
    expect(readPath({}, "__proto__")).toBeUndefined();
    expect(readPath({}, "constructor")).toBeUndefined();
    expect(readPath({ a: {} }, "a.__proto__")).toBeUndefined();
    expect(readText({ a: { b: "x" } }, "a.b")).toBe("x");
  });

  it("a provider key named __proto__ is not read as a value", () => {
    const item = JSON.parse(
      '{"id":"1","name":"N","about":"ok","__proto__":"x"}'
    );
    const mapped = handlerFor().mapItems([item], landed(ctxFor()));
    expect(mapped.graph.entities[0]!.properties).toEqual({ description: "ok" });
    expect(({} as Record<string, unknown>).description).toBeUndefined();
  });
});

describe("who brings which kind is read from the keys", () => {
  it("lists the kinds a row declares, in code or not", () => {
    const meta = {
      sync: {
        enabled: true,
        kinds: {
          event: {},
          "record.playlist": { mapping: MAPPING },
          "record.track": {},
        },
      },
    };
    expect(declaredRecordKeys(meta)).toEqual([
      "record.playlist",
      "record.track",
    ]);
    expect(declaredRecordKeys({})).toEqual([]);
    expect(declaredRecordKeys(null)).toEqual([]);
  });

  it("a key that names no safe kind is not a declared record", () => {
    expect(
      declaredRecordKeys({ sync: { kinds: { "record.": {}, "record.A": {} } } })
    ).toEqual([]);
  });
});

describe("registered kinds are unchanged", () => {
  it("a row that declares no record runs exactly the registered kinds", () => {
    const google = getSyncKinds("google");
    expect(google.length).toBeGreaterThanOrEqual(3);
    expect(
      syncKindsFor("google", { sync: { enabled: true, kinds: {} } })
    ).toEqual(google);
    expect(syncKindsFor("google", null)).toEqual(google);
  });

  it("a Google row with a record key runs its own kinds, plus the record", () => {
    const meta = metadata();
    const kinds = syncKindsFor("google", meta).map((x) => x.kind);
    expect(kinds).toEqual([...getSyncKinds("google").map((x) => x.kind), KEY]);
  });

  it("a provider with no code and no declaration runs nothing", () => {
    expect(syncKindsFor(PROVIDER, {})).toEqual([]);
  });

  it("a registered kind's declared mapping is still read as before", () => {
    const read = readKindMapping("google", "contact", {
      sync: { kinds: { contact: {} } },
    });
    expect(read.status).toBe("built-in");
  });
});
