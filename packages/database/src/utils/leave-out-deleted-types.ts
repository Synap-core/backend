/**
 * The FIRST INSTALL of a template on a pod where a person deleted a type it
 * uses: what is installed instead, what to say, and what the space's record
 * keeps (`settings.templateGiven`: unsure, so an update asks).
 *
 * Read before the first write, by every door that installs: the creation of a
 * space, an extension put on one, a template put on an existing space, and the
 * preflight. Which types are gone is `resolveProfileForApply`'s answer (a
 * `conflict` carrying `retired`), and what shows a type is the update's own
 * reading (`typesOfView`, `menuItemType`), so a first install and an update
 * leave out the same things. A `conflict` between a kind and a role is not
 * this: it still stops the install.
 */
import { and, eq, inArray, or } from "drizzle-orm";
import { ProfileRepository } from "../repositories/profile-repository.js";
import { profiles, ProfileScope } from "../schema/profiles.js";
import { workspaceMembers } from "../schema/workspaces.js";
import type { WorkspaceDefinitionInput } from "./create-workspace-from-definition.js";
import { normalizeProfileScope } from "./normalize-profile-scope.js";
import { membershipHolderIds } from "./owner-person.js";
import {
  homeTileKey,
  menuItemType,
  templateKindName,
  templateLinkKey,
  templateLinkWords,
  templateMenuKey,
  typesOfView,
} from "./reconcile-workspace-from-definition.js";
import {
  DELETED_BY_A_PERSON,
  readProfileRetirement,
  resolveProfileForApply,
} from "./resolve-profile-for-apply.js";
import { seedRefAliasIndex } from "./seed-refs.js";
import { declaredTargetSlugs } from "./resolve-property-target-profiles.js";
import { recordTemplateGiven, templateItemKey } from "./template-given.js";

type Db = ConstructorParameters<typeof ProfileRepository>[0];

/** What a door hands on, for the layer that comes after the types. */
export interface LeftOutItems {
  types: string[];
  known: string[];
  keys: string[];
}

export interface LeftOutOfInstall<
  T extends WorkspaceDefinitionInput = WorkspaceDefinitionInput,
> {
  /** What installs: the definition without the types and what shows them. */
  definition: T;
  /** The types, by slug. Empty: nothing is left out. */
  types: ReadonlySet<string>;
  /** Those of them this person may be told of. */
  known: ReadonlySet<string>;
  /** One line per type, for the person who installs. */
  lines: string[];
  /** What the record lists as unsure. */
  keys: string[];
}

/** Keys under which a rule or a tile names a type. */
const NAMES_A_TYPE = /(profile|profileslugs?|entitytype)$/i;

/** Does a rule or a tile, at any depth, name one of these types? */
function namesType(value: unknown, types: ReadonlySet<string>): boolean {
  if (Array.isArray(value)) return value.some((v) => namesType(v, types));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, v]) =>
    NAMES_A_TYPE.test(key) &&
    [v].flat().some((one) => typeof one === "string" && types.has(one))
      ? true
      : namesType(v, types)
  );
}

/**
 * The automations of a template (they come after the types), without those
 * that name one of `types`.
 */
export function withoutAutomationsOn<T extends { key?: string; name: string }>(
  automations: readonly T[],
  types: ReadonlySet<string>
): { kept: T[]; keys: string[]; names: string[] } {
  const out = automations.filter((a) => types.size > 0 && namesType(a, types));
  return {
    kept: automations.filter((a) => !out.includes(a)),
    keys: out.map((a) => templateItemKey.automation(a)),
    names: out.map((a) => a.name),
  };
}

