import { describe, expect, it } from "vitest";
import { askCauseKeyOf } from "./index.js";

const provide = (provide: object) => ({ ask: { mode: "provide", provide } });

describe("askCauseKeyOf", () => {
  it("a connection is keyed by its service, an act by its subject key", () => {
    expect(
      askCauseKeyOf(provide({ kind: "connection", service: " Gmail " }))
    ).toBe("cause:connection:gmail");
    expect(
      askCauseKeyOf({ ask: { mode: "act" }, subjectKey: "DNS:Token" })
    ).toBe("cause:act:dns:Token");
  });

  it("everything else has no cause: a secret, a file, an act with no subject, any question", () => {
    const subjectKey = "deploy:eu";
    for (const slot of [
      provide({ kind: "secret", name: "STRIPE_KEY" }),
      provide({ kind: "file" }),
      { ask: { mode: "act" } },
      { ask: { mode: "act" }, subjectKey: "not a key" },
      { ask: { mode: "confirm" }, subjectKey },
      { ask: { mode: "choose" }, subjectKey },
      { ask: { mode: "form" }, subjectKey },
      { subjectKey },
      null,
    ]) {
      expect(askCauseKeyOf(slot)).toBeNull();
    }
  });
});
