import { describe, expect, it } from "vitest";
import { providerHealth, type ProviderRow } from "./provider-health-model";

const row = (
  id: string,
  displayName: string,
  over: Partial<ProviderRow> = {}
): ProviderRow => ({
  id,
  displayName,
  sourceName: displayName,
  connected: false,
  pendingInstall: null,
  ...over,
});

describe("providerHealth", () => {
  it("one card per provider id, each named by its own provider (finding 1ceaacf5)", () => {
    // The door's real row shape: `id`, never providerId/providerKey/name.
    // Keyed on those, all four rows folded into one card named "Canva".
    const view = providerHealth({
      nangoStatus: "ok",
      configured: true,
      providers: [
        row("canva", "Canva", { connected: true }),
        row("google", "Google", { connected: true }),
        row("notion", "Notion"),
        row("slack", "Slack", {
          connected: false,
          pendingInstall: { proposalIds: ["p-1"] },
        }),
      ],
    });

    expect(view).toEqual({
      state: "listed",
      offered: 4,
      cards: [
        { id: "canva", displayName: "Canva", state: "connected" },
        { id: "google", displayName: "Google", state: "connected" },
        { id: "slack", displayName: "Slack", state: "pending_install" },
      ],
    });
  });

  it("nothing connected is a listed state with no card, the offer counted", () => {
    expect(
      providerHealth({
        nangoStatus: "ok",
        configured: true,
        providers: [row("canva", "Canva"), row("notion", "Notion")],
      })
    ).toEqual({ state: "listed", cards: [], offered: 2 });
  });

  it("a broker that failed is a failure, never an empty list", () => {
    expect(
      providerHealth({
        nangoStatus: "error",
        configured: true,
        nangoError: { reason: "unreachable", message: "CP did not answer" },
        providers: [],
      })
    ).toEqual({ state: "broker_failed", message: "CP did not answer" });
  });

  it("a card is named by the source's ONE name, never the broker's (Sources wave 9783abbc, defect 6)", () => {
    const view = providerHealth({
      nangoStatus: "ok",
      configured: true,
      providers: [
        row("google", "Nango — Google Workspace", {
          sourceName: "Google",
          connected: true,
        }),
      ],
    });
    expect(view).toEqual({
      state: "listed",
      offered: 1,
      cards: [{ id: "google", displayName: "Google", state: "connected" }],
    });
  });

  it("no broker configured is said as such", () => {
    expect(
      providerHealth({ nangoStatus: "ok", configured: false, providers: [] })
    ).toEqual({ state: "no_broker" });
  });
});
