/**
 * Notices held until commit (request-write-context, concern NOTICES HELD UNTIL
 * COMMIT): a repository's event-bus append and the delivery of what a role
 * attach owed run on their OWN connection, so inside a caller's transaction
 * they would act on a row that may still roll back. Inside `holdNoticesUntilCommit`
 * they wait for `release`; a throw drops them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  holdNoticesUntilCommit,
  sendOrHoldNotice,
} from "./request-write-context.js";
import {
  insertOwingAttach,
  registerFacetFactDoor,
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

const attached = async () => ({ facet, profileSlug: "client", userId: "u1" });
/** A database whose transaction commits when its callback resolves. */
const handle = {
  transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}),
};

afterEach(() => registerFacetFactDoor(null));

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
    const dispatch = vi.fn(async () => undefined);
    registerFacetFactDoor({ owe: async () => "owed", dispatch });
    await expect(
      holdNoticesUntilCommit(async () => {
        await repo.announce("e1");
        await insertOwingAttach(handle, attached);
        throw new Error("rolled back");
      })
    ).rejects.toThrow("rolled back");
    expect(append).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("what a role attach owed is delivered at release, not before", async () => {
    const dispatch = vi.fn(async () => undefined);
    registerFacetFactDoor({ owe: async () => "owed", dispatch });
    const { release } = await holdNoticesUntilCommit(async () => {
      await insertOwingAttach(handle, attached);
      expect(dispatch).not.toHaveBeenCalled();
    });
    await release();
    expect(dispatch).toHaveBeenCalledExactlyOnceWith("owed");
  });

  it("outside a held scope it is delivered once the insert committed", async () => {
    const steps: string[] = [];
    registerFacetFactDoor({
      owe: async () => steps.push("owe"),
      dispatch: async () => steps.push("dispatch"),
    });
    await insertOwingAttach(
      {
        transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
          const done = await fn({});
          steps.push("commit");
          return done;
        },
      },
      attached
    );
    expect(steps).toEqual(["owe", "commit", "dispatch"]);
  });

  it("a failed owe fails the attach", async () => {
    registerFacetFactDoor({
      owe: async () => {
        throw new Error("no outbox");
      },
      dispatch: async () => undefined,
    });
    await expect(insertOwingAttach(handle, attached)).rejects.toThrow(
      "no outbox"
    );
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
