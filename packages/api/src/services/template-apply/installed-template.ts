/**
 * What did a space older than the record of what its template gave
 * (`settings.templateGiven`) last receive WHOLE? Answered once, at the first
 * start that finds no record, so that start can write it
 * (`ReconcileOptions.installed`) instead of asking the person about everything.
 *
 * A definition is only used when it is PROVEN to be the installed one:
 *   - the space records a version for this very template (not a guess from its
 *     subtype, not an extension recorded without one);
 *   - the last apply was finished: an unfinished one gave only a part, and
 *     what never came would read as removed by the person;
 *   - the content hashes to that version (`appliedPackageVersion`). A version
 *     recorded wrongly names other content, or none.
 * Anything else answers nothing, and the person is asked, as before.
 *
 * NOT KNOWN from here: that an old version was recorded on content that had
 * lost a part on its way (a label written by the software of before October
 * 2026). The starts since then have put back what was missing, and what is
 * still not here is offered on the update page, as something they removed.
 */
import {
  db,
  eq,
  hasTemplateRecord,
  readTemplateState,
  templateItemKey,
  workspaces,
  type ReconcileOptions,
} from "@synap/database";
import { TEMPLATE_LEVEL_HEADERS } from "@synap-core/core/template-level";
import {
  officialCatalogEnvOff,
  officialCatalogUrl,
} from "@synap/jobs/workers/cp-catalog-sync.js";
import type { PackageDefinitionOutput } from "@synap-core/workspace-templates";

import { appliedPackageVersion } from "../applied-package-version.js";
import { stampAsInstalled } from "../automations/server-metadata.js";
import {
  judgeTemplateAutomation,
  type DeclaredAutomation,
} from "../automations/template-automation-row.js";
import {
  toWorkspaceDefinitionInput,
  type ResolvedWorkspaceTemplate,
} from "../capabilities/resolve-workspace-template.js";

type Layered = ReconcileOptions["definition"];

export interface InstalledTemplate {
  /** For `reconcileWorkspaceFromDefinition`. */
  option: NonNullable<ReconcileOptions["installed"]>;
  definition: PackageDefinitionOutput;
}

const isVersion = (definition: PackageDefinitionOutput, version: string) =>
  appliedPackageVersion(definition as unknown as Record<string, unknown>) ===
  version;

/** That exact version, from the official catalog, or null. */
async function fetchVersion(
  slug: string,
  version: string
): Promise<PackageDefinitionOutput | null> {
  if (officialCatalogEnvOff()) return null;
  const base = officialCatalogUrl().replace(/\/+$/, "");
  try {
    const res = await fetch(
      `${base}/api/packages/${encodeURIComponent(slug)}/${encodeURIComponent(version)}`,
      { headers: TEMPLATE_LEVEL_HEADERS, signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      package?: { definition?: PackageDefinitionOutput };
    } | null;
    return body?.package?.definition ?? null;
  } catch {
    return null;
  }
}

export async function installedTemplateOf(input: {
  workspaceId: string;
  slug: string;
  /** The template as this start applies it. */
  resolved: ResolvedWorkspaceTemplate;
  /** What the caller does to a definition before it applies it. */
  layer: (definition: Layered) => Layered;
}): Promise<InstalledTemplate | undefined> {
  const { slug, resolved } = input;
  const [ws] = await db
    .select({
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
    })
    .from(workspaces)
    .where(eq(workspaces.id, input.workspaceId))
    .limit(1);
  if (!ws || hasTemplateRecord(ws.settings, slug)) return undefined;
  const state = readTemplateState(ws.settings, ws);
  if (!state || state.state !== "active" || state.pendingVersion)
    return undefined;
  const version =
    state.slug === slug
      ? state.version
      : state.packs?.find((p) => p.slug === slug)?.version;
  if (!version) return undefined;

  const current = resolved.version === version;
  const definition = current
    ? resolved.packageDefinition
    : await fetchVersion(slug, version);
  if (!definition || !isVersion(definition, version)) return undefined;
  const automations = (definition.automations ??
    []) as unknown as DeclaredAutomation[];
  return {
    definition,
    option: {
      definition: input.layer(
        (current
          ? resolved.workspaceDefinition
          : toWorkspaceDefinitionInput(definition)) as unknown as Layered
      ),
      automations: automations.map((a) => templateItemKey.automation(a)),
      current,
    },
  };
}

/**
 * An automation that is still exactly the installed version's is marked as the
 * template's: an update then replaces it without a question, as on a new pod.
 */
export async function markInstalledAutomations(input: {
  workspaceId: string;
  slug: string;
  installed: InstalledTemplate;
}): Promise<void> {
  const { definition } = input.installed;
  for (const automation of (definition.automations ??
    []) as unknown as DeclaredAutomation[]) {
    const { row, verdict } = await judgeTemplateAutomation({
      workspaceId: input.workspaceId,
      packageSlug: input.slug,
      automation,
      playbooks: definition.playbooks as readonly unknown[] | undefined,
    });
    if (row && verdict === "same") await stampAsInstalled(row.id);
  }
}
