/**
 * Which service account a connection is, by name: store it on the
 * connection's registry row (`secrets.account_label`, 0586).
 *
 * A provider tool row declares `metadata.account = { verb, field }`: a
 * read-only verb of its capability and the field of its shaped output that is
 * the account's name (Google: `gmail_get_profile` → `email`). This runs that
 * verb pinned to THIS connection through the same door the sync runner uses
 * (`readVerbPage`), and writes `output[field]`, trimmed and capped.
 *
 *   - a tool that declares no `account` is not a candidate: no label;
 *   - a failed read or an empty answer writes NOTHING (an existing label
 *     stays) and is logged with its reason: an empty result and a failed read
 *     are different facts;
 *   - `account_hint` (the broker's connection id, relied on by dispatch) is
 *     never touched.
 *
 * Called next to `refreshConnectionScopes` (first mirror, the control plane's
 * reconnect poke) and from the post-connect `connectors.connections` refetch
 * for rows with no label or one read more than a day ago.
 */

import {
  db,
  and,
  eq,
  isNull,
  isNotNull,
  or,
  lt,
  drizzleSql,
  liveLinkWhere,
} from "@synap/database";
import { DAY_MS, MINUTE_MS } from "@synap-core/types/time";
import { secrets, links, tools } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { readVerbPage } from "../event-sync/sync-kind-registry.js";
import { isSourceAccountHint } from "./source-account-hint.js";

const logger = createLogger({ module: "connection-account-label" });

/** A label is a name to read, not a payload. */
export const ACCOUNT_LABEL_MAX_CHARS = 200;
/** How long a stored label is trusted before it is read again. */
export const ACCOUNT_LABEL_REREAD_AFTER_MS = DAY_MS;
/** At most this many reads per `connectors.connections` call. */
export const ACCOUNT_LABEL_REREAD_BATCH = 5;
/** A read that failed is not retried by the refetch before this long. */
export const ACCOUNT_LABEL_RETRY_AFTER_MS = 10 * MINUTE_MS;

export type AccountLabelOutcome =
  | { status: "stored"; label: string }
  /** The connection's tool declares no `metadata.account`: nothing to read. */
  | { status: "not_declared" }
  /** The verb ran but the field was missing or blank: nothing written. */
  | { status: "empty" }
  /** The read failed: nothing written, the previous label stays. */
  | { status: "failed"; reason: string };

interface AccountDeclaration {
  verb: string;
  field: string;
}

function declarationOf(metadata: unknown): AccountDeclaration | null {
  const account = (metadata as { account?: unknown } | null)?.account;
  if (!account || typeof account !== "object") return null;
  const { verb, field } = account as { verb?: unknown; field?: unknown };
  return typeof verb === "string" && verb && typeof field === "string" && field
    ? { verb, field }
    : null;
}

interface ReadTarget {
  id: string;
  userId: string;
  accountHint: string | null;
  toolId: string;
  provider: string;
  toolWorkspaceId: string | null;
  metadata: unknown;
}

/**
 * The connections that may be read: each joined to its capability's member
 * tool that DECLARES an account (a tool without one never matches).
 */
async function targetsWhere(
  where: ReturnType<typeof and>
): Promise<ReadTarget[]> {
  return db
    .select({
      id: secrets.id,
      userId: secrets.userId,
      accountHint: secrets.accountHint,
      toolId: tools.id,
      provider: tools.name,
      toolWorkspaceId: tools.workspaceId,
      metadata: tools.metadata,
    })
    .from(secrets)
    .innerJoin(
      links,
      and(
        eq(links.toType, "capability"),
        eq(links.fromType, "tool"),
        eq(links.linkType, "member_of"),
        eq(links.toId, drizzleSql`${secrets.capabilityId}::text`),
        liveLinkWhere(links)
      )
    )
    .innerJoin(tools, eq(drizzleSql`${tools.id}::text`, links.fromId))
    .where(
      and(
        isNull(secrets.deletedAt),
        drizzleSql`${tools.metadata} -> 'account' is not null`,
        where
      )
    );
}

