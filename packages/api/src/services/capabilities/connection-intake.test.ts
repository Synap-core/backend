/**
 * The intake-rule doors of ONE connection: `readConnectionIntake`,
 * `setConnectionIntakeRules`, `dryRunConnectionIntake` (behind
 * `connectors.intakeRules` / `setIntakeRules` / `intakeDryRun`).
 *
 * Pinned:
 *  - only the connection's owner reads or changes its rules (checked in code:
 *    the db stub returns the row asked for, owned by whoever the fixture says);
 *  - rules are validated before they are stored, and stored through the ONE
 *    store door (`setKindIntake`, whose SQL has its own pglite suite), and
 *    read from the connection's own record (`readConnectionSync`), never the
 *    shared tool row;
 *  - a kind the connection does not map takes no rule;
 *  - the dry run reads one page as the owner through the connection and
 *    writes NOTHING (no store call; the db stub has no write method at all).
 *
 * SEAM: the REAL Google kind handlers, reader and writers; faked: the registry
 * row read, the row → sync tool join, the store, the capability door.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  row: null as null | {
    id: string;
    userId: string;
    capabilityId: string | null;
    deletedAt: Date | null;
  },
  metadata: {} as Record<string, unknown>,
  /** The connection's own records per kind (`connection_sync_state`). */
  records: new Map<string, { state: object; intake?: unknown }>(),
  setKindIntake: vi.fn(),
  executeCapability: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    // Reads only: any write through `db` would throw here.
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
    provider: "google",
    tool: {
      id: "tool-1",
      createdBy: "u1",
      workspaceId: "ws-1",
      metadata: h.metadata,
    },
  })),
}));

vi.mock("../event-sync/sync-state-store.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setKindIntake: h.setKindIntake,
  readConnectionSync: vi.fn(async () => h.records),
}));

vi.mock("./execute-capability.js", () => ({
  executeCapability: h.executeCapability,
}));

import {
  dryRunConnectionIntake,
  readConnectionIntake,
  setConnectionIntakeRules,
} from "./connection-intake.js";

const PROMOTIONS = {
  key: "promotions",
  label: "Promotions",
  when: [
    { any: "messages", path: "labelIds", contains: "CATEGORY_PROMOTIONS" },
  ],
};

const SENT = {
  id: "out",
  internalDate: "1784000500000",
  labelIds: ["SENT"],
  headers: [
    { name: "From", value: "me@perso.me" },
    { name: "To", value: "ana@acme-corp.io" },
  ],
};
const THREADS = {
  count: 2,
  nextPageToken: "next",
  threads: [
    {
      id: "t-promo",
      messages: [
        {
          id: "in",
          labelIds: ["CATEGORY_PROMOTIONS"],
          headers: [{ name: "From", value: "deals@shop.example" }],
        },
        SENT,
      ],
    },
    {
      id: "t-plain",
      messages: [
        {
          id: "in2",
          labelIds: ["INBOX"],
          headers: [{ name: "From", value: "ana@acme-corp.io" }],
        },
        SENT,
      ],
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  h.row = {
    id: "conn-1",
    userId: "u1",
    capabilityId: "cap-1",
    deletedAt: null,
  };
  h.metadata = {
    sync: {
      enabled: true,
      kinds: {
        "email.thread": {
          enabled: true,
          suggestedRules: {
            promotions: { label: PROMOTIONS.label, when: PROMOTIONS.when },
          },
        },
      },
    },
  };
  // The person's rules live on the connection's own record, never the tool row.
  h.records = new Map([
    ["email.thread", { state: {}, intake: { exclude: [PROMOTIONS] } }],
  ]);
  h.setKindIntake.mockResolvedValue(true);
  h.executeCapability.mockResolvedValue({
    kind: "run",
    skillId: "s",
    result: THREADS,
    ackState: "applied",
  });
});

describe("ownership", () => {
  it.each([
    ["another user's row", { userId: "u2" }],
    ["a deleted row", { deletedAt: new Date() }],
    ["a row with no capability", { capabilityId: null }],
  ])(
    "%s is not_found for every door, and nothing is read or written",
    async (_n, patch) => {
      h.row = { ...h.row!, ...patch };
      const who = { userId: "u1", connectionId: "conn-1" };
      await expect(readConnectionIntake(who)).resolves.toMatchObject({
        ok: false,
        reason: "not_found",
      });
      await expect(
        setConnectionIntakeRules({ ...who, kind: "email.thread", exclude: [] })
      ).resolves.toMatchObject({ ok: false, reason: "not_found" });
      await expect(
        dryRunConnectionIntake({ ...who, kind: "email.thread" })
      ).resolves.toMatchObject({ ok: false, reason: "not_found" });
      expect(h.setKindIntake).not.toHaveBeenCalled();
      expect(h.executeCapability).not.toHaveBeenCalled();
    }
  );
});

describe("readConnectionIntake", () => {
  it("lists every mapped kind with this connection's rules and the author's suggestions", async () => {
    const read = await readConnectionIntake({
      userId: "u1",
      connectionId: "conn-1",
    });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.provider).toBe("google");
    expect(read.kinds.map((k) => k.kind).sort()).toEqual([
      "contact",
      "email.thread",
      "event",
    ]);
    const mail = read.kinds.find((k) => k.kind === "email.thread")!;
    expect(mail.exclude).toEqual([PROMOTIONS]);
    expect(mail.suggested).toEqual([PROMOTIONS]);
    const event = read.kinds.find((k) => k.kind === "event")!;
    expect(event).toEqual({ kind: "event", exclude: [], suggested: [] });
  });
});

