/**
 * How ONE connection row of the pod's Sources list reads its state from the
 * sync status rows of that connection (Sources wave 9783abbc, defect 8):
 * a connection is in error only when one of its ENABLED kinds failed, and an
 * error always says why, as the ONE remedy of its most pressing failure. A
 * kind turned off keeps its last failure in history; it never colours the
 * connection. Pure: `allConnections` (connectors-trpc.ts) reads the rows.
 */
import type { SourceRemedy } from "@synap-core/types/failures";

/** The slice of a sync status row a connection row reads. */
export interface ConnectionKindStatus {
  enabled: boolean;
  phase?: string;
  failure?: {
    remedy?: SourceRemedy;
    next?: { kind: string; hint: string; url?: string };
    retryAt?: string;
    setupUrl?: string;
  };
}

/** The failure a connection row shows: its remedy and that remedy's one action. */
export interface ConnectionRowFailure {
  remedy: SourceRemedy;
  next?: { kind: string; hint: string; url?: string };
  retryAt?: string;
  setupUrl?: string;
}

/**
 * Most pressing first: a step that unblocks the rest before one that cannot
 * (reconnecting fixes every kind; a provider setup, a permission or a chosen
 * space unblocks the kinds that need it; ours needs nobody but is a failure), and a failure
 * before a wait that clears by itself (`remedyWaits`: a rate limit, then a
 * temporary problem). The grid says "Failed" or "Waiting" from the remedy
 * shown here, so a failure is never hidden behind a wait (Sources dogfood
 * round 3, 19 Dec 2026).
 */
const PRESSING: readonly SourceRemedy[] = [
  "reconnect",
  "provider_setup",
  "permission",
  "choose_space",
  "our_bug",
  "rate_limit",
  "temporary",
];

/**
 * The connection's state from its kinds: `needs_reauth` (its credential is
 * known dead) wins; else `error` when an enabled kind failed, with that
 * failure's remedy; else `active`.
 */
export function connectionRowState(
  connectionState: string | null,
  kinds: readonly ConnectionKindStatus[]
): {
  status: "needs_reauth" | "error" | "active";
  failure: ConnectionRowFailure | null;
} {
  const failed = kinds.filter((k) => k.enabled && k.phase === "failed");
  const worst = failed
    .map((k) => k.failure)
    .map((f) => ({
      remedy: f?.remedy ?? ("our_bug" as const),
      ...(f?.next ? { next: f.next } : {}),
      ...(f?.retryAt ? { retryAt: f.retryAt } : {}),
      ...(f?.setupUrl ? { setupUrl: f.setupUrl } : {}),
    }))
    .sort((a, b) => PRESSING.indexOf(a.remedy) - PRESSING.indexOf(b.remedy))[0];
  if (connectionState === "needs_reauth") {
    return { status: "needs_reauth", failure: { remedy: "reconnect" } };
  }
  return worst
    ? { status: "error", failure: worst }
    : { status: "active", failure: null };
}

/**
 * Rows that are ONE broker connection registered under several capabilities
 * (the same provider, account and owner: "Canva twice") collapse into one
 * row: the first row, listing every space it serves and every registry row
 * behind it. Rows with no provider are never collapsed (nothing proves they
 * are one connection).
 */
export function collapseSharedConnections<
  R extends {
    connectionId: string;
    registryConnectionId: string;
    providerId: string | null;
    ownerId: string;
    workspaceId: string | null;
    workspaceName: string | null;
    status: "needs_reauth" | "error" | "active";
  },
>(
  rows: readonly R[]
): Array<
  R & {
    registryConnectionIds: string[];
    spaces: Array<{ workspaceId: string | null; workspaceName: string | null }>;
  }
> {
  const rank = { needs_reauth: 0, error: 1, active: 2 } as const;
  const out: Array<
    R & {
      registryConnectionIds: string[];
      spaces: Array<{
        workspaceId: string | null;
        workspaceName: string | null;
      }>;
    }
  > = [];
  const byKey = new Map<string, (typeof out)[number]>();
  for (const row of rows) {
    const key = row.providerId
      ? `${row.providerId}|${row.connectionId}|${row.ownerId}`
      : null;
    const into = key ? byKey.get(key) : undefined;
    const space = {
      workspaceId: row.workspaceId,
      workspaceName: row.workspaceName,
    };
    if (!into) {
      const first = {
        ...row,
        registryConnectionIds: [row.registryConnectionId],
        spaces: [space],
      };
      out.push(first);
      if (key) byKey.set(key, first);
      continue;
    }
    into.registryConnectionIds.push(row.registryConnectionId);
    if (!into.spaces.some((s) => s.workspaceId === space.workspaceId)) {
      into.spaces.push(space);
    }
    // The collapsed row shows its most pressing state.
    if (rank[row.status] < rank[into.status]) {
      Object.assign(into, {
        status: row.status,
        ...("failure" in row ? { failure: row.failure } : {}),
      });
    }
  }
  return out;
}