/** Could this person see the type before it was deleted? */
async function knew(
  db: Db,
  type: {
    id: string;
    scope: string;
    userId: string | null;
    workspaceId: string | null;
  },
  userId: string
): Promise<boolean> {
  if (type.scope === ProfileScope.SYSTEM || type.userId === userId) return true;
  const spaces = [
    ...(type.workspaceId ? [type.workspaceId] : []),
    ...(await new ProfileRepository(db).getGrantedWorkspaces(type.id)),
  ];
  if (spaces.length === 0) return false;
  const [member] = await db
    .select({ id: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(
      and(
        inArray(workspaceMembers.userId, membershipHolderIds(userId)),
        inArray(workspaceMembers.workspaceId, spaces)
      )
    )
    .limit(1);
  return !!member;
}

/**
 * The deleted types of these slugs that stand in the way here: the pod's own
 * and this space's. One another space kept to itself is no concern of this one.
 */
const deletedTypesOf = async (
  db: Db,
  slugs: readonly string[],
  workspaceId: string
) =>
  (
    await db
      .select({
        id: profiles.id,
        slug: profiles.slug,
        scope: profiles.scope,
        userId: profiles.userId,
        workspaceId: profiles.workspaceId,
        uiHints: profiles.uiHints,
      })
      .from(profiles)
      .where(
        and(
          inArray(profiles.slug, [...slugs]),
          eq(profiles.isActive, false),
          or(
            inArray(profiles.scope, [ProfileScope.SHARED, ProfileScope.SYSTEM]),
            eq(profiles.workspaceId, workspaceId)
          )
        )
      )
  ).filter((p) => readProfileRetirement(p));

const deletedByAPerson = async (db: Db, slug: string, workspaceId: string) =>
  (await deletedTypesOf(db, [slug], workspaceId)).filter(
    (p) => readProfileRetirement(p)?.reason === DELETED_BY_A_PERSON
  );

/**
 * The deleted type a yes of this person would bring back. Of two of one name,
 * the one they could see; none when they saw neither.
 */
export async function restorableType(
  db: Db,
  slug: string,
  workspaceId: string,
  userId: string
): Promise<string | null> {
  for (const type of await deletedByAPerson(db, slug, workspaceId))
    if (await knew(db, type, userId)) return type.id;
  return null;
}

/** Bring it back, for the spaces that used it and no other. */
export async function restoreDeletedType(
  db: Db,
  slug: string,
  workspaceId: string,
  userId: string
): Promise<void> {
  const id = await restorableType(db, slug, workspaceId, userId);
  if (id) await new ProfileRepository(db).reactivate(id);
}

interface DeletedTypesAsked<T extends WorkspaceDefinitionInput> {
  definition: T;
  workspaceId: string;
  /** Who reads what comes of it. */
  userId: string;
}

/** The types of a template that are deleted here, and which of them are news. */
async function deletedTypesIn(
  db: Db,
  input: DeletedTypesAsked<WorkspaceDefinitionInput>
): Promise<{ types: Set<string>; unknown: Set<string> }> {
  const { definition, workspaceId, userId } = input;
  const nothing = { types: new Set<string>(), unknown: new Set<string>() };
  const declared = new Map(
    (definition.profiles ?? []).map((p) => [p.slug, p] as const)
  );
  const seeds = definition.suggestedEntities ?? definition.seedEntities ?? [];
  const used = new Set([
    ...declared.keys(),
    ...(definition.views ?? []).flatMap(typesOfView),
    ...(definition.entityLinks ?? []).flatMap((l) => [
      l.sourceProfileSlug,
      l.targetProfileSlug,
    ]),
    ...seeds.map((s) => s.profileSlug),
  ]);
  if (used.size === 0) return nothing;
  const deleted = await deletedTypesOf(db, [...used], workspaceId);
  if (deleted.length === 0) return nothing;

  const repo = new ProfileRepository(db);
  const types = new Set<string>();
  for (const slug of new Set(deleted.map((p) => p.slug))) {
    const type = declared.get(slug);
    const { conflict } = await resolveProfileForApply(repo, {
      slug,
      // Not declared: a kind the pod itself has.
      declaredScope: type
        ? normalizeProfileScope(type.scope)
        : ProfileScope.SYSTEM,
      declaredKind: type?.profileKind,
      workspaceId,
      actorUserId: userId,
      dryRun: true,
    });
    if (conflict?.retired) types.add(slug);
  }
  const unknown = new Set(types);
  for (const type of deleted)
    if (unknown.has(type.slug) && (await knew(db, type, userId)))
      unknown.delete(type.slug);
  return { types, unknown };
}

/** One they could never see: that it was here is not theirs to learn. */
const unknownLines = (unknown: ReadonlySet<string>): string[] =>
  unknown.size === 0
    ? []
    : [
        `${unknown.size === 1 ? "a type" : `${unknown.size} types`} this pod does not offer here`,
      ];

const keysOf = (types: ReadonlySet<string>, uses: { keys: string[] }) => [
  ...[...types].map((s) => templateItemKey.kind(s)),
  ...uses.keys,
];

export async function leaveOutDeletedTypes<T extends WorkspaceDefinitionInput>(
  db: Db,
  input: DeletedTypesAsked<T>
): Promise<LeftOutOfInstall<T>> {
  const { definition } = input;
  const { types, unknown } = await deletedTypesIn(db, input);
  const known = new Set([...types].filter((slug) => !unknown.has(slug)));
  if (types.size === 0)
    return { definition, types, known, lines: [], keys: [] };
  const uses = usesOfTypes(definition, types);
  return {
    definition: withoutPointersTo(uses.without, unknown),
    types,
    known,
    lines: [
      ...[...known].map((slug) => {
        const names = uses.namesOf(slug);
        return `"${templateKindName(definition, slug)}"${names.length ? ` and what uses it (${names.join(", ")})` : ""}: it was removed on this pod`;
      }),
      ...unknownLines(unknown),
    ],
    keys: keysOf(types, uses),
  };
}

/**
 * For a pass over an existing space: the template without the deleted types
 * its reader could never see, so that nothing the pass answers names one.
 */
export async function leaveOutUnknownTypes<T extends WorkspaceDefinitionInput>(
  db: Db,
  input: DeletedTypesAsked<T>
): Promise<Pick<LeftOutOfInstall<T>, "definition" | "lines" | "keys">> {
  const { definition } = input;
  const { unknown } = await deletedTypesIn(db, input);
  if (unknown.size === 0) return { definition, lines: [], keys: [] };
  const uses = usesOfTypes(definition, unknown);
  return {
    definition: withoutPointersTo(uses.without, unknown),
    lines: unknownLines(unknown),
    keys: keysOf(unknown, uses),
  };
}

/** The fields that stay, without the type they would point to. */
function withoutPointersTo<T extends WorkspaceDefinitionInput>(
  definition: T,
  types: ReadonlySet<string>
): T {
  if (types.size === 0) return definition;
  return {
    ...definition,
    profiles: definition.profiles?.map((p) => ({
      ...p,
      ...(p.properties
        ? {
            properties: p.properties.map((f) => {
              // A deleted type leaves the field's targets; the field keeps
              // pointing at the rest (the first left becomes the first).
              const all = declaredTargetSlugs(f);
              const kept = all.filter((t) => !types.has(t));
              if (kept.length === all.length) return f;
              return {
                ...f,
                targetProfileSlug: kept[0],
                ...(f.targetProfileSlugs !== undefined
                  ? { targetProfileSlugs: kept.length > 1 ? kept : undefined }
                  : {}),
              };
            }),
          }
        : {}),
    })),
  };
}

/** What of a template shows one of these types, and the template without it. */
export function usesOfTypes<T extends WorkspaceDefinitionInput>(
  definition: T,
  types: ReadonlySet<string>
): {
  without: T;
  /** Where the record keeps each. */
  keys: string[];
  /** In words, for one of the types. */
  namesOf: (slug: string) => string[];
} {
  const seeds = definition.suggestedEntities ?? definition.seedEntities ?? [];
  const viewName = (v: { name?: string; displayName?: string }) =>
    v.name ?? v.displayName ?? "";
  const viewsOut = (definition.views ?? []).filter((v) =>
    typesOfView(v).some((s) => types.has(s))
  );
  const viewOut = (ref: { viewName?: string; viewSlug?: string }) =>
    viewsOut.some(
      (v) =>
        (!!ref.viewSlug && v.slug === ref.viewSlug) ||
        (!!ref.viewName && viewName(v) === ref.viewName)
    );
  const linksOut = (definition.entityLinks ?? []).filter(
    (l) => types.has(l.sourceProfileSlug) || types.has(l.targetProfileSlug)
  );
  const seedsOut = seeds.filter((s) => types.has(s.profileSlug));
  const tilesOut = (definition.bentoLayout ?? []).filter((b) =>
    namesType(b.config, types)
  );
  const blocksOut = (definition.bentoViewBlocks ?? []).filter(viewOut);
  const layout = definition.layoutConfig;
  const menuOut = (layout?.sidebarItems ?? []).filter(
    (i) =>
      types.has(menuItemType(i) ?? "") ||
      (i.kind === "view" && !i.viewId && viewOut(i)) ||
      (i.surface?.kind === "view" && !i.surface.viewId && viewOut(i.surface))
  );
  const start = layout?.primarySurface;
  const startOut =
    !!start && start.kind === "view" && !("viewId" in start) && viewOut(start);
  // A page Home stays; only its fallback view goes when that view is left out.
  const fallbackOut =
    start?.kind === "document" && !!start.fallback && viewOut(start.fallback);

  const aliases = seedRefAliasIndex(seeds);
  const refsOut = new Set(seedsOut.flatMap((s) => [...aliases(s)]));
  const without = <I>(all: I[] | undefined, out: readonly I[]) =>
    all?.filter((i) => !out.includes(i));
  const keptSeeds = seeds
    .filter((s) => !seedsOut.includes(s))
    .map((s) =>
      // A value that points to a record left out points to nothing.
      s.properties
        ? {
            ...s,
            properties: Object.fromEntries(
              Object.entries(s.properties).filter(
                ([, v]) =>
                  !(
                    typeof v === "string" &&
                    v.startsWith("ref:") &&
                    refsOut.has(v.slice(4))
                  )
              )
            ),
          }
        : s
    );
  const { primarySurface: _start, ...layoutRest } = layout ?? {};
  const withoutTypes = {
    ...definition,
    profiles: definition.profiles?.filter((p) => !types.has(p.slug)),
    views: without(definition.views, viewsOut),
    entityLinks: without(definition.entityLinks, linksOut),
    bentoLayout: without(definition.bentoLayout, tilesOut),
    bentoViewBlocks: without(definition.bentoViewBlocks, blocksOut),
    ...(definition.suggestedEntities ? { suggestedEntities: keptSeeds } : {}),
    ...(definition.seedEntities ? { seedEntities: keptSeeds } : {}),
    suggestedRelations: definition.suggestedRelations?.filter(
      (r) => !refsOut.has(r.sourceRef) && !refsOut.has(r.targetRef)
    ),
    ...(layout
      ? {
          layoutConfig: {
            ...(startOut ? layoutRest : layout),
            ...(fallbackOut && start?.kind === "document"
              ? { primarySurface: { ...start, fallback: undefined } }
              : {}),
            ...(layout.sidebarItems
              ? { sidebarItems: without(layout.sidebarItems, menuOut) }
              : {}),
          },
        }
      : {}),
  } as T;

  const namesOf = (slug: string): string[] => {
    const only = new Set([slug]);
    const views = viewsOut.filter((v) => typesOfView(v).includes(slug));
    const shown = new Set(views.map(viewName));
    return [
      ...views.map((v) => `View "${viewName(v)}"`),
      ...linksOut
        .filter(
          (l) => l.sourceProfileSlug === slug || l.targetProfileSlug === slug
        )
        .map((l) => `Link ${templateLinkWords(definition, l)}`),
      ...seedsOut
        .filter((s) => s.profileSlug === slug)
        .map((s) => `Starting record "${s.title}"`),
      ...tilesOut
        .filter((b) => namesType(b.config, only))
        .map((b) => {
          const c = (b.config ?? {}) as { title?: unknown; label?: unknown };
          return `Home block "${String(c.title ?? c.label ?? b.widgetType)}"`;
        }),
      ...blocksOut
        .filter((b) => shown.has(nameOfBlock(definition, b)))
        .map((b) => `Home block "${nameOfBlock(definition, b)}"`),
      ...menuOut
        .filter(
          (i) =>
            menuItemType(i) === slug ||
            shown.has(i.viewName ?? i.surface?.viewName ?? "")
        )
        .map((i) => `Menu item "${i.label ?? i.viewName ?? i.profileSlug}"`),
    ];
  };
  return {
    without: withoutTypes,
    namesOf,
    keys: [
      // A bento or a flow is not recorded (`template-given.ts`).
      ...viewsOut
        .filter((v) => v.type !== "bento" && v.type !== "flow")
        .map((v) => templateItemKey.view(viewName(v))),
      ...linksOut.map((l) => templateItemKey.link(templateLinkKey(l))),
      ...seedsOut.map((s) => templateItemKey.seed(s)),
      ...tilesOut.map((b) =>
        templateItemKey.home(
          homeTileKey({ ...b, kind: "widget", config: b.config ?? {} })
        )
      ),
      ...blocksOut.map((b) =>
        templateItemKey.homeView(nameOfBlock(definition, b))
      ),
      ...menuOut.map((i) => templateMenuKey(i as never)),
    ],
  };
}

export const leftOutItems = (
  leftOut: LeftOutOfInstall | undefined
): { leftOut?: LeftOutItems } =>
  leftOut?.types.size
    ? {
        leftOut: {
          types: [...leftOut.types],
          known: [...leftOut.known],
          keys: leftOut.keys,
        },
      }
    : {};

/** After a first install over an existing space: said, and on its record. */
export async function sayLeftOut(
  db: Db,
  input: {
    report: { notAdded: string[] };
    leftOut: LeftOutOfInstall;
    workspaceId: string;
    packageSlug: string | undefined;
  }
): Promise<void> {
  const { report, leftOut, workspaceId, packageSlug } = input;
  if (leftOut.types.size === 0) return;
  report.notAdded.push(...leftOut.lines);
  if (packageSlug)
    await recordTemplateGiven(db, {
      workspaceId,
      packageSlug,
      seen: {
        held: {},
        added: {},
        left: {},
        views: [],
        passedOver: leftOut.keys,
      },
    });
}

/** What the template calls the view a Home block shows. */
function nameOfBlock(
  definition: WorkspaceDefinitionInput,
  block: { viewName?: string; viewSlug?: string }
): string {
  const view = definition.views?.find(
    (v) => !!block.viewSlug && v.slug === block.viewSlug
  );
  return view?.name ?? view?.displayName ?? block.viewName ?? "";
}
