/**
 * Libraries — the ONE read of "which libraries can this person search, and what
 * is in each" (Libraries design b6ad886c, P1–P2).
 *
 * A library is an entity wearing the `library` ROLE (`ensure-library-role.ts`,
 * `@synap/database`): its facet says the item kind, where the items live, the
 * engine and the licence; its body is the library card. Discovery
 * (`find`'s `libraries` catalog, `ask`'s pointer, `discover.ts`) and the
 * search door (`search.ts`) all read libraries HERE, so they cannot disagree
 * about what a library is or who may see it.
 *
 * Floors, the same as `find`'s entities catalog (`find-objects.ts`):
 *   - the entity: `ownerPrivateVisibleWhere` (owner or member), the calling
 *     key's grant (`grantReadPredicate(entities)`) and the listing rule
 *     (`listableEntityWhere`: no probe or demo rows);
 *   - the facet: the canonical facet lens (`loadFacetRowsBatch` +
 *     `resolveFacetVisibilityScope`, the key's spaces included). An entity
 *     whose `library` facet the viewer cannot see is not a library to them.
 *
 * The person's PERSONAL library (founder D1, 30 Nov 2026: "kept links could be
 * kept as personal library") is a library too: the links, files and pages they
 * kept (`documents` with `metadata.importItem`, `services/library/`). It keeps
 * its own tables and wire names (`library_groups`, the ask `library` lane,
 * `synap_organize_library`); here it is only COUNTED, under the key's grant on
 * documents, so discovery lists it beside the others.
 */
import {
  and,
  count,
  db,
  desc,
  documents,
  drizzleSql,
  entities,
  entityFacets,
  eq,
  exists,
  inArray,
  isNull,
  listableEntityWhere,
  loadFacetRowsBatch,
  profiles,
  relations,
  LIBRARY_DEFAULT_POD_ENGINE,
  LIBRARY_ITEM_RELATION,
  LIBRARY_ROLE_SLUG,
  LIBRARY_STORAGES,
  type LibraryStorage,
  type SQL,
  liveRelationWhere,
} from "@synap/database";
import { ownerPrivateVisibleWhere } from "../../utils/user-visible-where.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import { grantReadPredicate } from "../../access/grant-read.js";
import { openLink } from "../../utils/deep-links.js";
import { libraryItemsWhere } from "../library/read-model.js";

/** The MCP door that searches a library. */
export const SEARCH_LIBRARY_TOOL = "synap_search_library";

/** The id the Personal library answers to in `synap_search_library`. */
export const PERSONAL_LIBRARY_ID = "personal";

/** Its name. Product copy for agents and the find row, not a domain token. */
export const PERSONAL_LIBRARY_TITLE = "Personal library";

/** Libraries one read returns at most (a pod holds a handful, not thousands). */
export const LIBRARIES_READ_CAP = 50;

/** A preview line is a line, not a body. */
const PREVIEW_MAX = 200;

