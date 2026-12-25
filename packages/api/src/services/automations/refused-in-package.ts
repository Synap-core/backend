/**
 * The automations of a package that its install would refuse, said before it is
 * installed, with the reason the install gives: both ask the create door's own
 * checks (`automationRefusal`). Reads only.
 *
 * A name the package or what it requires brings is not missing. When one of
 * those cannot be read here for certain, a missing name is not said: it may
 * come with it. So is one that what it requires sets up in another space. The
 * list can thus be incomplete, and is never wrong: the install says the rest.
 */
import type { PackagePostWorkspaceBody } from "../package-apply-post-workspace.js";

interface Pack {
  capabilities?: PackagePostWorkspaceBody["capabilities"];
  playbooks?: Array<{ name: string }>;
  automations?: PackagePostWorkspaceBody["automations"];
  dependencies?: Array<{ slug: string; kind?: string }>;
}

export async function automationsRefusedLines(input: {
  definition: object;
  userId: string;
  /** The space it lands on, when there is one already. */
  workspaceId?: string | null;
  /** From an added source: what it requires is not read from Synap's catalog. */
  fromSource?: boolean;
}): Promise<string[]> {
  const pack = input.definition as Pack;
  if (!pack.automations?.length) return [];
  const { automationRefusal } = await import("../../routers/automations.js");
  const { definitionVerbNames } =
    await import("../package-apply-post-workspace.js");
  const { catalogCapability } =
    await import("../package-updates/skill-reach.js");
  const { resolveWorkspaceTemplate } =
    await import("../capabilities/resolve-workspace-template.js");

  const skills = new Set<string>();
  const playbooks = new Set<string>();
  let unsure = false;
  const capability = async (slug: string | undefined, definition?: object) => {
    const found =
      definition ??
      (slug && !input.fromSource
        ? await catalogCapability(slug).catch(() => null)
        : null);
    if (!found) {
      unsure = true;
      return;
    }
    const def = (found as { capability?: object }).capability ?? found;
    for (const name of definitionVerbNames(def)) skills.add(name);
  };
  const seen = new Set<string>();
  const brings = async (of: Pack): Promise<void> => {
    for (const c of of.capabilities ?? [])
      await capability(c.templateKey, c.definition);
    for (const p of of.playbooks ?? []) playbooks.add(p.name);
    for (const { slug, kind = "workspace" } of of.dependencies ?? []) {
      if (seen.has(`${kind}:${slug}`)) continue;
      seen.add(`${kind}:${slug}`);
      if (kind === "capability") await capability(slug);
      // The skill comes first, under a name only its own package tells.
      if (kind === "skill") unsure = true;
      if (kind !== "workspace") continue;
      const template = input.fromSource
        ? null
        : await resolveWorkspaceTemplate(slug).catch(() => null);
      // The copy built into the pod has no version, and may be an older one.
      if (!template?.version) unsure = true;
      if (template)
        await brings({
          ...(template.packageDefinition as Pack),
          dependencies: template.dependencies as Pack["dependencies"],
        });
    }
  };
  await brings(pack);

  const toCome = { skills, playbooks, unsure };
  const lines: string[] = [];
  for (const a of pack.automations) {
    const why = await automationRefusal(
      {
        workspaceId: input.workspaceId ?? null,
        name: a.name,
        triggerType: a.triggerType,
        triggerConfig: a.triggerConfig ?? {},
        // A copy: nothing of the package is changed by the check.
        flowDefinition: structuredClone(
          a.flowDefinition ?? { nodes: [], edges: [] }
        ),
        metadata: a.metadata,
        source: "intelligence",
      } as Parameters<typeof automationRefusal>[0],
      input.userId,
      toCome
    );
    if (why) lines.push(`Automation "${a.name}" will not be added: ${why}`);
  }
  return lines;
}
