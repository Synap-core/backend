/**
 * An item that CHANGES TEMPLATE, or LEAVES one. Both use the one identity of
 * a template's item (`template-item-name.ts`, @synap/database): the name its
 * template last gave it, plus the package that installed it.
 *
 *   movedFrom     on a playbook or view: the template it came from. An
 *                 accepted apply TAKES OVER the installed one (its id, runs
 *                 and the person's edits stay), from this space or another
 *                 active one, instead of installing a second. It moves
 *                 through the one move door (`applyMoveToSpace`).
 *   removedItems  on a template: what it no longer ships. A playbook nobody
 *                 edited is OFFERED for archiving; an edited one, and every
 *                 view (a view has no archived state), stays. Absence alone
 *                 proves nothing: a transport can drop a field.
 *
 * Nothing here deletes. Nothing writes unless a person accepted.
 */

import { TRPCError } from "@trpc/server";
import type { Playbook, View } from "@synap/database/schema";
import type { Context } from "../../types/context.js";
import {
  MARKET_SOURCE_KEY,
  readMarketSource,
} from "../capabilities/market-source.js";
import { applyMoveToSpace } from "../move-to-space.js";
import { planPlaybookReconcile } from "../playbooks/playbook-market-source.js";
import {
  findTemplatePlaybookRow,
  playbookNameStamp,
} from "../playbooks/template-playbook-names.js";

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : {};
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;

export interface TemplateItemMove {
  what: "playbook" | "view";
  id: string;
  name: string;
  fromTemplate: string;
  fromSpaceId: string;
  fromSpaceName: string;
}

interface MoveScope {
  workspaceId: string;
  packageSlug: string | undefined;
  /** The template's elements (untyped wire). */
  playbooks?: readonly unknown[];
  views?: readonly unknown[];
}

const itemOf = (element: unknown) => {
  const e = bag(element);
  const name = str(e.name) ?? str(e.displayName);
  const movedFrom = str(e.movedFrom);
  return name && movedFrom
    ? { name, movedFrom, formerNames: e.formerNames }
    : null;
};

