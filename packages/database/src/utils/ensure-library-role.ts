/**
 * The `library` ROLE — a hat any entity wears to become a library (Libraries
 * design b6ad886c, founder decision D2, 30 Nov 2026).
 *
 * A library is a set of items of ONE kind, stored in ONE place, searched by
 * ONE engine and described by ONE card. Nothing new stores it: the library is
 * an entity (the Ocular content-asset, a brand, a snippet folder) wearing this
 * role, its items are entities `part_of` it (pod storage) or rows of an index
 * that lives beside the files (computer or provider storage), and its BODY is
 * the library card an agent reads before it searches (skill
 * `system/synap/libraries`). The door that searches one is MCP
 * `synap_search_library` (`services/libraries/search.ts`).
 *
 * The role's fields are the library's facts, declared once here:
 *   itemKind      the kind (profile slug) of its items
 *   storage       pod | computer | provider: where the items live
 *   location      where the files are (`<computer>:/data/…`), empty for the pod
 *   engine        text (the pod's own vectors) | structured | a recipe key
 *   searchVerb    the verb or recipe that answers for a computer/provider one
 *   addVerb       the WRITE recipe that adds a file to a computer one
 *   filterFields  the item fields a search may filter on
 *   licence, licensee, restrictions   what the licence allows
 *   itemCount, indexedAt, cardBuiltAt what the engine last measured
 *
 * NOT a kind: `applicableKinds` is empty (any kind wears it, extend-first),
 * and the role keeps no lifecycle. A pod that already holds a KIND slugged
 * `library` keeps it: the role is not seeded there and the result says why
 * (one slug names one thing). A `library` role a person defined before this
 * seed is left exactly as it is.
 *
 * The fields are PROFILE-SCOPED defs (the `snippet` precedent,
 * `ensure-system-profiles.ts`): generic slugs like `location` or `engine` are
 * never the shared global defs, whose type a template may already have set.
 * They are converged on every boot. Not the person's "Personal library" (the
 * links and files they kept, `library_groups`, the ask `library` lane): that
 * one is a library too, listed beside these by discovery, but it keeps its own
 * tables and wire names.
 *
 * Idempotent: safe to call on every boot (apps/api startup-hooks.ts).
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "../client-pg.js";
import { profiles } from "../schema/profiles.js";
import {
  PropertyDefRepository,
  ProfileRepository,
  ProfilePropertyRepository,
  PropertyValueType,
  ProfileScope,
} from "../index.js";
import type { EnsureSystemProfilesResult } from "./ensure-system-profiles.js";

/** The role's slug. One slug names one thing: never a kind of this name. */
export const LIBRARY_ROLE_SLUG = "library";

/** Where a library's items live. */
export const LIBRARY_STORAGES = ["pod", "computer", "provider"] as const;
export type LibraryStorage = (typeof LIBRARY_STORAGES)[number];

/** The engine a pod-stored library uses when its role names none. */
export const LIBRARY_DEFAULT_POD_ENGINE = "text";

/** The relation slug from an item to the library it belongs to. */
export const LIBRARY_ITEM_RELATION = "part_of";

/**
 * The role's fields, in display order. A function, not a module constant: it
 * reads `PropertyValueType` from the barrel, which is still undefined at
 * import time under a test that mocks `../index.js` (the snippet precedent).
 */
export function libraryRoleFieldDefs() {
  return [
    {
      slug: "itemKind",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 200 },
      uiHints: {
        label: "Item kind",
        inputType: "text",
        helpText:
          "The kind of thing the library holds (its slug: content-asset, snippet, brand-asset…). Its fields are the values a search filters on.",
      },
    },
    {
      slug: "storage",
      valueType: PropertyValueType.STRING,
      constraints: { enum: [...LIBRARY_STORAGES] },
      uiHints: {
        label: "Stored on",
        inputType: "select",
        helpText:
          "pod: every item is an entity part_of this library. computer: the files and their index stay on a computer. provider: an outside service holds them.",
      },
    },
    {
      slug: "location",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 1000 },
      uiHints: {
        label: "Location",
        inputType: "text",
        helpText:
          "Where the files are, e.g. studio-mac:/data/media-library/sfx. Empty for the pod.",
      },
    },
    {
      slug: "engine",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 200 },
      uiHints: {
        label: "Search engine",
        inputType: "text",
        helpText:
          "text (the pod's own text and meaning search), structured (filters only), or the key of the recipe that searches the files.",
      },
    },
    {
      slug: "searchVerb",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 200 },
      uiHints: {
        label: "Search verb",
        inputType: "text",
        helpText:
          "The verb or recipe that answers a search when the items are not in the pod.",
      },
    },
    {
      slug: "addVerb",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 200 },
      uiHints: {
        label: "Add recipe",
        inputType: "text",
        helpText:
          "The recipe that adds a file to the library when its items are on a computer (default library-add).",
      },
    },
    {
      slug: "filterFields",
      valueType: PropertyValueType.ARRAY,
      constraints: {},
      uiHints: {
        label: "Filter fields",
        inputType: "tags",
        itemValueType: "string",
        helpText: "The item fields a search may filter on.",
      },
    },
    {
      slug: "licence",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 2000 },
      uiHints: { label: "Licence", inputType: "textarea" },
    },
    {
      slug: "licensee",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 200 },
      uiHints: { label: "Licensee", inputType: "text" },
    },
    {
      slug: "restrictions",
      valueType: PropertyValueType.STRING,
      constraints: { maxLength: 2000 },
      uiHints: {
        label: "Restrictions",
        inputType: "textarea",
        helpText: "What the licence forbids, e.g. no redistribution of files.",
      },
    },
    {
      slug: "itemCount",
      valueType: PropertyValueType.NUMBER,
      constraints: {},
      uiHints: { label: "Items", inputType: "number" },
    },
    {
      slug: "indexedAt",
      valueType: PropertyValueType.DATE,
      constraints: {},
      uiHints: { label: "Indexed", inputType: "date", includeTime: true },
    },
    {
      slug: "cardBuiltAt",
      valueType: PropertyValueType.DATE,
      constraints: {},
      uiHints: { label: "Card built", inputType: "date", includeTime: true },
    },
  ] as const;
}

