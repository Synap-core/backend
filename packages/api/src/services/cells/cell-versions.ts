/**
 * Every kept VERSION of a cell definition (0480, `widget_definition_versions`).
 *
 * Before 0480 a cell write overwrote the one `widget_definitions` row and
 * nothing kept the earlier source. The cell page (plan 98b7dd37 rev 5) needs
 * them: a live version beside a draft, a diff against the live one, a way
 * back.
 *
 * THE RULES (founder decisions, 6 Dec 2026):
 *  1. Versions are only ever ADDED: a kept version is never updated or
 *     deleted, and the cell row points at the one it holds now
 *     (`widget_definitions.live_version`). No `draft` / `proposed` status row
 *     is written: a proposed cell is a pending `cell/define` proposal.
 *  2. Who makes a version live (ENFORCED since slice V3, founder 7 Dec 2026):
 *     an owner or admin of the cell's space (a pod admin for a pod-wide
 *     cell), any version including their own. An agent proposes, unless the
 *     pod's settings grant it the write: `defineCell` refuses an acting agent
 *     whose door was not granted it (`permissionGranted`). A space editor
 *     proposes too: the governance gate
 *     asks `manage` of a person for `cell/define`, and the review ladder's
 *     cell rung admits only an owner or admin (`cell-live-rule.ts`). Installs
 *     a person approves (`installed`) keep their own gates. `created_by` /
 *     `proposal_id` say whose write and which approval.
 *  3. A DRAFT (0482) is a version kept beside the live one: the row and its
 *     pointer do not move ({@link recordCellDraft}). Approving it writes the
 *     cell through `defineCell`, whose {@link recordCellVersion} keeps a NEW
 *     live version naming the draft (`approved_from`); the draft stays a
 *     draft. The lifecycle doors: `cell-version-lifecycle.ts`.
 *
 * ONE FILE WRITES VERSIONS: {@link recordCellVersion}, called by `defineCell`
 * in the transaction of the write it records, and {@link recordCellDraft}.
 * The tripwire `__tripwires__/cell-versions-append-only.test.ts` holds it: no
 * other insert, no update or delete of a version, and `live_version` set only
 * here (peer sync may only clear it).
 */

import {
  and,
  desc,
  eq,
  widgetDefinitionVersions,
  type WidgetDefinition,
} from "@synap/database";
import { widgetDefinitions } from "@synap/database/schema";
import { stableStringify } from "../../utils/stable-stringify.js";
import type { DbOrTx } from "./place-cell-on-view.js";

/**
 * What a kept version holds: the cell's definition as written, camelCase
 * column names. The 0480 backfill builds the same object in SQL;
 * `cell-versions.pglite.test.ts` pins the two together.
 */
export const CELL_VERSION_FIELDS = [
  "name",
  "description",
  "icon",
  "category",
  "rendererType",
  "rendererSource",
  "deps",
  "externalHosts",
  "configSchema",
  "defaultConfig",
  "defaultSize",
  "minSize",
  "contentKind",
  "viewRendererViewTypes",
  "reads",
  "writes",
  "fallback",
  "placements",
  "anchorKinds",
  /** The package version a cell was installed at (text, e.g. `1.2.0`). */
  "version",
  "contentSha256",
] as const satisfies ReadonlyArray<keyof WidgetDefinition>;

/**
 * Every other column of `widget_definitions`, and why a version does not keep
 * it. `cell-versions.test.ts` derives the column set from the table and fails
 * on a column in neither list, so a new column is classified, never dropped
 * by accident.
 */
export const CELL_VERSION_WITHHELD = {
  id: "identity: the version's own key",
  typeKey: "identity: the cell, not its definition",
  workspaceId: "identity: the cell's scope",
  source: "native cells only, refused at every door",
  bundleSource: "native cells only, never stored",
  isActive: "lifecycle of the cell, not of a version",
  status: "lifecycle of the cell, not of a version",
  trustLevel: "a grant on the row, earned by an approval, not content",
  role: "deprecated alias of rendererType",
  createdAt: "row timestamp; a version has its own",
  updatedAt: "row timestamp; a version has its own",
  liveVersion: "the pointer to a version",
} as const satisfies Partial<Record<keyof WidgetDefinition, string>>;

export type CellVersionField = (typeof CELL_VERSION_FIELDS)[number];

/**
 * Kept on a version, but NOT what makes a write a new version (side-effects
 * review 7201a122, FX-8): a package release re-installs every cell of its
 * bundle with a new `version` stamp, and a cell whose definition is otherwise
 * the live one is the same cell. Trade-off: such a write keeps nothing new,
 * so the live version's `definition.version` keeps the package version it was
 * first kept at, while the row's own `version` column moves on.
 */
export const CELL_VERSION_NOT_A_CHANGE = [
  "version",
] as const satisfies ReadonlyArray<CellVersionField>;

