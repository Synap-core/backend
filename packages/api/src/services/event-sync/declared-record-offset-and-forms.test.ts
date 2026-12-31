/**
 * Declared records, two additions: a read that pages by OFFSET (`read.pageBy`,
 * the provider's `next` is a whole URL, not a token) and the VALUE FORMS of
 * `record.properties` (`{ path, scale }`, `{ each, path, join }`,
 * `{ value }`). Shaped like Spotify's saved tracks.
 *
 * SEAM: as `declared-record-kinds.test.ts`: the REAL handler built from the
 * row, the REAL mapping read and shape writer; only the capability door and
 * the space's kind lookup are faked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ executeCapability: vi.fn() }));

vi.mock("../capabilities/execute-capability.js", () => ({
  executeCapability: h.executeCapability,
}));

import {
  declaredRecordHandlers,
  declaredRecordRefreshPatch,
  digestOf,
  parseDigests,
  recordKindLookup,
} from "./declared-record-kinds.js";
import {
  SyncReadError,
  type SyncFetchRequest,
  type SyncKindContext,
  type SyncKindHandler,
} from "./sync-kind-registry.js";
import { syncKindMappingSchema } from "./sync-mapping.js";

const PROVIDER = "acme-music";
const KEY = "record.track";

const READ = {
  verb: "acme_saved_tracks",
  collection: "tracks",
  nextPageToken: "next",
  pageMax: 3,
  params: { limit: "{pageSize}", offset: "{offset}" },
};

function mappingOf(
  properties: Record<string, unknown> = {},
  read: Record<string, unknown> = { ...READ, pageBy: "offset" }
) {
  return {
    version: 1,
    shape: "record",
    form: "declared",
    read,
    record: {
      kind: "track",
      id: "track.id",
      title: "track.name",
      url: "track.external_urls.spotify",
      properties,
    },
  };
}

const metadata = (mapping: unknown) => ({
  sync: { enabled: true, kinds: { [KEY]: { mapping } } },
});

function handlerFor(mapping: unknown): SyncKindHandler {
  const [handler] = declaredRecordHandlers(PROVIDER, metadata(mapping));
  if (!handler) throw new Error("no declared handler");
  return handler;
}

function ctxFor(
  mapping: unknown,
  over: Partial<SyncKindContext> = {}
): SyncKindContext {
  return {
    provider: PROVIDER,
    kind: KEY,
    owner: "owner-1",
    workspaceId: "ws-1",
    connectionId: "conn-1",
    runId: `run-${Math.random()}`,
    kindConfig: { enabled: true, windowDays: 90, itemLimit: 200, sources: [] },
    toolId: "tool-1",
    toolMetadata: metadata(mapping),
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

const run = (result: Record<string, unknown>) => ({
  kind: "run",
  skillId: "s",
  result,
  ackState: "applied",
});

const lookup = vi.fn();

beforeEach(() => {
  h.executeCapability.mockReset();
  lookup.mockReset();
  lookup.mockResolvedValue([]);
  recordKindLookup.properties = lookup;
  recordKindLookup.canWrite = vi.fn(async () => true);
  recordKindLookup.writableSpaces = vi.fn(async () => []);
  recordKindLookup.homeSpaces = vi.fn(async () => []);
});

// ── Offset paging ───────────────────────────────────────────────────────────────

/** A provider that pages by limit and offset, answering `next` as a whole URL. */
function offsetProvider(total: number, opts: { neverEnds?: boolean } = {}) {
  h.executeCapability.mockImplementation(
    async ({ parameters }: { parameters: Record<string, unknown> }) => {
      const offset = Number(parameters.offset ?? 0);
      const limit = Number(parameters.limit);
      const tracks = Array.from(
        { length: Math.max(0, Math.min(limit, total - offset)) },
        (_, i) => ({
          track: { id: `t${offset + i}`, name: `Song ${offset + i}` },
        })
      );
      const more = opts.neverEnds || offset + limit < total;
      return run({
        tracks,
        total,
        next: more
          ? `https://api.example/v1/me/tracks?offset=${offset + limit}&limit=${limit}`
          : null,
      });
    }
  );
}