/** The installed items this template takes over from another one. Reads only. */
export async function planItemMoves(
  scope: MoveScope
): Promise<TemplateItemMove[]> {
  const {
    db,
    and,
    asc,
    drizzleSql,
    eq,
    inArray,
    isNull,
    ne,
    or,
    playbooks,
    views,
    workspaces,
    pickTemplateItemRow,
    readFormerNames,
    viewNameStamp,
  } = await import("@synap/database");
  const { workspaceId, packageSlug } = scope;
  const moves: TemplateItemMove[] = [];
  const space = {
    id: workspaces.id,
    name: workspaces.name,
    packageSlug: workspaces.packageSlug,
  };
  type Space = { id: string; name: string; packageSlug: string | null };
  /** This space first: an extension takes over its host's own item. */
  const here = <R extends { space: Space }>(rows: R[]) => [
    ...rows.filter((r) => r.space.id === workspaceId),
    ...rows.filter((r) => r.space.id !== workspaceId),
  ];

  for (const element of scope.playbooks ?? []) {
    const item = itemOf(element);
    if (!item || item.movedFrom === packageSlug) continue;
    const mine = await findTemplatePlaybookRow({
      workspaceId,
      packageSlug,
      element,
    });
    const owner = mine && readMarketSource(bag(mine.metadata))?.packageSlug;
    // Already this template's, or the person's own playbook of that name.
    if (mine && owner !== item.movedFrom) continue;
    const rows = here(
      (await db
        .select({ row: playbooks, space })
        .from(playbooks)
        .innerJoin(workspaces, eq(workspaces.id, playbooks.workspaceId))
        .where(
          and(ne(playbooks.status, "archived"), isNull(workspaces.archivedAt))
        )
        .orderBy(asc(playbooks.createdAt), asc(playbooks.id))) as Array<{
        row: Playbook;
        space: Space;
      }>
    ).filter(({ row, space: home }) => {
      const from = readMarketSource(bag(row.metadata))?.packageSlug ?? null;
      return from
        ? from === item.movedFrom
        : home.packageSlug === item.movedFrom;
    });
    const hit = pickTemplateItemRow(
      rows,
      { name: item.name, formerNames: readFormerNames(item.formerNames) },
      ({ row }) => ({
        name: row.name,
        stamp: playbookNameStamp(row, item.movedFrom),
      })
    );
    if (hit)
      moves.push({
        what: "playbook",
        id: hit.row.id,
        name: hit.row.name,
        fromTemplate: item.movedFrom,
        fromSpaceId: hit.space.id,
        fromSpaceName: hit.space.name,
      });
  }

  const movedViews = (scope.views ?? []).flatMap((v) => itemOf(v) ?? []);
  if (movedViews.length === 0) return moves;
  const sources = [...new Set(movedViews.map((v) => v.movedFrom))];
  const viewRows = here(
    (await db
      .select({ row: views, space })
      .from(views)
      .innerJoin(workspaces, eq(workspaces.id, views.workspaceId))
      .where(
        and(
          isNull(workspaces.archivedAt),
          or(
            eq(workspaces.id, workspaceId),
            inArray(workspaces.packageSlug, sources),
            inArray(
              drizzleSql`${views.metadata} ->> 'installedByPackage'`,
              sources
            )
          )
        )
      )
      .orderBy(asc(views.createdAt), asc(views.id))) as Array<{
      row: View;
      space: Space;
    }>
  );
  for (const item of movedViews) {
    if (item.movedFrom === packageSlug) continue;
    const wanted = {
      name: item.name,
      formerNames: readFormerNames(item.formerNames),
    };
    const read = ({ row }: { row: View }) => ({
      name: row.name,
      stamp: viewNameStamp(row.metadata),
    });
    const from = (r: { row: View; space: Space }) =>
      str(bag(r.row.metadata).installedByPackage) ?? r.space.packageSlug;
    // Already here as this template's, or as the person's own.
    if (
      pickTemplateItemRow(
        viewRows.filter(
          (r) => r.space.id === workspaceId && from(r) !== item.movedFrom
        ),
        wanted,
        read
      )
    )
      continue;
    const hit = pickTemplateItemRow(
      viewRows.filter((r) => from(r) === item.movedFrom),
      wanted,
      read
    );
    if (hit)
      moves.push({
        what: "view",
        id: hit.row.id,
        name: hit.row.name,
        fromTemplate: item.movedFrom,
        fromSpaceId: hit.space.id,
        fromSpaceName: hit.space.name,
      });
  }
  return moves;
}

/**
 * Take over the items, as the person who accepted. A move the pod refuses (a
 * worker elsewhere would break, a space they cannot change) THROWS with its
 * reason: the update stays unfinished and offered. Installing a second copy
 * instead is exactly what `movedFrom` exists to prevent.
 */
export async function applyItemMoves(
  scope: MoveScope & { userId: string }
): Promise<TemplateItemMove[]> {
  const { workspaceId, packageSlug, userId } = scope;
  if (!packageSlug) return [];
  const moves = await planItemMoves(scope);
  if (moves.length === 0) return moves;
  const { db, drizzleSql, eq, playbooks, views } =
    await import("@synap/database");
  for (const move of moves) {
    if (move.fromSpaceId !== workspaceId) {
      await applyMoveToSpace({
        userId,
        objectType: move.what,
        objectId: move.id,
        workspaceId,
      });
    }
    // Same row, new publisher. A playbook keeps its baseline, so what the
    // person edited is still known as theirs.
    if (move.what === "playbook") {
      await db
        .update(playbooks)
        .set({
          metadata: drizzleSql`CASE WHEN ${playbooks.metadata} ? ${MARKET_SOURCE_KEY}::text THEN jsonb_set(${playbooks.metadata}, '{marketSource,packageSlug}', ${JSON.stringify(packageSlug)}::jsonb) ELSE ${playbooks.metadata} END`,
        })
        .where(eq(playbooks.id, move.id));
    } else {
      await db
        .update(views)
        .set({
          metadata: drizzleSql`coalesce(${views.metadata}, '{}'::jsonb) || jsonb_build_object('installedByPackage', ${packageSlug}::text)`,
        })
        .where(eq(views.id, move.id));
    }
  }
  return moves;
}

export interface RemovedTemplateItem {
  what: "playbook" | "view";
  id: string;
  name: string;
  /**
   * `offer`: nobody changed it, a person may archive it; `edited`: the person
   * changed it, kept; `no-archive`: a view, kept.
   */
  state: "offer" | "edited" | "no-archive";
}