async function readTarget(t: ReadTarget): Promise<AccountLabelOutcome> {
  const declared = declarationOf(t.metadata);
  if (!declared) return { status: "not_declared" };
  let value: unknown;
  try {
    const page = await readVerbPage(
      {
        provider: t.provider,
        owner: t.userId,
        workspaceId: t.toolWorkspaceId,
        connectionId: t.id,
        toolId: t.toolId,
      },
      declared.verb,
      {}
    );
    value = page[declared.field];
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn(
      { connectionId: t.id, verb: declared.verb, reason },
      "Could not read a connection's account name; the stored label stays"
    );
    return { status: "failed", reason };
  }
  const label =
    typeof value === "string"
      ? value.trim().slice(0, ACCOUNT_LABEL_MAX_CHARS)
      : "";
  if (!label) {
    logger.warn(
      { connectionId: t.id, verb: declared.verb, field: declared.field },
      "A connection's account read answered without the name field; the stored label stays"
    );
    return { status: "empty" };
  }
  await db
    .update(secrets)
    .set({ accountLabel: label, accountLabelReadAt: new Date() })
    .where(
      and(
        eq(secrets.id, t.id),
        eq(secrets.userId, t.userId),
        isNull(secrets.deletedAt)
      )
    );
  return { status: "stored", label };
}

/** Read and store ONE connection's account name. Never throws. */
export async function refreshConnectionAccountLabel(params: {
  /** The registry row (`secrets.id`). */
  registryConnectionId: string;
  userId: string;
}): Promise<AccountLabelOutcome> {
  try {
    const [target] = await targetsWhere(
      and(
        eq(secrets.id, params.registryConnectionId),
        eq(secrets.userId, params.userId)
      )
    );
    if (!target) return { status: "not_declared" };
    return await readTarget(target);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn(
      { connectionId: params.registryConnectionId, reason },
      "Could not refresh a connection's account name"
    );
    return { status: "failed", reason };
  }
}

const lastFailedAt = new Map<string, number>();

/**
 * The post-connect refetch: read the account name of the user's connections
 * that have none (existing connections, no reconnect needed) or whose label
 * was read more than a day ago. Bounded per call; a failed read is not retried
 * for a few minutes. Never throws.
 */
export async function refreshStaleAccountLabels(
  userId: string,
  now: Date = new Date()
): Promise<AccountLabelOutcome[]> {
  try {
    const rows = await targetsWhere(
      and(
        eq(secrets.userId, userId),
        isNotNull(secrets.capabilityId),
        isNotNull(secrets.accountHint),
        or(
          isNull(secrets.accountLabel),
          isNull(secrets.accountLabelReadAt),
          lt(
            secrets.accountLabelReadAt,
            new Date(now.getTime() - ACCOUNT_LABEL_REREAD_AFTER_MS)
          )
        )
      )
    );
    const due = rows
      .filter((r) => !isSourceAccountHint(r.accountHint))
      .filter(
        (r) =>
          now.getTime() - (lastFailedAt.get(r.id) ?? 0) >
          ACCOUNT_LABEL_RETRY_AFTER_MS
      )
      .slice(0, ACCOUNT_LABEL_REREAD_BATCH);
    return await Promise.all(
      due.map(async (r) => {
        const outcome = await readTarget(r).catch(
          (err: unknown): AccountLabelOutcome => ({
            status: "failed",
            reason: err instanceof Error ? err.message : String(err),
          })
        );
        if (outcome.status === "stored") lastFailedAt.delete(r.id);
        else lastFailedAt.set(r.id, now.getTime());
        return outcome;
      })
    );
  } catch (err) {
    logger.warn({ err, userId }, "Could not refresh stale account names");
    return [];
  }
}

/** Test seam: forget which reads failed. */
export function resetAccountLabelRetryState(): void {
  lastFailedAt.clear();
}
