/**
 * WHICH installed playbook is a template's, and the name it takes, by the ONE
 * naming rule (`template-item-name.ts`, @synap/database). The name the
 * template last gave a playbook is kept in its source link's baseline
 * (`metadata.marketSource.baseline.name`): so a playbook the person renamed is
 * still recognised (never installed a second time) and keeps their name.
 *
 * Every lookup of a template's playbook goes through
 * {@link findTemplatePlaybookRow}: the applier, the start-up pass, and the
 * preview a person reads before accepting. The renames themselves are the
 * person's to take (`template-apply/template-items.ts`).
 */

import type { Playbook } from "@synap/database/schema";
import { readMarketSource } from "../capabilities/market-source.js";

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

/** The key THIS package knows the row by, or null. */
function keyStampOf(row: Playbook, packageSlug: string | undefined) {
  const source = readMarketSource(
    row.metadata as Record<string, unknown> | null
  );
  return source?.packageSlug === packageSlug ? (source?.key ?? null) : null;
}

const keyOf = (element: unknown): string | undefined => {
  const key = (element as { key?: unknown } | null)?.key;
  return typeof key === "string" && key ? key : undefined;
};

/**
 * A template's playbooks with only the former names that name one of them
 * (`sureFormerNames`): what every pass over the list looks rows up with.
 */
export async function withSureFormerNames<T>(
  elements: readonly T[]
): Promise<T[]> {
  if (!elements.some((e) => (e as { formerNames?: unknown })?.formerNames))
    return [...elements];
  const { readFormerNames, sureFormerNames } = await import("@synap/database");
  const sure = sureFormerNames(
    elements.map((e) => ({
      name: nameOf(e) ?? "",
      formerNames: readFormerNames(
        (e as { formerNames?: unknown } | null)?.formerNames
      ),
    }))
  );
  return elements.map((e, i) =>
    (e as { formerNames?: unknown } | null)?.formerNames === undefined
      ? e
      : { ...e, formerNames: sure[i]!.length > 0 ? sure[i] : undefined }
  );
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
  const itemKey = keyOf(ref.element);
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
          ),
          ...(itemKey
            ? [
                drizzleSql`${playbooks.metadata} #>> '{marketSource,key}' = ${itemKey}`,
              ]
            : [])
        ),
        archived
          ? eq(playbooks.status, "archived")
          : ne(playbooks.status, "archived")
      )
    )
    .orderBy(asc(playbooks.createdAt), asc(playbooks.id))
    .limit(100)) as Playbook[];
  return pickTemplateItemRow(
    rows,
    { name, formerNames, key: itemKey },
    (row) => ({
      name: row.name,
      stamp: playbookNameStamp(row, ref.packageSlug),
      key: keyStampOf(row, ref.packageSlug),
      // The start-up pass takes over what this finds, unseen: a former name
      // counts only on a row this package holds already.
      made:
        readMarketSource(row.metadata as Record<string, unknown> | null)
          ?.packageSlug === ref.packageSlug,
    })
  );
}

/** The live (not archived) playbook a template element is installed as. */
export const findTemplatePlaybookRow = (ref: TemplatePlaybookRef) =>
  pick(ref, false);

/**
 * Did this package install the row? One found by name alone may be the
 * person's own, or another package's: it is left as it is.
 */
export const isPackagesPlaybook = (
  row: { metadata: unknown },
  packageSlug: string
): boolean =>
  readMarketSource(row.metadata as Record<string, unknown> | null)
    ?.packageSlug === packageSlug;

/**
 * The playbooks a template's automation runs that are not the template's: one
 * it declares that this package did not make here, or any other that neither a
 * package nor a loop made. Told by what each row records, never by its name.
 */
export async function runsPersonsPlaybook(
  flowDefinition: unknown,
  ref: {
    workspaceId: string;
    packageSlug: string;
    /** The playbooks the template declares. */
    playbooks: readonly unknown[] | undefined;
  }
): Promise<string | null> {
  for (const name of playbooksRun(flowDefinition)) {
    const declared = ref.playbooks?.find((p) => nameOf(p) === name);
    const row = await findTemplatePlaybookRow({
      ...ref,
      element: declared ?? { name },
    });
    if (!row) continue;
    const metadata = row.metadata as Record<string, unknown> | null;
    const made = declared
      ? isPackagesPlaybook(row, ref.packageSlug)
      : !!readMarketSource(metadata) || typeof metadata?.loopKey === "string";
    if (!made) return row.name;
  }
  return null;
}

/** The one the owner archived, when no live one is left. */
export const findArchivedTemplatePlaybookRow = (ref: TemplatePlaybookRef) =>
  pick(ref, true);

/** The playbooks a flow runs, by the names it gives them. */
function playbooksRun(flowDefinition: unknown): string[] {
  const nodes = (flowDefinition as { nodes?: unknown } | null)?.nodes;
  return (Array.isArray(nodes) ? nodes : []).flatMap((n) => {
    const name = (n as { data?: { playbookName?: unknown } } | null)?.data
      ?.playbookName;
    return typeof name === "string" && name ? [name] : [];
  });
}

/** What a layer-2 body says about playbooks by name. */
interface NamesPlaybooks {
  automations?: Array<{ flowDefinition?: unknown }>;
  actionPlacements?: Array<{ kind: string; ref: string }>;
}

/**
 * The body with its automations and action placements naming each playbook as
 * the SPACE does. A template names its playbook by the template's name; a
 * person who kept another name still has that playbook, so the name is read
 * through the one lookup before anything resolves it.
 */
export async function withLivePlaybookNames<T extends NamesPlaybooks>(
  body: T,
  ref: {
    workspaceId: string;
    packageSlug: string | undefined;
    playbooks: readonly unknown[];
  }
): Promise<T> {
  const said = new Set<unknown>([
    ...(body.automations ?? []).flatMap((a) => playbooksRun(a.flowDefinition)),
    ...(body.actionPlacements ?? []).map((p) =>
      p.kind === "playbook" ? p.ref : undefined
    ),
  ]);
  const live = new Map<string, string>();
  for (const element of ref.playbooks) {
    const name = nameOf(element);
    if (!name || !said.has(name)) continue;
    const row = await findTemplatePlaybookRow({ ...ref, element });
    if (row && row.name !== name) live.set(name, row.name);
  }
  if (live.size === 0) return body;
  const renamed = (flow: unknown) => {
    const nodes = (flow as { nodes?: unknown } | null)?.nodes;
    if (!Array.isArray(nodes)) return flow;
    return {
      ...(flow as object),
      nodes: nodes.map((node) => {
        const data = (node as { data?: { playbookName?: unknown } } | null)
          ?.data;
        const to = live.get(String(data?.playbookName));
        return to ? { ...node, data: { ...data, playbookName: to } } : node;
      }),
    };
  };
  return {
    ...body,
    ...(body.automations
      ? {
          automations: body.automations.map((a) => ({
            ...a,
            flowDefinition: renamed(a.flowDefinition),
          })),
        }
      : {}),
    ...(body.actionPlacements
      ? {
          actionPlacements: body.actionPlacements.map((p) =>
            p.kind === "playbook" && live.has(p.ref)
              ? { ...p, ref: live.get(p.ref)! }
              : p
          ),
        }
      : {}),
  };
}
