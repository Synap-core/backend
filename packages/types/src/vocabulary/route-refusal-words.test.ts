import { describe, expect, it } from "vitest";
import {
  ROUTE_REFUSAL_REASONS,
  resolveRouteRefusalLine,
  resolveWorkProtocolLabel,
} from "./index.js";

describe("route refusal words", () => {
  it.each([
    [
      "paused",
      "Codex is paused: it takes no new work until a person resumes it.",
    ],
    [
      "not_owned",
      "Codex does not act for the person whose work this is, so it would never pick it up.",
    ],
    [
      "wrong_reach",
      "Codex is run by the pod: it answers in rooms when asked, it never picks work up.",
    ],
    ["not_member", "Codex is not in this room."],
  ] as const)("%s", (reason, line) => {
    expect(resolveRouteRefusalLine({ reason, who: "Codex" })).toBe(line);
  });

  it("wrong_work names the work and what the agent takes", () => {
    expect(
      resolveRouteRefusalLine({
        reason: "wrong_work",
        who: "Claude Code on Mac",
        work: "code",
        takes: ["work-folder"],
      })
    ).toBe(
      "Claude Code on Mac does not take code work: it takes playbook runs over pod data only."
    );
    expect(
      resolveRouteRefusalLine({
        reason: "wrong_work",
        who: "Codex on devbox",
        work: "work-folder",
        takes: ["code"],
      })
    ).toBe(
      "Codex on devbox does not take playbook runs over pod data: it takes code work only."
    );
  });

  it("wrong_work with nothing allowed says the two sides have nothing in common", () => {
    expect(
      resolveRouteRefusalLine({
        reason: "wrong_work",
        who: "Codex",
        work: "code",
        takes: [],
      })
    ).toBe(
      "Codex does not take code work: what its program accepts and what its computer takes have nothing in common."
    );
  });

  it("speaks French", () => {
    expect(
      resolveRouteRefusalLine({
        reason: "wrong_work",
        who: "Codex",
        work: "code",
        takes: ["work-folder"],
        locale: "fr",
      })
    ).toBe(
      "Codex n’accepte pas le travail de code : il accepte uniquement les exécutions de playbook sur les données du pod."
    );
    expect(resolveWorkProtocolLabel("work-folder", { locale: "fr" })).toBe(
      "les exécutions de playbook sur les données du pod"
    );
  });

  // Rules out (audit, 10 Dec 2026): "prend" in one French line and
  // "accepte" in the next for the same fact, the work an agent takes.
  it("says « accepte » for the work an agent takes, never « prend »", () => {
    for (const reason of ["paused", "wrong_work"] as const) {
      for (const takes of [["work-folder"], []]) {
        const line = resolveRouteRefusalLine({
          reason,
          who: "Codex",
          work: "code",
          takes,
          locale: "fr",
        });
        expect(line).toMatch(/accepte/);
        expect(line).not.toMatch(/\bprend\b/);
      }
    }
  });

  it("covers every reason; an unknown protocol humanizes", () => {
    expect([...ROUTE_REFUSAL_REASONS].sort()).toEqual([
      "not_member",
      "not_owned",
      "paused",
      "wrong_reach",
      "wrong_work",
    ]);
    for (const reason of ROUTE_REFUSAL_REASONS) {
      expect(
        resolveRouteRefusalLine({ reason, who: "X", work: "code", takes: [] })
      ).toMatch(/^X /);
    }
    expect(resolveWorkProtocolLabel("over_the_air")).toBe("over the air");
  });
});
