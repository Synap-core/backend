/**
 * Built-in fields newer than v1.2.13 on a pod that kept no record of what it
 * was given (every pod before this): which ones a start brings in. Real
 * `ensureSystemProfiles()` on PGlite, on the `decision` kind (three such
 * fields: `answerMessageId`, `answerQuote` with a migration proof, and
 * `realisedBy` with none).
 *
 * The pod is "old" when the kind's record is gone, the three fields are not
 * linked, and `pod_settings` holds what the migration runner stored
 * (`proofBefore`) or what a good start stored (`ordinal`).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  ddlFor,
  makeLifecyclePglite,
} from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import * as schema from "../schema/index.js";
import { ProfileScope } from "../schema/profiles.js";
import { ProfilePropertyRepository } from "../repositories/profile-property-repository.js";
import { BUILTIN_SHAPE } from "./builtin-shape.js";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../client-pg.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getDb: async () => h.db };
});

import { ensureSystemProfiles } from "./ensure-system-profiles.js";

const PROOF = "0571_session_evaluations_criterion.sql";
const NEW_FIELDS = ["answerMessageId", "answerQuote", "realisedBy"] as const;

let pglite: Awaited<ReturnType<typeof makeLifecyclePglite>>;
let db: any;

beforeAll(async () => {
  pglite = await makeLifecyclePglite();
  await pglite.pg.exec(ddlFor(schema.podSettings as any));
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

const linked = async (): Promise<string[]> => {
  const p = await decision();
  const rows = await db
    .select({ slug: schema.propertyDefs.slug })
    .from(schema.profileProperties)
    .innerJoin(
      schema.propertyDefs,
      eq(schema.propertyDefs.id, schema.profileProperties.propertyDefId)
    )
    .where(eq(schema.profileProperties.profileId, p.id));
  return rows.map((r: { slug: string }) => r.slug);
};

const settings = async (): Promise<any> =>
  (await db.select().from(schema.podSettings))[0]?.settings ?? {};

const setShape = async (shape: Record<string, unknown> | null) => {
  await db.delete(schema.podSettings);
  if (shape)
    await db.insert(schema.podSettings).values({
      settings: { builtinShape: shape },
    });
};

/** Make the pod "old": no record on the kind, the three fields not linked. */
async function makeOld(shape: Record<string, unknown> | null) {
  const p = await decision();
  const hints = { ...((p.uiHints ?? {}) as Record<string, unknown>) };
  delete hints.systemFieldsGiven;
  await db
    .update(schema.profiles)
    .set({ uiHints: hints })
    .where(eq(schema.profiles.id, p.id));
  const defs = await db
    .select()
    .from(schema.propertyDefs)
    .where(eq(schema.propertyDefs.profileId, p.id));
  for (const slug of NEW_FIELDS) {
    const all = await db
      .select()
      .from(schema.propertyDefs)
      .where(eq(schema.propertyDefs.slug, slug));
    for (const d of [...all, ...defs.filter((x: any) => x.slug === slug)])
      await db
        .delete(schema.profileProperties)
        .where(
          and(
            eq(schema.profileProperties.profileId, p.id),
            eq(schema.profileProperties.propertyDefId, d.id)
          )
        );
  }
  await setShape(shape);
}

const start = async () => {
  const r = await ensureSystemProfiles();
  expect(r.error, r.error).toBeUndefined();
  return r;
};
const newOnes = async () =>
  (await linked()).filter((s) => (NEW_FIELDS as readonly string[]).includes(s));