/** What this space still holds of the items its template removed. Reads only. */
export async function planRemovedItems(input: {
  workspaceId: string;
  packageSlug: string;
  /** The template's package (untyped wire): `removedItems` is read off it. */
  template: unknown;
}): Promise<RemovedTemplateItem[]> {
  const { workspaceId, packageSlug } = input;
  const removed = bag(bag(input.template).removedItems);
  const names = (v: unknown) =>
    (Array.isArray(v) ? v : []).filter(
      (n): n is string => typeof n === "string" && n.trim() !== ""
    );
  const out: RemovedTemplateItem[] = [];
  for (const name of names(removed.playbooks)) {
    const row = await findTemplatePlaybookRow({
      workspaceId,
      packageSlug,
      element: { name },
    });
    const source = row && readMarketSource(bag(row.metadata));
    // Only what this template installed: a playbook of that name the person
    // made, or one whose origin is unknown, is not the template's to offer.
    if (!row || source?.packageSlug !== packageSlug) continue;
    out.push({
      what: "playbook",
      id: row.id,
      name: row.name,
      state: isPlaybookEdited(row, packageSlug) ? "edited" : "offer",
    });
  }
  const viewNames = names(removed.views);
  if (viewNames.length > 0) {
    const { db, eq, views, pickTemplateItemRow, viewNameStamp } =
      await import("@synap/database");
    const rows = (await db
      .select()
      .from(views)
      .where(eq(views.workspaceId, workspaceId))) as View[];
    for (const name of viewNames) {
      const row = pickTemplateItemRow(
        rows.filter((v) => bag(v.metadata).installedByPackage === packageSlug),
        { name, formerNames: [] },
        (v) => ({ name: v.name, stamp: viewNameStamp(v.metadata) })
      );
      if (row)
        out.push({
          what: "view",
          id: row.id,
          name: row.name,
          state: "no-archive",
        });
    }
  }
  return out;
}

/**
 * Did the person change this playbook since the template last wrote it? Read
 * with the update's own merge, against the baseline: a field the merge calls
 * the owner's, a runner they chose, or a name of their own.
 */
function isPlaybookEdited(row: Playbook, packageSlug: string): boolean {
  const source = readMarketSource(bag(row.metadata));
  if (!source) return true;
  const { "metadata.goal": goal, name, ...fields } = source.baseline;
  if (typeof name === "string" && name !== row.name) return true;
  const plan = planPlaybookReconcile({
    row: row as unknown as Bag,
    templateElement: {
      ...fields,
      name: row.name,
      ...(goal === undefined ? {} : { metadata: { goal } }),
    },
    packageSlug,
    packageVersion: source.packageVersion,
    installedAt: source.installedAt,
  });
  return plan.ownerOwned.length > 0 || plan.held.length > 0;
}

export type RemovedBySpace = ReadonlyArray<{
  workspaceId: string;
  items: RemovedTemplateItem[];
}>;

/**
 * The ticked items, each with its space. Anything not offered (edited since,
 * another space's, unknown) is refused.
 */
export function assertArchivable(
  ids: readonly string[],
  spaces: RemovedBySpace
): Map<string, string> {
  const offered = new Map(
    spaces.flatMap((s) =>
      s.items
        .filter((i) => i.state === "offer")
        .map((i) => [i.id, s.workspaceId] as const)
    )
  );
  const refused = ids.filter((id) => !offered.has(id));
  if (refused.length > 0) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${refused.length} item(s) can no longer be archived by this update: they changed since it was shown. Review it again. Nothing was archived.`,
    });
  }
  return offered;
}

/** Archive the removed playbooks the person ticked, through the governed door. */
export async function archiveRemovedItems(input: {
  userId: string;
  ids: readonly string[];
  spaces: RemovedBySpace;
}): Promise<void> {
  if (input.ids.length === 0) return;
  const offered = assertArchivable(input.ids, input.spaces);
  const { db } = await import("@synap/database");
  const { playbooksRouter } = await import("../../routers/playbooks.js");
  for (const id of input.ids) {
    const ctx = {
      db,
      authenticated: true,
      userId: input.userId,
      workspaceId: offered.get(id),
    } as unknown as Context;
    await playbooksRouter
      .createCaller(ctx)
      .archive({ id, reasoning: "The template no longer has it" });
  }
}
