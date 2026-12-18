/**
 * Notices held until commit (request-write-context, concern NOTICES HELD UNTIL
 * COMMIT): a repository's event-bus append and a role attach's announcement
 * run on their OWN connection, so inside a caller's transaction they would
 * announce a row that may still roll back. Inside `holdNoticesUntilCommit`
 * they wait for `release`; a throw drops them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  holdNoticesUntilCommit,
  sendOrHoldNotice,
} from "./request-write-context.js";
import {
  notifyFacetAttached,
  registerFacetAttachedEmitter,
} from "./facet-attached-hook.js";
import { BaseRepository } from "../repositories/base-repository.js";
import type { EventRepository } from "../repositories/event-repository.js";
import type { EntityFacet } from "../schema/entity-facets.js";

class ProbeRepository extends BaseRepository<{ id: string }, unknown, unknown> {
  async create(): Promise<{ id: string }> {
    throw new Error("unused");
  }
  async update(): Promise<{ id: string }> {
    throw new Error("unused");
  }
  async delete(): Promise<void> {}
  announce(id: string) {
    return this.emitCompleted("create", { id }, "u1");
  }
}

function probe() {
  const append = vi.fn(async () => ({}));
  const repo = new ProbeRepository(
    {},
    { append } as unknown as EventRepository,
    {
      subjectType: "entity",
    }
  );
  return { repo, append };
}

const facet = { id: "f1", entityId: "e1" } as EntityFacet;

afterEach(() => registerFacetAttachedEmitter(null));

describe("notices held until commit", () => {
  it("outside a held scope a notice goes out at once", async () => {
    const { repo, append } = probe();
    await repo.announce("e1");
    expect(append).toHaveBeenCalledTimes(1);
  });

  it("a repository's event-bus append waits for release, then goes out", async () => {
    const { repo, append } = probe();
    const { release } = await holdNoticesUntilCommit(async () => {
      await repo.announce("e1");
      // Still inside the transaction: nothing announced yet.
      expect(append).not.toHaveBeenCalled();
    });
    expect(append).not.toHaveBeenCalled();
    await release();
    expect(append).toHaveBeenCalledTimes(1);
  });

  it("a transaction that throws announces nothing", async () => {
    const { repo, append } = probe();
    const emit = vi.fn();
    registerFacetAttachedEmitter(emit);
    await expect(
      holdNoticesUntilCommit(async () => {
        await repo.announce("e1");
        await notifyFacetAttached({
          facet,
          profileSlug: "client",
          userId: "u1",
        });
        throw new Error("rolled back");
      })
    ).rejects.toThrow("rolled back");
    expect(append).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it("a role attach's announcement waits for release; its failure is logged, never thrown", async () => {
    const emit = vi.fn(async () => {
      throw new Error("fan-out down");
    });
    registerFacetAttachedEmitter(emit);
    const { release } = await holdNoticesUntilCommit(async () => {
      await notifyFacetAttached({ facet, profileSlug: "client", userId: "u1" });
    });
    expect(emit).not.toHaveBeenCalled();
    await expect(release()).resolves.toBeUndefined();
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("release delivers in order, every one even after a failure, then throws the first", async () => {
    const sent: string[] = [];
    const { release } = await holdNoticesUntilCommit(async () => {
      await sendOrHoldNotice(async () => {
        sent.push("a");
        throw new Error("a failed");
      });
      await sendOrHoldNotice(async () => {
        sent.push("b");
      });
    });
    await expect(release()).rejects.toThrow("a failed");
    expect(sent).toEqual(["a", "b"]);
  });
});
