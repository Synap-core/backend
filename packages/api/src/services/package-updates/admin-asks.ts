/**
 * What of a private space's update a pod admin is ASKED line by line: a change
 * other spaces read, to something a person of that space removed or edited, or
 * may have. Their single yes takes only what nobody touched.
 *
 * An admin reads the template's words here, never what a person wrote, and
 * neither the space nor its id.
 */
import { createHash } from "node:crypto";
import {
  db,
  restorableType,
  templateItemKey,
  type TemplateItemLeft,
} from "@synap/database";
import { resolvePodAdminUserIds } from "../capabilities/pod-owner.js";
import type { PackageUpdateItemChoice } from "@synap-core/types/package-updates";
import type {
  LeftItem,
  TemplateItems,
} from "../template-apply/template-items.js";

export interface AdminAsk extends PackageUpdateItemChoice {
  /** The id of the change itself, which holds the space's: never sent. */
  itemId: string;
  /** The type a yes would restore, and the admins who could see it. */
  deletedType?: string;
  readers?: string[];
}

const NOTE: Partial<Record<TemplateItemLeft, string>> = {
  removed: "Removed in a space you cannot see",
  edited: "Changed in a space you cannot see",
  "maybe-edited": "It may hold changes made in a space you cannot see",
  deleted:
    "Removed on this pod. A yes brings it back, also in the spaces that used it",
};
/** Also for a reason not said here: nobody knows it was left alone. */
const NOT_KNOWN = "New, or removed in a space you cannot see";

/**
 * Nobody touched these: the single yes takes them. Any other is asked, and so
 * is the use of a type this space gave up, or may have.
 */
const untouched = (l: LeftItem): boolean =>
  l.why === "waits" || (l.why === "access" && !l.was);

/** Does a yes change the item in other spaces too? The page says it. */
export const reachesOthers = (
  l: Pick<LeftItem, "key" | "why" | "shared">
): { reachesOthers?: true } =>
  // The use of a type changes nothing elsewhere; one not made yet is nowhere.
  l.shared && l.why !== "access" && !l.key.startsWith("kind:")
    ? { reachesOthers: true }
    : {};

type Shared = Pick<TemplateItems, "names" | "left" | "reach">;

/** Ids of the changes the single yes takes. */
export const takenByYes = (shared: Shared): string[] => [
  ...shared.names
    .filter((n) => n.outcome === "offered" && n.suggested)
    .map((n) => n.id),
  ...shared.left.filter(untouched).map((l) => l.id),
];

/** The mark of a change they said no to, on every page that lists it. */
export const saidNo = (i: { declined?: boolean }): { saidNo?: true } =>
  i.declined ? { saidNo: true } : {};

/**
 * The boxes. `id` covers what the template says, so an answer never goes to
 * another version of the line. One already refused is marked, and folded.
 */
export function adminAsks(shared: Shared, workspaceId: string): AdminAsk[] {
  const ask = (
    item: { id: string; declined?: boolean },
    says: readonly (string | undefined)[],
    label: string,
    note: string,
    reaches: { reachesOthers?: true } = {}
  ): AdminAsk => ({
    id: createHash("sha256")
      .update(JSON.stringify([workspaceId, item.id, label, ...says]))
      .digest("hex")
      .slice(0, 32),
    itemId: item.id,
    label,
    note,
    suggested: false,
    ...reaches,
    ...saidNo(item),
  });
  return [
    ...shared.names
      .filter((n) => n.outcome === "offered" && !n.suggested)
      .map((n) =>
        ask(
          n,
          [],
          // Offered only over a name the template itself gave before.
          `Kind "${n.from}" becomes "${n.to}"`,
          n.sameName
            ? `There is already a type called "${n.to}"`
            : n.otherSpaces
              ? "Other spaces use this kind and will see the new name"
              : "The current name may have been chosen in a space you cannot see"
        )
      ),
    ...shared.left
      .filter((l) => !untouched(l))
      .map((l) => ({
        ...ask(
          l,
          [l.says, l.answer],
          l.plain ?? l.label,
          l.why === "access"
            ? l.was === "removed"
              ? "Given up in a space you cannot see"
              : "New, or given up in a space you cannot see"
            : (NOTE[l.why] ?? NOT_KNOWN),
          reachesOthers(l)
        ),
        ...(l.why === "deleted"
          ? { deletedType: l.key.slice(templateItemKey.kind("").length) }
          : {}),
      })),
    ...shared.reach.map((r) =>
      ask(r, [], r.label, "set" in r ? "Today fewer can use it" : NOT_KNOWN, {
        reachesOthers: true,
      })
    ),
  ];
}

/**
 * The boxes with who may read them: one about a type deleted on this pod is
 * only for an admin who could see that type. No admin could: it is not asked,
 * so it holds nothing.
 */
export async function withReaders(
  asks: readonly AdminAsk[],
  workspaceId: string
): Promise<AdminAsk[]> {
  if (!asks.some((a) => a.deletedType)) return [...asks];
  const admins = await resolvePodAdminUserIds();
  const out: AdminAsk[] = [];
  for (const a of asks) {
    if (!a.deletedType) {
      out.push(a);
      continue;
    }
    const readers: string[] = [];
    for (const userId of admins)
      if (await restorableType(db, a.deletedType, workspaceId, userId))
        readers.push(userId);
    if (readers.length > 0) out.push({ ...a, readers });
  }
  return out;
}

/** Is this box on that admin's page? */
export const isFor = (a: AdminAsk, userId: string | undefined): boolean =>
  !a.readers || (!!userId && a.readers.includes(userId));

/** One as an admin's page reads it. */
export const shownAsk = ({
  itemId: _itemId,
  deletedType: _type,
  readers: _readers,
  ...choice
}: AdminAsk): PackageUpdateItemChoice => choice;
