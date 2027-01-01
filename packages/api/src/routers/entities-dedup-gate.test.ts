/**
 * entities.create dedup gate — security regression (DB-gated integration).
 *
 * The resolve-then-merge dedup path (entities.create) short-circuits a create
 * onto an EXISTING entity when a STRONG identity signal (email/phone/url…)
 * matches. The resolver answers for the person asking, and the gate in the
 * create path then re-checks that they may write the matched record; on a
 * record that fails it, the create FALLS THROUGH to a normal create.
 *
 * This test reconstructs the exact two-query gate the production path is built
 * from — the REAL resolver (`resolveIdentity`) + the REAL visibility
 * predicate (`accessScopeWhere`, i.e. `entityVisibleWhere`) — and asserts:
 *   1. the resolver matches userA's private record for userA and not for userB;
 *   2. the gate's visibility recheck returns NOTHING for userB → production
 *      sets `visibleMatch` falsy → creates a NEW entity (`deduplicated` false);
 *   3. the same recheck DOES return the row for userA (owner) → a legitimate
 *      self-dedup still works, proving the gate isn't vacuously empty.
 *
 * Requires a running Postgres (DATABASE_URL from vitest config). Skips cleanly
 * (each assertion guards on `dbAvailable`) when the connection fails — CI has no
 * Postgres, so this suite skips there and runs green for a dev with a DB.
 */

import { randomUUID } from "crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  db,
  entities,
  entityIdentitySignals,
  users,
  workspaces,
  workspaceMembers,
  drizzleSql,
  and,
  eq,
  isNull,
  resolveIdentity,
  registerIdentitySignals,
} from "@synap/database";
import { userVisibleWhere } from "../utils/user-visible-where.js";
import { accessScopeWhere } from "../utils/project-scope.js";
// The entity read floor a match is judged by, registered as the server does.
import "../utils/object-room-floors.js";

// ── Seed identifiers ─────────────────────────────────────────────────────────

const USERS = {
  ALICE: "d0000000-0000-0000-0000-0000000000a1",
  BOB: "d0000000-0000-0000-0000-0000000000b2",
} as const;

const ALICE_PRIVATE_WS = "d0000000-0000-0000-0000-0000000000f1";
const ALICE_PERSON = "d0000000-0000-0000-0000-00000000e001";
const SHARED_EMAIL = "shared.subject@example.com";

// The exact visibility predicate the create gate uses (entities.ts
// `entityVisibleWhere` = accessScopeWhere over the entities table). Kept in
// lockstep with that private helper so this test moves with it.
function gateVisibleWhere(userId: string) {
  return accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
  });
}

/** Mirror of the gate's recheck query (entities.ts, the `visibleMatch` fetch). */
async function visibleMatchFor(userId: string, entityId: string) {
  return db.query.entities.findFirst({
    where: and(
      eq(entities.id, entityId),
      isNull(entities.deletedAt),
      gateVisibleWhere(userId)
    ),
    columns: { id: true, title: true },
  });
}

async function checkDb(): Promise<boolean> {
  try {
    await db
      .select({ one: drizzleSql`1` })
      .from(users)
      .limit(1);
    return true;
  } catch {
    return false;
  }
}

// Probe ONCE at module load so the gate is known when `describe.skipIf` is
// evaluated. The old `if (!dbAvailable) return` inside each `it` scored as ✓
// passed with no database — the dedup gate proved nothing while reporting green.
const dbAvailable = await checkDb();

// Anti-skip sanity — NEVER gated. When PG is down the suite below is reported
// SKIPPED, never PASSED.
describe("entities dedup gate — live-PG gate", () => {
  it("probed the database (skips below are honest, not vacuous)", () => {
    expect(typeof dbAvailable).toBe("boolean");
  });
});

