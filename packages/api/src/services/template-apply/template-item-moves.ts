/**
 * An item that CHANGES TEMPLATE, or LEAVES one: what `template-items.ts` offers
 * the person beside the names. Reads here, and the write of one ticked move.
 *
 *   movedFrom     on a playbook or view: the template it came from. Ticked, the
 *                 installed one is TAKEN OVER (same row, the person's edits
 *                 kept; its past runs stay in the space they ran in), from
 *                 this space or another active one, through the one move door
 *                 (`applyMoveToSpace`). The automations that are the
 *                 playbook's or its template's come with it; the person's own
 *                 stay, unless ticked too.
 *   removedItems  on a template: what it no longer ships. A playbook nobody
 *                 edited may be archived; an edited one, and every view (a view
 *                 has no archived state), stays. Absence alone proves nothing:
 *                 a transport can drop a field.
 *
 * Only a row that SAYS the old template made it is moved or archived
 * (`marketSource.packageSlug`, `installedByPackage`). One that says nothing is
 * the person's, whatever its name and wherever it sits.
 */

import {
  and,
  asc,
  automations,
  db,
  decideTemplateName,
  drizzleSql,
  eq,
  inArray,
  isNull,
  ne,
  or,
  pickTemplateItemRow,
  playbookAutomations,
  playbookInLanguage,
  playbooks,
  readFormerNames,
  readTemplateLabelsHere,
  TEMPLATE_ITEMS_MAX,
  viewNameStamp,
  views,
  workspaces,
} from "@synap/database";
import type { Playbook, View } from "@synap/database/schema";
import { dispatchOwed, oweEvent } from "@synap/events";
import {
  MARKET_SOURCE_KEY,
  readMarketSource,
} from "../capabilities/market-source.js";
import { INSTALLED_BY_PACKAGE_KEY } from "../automations/server-metadata.js";
import { LINK_ROLE } from "../playbooks/playbook-automation-links.js";
import { planPlaybookReconcile } from "../playbooks/playbook-market-source.js";
import {
  findArchivedTemplatePlaybookRow,
  findTemplatePlaybookRow,
  playbookNameStamp,
} from "../playbooks/template-playbook-names.js";

/**
 * The move door, loaded only when something moves: it reaches the routers, and
 * every template install runs this file.
 */
const moveDoor = () => import("../move-to-space.js");

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : {};
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;

export interface TemplateItemMove {
  /** `move:<what>:<row id>`: what the person ticks. */
  id: string;
  what: "playbook" | "view";
  rowId: string;
  /** Its name in the template: what is left out while it waits elsewhere. */
  item: string;
  /** Its key in the template (playbooks). */
  key: string | null;
  from: string;
  /** The name it takes with the move; the same as `from` when it keeps it. */
  to: string;
  fromTemplate: string;
  fromSpaceId: string;
  fromSpaceName: string;
  /** It is already in this space: only its template changes. */
  stays?: true;
  /** A playbook's fields the new template changes, and the person's it keeps. */
  updates: string[];
  keeps: string[];
  /** Why the pod would refuse the move. It is then said, never offered. */
  refused: string | null;
  /** The automations that come with a playbook, by name. */
  brings: string[];
  /** The person's own automations that run it: each its own choice. */
  own: Array<{
    /** `carry:automation:<row id>`. */
    id: string;
    rowId: string;
    name: string;
    refused: string | null;
    warnings: string[];
    /** They said no to it before (`withTheirNos`). */
    declined?: boolean;
    /** It was not on their page: no answer to it, and it stays behind. */
    unseen?: true;
  }>;
  /** What the move lets lapse (an automation's approval). */
  warnings: string[];
  declined?: boolean;
}

/** A view the new template makes again, because the old one cannot be moved. */
export interface TemplateItemDouble {
  name: string;
  /** The space where the first one stays. */
  fromSpaceId: string;
  spaceName: string;
}

const NOT_IN = "a space you are not in";

