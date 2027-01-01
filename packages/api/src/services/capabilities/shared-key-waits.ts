/**
 * What a person is told about where a tool sends its key: its hosts, whether
 * its shared key waits for a pod admin, and the one notice to the pod's admins
 * when an update leaves some waiting. The rule itself is `shared-key-target.ts`.
 */
import { createLogger } from "@synap-core/core";
import { vaultSecretIdOf } from "@synap-core/types/vault";
import { and, db, eq, inArray, isNotNull, isNull, or } from "@synap/database";
import {
  mcpServers,
  notifications,
  secrets,
  tools,
} from "@synap/database/schema";
import { withoutWebhookToken } from "../tools/webhook-token.js";
import {
  addressesOf,
  sharedKeyMayGoTo,
  shownDigest,
  toolsInNoCapability,
  type SharedKeyTarget,
} from "./shared-key-target.js";

const logger = createLogger({ module: "shared-key-waits" });

/** Of the rows that send a key shared with the pod: row id → the key's owner. */
async function ownersOfSharedKeys(
  rows: readonly { id: string; credentialRef: string | null }[]
): Promise<Map<string, string>> {
  const refs = rows.flatMap((row) => {
    const secretId = vaultSecretIdOf(row.credentialRef);
    return secretId ? [{ id: row.id, secretId }] : [];
  });
  if (refs.length === 0) return new Map();
  const shared = await db
    .select({ id: secrets.id, userId: secrets.userId })
    .from(secrets)
    .where(
      and(
        inArray(secrets.id, [...new Set(refs.map((r) => r.secretId))]),
        eq(secrets.isPodWide, true),
        isNull(secrets.deletedAt)
      )
    );
  const ownerOf = new Map(shared.map((k) => [k.id, k.userId]));
  return new Map(
    refs.flatMap(({ id, secretId }) => {
      const owner = ownerOf.get(secretId);
      return owner ? [[id, owner] as const] : [];
    })
  );
}

/** The ids among `rows` whose shared key does not go out as they stand. */
export async function rowsWithWaitingKey(
  rows: readonly (SharedKeyTarget & {
    id: string;
    credentialRef: string | null;
  })[]
): Promise<Set<string>> {
  const owners = await ownersOfSharedKeys(rows);
  const waiting = new Set<string>();
  for (const row of rows) {
    const owner = owners.get(row.id);
    if (owner && !(await sharedKeyMayGoTo(row, owner))) waiting.add(row.id);
  }
  return waiting;
}

/** Does this tool's shared key, or one of its ways', wait for a pod admin? */
export async function waitsForAdmin(toolId: string): Promise<boolean> {
  const rows = await db
    .select()
    .from(tools)
    .where(or(eq(tools.id, toolId), eq(tools.methodOf, toolId)));
  return (await rowsWithWaitingKey(rows)).size > 0;
}

/** It waits, and in no capability it has no switch: its page says what to do. */
export async function waitsWithoutSwitch(tool: {
  id: string;
  methodOf: string | null;
}): Promise<boolean> {
  const id = tool.methodOf ?? tool.id;
  return (await waitsForAdmin(id)) && (await toolsInNoCapability([id])).has(id);
}

/** Its host, never the address itself: that may hold a key. */
export function hostOf(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return "an address that cannot be read";
  }
}

/**
 * The hosts these configs send a key to, each once, for a person to read: the
 * sign-in's, which gets the key itself, and the tool's own.
 */
export function hostsOfConfigs(configs: readonly unknown[]): string[] {
  const hosts = configs.flatMap((config) => {
    const { baseUrl, signIn } = addressesOf(config);
    return [signIn, baseUrl].flatMap((address) =>
      address ? [hostOf(address)] : []
    );
  });
  return [...new Set(hosts)];
}

/**
 * Where a tool sends its key, its ways to connect included, for the person who
 * turns it on: the hosts they read, and the digest they send back.
 */
