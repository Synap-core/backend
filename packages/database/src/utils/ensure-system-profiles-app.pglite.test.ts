/**
 * The `app` system kind (design 490b7334, Lane D1b), driven through the REAL
 * `ensureSystemProfiles()` on PGlite: seeded on a fresh pod, pod-wide, its
 * own fields and its ONE lifecycle (`live` and `retired` are a person's call,
 * founder 7 Dec 2026); a second pass changes nothing; a template's global def
 * of a generic slug (`address`, `reads`) is never adopted.
 * The cases share ONE pod and run in order: run the file, not `-t`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { decideAgentPolicy } from "@synap/governance-policy";
import { makeLifecyclePglite } from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import * as schema from "../schema/index.js";
import { ProfileScope } from "../schema/profiles.js";
import { ProfileResolutionService } from "../services/profile-resolution-service.js";
import { readStoredEnumOptions } from "./property-enum.js";
import { APP_KIND, APP_MADE_BY, APP_TYPES } from "./app-record.js";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../client-pg.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getDb: async () => h.db };
});

import {
  ensureSystemProfiles,
  SYSTEM_PROFILE_SLUGS,
} from "./ensure-system-profiles.js";

let pglite: Awaited<ReturnType<typeof makeLifecyclePglite>>;
let db: any;

async function appProfiles(database: any) {
  return database
    .select()
    .from(schema.profiles)
    .where(
      and(
        eq(schema.profiles.slug, APP_KIND),
        eq(schema.profiles.scope, ProfileScope.SYSTEM)
      )
    );
}

/** Every link on a profile, joined to its def. */
async function linksOf(database: any, profileId: string) {
  return database
    .select({
      slug: schema.propertyDefs.slug,
      defId: schema.propertyDefs.id,
      defProfileId: schema.propertyDefs.profileId,
      valueType: schema.propertyDefs.valueType,
      constraints: schema.propertyDefs.constraints,
      uiHints: schema.propertyDefs.uiHints,
      required: schema.profileProperties.required,
      defaultValue: schema.profileProperties.defaultValue,
    })
    .from(schema.profileProperties)
    .innerJoin(
      schema.propertyDefs,
      eq(schema.propertyDefs.id, schema.profileProperties.propertyDefId)
    )
    .where(eq(schema.profileProperties.profileId, profileId));
}

