/**
 * An approved request whose write never happened says so: the request goes to
 * the shared recorder once, with a sentence for the person, and nothing is
 * announced as completed. A write that is there already is done, not failed.
 *
 * Faked: the reads and writes of the database, the event append, side effects,
 * the recorder (api's own test drives it on a real Postgres).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  proposal: { id: "p-1", status: "approved", workspaceId: null } as Record<
    string,
    unknown
  >,
  existing: undefined as { id: string } | undefined,
  insert: vi.fn(async () => undefined),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const insert = () => ({
    values: () => ({
      onConflictDoNothing: () => ({
        returning: async () => {
          await h.insert();
          return [{ id: "row" }];
        },
      }),
    }),
  });
  const found = { findFirst: async () => h.existing };
  return {
    ...actual,
    getDb: async () => ({ insert }),
    db: {
      ...(actual.db as object),
      insert,
      transaction: (write: (tx: unknown) => unknown) => write({ insert }),
      query: {
        proposals: { findFirst: async () => h.proposal },
        entities: found,
        profiles: found,
        views: found,
        cellInstances: found,
      },
    },
  };
});
// The outbox itself: materialize-owed.pglite.test.ts.
vi.mock("@synap/events", () => ({
  emitSideEffects: vi.fn(async () => {}),
  oweEvent: vi.fn(async () => ({ id: "fact", at: new Date(), type: "t" })),
  dispatchOwed: vi.fn(async () => 0),
}));

import {
  EventRepository,
  ProfileKindTwinError,
  ProfileRepository,
} from "@synap/database";
import { emitSideEffects, oweEvent } from "@synap/events";
import { handleMaterialize } from "../materializer.js";
import {
  registerAppliedApprovalFailureRecorder,
  type AppliedApprovalFailureInput,
} from "../../utils/applied-approval-failure.js";

const recorded = vi.fn(async (_input: AppliedApprovalFailureInput) => true);
registerAppliedApprovalFailureRecorder(recorded);
/** A command's log row: an outside act, with no write to owe it with. */
const logged = vi
  .spyOn(EventRepository.prototype, "append")
  .mockResolvedValue({} as never);
/** The facts owed with a write. */
const completed = vi.mocked(oweEvent);
const createKind = vi.spyOn(ProfileRepository.prototype, "create");

const ENDS = { fromType: "entity", fromId: "a", toType: "entity", toId: "b" };
const LINK = { ...ENDS, linkType: "used" };

const run = (
  door: string,
  data: Record<string, unknown>,
  tries: { retryCount?: number; retryLimit?: number } = {}
) => {
  const [subjectType, action] = door.split("/");
  return handleMaterialize({
    id: "job-1",
    name: "materialize",
    ...tries,
    data: {
      eventId: "33333333-3333-4333-8333-333333333333",
      eventType: `${subjectType}.${action}.validated`,
      subjectType,
      action,
      subjectId: "11111111-1111-4111-8111-111111111111",
      userId: "person",
      data: { sourceProposalId: "p-1", ...data },
    },
  } as never);
};

beforeEach(() => {
  recorded.mockClear();
  completed.mockClear();
  logged.mockClear();
  vi.mocked(emitSideEffects).mockClear();
  h.insert.mockReset();
  h.insert.mockResolvedValue(undefined);
  h.proposal = { id: "p-1", status: "approved", workspaceId: null };
  h.existing = undefined;
  createKind.mockReset();
  process.env.SYNAP_LOCAL_TERMINAL = "1";
});

