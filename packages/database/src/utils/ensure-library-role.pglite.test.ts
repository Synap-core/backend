/**
 * The `library` role (Libraries design b6ad886c, P0), driven through the REAL
 * `ensureLibraryRoleProfile()` on PGlite: seeded on a fresh pod as a ROLE any
 * kind may wear, with its twelve profile-scoped fields; a second boot writes
 * nothing; a drifted field converges; a pod holding a KIND slugged `library`
 * keeps it and is told why; a person's own `library` role is left alone.
 * The cases share ONE pod and run in order: run the file, not `-t`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeLifecyclePglite } from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import * as schema from "../schema/index.js";
import { ProfileScope } from "../schema/profiles.js";
import { ProfileResolutionService } from "../services/profile-resolution-service.js";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../client-pg.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getDb: async () => h.db };
});

import {
  ensureLibraryRoleProfile,
  LIBRARY_ROLE_FIELDS,
  LIBRARY_ROLE_SLUG,
  LIBRARY_STORAGES,
} from "./ensure-library-role.js";

let pglite: Awaited<ReturnType<typeof makeLifecyclePglite>>;
let db: any;

beforeAll(async () => {
  pglite = await makeLifecyclePglite();
  db = pglite.db;
  h.db = db;
}, 120_000);
afterAll(async () => pglite?.pg.close());

async function libraryProfiles() {
  return db
    .select()
    .from(schema.profiles)
    .where(eq(schema.profiles.slug, LIBRARY_ROLE_SLUG));
}

async function linksOf(profileId: string) {
  return db
    .select({
      slug: schema.propertyDefs.slug,
      defId: schema.propertyDefs.id,
      defProfileId: schema.propertyDefs.profileId,
      valueType: schema.propertyDefs.valueType,
      constraints: schema.propertyDefs.constraints,
      uiHints: schema.propertyDefs.uiHints,
      displayOrder: schema.profileProperties.displayOrder,
    })
    .from(schema.profileProperties)
    .innerJoin(
      schema.propertyDefs,
      eq(schema.propertyDefs.id, schema.profileProperties.propertyDefId)
    )
    .where(eq(schema.profileProperties.profileId, profileId));
}

describe("ensureLibraryRoleProfile", () => {
  it("seeds the library ROLE on a fresh pod: any kind, system, twelve own fields", async () => {
    const r = await ensureLibraryRoleProfile();
    expect(r.error, r.error).toBeUndefined();
    expect(r.status).toBe("created");
    expect(r.profilesCreated).toBe(1);
    expect(r.propertiesCreated).toBe(LIBRARY_ROLE_FIELDS.length);
    expect(r.linksCreated).toBe(LIBRARY_ROLE_FIELDS.length);

    const rows = await libraryProfiles();
    expect(rows).toHaveLength(1);
    const role = rows[0];
    expect(role.profileKind).toBe("role");
    expect(role.scope).toBe(ProfileScope.SYSTEM);
    // Extend-first: any kind may be a library, no allowlist.
    expect(role.applicableKinds ?? []).toEqual([]);

    const links = await linksOf(role.id);
    expect(
      links
        .sort(
          (a: { displayOrder: number }, b: { displayOrder: number }) =>
            a.displayOrder - b.displayOrder
        )
        .map((l: { slug: string }) => l.slug)
    ).toEqual([...LIBRARY_ROLE_FIELDS]);
    // Every field is the role's own (never a shared global def).
    for (const l of links) expect(l.defProfileId).toBe(role.id);
    const storage = links.find((l: { slug: string }) => l.slug === "storage");
    expect(storage.constraints.enum).toEqual([...LIBRARY_STORAGES]);
    const filterFields = links.find(
      (l: { slug: string }) => l.slug === "filterFields"
    );
    expect(filterFields.valueType).toBe("array");

    // The role resolves its fields through the one resolver.
    const effective = await new ProfileResolutionService(
      db
    ).getEffectiveProperties(role.id, null);
    expect(effective.map((p) => p.slug).sort()).toEqual(
      [...LIBRARY_ROLE_FIELDS].sort()
    );
  }, 120_000);

  it("a second boot writes nothing", async () => {
    const r = await ensureLibraryRoleProfile();
    expect(r.status).toBe("exists");
    expect(r.profilesCreated + r.propertiesCreated + r.linksCreated).toBe(0);
    expect(await libraryProfiles()).toHaveLength(1);
  });

  it("a drifted field converges back to the seed", async () => {
    const [role] = await libraryProfiles();
    const storage = (await linksOf(role.id)).find(
      (l: { slug: string }) => l.slug === "storage"
    );
    await db
      .update(schema.propertyDefs)
      .set({ constraints: { enum: ["pod"] } })
      .where(eq(schema.propertyDefs.id, storage.defId));
    await ensureLibraryRoleProfile();
    const [after] = await db
      .select()
      .from(schema.propertyDefs)
      .where(eq(schema.propertyDefs.id, storage.defId));
    expect(after.constraints.enum).toEqual([...LIBRARY_STORAGES]);
  });

  it("a person's own library role is left exactly as it is", async () => {
    const [role] = await libraryProfiles();
    await db
      .update(schema.profiles)
      .set({ scope: ProfileScope.USER })
      .where(eq(schema.profiles.id, role.id));
    const r = await ensureLibraryRoleProfile();
    expect(r.status).toBe("exists");
    expect(r.message).toMatch(/left as it is/);
    await db
      .update(schema.profiles)
      .set({ scope: ProfileScope.SYSTEM })
      .where(eq(schema.profiles.id, role.id));
  });

  it("a pod holding a KIND slugged library keeps it and is told why", async () => {
    const [role] = await libraryProfiles();
    await db
      .update(schema.profiles)
      .set({ profileKind: "kind" })
      .where(
        and(
          eq(schema.profiles.id, role.id),
          eq(schema.profiles.slug, LIBRARY_ROLE_SLUG)
        )
      );
    const r = await ensureLibraryRoleProfile();
    expect(r.status).toBe("error");
    expect(r.error).toBe("library_slug_is_a_kind");
    expect(await libraryProfiles()).toHaveLength(1);
    const [still] = await libraryProfiles();
    expect(still.profileKind).toBe("kind");
  });
});
