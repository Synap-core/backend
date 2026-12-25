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
  setKindIntake: vi.fn(),
  setKindLandingSpace: vi.fn(),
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
  setKindIntake: h.setKindIntake,
  setKindLandingSpace: h.setKindLandingSpace,
}));

vi.mock("./execute-capability.js", () => ({
  executeCapability: h.executeCapability,
}));

import {
  dryRunConnectionIntake,
  readConnectionIntake,
  setConnectionIntakeRules,
  setConnectionLandingSpace,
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
const spaceNames = vi.fn();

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
  spaceNames.mockReset();
  spaceNames.mockImplementation(
    async (ids: string[]) =>
      new Map(ids.map((id) => [id, id === SPACE_A ? "Alpha" : "Beta"]))
  );
  recordKindLookup.spaceNames = spaceNames;
  h.setKindIntake.mockReset();
  h.setKindIntake.mockResolvedValue(true);
  h.setKindLandingSpace.mockReset();
  h.setKindLandingSpace.mockResolvedValue(true);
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
    ).rejects.toMatchObject({ failure: { errorClass: "space_choice" } });
    expect(h.executeCapability).not.toHaveBeenCalled();
  });
});

const NAME_A = { id: SPACE_A, name: "Alpha" };
const NAME_B = { id: SPACE_B, name: "Beta" };

async function landingOf(): Promise<unknown> {
  const read = await readConnectionIntake({
    userId: "u1",
    connectionId: "conn-1",
  });
  if (!read.ok) throw new Error("not read");
  return read.kinds.find((k) => k.kind === KEY)?.landing;
}

describe("connectors.intakeRules: where a declared kind lands", () => {
  it("carries the connection's own id", async () => {
    const read = await readConnectionIntake({
      userId: "u1",
      connectionId: "conn-1",
    });
    expect(read).toMatchObject({ ok: true, connectionId: "conn-1" });
  });

  it("one space has the kind and none was chosen: resolved there, not chosen", async () => {
    expect(await landingOf()).toEqual({
      spaceId: SPACE_A,
      chosen: false,
      candidates: [NAME_A],
      state: "resolved",
    });
  });

  it("several spaces fit: choose, with every candidate named", async () => {
    writableSpaces.mockResolvedValue([SPACE_A, SPACE_B]);
    expect(await landingOf()).toEqual({
      spaceId: null,
      chosen: false,
      candidates: [NAME_A, NAME_B],
      state: "choose",
    });
  });

  it("no space the owner can write has the kind: none", async () => {
    lookup.mockResolvedValue(null);
    expect(await landingOf()).toEqual({
      spaceId: null,
      chosen: false,
      candidates: [],
      state: "none",
    });
  });

  it("a pod-level kind: resolved with no space", async () => {
    lookup.mockResolvedValue(PROPS);
    expect(await landingOf()).toMatchObject({
      spaceId: null,
      chosen: false,
      state: "resolved",
    });
  });

  it("the space the person chose: resolved, chosen, the others still offered", async () => {
    writableSpaces.mockResolvedValue([SPACE_A, SPACE_B]);
    h.records = new Map([[KEY, { state: {}, intake: { space: SPACE_B } }]]);
    expect(await landingOf()).toEqual({
      spaceId: SPACE_B,
      chosen: true,
      candidates: [NAME_A, NAME_B],
      state: "resolved",
    });
  });

  it("the tool row's space settles it when nothing was chosen", async () => {
    h.toolWorkspace = SPACE_B;
    writableSpaces.mockResolvedValue([SPACE_A, SPACE_B]);
    expect(await landingOf()).toMatchObject({
      spaceId: SPACE_B,
      chosen: false,
      state: "resolved",
    });
  });

  it("a chosen space the owner can no longer write in is not resolved: choose again", async () => {
    h.records = new Map([[KEY, { state: {}, intake: { space: SPACE_B } }]]);
    canWrite.mockImplementation(async (_u: string, space: string) => {
      return space !== SPACE_B;
    });
    expect(await landingOf()).toEqual({
      spaceId: SPACE_B,
      chosen: true,
      candidates: [NAME_A],
      state: "choose",
    });
  });

  it("a chosen space that lost the kind is not resolved: choose again", async () => {
    h.records = new Map([[KEY, { state: {}, intake: { space: SPACE_B } }]]);
    lookup.mockImplementation(async (_k: string, space: string | null) =>
      space === SPACE_A ? PROPS : null
    );
    expect(await landingOf()).toEqual({
      spaceId: SPACE_B,
      chosen: true,
      candidates: [NAME_A],
      state: "choose",
    });
  });

  it("a chosen space that cannot take it and nowhere else can: none", async () => {
    h.records = new Map([[KEY, { state: {}, intake: { space: SPACE_B } }]]);
    canWrite.mockResolvedValue(false);
    writableSpaces.mockResolvedValue([]);
    expect(await landingOf()).toMatchObject({
      spaceId: SPACE_B,
      chosen: true,
      candidates: [],
      state: "none",
    });
  });

  it("a failed lookup fails the read; it never reads as none", async () => {
    lookup.mockRejectedValue(new Error("db down"));
    await expect(
      readConnectionIntake({ userId: "u1", connectionId: "conn-1" })
    ).rejects.toThrow("db down");
  });

  it("another user's connection is not found", async () => {
    await expect(
      readConnectionIntake({ userId: "u2", connectionId: "conn-1" })
    ).resolves.toMatchObject({ ok: false, reason: "not_found" });
  });
});

