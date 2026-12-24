/**
 * The person's provider accounts as `connectors.providers` reads them, the
 * pure half `/welcome` draws its account step from. One derivation, so the
 * step never shows a failed read as "none connected" and never offers to connect
 * what is already connected.
 */
import type { ProvidersAnswerLike } from "../../_lib/connect/provider-connect-model";

export interface AccountProviderRow {
  id: string;
  sourceName?: string | null;
  displayName?: string | null;
  connected: boolean;
  connectionId?: string;
  pendingInstall?: { proposalIds: string[] } | null;
}

export type AccountsRead =
  | { state: "loading" }
  | { state: "failed" }
  | {
      state: "read";
      answer: ProvidersAnswerLike & {
        providers: readonly AccountProviderRow[];
      };
    };

export type AccountsView =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "no_broker" }
  | {
      kind: "read";
      /** Connected, each with whether its tools still wait on an approval. */
      connected: Array<{ id: string; waitsOnApproval: boolean }>;
      /** What may still be connected: the one picker's options. */
      connectable: string[];
    };

export function accountsView(read: AccountsRead): AccountsView {
  if (read.state === "loading") return { kind: "loading" };
  if (read.state === "failed") return { kind: "failed" };
  const { answer } = read;
  if (answer.configured === false) return { kind: "no_broker" };
  if (answer.nangoStatus === "error") return { kind: "failed" };
  const rows = answer.providers as readonly AccountProviderRow[];
  // The pod reads a row whose install waits on an approval as
  // `connected: false` + `pendingInstall` (`annotateProviderPendingInstall`):
  // the account IS connected, so it is listed (waiting) and never offered
  // again.
  const isConnected = (r: AccountProviderRow) =>
    r.connected || waitsOnApproval(r);
  return {
    kind: "read",
    connected: rows.filter(isConnected).map((r) => ({
      id: r.id,
      waitsOnApproval: waitsOnApproval(r),
    })),
    connectable: rows.filter((r) => !isConnected(r)).map((r) => r.id),
  };
}

function waitsOnApproval(r: AccountProviderRow): boolean {
  return (r.pendingInstall?.proposalIds.length ?? 0) > 0;
}
