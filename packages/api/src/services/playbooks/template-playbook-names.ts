/**
 * WHICH installed playbook is a template's, and the name it takes, by the ONE
 * naming rule (`template-item-name.ts`, @synap/database). The name the
 * template last gave a playbook is kept in its source link's baseline
 * (`metadata.marketSource.baseline.name`): so a playbook the person renamed is
 * still recognised (never installed a second time) and keeps their name.
 *
 * Every lookup of a template's playbook goes through
 * {@link findTemplatePlaybookRow}: the applier, the start-up pass, and the
 * preview a person reads before accepting.
 */

import type { Context } from "../../types/context.js";
import type { TemplateNameChange } from "@synap/database";
import type { Playbook } from "@synap/database/schema";
import {
  MARKET_SOURCE_KEY,
  readMarketSource,
} from "../capabilities/market-source.js";

interface TemplatePlaybookRef {
  workspaceId: string | null;
  packageSlug: string | undefined;
  /** The template's element (untyped wire): its name and former names. */
  element: unknown;
}

const nameOf = (element: unknown): string | undefined => {
  const name = (element as { name?: unknown } | null)?.name;
  return typeof name === "string" && name.trim() ? name : undefined;
};

/** The name THIS package last gave the row, or null. */
export function playbookNameStamp(
  row: Playbook,
  packageSlug: string | undefined
) {
  const source = readMarketSource(
    row.metadata as Record<string, unknown> | null
  );
  if (!source || source.packageSlug !== packageSlug) return null;
  const name = source.baseline.name;
  return typeof name === "string" ? name : null;
}

async function pick(
  ref: TemplatePlaybookRef,
  archived: boolean
): Promise<Playbook | undefined> {
  const {
    db,
    and,
    eq,
    ne,
    isNull,
    asc,
    or,
    inArray,
    drizzleSql,
    playbooks,
    pickTemplateItemRow,
    readFormerNames,
    templateNameKey,
  } = await import("@synap/database");
  const name = nameOf(ref.element);
  if (!name) return undefined;
  const formerNames = readFormerNames(
    (ref.element as { formerNames?: unknown }).formerNames
  );
  const keys = [name, ...formerNames].map(templateNameKey);
  // Oldest first, like `playbooks_workspace_name_active_uq`'s reuse rule.
  const rows = (await db
    .select()
    .from(playbooks)
    .where(
      and(
        ref.workspaceId
          ? eq(playbooks.workspaceId, ref.workspaceId)
          : isNull(playbooks.workspaceId),
        or(
          inArray(drizzleSql`lower(${playbooks.name})`, keys),
          inArray(
            drizzleSql`lower(${playbooks.metadata} #>> '{marketSource,baseline,name}')`,
            keys
          )
        ),
        archived
          ? eq(playbooks.status, "archived")
          : ne(playbooks.status, "archived")
      )
    )
    .orderBy(asc(playbooks.createdAt), asc(playbooks.id))
    .limit(100)) as Playbook[];
  return pickTemplateItemRow(rows, { name, formerNames }, (row) => ({
    name: row.name,
    stamp: playbookNameStamp(row, ref.packageSlug),
  }));
}

/** The live (not archived) playbook a template element is installed as. */
export const findTemplatePlaybookRow = (ref: TemplatePlaybookRef) =>
  pick(ref, false);

/** The one the owner archived, when no live one is left. */
export const findArchivedTemplatePlaybookRow = (ref: TemplatePlaybookRef) =>
  pick(ref, true);

/**
 * Bring the names of a template's installed playbooks to the template's.
 * `apply: false` writes no name: a rename is reported `offered` (a preview, or
 * a pass nobody accepted). Either way a playbook that holds the template's
 * name records it, unless `readOnly`.
 */
export async function convergeTemplatePlaybookNames(input: {
  ctx: Context;
  workspaceId: string | null;
  packageSlug: string | undefined;
  playbooks: readonly unknown[];
  apply: boolean;
  readOnly?: boolean;
}): Promise<TemplateNameChange[]> {
  const { workspaceId, packageSlug } = input;
  const changes: TemplateNameChange[] = [];
  // No package: nothing to recognise a row by, and nothing to converge to.
  if (!packageSlug) return changes;
  const {
    db,
    and,
    eq,
    ne,
    isNull,
    drizzleSql,
    playbooks,
    decideTemplateName,
    readFormerNames,
  } = await import("@synap/database");
  for (const element of input.playbooks) {
    const to = nameOf(element);
    if (!to) continue;
    const row = await findTemplatePlaybookRow({
      workspaceId,
      packageSlug,
      element,
    });
    if (!row) continue;
    const metadata = (row.metadata as Record<string, unknown> | null) ?? {};
    const source = readMarketSource(metadata);
    // Another package's playbook is never renamed by this one.
    if (source && source.packageSlug !== packageSlug) continue;
    const stamp = playbookNameStamp(row, packageSlug);
    const decision = decideTemplateName({
      live: row.name,
      declared: to,
      formerNames: readFormerNames(
        (element as { formerNames?: unknown }).formerNames
      ),
      stamp,
    });
    const stamped = source && {
      ...metadata,
      [MARKET_SOURCE_KEY]: {
        ...source,
        baseline: { ...source.baseline, name: to },
      },
    };
    if (decision === "same" && stamped && stamp !== to && !input.readOnly) {
      await db
        .update(playbooks)
        .set({
          metadata: drizzleSql`jsonb_set(${playbooks.metadata}, ${`{${MARKET_SOURCE_KEY},baseline,name}`}::text[], ${JSON.stringify(to)}::jsonb, true)`,
        })
        .where(eq(playbooks.id, row.id));
    }
    const change = { what: "playbook" as const, key: to, from: row.name, to };
    if (decision === "yours") changes.push({ ...change, outcome: "yours" });
    if (decision !== "rename") continue;
    const [taken] = await db
      .select({ id: playbooks.id })
      .from(playbooks)
      .where(
        and(
          drizzleSql`lower(${playbooks.name}) = lower(${to})`,
          workspaceId
            ? eq(playbooks.workspaceId, workspaceId)
            : isNull(playbooks.workspaceId),
          ne(playbooks.status, "archived"),
          ne(playbooks.id, row.id)
        )
      )
      .limit(1);
    if (taken) {
      changes.push({ ...change, outcome: "taken" });
      continue;
    }
    if (!input.apply) {
      changes.push({ ...change, outcome: "offered" });
      continue;
    }
    // Through the governed door, like every write of a playbook's fields.
    const { playbooksRouter } = await import("../../routers/playbooks.js");
    const res = (await playbooksRouter.createCaller(input.ctx).update({
      id: row.id,
      name: to,
      ...(stamped ? { metadata: stamped } : {}),
    } as Parameters<
      ReturnType<typeof playbooksRouter.createCaller>["update"]
    >[0])) as { status?: string };
    changes.push({
      ...change,
      outcome: res?.status === "proposed" ? "offered" : "renamed",
    });
  }
  return changes;
}
