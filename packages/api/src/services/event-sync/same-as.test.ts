/**
 * "Same as" (`same-as.ts`) without a database: how a code is read, what the
 * mapping accepts, what the shape writer carries, and how one page's twins
 * fold. The landing itself is `same-as-one-record.pglite.test.ts`.
 */
import { describe, it, expect } from "vitest";
import {
  SAME_AS_NAMESPACE,
  isSameAsScheme,
  isSameAsValue,
  sameAsSignalValue,
} from "./same-as.js";
import { readKindMapping, syncKindMappingSchema } from "./sync-mapping.js";
import { writeDeclaredRecordShape } from "./shape-writers.js";
import {
  foldSameAsTwins,
  type SyncGraph,
  type SyncGraphEntity,
} from "./sync-graph.js";

const mapping = (sameAs?: unknown) => ({
  version: 1,
  shape: "record",
  form: "declared",
  read: { verb: "list", collection: "items", pageMax: 50 },
  record: {
    kind: "track",
    id: "id",
    title: "name",
    ...(sameAs === undefined ? {} : { sameAs }),
    properties: { artist: "artist" },
  },
});

describe("a code is read by its scheme", () => {
  it("normalises an ISRC: case, spaces and hyphens do not change it", () => {
    const want = "sameas:track:isrc:FRZ031400001";
    expect(sameAsSignalValue("track", "isrc", "FRZ031400001")).toBe(want);
    expect(sameAsSignalValue("track", "isrc", " frz-03-14-00001 ")).toBe(want);
    expect(sameAsSignalValue("track", "isrc", "FR Z03 1400001")).toBe(want);
  });

  it("leaves a malformed code, a non-text value or an unknown scheme out", () => {
    for (const bad of [
      "",
      "FRZ03140000",
      "FRZ0314000012",
      "1RZ031400001",
      "FRZ03140000A",
    ]) {
      expect(sameAsSignalValue("track", "isrc", bad), bad).toBeUndefined();
    }
    expect(sameAsSignalValue("track", "isrc", 42)).toBeUndefined();
    expect(sameAsSignalValue("track", "upc", "FRZ031400001")).toBeUndefined();
    expect(isSameAsScheme("isrc")).toBe(true);
    expect(isSameAsScheme("constructor")).toBe(false);
  });

  it("lives in a namespace no provider id enters, and names the kind", () => {
    const v = sameAsSignalValue("track", "isrc", "FRZ031400001")!;
    expect(v.startsWith(`${SAME_AS_NAMESPACE}:`)).toBe(true);
    expect(isSameAsValue(v)).toBe(true);
    // A provider's own id is `<provider>:<id>`: never a same-as value.
    expect(isSameAsValue("spotify:track:abc")).toBe(false);
    expect(isSameAsValue("linkedin:ACo123")).toBe(false);
    // Another kind is another signal.
    expect(sameAsSignalValue("single", "isrc", "FRZ031400001")).not.toBe(v);
  });
});

describe("the mapping", () => {
  it("accepts a valid sameAs and a mapping with none", () => {
    expect(
      syncKindMappingSchema.safeParse(
        mapping([{ scheme: "isrc", path: "track.external_ids.isrc" }])
      ).success
    ).toBe(true);
    expect(syncKindMappingSchema.safeParse(mapping()).success).toBe(true);
  });

  it("refuses an unknown scheme, a scheme twice, a bad path and a stray key", () => {
    const refused = (sameAs: unknown) =>
      syncKindMappingSchema.safeParse(mapping(sameAs)).success;
    expect(refused([{ scheme: "upc", path: "x" }])).toBe(false);
    expect(refused([{ scheme: "ISRC", path: "x" }])).toBe(false);
    expect(
      refused([
        { scheme: "isrc", path: "a" },
        { scheme: "isrc", path: "b" },
      ])
    ).toBe(false);
    expect(refused([{ scheme: "isrc", path: "a.__proto__.b" }])).toBe(false);
    expect(refused([{ scheme: "isrc", path: "a", extra: 1 }])).toBe(false);
  });

  it("reads through the one reader as a declared mapping", () => {
    const read = readKindMapping("acme", "record.track", {
      sync: {
        kinds: {
          "record.track": {
            mapping: mapping([{ scheme: "isrc", path: "isrc" }]),
          },
        },
      },
    });
    expect(read.status).toBe("declared");
  });
});

describe("the shape writer", () => {
  const parsed = syncKindMappingSchema.parse(
    mapping([{ scheme: "isrc", path: "track.isrc" }])
  );
  const write = (item: unknown) => {
    if (parsed.form !== "declared") throw new Error("not declared");
    const out = writeDeclaredRecordShape(parsed, item, "acme");
    if ("skip" in out) throw new Error("skipped");
    return out.graph.entities[0]!;
  };

  it("carries the record's normalised code", () => {
    expect(
      write({ id: "1", name: "S", track: { isrc: "fr-z03-14-00001" } }).sameAs
    ).toEqual(["sameas:track:isrc:FRZ031400001"]);
  });

  it("carries none for a missing or malformed code", () => {
    expect(write({ id: "1", name: "S" }).sameAs).toBeUndefined();
    expect(
      write({ id: "1", name: "S", track: { isrc: "x" } }).sameAs
    ).toBeUndefined();
  });
});

describe("foldSameAsTwins", () => {
  const entity = (
    ref: string,
    over: Partial<SyncGraphEntity> = {}
  ): SyncGraphEntity => ({
    ref,
    profileSlug: "track",
    title: ref,
    properties: {},
    identity: { source: "acme", externalId: `track:${ref}`, url: null },
    ...over,
  });
  const CODE = "sameas:track:isrc:FRZ031400001";

  it("folds records of one kind sharing a code into the first", () => {
    const graph: SyncGraph = {
      entities: [
        entity("a", { sameAs: [CODE], properties: { x: 1 } }),
        entity("b", { sameAs: [CODE], properties: { x: 2, y: 3 } }),
        entity("c"),
      ],
      relations: [
        { sourceRef: "b", targetRef: "c", type: "by" },
        { sourceRef: "a", targetRef: "c", type: "by" },
      ],
    };
    const out = foldSameAsTwins(graph);
    expect(out.entities.map((e) => e.ref)).toEqual(["a", "c"]);
    const kept = out.entities[0]!;
    // The first value stays; only an empty one is filled.
    expect(kept.properties).toEqual({ x: 1, y: 3 });
    expect(kept.alsoIdentities).toEqual([
      { source: "acme", externalId: "track:b", url: null, fillOnly: true },
    ]);
    // Its relation moved to the first, and the two are one edge.
    expect(out.relations).toEqual([
      { sourceRef: "a", targetRef: "c", type: "by" },
    ]);
    // The input graph is not changed.
    expect(graph.entities).toHaveLength(3);
    expect(graph.entities[0]!.properties).toEqual({ x: 1 });
  });

  it("never folds a record with no code, or another kind", () => {
    const graph: SyncGraph = {
      entities: [
        entity("a", { sameAs: [CODE] }),
        entity("b"),
        entity("c", {
          profileSlug: "single",
          sameAs: [CODE.replace("track", "single")],
        }),
        entity("d", { profileSlug: "single", sameAs: [CODE] }),
      ],
      relations: [],
    };
    expect(foldSameAsTwins(graph)).toBe(graph);
  });
});