describe("setConnectionIntakeRules", () => {
  it("stores valid rules through the store door, keyed by tool, kind and connection", async () => {
    const out = await setConnectionIntakeRules({
      userId: "u1",
      connectionId: "conn-1",
      kind: "email.thread",
      exclude: [PROMOTIONS],
    });
    expect(out).toEqual({
      ok: true,
      kind: "email.thread",
      exclude: [PROMOTIONS],
    });
    expect(h.setKindIntake).toHaveBeenCalledWith(
      { toolId: "tool-1", kind: "email.thread", connectionId: "conn-1" },
      { exclude: [PROMOTIONS] }
    );
  });

  it("refuses invalid rules and stores nothing", async () => {
    const out = await setConnectionIntakeRules({
      userId: "u1",
      connectionId: "conn-1",
      kind: "email.thread",
      exclude: [{ key: "x", label: "X", when: [] }],
    });
    expect(out).toMatchObject({ ok: false, reason: "invalid" });
    expect(h.setKindIntake).not.toHaveBeenCalled();
  });

  it("refuses a kind this connection does not map", async () => {
    const out = await setConnectionIntakeRules({
      userId: "u1",
      connectionId: "conn-1",
      kind: "page",
      exclude: [],
    });
    expect(out).toMatchObject({ ok: false, reason: "unknown_kind" });
    expect(h.setKindIntake).not.toHaveBeenCalled();
  });
});

describe("dryRunConnectionIntake", () => {
  it("reads one page as the owner through the connection, applies the stored rules, writes nothing", async () => {
    const out = await dryRunConnectionIntake({
      userId: "u1",
      connectionId: "conn-1",
      kind: "email.thread",
      limit: 500,
    });
    expect(h.executeCapability).toHaveBeenCalledTimes(1);
    expect(h.executeCapability.mock.calls[0]![0]).toMatchObject({
      verbId: "gmail_list_threads",
      userId: "u1",
      connectionSelector: { connectionId: "conn-1" },
      toolId: "tool-1",
      parameters: { maxResults: 50 },
    });
    expect(out).toEqual({
      ok: true,
      kind: "email.thread",
      read: 2,
      comeIn: 1,
      skippedByMapping: 0,
      skippedByRule: { promotions: 1 },
      items: [
        { externalId: "t-promo", outcome: "rule", ruleKey: "promotions" },
        { externalId: "t-plain", outcome: "in" },
      ],
    });
    expect(h.setKindIntake).not.toHaveBeenCalled();
  });

  it("tries the rules being edited instead of the stored ones", async () => {
    const out = await dryRunConnectionIntake({
      userId: "u1",
      connectionId: "conn-1",
      kind: "email.thread",
      exclude: [],
    });
    expect(out).toMatchObject({ ok: true, comeIn: 2, skippedByRule: {} });
  });

  it("refuses invalid candidate rules before any read", async () => {
    const out = await dryRunConnectionIntake({
      userId: "u1",
      connectionId: "conn-1",
      kind: "email.thread",
      exclude: [{ key: "bad" }],
    });
    expect(out).toMatchObject({ ok: false, reason: "invalid" });
    expect(h.executeCapability).not.toHaveBeenCalled();
  });

  it("a failed provider read throws: a failure, never an empty trial", async () => {
    h.executeCapability.mockResolvedValue({
      kind: "error",
      message: "Gmail answered 401",
    });
    await expect(
      dryRunConnectionIntake({
        userId: "u1",
        connectionId: "conn-1",
        kind: "email.thread",
      })
    ).rejects.toThrow(/401/);
  });
});
