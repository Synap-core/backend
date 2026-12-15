/**
 * The views a folder import makes (founder, 15 Dec 2026, default 1 of the
 * structured vault import): one list per top-level folder that has notes,
 * listing what the import made from that folder (its notes and the records
 * drawn out of them), in the import's space. None per sub-folder, none for
 * the files at the root. Pure.
 *
 * Made on a folder's FIRST import only: a view has no stable key, so a re-run
 * would make a twin. A folder note is a note like the others here.
 */
import type {
  CompositeCreateViewOp,
  CompositeProposalOperation,
} from "@synap-core/types/proposals";

/** A top-level folder needs at least this many records to get a view. */
const MIN_RECORDS = 2;

export function planFolderViews(args: {
  /** The import's items, in the order `refOfItem` reads them. */
  items: ReadonlyArray<{ path: ReadonlyArray<string> }>;
  /** The op ref of item i's own note (undefined: the item made none). */
  refOfItem: (i: number) => string | undefined;
  operations: ReadonlyArray<CompositeProposalOperation>;
  workspaceId?: string | null;
}): CompositeCreateViewOp[] {
  const created = new Set(
    args.operations.flatMap((o) =>
      o.op === "create_entity" && o.ref && !o.existingEntityId ? [o.ref] : []
    )
  );
  const itemRefs = new Set<string>();
  args.items.forEach((_, i) => {
    const ref = args.refOfItem(i);
    if (ref) itemRefs.add(ref);
  });
  // What each note's own records are: the created records it references that
  // are not themselves notes of this import (a link to another note is not
  // a record drawn out of it).
  const drawn = new Map<string, string[]>();
  for (const o of args.operations) {
    if (
      o.op === "create_relation" &&
      o.type === "references" &&
      itemRefs.has(o.sourceRef) &&
      !itemRefs.has(o.targetRef) &&
      created.has(o.targetRef)
    ) {
      const list = drawn.get(o.sourceRef) ?? [];
      list.push(o.targetRef);
      drawn.set(o.sourceRef, list);
    }
  }
  const byFolder = new Map<string, string[]>();
  args.items.forEach((item, i) => {
    const top = item.path[0];
    const ref = args.refOfItem(i);
    if (!top || !ref || !created.has(ref)) return;
    const list = byFolder.get(top) ?? [];
    list.push(ref, ...(drawn.get(ref) ?? []));
    byFolder.set(top, list);
  });
  const views: CompositeCreateViewOp[] = [];
  let k = 0;
  for (const [folder, refs] of byFolder) {
    const entityRefs = [...new Set(refs)];
    if (entityRefs.length < MIN_RECORDS) continue;
    views.push({
      op: "create_view",
      ref: `folder-view-${k++}`,
      name: folder,
      viewType: "list",
      ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
      entityRefs,
    });
  }
  return views;
}
