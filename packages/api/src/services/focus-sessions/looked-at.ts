/**
 * "WHAT I LOOKED AT" — the names on an ask's provenance, resolved for the
 * person reading it.
 *
 * The agent declares `{kind, id}` only (`AskLookedAtRefSchema` strips any
 * title it sends), and the declaring door floors each ref against the WRITER
 * (`findUnreachableOutputRefs`). This is the READ half: each name is resolved
 * through the READER's access floor — the registered `VisibilityRule` for the
 * kind, via `scopedDb` — so a name is never shown to someone who could not open
 * the thing, and a rename shows up. A ref the reader cannot see (moved,
 * deleted, never theirs) is DROPPED, indistinguishable from one that does not
 * exist.
 *
 * The hand-back's `show` (decision 79eb0b7b: what the person is shown) is
 * resolved by the SAME rule in the same reads: its refs are floored on write
 * like `lookedAt`, and a name is a name whoever cites it.
 */

import { inArray } from "@synap/database";
import {
  entities,
  documents,
  views,
  automations,
  playbooks,
} from "@synap/database/schema";
import type { SlotAskLookedAt, SlotAskRead } from "@synap/playbooks";
import type { SlotAnchor } from "@synap-core/types/ask";
// The BARREL: importing it runs `registry.ts`'s registrations, without which
// `scopedDb` throws on every table.
import { AccessContext, scopedDb } from "../../access/index.js";
import { isUuid } from "@synap-core/types/property-render";

type Named = { id: string; title?: string | null; name?: string | null };

/** `kind:id` → display name, for the refs `userId` may see. */
async function visibleNames(
  userId: string,
  refs: readonly SlotAskLookedAt[]
): Promise<Map<string, string | null>> {
  const byKind = new Map<string, string[]>();
  for (const r of refs) {
    if (!isUuid(r.id)) continue;
    const ids = byKind.get(r.kind) ?? [];
    if (!ids.includes(r.id)) ids.push(r.id);
    byKind.set(r.kind, ids);
  }
  const scoped = scopedDb(AccessContext.operator({ userId }));
  const read = async (
    kind: SlotAskLookedAt["kind"],

    table: any,
    nameColumn: "title" | "name"
  ): Promise<Array<[string, string | null]>> => {
    const ids = byKind.get(kind);
    if (!ids?.length) return [];
    const rows = await scoped.findMany<Named>(table, {
      where: inArray(table.id, ids),
      columns: { id: true, [nameColumn]: true },
    });
    return rows.map((r) => [`${kind}:${r.id}`, r[nameColumn] ?? null]);
  };
  const found = await Promise.all([
    read("entity", entities, "title"),
    read("document", documents, "title"),
    read("view", views, "name"),
    read("automation", automations, "name"),
    read("playbook", playbooks, "name"),
  ]);
  return new Map(found.flat());
}

/** True when an ask cites any ref this module names (`lookedAt`, `show`). */
function askCitesRefs(
  ask:
    | { lookedAt?: readonly unknown[]; show?: readonly unknown[] }
    | null
    | undefined
): boolean {
  return Boolean(ask?.lookedAt?.length || ask?.show?.length);
}

/** One cited list, named: visible refs gain their `title`, the rest are dropped. */
function nameRefs(
  refs: readonly SlotAskLookedAt[],
  names: Map<string, string | null>
): SlotAskLookedAt[] {
  const resolved: SlotAskLookedAt[] = [];
  for (const ref of refs) {
    const key = `${ref.kind}:${ref.id}`;
    if (!names.has(key)) continue;
    const title = names.get(key);
    resolved.push({
      kind: ref.kind,
      id: ref.id,
      ...(title ? { title } : {}),
    });
  }
  return resolved;
}

/**
 * Resolve every `ask.lookedAt` and `ask.show` on these items for `userId`:
 * visible refs gain their `title` (absent when the object has none),
 * invisible ones are dropped. Items with no cited ref are returned untouched,
 * and no query runs when none has any.
 */
export async function resolveLookedAtForReader<
  T extends { ask?: SlotAskRead | null },
