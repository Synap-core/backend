/**
 * An approved `view.delete.validated` whose view is already gone is DONE, not
 * a failure. The view may have been deleted through its own door since the
 * approval (a project's board, deleted by its project's admin whoever owns
 * the row), or this is a retry after the delete committed: the repository's
 * owner-scoped delete would throw ViewNotFoundError, and the worker's
 * rethrow would retry it into the dead-letter queue.
 *
 * Rows: a gone view resolves and deletes nothing; a present view is still
 * deleted by the repository, owner-scoped as before.
 *
 * Faked: the proposal and view reads (the worker's authority read and the
 * row check), the repository delete, the event append, side effects.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  proposalRow: undefined as Record<string, unknown> | undefined,
  viewRow: undefined as Record<string, unknown> | undefined,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    getDb: async () => ({}),
    db: {
      ...(actual.db as object),
      transaction: (write: (tx: unknown) => unknown) => write({}),
      query: {
        proposals: { findFirst: vi.fn(async () => h.proposalRow) },
        views: { findFirst: vi.fn(async () => h.viewRow) },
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
  ViewNotFoundError,
  ViewRepository,
} from "@synap/database";
import { handleMaterialize } from "../materializer.js";

vi.spyOn(EventRepository.prototype, "append").mockResolvedValue({} as never);
// As the repository answers a row that is not there (or not the caller's).
const remove = vi
  .spyOn(ViewRepository.prototype, "delete")
  .mockRejectedValue(new ViewNotFoundError("View not found"));

const VIEW_ID = "11111111-1111-4111-8111-111111111111";

const job = () =>
  ({
    id: "job-view-delete",
    name: "materialize",
    data: {
      eventId: "33333333-3333-4333-8333-333333333333",
      eventType: "view.delete.validated",
      subjectType: "view",
      action: "delete",
      subjectId: VIEW_ID,
      userId: "approver-human",
      data: { id: VIEW_ID, sourceProposalId: "p1" },
    },
  }) as never;

beforeEach(() => {
  remove.mockClear();
  h.proposalRow = { id: "p1", status: "approved", workspaceId: null };
  h.viewRow = undefined;
});

describe("handleMaterialize: view.delete.validated", () => {
  it("a view already gone is done: no throw, no delete", async () => {
    await expect(handleMaterialize(job())).resolves.toBeUndefined();
    expect(remove).not.toHaveBeenCalled();
  });

  it("a view still there is deleted by the repository, owner-scoped", async () => {
    h.viewRow = { id: VIEW_ID };
    remove.mockResolvedValueOnce(undefined);
    await expect(handleMaterialize(job())).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledWith(
      VIEW_ID,
      "approver-human",
      "approver-human",
      expect.objectContaining({ id: expect.any(String) })
    );
  });
});
