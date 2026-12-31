/**
 * What a space's template brings from outside it, as an owner's update reads
 * it: capabilities it names that are not set up, and other packages it needs.
 * They are the whole pod's: said, never installed from there.
 */
import { createLogger } from "@synap-core/core";
import { db } from "@synap/database";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { findContainerByAddress } from "../capabilities/container-address.js";

const logger = createLogger({ module: "owner-update-needs" });

interface DeclaredCapability {
  templateKey?: string;
  definition?: { key?: string; name?: string };
}

export const capabilityDisplayName = (c: DeclaredCapability): string =>
  c.definition?.name ??
  humanizeToken(c.templateKey ?? c.definition?.key ?? "unnamed");

/** Declared, and not installed for the pod nor in this space. */
export async function missingCapabilities(
  declared: unknown,
  workspaceId: string
): Promise<DeclaredCapability[]> {
  const out: DeclaredCapability[] = [];
  for (const c of (Array.isArray(declared)
    ? declared
    : []) as DeclaredCapability[]) {
    const templateKey = c?.definition?.key ?? c?.templateKey;
    if (!templateKey) continue;
    const here =
      (await findContainerByAddress(db, { templateKey, workspaceId: null })) ??
      (await findContainerByAddress(db, { templateKey, workspaceId }));
    if (!here) out.push(c);
  }
  return out;
}

/** The packages it requires that are not here yet, one line each. */
export async function dependencyLines(input: {
  dependencies: unknown;
  userId: string;
  workspaceId: string;
  selfSlug: string;
}): Promise<string[]> {
  const required = (
    (Array.isArray(input.dependencies) ? input.dependencies : []) as Array<{
      slug: string;
      kind?: string;
      relation?: string;
    }>
  ).filter((d) => (d.relation ?? "require") === "require");
  if (required.length === 0) return [];
  try {
    const { planPackInstall } =
      await import("../capabilities/pack-install-plan.js");
    const { plan, failures } = await planPackInstall({
      definition: { dependencies: required },
      userId: input.userId,
      workspaceId: input.workspaceId,
      selfSlug: input.selfSlug,
    });
    return [
      ...plan.filter((m) => m.action !== "found"),
      ...failures.filter((f) => !plan.some((m) => m.slug === f.slug)),
    ].map((m) => `"${humanizeToken(m.slug)}", which this template needs`);
  } catch (err) {
    // Not read is said, never "it needs nothing".
    logger.warn({ err, slug: input.selfSlug }, "what a template needs unread");
    return ["What this template needs from the pod could not be read"];
  }
}