/** A move without the words of the space it comes from: its name there, too. */
export const withoutItsSpace = (
  m: TemplateItemMove,
  space: string
): TemplateItemMove => ({
  ...m,
  from: m.item,
  to: m.item,
  fromSpaceName: space,
  brings: [],
  own: [],
  warnings: [],
});

/**
 * As `userId` may read them: a space they are not in keeps its name, and what
 * its people wrote. Nothing comes from there: only somebody of it may move it.
 */
async function asReadBy(
  userId: string,
  found: {
    moves: TemplateItemMove[];
    settled: string[];
    doubles: TemplateItemDouble[];
  }
): Promise<typeof found> {
  const ids = [...found.moves, ...found.doubles].map((i) => i.fromSpaceId);
  if (ids.length === 0) return found;
  const { validateWorkspaceAccess } =
    await import("../../utils/workspace-membership.js");
  const may = new Set(await validateWorkspaceAccess(userId, ids));
  return {
    ...found,
    moves: found.moves.map((m) =>
      may.has(m.fromSpaceId)
        ? m
        : {
            ...withoutItsSpace(m, NOT_IN),
            refused: "only somebody of that space can move it",
          }
    ),
    doubles: found.doubles.map((d) =>
      may.has(d.fromSpaceId) ? d : { ...d, spaceName: NOT_IN }
    ),
  };
}

export interface MoveScope {
  /** null: a space about to be made. */
  workspaceId: string | null;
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
    ? {
        name,
        movedFrom,
        key: str(e.key),
        formerNames: e.formerNames,
        element,
      }
    : null;
};

/**
 * The items this template takes over from another one, the ids of those it
 * already took, and the views it can only make a second time. `userId` asks the move door whether that person may; without
 * it, only what waits is read.
 */