/** Reads pages the way the runner does: the token goes straight back. */
async function readAll(
  handler: SyncKindHandler,
  ctx: SyncKindContext,
  from: string | null = null
) {
  const items: Array<{ track: { id: string } }> = [];
  const tokens: Array<string | null> = [];
  let pageToken = from;
  let guard = 0;
  do {
    const page = await handler.fetchPage(ctx, { ...INITIAL, pageToken });
    items.push(...(page.items as typeof items));
    pageToken = page.nextPageToken;
    tokens.push(pageToken);
    guard += 1;
  } while (pageToken && guard < 20);
  return { items, tokens };
}

describe("a read that pages by offset", () => {
  const mapping = mappingOf();

  it("a three-page list arrives complete and once, the token being the offset", async () => {
    offsetProvider(7);
    const { items, tokens } = await readAll(
      handlerFor(mapping),
      ctxFor(mapping)
    );
    expect(items.map((i) => i.track.id)).toEqual([
      "t0",
      "t1",
      "t2",
      "t3",
      "t4",
      "t5",
      "t6",
    ]);
    expect(tokens).toEqual(["3", "6", null]);
    const sent = h.executeCapability.mock.calls.map(
      (c) => (c[0] as { parameters: Record<string, unknown> }).parameters
    );
    // The first page has no token and sends offset 0, as a number.
    expect(sent).toEqual([
      { limit: 3, offset: 0 },
      { limit: 3, offset: 3 },
      { limit: 3, offset: 6 },
    ]);
  });

  it("resumes from a checkpointed offset, not from the start", async () => {
    offsetProvider(7);
    const { items, tokens } = await readAll(
      handlerFor(mapping),
      ctxFor(mapping),
      "3"
    );
    expect(items.map((i) => i.track.id)).toEqual(["t3", "t4", "t5", "t6"]);
    expect(tokens).toEqual(["6", null]);
    expect(h.executeCapability.mock.calls[0]![0]).toMatchObject({
      parameters: { limit: 3, offset: 3 },
    });
  });

  it("the offset moves by the page size requested, not by the provider's URL", async () => {
    offsetProvider(100);
    const page = await handlerFor(mapping).fetchPage(ctxFor(mapping), {
      ...INITIAL,
      pageSize: 2,
    });
    expect(page.nextPageToken).toBe("2");
  });

  it("a `next` that never empties ends at the first empty page", async () => {
    offsetProvider(6, { neverEnds: true });
    const { items, tokens } = await readAll(
      handlerFor(mapping),
      ctxFor(mapping)
    );
    expect(items).toHaveLength(6);
    expect(tokens).toEqual(["3", "6", null]);
  });

  it.each(["abc", "-1", "1.5", "", "3 ", "1e3", "0x10"])(
    "a stored token %j that is not a whole number fails the read, never restarts at 0",
    async (token) => {
      offsetProvider(7);
      const err = await handlerFor(mapping)
        .fetchPage(ctxFor(mapping), { ...INITIAL, pageToken: token })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SyncReadError);
      expect((err as SyncReadError).failure.errorClass).toBe("validation");
      expect((err as SyncReadError).message).toContain("not a whole number");
      expect(h.executeCapability).not.toHaveBeenCalled();
    }
  );

  it("works with per-source cursors: each source pages from 0, the cursor names source and offset", async () => {
    offsetProvider(4);
    const bySource = mappingOf(
      {},
      {
        ...READ,
        pageBy: "offset",
        params: { limit: "{pageSize}", offset: "{offset}", list: "{source}" },
      }
    );
    const ctx = ctxFor(bySource, {
      kindConfig: {
        enabled: true,
        windowDays: 90,
        itemLimit: 200,
        sources: ["a", "b"],
      },
    });
    const handler = handlerFor(bySource);
    const p1 = await handler.fetchPage(ctx, INITIAL);
    expect(p1.nextPageToken).toBe(JSON.stringify({ calendar: 0, token: "3" }));
    const p2 = await handler.fetchPage(ctx, {
      ...INITIAL,
      pageToken: p1.nextPageToken,
    });
    // Source a ends: source b starts with no token, so at offset 0.
    expect(p2.nextPageToken).toBe(JSON.stringify({ calendar: 1, token: null }));
    const p3 = await handler.fetchPage(ctx, {
      ...INITIAL,
      pageToken: p2.nextPageToken,
    });
    expect(p3.nextPageToken).toBe(JSON.stringify({ calendar: 1, token: "3" }));
    const sent = h.executeCapability.mock.calls.map(
      (c) => (c[0] as { parameters: Record<string, unknown> }).parameters
    );
    expect(sent).toEqual([
      { limit: 3, offset: 0, list: "a" },
      { limit: 3, offset: 3, list: "a" },
      { limit: 3, offset: 0, list: "b" },
    ]);
  });

  it("token paging is unchanged: the field's value is the next token, and the parsed mapping gains nothing", async () => {
    const tokenMapping = mappingOf(
      {},
      { ...READ, nextPageToken: "nextToken", params: { page: "{pageToken}" } }
    );
    h.executeCapability.mockResolvedValue(
      run({ tracks: [{ track: { id: "t1", name: "A" } }], nextToken: "abc" })
    );
    const page = await handlerFor(tokenMapping).fetchPage(
      ctxFor(tokenMapping),
      INITIAL
    );
    expect(page.nextPageToken).toBe("abc");
    // A token that is not a number is just a token there.
    await handlerFor(tokenMapping).fetchPage(ctxFor(tokenMapping), {
      ...INITIAL,
      pageToken: "abc",
    });
    expect(h.executeCapability.mock.calls[1]![0]).toMatchObject({
      parameters: { page: "abc" },
    });
    const parsed = syncKindMappingSchema.parse(tokenMapping);
    expect("pageBy" in parsed.read).toBe(false);
  });

  it("only `offset` is a way to page", () => {
    expect(
      syncKindMappingSchema.safeParse(
        mappingOf({}, { ...READ, pageBy: "page" })
      ).success
    ).toBe(false);
  });
});

