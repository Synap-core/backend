/**
 * Step 1 of "members inside a record": the mapping of a KEPT record accepts
 * and validates `read.items` (the members' list, their record, the link type,
 * the optional change token and total), and a live kind's `read.items` keeps
 * its own shape. A bad declaration is refused with its own reason, never as
 * "no variant matched".
 */
import { describe, it, expect } from "vitest";
import { readKindMapping, syncKindMappingSchema } from "./sync-mapping.js";

const members = (over: Record<string, unknown> = {}) => ({
  read: {
    verb: "list_members",
    collection: "items",
    pageMax: 50,
    pageBy: "offset",
    params: { id: "{id}", limit: "{pageSize}", offset: "{offset}" },
  },
  record: {
    kind: "track",
    id: "item.id",
    title: "item.name",
    sameAs: [{ scheme: "isrc", path: "item.isrc" }],
    properties: { artist: "item.artist" },
    skipWhen: [{ path: "item.local" }],
  },
  linkType: "contains_track",
  changeToken: "snapshot",
  total: "total",
  ...over,
});

const parent = (mode: "keep" | "live", items?: unknown) => ({
  version: 1,
  shape: "record",
  form: "declared",
  mode,
  read: {
    verb: "list_playlists",
    collection: "items",
    pageMax: 50,
    ...(items === undefined ? {} : { items }),
  },
  record: { kind: "playlist", id: "id", title: "name" },
});

describe("read.items on a kept record", () => {
  it("accepts the members' declaration", () => {
    const parsed = syncKindMappingSchema.parse(parent("keep", members()));
    expect(parsed).toMatchObject({ form: "declared", mode: "keep" });
    const items = (parsed as { read: { items?: Record<string, unknown> } }).read
      .items;
    expect(items).toMatchObject({
      linkType: "contains_track",
      changeToken: "snapshot",
      total: "total",
      record: { kind: "track" },
    });
  });

  it("the change token and the total are optional", () => {
    const m = members();
    delete (m as Record<string, unknown>).changeToken;
    delete (m as Record<string, unknown>).total;
    expect(syncKindMappingSchema.safeParse(parent("keep", m)).success).toBe(
      true
    );
  });

  it.each([
    [
      "a member list that does not page by offset (no position)",
      members({
        read: { verb: "v", collection: "items", pageMax: 50, params: {} },
      }),
      "pages by offset",
    ],
    [
      "a member with no kind",
      members({ record: { id: "id", title: "name" } }),
      '"record","kind"',
    ],
    [
      "a link type that is not a slug",
      members({ linkType: "Has Songs" }),
      "slug",
    ],
    [
      "a path naming a prototype key",
      members({ total: "__proto__" }),
      "prototype",
    ],
    ["an unknown field", members({ extra: 1 }), "extra"],
  ])("refuses %s, naming its reason", (_name, items, word) => {
    const parsed = syncKindMappingSchema.safeParse(parent("keep", items));
    expect(parsed.success).toBe(false);
    const message = JSON.stringify(
      parsed.success ? [] : parsed.error.issues.map((i) => [i.path, i.message])
    );
    expect(message).toContain(word);
  });

  it("refuses an identity property on a member (the same floor as any record)", () => {
    const parsed = syncKindMappingSchema.safeParse(
      parent(
        "keep",
        members({
          record: {
            kind: "track",
            id: "id",
            title: "t",
            properties: { email: "x" },
          },
        })
      )
    );
    expect(parsed.success).toBe(false);
  });

  it("a kept kind's items must be members, a live kind's must not be", () => {
    const liveShape = {
      read: { verb: "v", collection: "items", pageMax: 50 },
      record: { id: "id", title: "name" },
    };
    const keptWithLive = syncKindMappingSchema.safeParse(
      parent("keep", liveShape)
    );
    expect(keptWithLive.success).toBe(false);
    const liveWithKept = syncKindMappingSchema.safeParse(
      parent("live", members())
    );
    expect(liveWithKept.success).toBe(false);
    expect(
      syncKindMappingSchema.safeParse(parent("live", liveShape)).success
    ).toBe(true);
  });
});

describe("the reader", () => {
  it("returns a declared kept mapping with its members, and an invalid one as invalid", () => {
    const row = (items: unknown) => ({
      sync: {
        kinds: { "record.playlist": { mapping: parent("keep", items) } },
      },
    });
    const ok = readKindMapping(
      "acme",
      "record.playlist",
      row(members()) as never
    );
    expect(ok.status).toBe("declared");
    const bad = readKindMapping(
      "acme",
      "record.playlist",
      row(members({ linkType: "" })) as never
    );
    expect(bad.status).toBe("invalid");
  });
});
