/**
 * A playbook's own PAGE travels with it (founder, 30 Dec 2026: a feature is a
 * playbook with a skill and its page).
 *
 * On a pod, the page is the cell attached to the playbook in its `detail`
 * slot. In a package it is `playbooks[].page`: a cell the SAME package ships in
 * `cells[]`, spelled `cell:<slug>:<key>` as a Home cell and a kind's page are.
 * This file is both directions:
 *
 *   readPlaybookPages    the pages an export writes;
 *   playbookPageProblems a page naming a cell the package does not ship;
 *   applyPlaybookPages   what an install or an update attaches or takes
 *                        back, once the cells are in.
 *
 * Who wins is the rule a space's Home follows (`givenLookAct`,
 * template-home.ts): the page the template gave is replaced by its new one; no
 * page and none ever given is set; a page a person chose, or a template's page
 * they took off, stays as they left it. A version that no longer declares the
 * page takes back only the one it gave (`droppedLookAct`). What was given is
 * kept on the playbook's source link (`marketSource.page`), so it moves with
 * the playbook when another template takes it over.
 *
 * NOT CARRIED: a page that is a view or a document, and the settings of the
 * attached cell. A package names a cell, nothing more.
 */
import {
  and,
  db,
  drizzleSql,
  eq,
  inArray,
  liveLinkWhere,
  ne,
} from "@synap/database";
import { cellInstances, links, playbooks } from "@synap/database/schema";

import { readMarketSource } from "../capabilities/market-source.js";
import { packageCellTypeKey } from "../cells/install-cell-from-definition.js";
import { replaceDetailCellLook } from "../surfaces/attach.js";
import {
  cellInstalled,
  detailLookIdentity,
  droppedLookAct,
  givenLookAct,
} from "../template-apply/template-home.js";
import { isPackagesPlaybook } from "./template-playbook-names.js";

/** The cell each playbook opens on (its type key), by playbook id. */
export async function readPlaybookPages(
  playbookIds: readonly string[]
): Promise<Map<string, string>> {
  const pages = new Map<string, string>();
  if (playbookIds.length === 0) return pages;
  const looks = await db
    .select({
      playbookId: links.fromId,
      toType: links.toType,
      toId: links.toId,
      metadata: links.metadata,
    })
    .from(links)
    .where(
      and(
        eq(links.fromType, "playbook"),
        inArray(links.fromId, [...playbookIds]),
        eq(links.linkType, "attaches"),
        drizzleSql`${links.metadata}->>'slot' = 'detail'`,
        liveLinkWhere()
      )
    );
  // The first look by position is the one that is drawn.
  const position = (metadata: unknown): number => {
    const at = (metadata as { position?: unknown } | null)?.position;
    return typeof at === "number" ? at : Number.MAX_SAFE_INTEGER;
  };
  const drawn = new Map<string, (typeof looks)[number]>();
  for (const look of [...looks].sort(
    (a, b) => position(a.metadata) - position(b.metadata)
  ))
    if (!drawn.has(look.playbookId)) drawn.set(look.playbookId, look);
  const onCells = [...drawn.values()].filter(
    (l) => l.toType === "cell_instance"
  );
  if (onCells.length === 0) return pages;
  const cells = await db
    .select({ id: cellInstances.id, cellType: cellInstances.cellType })
    .from(cellInstances)
    .where(
      inArray(
        cellInstances.id,
        onCells.map((l) => l.toId)
      )
    );
  const typeOf = new Map(cells.map((c) => [c.id, c.cellType]));
  for (const look of onCells) {
    const cellType = typeOf.get(look.toId);
    if (cellType) pages.set(look.playbookId, cellType);
  }
  return pages;
}

/** Each playbook whose `page` names a cell the package does not ship. Pure. */
export function playbookPageProblems(definition: {
  _meta?: { slug?: string };
  playbooks?: ReadonlyArray<{ name: string; page?: string }>;
  cells?: ReadonlyArray<{ key?: string }>;
}): Array<{ at: number; message: string }> {
  const slug = definition._meta?.slug;
  const shipped = new Set(
    (definition.cells ?? []).map((c) =>
      slug && c.key ? packageCellTypeKey(slug, c.key) : undefined
    )
  );
  return (definition.playbooks ?? []).flatMap((p, at) =>
    p.page === undefined || shipped.has(p.page)
      ? []
      : [
          {
            at,
            message: `Playbook "${p.name}" has the page "${p.page}", which this package does not ship: add it to cells (named cell:<slug>:<key>), or take the page off`,
          },
        ]
  );
}

