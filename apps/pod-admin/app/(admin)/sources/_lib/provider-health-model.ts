/**
 * Provider health, from the `connectors.providers` answer. PURE: the answer
 * in, the section's state and cards out — tested at the seam.
 *
 * Each row of the door is ONE broker integration, keyed by `id`, with
 * `connected` (the caller's live connection) and `pendingInstall` (connected
 * at the broker, waiting for its install review). The page once keyed rows by
 * fields the door never returns (`providerId`, `providerKey`, `name`), so
 * every provider folded into one card named after the first (finding
 * 1ceaacf5). One card per `id`, for the integrations the caller has connected
 * or is installing; the rest are only counted as offered.
 *
 * "No broker", "the broker failed" and "nothing connected" are three facts,
 * never one empty list.
 */

/** One row of `connectors.providers` — only what the section reads. */
export interface ProviderRow {
  id: string;
  displayName: string;
  /** The ONE name of the source (the service, never the broker: defect 6). */
  sourceName: string;
  connected: boolean;
  pendingInstall: { proposalIds: string[] } | null;
}

/** The `connectors.providers` answer — only what the section reads. */
export interface ProvidersAnswer {
  providers: ProviderRow[];
  configured?: boolean;
  nangoStatus: "ok" | "error";
  nangoError?: { reason: string; message: string };
}

export interface ProviderCardView {
  id: string;
  displayName: string;
  state: "connected" | "pending_install";
}

export type ProviderHealthView =
  | { state: "no_broker" }
  | { state: "broker_failed"; message: string }
  | { state: "listed"; cards: ProviderCardView[]; offered: number };

export function providerHealth(answer: ProvidersAnswer): ProviderHealthView {
  if (answer.nangoStatus === "error") {
    return {
      state: "broker_failed",
      message: answer.nangoError?.message ?? "",
    };
  }
  if (answer.configured === false) return { state: "no_broker" };

  const byId = new Map<string, ProviderCardView>();
  for (const p of answer.providers) {
    if (byId.has(p.id)) continue;
    if (p.pendingInstall) {
      byId.set(p.id, {
        id: p.id,
        displayName: p.sourceName,
        state: "pending_install",
      });
    } else if (p.connected) {
      byId.set(p.id, {
        id: p.id,
        displayName: p.sourceName,
        state: "connected",
      });
    }
  }
  const cards = [...byId.values()].sort((a, b) =>
    a.displayName.localeCompare(b.displayName)
  );
  return {
    state: "listed",
    cards,
    offered: new Set(answer.providers.map((p) => p.id)).size,
  };
}
