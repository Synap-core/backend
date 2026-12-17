/**
 * A kind's near-twin posture (founder decision a74280cf) is read with its
 * defaults, and a config that cannot be read never refuses a write (null).
 */
import { describe, expect, it } from "vitest";
import { readNearTwinPosture } from "./ai-posture.js";

describe("readNearTwinPosture", () => {
  it("is null when the kind declares none", () => {
    expect(readNearTwinPosture(null)).toBeNull();
    expect(readNearTwinPosture({ explainWhy: true })).toBeNull();
  });

  it("fills the defaults", () => {
    expect(
      readNearTwinPosture({ nearTwin: { refuseAt: 0.75, adviseAt: 0.7 } })
    ).toEqual({
      refuseAt: 0.75,
      adviseAt: 0.7,
      logFrom: 0.7,
      refuseOntoCategories: ["open", "active"],
      bodyChars: 500,
    });
  });

  it("keeps what is declared; logFrom never above adviseAt", () => {
    expect(
      readNearTwinPosture({
        nearTwin: {
          refuseAt: 0.75,
          adviseAt: 0.7,
          logFrom: 0.65,
          refuseOntoCategories: ["open"],
          bodyChars: 200,
          appendTo: { property: "evidence", maxChars: 2000 },
        },
      })
    ).toEqual({
      refuseAt: 0.75,
      adviseAt: 0.7,
      logFrom: 0.65,
      refuseOntoCategories: ["open"],
      bodyChars: 200,
      appendTo: { property: "evidence", maxChars: 2000 },
    });
    expect(
      readNearTwinPosture({
        nearTwin: { refuseAt: 0.75, adviseAt: 0.7, logFrom: 0.72 },
      })?.logFrom
    ).toBe(0.7);
  });

  it("a config it cannot read is null, never a refusal", () => {
    for (const nearTwin of [
      { refuseAt: 1.5, adviseAt: 0.7 },
      { refuseAt: 0.75, adviseAt: 0 },
      { refuseAt: 0.7, adviseAt: 0.75 },
      { refuseAt: "0.75", adviseAt: 0.7 },
    ]) {
      expect(
        readNearTwinPosture({ nearTwin } as never),
        JSON.stringify(nearTwin)
      ).toBeNull();
    }
  });

  it("drops a malformed appendTo, keeps the rest", () => {
    expect(
      readNearTwinPosture({
        nearTwin: {
          refuseAt: 0.75,
          adviseAt: 0.7,
          appendTo: { property: "", maxChars: 10 },
        },
      })
    ).not.toHaveProperty("appendTo");
  });
});