describe("fields newer than v1.2.13 on a pod with no record of its fields", () => {
  it("a new pod: every field arrives and the shape is stored", async () => {
    await start();
    expect((await newOnes()).sort()).toEqual([...NEW_FIELDS].sort());
    expect((await settings()).builtinShape.ordinal).toBe(BUILTIN_SHAPE);
  }, 120_000);

  it("a pod that had not run migration 0571: the two it proves arrive, realisedBy stays away and is named", async () => {
    await makeOld({ proofBefore: [PROOF] });
    const r = await start();
    expect((await newOnes()).sort()).toEqual([
      "answerMessageId",
      "answerQuote",
    ]);
    expect(r.fieldsUnproven).toEqual([
      { profileSlug: "decision", field: "realisedBy" },
    ]);
    expect((await settings()).builtinShape.ordinal).toBe(BUILTIN_SHAPE);
  }, 120_000);

  it("a pod that had run 0571 (a build like 54e3026e57): none arrives, all three are named once", async () => {
    await makeOld({ proofBefore: [] });
    const first = await start();
    expect(await newOnes()).toEqual([]);
    expect(first.fieldsUnproven?.map((f) => f.field).sort()).toEqual(
      [...NEW_FIELDS].sort()
    );
    // Judged once: the next start neither brings them in nor names them again.
    const second = await start();
    expect(await newOnes()).toEqual([]);
    expect(second.fieldsUnproven).toBeUndefined();
  }, 120_000);

  it("a pod with nothing stored at all (no proof either): none arrives", async () => {
    await makeOld(null);
    await start();
    expect(await newOnes()).toEqual([]);
  }, 120_000);

  it("a field a person took off after it came stays away over two starts", async () => {
    await makeOld({ proofBefore: [PROOF] });
    await start();
    expect(await newOnes()).toContain("answerQuote");
    // The person removes it.
    const p = await decision();
    const [def] = await db
      .select()
      .from(schema.propertyDefs)
      .where(eq(schema.propertyDefs.slug, "answerQuote"));
    await db
      .delete(schema.profileProperties)
      .where(
        and(
          eq(schema.profileProperties.profileId, p.id),
          eq(schema.profileProperties.propertyDefId, def.id)
        )
      );
    await start();
    await start();
    expect(await newOnes()).not.toContain("answerQuote");
  }, 120_000);

  it("a stored shape older than the field: it arrives; a stored shape at it: it stays away (a downgrade then an upgrade refills nothing)", async () => {
    await makeOld({ ordinal: 0 });
    await start();
    expect((await newOnes()).sort()).toEqual([...NEW_FIELDS].sort());

    await makeOld({ ordinal: BUILTIN_SHAPE, proofBefore: [PROOF] });
    await start();
    expect(await newOnes()).toEqual([]);
    // Never lowered.
    expect((await settings()).builtinShape.ordinal).toBe(BUILTIN_SHAPE);
  }, 120_000);

  it("two starts at once end on one shape and no refill", async () => {
    await makeOld({ proofBefore: [] });
    await Promise.all([start(), start()]);
    expect(await newOnes()).toEqual([]);
    expect((await settings()).builtinShape.ordinal).toBe(BUILTIN_SHAPE);
  }, 120_000);

  it("a start that fails midway stores no shape; the next one judges the same fields", async () => {
    await makeOld({ proofBefore: [PROOF] });
    const spy = vi
      .spyOn(ProfilePropertyRepository.prototype, "link")
      .mockRejectedValue(new Error("boom"));
    const failed = await ensureSystemProfiles();
    spy.mockRestore();
    expect(failed.status).toBe("error");
    expect((await settings()).builtinShape?.ordinal).toBeUndefined();
    await start();
    expect((await newOnes()).sort()).toEqual([
      "answerMessageId",
      "answerQuote",
    ]);
  }, 120_000);

  it("a shape that cannot be read once judges nothing, records nothing and stores nothing; the next start brings the fields in", async () => {
    await makeOld({ proofBefore: [PROOF] });
    // Only the read fails (the table is intact), so the end of the start could
    // store a shape: it must not.
    const spy = vi.spyOn(db, "select").mockImplementationOnce(() => {
      throw new Error("read failed");
    });
    const r = await start();
    spy.mockRestore();
    expect(await newOnes()).toEqual([]);
    expect(r.fieldsUnproven).toBeUndefined();
    expect(
      ((await decision()).uiHints as Record<string, unknown>).systemFieldsGiven
    ).toBeUndefined();
    expect((await settings()).builtinShape.ordinal).toBeUndefined();

    await start();
    expect((await newOnes()).sort()).toEqual([
      "answerMessageId",
      "answerQuote",
    ]);
  }, 120_000);
});
