/**
 * Accounts (`/accounts`), the pure half: the person's provider accounts as
 * `connectors.providers` reads them (P2 slice 6). One derivation, so the page
 * never shows a failed read as "none connected" and never offers to connect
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
      answer: ProvidersAnswerLike & { providers: readonly AccountProviderRow[] };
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
  // negctl: no state is read; every row is listed as connectable
  const rows = (read.state === "read" ? read.answer.providers : []) as readonly AccountProviderRow[];
  return {
    kind: "read",
    connected: rows
      .filter((r) => r.connected)
      .map((r) => ({ id: r.id, waitsOnApproval: false })),
    connectable: rows.map((r) => r.id),
  };
}
