/**
 * A start that fails before it links a new built-in kind's fields resumes with
 * every field still NEW: the kind is created with an empty record of the fields
 * given, in the same write, so the next start does not take the missing fields
 * for ones it already judged. Real `ensureSystemProfiles()` on PGlite; the first
 * start is made to fail at its first link.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeLifecyclePglite } from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import * as schema from "../schema/index.js";
import { ProfileScope } from "../schema/profiles.js";
import { ProfilePropertyRepository } from "../repositories/profile-property-repository.js";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../client-pg.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getDb: async () => h.db };
});

import { ensureSystemProfiles } from "./ensure-system-profiles.js";
import { SYSTEM_LIFECYCLES } from "./ensure-system-lifecycles.js";
import { readStoredEnumOptions } from "./property-enum.js";
import { statePartValue, statePartsOf } from "./merge-template-states.js";

let pglite: Awaited<ReturnType<typeof makeLifecyclePglite>>;
let db: any;

beforeAll(async () => {
  pglite = await makeLifecyclePglite();
  db = pglite.db;
  h.db = db;
}, 120_000);
afterAll(async () => pglite?.pg.close());

const decision = async () =>
  (
    await db
      .select()
      .from(schema.profiles)
      .where(
        and(
          eq(schema.profiles.slug, "decision"),
          eq(schema.profiles.scope, ProfileScope.SYSTEM)
        )
      )
  )[0];
const linkCount = async (profileId: string) =>
  (
    await db
      .select()
      .from(schema.profileProperties)
      .where(eq(schema.profileProperties.profileId, profileId))
  ).length;

describe("a first start that fails midway is resumable", () => {
  it("the new kind exists with an empty record and no links; the next start links everything", async () => {
    const spy = vi
      .spyOn(ProfilePropertyRepository.prototype, "link")
      .mockRejectedValue(new Error("boom"));
    const failed = await ensureSystemProfiles();
    spy.mockRestore();
    expect(failed.status).toBe("error");

    const d = await decision();
    expect(d.uiHints.systemFieldsGiven).toEqual([]);
    expect(await linkCount(d.id)).toBe(0);
    // The status field was created WITH its empty record of states given, so
    // the next start knows it was made by this software, not an older pod's.
    const statusDef = async () =>
      (
        await db
          .select()
          .from(schema.propertyDefs)
          .where(eq(schema.propertyDefs.slug, "decisionStatus"))
      )[0];
    expect((await statusDef()).uiHints.systemStatesGiven).toEqual({});

    const resumed = await ensureSystemProfiles();
    expect(resumed.error, resumed.error).toBeUndefined();
    const after = await decision();
    expect(await linkCount(after.id)).toBeGreaterThan(10);
    expect(after.uiHints.systemFieldsGiven).toContain("alternatives");
    // The start that stopped before the lifecycle step left plain states; the
    // resumed one gives every part (the approval marks included).
    const live = readStoredEnumOptions({
      constraints: (await statusDef()).constraints,
    });
    const decl = SYSTEM_LIFECYCLES.find(
      (x) => x.propertySlug === "decisionStatus"
    )!;
    for (const t of decl.options)
      for (const part of statePartsOf(t as never))
        expect(
          statePartValue(
            (live!.find((o) => o.key === t.key) as Record<string, unknown>)[
              part
            ]
          ),
          `decision.${t.key}.${part}`
        ).toBe(statePartValue((t as Record<string, unknown>)[part]));
  }, 120_000);

  it("a kind interrupted before its look, parent and renderers were given still gets them at the next start", async () => {
    // The state an interrupted first start leaves: the record of fields given
    // is still empty, and nothing after the kind's creation was written.
    const kinds = (await db.select().from(schema.profiles)).filter(
      (p: { scope: string; defaultRenderers: object | null }) =>
        p.scope === ProfileScope.SYSTEM &&
        Object.keys(p.defaultRenderers ?? {}).length > 0
    );
    expect(kinds.length).toBeGreaterThan(0);
    for (const k of kinds) {
      const { presentation: _p, ...hints } = (k.uiHints ?? {}) as Record<
        string,
        unknown
      >;
      await db
        .update(schema.profiles)
        .set({
          uiHints: { ...hints, systemFieldsGiven: [] },
          defaultRenderers: {},
        })
        .where(eq(schema.profiles.id, k.id));
    }
    const r = await ensureSystemProfiles();
    expect(r.error, r.error).toBeUndefined();
    for (const k of kinds) {
      const [after] = await db
        .select()
        .from(schema.profiles)
        .where(eq(schema.profiles.id, k.id));
      expect(
        Object.keys(after.defaultRenderers ?? {}).sort(),
        `${k.slug} renderers come at the resumed start`
      ).toEqual(Object.keys(k.defaultRenderers).sort());
    }
  }, 120_000);
});