describe("a write that will never happen", () => {
  it.each<[string, Record<string, unknown>, string]>([
    ["link/create", ENDS, "validation"],
    ["link/update", LINK, "unknown"],
    ["relation/create", { sourceEntityId: "a", type: "knows" }, "validation"],
    [
      "relation/create",
      { sourceEntityId: "a", targetEntityId: "b", type: "blocks" },
      "validation",
    ],
    ["projectMember/create", { projectId: "a" }, "validation"],
    ["relation_def/create", { slug: "knows" }, "validation"],
    ["cell/update", {}, "unknown"],
    ["command/execute", {}, "validation"],
  ])("%s is told on its request once: %o", async (door, data, errorClass) => {
    await expect(
      run(door, data, { retryCount: 0, retryLimit: 3 })
    ).resolves.toBeUndefined();
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(recorded.mock.calls[0]![0]).toMatchObject({
      proposalId: "p-1",
      errorClass,
      sentence: expect.stringMatching(/^This was approved, but nothing was/),
    });
    expect(completed).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("a kind whose name is taken", async () => {
    createKind.mockRejectedValue(
      new ProfileKindTwinError("podcast", { id: "k-1", scope: "system" })
    );
    await run("profile/create", { slug: "podcast", displayName: "Podcast" });
    expect(recorded.mock.calls.map(([i]) => i.errorClass)).toEqual([
      "conflict",
    ]);
    expect(completed).not.toHaveBeenCalled();
  });

  it("a command while running commands is off", async () => {
    process.env.SYNAP_LOCAL_TERMINAL = "0";
    await run("command/execute", { command: "true" });
    expect(recorded.mock.calls[0]![0].sentence).toMatch(/was not run/);
    expect(logged).not.toHaveBeenCalled();
  });
});

describe("a write that fails", () => {
  it("is tried again in silence, then told on the last try", async () => {
    h.insert.mockRejectedValue(new Error("connection reset"));
    for (const retryCount of [0, 1, 2])
      await expect(
        run("link/create", LINK, { retryCount, retryLimit: 3 })
      ).rejects.toThrow("connection reset");
    expect(recorded).not.toHaveBeenCalled();
    await expect(
      run("link/create", LINK, { retryCount: 3, retryLimit: 3 })
    ).rejects.toThrow("connection reset");
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(recorded.mock.calls[0]![0].sentence).toMatch(/after several tries/);
    expect(completed).not.toHaveBeenCalled();
  });
});

describe("a write that is done", () => {
  it("says completed, and nothing failed", async () => {
    await run("link/create", LINK);
    expect(h.insert).toHaveBeenCalledTimes(1);
    expect(completed).toHaveBeenCalledTimes(1);
    expect(recorded).not.toHaveBeenCalled();
  });

  it("is done too when it is there already", async () => {
    h.existing = { id: "there" };
    for (const door of ["cell/create", "view/create", "profile/create"])
      await run(door, {});
    expect(recorded).not.toHaveBeenCalled();
  });

  it("a command that ran and ended in an error did run", async () => {
    await run("command/execute", { command: "exit 3" });
    expect(recorded).not.toHaveBeenCalled();
    // Said once: one log row, one fan-out.
    expect(logged).toHaveBeenCalledTimes(1);
    expect(emitSideEffects).toHaveBeenCalledTimes(1);
  });

  it("a yes that is only noted has nothing to write", async () => {
    await run("context/link", {});
    expect(recorded).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
  });
});

describe("a request approved twice", () => {
  const EVENT = "33333333-3333-4333-8333-333333333333"; // this job's
  const approvedBy = (validatedEventId?: string) => {
    h.proposal = {
      id: "p-1",
      status: "approved",
      workspaceId: null,
      data: validatedEventId ? { validatedEventId } : {},
    };
  };

  it("is made by the job of the yes that counts, once", async () => {
    approvedBy("44444444-4444-4444-8444-444444444444");
    await expect(
      run("link/create", LINK, { retryCount: 1, retryLimit: 3 })
    ).resolves.toBeUndefined();
    expect(h.insert).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
    expect(recorded).not.toHaveBeenCalled();

    approvedBy(EVENT);
    await run("link/create", LINK);
    expect(h.insert).toHaveBeenCalledTimes(1);
  });

  it("a request that names no event is made as before", async () => {
    approvedBy();
    await run("link/create", LINK);
    expect(h.insert).toHaveBeenCalledTimes(1);
  });
});

describe("a worker that comes before the yes is noted", () => {
  it("looks again, and writes only once it reads approved", async () => {
    for (const status of ["pending", "approval_failed"]) {
      h.proposal = { id: "p-1", status, workspaceId: null };
      await expect(
        run("link/create", LINK, { retryCount: 0, retryLimit: 3 })
      ).rejects.toThrow(/not approved yet/);
    }
    await run("link/create", LINK, { retryCount: 3, retryLimit: 3 });
    h.proposal = { id: "p-1", status: "rejected", workspaceId: null };
    await run("link/create", LINK, { retryCount: 0, retryLimit: 3 });
    expect(h.insert).not.toHaveBeenCalled();
    expect(recorded).not.toHaveBeenCalled();
  });
});