export async function planItemMoves(
  scope: MoveScope,
  userId?: string
): Promise<{
  moves: TemplateItemMove[];
  settled: string[];
  doubles: TemplateItemDouble[];
}> {
  const moves: TemplateItemMove[] = [];
  const doubles: TemplateItemDouble[] = [];
  const settled: string[] = [];
  const { workspaceId, packageSlug } = scope;
  const wanted = (elements: readonly unknown[] | undefined) =>
    (elements ?? [])
      .slice(0, TEMPLATE_ITEMS_MAX)
      .flatMap((e) => itemOf(e) ?? [])
      .filter((i) => i.movedFrom !== packageSlug);
  const movedPlaybooks = wanted(scope.playbooks);
  const movedViews = wanted(scope.views);
  if (!packageSlug || movedPlaybooks.length + movedViews.length === 0)
    return { moves, settled, doubles };

  const space = {
    id: workspaces.id,
    name: workspaces.name,
    packageSlug: workspaces.packageSlug,
  };
  type Held<R> = {
    row: R;
    space: { id: string; name: string; packageSlug: string | null };
  };
  /** This space first: an extension takes over its host's own item. */
  const here = <R>(rows: Held<R>[]) => [
    ...rows.filter((r) => r.space.id === workspaceId),
    ...rows.filter((r) => r.space.id !== workspaceId),
  ];
  const sources = (items: typeof movedViews) => [
    ...new Set(items.map((i) => i.movedFrom)),
  ];
  const add = async (
    what: TemplateItemMove["what"],
    item: (typeof movedViews)[number],
    hit: Held<{ id: string; name: string }>,
    stamp: string | null,
    fields: { updates: string[]; keeps: string[] }
  ) => {
    const named = decideTemplateName({
      live: hit.row.name,
      declared: item.name,
      formerNames: readFormerNames(item.formerNames),
      stamp,
    });
    const stays = hit.space.id === workspaceId;
    const linked =
      what === "playbook"
        ? await linkedAutomations(hit.row.id, hit.space.id)
        : [];
    if (stays) settled.push(...linked.map((a) => carryId(a.id)));
    const mine = stays ? [] : linked.filter((a) => !a.comes(item.movedFrom));
    // Asked as the person: what they may do, and what it would cost.
    const outlook = async (
      leave: string[]
    ): Promise<{ refused: string | null; warnings: string[] }> => {
      if (!userId || !workspaceId || stays)
        return { refused: null, warnings: [] };
      return (await moveDoor()).moveOutlook({
        userId,
        objectType: what,
        objectId: hit.row.id,
        workspaceId,
        leave,
      });
    };
    const all = mine.map((a) => a.id);
    const base = await outlook(all);
    const own: TemplateItemMove["own"] = [];
    for (const a of mine) {
      const withIt = await outlook(all.filter((id) => id !== a.id));
      own.push({
        id: carryId(a.id),
        rowId: a.id,
        name: a.name,
        refused: base.refused === null ? withIt.refused : null,
        warnings: withIt.warnings.filter((w) => !base.warnings.includes(w)),
      });
    }
    moves.push({
      id: `move:${what}:${hit.row.id}`,
      what,
      rowId: hit.row.id,
      item: item.name,
      key: item.key,
      from: hit.row.name,
      to: named === "rename" ? item.name : hit.row.name,
      fromTemplate: item.movedFrom,
      fromSpaceId: hit.space.id,
      fromSpaceName: hit.space.name,
      ...(stays ? { stays } : {}),
      ...fields,
      refused: base.refused,
      brings: stays
        ? []
        : linked.filter((a) => a.comes(item.movedFrom)).map((a) => a.name),
      own,
      warnings: base.warnings,
    });
  };

  if (movedPlaybooks.length > 0) {
    const rows = here(
      (await db
        .select({ row: playbooks, space })
        .from(playbooks)
        .innerJoin(workspaces, eq(workspaces.id, playbooks.workspaceId))
        .where(
          and(
            ne(playbooks.status, "archived"),
            isNull(workspaces.archivedAt),
            inArray(
              drizzleSql`${playbooks.metadata} #>> '{marketSource,packageSlug}'`,
              sources(movedPlaybooks)
            )
          )
        )
        .orderBy(
          asc(playbooks.createdAt),
          asc(playbooks.id)
        )) as Held<Playbook>[]
    );
    // Its criteria in the pod's language, as this template's apply makes them
    // (`template-definition-labels.ts`).
    const inLanguage = await readTemplateLabelsHere(db, {
      workspaceId: workspaceId ?? null,
      packageSlug,
    });
    for (const item of movedPlaybooks) {
      const mine:
        Awaited<ReturnType<typeof findTemplatePlaybookRow>> | undefined =
        workspaceId
          ? await findTemplatePlaybookRow({
              workspaceId,
              packageSlug,
              element: item.element,
            })
          : undefined;
      const owner: string | undefined = mine
        ? readMarketSource(bag(mine.metadata))?.packageSlug
        : undefined;
      if (mine && owner === packageSlug && workspaceId)
        settled.push(
          `move:playbook:${mine.id}`,
          ...(await linkedAutomations(mine.id, workspaceId)).map((a) =>
            carryId(a.id)
          )
        );
      // Already this template's, or the person's own playbook of that name.
      if (mine && owner !== item.movedFrom) continue;
      const hit = pickTemplateItemRow(
        rows.filter(
          (r) =>
            readMarketSource(bag(r.row.metadata))?.packageSlug ===
            item.movedFrom
        ),
        {
          name: item.name,
          formerNames: readFormerNames(item.formerNames),
          key: item.key,
        },
        ({ row }) => ({
          name: row.name,
          stamp: playbookNameStamp(row, item.movedFrom),
          key: readMarketSource(bag(row.metadata))?.key,
        })
      );
      if (!hit) continue;
      const source = readMarketSource(bag(hit.row.metadata))!;
      // The merge the update runs once the playbook is this template's.
      const plan = planPlaybookReconcile({
        row: {
          ...(hit.row as unknown as Bag),
          metadata: {
            ...bag(hit.row.metadata),
            [MARKET_SOURCE_KEY]: { ...source, packageSlug },
          },
        },
        templateElement: playbookInLanguage(item.element, inLanguage),
        packageSlug,
        packageVersion: source.packageVersion,
      });
      await add(
        "playbook",
        item,
        hit,
        playbookNameStamp(hit.row, item.movedFrom),
        { updates: plan.applied, keeps: [...plan.ownerOwned, ...plan.held] }
      );
    }
  }

  if (movedViews.length > 0) {
    const madeBy = (v: View) => str(bag(v.metadata).installedByPackage);
    const rows = here(
      (await db
        .select({ row: views, space })
        .from(views)
        .innerJoin(workspaces, eq(workspaces.id, views.workspaceId))
        .where(
          and(
            isNull(workspaces.archivedAt),
            or(
              ...(workspaceId ? [eq(workspaces.id, workspaceId)] : []),
              inArray(
                drizzleSql`${views.metadata} ->> 'installedByPackage'`,
                sources(movedViews)
              ),
              inArray(workspaces.packageSlug, sources(movedViews))
            )
          )
        )
        .orderBy(asc(views.createdAt), asc(views.id))) as Held<View>[]
    );
    const read = ({ row }: Held<View>) => ({
      name: row.name,
      stamp: viewNameStamp(row.metadata),
    });
    for (const item of movedViews) {
      const like = {
        name: item.name,
        formerNames: readFormerNames(item.formerNames),
      };
      // Already here as this template's, or as the person's own.
      const mine = pickTemplateItemRow(
        rows.filter(
          (r) => r.space.id === workspaceId && madeBy(r.row) !== item.movedFrom
        ),
        like,
        read
      );
      if (mine) {
        if (madeBy(mine.row) === packageSlug)
          settled.push(`move:view:${mine.row.id}`);
        continue;
      }
      const hit = pickTemplateItemRow(
        rows.filter((r) => madeBy(r.row) === item.movedFrom),
        like,
        read
      );
      if (hit)
        await add("view", item, hit, viewNameStamp(hit.row.metadata), {
          updates: [],
          keeps: [],
        });
      if (hit) continue;
      // It may be the old template's, but it does not say so: it stays.
      const unsaid = pickTemplateItemRow(
        rows.filter(
          (r) =>
            r.space.id !== workspaceId &&
            r.space.packageSlug === item.movedFrom &&
            madeBy(r.row) === null
        ),
        like,
        read
      );
      if (unsaid)
        doubles.push({
          name: item.name,
          fromSpaceId: unsaid.space.id,
          spaceName: unsaid.space.name,
        });
    }
  }
  const found = { moves, settled, doubles };
  return userId ? asReadBy(userId, found) : found;
}

