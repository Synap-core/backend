/**
 * A space update's preview as stored on its proposal (`data.updatePreview`,
 * read by `space-update-preview.ts`) and the card rows drawn from it
 * (`routers/proposals/changes.ts`). Pure: no database, so the review
 * projection imports it without the reader's graph.
 */

import type { ProposalReviewChange } from "@synap-core/types";

/** One template automation the update overwrites on this space. */
export interface ReplacedAutomation {
  name: string;
  /** The parts of the space's copy that differ from the template's now. */
  differs: string[];
  /** Its status now. */
  status: string;
  /** The status the template sets, or null when the update keeps it. */
  templateStatus: string | null;
}

export interface SpaceUpdateChanges {
  kindsAdded: string[];
  /** `kind.field`. */
  fieldsAdded: string[];
  /** `kind.field` whose type differs from the template's: left as it is. */
  fieldsLeft: string[];
  viewsAdded: string[];
  linksAdded: string[];
  documentsAdded: string[];
  automationsAdded: string[];
  automationsReplaced: ReplacedAutomation[];
  capabilitiesRemoved: string[];
  playbooksAdded: string[];
  /** Fields the template changed that the update writes. */
  playbooksUpdated: Array<{ name: string; fields: string[] }>;
  /** Fields edited on this space: kept, never overwritten. */
  playbooksKept: Array<{ name: string; fields: string[] }>;
}

export interface SpaceUpdatePreview {
  /** The version the space holds now. */
  installedVersion: string | null;
  /** The catalog version filed: approval applies it, or is refused. */
  targetVersion: string;
  changes?: SpaceUpdateChanges;
  /** Why `changes` could not be read. */
  unread?: string;
}

const list = (items: string[]): string => items.join(", ");

/**
 * The card's rows for a stored preview. Read defensively: the stored payload
 * is data, and a preview that is not one reads as no rows (the generic rows
 * then show, as before this preview existed).
 */
export function spaceUpdatePreviewRows(
  raw: unknown
): ProposalReviewChange[] | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const preview = raw as Partial<SpaceUpdatePreview>;
  if (typeof preview.targetVersion !== "string") return null;
  const rows: ProposalReviewChange[] = [
    {
      path: "updatePreview.version",
      label: "Template version",
      operation: "update",
      before: preview.installedVersion ?? undefined,
      after: `${preview.targetVersion} (if the catalog moves before you approve, approving is refused and nothing is applied)`,
      valueType: "string",
    },
  ];
  const row = (path: string, label: string, after: unknown) =>
    rows.push({
      path: `updatePreview.${path}`,
      label,
      operation: "update",
      after,
      valueType: Array.isArray(after) ? "array" : "string",
    });
  const c = preview.changes;
  if (!c) {
    row(
      "unread",
      "What changes on this space",
      `Could not be read (${preview.unread ?? "no reason recorded"}). Approving applies the template as the catalog holds it.`
    );
    return rows;
  }
  const added: Array<[string, string, string[]]> = [
    ["kindsAdded", "Kinds added", c.kindsAdded],
    ["fieldsAdded", "Fields added", c.fieldsAdded],
    ["viewsAdded", "Views added", c.viewsAdded],
    ["linksAdded", "Links added", c.linksAdded],
    ["documentsAdded", "Documents added", c.documentsAdded],
    ["automationsAdded", "Automations added", c.automationsAdded],
    ["playbooksAdded", "Playbooks added", c.playbooksAdded],
  ];
  let changed = false;
  for (const [path, label, items] of added) {
    if (items.length === 0) continue;
    changed = true;
    row(path, label, items);
  }
  if (c.fieldsLeft.length > 0) {
    changed = true;
    row(
      "fieldsLeft",
      "Fields left as they are (their type differs from the template's)",
      c.fieldsLeft
    );
  }
  if (c.automationsReplaced.length > 0) {
    changed = true;
    row(
      "automationsReplaced",
      "Automations replaced by the template's copy",
      c.automationsReplaced.map((a) => {
        const status =
          a.templateStatus && a.templateStatus !== a.status
            ? `; it is ${a.status} now, the template sets it ${a.templateStatus}`
            : `; it stays ${a.status}`;
        return a.differs.length > 0
          ? `${a.name}: this space's copy differs from the template (${list(a.differs)}) and is overwritten${status}`
          : `${a.name}: same as the template${status}`;
      })
    );
  }
  if (c.capabilitiesRemoved.length > 0) {
    changed = true;
    row(
      "capabilitiesRemoved",
      "Space capabilities removed",
      c.capabilitiesRemoved
    );
  }
  if (c.playbooksUpdated.length > 0) {
    changed = true;
    row(
      "playbooksUpdated",
      "Playbooks updated from the template",
      c.playbooksUpdated.map((p) => `${p.name} (${list(p.fields)})`)
    );
  }
  if (c.playbooksKept.length > 0) {
    changed = true;
    row(
      "playbooksKept",
      "Playbook edits kept",
      c.playbooksKept.map((p) => `${p.name} (${list(p.fields)})`)
    );
  }
  if (!changed)
    row(
      "nothing",
      "What changes on this space",
      "Nothing: this space already matches the template"
    );
  row(
    "records",
    "Existing records",
    "None changed: no existing record is edited or deleted"
  );
  return rows;
}
