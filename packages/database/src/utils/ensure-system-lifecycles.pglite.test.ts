/**
 * The core kinds' lifecycles (PGlite): the pass gives `task.status` its option
 * categories and declares it, keeps a value the pod added, fills existing rows'
 * columns, and converges — a second pass rewrites nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { makeLifecyclePglite } from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import {
  ensureSystemLifecycles,
  systemLifecycleKeys,
} from "./ensure-system-lifecycles.js";
import { readStoredEnumOptions } from "./property-enum.js";
import { classifyLifecycleMove } from "./lifecycle-model.js";
import { ProfileResolutionService } from "../services/profile-resolution-service.js";
import * as schema from "../schema/index.js";

let h: Awaited<ReturnType<typeof makeLifecyclePglite>>;

let db: any;
let taskId: string;
let defId: string;
let rowId: string;

beforeAll(async () => {
  h = await makeLifecyclePglite();
  db = h.db;
  const [task] = await db
    .insert(schema.profiles)
    .values({ slug: "task", displayName: "Task", scope: "system" })
    .returning();
  taskId = task.id;
  // The seeder's GLOBAL `status` def (bare strings) + a value the pod added.
  const [def] = await db
    .insert(schema.propertyDefs)
    .values({
      slug: "status",
      valueType: "string",
      constraints: {
        enum: ["todo", "in-progress", "done", "cancelled", "blocked"],
      },
    })
    .returning();
  defId = def.id;
  await db
    .insert(schema.profileProperties)
    .values({ profileId: taskId, propertyDefId: def.id });
  const [row] = await db
    .insert(schema.entities)
    .values({
      userId: "u1",
      type: "task",
      profileId: taskId,
      properties: { status: "done" },
    })
    .returning();
  rowId = row.id;
}, 120_000);
afterAll(async () => h?.pg.close());

describe("ensureSystemLifecycles", () => {
  it("declares task.status with categories, keeps pod values, fills rows, converges", async () => {
    const first = await ensureSystemLifecycles(db);
    expect(first.declared).toContain("task");
    expect(first.optionsUpdated).toContain("task");

    const [def] = await db
      .select()
      .from(schema.propertyDefs)
      .where(eq(schema.propertyDefs.id, defId));
    expect(def.constraints.enum).toEqual([
      "todo",
      "in-progress",
      "done",
      "cancelled",
      "blocked",
    ]);
    expect(
      readStoredEnumOptions({ constraints: def.constraints })?.[3]
    ).toEqual({
      key: "cancelled",
      category: "lost",
    });

    const lc = await new ProfileResolutionService(db).getEffectiveLifecycle(
      taskId
    );
    expect(lc?.propertySlug).toBe("status");
    expect(lc?.unclassified).toEqual(["blocked"]);

    const [row] = await db
      .select()
      .from(schema.entities)
      .where(eq(schema.entities.id, rowId));
    expect([row.status, row.statusCategory]).toEqual(["done", "done"]);

    const second = await ensureSystemLifecycles(db);
    expect(second.optionsUpdated).toEqual([]);
    expect(second.declared).toEqual([]);
  });

  // Founder D1 (21 Dec 2026, plan aad5dabc S5): accepting or rejecting a
  // decision is the person's call. Since 24 Dec 2026 an ABSENT part is never
  // proof of an older version: a pod that holds the decision def with no record
  // of what Synap gave keeps it as it is; one whose record shows the approval
  // marks were never given takes them.
  it("approval marks: a def with no record keeps what it has; a record that never gave them takes them", async () => {
    const [decision] = await db
      .insert(schema.profiles)
      .values({ slug: "decision", displayName: "Decision", scope: "system" })
      .returning();
    const [def] = await db
      .insert(schema.propertyDefs)
      .values({
        slug: "decisionStatus",
        valueType: "string",
        constraints: {
          enum: ["proposed", "accepted", "superseded", "rejected"],
        },
      })
      .returning();
    await db
      .insert(schema.profileProperties)
      .values({ profileId: decision.id, propertyDefId: def.id });
    const move = async (to: string) => {
      const lc = await new ProfileResolutionService(db).getEffectiveLifecycle(
        decision.id
      );
      return classifyLifecycleMove(lc!, to)?.humanOnly;
    };

    // No record: not known, so the marks do not arrive (a person may have
    // cleared them), and a second pass changes nothing.
    await ensureSystemLifecycles(db);
    expect(await move("accepted")).toBe(false);
    expect(await move("rejected")).toBe(false);
    const again = await ensureSystemLifecycles(db);
    expect(again.optionsUpdated).not.toContain("decision");

    // A record that shows the marks were never given: they arrive.
    await db
      .update(schema.propertyDefs)
      .set({
        uiHints: { systemStatesGiven: { "proposed.category": "open" } },
      })
      .where(eq(schema.propertyDefs.id, def.id));
    await ensureSystemLifecycles(db);
    expect(await move("accepted")).toBe(true);
    expect(await move("rejected")).toBe(true);
    expect(await move("superseded")).toBe(false);
    expect(await move("proposed")).toBe(false);
  });
});
});

// Status-flow W5: the seeder's status selects read their option keys from
// SYSTEM_LIFECYCLES instead of repeating them. Behaviour-neutral: the keys are
// the seeder's former literals, in the same order.
describe("systemLifecycleKeys — the seeder's former status enums", () => {
  it("returns each core status select's keys, in order", () => {
    expect(systemLifecycleKeys("status")).toEqual([
      "todo",
      "in-progress",
      "done",
      "cancelled",
    ]);
    expect(systemLifecycleKeys("decisionStatus")).toEqual([
      "proposed",
      "accepted",
      "superseded",
      "rejected",
    ]);
    expect(systemLifecycleKeys("questionStatus")).toEqual([
      "open",
      "exploring",
      "answered",
      "abandoned",
    ]);
    expect(systemLifecycleKeys("researchStatus")).toEqual([
      "ongoing",
      "concluded",
      "abandoned",
    ]);
    expect(systemLifecycleKeys("issueStatus")).toEqual([
      "open",
      "investigating",
      "fixed",
      "wont_fix",
    ]);
  });
  // Rules out a silent empty enum (an open select) for a slug no lifecycle has.
  it("refuses a property no core lifecycle declares", () => {
    expect(() => systemLifecycleKeys("priority")).toThrow(/priority/);
  });
});
