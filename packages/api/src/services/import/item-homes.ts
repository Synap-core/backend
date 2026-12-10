/**
 * Where each item of an import lands (wave 1 of the intake plan, document
 * 2de4a760; founder decision 1ca54306: "check each item; unplaced items
 * refused by path").
 *
 * An import names no workspace when its items belong in several. Each item
 * then has its OWN home, decided at filing, in this order:
 *
 *  1. the item's own `workspaceId` (the caller named it: the CLI's
 *     `--home-map`), refused when it is outside the key's reach;
 *  2. a folder or title matching a space's name (`matchWorkspaceFromPath`),
 *     only when the run names no workspace (a caller who names one gets
 *     exactly that, never a re-route by a folder's name);
 *  3. none: the record falls back to the run's space, and for a key limited
 *     to spaces an item with no space at all is refused by its path
 *     (`fenceImportGraphOperations`).
 *
 * "The key's reach" is the person's memberships the calling key may create
 * records in (`keyWritableSpaceIds`). The same list is what the AI structurer
 * is offered, so it can never pick a space the fence would refuse.
 */

import { TRPCError } from "@trpc/server";
import {
  eq,
  getRequestGrant,
  isFullAccessGrant,
  resolveKindWritePin,
  workspaceMembers,
  workspaces,
  type db as Db,
  type KeyGrant,
} from "@synap/database";
import { allowedQualifiers } from "@synap/governance-policy/grants";
import { spacesOfScopeRows } from "@synap-core/types/grants";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import {
  matchWorkspaceFromPath,
  resolveItemHome,
} from "../../import/item-home.js";
import { isFencedGrant } from "../../access/grant-door-fence.js";
import {
  fenceImportGraphOperations,
  needsAHome,
} from "../capture-agent/fenced-capture-graph.js";
import type { ImportItem } from "../../import/import-items.js";

/**
 * The spaces the request's key may create records in, or `null` when the key
 * is not narrowed by space (no grant, full access, or a scope that creates
 * records with no space pin). A scope that creates no record (reads only, or
 * other subjects) adds no space; a pod-wide read adds none either.
 */
export function keyWritableSpaceIds(
  grant: KeyGrant | undefined = getRequestGrant()
): ReadonlySet<string> | null {
  if (!grant || isFullAccessGrant(grant)) return null;
  const out = new Set<string>();
  for (const scope of grant.scopes) {
    const kinds = allowedQualifiers(scope, "entity", "create");
    if (kinds !== "all" && kinds.length === 0) continue;
    const spaces = spacesOfScopeRows(scope);
    if (spaces === null) continue;
    if (spaces === "anywhere") return null;
    for (const id of spaces) out.add(id);
  }
  return out;
}

/**
 * The spaces an import may place items in: the person's memberships the
 * calling key may create records in (`keyWritableSpaceIds`). No cap: a cap
 * dropped grant spaces silently.
 */
export async function reachableImportWorkspaces(
  database: typeof Db,
  userId: string
): Promise<Array<{ id: string; name: string; description?: string }>> {
  const writable = keyWritableSpaceIds();
  const rows = await database
    .select({
      id: workspaces.id,
      name: workspaces.name,
      description: workspaces.description,
    })
    .from(workspaces)
    .innerJoin(
      workspaceMembers,
      eq(workspaceMembers.workspaceId, workspaces.id)
    )
    .where(eq(workspaceMembers.userId, userId));
  return rows
    .filter((w) => writable === null || writable.has(w.id))
    .map((w) => ({
      id: w.id,
      name: w.name,
      ...(w.description ? { description: w.description } : {}),
    }));
}

/** An import item as the doors receive it. */
export interface ImportInputItem {
  path: string;
  /** The space this item goes to, when the caller names one. */
  workspaceId?: string;
}

/**
 * Refuse, before anything is read or filed, an import whose items name a
 * space outside the key's reach (`reachable`: the import's space list,
 * `resolveProfileHints().availableWorkspaces`). Names each item.
 */
export function refuseItemWorkspacesOutsideReach(
  items: ReadonlyArray<ImportInputItem>,
  reachable: ReadonlyArray<{ id: string }>
): void {
  const ids = new Set(reachable.map((w) => w.id));
  const outside = items.filter(
    (it) => it.workspaceId !== undefined && !ids.has(it.workspaceId)
  );
  if (outside.length === 0) return;
  const shown = outside
    .slice(0, 20)
    .map((it) => `${it.path} (${it.workspaceId})`)
    .join(", ");
  const more = outside.length > 20 ? ` and ${outside.length - 20} more` : "";
  throw new TRPCError({
    code: "FORBIDDEN",
    message: `${outside.length} item${outside.length === 1 ? " names a workspace" : "s name a workspace"} this import cannot place records in (not a space you are a member of, or outside this key's grant): ${shown}${more}.`,
  });
}

