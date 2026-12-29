/**
 * A decision's card in the room says the whole decision, then what was
 * decided, as text (founder, 28 Dec 2026).
 */
import { describe, expect, it } from "vitest";
import {
  decisionCardText,
  decisionChoiceLabel,
  decisionDecidedLine,
  decisionRoomOptions,
  decisionTapRoomLine,
} from "./decision-room.js";

const CONFIRM = {
  mode: "confirm",
  yes: { label: "Accept", recommended: true },
  no: { label: "Reject" },
};
const CHOOSE = {
  mode: "choose",
  options: [{ label: "Per seat" }, { label: "Usage based", recommended: true }],
};

describe("decisionRoomOptions", () => {
  it("a confirm offers its two labels, the recommended one marked", () => {
    expect(decisionRoomOptions(CONFIRM, "en")).toEqual([
      { label: "Accept", recommended: true },
      { label: "Reject" },
    ]);
  });
  it("a confirm without labels says Yes / No; a choose its options", () => {
    expect(decisionRoomOptions({ mode: "confirm" }, "en")).toEqual([
      { label: "Yes" },
      { label: "No" },
    ]);
    expect(decisionRoomOptions(CHOOSE, "en")).toEqual([
      { label: "Per seat" },
      { label: "Usage based", recommended: true },
    ]);
    expect(decisionRoomOptions({ mode: "form" }, "en")).toEqual([]);
  });
});

describe("decisionChoiceLabel", () => {
  it("a confirm answer is the button's label, never a bare Yes", () => {
    expect(
      decisionChoiceLabel(CONFIRM, { type: "confirm", confirmed: true }, "Yes")
    ).toBe("Accept");
    expect(
      decisionChoiceLabel(CONFIRM, { type: "confirm", confirmed: false }, "No")
    ).toBe("Reject");
  });
  it("a chip is its label; words are the person's words", () => {
    expect(
      decisionChoiceLabel(CHOOSE, {
        type: "chip",
        chip: { label: "Per seat" },
      })
    ).toBe("Per seat");
    expect(
      decisionChoiceLabel(CHOOSE, { type: "text" }, "  the APAC one ")
    ).toBe("the APAC one");
    expect(decisionChoiceLabel(CHOOSE, null, "")).toBeNull();
  });
});

describe("decisionCardText", () => {
  const open = {
    entityId: "d1",
    title: "Pricing model",
    summary: "Seats until we have usage data.",
    options: decisionRoomOptions(CHOOSE, "en"),
  };

  it("open: the question, its summary and every option, the recommended marked", () => {
    expect(decisionCardText(open, { locale: "en" })).toBe(
      "Pricing model\n\nSeats until we have usage data.\n\nOptions:\n- Per seat\n- Usage based (recommended)"
    );
  });

  it("decided: the decided line leads, the decision stays whole beneath it", () => {
    const decided = {
      ...open,
      chosen: "Usage based",
      decidedBy: { id: "u1", name: "Antoine" },
      decidedAt: "2026-12-28T10:00:00.000Z",
    };
    const text = decisionCardText(decided, { locale: "en", timeZone: "UTC" });
    expect(text.split("\n\n")[0]).toBe(
      "Decided: Pricing model → Usage based, by Antoine, Dec 28"
    );
    expect(text).toContain("- Usage based (recommended)");
    expect(
      decisionDecidedLine(decided, { locale: "en", timeZone: "UTC" })
    ).toBe("Decided: Pricing model → Usage based, by Antoine, Dec 28");
  });

  it("undecided has no decided line; a nameless decider is not named", () => {
    expect(decisionDecidedLine(open)).toBeNull();
    expect(
      decisionDecidedLine(
        {
          ...open,
          chosen: "Per seat",
          decidedBy: { id: "u1", name: null },
          decidedAt: "2026-12-28T10:00:00.000Z",
        },
        { locale: "en", timeZone: "UTC" }
      )
    ).toBe("Decided: Pricing model → Per seat, Dec 28");
  });
});

describe("decisionTapRoomLine", () => {
  it("says who decided what, not just the button", () => {
    expect(
      decisionTapRoomLine(
        { name: "Antoine", title: "Pricing model", choice: "Accept" },
        "en"
      )
    ).toBe("Antoine decided “Pricing model”: Accept");
  });
});
