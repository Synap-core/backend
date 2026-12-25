/**
 * What a template's preview says before "Add": which of its capabilities need
 * the person's own key or account, read from each definition the install will
 * apply. It stops nothing: the rest is added, and these wait for the setup.
 */
import { createLogger } from "@synap-core/core";

import {
  loadCapabilityTemplate,
  wouldWaitForSetup,
} from "./create-from-definition.js";

const logger = createLogger({ module: "pack-needs-setup" });

type Definition = Awaited<ReturnType<typeof loadCapabilityTemplate>>;

export interface PackNeedsSetup {
  /** The capabilities that need one, by name. */
  accounts: string[];
  /** Those that could not be read: said, never taken for "needs nothing". */
  unread: string[];
}

export async function packNeedsSetup(input: {
  definition: Record<string, unknown>;
  userId: string;
  workspaceId?: string;
}): Promise<PackNeedsSetup> {
  const capabilities = (
    Array.isArray(input.definition.capabilities)
      ? input.definition.capabilities
      : []
  ) as Array<{
    templateKey?: string;
    definition?: Definition;
    params?: Record<string, unknown>;
  }>;
  const out: PackNeedsSetup = { accounts: [], unread: [] };
  const read = await Promise.all(
    capabilities.map(async (cap) => {
      try {
        const definition =
          cap.definition ?? (await loadCapabilityTemplate(cap.templateKey!));
        return (await wouldWaitForSetup(definition, cap.params ?? {}, input))
          ? { accounts: definition.name }
          : {};
      } catch (err) {
        logger.warn(
          { err, key: cap.templateKey },
          "install preview: what a capability needs could not be read"
        );
        return { unread: cap.templateKey ?? cap.definition?.name ?? "" };
      }
    })
  );
  for (const r of read) {
    if (r.accounts) out.accounts.push(r.accounts);
    if (r.unread) out.unread.push(r.unread);
  }
  return out;
}
