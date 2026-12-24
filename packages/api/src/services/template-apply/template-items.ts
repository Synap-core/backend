/**
 * What a template changed about an item the pod already HOLDS, and the person
 * decides: its names, an item it takes over from another template, one it no
 * longer ships (`template-item-moves.ts`). One read, one apply:
 *
 *   readSpaceTemplateItems  what waits on one space. The page's tick boxes, the
 *                           preview lines and the apply all come from it.
 *   assertItemChoices       every ticked id is still offered (or already done,
 *                           so a retry passes), checked before the first write.
 *   applyItemChoices        writes the ticked names and moves, before the
 *                           template's own apply runs. Nothing else on the pod
 *                           writes them. archiveItemChoices runs after it.
 *   itemsWaiting            what an apply nobody made choices for leaves: the
 *                           apply then stays unfinished, and the update offered.
 */

import { TRPCError } from "@trpc/server";
import {
  applyTemplateNames,
  db,
  eq,
  inArray,
  isUniqueViolation,
  ownKind,
  profiles,
  readTemplateNames,
  readTemplateState,
  rememberDeclinedItems,
  TemplateNameMovedError,
  WorkspaceIdentityConflictError,
  workspaces,
  type TemplateNameChange,
  type TemplateNamesSource,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import type { Context } from "../../types/context.js";
import type { PackageUpdateItemChoice } from "@synap-core/types/package-updates";

import { fieldList } from "../package-updates/space-update-preview-rows.js";
import {
  planItemMoves,
  planRemovedItems,
  takeOverItem,
  type RemovedTemplateItem,
  type TemplateItemDouble,
  type TemplateItemMove,
} from "./template-item-moves.js";

export interface TemplateItems {
  names: TemplateNameChange[];
  moves: TemplateItemMove[];
  removed: RemovedTemplateItem[];
  /** Views that cannot be moved: a second copy is made here. */
  doubles: TemplateItemDouble[];
  /** Ids of items that are already as the template says. */
  settled: string[];
  /** Items whose former names were not all read: their rename is not offered. */
  unread: string | null;
}

export interface SpaceTemplateItems {
  workspaceId: string;
  items: TemplateItems;
}

export async function readTemplateItems(input: {
  workspaceId: string;
  packageSlug: string | undefined;
  /** Layer 1's definition: the space's name, its kinds and views. */
  definition: TemplateNamesSource;
  /** Layer 2's playbooks. */
  playbooks: readonly unknown[] | undefined;
  /** The template's `removedItems`. */
  removedItems?: unknown;
  /** Who would take the changes: a move they may not make is said as such. */
  userId?: string;
}): Promise<TemplateItems> {
  const template = { ...input.definition, playbooks: input.playbooks };
  const { workspaceId, packageSlug } = input;
  // The template changed no name and moved nothing: nothing to ask, nothing to read.
  const renames = (v: unknown) => {
    const e = v as { formerNames?: unknown; movedFrom?: unknown } | null;
    return !!(e?.formerNames || e?.movedFrom);
  };
  const named =
    !!template.formerWorkspaceNames ||
    [template.profiles, template.views, template.playbooks].some((l) =>
      l?.some(renames)
    );
  const names = {
    changes: [] as TemplateNameChange[],
    settled: [] as string[],
    unread: null as string | null,
  };
  if (named) {
    Object.assign(
      names,
      await readTemplateNames(db, { workspaceId, packageSlug, template })
    );
  }
  const moved = await planItemMoves(
    {
      workspaceId,
      packageSlug,
      playbooks: input.playbooks,
      views: template.views,
    },
    input.userId
  );
  const gone =
    input.removedItems && packageSlug
      ? await planRemovedItems({
          workspaceId,
          packageSlug,
          removedItems: input.removedItems,
        })
      : { removed: [], settled: [] };
  return {
    names: names.changes,
    moves: moved.moves,
    removed: gone.removed,
    doubles: moved.doubles,
    settled: [...names.settled, ...moved.settled, ...gone.settled],
    unread: names.unread,
  };
}

/**
 * The two layers an update of `slug` applies on one space, as the apply reads
 * them: the catalog's definition (its shell removed when the space keeps its
 * own template), else `body`.
 */
export async function templateLayersFor(input: {
  slug: string;
  workspaceId: string;
  body?: Record<string, unknown>;
}): Promise<{
  overlay: boolean;
  layerOne: TemplateNamesSource & Record<string, unknown>;
  layerTwo: { playbooks?: unknown[]; removedItems?: unknown } & Record<
    string,
    unknown
  >;
}> {
  const { resolveWorkspaceTemplate } =
    await import("../capabilities/resolve-workspace-template.js");
  const { overlayDefinitionForIdentifiedBase } =
    await import("../compose-overlay.js");
  const [ws] = await db
    .select({
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
    })
    .from(workspaces)
    .where(eq(workspaces.id, input.workspaceId))
    .limit(1);
  const own = ws ? (readTemplateState(ws.settings, ws)?.slug ?? null) : null;
  const overlay = own !== null && own !== input.slug;
  const resolved = await resolveWorkspaceTemplate(input.slug);
  const declared = resolved?.workspaceDefinition ?? input.body ?? {};
  return {
    overlay,
    layerOne: (overlay
      ? overlayDefinitionForIdentifiedBase(declared as never)
      : declared) as never,
    layerTwo: (resolved?.packageDefinition ?? input.body ?? {}) as never,
  };
}

/** What waits on one space for the update of `slug`. */
export async function readSpaceTemplateItems(
  slug: string,
  workspaceId: string,
  userId: string
): Promise<SpaceTemplateItems> {
  const { layerOne, layerTwo } = await templateLayersFor({ slug, workspaceId });
  return {
    workspaceId,
    items: await readTemplateItems({
      workspaceId,
      packageSlug: slug,
      definition: layerOne,
      playbooks: layerTwo.playbooks,
      removedItems: layerTwo.removedItems,
      userId,
    }),
  };
}

type ListOf<K extends keyof TemplateItems> =
  TemplateItems[K] extends ReadonlyArray<infer T> ? T : never;

/**
 * The changes known to stay in one space, by the list that holds them: only
 * these are its owner's. A list, or an item, not said here is a pod admin's,
 * so a new kind of choice is never an owner's by default.
 */
const STAYS_IN_SPACE: {
  [K in keyof TemplateItems]?: (
    item: ListOf<K>,
    ownKinds: ReadonlySet<string>
  ) => boolean;
} = {
  names: (n, ownKinds) =>
    n.outcome !== "offered" ||
    n.what === "space" ||
    n.what === "view" ||
    n.what === "playbook" ||
    ownKinds.has(n.rowId),
  moves: () => true,
  removed: () => true,
  doubles: () => true,
};
/** Facts about the items, not changes a person takes. */
const NOT_CHOICES: ReadonlySet<string> = new Set<keyof TemplateItems>([
  "settled",
  "unread",
]);

/**
 * What the owner of one space may take of it: every change but what other
 * spaces read, or what lets more people in. Those are a pod admin's.
 */
export async function ownItems(
  items: TemplateItems,
  workspaceId: string
): Promise<{
  items: TemplateItems;
  /** Its lines. The kinds are said by the re-sync itself (`heldForAdmin`). */
  forAdmin: string[];
  /** The changes left to a pod admin, and nothing else. */
  shared: TemplateItems;
}> {
  const kinds = items.names.filter(
    (n) => n.what === "kind" && n.outcome === "offered"
  );
  const own = new Set(
    kinds.length === 0
      ? []
      : (
          await db
            .select({
              id: profiles.id,
              scope: profiles.scope,
              workspaceId: profiles.workspaceId,
              entityScope: profiles.entityScope,
            })
            .from(profiles)
            .where(
              inArray(
                profiles.id,
                kinds.map((k) => k.rowId)
              )
            )
        )
          .filter((k) => ownKind(k, workspaceId))
          .map((k) => k.id)
  );
  const mine: Record<string, unknown> = { ...items };
  const shared: Record<string, unknown> = { ...items, settled: [] };
  const forAdmin: string[] = [];
  for (const [list, all] of Object.entries(items)) {
    if (NOT_CHOICES.has(list) || !Array.isArray(all)) continue;
    const stays = STAYS_IN_SPACE[list as keyof TemplateItems] as
      ((item: unknown, ownKinds: ReadonlySet<string>) => boolean) | undefined;
    const theirs = all.filter((item) => !stays?.(item, own));
    mine[list] = all.filter((item) => !theirs.includes(item));
    shared[list] = theirs;
    forAdmin.push(...theirs.map(adminLine));
  }
  return {
    items: mine as unknown as TemplateItems,
    forAdmin,
    shared: shared as unknown as TemplateItems,
  };
}

/** One change left to a pod admin, as they read it. */
function adminLine(item: {
  from?: string;
  to?: string;
  label?: string;
}): string {
  if (item.label) return item.label;
  return item.from && item.to
    ? `Kind "${item.from}" becomes "${item.to}"`
    : "A change that reaches beyond this space";
}

const NOUN: Record<TemplateNameChange["what"], string> = {
  space: "Space",
  kind: "Kind",
  view: "View",
  playbook: "Playbook",
};

const noteOf = (sentences: string[]): { note?: string } =>
  sentences.length > 0
    ? { note: sentences.map((s) => s.replace(/\.$/, "")).join(". ") }
    : {};

/** What a move does beside moving the item, in the order it matters. */
function moveNotes(m: TemplateItemMove): string[] {
  const names = (list: string[]) => list.map((n) => `"${n}"`).join(", ");
  return [
    ...(m.brings.length > 0
      ? [`Its automations come too: ${names(m.brings)}`]
      : []),
    ...m.own
      .filter((a) => a.refused !== null)
      .map(
        (a) =>
          `Your automation "${a.name}" stays in ${m.fromSpaceName}: ${a.refused}`
      ),
    ...m.warnings,
    ...(m.what === "playbook" && m.fromSpaceName
      ? [`Its past runs stay in ${m.fromSpaceName}`]
      : []),
    ...(m.updates.length > 0 ? [`Also updated: ${fieldList(m.updates)}`] : []),
    ...(m.keeps.length > 0 ? [`Your changes kept: ${fieldList(m.keeps)}`] : []),
  ];
}

/** The choices the page draws, one per change the person may take. */
export function itemChoices(items: TemplateItems): PackageUpdateItemChoice[] {
  return [
    ...items.names
      .filter((n) => n.outcome === "offered")
      .map((n) => ({
        id: n.id,
        label: `${NOUN[n.what]} "${n.from}" becomes "${n.to}"`,
        suggested: n.suggested,
        ...(n.otherSpaces
          ? {
              note: `${n.otherSpaces} other ${n.otherSpaces === 1 ? "space uses" : "spaces use"} this kind and will see the new name`,
            }
          : n.suggested
            ? {}
            : {
                note: n.declined
                  ? "You kept the current name before"
                  : "This may be a name you chose: tick it only if you want the new one",
              }),
      })),
    ...items.moves
      .filter((m) => m.refused === null)
      .flatMap((m) => [
        {
          id: m.id,
          label: `${NOUN[m.what]} "${m.from}" comes here from ${m.fromSpaceName}${m.to === m.from ? "" : `, and becomes "${m.to}"`}`,
          // It leaves a space the person may still use it in: their call.
          suggested: false,
          ...noteOf(moveNotes(m)),
        },
        ...m.own
          .filter((a) => a.refused === null)
          .map((a) => ({
            id: a.id,
            label: `Your automation "${a.name}" comes with "${m.from}"`,
            suggested: false,
            ...noteOf([
              `Not ticked, it stays in ${m.fromSpaceName} and keeps running the playbook from there`,
              ...a.warnings,
            ]),
          })),
      ]),
    ...items.removed
      .filter((r) => r.state === "offer")
      .map((r) => ({
        id: r.id,
        label: `Archive the playbook "${r.name}": the template no longer has it`,
        suggested: false,
      })),
  ];
}

/** What an apply without choices leaves for the person, one line each. */
export function itemsWaiting(items: TemplateItems): string[] {
  // One it no longer ships stays as it is: nothing waits on that.
  return [
    ...itemChoices({
      ...items,
      moves: items.moves.map((m) => ({ ...m, own: [] })),
      removed: [],
    }).map((c) => `Waits for your choice: ${c.label}`),
    ...items.moves.flatMap((m) =>
      m.refused === null
        ? []
        : [`"${m.from}" cannot come from ${m.fromSpaceName}: ${m.refused}`]
    ),
  ];
}

/** Refuse, before anything is written, a ticked item that is not offered now. */
export function assertItemChoices(
  ids: readonly string[],
  spaces: readonly SpaceTemplateItems[]
): void {
  const known = new Set(
    spaces.flatMap(({ items }) => [
      ...itemChoices(items).map((c) => c.id),
      // Done already (a retry, or another person's update): nothing to write.
      ...items.settled,
    ])
  );
  const refused = ids.filter((id) => !known.has(id));
  if (refused.length > 0)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${refused.length} of the changes you ticked can no longer be made: something changed since this update was shown. Review it again. Nothing was written.`,
    });
}

/** The ticked renames, all or none, with the facts they owe. */
async function renameTicked(
  userId: string,
  names: readonly TemplateNameChange[],
  spaceOf: ReadonlyMap<string, string>
): Promise<void> {
  if (names.length === 0) return;
  const { owed } = await applyTemplateNames(db, names, {
    userId,
    // The facts the space's and the view's own update doors owe. A kind's and
    // a playbook's update have none in the fact catalog.
    owe: async (tx, wrote) => {
      const facts = [];
      for (const n of wrote) {
        if (n.what !== "space" && n.what !== "view") continue;
        facts.push(
          await oweEvent(tx, {
            subjectType: n.what === "space" ? "workspace" : "view",
            action: "update",
            subjectId: n.rowId,
            userId,
            workspaceId: spaceOf.get(n.id) ?? null,
            data: { id: n.rowId, name: n.to },
            delivery: "full",
          })
        );
      }
      return facts;
    },
  }).catch((err: unknown) => {
    // A name taken in between reads like a moved row: review again.
    const message =
      err instanceof TemplateNameMovedError
        ? err.message
        : err instanceof WorkspaceIdentityConflictError ||
            isUniqueViolation(err)
          ? "One of the new names was just taken. Review the update again. Nothing was renamed."
          : null;
    if (message === null) throw err;
    throw new TRPCError({ code: "CONFLICT", message, cause: err });
  });
  await dispatchOwed(owed ?? []);
}

/**
 * Write the ticked names and moves. Every rename lands, or none does. The
 * moves then run one by one: one that stops leaves the earlier ones done, and
 * the same ticks sent again finish the rest. Returns what the person must
 * know after it (an approval that lapsed).
 */
export async function applyItemChoices(input: {
  userId: string;
  packageSlug: string;
  ids: readonly string[];
  spaces: readonly SpaceTemplateItems[];
}): Promise<string[]> {
  assertItemChoices(input.ids, input.spaces);
  const ticked = new Set(input.ids);
  const spaceOf = new Map<string, string>();
  const names = input.spaces.flatMap(({ workspaceId, items }) =>
    items.names.filter((n) => {
      if (n.outcome !== "offered" || !ticked.has(n.id)) return false;
      spaceOf.set(n.id, workspaceId);
      return true;
    })
  );
  await renameTicked(input.userId, names, spaceOf);
  for (const { workspaceId, items } of input.spaces)
    await rememberDeclinedItems(db, workspaceId, {
      offered: items.names
        .filter((n) => n.outcome === "offered")
        .map((n) => n.id),
      ticked,
    });
  const warnings: string[] = [];
  for (const { workspaceId, items } of input.spaces)
    for (const move of items.moves) {
      if (!ticked.has(move.id) || move.refused !== null) continue;
      warnings.push(
        ...(await takeOverItem(move, {
          workspaceId,
          packageSlug: input.packageSlug,
          userId: input.userId,
          ticked,
        }))
      );
    }
  return warnings;
}

/**
 * Archive the ticked playbooks the template no longer has, through the
 * governed door, once the template's own apply stopped naming them. One edited
 * since is left.
 */
export async function archiveItemChoices(input: {
  userId: string;
  ids: readonly string[];
  spaces: readonly SpaceTemplateItems[];
}): Promise<void> {
  const ticked = new Set(input.ids);
  for (const { workspaceId, items } of input.spaces)
    for (const item of items.removed) {
      if (item.state !== "offer" || !ticked.has(item.id)) continue;
      const { playbooksRouter } = await import("../../routers/playbooks.js");
      await playbooksRouter
        .createCaller({
          db,
          authenticated: true,
          userId: input.userId,
          workspaceId,
        } as unknown as Context)
        .archive({
          id: item.rowId,
          reasoning: "The template no longer has it",
        });
    }
}