>(userId: string, items: T[]): Promise<T[]> {
  const all = items.flatMap((i) => [
    ...(i.ask?.lookedAt ?? []),
    ...(i.ask?.show ?? []),
  ]);
  if (all.length === 0) return items;
  const names = await visibleNames(userId, all);
  return items.map((item) => {
    const ask = item.ask;
    if (!ask || !askCitesRefs(ask)) return item;
    return {
      ...item,
      ask: {
        ...ask,
        ...(ask.lookedAt ? { lookedAt: nameRefs(ask.lookedAt, names) } : {}),
        ...(ask.show ? { show: nameRefs(ask.show, names) } : {}),
      },
    };
  });
}

/**
 * The anchor of each item, kept only when THIS reader can read the anchored
 * document, view or entity (the same `scopedDb` floor as the names above, one read
 * per kind for the whole page) and given the object's live `anchorTitle`. An
 * anchor the reader cannot read is DROPPED, so neither its id nor its title
 * reaches them. An id that is not a uuid cannot be read: dropped too.
 */
export async function withReadableAnchors<T extends { anchor?: SlotAnchor }>(
  userId: string,
  items: T[]
): Promise<T[]> {
  const refOf = (a: SlotAnchor): SlotAskLookedAt =>
    a.kind === "document"
      ? { kind: "document", id: a.documentId }
      : a.kind === "view"
        ? { kind: "view", id: a.viewId }
        : { kind: "entity", id: a.entityId };
  const refs = items.flatMap((i) => (i.anchor ? [refOf(i.anchor)] : []));
  if (refs.length === 0) return items;
  const names = await visibleNames(userId, refs);
  return items.map((item) => {
    if (!item.anchor) return item;
    const ref = refOf(item.anchor);
    const key = `${ref.kind}:${ref.id}`;
    if (!names.has(key)) {
      const { anchor: _dropped, ...rest } = item;
      return rest as T;
    }
    const title = names.get(key)?.trim();
    return title ? ({ ...item, anchorTitle: title } as T) : item;
  });
}

/** The kinds `visibleNames` reads a name for: a slot ref of another kind stays as stored. */
const NAMED_REF_KINDS: ReadonlySet<string> = new Set<SlotAskLookedAt["kind"]>([
  "entity",
  "document",
  "view",
  "automation",
  "playbook",
]);

/**
 * ONE slot as the ask card reads it (`sessions.ask`, frame contract 23): its
 * `lookedAt` / `show` named as above, and its `ref` (what the ask is about)
 * named by the SAME floor (finding 38e385c9: the card's chip read the kind's
 * noun, "Entity"). A ref this reader may see gains its `title`; one they may
 * not see keeps what was stored (`{kind, id}`, which the slot already
 * carried) and gains no name: never a name to someone who could not open it.
 */
export async function nameAskSlotForReader<T extends object>(
  userId: string,
  slot: T
): Promise<T> {
  const raw = (slot as { ref?: unknown }).ref as
    { kind?: unknown; id?: unknown } | null | undefined;
  const ref =
    raw &&
    typeof raw === "object" &&
    typeof raw.kind === "string" &&
    typeof raw.id === "string" &&
    NAMED_REF_KINDS.has(raw.kind) &&
    isUuid(raw.id)
      ? { kind: raw.kind as SlotAskLookedAt["kind"], id: raw.id }
      : null;
  const [[named], names] = await Promise.all([
    resolveLookedAtForReader(userId, [
      slot as T & { ask?: SlotAskRead | null },
    ]),
    ref ? visibleNames(userId, [ref]) : Promise.resolve(null),
  ]);
  const title = ref ? names?.get(`${ref.kind}:${ref.id}`) : null;
  // Where it was asked (`anchor`): kept, and titled, only for a reader who can
  // read that object (`withReadableAnchors`).
  const [out] = await withReadableAnchors(userId, [named!] as Array<
    T & { anchor?: SlotAnchor }
  >);
  return title ? { ...out!, ref: { ...(raw as object), title } } : out!;
}
