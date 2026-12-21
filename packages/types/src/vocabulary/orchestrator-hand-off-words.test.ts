import { describe, expect, it } from "vitest";
import {
  resolveOrchestratorHandOffLine,
  resolveOrchestratorHandOffPersonOnlyLine,
} from "./index.js";

describe("the orchestrator hand-off switch, in words", () => {
  it("on and off name the orchestrator, en", () => {
    expect(
      resolveOrchestratorHandOffLine({ enabled: true, who: "Codex" })
    ).toBe(
      "Codex hands work to your agents in this space without asking you. Taking an agent off or swapping one still asks."
    );
    expect(
      resolveOrchestratorHandOffLine({ enabled: false, who: "Codex" })
    ).toBe(
      "Codex asks you before it hands work to another of your agents in this space."
    );
    expect(resolveOrchestratorHandOffPersonOnlyLine()).toBe(
      "Only you can let your orchestrator hand work without asking: an agent or an app cannot."
    );
  });

  it("fr: its own sentences, never the English ones", () => {
    expect(
      resolveOrchestratorHandOffLine({
        enabled: true,
        who: "Codex",
        locale: "fr",
      })
    ).toBe(
      "Codex confie du travail à vos agents dans cet espace sans vous demander. Retirer un agent ou en remplacer un vous demande toujours."
    );
    expect(
      resolveOrchestratorHandOffLine({
        enabled: false,
        who: "Codex",
        locale: "fr",
      })
    ).toBe(
      "Codex vous demande avant de confier du travail à un autre de vos agents dans cet espace."
    );
    expect(resolveOrchestratorHandOffPersonOnlyLine({ locale: "fr" })).toBe(
      "Laisser votre orchestrateur confier du travail sans demander est votre choix\u00a0: un agent ou une application ne peut pas le faire."
    );
  });
});
