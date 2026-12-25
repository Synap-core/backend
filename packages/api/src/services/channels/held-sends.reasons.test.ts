/** What holds a send is said on its card in its own words, never another's. */
import { describe, expect, it } from "vitest";
import {
  cannotApplyYet,
  cannotApplyYetLine,
} from "@synap-core/types/proposals/cannot-apply";
import { KEPT_CLASSES } from "./held-sends.js";

describe("the card of a kept message", () => {
  it.each(KEPT_CLASSES)("%s has a reason and a line of its own", (cls) => {
    const why = cannotApplyYet({
      status: "pending",
      data: {
        held: { errorClass: cls, reason: "Why", at: "2026-12-25T00:00:00Z" },
      },
    });
    expect(why?.reason).toEqual(expect.any(String));
    expect(why?.reason).not.toBe("not_connected");
    const line = cannotApplyYetLine(why!.reason);
    expect(line).not.toMatch(/^proposals\./);
    expect(line).not.toBe(cannotApplyYetLine("not_connected"));
  });
});
