/**
 * A start (`ensureSystemProfiles`, on PGlite) loses nothing of a person's on a
 * built-in type. The four rows of finding 3777b21f:
 *   - Question: a renamed state keeps its name, a state the person added keeps
 *     its place;
 *   - Issue: a state the person added keeps its place;
 *   - Decision: a field the person took off stays off.
 * plus: a first start fills the pod, an old pod's first start (no record of
 * what it was given) leaves a missing field alone, a field new to the pod does
 * arrive, a field Synap needs is put back, and a declared state the list does
 * not hold waits (logged, never added).
 * The cases share ONE pod and run in order: run the file, not `-t`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeLifecyclePglite } from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import * as schema from "../schema/index.js";
import { ProfileScope } from "../schema/profiles.js";
import { readStoredEnumOptions } from "./property-enum.js";
import { SYSTEM_LIFECYCLES } from "./ensure-system-lifecycles.js";
import { statePartValue, statePartsOf } from "./merge-template-states.js";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../client-pg.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getDb: async () => h.db };
});

import {
  ensureSystemProfiles as startOnce,
  ensureDevplaneProfiles,
  SYSTEM_PROFILE_PROPERTY_LINKS,
  SYSTEM_PROFILE_PRESENTATIONS,
} from "./ensure-system-profiles.js";

/** A start, twice: what the first judged the second must not undo. */
async function ensureSystemProfiles() {
  await startOnce();
  return startOnce();
}

let pglite: Awaited<ReturnType<typeof makeLifecyclePglite>>;
let db: any;

beforeAll(async () => {
  pglite = await makeLifecyclePglite();
  db = pglite.db;
  h.db = db;
}, 120_000);
afterAll(async () => pglite?.pg.close());

const profile = async (slug: string) =>
  (
    await db
      .select()
      .from(schema.profiles)
      .where(
        and(
          eq(schema.profiles.slug, slug),
          eq(schema.profiles.scope, ProfileScope.SYSTEM)
        )
      )
  )[0];

/** The def (and its stored states) a profile links under `propertySlug`. */
async function linked(profileId: string, propertySlug: string) {
  const rows = await db
    .select({ def: schema.propertyDefs })
    .from(schema.profileProperties)
    .innerJoin(
      schema.propertyDefs,
      eq(schema.propertyDefs.id, schema.profileProperties.propertyDefId)
    )
    .where(
      and(
        eq(schema.profileProperties.profileId, profileId),
        eq(schema.propertyDefs.slug, propertySlug)
      )
    );
  return rows[0]?.def as
    | {
        id: string;
        constraints: Record<string, unknown>;
        uiHints?: Record<string, unknown>;
      }
    | undefined;
}
const states = async (slug: string, field: string) => {
  const p = await profile(slug);
  const d = await linked(p.id, field);
  return readStoredEnumOptions({ constraints: d!.constraints }) ?? [];
};
async function setStates(slug: string, field: string, opts: unknown[]) {
  const p = await profile(slug);
  const d = await linked(p.id, field);
  await db
    .update(schema.propertyDefs)
    .set({
      constraints: {
        ...d!.constraints,
        enum: (opts as Array<{ key: string }>).map((o) => o.key),
        enumOptions: opts,
      },
    })
    .where(eq(schema.propertyDefs.id, d!.id));
}
async function unlink(slug: string, field: string) {
  const p = await profile(slug);
  const d = await linked(p.id, field);
  await db
    .delete(schema.profileProperties)
    .where(
      and(
        eq(schema.profileProperties.profileId, p.id),
        eq(schema.profileProperties.propertyDefId, d!.id)
      )
    );
}
async function setGiven(slug: string, given: string[] | null) {
  const p = await profile(slug);
  const hints = { ...((p.uiHints ?? {}) as Record<string, unknown>) };
  if (given === null) delete hints.systemFieldsGiven;
  else hints.systemFieldsGiven = given;
  await db
    .update(schema.profiles)
    .set({ uiHints: hints })
    .where(eq(schema.profiles.id, p.id));
}
const has = async (slug: string, field: string) =>
  !!(await linked((await profile(slug)).id, field));
const given = async (slug: string) =>
  ((await profile(slug)).uiHints?.systemFieldsGiven ?? null) as string[] | null;

