/**
 * The intake doors for a DECLARED record kind (`record.<kind>` on a tool row,
 * no code registered): the kind is listed, and its dry run resolves where the
 * records land BEFORE it reads, and neither throws for want of a landing nor
 * reads a source whose kind has nowhere to land.
 *
 * SEAM: the REAL handler built from the row, the real declared-mapping read;
 * faked: the registry row read, the row -> sync tool join, the store, the
 * capability door and the space's kind lookup (the seam of
 * `declared-record-kinds.ts`).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SPACE_A = "11111111-1111-4111-8111-111111111111";
const SPACE_B = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  row: null as null | {
    id: string;
    userId: string;
    capabilityId: string | null;
    deletedAt: Date | null;
  },
  metadata: {} as Record<string, unknown>,
  records: new Map<string, { state: object; intake?: unknown }>(),
  toolWorkspace: null as string | null,
  executeCapability: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => (h.row ? [h.row] : []) }),
        }),
      }),
    },
  };
});

vi.mock("./capability-nango-sync.js", () => ({
  resolveRowSyncProvider: vi.fn(async () => ({
    provider: "acme-music",
    tool: {
      id: "tool-1",
      createdBy: "u1",
      workspaceId: h.toolWorkspace,
      metadata: h.metadata,
    },
  })),
}));

vi.mock("../event-sync/sync-state-store.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readConnectionSync: vi.fn(async () => h.records),
}));

vi.mock("./execute-capability.js", () => ({
  executeCapability: h.executeCapability,
}));

import {
  dryRunConnectionIntake,
  readConnectionIntake,
} from "./connection-intake.js";
import { recordKindLookup } from "../event-sync/declared-record-kinds.js";

const KEY = "record.track";
const MAPPING = {
  version: 1,
  shape: "record",
  form: "declared",
  read: {
    verb: "acme_list_tracks",
    collection: "items",
    pageMax: 50,
    params: { limit: "{pageSize}", page: "{pageToken}" },
  },
  record: {
    kind: "track",
    id: "id",
    title: "name",
    properties: { artist: "artist", plays: "plays" },
  },
};
const PROPS = [
  { slug: "artist", valueType: "string", isLifecycle: false },
  { slug: "plays", valueType: "number", isLifecycle: false },
];

const lookup = vi.fn();
const canWrite = vi.fn();
const writableSpaces = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  h.row = {
    id: "conn-1",
    userId: "u1",
    capabilityId: "cap-1",
    deletedAt: null,
  };
  h.toolWorkspace = null;
  h.metadata = {
    sync: { enabled: true, kinds: { [KEY]: { mapping: MAPPING } } },
  };
  h.records = new Map();
  h.executeCapability.mockResolvedValue({
    kind: "run",
    skillId: "s",
    ackState: "applied",
    result: {
      nextPageToken: null,
      items: [
        { id: "t1", name: "Song A", artist: "Ana", plays: 10 },
        { name: "No id" },
      ],
    },
  });
  lookup.mockReset();
  // A pod-level read (no space lens) finds no such kind: the kind lives in spaces.
  lookup.mockImplementation(async (_kind: string, space: string | null) =>
    space === null ? null : PROPS
  );
  canWrite.mockReset();
  canWrite.mockResolvedValue(true);
  writableSpaces.mockReset();
  writableSpaces.mockResolvedValue([SPACE_A]);
  recordKindLookup.properties = lookup;
  recordKindLookup.canWrite = canWrite;
  recordKindLookup.writableSpaces = writableSpaces;
});

describe("a declared record kind in the intake doors", () => {
  it("is listed with the kinds a rule can filter", async () => {
    const read = await readConnectionIntake({
      userId: "u1",
      connectionId: "conn-1",
    });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.kinds.map((k) => k.kind)).toEqual([KEY]);
  });

  it("dry run: resolves the landing first, then reads one page and counts; no throw, nothing written", async () => {
    const out = await dryRunConnectionIntake({
      userId: "u1",
      connectionId: "conn-1",
      kind: KEY,
    });
    // The landing was resolved (the one space the owner writes in has the kind).
    expect(lookup).toHaveBeenCalledWith("track", SPACE_A, "u1");
    expect(h.executeCapability).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({
      ok: true,
      kind: KEY,
      read: 2,
      comeIn: 1,
      skippedByMapping: 1,
    });
  });

  it("dry run: the space the person chose is the one resolved", async () => {
    h.records = new Map([[KEY, { state: {}, intake: { space: SPACE_B } }]]);
    await dryRunConnectionIntake({
      userId: "u1",
      connectionId: "conn-1",
      kind: KEY,
    });
    expect(canWrite).toHaveBeenCalledWith("u1", SPACE_B);
    expect(lookup).toHaveBeenCalledWith("track", SPACE_B, "u1");
    expect(lookup).not.toHaveBeenCalledWith("track", SPACE_A, "u1");
  });

  it("dry run: a kind with nowhere to land fails with its named reason, and the source is never read", async () => {
    lookup.mockResolvedValue(null);
    await expect(
      dryRunConnectionIntake({
        userId: "u1",
        connectionId: "conn-1",
        kind: KEY,
      })
    ).rejects.toMatchObject({ failure: { errorClass: "kind_missing" } });
    expect(h.executeCapability).not.toHaveBeenCalled();
  });

  it("dry run: two candidate spaces and none chosen asks for a choice, nothing is read", async () => {
    writableSpaces.mockResolvedValue([SPACE_A, SPACE_B]);
    await expect(
      dryRunConnectionIntake({
        userId: "u1",
        connectionId: "conn-1",
        kind: KEY,
      })
    ).rejects.toMatchObject({ failure: { errorClass: "conflict" } });
    expect(h.executeCapability).not.toHaveBeenCalled();
  });
});