// ── Value forms ─────────────────────────────────────────────────────────────────

const TRACK = {
  added_at: "2024-05-01T10:00:00Z",
  track: {
    id: "4uLU6hMCjMI75M1A2tKUQC",
    name: "Never Gonna Give You Up",
    duration_ms: 213573,
    artists: [{ name: "Rick Astley" }, { name: "Someone Else" }],
    album: { name: "Whenever You Need Somebody" },
    external_urls: { spotify: "https://open.example/track/4uLU" },
  },
};
const LOCAL_FILE = {
  added_at: "2024-05-02T10:00:00Z",
  track: { id: null, name: "My own demo", duration_ms: 1000, artists: [] },
};
const REMOVED = { added_at: "2024-05-03T10:00:00Z", track: null };

const SPOTIFY_PROPERTIES = {
  artists: { each: "track.artists", path: "name", join: ", " },
  album: "track.album.name",
  durationSeconds: { path: "track.duration_ms", scale: 0.001 },
  addedAt: "added_at",
  service: { value: "spotify" },
};
const SPOTIFY_TYPES = new Map([
  ["artists", "string"],
  ["album", "string"],
  ["durationSeconds", "number"],
  ["addedAt", "date"],
  ["service", "string"],
] as const);

function typed(ctx: SyncKindContext): SyncKindContext {
  return {
    ...ctx,
    landing: {
      workspaceId: ctx.workspaceId,
      valueTypes: new Map(SPOTIFY_TYPES) as never,
    },
  };
}