/** The kinds whose parent the table test cleared (reused by the old-pod case). */
let parentedKinds: Array<{ slug: string }> = [];

describe("a start keeps what a person did to a built-in type", () => {
  /** Every kind, every part of every state: exactly what Synap ships. */
  const expectShipped = async (when: string) => {
    for (const decl of SYSTEM_LIFECYCLES) {
      const live = await states(decl.profileSlug, decl.propertySlug);
      for (const t of decl.options) {
        const o = live.find((x) => x.key === t.key);
        expect(o, `${when}: ${decl.profileSlug} has ${t.key}`).toBeDefined();
        for (const part of statePartsOf(t as never))
          expect(
            statePartValue((o as Record<string, unknown>)[part]),
            `${when}: ${decl.profileSlug}.${t.key}.${part}`
          ).toBe(statePartValue((t as Record<string, unknown>)[part]));
      }
    }
    for (const [slug, presentation] of Object.entries(
      SYSTEM_PROFILE_PRESENTATIONS
    ))
      expect(
        ((await profile(slug)).uiHints as Record<string, unknown>).presentation,
        `${when}: ${slug} presentation`
      ).toEqual(presentation);
  };

  it("first start on a new pod: fields and states arrive, with every part Synap ships, and what it gave is recorded", async () => {
    const r = await startOnce();
    expect(r.error, r.error).toBeUndefined();
    await expectShipped("after one start");
    const r2 = await startOnce();
    expect(r2.error, r2.error).toBeUndefined();
    await expectShipped("after a second start");
    // A kind's default renderer that never came arrives with a new kind.
    expect(
      (await db.select().from(schema.profiles)).filter(
        (p) => Object.keys(p.defaultRenderers ?? {}).length > 0
      ).length
    ).toBeGreaterThan(0);
    expect(await has("decision", "alternatives")).toBe(true);
    expect(
      (await states("question", "questionStatus")).map((o) => o.key)
    ).toEqual(["open", "exploring", "answered", "abandoned"]);
    expect(await given("decision")).toContain("alternatives");
  }, 120_000);

  it("Question: a renamed state keeps its name, an added one keeps its place", async () => {
    const q = await states("question", "questionStatus");
    await setStates("question", "questionStatus", [
      { ...q[0], label: "Still open" },
      { key: "parked", label: "Parked", category: "open" },
      ...q.slice(1),
    ]);
    await ensureSystemProfiles();
    const after = await states("question", "questionStatus");
    expect(after.map((o) => o.key)).toEqual([
      "open",
      "parked",
      "exploring",
      "answered",
      "abandoned",
    ]);
    expect(after[0]!.label).toBe("Still open");
    expect(after[1]!.label).toBe("Parked");
  }, 120_000);

  const waitingOf = (r: Awaited<ReturnType<typeof ensureSystemProfiles>>) =>
    (
      (r.lifecycles as {
        waiting?: Array<{ propertySlug: string; parts?: string[] }>;
      }) ?? {}
    ).waiting ?? [];
  it("a category a person cleared on a built-in state stays away at every start; the log speaks once", async () => {
    const q = await states("question", "questionStatus");
    await setStates(
      "question",
      "questionStatus",
      q.map((o) => {
        if (o.key !== "exploring") return o;
        const { category: _gone, ...rest } = o as Record<string, unknown>;
        return rest as typeof o;
      })
    );
    const first = await startOnce();
    expect(first.error, first.error).toBeUndefined();
    expect(
      waitingOf(first).find((w) => w.propertySlug === "questionStatus")?.parts
    ).toEqual(["exploring.category"]);
    // Two more starts: still cleared, and the log has nothing new to say.
    for (let i = 0; i < 2; i++) {
      const again = await startOnce();
      expect(
        waitingOf(again).find((w) => w.propertySlug === "questionStatus")
      ).toBeUndefined();
    }
    expect(
      (await states("question", "questionStatus")).find(
        (o) => o.key === "exploring"
      )?.category
    ).toBeUndefined();
  }, 120_000);

  it("a cleared approval mark on Decision stays cleared at every start: an absent part is never proof of an older version", async () => {
    const d = await states("decision", "decisionStatus");
    await setStates(
      "decision",
      "decisionStatus",
      d.map((o) => {
        const { humanOnly: _h, ...rest } = o as Record<string, unknown>;
        return rest as typeof o;
      })
    );
    for (let i = 0; i < 2; i++) {
      const r = await ensureSystemProfiles();
      expect(r.error, r.error).toBeUndefined();
      const after = await states("decision", "decisionStatus");
      expect(
        after.find((o) => o.key === "accepted")?.humanOnly
      ).toBeUndefined();
      expect(
        after.find((o) => o.key === "rejected")?.humanOnly
      ).toBeUndefined();
    }
  }, 120_000);

  it("Issue: an added state keeps its place", async () => {
    const i = await states("issue", "issueStatus");
    await setStates("issue", "issueStatus", [
      i[0],
      { key: "triaged", category: "open" },
      ...i.slice(1),
    ]);
    await ensureSystemProfiles();
    expect((await states("issue", "issueStatus")).map((o) => o.key)).toEqual([
      "open",
      "triaged",
      "investigating",
      "fixed",
      "wont_fix",
    ]);
  }, 120_000);

  it("a declared state the person removed is not brought back: it waits", async () => {
    const q = await states("question", "questionStatus");
    await setStates(
      "question",
      "questionStatus",
      q.filter((o) => o.key !== "abandoned")
    );
    // The first start names it; the second has nothing new to say.
    const r = await startOnce();
    expect(
      (await states("question", "questionStatus")).map((o) => o.key)
    ).not.toContain("abandoned");
    const waiting = (r.lifecycles as any).waiting as Array<{
      profileSlug: string;
      keys: string[];
    }>;
    expect(waiting).toContainEqual(
      expect.objectContaining({ profileSlug: "question", keys: ["abandoned"] })
    );
    const again = await startOnce();
    expect(
      (
        (again.lifecycles as any).waiting as Array<{ profileSlug: string }>
      ).find((w) => w.profileSlug === "question")
    ).toBeUndefined();
    expect(
      (await states("question", "questionStatus")).map((o) => o.key)
    ).not.toContain("abandoned");
  }, 120_000);

  it("Decision: a field the person took off stays off", async () => {
    await unlink("decision", "alternatives");
    await ensureSystemProfiles();
    expect(await has("decision", "alternatives")).toBe(false);
    await ensureSystemProfiles();
    expect(await has("decision", "alternatives")).toBe(false);
  }, 120_000);

  it("an old pod's first start (no record of what it was given): a missing field waits, what Synap needs comes back", async () => {
    await setGiven("decision", null);
    await unlink("decision", "rationale");
    await unlink("decision", "title");
    await ensureSystemProfiles();
    expect(await has("decision", "rationale")).toBe(false);
    expect(await has("decision", "title")).toBe(true);
    // The start recorded EVERY declared field, the missing one too: the second
    // start (inside the helper) did not take it for new.
    const declared = SYSTEM_PROFILE_PROPERTY_LINKS.filter(
      (l) => l.profileSlug === "decision"
    ).flatMap((l) => l.propertySlugs.map((p) => p.slug));
    expect(await given("decision")).toEqual(expect.arrayContaining(declared));
  }, 120_000);

  it("a field new to the pod (not on its record, not linked) arrives alone", async () => {
    const g = (await given("decision"))!.filter((x) => x !== "summary");
    await setGiven("decision", g);
    await unlink("decision", "summary");
    await ensureSystemProfiles();
    expect(await has("decision", "summary")).toBe(true);
    expect(await given("decision")).toContain("summary");
  }, 120_000);

  it("a state Synap's own code needs comes back at a start, its label stays the person's", async () => {
    const d = await states("decision", "decisionStatus");
    await setStates(
      "decision",
      "decisionStatus",
      d
        .filter((o) => o.key !== "accepted")
        .map((o) => (o.key === "proposed" ? { ...o, label: "To decide" } : o))
    );
    await ensureSystemProfiles();
    const after = await states("decision", "decisionStatus");
    expect(after.map((o) => o.key)).toContain("accepted");
    expect(after.find((o) => o.key === "proposed")!.label).toBe("To decide");
  }, 120_000);

  it("a start does not rewrite the label or the choices of a Snippet or App field, but puts back a choice Synap's code writes", async () => {
    // [kind, field, the choices after: `playbook` is written by the playbook
    // app bundle, so it is put back on app.madeBy and nowhere else].
    for (const [slug, field, expected] of [
      ["snippet", "use", ["mine-a", "mine-b"]],
      ["app", "madeBy", ["mine-a", "mine-b", "playbook"]],
    ] as const) {
      const p = await profile(slug);
      const d = await linked(p.id, field);
      expect(d, `${slug}.${field} is linked`).toBeDefined();
      await db
        .update(schema.propertyDefs)
        .set({
          constraints: { ...d!.constraints, enum: ["mine-a", "mine-b"] },
          uiHints: { label: "My own words", inputType: "select" },
        })
        .where(eq(schema.propertyDefs.id, d!.id));
      await ensureSystemProfiles();
      const [after] = await db
        .select()
        .from(schema.propertyDefs)
        .where(eq(schema.propertyDefs.id, d!.id));
      expect(after.uiHints.label).toBe("My own words");
      expect(after.constraints.enum).toEqual(expected);
    }
  }, 120_000);

  it("a change to a link's required, default or order waits: logged, never applied", async () => {
    const p = await profile("decision");
    const d = await linked(p.id, "summary");
    await db
      .update(schema.profileProperties)
      .set({ displayOrder: 99, required: true })
      .where(
        and(
          eq(schema.profileProperties.profileId, p.id),
          eq(schema.profileProperties.propertyDefId, d!.id)
        )
      );
    const r = await ensureSystemProfiles();
    expect(r.linksWaiting).toContainEqual(
      expect.objectContaining({ profileSlug: "decision", field: "summary" })
    );
    const [row] = await db
      .select()
      .from(schema.profileProperties)
      .where(
        and(
          eq(schema.profileProperties.profileId, p.id),
          eq(schema.profileProperties.propertyDefId, d!.id)
        )
      );
    expect([row.displayOrder, row.required]).toEqual([99, true]);
  }, 120_000);

  it("a kind's scope and its create-menu setting, once set by a person, are not set back", async () => {
    const note = await profile("note");
    const other = note.entityScope === "pod" ? "workspace" : "pod";
    await db
      .update(schema.profiles)
      .set({ entityScope: other })
      .where(eq(schema.profiles.id, note.id));
    const file = await profile("file");
    await db
      .update(schema.profiles)
      .set({ uiHints: { ...(file.uiHints ?? {}), hideFromCreate: false } })
      .where(eq(schema.profiles.id, file.id));
    await ensureSystemProfiles();
    expect((await profile("note")).entityScope).toBe(other);
    expect((await profile("file")).uiHints.hideFromCreate).toBe(false);
  }, 120_000);

  it("a machine-written field a person made editable stays editable", async () => {
    const [def] = await db
      .select()
      .from(schema.propertyDefs)
      .where(eq(schema.propertyDefs.slug, "sentiment"));
    expect(def).toBeDefined();
    await db
      .update(schema.propertyDefs)
      .set({ uiHints: { ...(def.uiHints ?? {}), readOnly: false } })
      .where(eq(schema.propertyDefs.id, def.id));
    await ensureSystemProfiles();
    const [after] = await db
      .select()
      .from(schema.propertyDefs)
      .where(eq(schema.propertyDefs.id, def.id));
    expect(after.uiHints.readOnly).toBe(false);
  }, 120_000);

  it("DevPlane: a field a person took off a type stays off", async () => {
    await ensureDevplaneProfiles();
    await ensureDevplaneProfiles();
    const p = await profile("devplane_cron");
    expect(await linked(p.id, "cronDescription")).toBeDefined();
    await unlink("devplane_cron", "cronDescription");
    await ensureDevplaneProfiles();
    await ensureDevplaneProfiles();
    expect(await has("devplane_cron", "cronDescription")).toBe(false);
  }, 120_000);

  it("a choice Synap's code writes comes back, a new one arrives, one the person removed waits; display hints stay", async () => {
    const p = await profile("app");
    const d = await linked(p.id, "appType");
    expect(d).toBeDefined();
    // The person kept only "site", removed "landing" on purpose (it is on the
    // record), changed a hint and added one of their own.
    await db
      .update(schema.propertyDefs)
      .set({
        constraints: { ...d!.constraints, enum: ["site"] },
        uiHints: {
          label: "Kind of app",
          inputType: "radio",
          custom: "mine",
          systemChoicesGiven: ["site", "private-app", "landing"],
        },
      })
      .where(eq(schema.propertyDefs.id, d!.id));
    const r = await ensureSystemProfiles();
    const [after] = await db
      .select()
      .from(schema.propertyDefs)
      .where(eq(schema.propertyDefs.id, d!.id));
    expect(after.constraints.enum).toEqual(["site", "private-app"]);
    expect(after.uiHints).toMatchObject({
      label: "Kind of app",
      inputType: "radio",
      custom: "mine",
    });
    expect(r.defsWaiting).toContainEqual(
      expect.objectContaining({ choices: ["landing"] })
    );
  }, 120_000);

  it("a kind's scope that differs from Synap's waits and is logged", async () => {
    const r = await ensureSystemProfiles();
    expect(r.scopeWaiting).toContainEqual(
      expect.objectContaining({ profileSlug: "note" })
    );
  }, 120_000);

  it("a part still equal to what Synap gave takes Synap's change; one the person changed stays", async () => {
    const def = (await linked(
      (await profile("question")).id,
      "questionStatus"
    ))!;
    const q = await states("question", "questionStatus");
    // `open` is untouched but Synap once said "lost"; `exploring` is the
    // person's (they made it "done"; Synap gave "active").
    await setStates(
      "question",
      "questionStatus",
      q.map((o) =>
        o.key === "open"
          ? { ...o, category: "lost" }
          : o.key === "exploring"
            ? { ...o, category: "done" }
            : o
      )
    );
    await db
      .update(schema.propertyDefs)
      .set({
        uiHints: {
          ...(def.uiHints ?? {}),
          systemStatesGiven: {
            ...((def.uiHints?.systemStatesGiven as Record<string, string>) ??
              {}),
            "open.category": "lost",
            "exploring.category": "active",
          },
        },
      })
      .where(eq(schema.propertyDefs.id, def.id));
    await ensureSystemProfiles();
    const after = await states("question", "questionStatus");
    expect(after.find((o) => o.key === "open")?.category).toBe("open");
    expect(after.find((o) => o.key === "exploring")?.category).toBe("done");
  }, 120_000);

  it("whatever a start can write, cleared by a person, is not written back over two starts", async () => {
    // Derived from what the start writes, never a list: every part of every
    // shipped state, every presentation, every parent link.
    for (const decl of SYSTEM_LIFECYCLES) {
      const live = await states(decl.profileSlug, decl.propertySlug);
      await setStates(
        decl.profileSlug,
        decl.propertySlug,
        live.map((o) => ({ key: o.key }))
      );
    }
    for (const slug of Object.keys(SYSTEM_PROFILE_PRESENTATIONS)) {
      const p = await profile(slug);
      const { presentation: _gone, ...rest } = (p.uiHints ?? {}) as Record<
        string,
        unknown
      >;
      await db
        .update(schema.profiles)
        .set({ uiHints: rest })
        .where(eq(schema.profiles.id, p.id));
    }
    const withRenderers = (await db.select().from(schema.profiles)).filter(
      (p) => Object.keys(p.defaultRenderers ?? {}).length > 0
    );
    expect(withRenderers.length).toBeGreaterThan(0);
    for (const p of withRenderers)
      await db
        .update(schema.profiles)
        .set({ defaultRenderers: {} })
        .where(eq(schema.profiles.id, p.id));
    const parented = (await db.select().from(schema.profiles)).filter(
      (p) => p.scope === ProfileScope.SYSTEM && p.parentProfileId
    );
    expect(parented.length).toBeGreaterThan(0);
    parentedKinds = parented;
    for (const p of parented)
      await db
        .update(schema.profiles)
        .set({ parentProfileId: null })
        .where(eq(schema.profiles.id, p.id));

    for (let i = 0; i < 2; i++) {
      const r = await startOnce();
      expect(r.error, r.error).toBeUndefined();
      for (const decl of SYSTEM_LIFECYCLES)
        for (const o of await states(decl.profileSlug, decl.propertySlug))
          expect(
            statePartsOf(o),
            `${decl.profileSlug}.${o.key} stays bare (start ${i + 1})`
          ).toEqual([]);
      for (const slug of Object.keys(SYSTEM_PROFILE_PRESENTATIONS))
        expect(
          ((await profile(slug)).uiHints as Record<string, unknown>)
            .presentation,
          `${slug} presentation (start ${i + 1})`
        ).toBeUndefined();
      for (const p of withRenderers)
        expect(
          Object.keys((await profile(p.slug)).defaultRenderers ?? {}),
          `${p.slug} renderers (start ${i + 1})`
        ).toEqual([]);
      for (const p of parented)
        expect(
          (await profile(p.slug)).parentProfileId,
          `${p.slug} parent (start ${i + 1})`
        ).toBeNull();
    }
  }, 120_000);

  it("the same on an OLD pod, whose kinds and fields carry no record at all: nothing cleared is written back", async () => {
    // An old pod at its first start with this software: no kind has a record
    // of the fields given, no field a record of the states given. Absent is
    // not empty: only a record written as [] at a kind's creation means new.
    for (const p of await db.select().from(schema.profiles)) {
      const { systemFieldsGiven: _g, ...hints } = (p.uiHints ?? {}) as Record<
        string,
        unknown
      >;
      await db
        .update(schema.profiles)
        .set({ uiHints: hints })
        .where(eq(schema.profiles.id, p.id));
    }
    // What a person can clear on an old pod: the approval marks, and one
    // state's category per field (a field none of whose states has one cannot
    // be told from one that never had them, and gets them: the template
    // update's own rule).
    const cleared = new Map<string, string[]>();
    for (const decl of SYSTEM_LIFECYCLES) {
      // The pod's states as Synap shipped them, then the person's clearing.
      await setStates(
        decl.profileSlug,
        decl.propertySlug,
        decl.options.map((o) => ({ ...o }))
      );
      const live = await states(decl.profileSlug, decl.propertySlug);
      cleared.set(
        decl.propertySlug,
        live.flatMap((o, i) => [
          ...(o.humanOnly ? [`${o.key}.humanOnly`] : []),
          ...(i === 0 ? [`${o.key}.category`] : []),
        ])
      );
      await setStates(
        decl.profileSlug,
        decl.propertySlug,
        live.map((o, i) => {
          const { humanOnly: _h, ...rest } = o as Record<string, unknown>;
          if (i === 0) delete rest.category;
          return rest as typeof o;
        })
      );
    }
    for (const d of await db.select().from(schema.propertyDefs)) {
      const {
        systemStatesGiven: _s,
        systemStatesLogged: _l,
        ...hints
      } = (d.uiHints ?? {}) as Record<string, unknown>;
      await db
        .update(schema.propertyDefs)
        .set({ uiHints: hints })
        .where(eq(schema.propertyDefs.id, d.id));
    }
    for (let i = 0; i < 2; i++) {
      const r = await startOnce();
      expect(r.error, r.error).toBeUndefined();
      for (const decl of SYSTEM_LIFECYCLES) {
        const live = await states(decl.profileSlug, decl.propertySlug);
        for (const id of cleared.get(decl.propertySlug) ?? []) {
          const [key, part] = id.split(".");
          expect(
            (live.find((o) => o.key === key) as Record<string, unknown>)[part!],
            `${decl.profileSlug}.${id} stays cleared (start ${i + 1})`
          ).toBeUndefined();
        }
      }
      for (const slug of Object.keys(SYSTEM_PROFILE_PRESENTATIONS))
        expect(
          ((await profile(slug)).uiHints as Record<string, unknown>)
            .presentation,
          `${slug} presentation (start ${i + 1})`
        ).toBeUndefined();
      for (const p of parentedKinds)
        expect(
          (await profile(p.slug)).parentProfileId,
          `${p.slug} parent (start ${i + 1})`
        ).toBeNull();
      for (const p of await db.select().from(schema.profiles))
        if (p.scope === ProfileScope.SYSTEM)
          expect(
            Object.keys(p.defaultRenderers ?? {}),
            `${p.slug} renderers`
          ).toEqual([]);
    }
  }, 120_000);
});
