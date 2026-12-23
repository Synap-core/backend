import { describe, expect, it } from "vitest";
import {
  CANNOT_RUN_CODES,
  cannotRunDoor,
} from "../vocabulary/cannot-run-words.js";
import {
  actionOrStatus,
  needsYouCard,
  NEEDS_YOU_DOORS,
  type NeedsYouAction,
  type NeedsYouCard,
} from "./action.js";

const base = {
  id: "1",
  kind: "session",
  title: "Ship it",
  why: "Nothing started",
};
const open: NeedsYouAction = {
  kind: "door",
  door: "session:open",
  label: "Open",
};

describe("needs-you action", () => {
  it("every held cannot-run door is a card door, each listed once", () => {
    for (const code of CANNOT_RUN_CODES) {
      const door = cannotRunDoor(code);
      if (door) expect(NEEDS_YOU_DOORS).toContain(door);
    }
    expect(new Set(NEEDS_YOU_DOORS).size).toBe(NEEDS_YOU_DOORS.length);
  });

  it("a card carries its row and its action", () => {
    expect(needsYouCard(base, open)).toEqual({ ...base, action: open });
  });

  it("refuses a card with nothing to do", () => {
    expect(() => needsYouCard(base, undefined as never)).toThrow("no action");
    expect(() => needsYouCard(base, null as never)).toThrow("no action");
    expect(() =>
      needsYouCard(base, { kind: "answer", question: "Which?", answers: [] })
    ).toThrow("no answer");
  });

  it("refuses an unknown door, primary or secondary", () => {
    expect(() =>
      needsYouCard(base, { ...open, door: "nowhere" as never })
    ).toThrow("unknown door");
    expect(() =>
      needsYouCard(base, { ...open, secondary: ["nowhere" as never] })
    ).toThrow("unknown door");
  });

  it("a row with no action is a status, never a card", () => {
    expect(actionOrStatus({ ...base, extra: true }, null)).toEqual({
      status: base,
    });
    expect(actionOrStatus(base, open)).toEqual({
      card: { ...base, action: open },
    });
  });

  it("an object literal is not a card", () => {
    // @ts-expect-error: the brand is only given by needsYouCard
    const card: NeedsYouCard<typeof base> = { ...base, action: open };
    expect(card.id).toBe("1");
  });
});