export function sendsTo(
  toolId: string,
  rows: readonly (Parameters<typeof shownDigest>[0][number] & {
    methodOf: string | null;
    config: unknown;
  })[]
): { hosts: string[]; digest: string } {
  const own = rows.filter((r) => r.id === toolId || r.methodOf === toolId);
  return {
    hosts: hostsOfConfigs(own.map((r) => r.config)),
    digest: shownDigest(own),
  };
}

/** The same, read for several tools. */
export async function whereToolsSend(
  toolIds: readonly string[]
): Promise<Map<string, { hosts: string[]; digest: string }>> {
  if (toolIds.length === 0) return new Map();
  const ids = [...toolIds];
  const rows = await db
    .select()
    .from(tools)
    .where(or(inArray(tools.id, ids), inArray(tools.methodOf, ids)));
  return new Map(ids.map((id) => [id, sendsTo(id, rows)]));
}

/**
 * A tool as a reader gets it: no webhook token, and not who stands behind its
 * address.
 */
export function toolForReader<
  T extends { metadata?: unknown; targetVouchedBy: string | null },
>(tool: T): Omit<T, "targetVouchedBy"> {
  const { targetVouchedBy: _by, ...shown } = withoutWebhookToken(tool);
  return shown;
}

const SHOWN = 20;

function listed(rows: readonly { name: string }[]): string {
  const more = rows.length - SHOWN;
  const names = rows.slice(0, SHOWN).map((r) => r.name);
  return names.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

/**
 * Tell the pod's admins, once, which tools and MCP servers that are on wait
 * for them (the start after the update that brought the rule). Later ones are
 * read on the tool's page. Never throws: a start goes on, and the next one
 * tries again.
 */
export async function tellSharedKeysWaiting(): Promise<void> {
  try {
    const [told] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(eq(notifications.type, "system.shared_keys_waiting"))
      .limit(1);
    if (told) return;
    const toolRows = await db
      .select({
        id: tools.id,
        name: tools.name,
        methodOf: tools.methodOf,
        approved: tools.approved,
        credentialRef: tools.credentialRef,
        workspaceId: tools.workspaceId,
        createdBy: tools.createdBy,
        config: tools.config,
        executor: tools.executor,
        kind: tools.kind,
        targetVouchedBy: tools.targetVouchedBy,
      })
      .from(tools);
    const serverRows = await db
      .select()
      .from(mcpServers)
      .where(
        and(
          eq(mcpServers.approved, true),
          eq(mcpServers.enabled, true),
          isNotNull(mcpServers.auth)
        )
      );
    const waiting = await rowsWithWaitingKey([
      ...toolRows,
      ...serverRows.map((s) => ({
        ...s,
        credentialRef: s.auth?.credentialRef ?? null,
      })),
    ]);
    // A way to connect is said by its tool, and only a tool that is on.
    const waitingTools = new Set(
      toolRows.filter((t) => waiting.has(t.id)).map((t) => t.methodOf ?? t.id)
    );
    const on = toolRows.filter((t) => t.approved && waitingTools.has(t.id));
    const alone = await toolsInNoCapability(on.map((t) => t.id));
    const switched = [
      ...on.filter((t) => !alone.has(t.id)),
      ...serverRows.filter((s) => waiting.has(s.id)),
    ];
    const summary = [
      switched.length > 0 &&
        `These use a shared key and do not run until a pod admin checks where they send it and turns them on again: ${listed(switched)}.`,
      alone.size > 0 &&
        `These use a shared key and do not run. They aren't part of a capability, so they have no switch of their own: ${listed(on.filter((t) => alone.has(t.id)))}. In the desktop app, add each to a capability; then a pod admin checks its address and turns it on from that capability's page.`,
    ]
      .filter(Boolean)
      .join(" ");
    if (!summary) return;
    // On use: the presence gate comes with it.
    const { notifyPodAdmins } = await import("../presence/mode-change.js");
    await notifyPodAdmins({
      type: "system.shared_keys_waiting",
      data: { summary },
    });
  } catch (err) {
    logger.error({ err }, "the tools that wait could not be told");
  }
}
