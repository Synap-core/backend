import { createHash } from "node:crypto";
import {
  db,
  and,
  eq,
  drizzleSql,
  automations,
  PLAYBOOK_PINS_KEY,
} from "@synap/database";
import { stableStringify } from "../../utils/stable-stringify.js";

/**
 * `automations.metadata.installedByPackage` — the package that installed the
 * row, and so may re-install over it (`assertNoNamedClash`). Server-owned:
 * only a package apply stamps it, from the package's own `_meta.slug`
 * ({@link stampInstalledByPackage}). No author or client metadata write
 * carries it ({@link withoutServerOwnedAutomationMetadata}): a forged stamp
 * would let any package take over the row.
 */
export const INSTALLED_BY_PACKAGE_KEY = "installedByPackage";

/**
 * `automations.metadata.asInstalled` — a fingerprint of the row as a template
 * last wrote it. A row that no longer matches was changed by a person.
 * Server-owned: written only by {@link stampAsInstalled}.
 */
export const AS_INSTALLED_KEY = "asInstalled";

/**
 * `automations.metadata.playbookPins` — the version of each playbook the
 * automation starts, as its owner last stood behind it
 * (`automation-playbook-pin.ts`). Server-owned: a forged pin would let a run
 * start an edited playbook as its owner.
 */
const SERVER_OWNED_KEYS = [
  INSTALLED_BY_PACKAGE_KEY,
  AS_INSTALLED_KEY,
  PLAYBOOK_PINS_KEY,
];

/** A client/author metadata bag with every server-owned key dropped. Pure. */
export function withoutServerOwnedAutomationMetadata<
  T extends Record<string, unknown> | undefined,
>(metadata: T): T {
  if (!metadata || !SERVER_OWNED_KEYS.some((k) => k in metadata))
    return metadata;
  const rest: Record<string, unknown> = { ...metadata };
  for (const k of SERVER_OWNED_KEYS) delete rest[k];
  return rest as T;
}

/** The fingerprint of what a template writes on an automation. Pure. */
export function automationFingerprint(row: {
  name: string;
  description: string | null;
  triggerType: string;
  triggerConfig: unknown;
  flowDefinition: unknown;
}): string {
  const { name, description, triggerType, triggerConfig, flowDefinition } = row;
  return createHash("sha256")
    .update(
      stableStringify({
        name,
        description: description ?? null,
        triggerType,
        triggerConfig: triggerConfig ?? {},
        flowDefinition: flowDefinition ?? {},
      })
    )
    .digest("hex")
    .slice(0, 16);
}

/** Fingerprint the row as STORED, right after a template wrote it. */
export async function stampAsInstalled(automationId: string): Promise<void> {
  const [row] = await db
    .select({
      name: automations.name,
      description: automations.description,
      triggerType: automations.triggerType,
      triggerConfig: automations.triggerConfig,
      flowDefinition: automations.flowDefinition,
    })
    .from(automations)
    .where(eq(automations.id, automationId))
    .limit(1);
  if (!row) return;
  await db
    .update(automations)
    .set({
      metadata: drizzleSql`COALESCE(${automations.metadata}, '{}'::jsonb) || jsonb_build_object(${AS_INSTALLED_KEY}::text, ${automationFingerprint(row)}::text)`,
    })
    .where(eq(automations.id, automationId));
}

/**
 * Stamp the installing package on an automation that has none yet: the first
 * package that installed a row keeps it.
 */
export async function stampInstalledByPackage(
  automationId: string,
  packageSlug: string
): Promise<void> {
  await db
    .update(automations)
    .set({
      metadata: drizzleSql`COALESCE(${automations.metadata}, '{}'::jsonb) || jsonb_build_object(${INSTALLED_BY_PACKAGE_KEY}::text, ${packageSlug}::text)`,
    })
    .where(
      and(
        eq(automations.id, automationId),
        drizzleSql`NOT (COALESCE(${automations.metadata}, '{}'::jsonb) ? ${INSTALLED_BY_PACKAGE_KEY})`
      )
    );
}
