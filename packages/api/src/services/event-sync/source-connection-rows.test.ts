/**
 * A connection says ONE remedy when several of its kinds failed: the most
 * pressing. A remedy missing from that order would sort before all the others
 * (`indexOf` = -1) and hide "sign in again", so every remedy is walked here.
 */
import { describe, expect, it } from "vitest";
import {
  SOURCE_REMEDIES,
  type SourceRemedy,
} from "@synap-core/types/failures";
import { connectionRowState } from "./source-connection-rows.js";

type Kinds = Parameters<typeof connectionRowState>[1];

const failed = (...remedies: SourceRemedy[]): Kinds =>
  remedies.map((remedy) => ({
    enabled: true,
    phase: "failed",
    failure: { remedy },
  })) as unknown as Kinds;

describe("connectionRowState: the most pressing remedy", () => {
  it.each(SOURCE_REMEDIES.filter((r) => r !== "reconnect"))(
    "signing in again comes before %s, whichever failed first",
    (remedy) => {
      for (const kinds of [
        failed(remedy, "reconnect"),
        failed("reconnect", remedy),
      ]) {
        expect(connectionRowState("active", kinds).failure?.remedy).toBe(
          "reconnect"
        );
      }
    }
  );

  it("a space to choose comes before a failure nobody can act on", () => {
    expect(
      connectionRowState("active", failed("our_bug", "choose_space")).failure
        ?.remedy
    ).toBe("choose_space");
  });
});
