/**
 * The Postgres identity lock, on the real database: two sections on one value
 * run one after the other, two on different values side by side; a write on the
 * caller's transaction keeps its value until that transaction ends; and no wait
 * is without end.
 */
import { randomUUID } from "node:crypto";
import { sql as query } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { generateTestUserId } from "../__tests__/test-utils.js";
import { db, sql } from "../client-pg.js";
import { EventRepository } from "../repositories/event-repository.js";
import { registerObjectRoomFloor } from "./channel-visibility.js";
import {
  IdentityLockBusyError,
  registerIdentityLock,
} from "./identity-lock.js";
import { materializeEntity } from "./materialize-entity.js";
import {
  postgresIdentityLock,
  postgresIdentityLockWaiting,
} from "./postgres-identity-lock.js";

// A match is judged against the entity read floor. This package has none of
// its own: every record is readable here, the write rule stays the real one.
registerObjectRoomFloor("entity", () => query`true`);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function overlap(a: string, b: string): Promise<boolean> {
  let inside = 0;
  let together = false;
  const section = async () => {
    inside++;
    together ||= inside > 1;
    await pause(150);
    inside--;
  };
  await Promise.all([
    postgresIdentityLock([a], section, {}),
    postgresIdentityLock([b], section, {}),
  ]);
  return together;
}

/** Sections that stay open until released, one per key. */
async function hold(keys: string[]) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let inside = 0;
  const sections = keys.map((key) =>
    postgresIdentityLock(
      [key],
      async () => {
        inside++;
        await gate;
      },
      {}
    )
  );
  while (inside < keys.length) await pause(10);
  return async () => {
    release();
    await Promise.all(sections);
  };
}

const short = postgresIdentityLockWaiting(200);
const made = async () => "made";

describe("postgresIdentityLock", () => {
  it("serialises one value", async () => {
    expect(await overlap("lock-test one", "lock-test one")).toBe(false);
  });

  it("lets two values run together", async () => {
    expect(await overlap("lock-test two", "lock-test three")).toBe(true);
  });

  it("a value that stays taken: a job fails, a person's write goes on", async () => {
    const release = await hold(["lock-test four"]);
    try {
      await expect(
        short(["lock-test four"], made, { whenBusy: "fail" })
      ).rejects.toThrow(IdentityLockBusyError);
      expect(await short(["lock-test four"], made, {})).toBe("made");
    } finally {
      await release();
    }
  });

  it("the caller's transaction stays usable when its value stays taken", async () => {
    const release = await hold(["lock-test five"]);
    try {
      const out = await db.transaction(async (tx) => {
        const value = await short(["lock-test five"], made, { db: tx });
        await tx.execute(query`SELECT 1`);
        return value;
      });
      expect(out).toBe("made");
    } finally {
      await release();
    }
  });

  it("no place frees: the wait ends the same way", async () => {
    const release = await hold(
      Array.from({ length: 8 }, (_, i) => `lock-test place ${i}`)
    );
    try {
      await expect(
        short(["lock-test nine"], made, { whenBusy: "fail" })
      ).rejects.toThrow(IdentityLockBusyError);
      expect(await short(["lock-test nine"], made, {})).toBe("made");
    } finally {
      await release();
    }
    expect(await short(["lock-test nine"], made, { whenBusy: "fail" })).toBe(
      "made"
    );
  });
});

describe("the lock's transaction does not end cleanly", () => {
  afterEach(() => vi.restoreAllMocks());

  /** The transaction fails `after` ms in, or once it has run when unset. */
  function dropping(after?: number) {
    const real = db.transaction.bind(db);
    vi.spyOn(db, "transaction").mockImplementationOnce(async (run) => {
      const ended = real(run);
      await (after === undefined ? ended : pause(after));
      throw new Error("connection dropped");
    });
  }

  it.each([
    ["after the section", undefined],
    ["while the section runs", 50],
  ])("%s: the section's result stands", async (_when, after) => {
    dropping(after);
    const slow = async () => {
      await pause(150);
      return "made";
    };
    expect(await postgresIdentityLock(["lock-test drop"], slow, {})).toBe(
      "made"
    );
  });

  it("the section's own failure passes on", async () => {
    const failure = new Error("refused");
    await expect(
      postgresIdentityLock(
        ["lock-test drop two"],
        () => Promise.reject(failure),
        {}
      )
    ).rejects.toBe(failure);
  });
});

describe("two transactions create one contact", () => {
  const owner = generateTestUserId("lock");
  const slug = `lock-kind-${randomUUID().slice(0, 8)}`;
  const email = `${randomUUID()}@example.test`;

  beforeAll(async () => {
    await sql`INSERT INTO users (id, email, user_type) VALUES (${owner}, ${`${owner}@example.test`}, 'human')`;
    await sql`INSERT INTO profiles (id, slug, display_name, profile_kind, is_active, scope, entity_scope)
      VALUES (${randomUUID()}, ${slug}, 'Lock kind', 'kind', true, 'system', 'pod')`;
  });
  afterEach(() => registerIdentityLock(undefined));
  afterAll(async () => {
    await sql`DELETE FROM entities WHERE user_id = ${owner}`;
    await sql`DELETE FROM events WHERE user_id = ${owner}`;
    await sql`DELETE FROM profiles WHERE slug = ${slug}`;
    await sql`DELETE FROM users WHERE id = ${owner}`;
  });

  it("the first commits late: one record", async () => {
    registerIdentityLock(postgresIdentityLock);
    let written!: () => void;
    const firstWritten = new Promise<void>((resolve) => (written = resolve));
    const create = (beforeCommit: () => Promise<void>) =>
      db.transaction(async (tx) => {
        const { entity } = await materializeEntity(
          {
            profileSlug: slug,
            title: "Nora",
            properties: { email },
            userId: owner,
            skipValidation: true,
          },
          {
            db: tx as unknown as typeof db,
            eventRepo: new EventRepository(sql),
            provenance: { createdByKind: "system" },
            dedup: "identity-signal",
          }
        );
        await beforeCommit();
        return entity.id;
      });

    const first = create(async () => {
      written();
      await pause(600);
    });
    await firstWritten;
    const second = create(async () => {});

    expect(await second).toBe(await first);
  });
});
