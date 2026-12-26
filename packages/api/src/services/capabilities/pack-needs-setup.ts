/**
 * What a template's preview says before "Add": which of its capabilities need
 * the person's own key or account, read from each definition the install will
 * apply. It stops nothing: the rest is added, and these wait for the setup.
 */
import { createLogger } from "@synap-core/core";

import { humanizeToken } from "@synap-core/types/vocabulary";
import type { SetupAccount } from "@synap-core/types/package-updates";

import { capabilityHere } from "./installed-here.js";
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

/**
 * The accounts a space waits for, each with the name of its add-on and whether
 * it is there by now: the add-on is installed here, or nothing it asks for is
 * missing any more. Not read = `ready` absent, never "still missing".
 */
export async function setupAccounts(
  waiting: Array<{ key: string; need: string; workspaceId: string }>,
  userId: string
): Promise<SetupAccount[]> {
  const read = await Promise.all(
    waiting.map(async ({ key, need, workspaceId }): Promise<SetupAccount> => {
      try {
        const here = await capabilityHere(key, workspaceId);
        if (here) return { key, need, name: here.name, ready: true };
        const definition = await loadCapabilityTemplate(key);
        return {
          key,
          need,
          name: definition.name,
          ready: !(await wouldWaitForSetup(
            definition,
            {},
            { userId, workspaceId }
          )),
        };
      } catch (err) {
        logger.warn(
          { err, key },
          "package updates: an account was not checked"
        );
        return { key, need, name: humanizeToken(key), ready: false };
      }
    })
  );
  // One line per add-on: missing in one space is missing, else not checked in
  // one is not checked; there only when it is there for every space.
  const rank = (a: SetupAccount) =>
    a.ready === false ? 2 : a.ready === undefined ? 1 : 0;
  const byKey = new Map<string, SetupAccount>();
  for (const a of read) {
    const was = byKey.get(a.key);
    if (!was || rank(a) > rank(was)) byKey.set(a.key, a);
  }
  return [...byKey.values()];
}