describe("connectors.setLandingSpace", () => {
  const set = (
    over: Partial<Parameters<typeof setConnectionLandingSpace>[0]> = {}
  ) =>
    setConnectionLandingSpace({
      userId: "u1",
      connectionId: "conn-1",
      kind: KEY,
      spaceId: SPACE_B,
      ...over,
    });
  const KEYED = { toolId: "tool-1", kind: KEY, connectionId: "conn-1" };

  it("stores the choice on this connection's record for the kind", async () => {
    await expect(set()).resolves.toEqual({
      ok: true,
      kind: KEY,
      spaceId: SPACE_B,
    });
    expect(h.setKindLandingSpace).toHaveBeenCalledWith(KEYED, SPACE_B);
    expect(canWrite).toHaveBeenCalledWith("u1", SPACE_B);
    expect(lookup).toHaveBeenCalledWith("track", SPACE_B, "u1");
  });

  it("null clears the choice, with no space check", async () => {
    await expect(set({ spaceId: null })).resolves.toEqual({
      ok: true,
      kind: KEY,
      spaceId: null,
    });
    expect(h.setKindLandingSpace).toHaveBeenCalledWith(KEYED, null);
    expect(canWrite).not.toHaveBeenCalled();
  });

  it("refuses a key the row does not declare", async () => {
    for (const kind of ["record.album", "track", "email.thread", "record."]) {
      await expect(set({ kind })).resolves.toMatchObject({
        ok: false,
        reason: "unknown_kind",
      });
    }
    expect(h.setKindLandingSpace).not.toHaveBeenCalled();
  });

  it("refuses a space the owner cannot write in", async () => {
    canWrite.mockResolvedValue(false);
    await expect(set()).resolves.toMatchObject({
      ok: false,
      reason: "space_not_writable",
    });
    expect(h.setKindLandingSpace).not.toHaveBeenCalled();
  });

  it("refuses a space that lacks the kind", async () => {
    lookup.mockResolvedValue(null);
    await expect(set()).resolves.toMatchObject({
      ok: false,
      reason: "kind_not_in_space",
    });
    expect(h.setKindLandingSpace).not.toHaveBeenCalled();
  });

  it("refuses another user's connection, and writes nothing", async () => {
    await expect(set({ userId: "u2" })).resolves.toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect(h.setKindLandingSpace).not.toHaveBeenCalled();
  });

  it("answers not found when the store has no such tool row", async () => {
    h.setKindLandingSpace.mockResolvedValue(false);
    await expect(set()).resolves.toMatchObject({
      ok: false,
      reason: "not_found",
    });
  });

  it("setIntakeRules sends no space, so the stored one stays (the store keeps it)", async () => {
    await setConnectionIntakeRules({
      userId: "u1",
      connectionId: "conn-1",
      kind: KEY,
      exclude: [],
    });
    expect(h.setKindIntake).toHaveBeenCalledTimes(1);
    expect(h.setKindIntake.mock.calls[0]![1]).toStrictEqual({ exclude: [] });
  });
});
