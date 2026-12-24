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
  eq,
  readTemplateState,
  workspaces,
  type TemplateItemLeft,
} from "@synap/database";
import type { PackageUpdateItemChoice } from "@synap-core/types/package-updates";
import type {
  LeftItem,
  TemplateItems,
} from "../template-apply/template-items.js";

export interface AdminAsk extends PackageUpdateItemChoice {
  /** The id of the change itself, which holds the space's: never sent. */
  itemId: string;
}

const NOTE: Partial<Record<TemplateItemLeft, string>> = {
  removed: "Removed in a space you cannot see",
  edited: "Changed in a space you cannot see",
  "maybe-edited": "It may hold changes made in a space you cannot see",
};
/** Also for a reason not said here: nobody knows it was left alone. */
const NOT_KNOWN = "New, or removed in a space you cannot see";

/**
 * Nobody touched these: the single yes takes them. Any other is asked, and so
 * is the use of a type this space gave up, or may have.
 */
const untouched = (l: LeftItem): boolean =>
  l.why === "waits" || (l.why === "access" && !l.was);

/** What a yes does to the other spaces, as the person reads it on the line. */
export function elsewhere(
  l: Pick<LeftItem, "key" | "why" | "shared">
): string[] {
  // The use of a type, or a record of this space: no other one changes.
  if (!l.shared || l.why === "access" || l.key.startsWith("seed:")) return [];
  return [
    l.key.startsWith("kind:")
      ? "Every space can use it then"
      : "Also changes it in the other spaces that use it",
  ];
}

type Shared = Pick<TemplateItems, "names" | "left" | "reach">;

/** Ids of the changes the single yes takes. */
export const takenByYes = (shared: Shared): string[] => [
  ...shared.names
    .filter((n) => n.outcome === "offered" && n.suggested)
    .map((n) => n.id),
  ...shared.left.filter(untouched).map((l) => l.id),
];

/**
 * The boxes, but for those an admin already left unticked. `id` covers what
 * the template says: it is asked again once the template changes it.
 */
export async function adminAsks(
  shared: Shared,
  workspaceId: string
): Promise<AdminAsk[]> {
  const ask = (
    itemId: string,
    says: readonly (string | undefined)[],
    label: string,
    note: string
  ): AdminAsk => ({
    id: createHash("sha256")
      .update(JSON.stringify([workspaceId, itemId, label, ...says]))
      .digest("hex")
      .slice(0, 32),
    itemId,
    label,
    note,
    suggested: false,
  });
  const asks = [
    ...shared.names
      .filter((n) => n.outcome === "offered" && !n.suggested)
      .map((n) =>
        ask(
          n.id,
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
      .map((l) =>
        ask(
          l.id,
          [l.says, l.answer],
          l.plain ?? l.label,
          [
            l.why === "access"
              ? l.was === "removed"
                ? "Given up in a space you cannot see"
                : "New, or given up in a space you cannot see"
              : (NOTE[l.why] ?? NOT_KNOWN),
            ...elsewhere(l),
          ].join(". ")
        )
      ),
    ...shared.reach.map((r) =>
      ask(r.id, [], r.label, "set" in r ? "Today fewer can use it" : NOT_KNOWN)
    ),
  ];
  if (asks.length === 0) return [];
  const [row] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  const declined = new Set(readTemplateState(row?.settings)?.declinedItems);
  return asks.filter((a) => !declined.has(a.id));
}

/** One as an admin's page reads it. */
export const shownAsk = ({
  itemId: _itemId,
  ...choice
}: AdminAsk): PackageUpdateItemChoice => choice;