/** One library as every door reads it. */
export interface LibraryRow {
  id: string;
  title: string;
  /** The host entity's own kind (a content-asset, a brand…). */
  hostKind: string;
  workspaceId: string | null;
  /** The card's first words (the entity preview), one line. */
  preview: string | null;
  /** The card: the host entity's body document, when it has one. */
  cardDocumentId: string | null;
  /** The kind of the items (`itemKind` on the role). `null` = undeclared. */
  itemKind: string | null;
  storage: LibraryStorage;
  location: string | null;
  engine: string;
  searchVerb: string | null;
  /** The WRITE recipe that adds a file to a computer library (`addVerb`). */
  addVerb: string | null;
  filterFields: string[];
  licence: string | null;
  licensee: string | null;
  restrictions: string | null;
  /** What the role DECLARES (an engine's count); see `countLibraryItems`. */
  declaredItemCount: number | null;
  indexedAt: string | null;
  cardBuiltAt: string | null;
  open: string;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function oneLine(text: string | null | undefined): string | null {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  if (!line) return null;
  return line.length > PREVIEW_MAX
    ? `${line.slice(0, PREVIEW_MAX - 1)}…`
    : line;
}

/** The role's facet properties, read leniently (a person may have left any out). */
export function libraryFacts(
  props: Record<string, unknown>
): Pick<
  LibraryRow,
  | "itemKind"
  | "storage"
  | "location"
  | "engine"
  | "searchVerb"
  | "addVerb"
  | "filterFields"
  | "licence"
  | "licensee"
  | "restrictions"
  | "declaredItemCount"
  | "indexedAt"
  | "cardBuiltAt"
> {
  const storageRaw = str(props.storage);
  // A library that names no storage holds its items in the pod (the design's
  // default), and the pod's own text engine searches them.
  const storage: LibraryStorage = (
    LIBRARY_STORAGES as readonly string[]
  ).includes(storageRaw ?? "")
    ? (storageRaw as LibraryStorage)
    : "pod";
  const declared = Number(props.itemCount);
  return {
    itemKind: str(props.itemKind),
    storage,
    location: str(props.location),
    engine:
      str(props.engine) ??
      (storage === "pod" ? LIBRARY_DEFAULT_POD_ENGINE : "unknown"),
    searchVerb: str(props.searchVerb),
    addVerb: str(props.addVerb),
    filterFields: Array.isArray(props.filterFields)
      ? props.filterFields.filter(
          (f): f is string => typeof f === "string" && f.trim() !== ""
        )
      : [],
    licence: str(props.licence),
    licensee: str(props.licensee),
    restrictions: str(props.restrictions),
    declaredItemCount:
      props.itemCount !== undefined &&
      props.itemCount !== null &&
      Number.isFinite(declared)
        ? declared
        : null,
    indexedAt: str(props.indexedAt),
    cardBuiltAt: str(props.cardBuiltAt),
  };
}

/** The entities the viewer may read, by the same floor as find's entities. */
function readableEntityWhere(userId: string): SQL {
  return and(
    isNull(entities.deletedAt),
    ownerPrivateVisibleWhere(entities.workspaceId, entities.userId, userId),
    grantReadPredicate(entities),
    listableEntityWhere()
  )!;
}

/** "This entity wears a live `library` facet" (visibility is checked after). */
function wearsLibraryRole(): SQL {
  return exists(
    db
      .select({ one: drizzleSql`1` })
      .from(entityFacets)
      .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
      .where(
        and(
          eq(entityFacets.entityId, entities.id),
          isNull(entityFacets.deletedAt),
          eq(profiles.slug, LIBRARY_ROLE_SLUG),
          eq(profiles.profileKind, "role")
        )
      )
  );
}

export interface ReadLibrariesInput {
  userId: string;
  /** Only these library ids. */
  ids?: readonly string[];
  /** Only libraries whose items are one of these kinds. */
  itemKinds?: readonly string[];
}

/**
 * The libraries the viewer can read, newest first, at most
 * {@link LIBRARIES_READ_CAP}. A read that fails THROWS: a caller reports it,
 * never folds it into "no library".
 */
export async function readLibraries(
  input: ReadLibrariesInput
): Promise<LibraryRow[]> {
  if (input.ids && input.ids.length === 0) return [];
  const hosts = await db
    .select({
      id: entities.id,
      title: entities.title,
      type: entities.type,
      preview: entities.preview,
      workspaceId: entities.workspaceId,
      documentId: entities.documentId,
    })
    .from(entities)
    .where(
      and(
        readableEntityWhere(input.userId),
        wearsLibraryRole(),
        input.ids ? inArray(entities.id, [...input.ids]) : undefined
      )
    )
    .orderBy(desc(entities.updatedAt))
    .limit(LIBRARIES_READ_CAP);
  if (hosts.length === 0) return [];

  const facets = await loadFacetRowsBatch(
    db,
    hosts.map((h) => h.id),
    await resolveFacetVisibilityScope(input.userId)
  );
  const kinds = input.itemKinds ? new Set(input.itemKinds) : null;
  const out: LibraryRow[] = [];
  for (const h of hosts) {
    const facet = facets.get(h.id)?.find((f) => f.slug === LIBRARY_ROLE_SLUG);
    // The viewer reads the entity but not its library hat: not a library to them.
    if (!facet) continue;
    const facts = libraryFacts(facet.properties);
    if (kinds && (!facts.itemKind || !kinds.has(facts.itemKind))) continue;
    out.push({
      id: h.id,
      title: h.title?.trim() || "Untitled library",
      hostKind: h.type,
      workspaceId: h.workspaceId ?? null,
      preview: oneLine(h.preview),
      cardDocumentId: h.documentId ?? null,
      ...facts,
      open: openLink(h.id),
    });
  }
  return out;
}

/**
 * The SQL "this entity is an item of library `libraryId`": an entity
 * `part_of` it. The item kind is checked by the caller (it may be undeclared).
 */
export function libraryItemWhere(libraryId: string): SQL {
  return exists(
    db
      .select({ one: drizzleSql`1` })
      .from(relations)
      .where(
        and(
          eq(relations.sourceEntityId, entities.id),
          eq(relations.targetEntityId, libraryId),
          eq(relations.type, LIBRARY_ITEM_RELATION),
          liveRelationWhere()
        )
      )
  );
}

/** The SQL floor every library item is read through (the entity floor). */
export function readableItemWhere(userId: string): SQL {
  return readableEntityWhere(userId);
}

/**
 * How many items the viewer can read in each POD-stored library (entities
 * `part_of` it, of its item kind when declared). A library stored elsewhere
 * answers with what its role declares (its engine's count), never a pod count.
 */
export async function countLibraryItems(
  userId: string,
  libraries: readonly LibraryRow[]
): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  const pod = libraries.filter((l) => l.storage === "pod");
  for (const l of libraries) {
    if (l.storage !== "pod") out.set(l.id, l.declaredItemCount);
  }
  if (pod.length === 0) return out;
  const rows = await db
    .select({
      libraryId: relations.targetEntityId,
      type: entities.type,
      n: count(),
    })
    .from(relations)
    .innerJoin(entities, eq(entities.id, relations.sourceEntityId))
    .where(
      and(
        eq(relations.type, LIBRARY_ITEM_RELATION),
        inArray(
          relations.targetEntityId,
          pod.map((l) => l.id)
        ),
        readableEntityWhere(userId),
        liveRelationWhere()
      )
    )
    .groupBy(relations.targetEntityId, entities.type);
  for (const l of pod) {
    const n = rows
      .filter(
        (r) =>
          r.libraryId === l.id && (l.itemKind === null || r.type === l.itemKind)
      )
      .reduce((sum, r) => sum + Number(r.n), 0);
    out.set(l.id, n);
  }
  return out;
}

/** The Personal library as discovery lists it. */
export interface PersonalLibrary {
  id: typeof PERSONAL_LIBRARY_ID;
  title: string;
  /** Kept items the viewer (or the calling key) can read. */
  itemCount: number;
}

/**
 * The viewer's Personal library, or `null` when the calling key's grant does
 * not reach the documents it is made of (then it is not this key's to list).
 * A person always has one, even empty.
 */
export async function readPersonalLibrary(
  userId: string
): Promise<PersonalLibrary | null> {
  const grant = grantReadPredicate(documents);
  const [row] = await db
    .select({ n: count() })
    .from(documents)
    .where(and(libraryItemsWhere(userId), grant));
  const itemCount = Number(row?.n ?? 0);
  // Under a grant the count cannot tell "kept nothing" from "may read
  // nothing": a bounded key is shown the Personal library only when it reads
  // something in it.
  if (grant && itemCount === 0) return null;
  return {
    id: PERSONAL_LIBRARY_ID,
    title: PERSONAL_LIBRARY_TITLE,
    itemCount,
  };
}