/** The role's field slugs, in display order. */
export const LIBRARY_ROLE_FIELDS = [
  "itemKind",
  "storage",
  "location",
  "engine",
  "searchVerb",
  "addVerb",
  "filterFields",
  "licence",
  "licensee",
  "restrictions",
  "itemCount",
  "indexedAt",
  "cardBuiltAt",
] as const;

/** Key-order-free JSON, to compare a stored jsonb value with the seed's. */
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([x], [y]) => x.localeCompare(y))
        .map(([k, val]) => [k, sortKeys(val)])
    );
  }
  return v;
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));

/**
 * Seed the `library` role and converge its fields. See the module header.
 */
export async function ensureLibraryRoleProfile(): Promise<EnsureSystemProfilesResult> {
  const db = await getDb();
  const profileRepo = new ProfileRepository(db);
  const propertyDefRepo = new PropertyDefRepository(db);
  const profilePropertyRepo = new ProfilePropertyRepository(db);

  let profilesCreated = 0;
  let propertiesCreated = 0;
  let linksCreated = 0;

  try {
    // Every live row of the slug, whatever its scope or lens: the repository's
    // `getBySlug` answers for one viewer, and a person's own `library` role
    // must be SEEN here, or the seed would mint a system twin beside it.
    const rows = await db
      .select()
      .from(profiles)
      .where(
        and(eq(profiles.slug, LIBRARY_ROLE_SLUG), eq(profiles.isActive, true))
      );
    const kindRow = rows.find((r) => r.profileKind !== "role");
    let profile = rows.find(
      (r) => r.profileKind === "role" && r.scope === ProfileScope.SYSTEM
    );
    if (kindRow) {
      return {
        status: "error",
        message: `A kind named "${LIBRARY_ROLE_SLUG}" exists on this pod, so the library role was not seeded (one slug names one thing).`,
        profilesCreated,
        propertiesCreated,
        linksCreated,
        error: "library_slug_is_a_kind",
      };
    }
    if (!profile && rows.length > 0) {
      // A person's own `library` role: theirs, left exactly as it is.
      return {
        status: "exists",
        message:
          "A library role defined on this pod already exists; left as it is",
        profilesCreated,
        propertiesCreated,
        linksCreated,
      };
    }
    if (!profile) {
      profile = await profileRepo.create({
        slug: LIBRARY_ROLE_SLUG,
        displayName: "Library",
        profileKind: "role",
        // Any kind may be a library (extend-first): no allowlist.
        scope: ProfileScope.SYSTEM,
        origin: "core",
        uiHints: {
          icon: "library",
          color: "#8B5CF6",
          description:
            "A set of items of one kind, stored in one place and searched by one door (synap_search_library). Its body is the library card: read it before you search.",
        },
      });
      profilesCreated = 1;
    }
    const profileId = profile.id;

    const defs = libraryRoleFieldDefs();
    const existingLinks = await profilePropertyRepo.getByProfile(profileId);
    for (const [order, def] of defs.entries()) {
      const scoped = await propertyDefRepo.getBySlug(def.slug, profileId, null);
      let defId: string;
      if (scoped?.profileId === profileId) {
        if (
          scoped.valueType !== def.valueType ||
          !same(scoped.constraints ?? {}, def.constraints) ||
          !same(scoped.uiHints ?? {}, def.uiHints)
        ) {
          await propertyDefRepo.update(scoped.id, {
            valueType: def.valueType,
            constraints: def.constraints as Record<string, unknown>,
            uiHints: def.uiHints,
          });
        }
        defId = scoped.id;
      } else {
        const created = await propertyDefRepo.create({
          slug: def.slug,
          valueType: def.valueType,
          constraints: def.constraints as Record<string, unknown>,
          uiHints: def.uiHints,
          profileId,
          workspaceId: null,
        });
        defId = created.id;
        propertiesCreated++;
      }
      const linked = existingLinks.find((l) => l.propertyDefId === defId);
      if (!linked || linked.displayOrder !== order) {
        await profilePropertyRepo.link({
          profileId,
          propertyDefId: defId,
          required: false,
          displayOrder: order,
        });
        if (!linked) linksCreated++;
      }
    }

    const total = profilesCreated + propertiesCreated + linksCreated;
    return {
      status: total > 0 ? "created" : "exists",
      message:
        total > 0
          ? `library role: created ${profilesCreated} profile, ${propertiesCreated} fields, ${linksCreated} links`
          : "library role already seeded",
      profilesCreated,
      propertiesCreated,
      linksCreated,
    };
  } catch (error: unknown) {
    return {
      status: "error",
      message: "Failed to ensure the library role",
      profilesCreated,
      propertiesCreated,
      linksCreated,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