const carryId = (automationId: string) => `carry:automation:${automationId}`;

/**
 * The automations of `spaceId` a playbook would take with it (the move door's
 * rule: every linked one but a starter). `comes`: it is the playbook's own (a
 * trigger it declares) or its template's; any other is the person's.
 */
async function linkedAutomations(playbookId: string, spaceId: string) {
  const { STARTER_AUTOMATION_ROLE } =
    await import("@synap-core/types/processes");
  const rows = await db
    .select({
      id: automations.id,
      name: automations.name,
      metadata: automations.metadata,
      role: playbookAutomations.role,
    })
    .from(playbookAutomations)
    .innerJoin(
      automations,
      eq(automations.id, playbookAutomations.automationId)
    )
    .where(
      and(
        eq(playbookAutomations.playbookId, playbookId),
        eq(automations.workspaceId, spaceId)
      )
    );
  return rows
    .filter((r) => r.role !== STARTER_AUTOMATION_ROLE)
    .map((r) => ({
      id: r.id,
      name: r.name,
      comes: (template: string) =>
        r.role === "activator" ||
        r.role === LINK_ROLE ||
        bag(r.metadata)[INSTALLED_BY_PACKAGE_KEY] === template,
    }));
}

/** The person's automations that stay: every one they did not tick. */
const leftBehind = (
  move: TemplateItemMove,
  ticked: ReadonlySet<string>
): string[] => move.own.filter((a) => !ticked.has(a.id)).map((a) => a.rowId);

/**
 * Why the pod would refuse this ticked move, with just the automations ticked
 * beside it; null when it would not. Asked before anything is written.
 */