/** The definition as the "is it a new version?" comparison reads it. Pure. */
export function cellVersionComparable(
  definition: Record<string, unknown>
): string {
  const kept: Record<string, unknown> = { ...definition };
  for (const field of CELL_VERSION_NOT_A_CHANGE) delete kept[field];
  return stableStringify(kept);
}

/** The definition a version keeps, read off a cell row. Pure. */
export function cellVersionDefinition(
  row: Pick<WidgetDefinition, CellVersionField>
): Record<CellVersionField, unknown> {
  const out = {} as Record<CellVersionField, unknown>;
  for (const field of CELL_VERSION_FIELDS) out[field] = row[field] ?? null;
  return out;
}

export interface RecordedCellVersion {
  /** The version the row holds now. */
  version: number;
  /** False when the write left the definition as the live version keeps it. */
  recorded: boolean;
}

/**
 * Keep the definition the cell row `cellId` holds NOW as its next version and
 * point the row at it. Call it in the transaction of the write it records,
 * after that write (the upsert holds the row lock, so concurrent writes of one
 * cell number their versions one after the other).
 *
 * A write that leaves the definition as the live version keeps it (a package
 * re-installed at every boot, a re-push of the same source, a package release
 * that only moves the `version` stamp: `CELL_VERSION_NOT_A_CHANGE`) keeps
 * nothing new. A row with no live version (replicated from another pod) records the
 * next number after the highest kept one: numbers are never reused.
 */
export async function recordCellVersion(
  tx: DbOrTx,
  cellId: string,
  by: {
    createdBy?: string | null;
    proposalId?: string | null;
    /** The draft this write approves (`approved_from`). */
    approvedFrom?: number | null;
  }
): Promise<RecordedCellVersion> {
  const [row] = await tx
    .select()
    .from(widgetDefinitions)
    .where(eq(widgetDefinitions.id, cellId))
    .limit(1);
  if (!row) {
    throw new Error(`recordCellVersion: cell ${cellId} is not there`);
  }
  const definition = cellVersionDefinition(row);

  if (row.liveVersion != null) {
    const [live] = await tx
      .select({ definition: widgetDefinitionVersions.definition })
      .from(widgetDefinitionVersions)
      .where(
        and(
          eq(widgetDefinitionVersions.widgetDefinitionId, cellId),
          eq(widgetDefinitionVersions.version, row.liveVersion)
        )
      )
      .limit(1);
    if (
      live &&
      cellVersionComparable(live.definition as Record<string, unknown>) ===
        cellVersionComparable(definition)
    ) {
      return { version: row.liveVersion, recorded: false };
    }
  }

  const version = (await latestVersionNumber(tx, cellId)) + 1;
  await tx.insert(widgetDefinitionVersions).values({
    widgetDefinitionId: cellId,
    version,
    definition,
    contentSha256: row.contentSha256 ?? null,
    createdBy: by.createdBy || null,
    proposalId: by.proposalId ?? null,
    draft: false,
    approvedFrom: by.approvedFrom ?? null,
  });
  await tx
    .update(widgetDefinitions)
    .set({ liveVersion: version })
    .where(eq(widgetDefinitions.id, cellId));
  return { version, recorded: true };
}

/** The highest version number kept for a cell (drafts included), 0 when none. */
async function latestVersionNumber(tx: DbOrTx, cellId: string) {
  const [latest] = await tx
    .select({ version: widgetDefinitionVersions.version })
    .from(widgetDefinitionVersions)
    .where(eq(widgetDefinitionVersions.widgetDefinitionId, cellId))
    .orderBy(desc(widgetDefinitionVersions.version))
    .limit(1);
  return latest?.version ?? 0;
}

/**
 * Keep `definition` as a DRAFT version of the cell row `cellId`: the next
 * number, `draft` true. The row and its live pointer are NOT touched: a draft
 * is never live. The caller built and checked the definition
 * (`cell-version-lifecycle.ts`). Locks the cell row first, so two drafts of
 * one cell, or a draft and a live write, number one after the other.
 */
export async function recordCellDraft(
  tx: DbOrTx,
  cellId: string,
  draft: {
    definition: Record<CellVersionField, unknown>;
    contentSha256: string | null;
    createdBy: string;
  }
): Promise<{ version: number }> {
  const [row] = await tx
    .select({ id: widgetDefinitions.id })
    .from(widgetDefinitions)
    .where(eq(widgetDefinitions.id, cellId))
    .for("update")
    .limit(1);
  if (!row) {
    throw new Error(`recordCellDraft: cell ${cellId} is not there`);
  }
  const version = (await latestVersionNumber(tx, cellId)) + 1;
  await tx.insert(widgetDefinitionVersions).values({
    widgetDefinitionId: cellId,
    version,
    definition: draft.definition,
    contentSha256: draft.contentSha256,
    createdBy: draft.createdBy,
    proposalId: null,
    draft: true,
    approvedFrom: null,
  });
  return { version };
}
