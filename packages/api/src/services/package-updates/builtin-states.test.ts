/**
 * The built-in states on Synap's defaults page belong to the pod: only an
 * admin sees them and answers, and they ride on ONE space's preview.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  admin: false,
  first: "ws-1" as string | undefined,
  offers: [] as unknown[],
  answered: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async () => (h.first ? [{ id: h.first }] : []),
            }),
          }),
        }),
      }),
    },
    readBuiltinStateOffers: async () => h.offers,
    answerBuiltinStateOffers: h.answered,
  })
);
vi.mock("../../utils/workspace-role.js", () => ({
  isPodAdmin: async () => h.admin,
}));

import { answerBuiltinStates, builtinStateRowsFor } from "./builtin-states.js";

const OFFER = {
  id: "question.questionStatus.exploring.category",
  kind: "Question",
  state: "exploring",
  part: "category",
  now: "",
  next: "active",
};

beforeEach(() => {
  h.admin = false;
  h.first = "ws-1";
  h.offers = [OFFER];
  h.answered.mockReset();
});

describe("built-in states on Synap's defaults page", () => {
  it("a non-admin sees nothing", async () => {
    expect(
      await builtinStateRowsFor({ userId: "u", workspaceId: "ws-1" })
    ).toEqual([]);
  });

  it("an admin sees them on one space, not on every space", async () => {
    h.admin = true;
    const there = await builtinStateRowsFor({
      userId: "u",
      workspaceId: "ws-1",
    });
    expect(there).toEqual([
      {
        id: OFFER.id,
        line: 'Question, state "Exploring": Category is empty here, Synap now says "active"',
      },
    ]);
    expect(
      await builtinStateRowsFor({ userId: "u", workspaceId: "ws-2" })
    ).toEqual([]);
  });

  it("a non-admin who ticks one is refused, and nothing is written", async () => {
    await expect(
      answerBuiltinStates({ userId: "u", accept: [OFFER.id] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.answered).not.toHaveBeenCalled();
  });

  it("a non-admin's empty answer is no answer, and a shown line is refused", async () => {
    await answerBuiltinStates({ userId: "u", accept: [] });
    expect(h.answered).not.toHaveBeenCalled();
    await expect(
      answerBuiltinStates({ userId: "u", accept: [], shown: [OFFER.id] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("an admin's ticks are taken and a shown line left unticked is a no; naming nothing records nothing", async () => {
    h.admin = true;
    await answerBuiltinStates({ userId: "u", accept: [OFFER.id] });
    await answerBuiltinStates({ userId: "u", accept: [], shown: [OFFER.id] });
    await answerBuiltinStates({ userId: "u", accept: [] });
    expect(h.answered.mock.calls.map((c) => c[1])).toEqual([
      { accept: [OFFER.id], shown: undefined },
      { accept: [], shown: [OFFER.id] },
    ]);
  });
});
});
