/**
 * What a template changed about an item the space already HOLDS, and the
 * person decides: today its names. One read, one apply:
 *
 *   readSpaceTemplateItems  what waits on one space. The page's tick boxes, the
 *                           preview lines and the apply all come from it.
 *   assertItemChoices       every ticked id is still offered (or already done,
 *                           so a retry passes), checked before the first write.
 *   applyItemChoices        writes the ticked ones, before the template's own
 *                           apply runs. Nothing else on the pod writes them.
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
import type { PackageUpdateItemChoice } from "@synap-core/types/package-updates";

export interface TemplateItems {
  names: TemplateNameChange[];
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
}): Promise<TemplateItems> {
  const template = { ...input.definition, playbooks: input.playbooks };
  // The template changed no name: nothing to ask, nothing to read.
  const renames = (v: unknown) =>
    !!(v as { formerNames?: unknown })?.formerNames;
  if (
    !template.formerWorkspaceNames &&
    ![template.profiles, template.views, template.playbooks].some((l) =>
      l?.some(renames)
    )
  )
    return { names: [], settled: [], unread: null };
  const { changes, settled, unread } = await readTemplateNames(db, {
    workspaceId: input.workspaceId,
    packageSlug: input.packageSlug,
    template,
  });
  return { names: changes, settled, unread };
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
  layerTwo: { playbooks?: unknown[] } & Record<string, unknown>;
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
  workspaceId: string
): Promise<SpaceTemplateItems> {
  const { layerOne, layerTwo } = await templateLayersFor({ slug, workspaceId });
  return {
    workspaceId,
    items: await readTemplateItems({
      workspaceId,
      packageSlug: slug,
      definition: layerOne,
      playbooks: layerTwo.playbooks,
    }),
  };
}

/**
 * What the owner of one space may take of it: every change but the name of a
 * kind other spaces read, which is a pod admin's.
 */
export async function ownItems(
  items: TemplateItems,
  workspaceId: string
): Promise<{ items: TemplateItems; forAdmin: string[] }> {
  const kinds = items.names.filter(
    (n) => n.what === "kind" && n.outcome === "offered"
  );
  if (kinds.length === 0) return { items, forAdmin: [] };
  const own = new Set(
    (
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
  const shared = kinds.filter((k) => !own.has(k.rowId));
  return {
    items: { ...items, names: items.names.filter((n) => !shared.includes(n)) },
    forAdmin: shared.map((k) => `Kind "${k.from}" becomes "${k.to}"`),
  };
}

const NOUN: Record<TemplateNameChange["what"], string> = {
  space: "Space",
  kind: "Kind",
  view: "View",
  playbook: "Playbook",
};

/** The choices the page draws, one per change the person may take. */
export function itemChoices(items: TemplateItems): PackageUpdateItemChoice[] {
  return items.names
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
    }));
}

/** What an apply without choices leaves for the person, one line each. */
export function itemsWaiting(items: TemplateItems): string[] {
  return itemChoices(items).map((c) => `Waits for your choice: ${c.label}`);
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

/** Write the ticked changes: every rename lands, or none does. */
export async function applyItemChoices(input: {
  userId: string;
  ids: readonly string[];
  spaces: readonly SpaceTemplateItems[];
}): Promise<void> {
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
}