/**
 * The adapted items with the space their input item named
 * (`homeWorkspaceId`). An item read from one file finds it by that file
 * (`sourceFile`); the rows of a single input file (a CSV, an export) take that
 * file's.
 */
export function withNamedHomes<T extends ImportItem>(
  adapted: T[],
  input: ReadonlyArray<ImportInputItem>
): T[] {
  const byPath = new Map(
    input.flatMap((it) =>
      it.workspaceId ? [[it.path, it.workspaceId] as const] : []
    )
  );
  if (byPath.size === 0) return adapted;
  const single = input.length === 1 ? input[0]!.workspaceId : undefined;
  return adapted.map((it) => {
    const named =
      (it.sourceFile ? byPath.get(it.sourceFile) : undefined) ?? single;
    return named ? { ...it, homeWorkspaceId: named } : it;
  });
}

/**
 * Items added from other items (the employers a contacts table names) take
 * the one space every source item named, when they all named the same.
 * In place: the caller may already hold these items.
 */
export function inheritUnanimousHome(
  added: ImportItem[],
  from: ReadonlyArray<ImportItem>
): void {
  const homes = new Set(from.map((it) => it.homeWorkspaceId));
  const [only] = homes;
  if (homes.size !== 1 || !only) return;
  for (const it of added) it.homeWorkspaceId ??= only;
}

/** What the person calls an item: its file, else its folder path and title. */
function itemLabel(item: ImportItem): string {
  return (
    item.sourceFile ?? [...item.path, item.title].filter(Boolean).join("/")
  );
}

/**
 * Each item's home and label, by the op ref the graph gives it (`refs[i]` is
 * `items[i]`'s).
 *
 * `reachable` is the import's space list for path matching; `null` when the
 * run names a workspace (no path matching then, see the module doc).
 */
export function itemHomesByRef(input: {
  items: ReadonlyArray<ImportItem>;
  refs: ReadonlyArray<string>;
  reachable: ReadonlyArray<{ id: string; name: string }> | null;
}): { homeByRef: Map<string, string>; labelByRef: Map<string, string> } {
  const homeByRef = new Map<string, string>();
  const labelByRef = new Map<string, string>();
  const homes = input.items.map(
    (item) =>
      resolveItemHome(item, {}, input.reachable ? [...input.reachable] : [])
        .targetWorkspaceId
  );
  input.items.forEach((item, i) => {
    const ref = input.refs[i];
    if (!ref) return;
    labelByRef.set(ref, itemLabel(item));
    const home = homes[i];
    if (home) homeByRef.set(ref, home);
  });
  return { homeByRef, labelByRef };
}

/**
 * Pin each unpinned new record of a WORKSPACE-scoped kind to its home
 * (`homeOf`), through the one kind-pin rule (`resolveKindWritePin`, as
 * `stampScopeAwareHomesOnOps`). A pod-scope kind stays unpinned: it lands
 * pod-wide, and its home only decides where the key's grant is checked.
 * Without the pin, approval would place it later (the create door's ontology
 * rung), after the key that filed it is gone.
 */
export async function pinWorkspaceKindsToHomes(
  operations: CompositeProposalOperation[],
  homeOf: (
    op: Extract<CompositeProposalOperation, { op: "create_entity" }>
  ) => string | null | undefined,
  getEntityScope: (
    profileSlug: string,
    workspaceId: string
  ) => Promise<"pod" | "workspace">
): Promise<void> {
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i]!;
    if (op.op !== "create_entity") continue;
    if (op.targetWorkspaceId || op.existingEntityId) continue;
    const home = homeOf(op);
    if (!home) continue;
    const pin = resolveKindWritePin({
      entityScope: await getEntityScope(op.profileSlug, home),
      routedWorkspaceId: home,
    });
    if (pin.targetWorkspaceId)
      operations[i] = { ...op, targetWorkspaceId: pin.targetWorkspaceId };
  }
}