describe.skipIf(!dbAvailable)(
  "entities.create dedup gate — never merges onto an invisible entity",
  () => {
    beforeAll(async () => {
      // Clean leftovers (FK-ordered).
      await db
        .delete(entityIdentitySignals)
        .where(eq(entityIdentitySignals.entityId, ALICE_PERSON));
      await db.delete(entities).where(eq(entities.id, ALICE_PERSON));
      await db
        .delete(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, ALICE_PRIVATE_WS));
      await db.delete(workspaces).where(eq(workspaces.id, ALICE_PRIVATE_WS));
      for (const id of Object.values(USERS)) {
        await db.delete(users).where(eq(users.id, id));
      }

      // Users.
      for (const [key, id] of Object.entries(USERS)) {
        await db
          .insert(users)
          .values({
            id,
            email: `${key.toLowerCase()}@test.synap`,
            userType: "human",
          })
          .onConflictDoNothing();
      }

      // Alice's PRIVATE workspace — Bob is not a member.
      await db.insert(workspaces).values({
        id: ALICE_PRIVATE_WS,
        name: "Alice Private WS",
        ownerId: USERS.ALICE,
      });
      await db.insert(workspaceMembers).values({
        id: randomUUID(),
        workspaceId: ALICE_PRIVATE_WS,
        userId: USERS.ALICE,
        role: "owner",
      });

      // Alice's person entity in that private workspace + its strong email signal
      // (mirrors what EntityRepository.create registers on a real create).
      await db.insert(entities).values({
        id: ALICE_PERSON,
        userId: USERS.ALICE,
        workspaceId: ALICE_PRIVATE_WS,
        type: "person",
        title: "Alice's Private Contact",
        properties: { email: SHARED_EMAIL },
      });
      await registerIdentitySignals(
        db,
        ALICE_PERSON,
        [{ type: "email", value: SHARED_EMAIL }],
        "test"
      );
    });

    afterAll(async () => {
      await db
        .delete(entityIdentitySignals)
        .where(eq(entityIdentitySignals.entityId, ALICE_PERSON));
      await db.delete(entities).where(eq(entities.id, ALICE_PERSON));
      await db
        .delete(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, ALICE_PRIVATE_WS));
      await db.delete(workspaces).where(eq(workspaces.id, ALICE_PRIVATE_WS));
      for (const id of Object.values(USERS)) {
        await db.delete(users).where(eq(users.id, id));
      }
    });

    // The index holds one row per value AND record, and a match is judged for
    // the person asking: a record they may not read is nobody's match. Bob gets
    // his own record, made from what Bob sent, with its own signal; nothing of
    // Alice's is read back to him or written.
    it("the address answers for Alice, who reads the record, and for nobody who does not", async () => {
      const ask = (userId: string) =>
        resolveIdentity(db, {
          userId,
          kindSlug: "person",
          name: "Some Bob Contact",
          signals: [{ type: "email", value: SHARED_EMAIL }],
          // Weak-path scope (the asker's floor).
          userScope: userVisibleWhere(entities.workspaceId, userId),
        });
      const alice = await ask(USERS.ALICE);
      expect(alice.match).toBe("strong");
      expect(alice.entity?.id).toBe(ALICE_PERSON);

      const bob = await ask(USERS.BOB);
      expect(bob.match).not.toBe("strong");
      expect(bob.entity?.id).not.toBe(ALICE_PERSON);
    });

    it("the visibility gate BLOCKS the merge for Bob → falls through to a new create, no leak", async () => {
      // Production: `visibleMatch` is undefined here → the create does NOT
      // deduplicate; it creates a fresh entity and returns no Alice content.
      const visibleMatch = await visibleMatchFor(USERS.BOB, ALICE_PERSON);
      expect(visibleMatch).toBeUndefined();
    });

    it("the same gate ALLOWS a legitimate self-dedup for the owner (Alice)", async () => {
      const visibleMatch = await visibleMatchFor(USERS.ALICE, ALICE_PERSON);
      expect(visibleMatch?.id).toBe(ALICE_PERSON);
      expect(visibleMatch?.title).toBe("Alice's Private Contact");
    });

    it("weak same-name resolve for Bob does NOT surface Alice's invisible person as a candidate", async () => {
      // Weak path is userScope-floored — Bob must not see Alice's private row
      // as a create-gate candidate (no leak via the Phase 1 weak reject path).
      const resolution = await resolveIdentity(db, {
        userId: USERS.BOB,
        kindSlug: "person",
        name: "Alice's Private Contact",
        signals: [],
        userScope: userVisibleWhere(entities.workspaceId, USERS.BOB),
      });
      expect(resolution.match).not.toBe("strong");
      expect(resolution.candidates.some((c) => c.id === ALICE_PERSON)).toBe(
        false
      );
    });

    it("weak same-name resolve for Alice DOES find her own person", async () => {
      const resolution = await resolveIdentity(db, {
        userId: USERS.ALICE,
        kindSlug: "person",
        name: "Alice's Private Contact",
        signals: [],
        userScope: userVisibleWhere(entities.workspaceId, USERS.ALICE),
      });
      // Alice can see her private workspace → weak match on same title+kind.
      // userVisibleWhere admits NULL-workspace rows owner-blind; private WS
      // membership is the real floor here (Alice is a member).
      expect(resolution.match).toBe("weak");
      expect(resolution.entity?.id).toBe(ALICE_PERSON);
    });
  }
);