export async function refusalOf(
  move: TemplateItemMove,
  to: { workspaceId: string; userId: string; ticked: ReadonlySet<string> }
): Promise<string | null> {
  if (move.fromSpaceId === to.workspaceId) return null;
  const { refused } = await (
    await moveDoor()
  ).moveOutlook({
    userId: to.userId,
    objectType: move.what,
    objectId: move.rowId,
    workspaceId: to.workspaceId,
    leave: leftBehind(move, to.ticked),
  });
  return refused;
}

/**
 * Take one ticked item over, as the person who ticked it. The move first, then
 * its new publisher and name in one write: stopped in between, it is here and
 * still the old template's, so it is offered again and finishes. A view owes
 * its fact with that write, as its own update door does; a playbook's update
 * has none in the fact catalog.
 */
export async function takeOverItem(
  move: TemplateItemMove,
  to: {
    workspaceId: string;
    packageSlug: string;
    userId: string;
    /** Every ticked id: the person's own automations it names come too. */
    ticked: ReadonlySet<string>;
  }
): Promise<string[]> {
  const { workspaceId, packageSlug, userId } = to;
  // The move door's own sentences: an approval that lapses is said.
  const warnings =
    move.fromSpaceId === workspaceId
      ? []
      : (
          await (
            await moveDoor()
          ).applyMoveToSpace({
            userId,
            objectType: move.what,
            objectId: move.rowId,
            workspaceId,
            leave: leftBehind(move, to.ticked),
          })
        ).warnings;
  // Renamed only while it has the name that was shown.
  const named = move.to !== move.from;
  if (move.what === "playbook") {
    const source = {
      packageSlug,
      ...(move.key ? { key: move.key } : {}),
    };
    // The baseline stays: what the person edited is still known as theirs.
    const taken = drizzleSql`jsonb_set(${playbooks.metadata}, '{marketSource}', (${playbooks.metadata} -> 'marketSource') || ${JSON.stringify(source)}::jsonb)`;
    await db
      .update(playbooks)
      .set({
        metadata: named
          ? drizzleSql`CASE WHEN ${playbooks.name} = ${move.from} THEN jsonb_set(${taken}, '{marketSource,baseline,name}', to_jsonb(${move.to}::text), true) ELSE ${taken} END`
          : taken,
        ...(named
          ? {
              name: drizzleSql`CASE WHEN ${playbooks.name} = ${move.from} THEN ${move.to} ELSE ${playbooks.name} END`,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(playbooks.id, move.rowId),
          drizzleSql`${playbooks.metadata} #>> '{marketSource,packageSlug}' = ${move.fromTemplate}`
        )
      );
    return warnings;
  }
  const taken = drizzleSql`${views.metadata} || jsonb_build_object('installedByPackage', ${packageSlug}::text)`;
  const owed = await db.transaction(async (tx) => {
    const [view] = await tx
      .update(views)
      .set({
        metadata: named
          ? drizzleSql`CASE WHEN ${views.name} = ${move.from} THEN ${taken} || jsonb_build_object('nameFromTemplate', ${move.to}::text) ELSE ${taken} END`
          : taken,
        ...(named
          ? {
              name: drizzleSql`CASE WHEN ${views.name} = ${move.from} THEN ${move.to} ELSE ${views.name} END`,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(views.id, move.rowId),
          drizzleSql`${views.metadata} ->> 'installedByPackage' = ${move.fromTemplate}`
        )
      )
      .returning({ name: views.name });
    // Another update of the same template took it over first.
    if (!view) return null;
    return oweEvent(tx, {
      subjectType: "view",
      action: "update",
      subjectId: move.rowId,
      userId,
      workspaceId,
      data: { id: move.rowId, name: view.name },
      delivery: "full",
    });
  });
  if (owed) await dispatchOwed(owed);
  return warnings;
}

export interface RemovedTemplateItem {
  /** `archive:playbook:<row id>` when the person may archive it. */
  id: string;
  what: "playbook" | "view";
  rowId: string;
  name: string;
  /**
   * `offer`: nobody changed it, a person may archive it; `edited`: the person
   * changed it, kept; `no-archive`: a view, kept.
   */
  state: "offer" | "edited" | "no-archive";
  declined?: boolean;
}

/** What this space still holds of the items its template removed. Reads only. */
export async function planRemovedItems(input: {
  workspaceId: string;
  packageSlug: string;
  /** The template's `removedItems` (untyped wire). */
  removedItems: unknown;
}): Promise<{ removed: RemovedTemplateItem[]; settled: string[] }> {
  const { workspaceId, packageSlug } = input;
  const declared = bag(input.removedItems);
  const names = (v: unknown) =>
    (Array.isArray(v) ? v : [])
      .slice(0, TEMPLATE_ITEMS_MAX)
      .filter((n): n is string => typeof n === "string" && n.trim() !== "");
  const removed: RemovedTemplateItem[] = [];
  const settled: string[] = [];
  const mine = (row: Playbook | undefined): row is Playbook =>
    !!row && readMarketSource(bag(row.metadata))?.packageSlug === packageSlug;
  for (const name of names(declared.playbooks)) {
    const ref = { workspaceId, packageSlug, element: { name } };
    const row = await findTemplatePlaybookRow(ref);
    if (mine(row)) {
      removed.push({
        id: `archive:playbook:${row.id}`,
        what: "playbook",
        rowId: row.id,
        name: row.name,
        state: isPlaybookEdited(row, packageSlug) ? "edited" : "offer",
      });
      continue;
    }
    const archived = await findArchivedTemplatePlaybookRow(ref);
    if (mine(archived)) settled.push(`archive:playbook:${archived.id}`);
  }
  const viewNames = names(declared.views);
  if (viewNames.length > 0) {
    const rows = (
      (await db
        .select()
        .from(views)
        .where(eq(views.workspaceId, workspaceId))) as View[]
    ).filter((v) => bag(v.metadata).installedByPackage === packageSlug);
    for (const name of viewNames) {
      const row = pickTemplateItemRow(rows, { name, formerNames: [] }, (v) => ({
        name: v.name,
        stamp: viewNameStamp(v.metadata),
      }));
      if (row)
        removed.push({
          id: `archive:view:${row.id}`,
          what: "view",
          rowId: row.id,
          name: row.name,
          state: "no-archive",
        });
    }
  }
  return { removed, settled };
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
  });
  return plan.ownerOwned.length > 0 || plan.held.length > 0;
}

/** What names a playbook in a layer-2 body, beside the playbooks themselves. */
interface HoldsItems {
  views?: unknown;
  playbooks?: unknown;
  automations?: unknown;
  actionPlacements?: unknown;
}

/**
 * The template without the items that still sit in another one: a copy made
 * here would be their double. What names such a playbook (an automation, a
 * button) waits with it. Every pass applies the template so, and the person's
 * tick is what brings the item.
 */
export function withoutItemsElsewhere<T extends HoldsItems>(
  template: T,
  moves: readonly TemplateItemMove[]
): T {
  if (moves.length === 0) return template;
  const away = (what: TemplateItemMove["what"]) =>
    new Set(moves.filter((m) => m.what === what).map((m) => m.item));
  const playbooks = away("playbook");
  const views = away("view");
  const nameOf = (e: unknown) => str(bag(e).name) ?? str(bag(e).displayName);
  const without = (key: keyof HoldsItems, waits: (e: Bag) => boolean) =>
    Array.isArray(template[key])
      ? {
          [key]: (template[key] as unknown[]).filter((e) => !waits(bag(e))),
        }
      : {};
  const flowNames = (e: Bag) => {
    const nodes = bag(e.flowDefinition ?? e.flow).nodes;
    return (Array.isArray(nodes) ? nodes : []).map(
      (n) => bag(bag(n).data).playbookName
    );
  };
  return {
    ...template,
    ...without("views", (e) => views.has(nameOf(e) ?? "")),
    ...without("playbooks", (e) => playbooks.has(nameOf(e) ?? "")),
    ...without("automations", (e) =>
      flowNames(e).some((n) => typeof n === "string" && playbooks.has(n))
    ),
    ...without(
      "actionPlacements",
      (e) => e.kind === "playbook" && playbooks.has(String(e.ref))
    ),
  };
}