/** Where an import's items landed (`placeImportItems`). */
export interface ImportItemPlacement {
  /** op ref → its item's (or folder's) home. */
  homeByRef: Map<string, string>;
  /** op ref → its item's file path, or its folder. */
  labelByRef: Map<string, string>;
  /**
   * The run's space when the run named none and its items were placed: the
   * one space every record lands in, else `null` (several, or some record
   * has none). `undefined` when no item was placed: the caller places the
   * graph as before (`resolveGraphPlacement`).
   */
  placedRunSpace?: string | null;
}

type ScopeOf = (
  profileSlug: string,
  workspaceId: string
) => Promise<"pod" | "workspace">;

/**
 * Give each item of an import its home (module doc), pin the new records of
 * workspace-scoped kinds there, and say which space the run lands in when it
 * named none. Mutates `operations` (pins only; nothing is added or removed).
 */
export async function placeImportItems(input: {
  operations: CompositeProposalOperation[];
  items: ReadonlyArray<ImportItem>;
  refs: ReadonlyArray<string>;
  runWorkspaceId: string | null;
  reachable: ReadonlyArray<{ id: string; name: string }>;
  getEntityScope: ScopeOf;
}): Promise<ImportItemPlacement> {
  const { homeByRef, labelByRef } = itemHomesByRef({
    items: input.items,
    refs: input.refs,
    reachable: input.runWorkspaceId ? null : input.reachable,
  });
  const homeOf = (op: { ref?: string }) =>
    op.ref ? homeByRef.get(op.ref) : undefined;
  await pinWorkspaceKindsToHomes(
    input.operations,
    homeOf,
    input.getEntityScope
  );
  if (input.runWorkspaceId || homeByRef.size === 0)
    return { homeByRef, labelByRef };
  const spaces = new Set<string | undefined>();
  for (const op of input.operations)
    if (op.op === "create_entity")
      spaces.add(op.targetWorkspaceId ?? homeOf(op));
  const [only] = spaces;
  return {
    homeByRef,
    labelByRef,
    placedRunSpace: spaces.size === 1 && only ? only : null,
  };
}

/**
 * For a key limited to spaces: pin every remaining new record of a
 * workspace-scoped kind to the run's space (else approval would place it by
 * ontology, after the key is gone), then check each record where it lands
 * (`fenceImportGraphOperations`), refusing unplaced items by path. A no-op
 * for any other caller. Call before anything durable is written.
 */
export async function fenceImportPlacement(
  operations: CompositeProposalOperation[],
  input: {
    workspaceId: string | null;
    projectId: string | null;
    placement: ImportItemPlacement;
    getEntityScope: ScopeOf;
  }
): Promise<void> {
  if (!isFencedGrant(getRequestGrant())) return;
  const run = input.workspaceId;
  if (run)
    await pinWorkspaceKindsToHomes(operations, () => run, input.getEntityScope);
  await fenceImportGraphOperations(operations, {
    workspaceId: run,
    projectId: input.projectId,
    homeByRef: input.placement.homeByRef,
    labelByRef: input.placement.labelByRef,
  });
}

/**
 * The corpus door's check, before the job is queued (the job runs later, in
 * the worker, where a refusal reaches no caller): an item naming a space
 * outside reach is refused; and for a key limited to spaces, a deterministic
 * run that names no workspace must give every item a home now (its own
 * `workspaceId`, or a folder or title naming a reachable space), or it is
 * refused naming each item. The worker fences again under the same grant.
 */
export async function refuseCorpusPlacementAtEnqueue(
  database: typeof Db,
  input: {
    userId: string;
    workspaceId: string | null | undefined;
    aiStructure?: boolean;
    items: ReadonlyArray<ImportInputItem>;
  }
): Promise<void> {
  const homesNeeded =
    !input.workspaceId &&
    input.aiStructure !== true &&
    isFencedGrant(getRequestGrant());
  // Nothing to check: no read (the common case, a run that names its space).
  if (!homesNeeded && !input.items.some((it) => it.workspaceId)) return;
  const reachable = await reachableImportWorkspaces(database, input.userId);
  refuseItemWorkspacesOutsideReach(input.items, reachable);
  if (!homesNeeded) return;
  const unplaced = input.items.filter((it) => {
    if (it.workspaceId) return false;
    const segments = it.path.split("/").filter(Boolean);
    const file = segments.pop() ?? it.path;
    const title = file.replace(/\.[^.]+$/, "");
    return !matchWorkspaceFromPath({ path: segments, title }, reachable);
  });
  if (unplaced.length > 0)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: needsAHome(unplaced.map((it) => it.path)),
    });
}