/**
 * What an update does with a playbook's page. Writes nothing. `none`: the
 * version declares no page and none was ever given.
 */
export async function planPlaybookPage(input: {
  playbook: { id: string; metadata: unknown };
  page: string | undefined;
}): Promise<
  "same" | "set" | "replace" | "offer" | "take-back" | "forget" | "none"
> {
  const { id, metadata } = input.playbook;
  const gave =
    readMarketSource(metadata as Record<string, unknown> | null)?.page ?? null;
  if (!input.page && gave === null) return "none";
  const now = await detailLookIdentity({ kind: "playbook", id });
  if (!input.page) return droppedLookAct(now, gave!);
  if (now === pageIdentity(input.page)) return "same";
  return givenLookAct(now, gave);
}

const pageIdentity = (page: string) => `cell:${page}`;

const DONE = {
  same: "same",
  set: "set",
  replace: "replaced",
  "take-back": "taken-back",
  forget: "kept",
} as const;

export interface PlaybookPageReport {
  name: string;
  /**
   * `set` · `replaced` · `same`; `taken-back`: the version dropped the page it
   * gave; `kept`: the person's choice stands; `left`: nothing was changed,
   * `message` says why.
   */
  status:
    "set" | "replaced" | "same" | "taken-back" | "kept" | "left" | "error";
  message?: string;
}

/**
 * Attach the declared pages, after the package's cells are in, and take back
 * the ones this version dropped. Safe to run again: a page already there is
 * only noted. One that fails costs that page alone.
 */
export async function applyPlaybookPages(input: {
  /** The package's playbooks, each with the row it is installed as. */
  playbooks: ReadonlyArray<{ name: string; page?: string; id?: string }>;
  packageSlug: string;
  workspaceId: string;
  userId: string;
  /** An agent applies its own body: nobody said yes to the page. */
  agentUserId?: string;
}): Promise<PlaybookPageReport[]> {
  const { packageSlug, workspaceId, userId } = input;
  const out: PlaybookPageReport[] = [];
  for (const { name, page, id } of input.playbooks) {
    if (!id) continue;
    try {
      const [row] = await db
        .select({ id: playbooks.id, metadata: playbooks.metadata })
        .from(playbooks)
        .where(and(eq(playbooks.id, id), ne(playbooks.status, "archived")))
        .limit(1);
      // A playbook of theirs that only has the name is not the template's.
      if (!row || !isPackagesPlaybook(row, packageSlug)) continue;
      const act = await planPlaybookPage({ playbook: row, page });
      if (act === "none") continue;
      if (act === "offer") {
        out.push({ name, status: "kept" });
        continue;
      }
      if (act !== "same") {
        if (input.agentUserId) {
          out.push({
            name,
            status: "left",
            message: "its page changes with an update a person accepts",
          });
          continue;
        }
        if (page && !(await cellInstalled(workspaceId, page))) {
          out.push({
            name,
            status: "left",
            message: `its page "${page}" is not in this space`,
          });
          continue;
        }
        // Forgotten: the page there is the person's own.
        if (act !== "forget")
          await replaceDetailCellLook({
            anchor: { kind: "playbook", id: row.id },
            cellKey: page ?? null,
            workspaceId,
            ownerUserId: userId,
          });
      }
      await db
        .update(playbooks)
        .set({
          metadata: page
            ? drizzleSql`jsonb_set(${playbooks.metadata}, '{marketSource,page}', to_jsonb(${pageIdentity(page)}::text), true)`
            : drizzleSql`${playbooks.metadata} #- '{marketSource,page}'`,
        })
        .where(eq(playbooks.id, row.id));
      out.push({ name, status: DONE[act] });
    } catch (e) {
      out.push({ name, status: "error", message: (e as Error).message });
    }
  }
  return out;
}