describe("value forms of a declared record's properties", () => {
  const mapping = mappingOf(SPOTIFY_PROPERTIES);

  it("a Spotify saved track fills every form; a local file and a removed track are skipped, the page does not fail", () => {
    const handler = handlerFor(mapping);
    const mapped = handler.mapItems(
      [
        TRACK,
        LOCAL_FILE,
        REMOVED,
        { ...TRACK, track: { ...TRACK.track, id: "x2" } },
      ],
      typed(ctxFor(mapping))
    );
    expect(mapped.skipped).toBe(2);
    expect(mapped.graph.entities).toHaveLength(2);
    expect(mapped.graph.entities[0]).toMatchObject({
      profileSlug: "track",
      title: "Never Gonna Give You Up",
      properties: {
        artists: "Rick Astley, Someone Else",
        album: "Whenever You Need Somebody",
        durationSeconds: 213.573,
        addedAt: "2024-05-01T10:00:00.000Z",
        service: "spotify",
      },
      identity: {
        source: PROVIDER,
        externalId: "track:4uLU6hMCjMI75M1A2tKUQC",
        url: "https://open.example/track/4uLU",
      },
    });
  });

  it("scale rounds to 3 decimals without float noise", () => {
    const handler = handlerFor(mapping);
    const props = (ms: unknown) =>
      handler.mapItems(
        [{ track: { ...TRACK.track, duration_ms: ms } }],
        typed(ctxFor(mapping))
      ).graph.entities[0]!.properties;
    expect(props(214000)).toMatchObject({ durationSeconds: 214 });
    expect(props(1)).toMatchObject({ durationSeconds: 0.001 });
    expect(props("2500")).toMatchObject({ durationSeconds: 2.5 });
    expect(props("slow")).not.toHaveProperty("durationSeconds");
    expect(props(null)).not.toHaveProperty("durationSeconds");
  });

  it("join skips elements with no text, and leaves the property out when none has", () => {
    const handler = handlerFor(mapping);
    const props = (artists: unknown) =>
      handler.mapItems(
        [{ track: { ...TRACK.track, artists } }],
        typed(ctxFor(mapping))
      ).graph.entities[0]!.properties;
    expect(
      props([{ name: "A" }, {}, { name: " " }, { name: "B" }])
    ).toMatchObject({ artists: "A, B" });
    expect(props([])).not.toHaveProperty("artists");
    expect(props("not a list")).not.toHaveProperty("artists");
    expect(props(undefined)).not.toHaveProperty("artists");
  });

  it("a list is read up to its bound", () => {
    const handler = handlerFor(mapping);
    const artists = Array.from({ length: 150 }, (_, i) => ({ name: `a${i}` }));
    const out = handler.mapItems(
      [{ track: { ...TRACK.track, artists } }],
      typed(ctxFor(mapping))
    ).graph.entities[0]!.properties.artists as string;
    expect(out.split(", ")).toHaveLength(100);
  });

  it("a constant converts like any value: it is left out where the kind types it otherwise", () => {
    // Each handler runs the mapping on ITS context's tool row: build both from one.
    const constant = mappingOf({ service: { value: "spotify" } });
    const asNumber = {
      ...ctxFor(constant),
      landing: {
        workspaceId: "ws-1",
        valueTypes: new Map([["service", "number"]]) as never,
      },
    };
    expect(
      handlerFor(constant).mapItems([TRACK], asNumber).graph.entities[0]!
        .properties
    ).toEqual({});
    const asString = {
      ...asNumber,
      landing: {
        workspaceId: "ws-1",
        valueTypes: new Map([["service", "string"]]) as never,
      },
    };
    expect(
      handlerFor(constant).mapItems([TRACK], asString).graph.entities[0]!
        .properties
    ).toEqual({ service: "spotify" });
    const flagged = mappingOf({ flag: { value: true } });
    expect(
      handlerFor(flagged).mapItems([TRACK], {
        ...ctxFor(flagged),
        landing: {
          workspaceId: "ws-1",
          valueTypes: new Map([["flag", "boolean"]]) as never,
        },
      }).graph.entities[0]!.properties
    ).toEqual({ flag: true });
  });

  it("a record read again unchanged writes nothing, with each form", () => {
    const handler = handlerFor(mapping);
    const ctx = typed(ctxFor(mapping));
    const first = handler.mapItems([TRACK], ctx).graph.entities[0]!;
    const again = handler.mapItems([TRACK], ctx).graph.entities[0]!;
    const known = parseDigests(handler.linkSyncHash!(first));
    expect(known?.p.durationSeconds).toBe(digestOf(213.573));
    const patch = declaredRecordRefreshPatch(
      { properties: first.properties, title: first.title },
      { properties: again.properties, title: again.title },
      { digests: known, untouched: false }
    );
    expect(patch.properties).toEqual({});
    expect(patch.title).toBeUndefined();
  });

  it("a changed value of a form still refreshes", () => {
    const handler = handlerFor(mapping);
    const ctx = typed(ctxFor(mapping));
    const first = handler.mapItems([TRACK], ctx).graph.entities[0]!;
    const changed = handler.mapItems(
      [
        {
          ...TRACK,
          track: {
            ...TRACK.track,
            duration_ms: 200000,
            artists: [{ name: "Z" }],
          },
        },
      ],
      ctx
    ).graph.entities[0]!;
    const patch = declaredRecordRefreshPatch(
      { properties: first.properties, title: first.title },
      { properties: changed.properties, title: changed.title },
      { digests: parseDigests(handler.linkSyncHash!(first)), untouched: false }
    );
    expect(patch.properties).toEqual({ durationSeconds: 200, artists: "Z" });
  });

  it("a scaled value fills a number only: the kind fails with its reason before anything is read", async () => {
    lookup.mockResolvedValue([
      { slug: "durationSeconds", valueType: "string", isLifecycle: false },
    ]);
    const only = mappingOf({
      durationSeconds: { path: "track.duration_ms", scale: 0.001 },
    });
    const err = await handlerFor(only).landing!(ctxFor(only)).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(SyncReadError);
    expect((err as SyncReadError).failure.errorClass).toBe("validation");
    expect((err as SyncReadError).message).toContain(
      "scaled value fills a number"
    );
    // A number is accepted.
    lookup.mockResolvedValue([
      { slug: "durationSeconds", valueType: "number", isLifecycle: false },
    ]);
    const landing = await handlerFor(only).landing!(ctxFor(only));
    expect(landing.valueTypes.get("durationSeconds")).toBe("number");
  });

  describe("the schema", () => {
    const parses = (properties: unknown) =>
      syncKindMappingSchema.safeParse(mappingOf(properties as never)).success;

    it("accepts a path and each form", () => {
      expect(parses({ a: "x.y", b: "x|y", ...SPOTIFY_PROPERTIES })).toBe(true);
      expect(parses({ n: { value: 3 }, b: { value: false } })).toBe(true);
      expect(parses({ n: { path: "x", scale: -2 } })).toBe(true);
    });

    it.each([
      ["a scale of 0", { p: { path: "x", scale: 0 } }],
      ["a scale that is text", { p: { path: "x", scale: "2" } }],
      ["a scale with no path", { p: { scale: 2 } }],
      ["a join with no separator", { p: { each: "l", path: "n" } }],
      ["an empty separator", { p: { each: "l", path: "n", join: "" } }],
      [
        "a very long separator",
        { p: { each: "l", path: "n", join: "x".repeat(21) } },
      ],
      ["a join with no path", { p: { each: "l", join: "," } }],
      ["a constant that is an object", { p: { value: {} } }],
      ["an empty constant", { p: { value: "" } }],
      ["a constant that is infinite", { p: { value: Infinity } }],
      ["two forms at once", { p: { path: "x", scale: 2, value: "a" } }],
      ["an unknown key", { p: { path: "x", scale: 2, round: 1 } }],
      ["an empty object", { p: {} }],
      [
        "a forbidden path word in a scale",
        { p: { path: "__proto__", scale: 2 } },
      ],
      [
        "a forbidden path word in each",
        { p: { each: "a.constructor", path: "n", join: "," } },
      ],
      ["a path that is not text", { p: 3 }],
    ])("refuses %s", (_label, properties) => {
      expect(parses(properties)).toBe(false);
    });

    it("an identity property is still refused with a form", () => {
      expect(parses({ email: { value: "a@b.c" } })).toBe(false);
    });
  });
});