describe("ensureSystemProfiles: the app kind", () => {
  beforeAll(async () => {
    pglite = await makeLifecyclePglite();
    db = pglite.db;
    h.db = db;
  }, 120_000);
  afterAll(async () => pglite?.pg.close());

  it("seeds app on a fresh pod: pod-wide, its own fields, one lifecycle", async () => {
    const r = await ensureSystemProfiles();
    expect(r.error, r.error).toBeUndefined();
    expect(SYSTEM_PROFILE_SLUGS.has(APP_KIND)).toBe(true);

    const rows = await appProfiles(db);
    expect(rows).toHaveLength(1);
    const app = rows[0];
    expect(app.entityScope).toBe("pod");
    expect(app.isActive).toBe(true);

    const links = await linksOf(db, app.id);
    const by = (slug: string) => {
      const hits = links.filter((l: { slug: string }) => l.slug === slug);
      expect(hits, `exactly one ${slug} link on app`).toHaveLength(1);
      return hits[0];
    };
    expect(by("title").required).toBe(true);
    expect(by("appType").constraints.enum).toEqual([...APP_TYPES]);
    expect(by("madeBy").constraints.enum).toEqual([...APP_MADE_BY]);
    expect(by("address").uiHints.inputType).toBe("url");
    expect(by("reads").valueType).toBe("array");
    expect(by("repo").uiHints.inputType).toBe("url");
    // Every field but the title and the lifecycle is the kind's OWN def.
    for (const slug of [
      "appType",
      "address",
      "reads",
      "madeBy",
      "sourcePlaybookId",
      "siteId",
      "repo",
    ]) {
      expect(by(slug).defProfileId, slug).toBe(app.id);
    }

    const status = by("appStatus");
    expect(status.defaultValue).toBe("draft");
    expect(
      readStoredEnumOptions({ constraints: status.constraints })?.map(
        (o) => [o.key, o.category, o.humanOnly === true] as const
      )
    ).toEqual([
      ["draft", "open", false],
      ["live", "done", true],
      ["retired", "lost", true],
    ]);
    const lc = await new ProfileResolutionService(db).getEffectiveLifecycle(
      app.id
    );
    expect(lc?.propertySlug).toBe("appStatus");
  }, 120_000);

  it("only a person moves an app to live or retired: an agent's move is proposed, even under an auto rule", async () => {
    const [app] = await appProfiles(db);
    const status = (await linksOf(db, app.id)).find(
      (l: { slug: string }) => l.slug === "appStatus"
    );
    const options = readStoredEnumOptions({ constraints: status.constraints })!;
    const move = (key: string) => {
      const o = options.find((x) => x.key === key)!;
      return decideAgentPolicy({
        subjectType: "entity",
        action: "transition",
        lifecycleMove: {
          intoTerminal: o.category === "done" || o.category === "lost",
          humanOnly: o.humanOnly === true,
        },
        governanceRuleVerdict: "auto",
      });
    };
    expect(move("live")).toMatchObject({
      verdict: "propose",
      reasonCode: "HUMAN_ONLY_STATUS",
    });
    expect(move("retired")).toMatchObject({
      verdict: "propose",
      reasonCode: "HUMAN_ONLY_STATUS",
    });
    expect(move("draft").verdict).toBe("execute");
  });

  it("a second pass on the existing pod changes nothing", async () => {
    const before = await appProfiles(db);
    const linksBefore = await linksOf(db, before[0].id);
    const r = await ensureSystemProfiles();
    expect(r.error, r.error).toBeUndefined();
    expect(r.status).toBe("exists");
    const after = await appProfiles(db);
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe(before[0].id);
    const linksAfter = await linksOf(db, after[0].id);
    expect(linksAfter.map((l: { defId: string }) => l.defId).sort()).toEqual(
      linksBefore.map((l: { defId: string }) => l.defId).sort()
    );
    for (const slug of ["appStatus", "appType"]) {
      const defs = await db
        .select()
        .from(schema.propertyDefs)
        .where(eq(schema.propertyDefs.slug, slug));
      expect(defs, slug).toHaveLength(1);
    }
  }, 120_000);
});

describe("ensureSystemProfiles: app fields never adopt a foreign global def", () => {
  let pg2: Awaited<ReturnType<typeof makeLifecyclePglite>>;
  let foreignAddress: { id: string };

  beforeAll(async () => {
    pg2 = await makeLifecyclePglite();
    h.db = pg2.db;
    // A CRM template already minted a global `address`: a postal address.
    [foreignAddress] = await pg2.db
      .insert(schema.propertyDefs)
      .values({
        slug: "address",
        valueType: "string",
        constraints: { maxLength: 500 },
        uiHints: { label: "Postal address", inputType: "textarea" },
      })
      .returning();
  }, 120_000);
  afterAll(async () => pg2?.pg.close());

  it("gives app its own url-typed address and leaves the postal one untouched", async () => {
    const r = await ensureSystemProfiles();
    expect(r.error, r.error).toBeUndefined();
    const [app] = await appProfiles(pg2.db);
    const address = (await linksOf(pg2.db, app.id)).filter(
      (l: { slug: string }) => l.slug === "address"
    );
    expect(address).toHaveLength(1);
    expect(address[0].defProfileId).toBe(app.id);
    expect(address[0].defId).not.toBe(foreignAddress.id);
    expect(address[0].uiHints.inputType).toBe("url");

    const [fa] = await pg2.db
      .select()
      .from(schema.propertyDefs)
      .where(eq(schema.propertyDefs.id, foreignAddress.id));
    expect(fa.uiHints).toEqual({
      label: "Postal address",
      inputType: "textarea",
    });
    expect(fa.profileId).toBeNull();
  }, 120_000);
});
